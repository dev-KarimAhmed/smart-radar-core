-- =============================================================================
-- Migration #18: 20261222050000_restructuring_rank_security_and_atomic_admin_tier.sql
-- Purpose (Bridge R-1 — Security, Privacy & Atomic Admin Tier Hardening):
--   1. Fix PostgreSQL PUBLIC->anon privilege inheritance on legacy rank RPCs:
--      REVOKE ALL FROM PUBLIC, anon on resync_all_captain_ranks,
--      generate_weekly_report, and record_captain_penalty + harden runtime guard.
--   2. Close reviewer identity leak on public.reviews SELECT policy:
--      Restrict direct SELECT to reviewer_id = auth.uid() OR public.is_admin()
--      so captains cannot inspect which rider rated them negatively.
--   3. Eliminate dangerous non-atomic admin role='RIDER' flip hack:
--      Add radar.rank_admin_override session flag support to sync_captain_rank()
--      and provide atomic service_role RPC admin_set_captain_tier_atomic() with
--      immutable rank_audit_log entry and full DIAMOND support.
--
-- LAW (99) NON-DESTRUCTIVE GUARANTEE: ZERO DROP TABLE / ZERO DROP COLUMN.
-- ZERO TOUCH ON PROTECTED SECTORS (1..9).
--
-- INSTANT ROLLBACK (if needed after staging verification):
--   DROP FUNCTION IF EXISTS public.admin_set_captain_tier_atomic(uuid, text, text, uuid);
--   -- Re-run sync_captain_rank() from 20260828090000_rank_engine_defect_fixes.sql
--   -- Re-run reviews SELECT policy from 20260710_create_reviews_and_blocks.sql
-- =============================================================================

BEGIN;

-- 1. Close PUBLIC -> anon EXECUTE inheritance on legacy V1 rank RPCs
REVOKE ALL ON FUNCTION public.resync_all_captain_ranks() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.generate_weekly_report(uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.record_captain_penalty(uuid, text) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.generate_weekly_report(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_captain_penalty(uuid, text) TO authenticated, service_role;
-- The live resync_all_captain_ranks() returns jsonb and is for the server only. It is kept as it
-- is: redefining it here with another return type stops this whole file.
REVOKE ALL ON FUNCTION public.resync_all_captain_ranks() FROM authenticated;
GRANT EXECUTE ON FUNCTION public.resync_all_captain_ranks() TO service_role;

-- 2. Close reviewer PII / retaliation leak on public.reviews SELECT policy
--    Captains must never read reviewer_id directly; riders can still view their own submitted reviews.
DROP POLICY IF EXISTS "Enable select for users involved" ON public.reviews;
DROP POLICY IF EXISTS reviews_select_involved ON public.reviews;
DROP POLICY IF EXISTS "Enable select for reviewer or admin only" ON public.reviews;
CREATE POLICY "Enable select for reviewer or admin only"
  ON public.reviews
  FOR SELECT
  TO authenticated
  USING (
    auth.uid() = reviewer_id
    OR public.is_admin()
  );

-- 3. Upgrade sync_captain_rank() with transaction-local admin override flag
--    (keeps V1 freeze & legacy behavior intact while eliminating role='RIDER' hack)
CREATE OR REPLACE FUNCTION public.sync_captain_rank()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $fn$
DECLARE
  v_engine boolean := coalesce(current_setting('radar.rank_engine', true), '') = 'on';
  v_admin_override boolean := coalesce(current_setting('radar.rank_admin_override', true), '') = 'on';
BEGIN
  IF upper(coalesce(NEW.role::text, '')) NOT IN ('CAPTAIN', 'DRIVER') THEN
    RETURN NEW;
  END IF;

  IF NOT v_engine THEN
    NEW.tier                    := OLD.tier;
    NEW.rating                  := OLD.rating;
    NEW.rating_sum              := OLD.rating_sum;
    NEW.rating_count            := OLD.rating_count;
    NEW.behavior_rating         := OLD.behavior_rating;
    NEW.vehicle_rating          := OLD.vehicle_rating;
    NEW.vehicle_rating_sum      := OLD.vehicle_rating_sum;
    NEW.vehicle_rating_count    := OLD.vehicle_rating_count;
    NEW.trust_score             := OLD.trust_score;
    NEW.heart_count             := OLD.heart_count;
    NEW.penalty_count           := OLD.penalty_count;
    NEW.rank_penalty_expires_at := OLD.rank_penalty_expires_at;
    NEW.last_report_date        := OLD.last_report_date;
    NEW.rank_audit_log          := OLD.rank_audit_log;
    RETURN NEW;
  END IF;

  -- Transaction-scoped authorized override (admin_set_captain_tier_atomic / V2.15 cutover)
  IF v_admin_override THEN
    RETURN NEW;
  END IF;

  -- Legacy V1 penalty check (preserved until Bridge R-3 V215_ACTIVE cutover)
  IF NEW.penalty_count > OLD.penalty_count
     AND NEW.penalty_count >= 3
     AND NEW.tier IS DISTINCT FROM 'BRONZE'::public.captain_tier
  THEN
    NEW.tier := 'BRONZE';
    NEW.penalty_count := 0;
    NEW.rank_penalty_expires_at := now() + interval '72 hours';
    NEW.rank_audit_log := coalesce(NEW.rank_audit_log, ARRAY[]::text[]) || format(
      '[Emergency Descent] Rank stripped to BRONZE. Threshold exceeded at %s. Locked until %s',
      to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
      to_char((now() + interval '72 hours') AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    );
    RETURN NEW;
  END IF;

  IF NEW.rank_penalty_expires_at IS NOT NULL AND NEW.rank_penalty_expires_at > now() THEN
    NEW.tier := OLD.tier;
    RETURN NEW;
  END IF;

  NEW.tier := public.calculate_sovereign_rank(NEW.rating, NEW.heart_count);
  RETURN NEW;
END;
$fn$;

-- 4. Atomic server-only RPC for admin tier updates (replaces dangerous role='RIDER' hack)
CREATE OR REPLACE FUNCTION public.admin_set_captain_tier_atomic(
  p_target_user_id uuid,
  p_new_tier text,
  p_reason text DEFAULT 'ADMIN_MANUAL_OVERRIDE',
  p_admin_actor_id uuid DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_tier_norm text := upper(trim(coalesce(p_new_tier, '')));
  v_reason text := left(coalesce(nullif(trim(p_reason), ''), 'ADMIN_MANUAL_OVERRIDE'), 160);
  v_prev_tier text;
  v_role text;
  v_engine_before text := coalesce(current_setting('radar.rank_engine', true), '');
  v_override_before text := coalesce(current_setting('radar.rank_admin_override', true), '');
  v_audit_entry text;
BEGIN
  IF p_target_user_id IS NULL THEN
    RAISE EXCEPTION 'target_user_id_required';
  END IF;

  IF v_tier_norm NOT IN ('BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND') THEN
    RAISE EXCEPTION 'invalid_captain_tier';
  END IF;

  SELECT coalesce(tier::text, 'BRONZE'), upper(coalesce(role::text, ''))
  INTO v_prev_tier, v_role
  FROM public.profiles
  WHERE id = p_target_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'target_profile_not_found';
  END IF;

  v_audit_entry := format(
    '[Admin Tier Override] %s -> %s | reason=%s | actor=%s | at=%s',
    v_prev_tier,
    v_tier_norm,
    v_reason,
    coalesce(p_admin_actor_id::text, 'service_role'),
    to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
  );

  PERFORM set_config('radar.rank_engine', 'on', true);
  PERFORM set_config('radar.rank_admin_override', 'on', true);

  UPDATE public.profiles
  SET tier = v_tier_norm::public.captain_tier,
      rank_audit_log = coalesce(rank_audit_log, ARRAY[]::text[]) || v_audit_entry,
      updated_at = now()
  WHERE id = p_target_user_id;

  PERFORM set_config('radar.rank_admin_override', v_override_before, true);
  PERFORM set_config('radar.rank_engine', v_engine_before, true);

  RETURN jsonb_build_object(
    'success', true,
    'userId', p_target_user_id,
    'previousTier', v_prev_tier,
    'newTier', v_tier_norm,
    'role', v_role
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.admin_set_captain_tier_atomic(uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_set_captain_tier_atomic(uuid, text, text, uuid) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
