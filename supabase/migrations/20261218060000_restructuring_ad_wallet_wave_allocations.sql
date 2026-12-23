-- ============================================================================
-- Migration: 20261218060000_restructuring_ad_wallet_wave_allocations.sql
-- Scope: Operational Corporate Ad Wallet (PKG-01-V2.12 — Safe Gradual Cutover)
-- Law 99: 100% ADDITIVE (ZERO DROP TABLE/COLUMN); active partial unique index;
--   geo adjacency tables; zero-PII service_role RPCs for wallet & uniform trip ads.
-- INSTANT ROLLBACK:
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.get_trip_captain_wallet_ads(uuid, uuid);
--   DROP FUNCTION IF EXISTS public.get_captain_ad_wallet_snapshot(uuid);
--   DROP TABLE IF EXISTS public.captain_ad_wallet_allocations;
--   DROP TABLE IF EXISTS public.geo_governorate_adjacency;
--   DROP TABLE IF EXISTS public.geo_district_adjacency;
--   COMMIT;
-- ============================================================================

BEGIN;

-- 1. Geographic Adjacency Lookup Tables (for 5-tier V2.7/V2.12 geo matching)
CREATE TABLE IF NOT EXISTS public.geo_district_adjacency (
  district_code text NOT NULL,
  adjacent_district_code text NOT NULL,
  country_code text NOT NULL DEFAULT 'JO',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (district_code, adjacent_district_code),
  CHECK (district_code <> adjacent_district_code)
);

CREATE TABLE IF NOT EXISTS public.geo_governorate_adjacency (
  governorate_code text NOT NULL,
  adjacent_governorate_code text NOT NULL,
  country_code text NOT NULL DEFAULT 'JO',
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (governorate_code, adjacent_governorate_code),
  CHECK (governorate_code <> adjacent_governorate_code)
);

ALTER TABLE public.geo_district_adjacency ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geo_governorate_adjacency ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.geo_district_adjacency FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.geo_governorate_adjacency FROM anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'geo_district_adjacency'
      AND policyname = 'geo_district_adjacency_read_auth'
  ) THEN
    CREATE POLICY geo_district_adjacency_read_auth
      ON public.geo_district_adjacency
      FOR SELECT TO authenticated
      USING (true);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'geo_governorate_adjacency'
      AND policyname = 'geo_governorate_adjacency_read_auth'
  ) THEN
    CREATE POLICY geo_governorate_adjacency_read_auth
      ON public.geo_governorate_adjacency
      FOR SELECT TO authenticated
      USING (true);
  END IF;
END $$;

-- 2. Operational Corporate Ad Wallet Allocations (Zero-Duplicate Wave Slots)
CREATE TABLE IF NOT EXISTS public.captain_ad_wallet_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  campaign_id uuid NOT NULL,
  captain_rank text NOT NULL DEFAULT 'BRONZE'
    CHECK (captain_rank IN ('BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND')),
  dose_wave_number integer NOT NULL DEFAULT 1 CHECK (dose_wave_number >= 1),
  geo_scope text NOT NULL DEFAULT 'HOME_DISTRICT',
  status text NOT NULL DEFAULT 'ACTIVE'
    CHECK (status IN ('ACTIVE', 'EXPIRED', 'RELEASED')),
  allocated_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_captain_ad_wallet_active_campaign
  ON public.captain_ad_wallet_allocations (captain_id, campaign_id)
  WHERE status = 'ACTIVE';

CREATE INDEX IF NOT EXISTS idx_captain_ad_wallet_alloc_captain_status
  ON public.captain_ad_wallet_allocations (captain_id, status, dose_wave_number, allocated_at);

CREATE INDEX IF NOT EXISTS idx_captain_ad_wallet_alloc_campaign
  ON public.captain_ad_wallet_allocations (campaign_id, status);

ALTER TABLE public.captain_ad_wallet_allocations ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.captain_ad_wallet_allocations FROM anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'captain_ad_wallet_allocations'
      AND policyname = 'captain_ad_wallet_alloc_select_own_or_admin'
  ) THEN
    CREATE POLICY captain_ad_wallet_alloc_select_own_or_admin
      ON public.captain_ad_wallet_allocations
      FOR SELECT TO authenticated
      USING (auth.uid() = captain_id OR public.is_admin());
  END IF;
END $$;

-- 3. Zero-PII Service-Role RPC: Captain Ad Wallet Snapshot
CREATE OR REPLACE FUNCTION public.get_captain_ad_wallet_snapshot(p_captain_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_rank text := 'BRONZE';
  v_home_district text := '';
  v_home_gov text := '';
  v_adj_districts jsonb := '[]'::jsonb;
  v_adj_govs jsonb := '[]'::jsonb;
  v_qualified_count integer := 0;
  v_allocations jsonb := '[]'::jsonb;
BEGIN
  SELECT
    UPPER(COALESCE(to_jsonb(p)->>'tier', 'BRONZE')),
    COALESCE(to_jsonb(p)->>'home_district', to_jsonb(p)->>'district', ''),
    COALESCE(to_jsonb(p)->>'governorate', '')
  INTO v_rank, v_home_district, v_home_gov
  FROM public.profiles p
  WHERE p.id = p_captain_id;

  IF v_rank NOT IN ('BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND') THEN
    v_rank := 'BRONZE';
  END IF;

  IF v_home_district <> '' THEN
    SELECT COALESCE(jsonb_agg(adjacent_district_code), '[]'::jsonb)
    INTO v_adj_districts
    FROM public.geo_district_adjacency
    WHERE UPPER(district_code) = UPPER(v_home_district);
  END IF;

  IF v_home_gov <> '' THEN
    SELECT COALESCE(jsonb_agg(adjacent_governorate_code), '[]'::jsonb)
    INTO v_adj_govs
    FROM public.geo_governorate_adjacency
    WHERE UPPER(governorate_code) = UPPER(v_home_gov);
  END IF;

  IF to_regclass('public.captain_rider_referrals') IS NOT NULL AND to_regclass('public.ride_requests') IS NOT NULL THEN
    SELECT COUNT(DISTINCT r.rider_id)::integer INTO v_qualified_count
    FROM public.captain_rider_referrals r
    WHERE r.captain_id = p_captain_id AND COALESCE((to_jsonb(r)->>'unlinked_at'), '') = ''
      AND EXISTS (
        SELECT 1 FROM public.ride_requests rr
        WHERE rr.rider_id = r.rider_id AND rr.accepted_captain_id = p_captain_id
          AND UPPER(COALESCE(rr.status::text, '')) IN ('ACCEPTED','ARRIVED','STARTED','TRIP_ACTIVE','IN_PROGRESS','COMPLETED')
      );
  END IF;

  IF to_regclass('public.ad_campaigns') IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'campaignId', a.campaign_id,
        'title', COALESCE(to_jsonb(c)->>'title', to_jsonb(c)->>'headline', ''),
        'posterUrl', COALESCE(to_jsonb(c)->>'poster_url', to_jsonb(c)->>'image_url', to_jsonb(c)->>'media_url'),
        'targetUrl', COALESCE(to_jsonb(c)->>'target_url', to_jsonb(c)->>'action_url', to_jsonb(c)->>'cta_url'),
        'doseWaveNumber', a.dose_wave_number,
        'geoScope', a.geo_scope,
        'allocatedAt', a.allocated_at,
        'expiresAt', a.expires_at
      ) ORDER BY a.dose_wave_number ASC, a.allocated_at ASC
    ), '[]'::jsonb)
    INTO v_allocations
    FROM public.captain_ad_wallet_allocations a
    LEFT JOIN public.ad_campaigns c ON c.id = a.campaign_id
    WHERE a.captain_id = p_captain_id
      AND a.status = 'ACTIVE'
      AND (a.expires_at IS NULL OR a.expires_at > now());
  END IF;

  RETURN jsonb_build_object(
    'captainRank', v_rank,
    'homeDistrict', v_home_district,
    'homeGovernorate', v_home_gov,
    'adjacentDistricts', v_adj_districts,
    'adjacentGovernorates', v_adj_govs,
    'qualifiedSubscribersCount', v_qualified_count,
    'allocations', v_allocations
  );
END;
$$;

-- 4. Zero-PII Service-Role RPC: Uniform Rider Trip Wallet Ads (Zero Discrimination)
CREATE OR REPLACE FUNCTION public.get_trip_captain_wallet_ads(p_trip_id uuid, p_rider_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_captain_id uuid;
  v_trip_status text := '';
  v_ads jsonb := '[]'::jsonb;
BEGIN
  SELECT rr.accepted_captain_id, UPPER(COALESCE(rr.status::text, ''))
  INTO v_captain_id, v_trip_status
  FROM public.ride_requests rr
  WHERE rr.id = p_trip_id
    AND rr.rider_id = p_rider_id;

  IF v_captain_id IS NULL THEN
    RETURN jsonb_build_object('authorized', false, 'tripStatus', '', 'ads', '[]'::jsonb);
  END IF;

  IF to_regclass('public.ad_campaigns') IS NOT NULL THEN
    SELECT COALESCE(jsonb_agg(
      jsonb_build_object(
        'campaignId', a.campaign_id,
        'title', COALESCE(to_jsonb(c)->>'title', to_jsonb(c)->>'headline', ''),
        'posterUrl', COALESCE(to_jsonb(c)->>'poster_url', to_jsonb(c)->>'image_url', to_jsonb(c)->>'media_url'),
        'targetUrl', COALESCE(to_jsonb(c)->>'target_url', to_jsonb(c)->>'action_url', to_jsonb(c)->>'cta_url'),
        'doseWaveNumber', a.dose_wave_number,
        'geoScope', a.geo_scope
      ) ORDER BY a.dose_wave_number ASC, a.allocated_at ASC
    ), '[]'::jsonb)
    INTO v_ads
    FROM public.captain_ad_wallet_allocations a
    LEFT JOIN public.ad_campaigns c ON c.id = a.campaign_id
    WHERE a.captain_id = v_captain_id
      AND a.status = 'ACTIVE'
      AND (a.expires_at IS NULL OR a.expires_at > now());
  END IF;

  RETURN jsonb_build_object('authorized', true, 'tripStatus', v_trip_status, 'ads', v_ads);
END;
$$;

REVOKE ALL ON FUNCTION public.get_captain_ad_wallet_snapshot(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_captain_ad_wallet_snapshot(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.get_trip_captain_wallet_ads(uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_trip_captain_wallet_ads(uuid, uuid) TO service_role;

COMMIT;
