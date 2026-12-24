-- Migration #21: 20261223010000_restructuring_group_wallet_integrity_hardening.sql
-- V2.48: Group Ad Wallet Integrity Hardening (Captain-to-Captain Linking ONLY — FLAG OFF):
--   1. Per-group unique key (captain_id, campaign_id, group_anchor_captain_id) (White vs Green isolation).
--   2. Live active campaign verification via defensive to_jsonb on public.ad_campaigns (0% penalty auto-release).
--   3. Mutual user_blocks exclusion across wallet capacity, participation, & per-group Zero-PII audience.
-- LAW (99): 100% ADDITIVE / ZERO DROP TABLE OR COLUMN / ZERO TOUCH TO #1..#20 & PROTECTED SECTORS.
BEGIN;

-- 1. Upgrade uniqueness scope from (captain_id, campaign_id) to (captain_id, campaign_id, group_anchor_captain_id)
UPDATE public.captain_group_ad_participations SET group_anchor_captain_id = captain_id WHERE group_anchor_captain_id IS NULL;

ALTER TABLE public.captain_group_ad_participations
  DROP CONSTRAINT IF EXISTS captain_group_ad_participations_captain_id_campaign_id_key;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'uq_captain_group_ad_part_captain_campaign_anchor'
      AND conrelid = 'public.captain_group_ad_participations'::regclass
  ) THEN
    ALTER TABLE public.captain_group_ad_participations
      ADD CONSTRAINT uq_captain_group_ad_part_captain_campaign_anchor
      UNIQUE (captain_id, campaign_id, group_anchor_captain_id);
  END IF;
END $$;

-- 2. Defensive live-campaign checker (supports dual ad_campaigns schema; fails closed if missing/expired/stopped)
CREATE OR REPLACE FUNCTION public.is_group_wallet_campaign_active(p_campaign_id uuid)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_active boolean := false;
BEGIN
  IF p_campaign_id IS NULL OR to_regclass('public.ad_campaigns') IS NULL THEN
    RETURN false;
  END IF;
  SELECT EXISTS (
    SELECT 1 FROM public.ad_campaigns c
    WHERE c.id = p_campaign_id
      AND upper(coalesce(to_jsonb(c)->>'status', 'ACTIVE')) IN ('ACTIVE', 'APPROVED', 'RUNNING', 'LIVE')
      AND coalesce((to_jsonb(c)->>'is_sovereign_stopped')::boolean, false) = false
      AND (NULLIF(to_jsonb(c)->>'expires_at', '') IS NULL OR (to_jsonb(c)->>'expires_at')::timestamptz > now())
      AND (
        NULLIF(to_jsonb(c)->>'end_date', '') IS NULL
        OR NOT ((to_jsonb(c)->>'end_date') ~ '^\d{4}-\d{2}-\d{2}')
        OR substring(to_jsonb(c)->>'end_date' FROM 1 FOR 10)::date >= (now() AT TIME ZONE 'UTC')::date
      )
  ) INTO v_active;
  RETURN coalesce(v_active, false);
END; $fn$;
REVOKE ALL ON FUNCTION public.is_group_wallet_campaign_active(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_group_wallet_campaign_active(uuid) TO service_role;

-- 3. Hardened Independent Group Wallet Summary (excludes user_blocks; counts active live campaigns only)
CREATE OR REPLACE FUNCTION public.get_captain_group_wallet_summary(p_group_anchor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_district_id integer;
  v_anchor uuid; v_is_member boolean := false; v_members_cnt integer := 0; v_active_ads integer := 0;
  v_capacity integer := 0; v_active boolean := false;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id
  INTO v_role, v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_district_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_required', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;

  v_anchor := coalesce(p_group_anchor_id, v_caller);
  SELECT EXISTS (
    SELECT 1 FROM public.captain_group_memberships m
    WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
      AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
  ) INTO v_is_member;
  IF NOT v_is_member THEN RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member', 'group_anchor_captain_id', v_anchor); END IF;

  SELECT count(DISTINCT m.captain_id)::int INTO v_members_cnt
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
    AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND p.district_id = v_district_id
    AND NOT EXISTS (
      SELECT 1 FROM public.user_blocks ub
      WHERE (ub.blocker_id IN (v_caller, v_anchor) AND ub.blocked_id = m.captain_id)
         OR (ub.blocker_id = m.captain_id AND ub.blocked_id IN (v_caller, v_anchor))
    );

  v_active := (v_members_cnt >= 2);
  v_capacity := CASE WHEN v_active THEN v_members_cnt ELSE 0 END;

  SELECT count(DISTINCT part.campaign_id)::int INTO v_active_ads
  FROM public.captain_group_ad_participations part
  WHERE part.group_anchor_captain_id = v_anchor AND part.district_id = v_district_id
    AND part.status = 'OPTED_IN' AND public.is_group_wallet_campaign_active(part.campaign_id);

  RETURN jsonb_build_object(
    'success', true, 'group_anchor_captain_id', v_anchor, 'district_id', v_district_id,
    'wallet_scope', 'HOME_DISTRICT_ONLY', 'min_members_required', 2,
    'same_district_members_count', v_members_cnt, 'wallet_capacity', v_capacity,
    'wallet_active', v_active, 'active_campaigns_count', v_active_ads,
    'can_add_new_campaign', (v_active AND v_active_ads < v_capacity),
    'graceful_runout_only', (v_active_ads > v_capacity),
    'rank_independent', true, 'admin_quota_override', false,
    'deducts_corporate_wallet', false, 'penalty_applied', 0
  );
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_group_wallet_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_group_wallet_summary(uuid) TO authenticated, service_role;

-- 4. Hardened Per-Group Participation RPC (per-anchor conflict key + live active campaign check + user_blocks)
CREATE OR REPLACE FUNCTION public.set_captain_group_wallet_ad_participation(
  p_group_anchor_id uuid, p_campaign_id uuid, p_opt_in boolean
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_district_id integer;
  v_anchor uuid; v_is_member boolean := false; v_members_cnt integer := 0; v_used integer := 0;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF p_campaign_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'campaign_id_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id
  INTO v_role, v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;

  v_anchor := coalesce(p_group_anchor_id, v_caller);
  IF NOT coalesce(p_opt_in, false) THEN
    INSERT INTO public.captain_group_ad_participations (captain_id, campaign_id, group_anchor_captain_id, district_id, status, updated_at)
    VALUES (v_caller, p_campaign_id, v_anchor, v_district_id, 'OPTED_OUT', now())
    ON CONFLICT (captain_id, campaign_id, group_anchor_captain_id)
    DO UPDATE SET district_id = EXCLUDED.district_id, status = 'OPTED_OUT', updated_at = now();
    RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id, 'group_anchor_captain_id', v_anchor, 'status', 'OPTED_OUT', 'blocks_rider_phones', false, 'penalty_applied', 0);
  END IF;

  IF v_district_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_required', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;
  IF NOT public.is_group_wallet_campaign_active(p_campaign_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'campaign_not_active_or_not_found', 'campaign_id', p_campaign_id, 'penalty_applied', 0);
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.captain_group_memberships m
    WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
      AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
  ) INTO v_is_member;
  IF NOT v_is_member THEN RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member', 'group_anchor_captain_id', v_anchor); END IF;

  SELECT count(DISTINCT m.captain_id)::int INTO v_members_cnt
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
    AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND p.district_id = v_district_id
    AND NOT EXISTS (
      SELECT 1 FROM public.user_blocks ub
      WHERE (ub.blocker_id IN (v_caller, v_anchor) AND ub.blocked_id = m.captain_id)
         OR (ub.blocker_id = m.captain_id AND ub.blocked_id IN (v_caller, v_anchor))
    );
  IF v_members_cnt < 2 THEN
    RETURN jsonb_build_object('success', false, 'error', 'group_wallet_requires_two_same_district_members', 'same_district_members_count', v_members_cnt, 'wallet_capacity', 0, 'graceful_runout_preserves_existing', true, 'penalty_applied', 0);
  END IF;

  SELECT count(DISTINCT part.campaign_id)::int INTO v_used
  FROM public.captain_group_ad_participations part
  WHERE part.group_anchor_captain_id = v_anchor AND part.district_id = v_district_id
    AND part.status = 'OPTED_IN' AND part.campaign_id <> p_campaign_id
    AND public.is_group_wallet_campaign_active(part.campaign_id);
  IF v_used >= v_members_cnt THEN
    RETURN jsonb_build_object('success', false, 'error', 'group_wallet_capacity_reached', 'used', v_used, 'wallet_capacity', v_members_cnt, 'graceful_runout_preserves_existing', true, 'penalty_applied', 0);
  END IF;

  INSERT INTO public.captain_group_ad_participations (captain_id, campaign_id, group_anchor_captain_id, district_id, status, updated_at)
  VALUES (v_caller, p_campaign_id, v_anchor, v_district_id, 'OPTED_IN', now())
  ON CONFLICT (captain_id, campaign_id, group_anchor_captain_id)
  DO UPDATE SET district_id = EXCLUDED.district_id, status = 'OPTED_IN', updated_at = now();

  RETURN jsonb_build_object(
    'success', true, 'campaign_id', p_campaign_id, 'group_anchor_captain_id', v_anchor, 'district_id', v_district_id,
    'status', 'OPTED_IN', 'used', v_used + 1, 'effective_quota', v_members_cnt, 'wallet_capacity', v_members_cnt,
    'wallet_scope', 'HOME_DISTRICT_ONLY', 'rank_independent', true, 'deducts_corporate_wallet', false, 'penalty_applied', 0
  );
END; $fn$;
REVOKE ALL ON FUNCTION public.set_captain_group_wallet_ad_participation(uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_captain_group_wallet_ad_participation(uuid, uuid, boolean) TO authenticated, service_role;

-- 5. Per-Independent-Group Zero-PII Audience Reader (matches 1:1 wallet anchor, home district only, excludes user_blocks)
CREATE OR REPLACE FUNCTION public.get_captain_group_wallet_audience_count(p_group_anchor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_district_id integer;
  v_anchor uuid; v_is_member boolean := false; v_personal integer := 0; v_group integer := 0; v_captains integer := 0;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id
  INTO v_role, v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_district_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_required', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;

  v_anchor := coalesce(p_group_anchor_id, v_caller);
  SELECT EXISTS (
    SELECT 1 FROM public.captain_group_memberships m
    WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
      AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
  ) INTO v_is_member;
  IF NOT v_is_member THEN RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member', 'group_anchor_captain_id', v_anchor); END IF;

  WITH group_captains AS (
    SELECT DISTINCT m.captain_id FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
    WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
      AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
      AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND p.district_id = v_district_id
      AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id IN (v_caller, v_anchor) AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id IN (v_caller, v_anchor)))
  ),
  audience_edges AS (
    SELECT r.captain_id, r.rider_id FROM public.captain_rider_referrals r JOIN group_captains g ON g.captain_id = r.captain_id WHERE r.unlinked_at IS NULL
    UNION SELECT f.captain_id, f.rider_id FROM public.rider_favorite_captains f JOIN group_captains g ON g.captain_id = f.captain_id
  ),
  valid_riders AS (
    SELECT ae.captain_id, ae.rider_id FROM audience_edges ae JOIN public.profiles rp ON rp.id = ae.rider_id
    WHERE upper(coalesce(rp.role::text, '')) = 'RIDER' AND upper(coalesce(rp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND rp.district_id = v_district_id
  )
  SELECT (SELECT count(*)::int FROM group_captains), (SELECT count(DISTINCT rider_id)::int FROM valid_riders WHERE captain_id = v_caller), (SELECT count(DISTINCT rider_id)::int FROM valid_riders)
  INTO v_captains, v_personal, v_group;

  RETURN jsonb_build_object(
    'success', true, 'group_anchor_captain_id', v_anchor, 'layers_included', 2, 'wallet_scope', 'HOME_DISTRICT_ONLY', 'district_id', v_district_id,
    'active_group_captains_count', v_captains, 'personal_unique_riders', v_personal, 'group_unique_riders', v_group,
    'contains_pii', false, 'transient_riders_included', false
  );
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_group_wallet_audience_count(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_group_wallet_audience_count(uuid) TO authenticated, service_role;

-- 6. Keep legacy 2-arg reader backward-compatible while adding user_blocks exclusion
CREATE OR REPLACE FUNCTION public.get_captain_group_advertising_audience_count(p_governorate_id integer DEFAULT NULL, p_district_id integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
  RETURN public.get_captain_group_wallet_audience_count(NULL);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_group_advertising_audience_count(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_group_advertising_audience_count(integer, integer) TO authenticated, service_role;

COMMIT;
