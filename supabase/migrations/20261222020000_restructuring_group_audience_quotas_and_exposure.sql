-- Migration #15: 20261222020000_restructuring_group_audience_quotas_and_exposure.sql
-- V2.42: Separate Group Ad Quotas (UNRANKED = 0, Fail-Closed = 0, Admin Config),
-- Individual Captain Opt-In/Opt-Out (Never Blocks Rider Phones),
-- Zero-PII Deduplicated Group Advertising Audience (COUNT DISTINCT Invite + Favorites),
-- & Atomic Key 4-Stage Rider Exposure Cap Ledger.
-- LAW (99): 100% ADDITIVE / ZERO DROP / ZERO TOUCH TO CORPORATE WALLET (5/10/20/25/50 + 48h), TRIPS, RADAR, ?wg=, CO-RIDE, FINANCIALS.
BEGIN;

-- 1. Separate Group-Ad Quota Config (Independent of Phase-1 Corporate Wallet 5/10/20/25/50; UNRANKED locked to 0)
CREATE TABLE IF NOT EXISTS public.captain_group_ad_quota_config (
  tier text PRIMARY KEY CHECK (tier IN ('UNRANKED', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND')),
  publish_quota integer NOT NULL DEFAULT 0 CHECK (publish_quota >= 0),
  participate_quota integer NOT NULL DEFAULT 0 CHECK (participate_quota >= 0),
  updated_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_unranked_zero_group_ads CHECK (tier <> 'UNRANKED' OR (publish_quota = 0 AND participate_quota = 0))
);
INSERT INTO public.captain_group_ad_quota_config (tier, publish_quota, participate_quota) VALUES ('UNRANKED', 0, 0) ON CONFLICT (tier) DO NOTHING;
ALTER TABLE public.captain_group_ad_quota_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.captain_group_ad_quota_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.captain_group_ad_quota_config TO authenticated; GRANT ALL ON public.captain_group_ad_quota_config TO service_role;
DROP POLICY IF EXISTS captain_group_ad_quota_config_read ON public.captain_group_ad_quota_config;
CREATE POLICY captain_group_ad_quota_config_read ON public.captain_group_ad_quota_config FOR SELECT TO authenticated USING (true);

-- 2. Individual Captain Participation Opt-In / Opt-Out (Own Slot ONLY; Never Blocks Rider Phones)
CREATE TABLE IF NOT EXISTS public.captain_group_ad_participations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL,
  status text NOT NULL CHECK (status IN ('OPTED_IN', 'OPTED_OUT')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (captain_id, campaign_id)
);
CREATE INDEX IF NOT EXISTS idx_captain_group_ad_part_captain_status ON public.captain_group_ad_participations (captain_id, status);
ALTER TABLE public.captain_group_ad_participations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.captain_group_ad_participations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.captain_group_ad_participations TO authenticated; GRANT ALL ON public.captain_group_ad_participations TO service_role;
DROP POLICY IF EXISTS captain_group_ad_part_own_read ON public.captain_group_ad_participations;
CREATE POLICY captain_group_ad_part_own_read ON public.captain_group_ad_participations FOR SELECT TO authenticated USING (captain_id = auth.uid() OR public.is_admin());

CREATE OR REPLACE FUNCTION public.set_captain_group_ad_participation(p_campaign_id uuid, p_opt_in boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_caller uuid := auth.uid(); v_role text; v_status text; v_tier text; v_quota integer := 0; v_used integer := 0;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF p_campaign_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'campaign_id_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), upper(coalesce(tier::text, 'UNRANKED'))
  INTO v_role, v_status, v_tier FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;

  IF NOT coalesce(p_opt_in, false) THEN
    INSERT INTO public.captain_group_ad_participations (captain_id, campaign_id, status, updated_at) VALUES (v_caller, p_campaign_id, 'OPTED_OUT', now())
    ON CONFLICT (captain_id, campaign_id) DO UPDATE SET status = 'OPTED_OUT', updated_at = now();
    RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id, 'status', 'OPTED_OUT', 'blocks_rider_phones', false, 'penalty_applied', 0);
  END IF;

  IF v_tier NOT IN ('BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND') THEN
    RETURN jsonb_build_object('success', false, 'error', 'unranked_zero_quota', 'effective_quota', 0);
  END IF;
  SELECT coalesce(participate_quota, 0) INTO v_quota FROM public.captain_group_ad_quota_config WHERE tier = v_tier;
  v_quota := coalesce(v_quota, 0);
  IF v_quota <= 0 THEN RETURN jsonb_build_object('success', false, 'error', 'group_quota_unconfigured_fail_closed', 'effective_quota', 0); END IF;

  SELECT count(*)::int INTO v_used FROM public.captain_group_ad_participations
  WHERE captain_id = v_caller AND status = 'OPTED_IN' AND campaign_id <> p_campaign_id;
  IF v_used >= v_quota THEN RETURN jsonb_build_object('success', false, 'error', 'group_participate_quota_reached', 'used', v_used, 'effective_quota', v_quota); END IF;

  INSERT INTO public.captain_group_ad_participations (captain_id, campaign_id, status, updated_at) VALUES (v_caller, p_campaign_id, 'OPTED_IN', now())
  ON CONFLICT (captain_id, campaign_id) DO UPDATE SET status = 'OPTED_IN', updated_at = now();
  RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id, 'status', 'OPTED_IN', 'used', v_used + 1, 'effective_quota', v_quota, 'deducts_corporate_wallet', false);
END; $fn$;
REVOKE ALL ON FUNCTION public.set_captain_group_ad_participation(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_captain_group_ad_participation(uuid, boolean) TO authenticated, service_role;

-- 3. Rider Exposure Cap Config & Atomic Key 4-Stage Measurement Ledger
CREATE TABLE IF NOT EXISTS public.ad_exposure_cap_config (
  scope_key text PRIMARY KEY DEFAULT 'GLOBAL',
  max_per_rider_per_hour integer NOT NULL DEFAULT 6 CHECK (max_per_rider_per_hour >= 1),
  max_per_rider_per_day integer NOT NULL DEFAULT 30 CHECK (max_per_rider_per_day >= 1),
  dedup_window_hours integer NOT NULL DEFAULT 24 CHECK (dedup_window_hours >= 1),
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO public.ad_exposure_cap_config (scope_key, max_per_rider_per_hour, max_per_rider_per_day, dedup_window_hours) VALUES ('GLOBAL', 6, 30, 24) ON CONFLICT (scope_key) DO NOTHING;
ALTER TABLE public.ad_exposure_cap_config ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ad_exposure_cap_config FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.ad_exposure_cap_config TO authenticated; GRANT ALL ON public.ad_exposure_cap_config TO service_role;
DROP POLICY IF EXISTS ad_exposure_cap_config_read ON public.ad_exposure_cap_config;
CREATE POLICY ad_exposure_cap_config_read ON public.ad_exposure_cap_config FOR SELECT TO authenticated USING (true);

CREATE TABLE IF NOT EXISTS public.ad_campaign_exposure_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL,
  atomic_key text NOT NULL CHECK (char_length(btrim(atomic_key)) BETWEEN 3 AND 128),
  stage text NOT NULL CHECK (stage IN ('SENT', 'DELIVERED', 'IMPRESSION', 'EXPOSURE')),
  source_captain_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  window_bucket text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (rider_id, atomic_key, stage, window_bucket)
);
CREATE INDEX IF NOT EXISTS idx_ad_exposure_events_rider_stage_time ON public.ad_campaign_exposure_events (rider_id, stage, recorded_at DESC);
ALTER TABLE public.ad_campaign_exposure_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.ad_campaign_exposure_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.ad_campaign_exposure_events TO service_role;

CREATE OR REPLACE FUNCTION public.record_group_ad_exposure_event(
  p_rider_id uuid, p_campaign_id uuid, p_atomic_key text, p_stage text, p_source_captain_id uuid DEFAULT NULL
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_stage text := upper(btrim(coalesce(p_stage, ''))); v_key text := btrim(coalesce(p_atomic_key, ''));
  v_bucket text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD');
  v_cap RECORD; v_hour_cnt integer := 0; v_day_cnt integer := 0; v_inserted uuid;
BEGIN
  IF p_rider_id IS NULL OR p_campaign_id IS NULL OR char_length(v_key) < 3 THEN RETURN jsonb_build_object('recorded', false, 'error', 'invalid_exposure_payload'); END IF;
  IF v_stage NOT IN ('SENT', 'DELIVERED', 'IMPRESSION', 'EXPOSURE') THEN RETURN jsonb_build_object('recorded', false, 'error', 'invalid_measurement_stage'); END IF;
  SELECT max_per_rider_per_hour, max_per_rider_per_day INTO v_cap FROM public.ad_exposure_cap_config WHERE scope_key = 'GLOBAL';

  IF v_stage = 'EXPOSURE' THEN
    SELECT count(*)::int INTO v_hour_cnt FROM public.ad_campaign_exposure_events WHERE rider_id = p_rider_id AND stage = 'EXPOSURE' AND recorded_at >= (now() - INTERVAL '1 hour');
    IF v_hour_cnt >= coalesce(v_cap.max_per_rider_per_hour, 6) THEN RETURN jsonb_build_object('recorded', false, 'capped', true, 'error', 'rider_hourly_exposure_cap_reached'); END IF;
    SELECT count(*)::int INTO v_day_cnt FROM public.ad_campaign_exposure_events WHERE rider_id = p_rider_id AND stage = 'EXPOSURE' AND recorded_at >= (now() - INTERVAL '24 hours');
    IF v_day_cnt >= coalesce(v_cap.max_per_rider_per_day, 30) THEN RETURN jsonb_build_object('recorded', false, 'capped', true, 'error', 'rider_daily_exposure_cap_reached'); END IF;
  END IF;

  INSERT INTO public.ad_campaign_exposure_events (rider_id, campaign_id, atomic_key, stage, source_captain_id, window_bucket)
  VALUES (p_rider_id, p_campaign_id, v_key, v_stage, p_source_captain_id, v_bucket)
  ON CONFLICT (rider_id, atomic_key, stage, window_bucket) DO NOTHING RETURNING id INTO v_inserted;
  IF v_inserted IS NULL THEN RETURN jsonb_build_object('recorded', false, 'duplicate', true, 'atomic_key', v_key, 'stage', v_stage); END IF;
  RETURN jsonb_build_object('recorded', true, 'duplicate', false, 'event_id', v_inserted, 'atomic_key', v_key, 'stage', v_stage);
END; $fn$;
REVOKE ALL ON FUNCTION public.record_group_ad_exposure_event(uuid, uuid, text, text, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_group_ad_exposure_event(uuid, uuid, text, text, uuid) TO service_role;

-- 4. Zero-PII Deduplicated Group Advertising Audience Count (Active Invite-Link Riders U Green-Heart Favorites Only)
CREATE OR REPLACE FUNCTION public.get_captain_group_advertising_audience_count(p_governorate_id integer DEFAULT NULL, p_district_id integer DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_caller uuid := auth.uid(); v_role text; v_status text; v_personal integer := 0; v_group integer := 0; v_captains integer := 1;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')) INTO v_role, v_status FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;

  WITH my_group_captains AS (
    SELECT v_caller AS captain_id
    UNION SELECT m.parent_captain_id FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.parent_captain_id
      WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND m.parent_captain_id IS NOT NULL AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    UNION SELECT m.captain_id FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
      WHERE m.parent_captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
  ),
  audience_edges AS (
    SELECT r.captain_id, r.rider_id FROM public.captain_rider_referrals r JOIN my_group_captains g ON g.captain_id = r.captain_id WHERE r.unlinked_at IS NULL
    UNION SELECT f.captain_id, f.rider_id FROM public.rider_favorite_captains f JOIN my_group_captains g ON g.captain_id = f.captain_id
  ),
  valid_riders AS (
    SELECT ae.captain_id, ae.rider_id FROM audience_edges ae JOIN public.profiles rp ON rp.id = ae.rider_id
    WHERE upper(coalesce(rp.role::text, '')) = 'RIDER' AND upper(coalesce(rp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
      AND (p_governorate_id IS NULL OR rp.governorate_id = p_governorate_id) AND (p_district_id IS NULL OR rp.district_id = p_district_id)
  )
  SELECT (SELECT count(*)::int FROM my_group_captains), (SELECT count(DISTINCT rider_id)::int FROM valid_riders WHERE captain_id = v_caller), (SELECT count(DISTINCT rider_id)::int FROM valid_riders)
  INTO v_captains, v_personal, v_group;

  RETURN jsonb_build_object('success', true, 'layers_included', 2, 'active_group_captains_count', v_captains, 'personal_unique_riders', v_personal, 'group_unique_riders', v_group, 'contains_pii', false, 'transient_riders_included', false);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_group_advertising_audience_count(integer, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_group_advertising_audience_count(integer, integer) TO authenticated, service_role;

COMMIT;
-- INSTANT ROLLBACK: DROP FUNCTION/TABLE objects created in this file; Phase-1 wallet & tables stay 100% untouched.
