-- =============================================================================
-- Migration: 20261217160000_restructuring_ad_credibility_3way_bridge.sql
-- Purpose: Safe Gradual Cutover (Strangler Bridge) for Restructuring Pillars (2) & (3)
--          (F-01 neutral advertiser column, F-03 3-way split, F-04 independent vehicles,
--           F-05 permanent retention + purge_expired_72h_trips hardening, F-08 server RPC)
--
-- LAW (99) NON-DESTRUCTIVE GUARANTEE:
--   * ZERO DROP COLUMN on captain_profiles.employment_type (18 external readers preserved)
--   * ZERO DROP COLUMN on profiles.behavior_rating (4 external readers preserved)
--   * ZERO deletion of public.reviews or legacy rank triggers (instant rollback safety)
--   * Apply ONLY after human engineer verifies STAGE_A live DB snapshot.
--
-- INSTANT ROLLBACK (if needed after staging verification):
--   DROP FUNCTION IF EXISTS public.submit_captain_ad_rating(uuid, uuid, uuid, text, text, text, boolean);
--   DROP TABLE IF EXISTS public.ad_credibility_ratings;
--   DROP TABLE IF EXISTS public.ad_listing_credibility_scores;
--   DROP TABLE IF EXISTS public.vehicle_ad_fingerprints;
--   DROP TABLE IF EXISTS public.captain_ad_fingerprints;
--   DROP TABLE IF EXISTS public.vehicle_captain_assignments;
--   DROP TABLE IF EXISTS public.vehicles;
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. F-01: Neutral constitutional advertiser capacity column (non-destructive)
-- ---------------------------------------------------------------------------
ALTER TABLE public.captain_profiles
  ADD COLUMN IF NOT EXISTS advertiser_capacity text NOT NULL DEFAULT 'INDEPENDENT_ADVERTISER';

COMMENT ON COLUMN public.captain_profiles.advertiser_capacity IS
  'Constitutional identity: captain is an independent digital advertiser, never an employee (replaces legacy employment_type gradually).';

-- ---------------------------------------------------------------------------
-- 2. F-04: Independent Vehicles entity & assignment history (portable vehicle_id)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  plate_number text NOT NULL,
  normalized_plate text GENERATED ALWAYS AS (upper(trim(plate_number))) STORED,
  vehicle_type text,
  vehicle_brand text,
  vehicle_model text,
  vehicle_year integer,
  current_captain_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicles_normalized_plate_unique UNIQUE (normalized_plate)
);

CREATE INDEX IF NOT EXISTS idx_vehicles_current_captain
  ON public.vehicles (current_captain_id);

ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vehicles_select_owner_or_admin ON public.vehicles;
CREATE POLICY vehicles_select_owner_or_admin
  ON public.vehicles FOR SELECT TO authenticated
  USING (current_captain_id = (SELECT auth.uid()) OR public.is_admin());

CREATE TABLE IF NOT EXISTS public.vehicle_captain_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  vehicle_id uuid NOT NULL REFERENCES public.vehicles(id) ON DELETE CASCADE,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  assigned_at timestamptz NOT NULL DEFAULT now(),
  unassigned_at timestamptz
);

CREATE INDEX IF NOT EXISTS idx_vca_vehicle_id ON public.vehicle_captain_assignments (vehicle_id);
CREATE INDEX IF NOT EXISTS idx_vca_captain_id ON public.vehicle_captain_assignments (captain_id);

ALTER TABLE public.vehicle_captain_assignments ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS vca_select_owner_or_admin ON public.vehicle_captain_assignments;
CREATE POLICY vca_select_owner_or_admin
  ON public.vehicle_captain_assignments FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

-- Idempotent backfill of existing captain vehicles by unique normalized plate
INSERT INTO public.vehicles (plate_number, vehicle_type, vehicle_brand, vehicle_model, vehicle_year, current_captain_id)
SELECT DISTINCT ON (upper(trim(cp.plate_number)))
  trim(cp.plate_number),
  cp.vehicle_type,
  cp.vehicle_brand,
  cp.vehicle_model,
  cp.vehicle_year,
  cp.id
FROM public.captain_profiles cp
WHERE cp.plate_number IS NOT NULL AND trim(cp.plate_number) <> ''
ON CONFLICT (normalized_plate) DO NOTHING;

-- ---------------------------------------------------------------------------
-- 3. F-03 / F-05 / F-09: Permanent Silent 3-Way Split Tables (immune to 72h purge)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.captain_ad_fingerprints (
  captain_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  positive_count integer NOT NULL DEFAULT 0,
  negative_count integer NOT NULL DEFAULT 0,
  total_count integer NOT NULL DEFAULT 0,
  credibility_ratio numeric(5,4) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.vehicle_ad_fingerprints (
  vehicle_id uuid PRIMARY KEY REFERENCES public.vehicles(id) ON DELETE CASCADE,
  positive_count integer NOT NULL DEFAULT 0,
  negative_count integer NOT NULL DEFAULT 0,
  total_count integer NOT NULL DEFAULT 0,
  credibility_ratio numeric(5,4) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ad_listing_credibility_scores (
  ad_key text PRIMARY KEY,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  positive_count integer NOT NULL DEFAULT 0,
  negative_count integer NOT NULL DEFAULT 0,
  total_count integer NOT NULL DEFAULT 0,
  credibility_ratio numeric(5,4) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ad_credibility_ratings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL,
  reviewer_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  vehicle_id uuid REFERENCES public.vehicles(id) ON DELETE SET NULL,
  ad_key text NOT NULL,
  service_verdict text CHECK (service_verdict IN ('positive', 'negative')),
  vehicle_verdict text CHECK (vehicle_verdict IN ('positive', 'negative')),
  ad_credibility_verdict text CHECK (ad_credibility_verdict IN ('positive', 'negative')),
  gave_heart boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ad_credibility_ratings_idempotent_unique UNIQUE (trip_id, reviewer_id)
);

CREATE INDEX IF NOT EXISTS idx_acr_captain_id ON public.ad_credibility_ratings (captain_id);
CREATE INDEX IF NOT EXISTS idx_acr_vehicle_id ON public.ad_credibility_ratings (vehicle_id);

ALTER TABLE public.captain_ad_fingerprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicle_ad_fingerprints ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_listing_credibility_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_credibility_ratings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS captain_ad_fp_select_own_or_admin ON public.captain_ad_fingerprints;
CREATE POLICY captain_ad_fp_select_own_or_admin
  ON public.captain_ad_fingerprints FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS vehicle_ad_fp_select_admin ON public.vehicle_ad_fingerprints;
CREATE POLICY vehicle_ad_fp_select_admin
  ON public.vehicle_ad_fingerprints FOR SELECT TO authenticated
  USING (public.is_admin());

DROP POLICY IF EXISTS ad_listing_scores_select_own_or_admin ON public.ad_listing_credibility_scores;
CREATE POLICY ad_listing_scores_select_own_or_admin
  ON public.ad_listing_credibility_scores FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS acr_select_admin_only ON public.ad_credibility_ratings;
CREATE POLICY acr_select_admin_only
  ON public.ad_credibility_ratings FOR SELECT TO authenticated
  USING (public.is_admin());

-- ---------------------------------------------------------------------------
-- 4. F-05 Hardening: Restrict purge_expired_72h_trips() to service_role ONLY
-- ---------------------------------------------------------------------------
DO $$
BEGIN
  IF to_regprocedure('public.purge_expired_72h_trips()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.purge_expired_72h_trips() FROM PUBLIC, anon, authenticated;
    GRANT EXECUTE ON FUNCTION public.purge_expired_72h_trips() TO service_role;
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 5. F-08 Server-Authoritative Silent 3-Way Split RPC (service_role only)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.submit_captain_ad_rating(
  p_trip_id uuid,
  p_reviewer_id uuid,
  p_captain_id uuid,
  p_service_verdict text,
  p_vehicle_verdict text,
  p_ad_credibility_verdict text,
  p_gave_heart boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_vehicle_id uuid;
  v_plate text;
  v_ad_key text;
  v_inserted_id uuid;
BEGIN
  IF p_trip_id IS NULL OR p_reviewer_id IS NULL OR p_captain_id IS NULL THEN
    RAISE EXCEPTION 'invalid_rating_arguments';
  END IF;

  -- Resolve or create independent vehicle entity for captain's current plate
  SELECT trim(cp.plate_number) INTO v_plate
  FROM public.captain_profiles cp
  WHERE cp.id = p_captain_id;

  IF v_plate IS NOT NULL AND v_plate <> '' THEN
    INSERT INTO public.vehicles (plate_number, current_captain_id)
    VALUES (v_plate, p_captain_id)
    ON CONFLICT (normalized_plate) DO UPDATE
      SET current_captain_id = EXCLUDED.current_captain_id,
          updated_at = now()
    RETURNING id INTO v_vehicle_id;
  END IF;

  v_ad_key := 'AD-' || p_captain_id::text;

  -- Idempotent permanent insertion (immune to 72h trip purge)
  INSERT INTO public.ad_credibility_ratings (
    trip_id, reviewer_id, captain_id, vehicle_id, ad_key,
    service_verdict, vehicle_verdict, ad_credibility_verdict, gave_heart
  ) VALUES (
    p_trip_id, p_reviewer_id, p_captain_id, v_vehicle_id, v_ad_key,
    p_service_verdict, p_vehicle_verdict, p_ad_credibility_verdict, coalesce(p_gave_heart, false)
  )
  ON CONFLICT (trip_id, reviewer_id) DO NOTHING
  RETURNING id INTO v_inserted_id;

  IF v_inserted_id IS NULL THEN
    RETURN jsonb_build_object('status', 'duplicate');
  END IF;

  -- Stream 1: Captain independent permanent fingerprint (travels with captain)
  IF p_service_verdict IN ('positive', 'negative') THEN
    INSERT INTO public.captain_ad_fingerprints (captain_id, positive_count, negative_count, total_count, credibility_ratio, updated_at)
    VALUES (
      p_captain_id,
      CASE WHEN p_service_verdict = 'positive' THEN 1 ELSE 0 END,
      CASE WHEN p_service_verdict = 'negative' THEN 1 ELSE 0 END,
      1,
      CASE WHEN p_service_verdict = 'positive' THEN 1.0000 ELSE 0.0000 END,
      now()
    )
    ON CONFLICT (captain_id) DO UPDATE SET
      positive_count = captain_ad_fingerprints.positive_count + CASE WHEN p_service_verdict = 'positive' THEN 1 ELSE 0 END,
      negative_count = captain_ad_fingerprints.negative_count + CASE WHEN p_service_verdict = 'negative' THEN 1 ELSE 0 END,
      total_count = captain_ad_fingerprints.total_count + 1,
      credibility_ratio = round(
        (captain_ad_fingerprints.positive_count + CASE WHEN p_service_verdict = 'positive' THEN 1 ELSE 0 END)::numeric
        / (captain_ad_fingerprints.total_count + 1)::numeric,
        4
      ),
      updated_at = now();
  END IF;

  -- Stream 2: Vehicle independent permanent fingerprint (travels with vehicle, excluded from captain rank)
  IF v_vehicle_id IS NOT NULL AND p_vehicle_verdict IN ('positive', 'negative') THEN
    INSERT INTO public.vehicle_ad_fingerprints (vehicle_id, positive_count, negative_count, total_count, credibility_ratio, updated_at)
    VALUES (
      v_vehicle_id,
      CASE WHEN p_vehicle_verdict = 'positive' THEN 1 ELSE 0 END,
      CASE WHEN p_vehicle_verdict = 'negative' THEN 1 ELSE 0 END,
      1,
      CASE WHEN p_vehicle_verdict = 'positive' THEN 1.0000 ELSE 0.0000 END,
      now()
    )
    ON CONFLICT (vehicle_id) DO UPDATE SET
      positive_count = vehicle_ad_fingerprints.positive_count + CASE WHEN p_vehicle_verdict = 'positive' THEN 1 ELSE 0 END,
      negative_count = vehicle_ad_fingerprints.negative_count + CASE WHEN p_vehicle_verdict = 'negative' THEN 1 ELSE 0 END,
      total_count = vehicle_ad_fingerprints.total_count + 1,
      credibility_ratio = round(
        (vehicle_ad_fingerprints.positive_count + CASE WHEN p_vehicle_verdict = 'positive' THEN 1 ELSE 0 END)::numeric
        / (vehicle_ad_fingerprints.total_count + 1)::numeric,
        4
      ),
      updated_at = now();
  END IF;

  -- Stream 3: Ad Credibility & Reality-Match permanent score (feeds 20% rank axis)
  IF p_ad_credibility_verdict IN ('positive', 'negative') THEN
    INSERT INTO public.ad_listing_credibility_scores (ad_key, captain_id, positive_count, negative_count, total_count, credibility_ratio, updated_at)
    VALUES (
      v_ad_key,
      p_captain_id,
      CASE WHEN p_ad_credibility_verdict = 'positive' THEN 1 ELSE 0 END,
      CASE WHEN p_ad_credibility_verdict = 'negative' THEN 1 ELSE 0 END,
      1,
      CASE WHEN p_ad_credibility_verdict = 'positive' THEN 1.0000 ELSE 0.0000 END,
      now()
    )
    ON CONFLICT (ad_key) DO UPDATE SET
      positive_count = ad_listing_credibility_scores.positive_count + CASE WHEN p_ad_credibility_verdict = 'positive' THEN 1 ELSE 0 END,
      negative_count = ad_listing_credibility_scores.negative_count + CASE WHEN p_ad_credibility_verdict = 'negative' THEN 1 ELSE 0 END,
      total_count = ad_listing_credibility_scores.total_count + 1,
      credibility_ratio = round(
        (ad_listing_credibility_scores.positive_count + CASE WHEN p_ad_credibility_verdict = 'positive' THEN 1 ELSE 0 END)::numeric
        / (ad_listing_credibility_scores.total_count + 1)::numeric,
        4
      ),
      updated_at = now();
  END IF;

  RETURN jsonb_build_object(
    'status', 'accepted_3way_split',
    'rating_id', v_inserted_id,
    'vehicle_id', v_vehicle_id,
    'ad_key', v_ad_key
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_captain_ad_rating(uuid, uuid, uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_captain_ad_rating(uuid, uuid, uuid, text, text, text, boolean) TO service_role;

COMMIT;
