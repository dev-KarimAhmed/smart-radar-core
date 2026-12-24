-- Migration #16: 20261222030000_restructuring_group_auto_wallet_district_scope.sql
-- V2.43: Independent Automatic Group Ad Wallet (1:1 Capacity = Same-District Active Members >= 2),
-- Zero Admin Quota Intervention, All Captains Equal (UNRANKED..DIAMOND = +1 Seat),
-- Strictly Home-District Scope (HOME_DISTRICT_ONLY), & Graceful Runout on Member Departure (0% Penalty).
-- LAW (99): 100% ADDITIVE / ZERO DROP / ZERO TOUCH TO MIGRATIONS #1..#15, CORPORATE WALLET (5/10/20/25/50 + 48h), TRIPS, RADAR, ?wg=, CO-RIDE.
BEGIN;

-- 1. Additive Group Anchor & Home District Columns on Group Participation Ledger (Zero Drop)
ALTER TABLE public.captain_group_ad_participations
  ADD COLUMN IF NOT EXISTS group_anchor_captain_id uuid REFERENCES public.profiles(id) ON DELETE CASCADE,
  ADD COLUMN IF NOT EXISTS district_id integer;
CREATE INDEX IF NOT EXISTS idx_captain_group_ad_part_anchor_district
  ON public.captain_group_ad_participations (group_anchor_captain_id, district_id, status);

-- 2. Independent Group Auto-Wallet Capacity Reader (1:1 Same-District Active Consented Members >= 2)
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
  IF NOT v_is_member THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member', 'group_anchor_captain_id', v_anchor);
  END IF;

  SELECT count(DISTINCT m.captain_id)::int INTO v_members_cnt
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
    AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND p.district_id = v_district_id;

  v_active := (v_members_cnt >= 2);
  v_capacity := CASE WHEN v_active THEN v_members_cnt ELSE 0 END;

  SELECT count(DISTINCT campaign_id)::int INTO v_active_ads
  FROM public.captain_group_ad_participations
  WHERE group_anchor_captain_id = v_anchor AND district_id = v_district_id AND status = 'OPTED_IN';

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

-- 3. Group Wallet Ad Participation (1:1 Auto Capacity, UNRANKED Allowed, Same-District Only, Graceful Runout)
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
    ON CONFLICT (captain_id, campaign_id) DO UPDATE SET group_anchor_captain_id = EXCLUDED.group_anchor_captain_id, district_id = EXCLUDED.district_id, status = 'OPTED_OUT', updated_at = now();
    RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id, 'group_anchor_captain_id', v_anchor, 'status', 'OPTED_OUT', 'blocks_rider_phones', false, 'penalty_applied', 0);
  END IF;

  IF v_district_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_required', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;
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
    AND p.district_id = v_district_id;

  IF v_members_cnt < 2 THEN
    RETURN jsonb_build_object('success', false, 'error', 'group_wallet_requires_two_same_district_members', 'same_district_members_count', v_members_cnt, 'wallet_capacity', 0, 'graceful_runout_preserves_existing', true, 'penalty_applied', 0);
  END IF;

  SELECT count(DISTINCT campaign_id)::int INTO v_used
  FROM public.captain_group_ad_participations
  WHERE group_anchor_captain_id = v_anchor AND district_id = v_district_id AND status = 'OPTED_IN' AND campaign_id <> p_campaign_id;

  IF v_used >= v_members_cnt THEN
    RETURN jsonb_build_object('success', false, 'error', 'group_wallet_capacity_reached', 'used', v_used, 'wallet_capacity', v_members_cnt, 'graceful_runout_preserves_existing', true, 'penalty_applied', 0);
  END IF;

  INSERT INTO public.captain_group_ad_participations (captain_id, campaign_id, group_anchor_captain_id, district_id, status, updated_at)
  VALUES (v_caller, p_campaign_id, v_anchor, v_district_id, 'OPTED_IN', now())
  ON CONFLICT (captain_id, campaign_id) DO UPDATE SET group_anchor_captain_id = EXCLUDED.group_anchor_captain_id, district_id = EXCLUDED.district_id, status = 'OPTED_IN', updated_at = now();

  RETURN jsonb_build_object(
    'success', true, 'campaign_id', p_campaign_id, 'group_anchor_captain_id', v_anchor, 'district_id', v_district_id,
    'status', 'OPTED_IN', 'used', v_used + 1, 'effective_quota', v_members_cnt, 'wallet_capacity', v_members_cnt,
    'wallet_scope', 'HOME_DISTRICT_ONLY', 'rank_independent', true, 'deducts_corporate_wallet', false, 'penalty_applied', 0
  );
END; $fn$;
REVOKE ALL ON FUNCTION public.set_captain_group_wallet_ad_participation(uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_captain_group_wallet_ad_participation(uuid, uuid, boolean) TO authenticated, service_role;

-- 4. Upgrade 2-Arg Participation RPC to Delegate to V2.43 Group Auto-Wallet (Zero Breaking Change)
CREATE OR REPLACE FUNCTION public.set_captain_group_ad_participation(p_campaign_id uuid, p_opt_in boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN
  RETURN public.set_captain_group_wallet_ad_participation(NULL, p_campaign_id, p_opt_in);
END; $fn$;
REVOKE ALL ON FUNCTION public.set_captain_group_ad_participation(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_captain_group_ad_participation(uuid, boolean) TO authenticated, service_role;

-- 5. Lock Zero-PII Group Advertising Audience Reader Strictly to Home District (Same-District Members & Riders Only)
CREATE OR REPLACE FUNCTION public.get_captain_group_advertising_audience_count(p_governorate_id integer DEFAULT NULL, p_district_id integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_district_id integer;
  v_personal integer := 0; v_group integer := 0; v_captains integer := 0;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id
  INTO v_role, v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_district_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_required', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;

  WITH my_same_district_group AS (
    SELECT v_caller AS captain_id
    UNION SELECT m.parent_captain_id FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.parent_captain_id
      WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND m.parent_captain_id IS NOT NULL
        AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND p.district_id = v_district_id
    UNION SELECT m.captain_id FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
      WHERE m.parent_captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
        AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND p.district_id = v_district_id
  ),
  audience_edges AS (
    SELECT r.captain_id, r.rider_id FROM public.captain_rider_referrals r JOIN my_same_district_group g ON g.captain_id = r.captain_id WHERE r.unlinked_at IS NULL
    UNION SELECT f.captain_id, f.rider_id FROM public.rider_favorite_captains f JOIN my_same_district_group g ON g.captain_id = f.captain_id
  ),
  valid_riders AS (
    SELECT ae.captain_id, ae.rider_id FROM audience_edges ae JOIN public.profiles rp ON rp.id = ae.rider_id
    WHERE upper(coalesce(rp.role::text, '')) = 'RIDER' AND upper(coalesce(rp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
      AND rp.district_id = v_district_id
  )
  SELECT (SELECT count(*)::int FROM my_same_district_group), (SELECT count(DISTINCT rider_id)::int FROM valid_riders WHERE captain_id = v_caller), (SELECT count(DISTINCT rider_id)::int FROM valid_riders)
  INTO v_captains, v_personal, v_group;

  RETURN jsonb_build_object(
    'success', true, 'layers_included', 2, 'wallet_scope', 'HOME_DISTRICT_ONLY', 'district_id', v_district_id,
    'active_group_captains_count', v_captains, 'personal_unique_riders', v_personal, 'group_unique_riders', v_group,
    'contains_pii', false, 'transient_riders_included', false
  );
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_group_advertising_audience_count(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_group_advertising_audience_count(integer, integer) TO authenticated, service_role;

COMMIT;
-- INSTANT ROLLBACK: DROP FUNCTION get_captain_group_wallet_summary & set_captain_group_wallet_ad_participation and re-apply #15 functions; Phase-1 wallet stays 100% untouched.
