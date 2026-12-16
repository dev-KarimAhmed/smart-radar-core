-- =============================================================================================
-- قطاع الروابط والانتشار — المرحلة الأولى: تحصين النظام القائم
-- Links & Growth sector — Phase 1 hardening.
--
--   1. flush_ad_campaign_metrics: signed-in callers only. Anonymous visitors can no longer
--      inflate campaign impressions/clicks/swipes.                                             [SEC-04]
--   2. admin_reset_captain_penalties: one atomic, audited write that replaces the admin API's
--      CAPTAIN -> RIDER -> CAPTAIN role flip. The captain's role never changes.                 [SEC-08]
--
-- NOT applied to the live project. ?wg= (whatsapp_group_*) untouched.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. Ad metrics: no anon EXECUTE
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.flush_ad_campaign_metrics(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.flush_ad_campaign_metrics(jsonb) TO authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. Admin penalty reset
-- ---------------------------------------------------------------------------------------------
-- Writes the reset values that handleResetPenalties used to write, in one UPDATE.
--
-- It identifies itself to the rank triggers the same way the rank engine does
-- (radar.rank_engine = on, transaction-local), so sync_captain_rank keeps the write instead of
-- rolling it back. With the flag on, sync_captain_rank re-derives the captain's tier from the new
-- rating through calculate_sovereign_rank(); the old role flip left the tier untouched until the
-- next review re-ran the engine. The result is the same tier the next review would have given.
--
-- Callers: service_role (the admin API) or a signed-in admin.
CREATE OR REPLACE FUNCTION public.admin_reset_captain_penalties(p_user_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_role  text;
  v_log   text[];
  v_tier  text;
BEGIN
  IF NOT (
    coalesce(auth.role(), '') = 'service_role'
    OR current_user IN ('postgres', 'supabase_admin', 'service_role')
    OR public.is_admin()
  ) THEN
    RAISE EXCEPTION 'admin_only' USING ERRCODE = '42501';
  END IF;

  SELECT upper(coalesce(p.role::text, '')),
         coalesce(p.rank_audit_log, '{}'::text[])
    INTO v_role, v_log
    FROM public.profiles p
   WHERE p.id = p_user_id
   FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile_not_found' USING ERRCODE = 'P0002';
  END IF;

  v_log := array_remove(v_log, 'ACCOUNT_SUSPENDED')
           || ('RESET_PENALTIES_' || (extract(epoch FROM clock_timestamp()) * 1000)::bigint)::text;

  PERFORM set_config('radar.rank_engine', 'on', true);

  UPDATE public.profiles
     SET penalty_count           = 0,
         rating                  = 5.0,
         trust_score             = 5.0,
         trust_rating            = 5.0,
         behavior_rating         = 5.0,
         rank_penalty_expires_at = NULL,
         rank_audit_log          = v_log,
         status                  = 'IDLE',
         updated_at              = now()
   WHERE id = p_user_id
  RETURNING tier::text INTO v_tier;

  PERFORM set_config('radar.rank_engine', '', true);

  RETURN jsonb_build_object(
    'user_id', p_user_id,
    'role', v_role,
    'tier', v_tier,
    'is_captain', v_role IN ('CAPTAIN', 'DRIVER')
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_reset_captain_penalties(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_reset_captain_penalties(uuid) TO service_role;
