-- =============================================================================
-- Migration: 20261218040000_restructuring_vehicle_isolation_and_activity_counters.sql
-- Purpose: Safe Gradual Cutover (Strangler Bridge) for Pillars (4) & (5):
--   1. Hard Vehicle Firewall in recompute_profile_scores (0% vehicle blend in captain rank)
--   2. Active vehicle_captain_assignments lifecycle tracking & backfill
--   3. is_verified_negative flag + captain/date index on ad_credibility_ratings
--   4. Permanent captain_activity_period_counters (immune to 72h purge, zero PII)
--
-- LAW (99) NON-DESTRUCTIVE GUARANTEE: ZERO DROP TABLE / ZERO DROP COLUMN.
-- Apply ONLY after human engineer verifies STAGE_A & GitHub smart-radar-core.
--
-- INSTANT ROLLBACK (if needed after staging verification):
--   DROP TRIGGER IF EXISTS trg_ride_requests_captain_activity_counter ON public.ride_requests;
--   DROP FUNCTION IF EXISTS public.trg_increment_captain_activity_counter();
--   DROP TABLE IF EXISTS public.captain_activity_period_counters;
--   DROP INDEX IF EXISTS public.idx_acr_captain_created;
--   ALTER TABLE public.ad_credibility_ratings DROP COLUMN IF EXISTS is_verified_negative;
-- =============================================================================

BEGIN;

-- 1. Hard Vehicle Firewall in recompute_profile_scores(uuid)
--    Vehicle score stays independent in profiles.vehicle_rating; captain rating/trust_score = captain axis ONLY.
CREATE OR REPLACE FUNCTION public.recompute_profile_scores(p_profile_id uuid)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_role text; v_is_captain boolean; v_block text;
  v_behaviour_sum numeric := 0; v_behaviour_count integer := 0;
  v_vehicle_sum numeric := 0; v_vehicle_count integer := 0;
  v_hearts integer := 0; v_behaviour numeric; v_vehicle numeric; v_composite numeric;
  v_engine_before text := coalesce(current_setting('radar.rank_engine', true), '');
BEGIN
  IF p_profile_id IS NULL THEN RETURN; END IF;

  SELECT upper(coalesce(role::text, '')) INTO v_role
  FROM public.profiles WHERE id = p_profile_id FOR UPDATE;
  IF NOT found THEN RETURN; END IF;

  v_is_captain := v_role IN ('CAPTAIN', 'DRIVER');
  v_block := CASE WHEN v_is_captain THEN 'captain' ELSE 'rider' END;

  SELECT
    coalesce(sum(s.behaviour), 0), count(s.behaviour),
    coalesce(sum(s.vehicle), 0), count(s.vehicle),
    count(DISTINCT s.reviewer_id) FILTER (WHERE s.gave_heart)
  INTO v_behaviour_sum, v_behaviour_count, v_vehicle_sum, v_vehicle_count, v_hearts
  FROM (
    SELECT r.reviewer_id, coalesce(r.gave_heart, false) AS gave_heart,
      public.sovereign_stars_to_rating(r.detailed_stars -> v_block) AS behaviour,
      CASE WHEN v_is_captain THEN public.sovereign_stars_to_rating(r.detailed_stars -> 'vehicle') ELSE NULL END AS vehicle
    FROM public.reviews r WHERE r.reviewee_id = p_profile_id
  ) s;

  v_behaviour := CASE WHEN v_behaviour_count > 0 THEN round(v_behaviour_sum / v_behaviour_count, 2) END;
  v_vehicle   := CASE WHEN v_vehicle_count > 0 THEN round(v_vehicle_sum / v_vehicle_count, 2) END;

  -- Pillar (4) Constitutional Firewall: vehicle score NEVER enters captain rating/rank.
  v_composite := v_behaviour;

  PERFORM set_config('radar.rank_engine', 'on', true);
  UPDATE public.profiles p
  SET rating_sum = v_behaviour_sum, rating_count = v_behaviour_count, behavior_rating = coalesce(v_behaviour, 0),
      vehicle_rating_sum = v_vehicle_sum, vehicle_rating_count = v_vehicle_count, vehicle_rating = coalesce(v_vehicle, 0),
      rating = coalesce(v_composite, p.rating), trust_score = coalesce(v_composite, p.trust_score),
      heart_count = CASE WHEN v_is_captain THEN v_hearts ELSE p.heart_count END, updated_at = now()
  WHERE p.id = p_profile_id;
  PERFORM set_config('radar.rank_engine', v_engine_before, true);
END;
$fn$;

REVOKE ALL ON FUNCTION public.recompute_profile_scores(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recompute_profile_scores(uuid) TO service_role;

-- 2. Verified negative marker & captain/time index on ad_credibility_ratings
ALTER TABLE public.ad_credibility_ratings
  ADD COLUMN IF NOT EXISTS is_verified_negative boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS idx_acr_captain_created
  ON public.ad_credibility_ratings (captain_id, created_at DESC);

-- 3. Active vehicle_captain_assignments backfill & transfer-safe RPC update
INSERT INTO public.vehicle_captain_assignments (vehicle_id, captain_id, assigned_at)
SELECT v.id, v.current_captain_id, coalesce(v.updated_at, now())
FROM public.vehicles v
WHERE v.current_captain_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM public.vehicle_captain_assignments a
    WHERE a.vehicle_id = v.id AND a.captain_id = v.current_captain_id AND a.unassigned_at IS NULL
  );

CREATE OR REPLACE FUNCTION public.submit_captain_ad_rating(
  p_trip_id uuid, p_reviewer_id uuid, p_captain_id uuid,
  p_service_verdict text, p_vehicle_verdict text, p_ad_credibility_verdict text,
  p_gave_heart boolean DEFAULT false
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_vehicle_id uuid; v_plate text; v_ad_key text; v_inserted_id uuid; v_safe_ad_verdict text;
BEGIN
  IF p_trip_id IS NULL OR p_reviewer_id IS NULL OR p_captain_id IS NULL THEN
    RAISE EXCEPTION 'invalid_rating_arguments';
  END IF;

  -- Pillar (4) Firewall: ad credibility verdict strictly excludes vehicle verdict.
  v_safe_ad_verdict := CASE WHEN p_service_verdict IN ('positive', 'negative') THEN p_service_verdict ELSE NULL END;

  SELECT trim(cp.plate_number) INTO v_plate FROM public.captain_profiles cp WHERE cp.id = p_captain_id;
  IF v_plate IS NOT NULL AND v_plate <> '' THEN
    INSERT INTO public.vehicles (plate_number, current_captain_id)
    VALUES (v_plate, p_captain_id)
    ON CONFLICT (normalized_plate) DO UPDATE
      SET current_captain_id = EXCLUDED.current_captain_id, updated_at = now()
    RETURNING id INTO v_vehicle_id;

    UPDATE public.vehicle_captain_assignments SET unassigned_at = now()
    WHERE vehicle_id = v_vehicle_id AND captain_id <> p_captain_id AND unassigned_at IS NULL;

    IF NOT EXISTS (
      SELECT 1 FROM public.vehicle_captain_assignments
      WHERE vehicle_id = v_vehicle_id AND captain_id = p_captain_id AND unassigned_at IS NULL
    ) THEN
      INSERT INTO public.vehicle_captain_assignments (vehicle_id, captain_id) VALUES (v_vehicle_id, p_captain_id);
    END IF;
  END IF;

  v_ad_key := 'AD-' || p_captain_id::text;
  INSERT INTO public.ad_credibility_ratings (
    trip_id, reviewer_id, captain_id, vehicle_id, ad_key,
    service_verdict, vehicle_verdict, ad_credibility_verdict, gave_heart, is_verified_negative
  ) VALUES (
    p_trip_id, p_reviewer_id, p_captain_id, v_vehicle_id, v_ad_key,
    p_service_verdict, p_vehicle_verdict, v_safe_ad_verdict, coalesce(p_gave_heart, false),
    (p_service_verdict = 'negative')
  )
  ON CONFLICT (trip_id, reviewer_id) DO NOTHING
  RETURNING id INTO v_inserted_id;

  IF v_inserted_id IS NULL THEN RETURN jsonb_build_object('status', 'duplicate'); END IF;

  IF p_service_verdict IN ('positive', 'negative') THEN
    INSERT INTO public.captain_ad_fingerprints (captain_id, positive_count, negative_count, total_count, credibility_ratio, updated_at)
    VALUES (p_captain_id, CASE WHEN p_service_verdict = 'positive' THEN 1 ELSE 0 END, CASE WHEN p_service_verdict = 'negative' THEN 1 ELSE 0 END, 1, CASE WHEN p_service_verdict = 'positive' THEN 1.0000 ELSE 0.0000 END, now())
    ON CONFLICT (captain_id) DO UPDATE SET
      positive_count = captain_ad_fingerprints.positive_count + CASE WHEN p_service_verdict = 'positive' THEN 1 ELSE 0 END,
      negative_count = captain_ad_fingerprints.negative_count + CASE WHEN p_service_verdict = 'negative' THEN 1 ELSE 0 END,
      total_count = captain_ad_fingerprints.total_count + 1,
      credibility_ratio = round((captain_ad_fingerprints.positive_count + CASE WHEN p_service_verdict = 'positive' THEN 1 ELSE 0 END)::numeric / (captain_ad_fingerprints.total_count + 1)::numeric, 4),
      updated_at = now();
  END IF;

  IF v_vehicle_id IS NOT NULL AND p_vehicle_verdict IN ('positive', 'negative') THEN
    INSERT INTO public.vehicle_ad_fingerprints (vehicle_id, positive_count, negative_count, total_count, credibility_ratio, updated_at)
    VALUES (v_vehicle_id, CASE WHEN p_vehicle_verdict = 'positive' THEN 1 ELSE 0 END, CASE WHEN p_vehicle_verdict = 'negative' THEN 1 ELSE 0 END, 1, CASE WHEN p_vehicle_verdict = 'positive' THEN 1.0000 ELSE 0.0000 END, now())
    ON CONFLICT (vehicle_id) DO UPDATE SET
      positive_count = vehicle_ad_fingerprints.positive_count + CASE WHEN p_vehicle_verdict = 'positive' THEN 1 ELSE 0 END,
      negative_count = vehicle_ad_fingerprints.negative_count + CASE WHEN p_vehicle_verdict = 'negative' THEN 1 ELSE 0 END,
      total_count = vehicle_ad_fingerprints.total_count + 1,
      credibility_ratio = round((vehicle_ad_fingerprints.positive_count + CASE WHEN p_vehicle_verdict = 'positive' THEN 1 ELSE 0 END)::numeric / (vehicle_ad_fingerprints.total_count + 1)::numeric, 4),
      updated_at = now();
  END IF;

  IF v_safe_ad_verdict IN ('positive', 'negative') THEN
    INSERT INTO public.ad_listing_credibility_scores (ad_key, captain_id, positive_count, negative_count, total_count, credibility_ratio, updated_at)
    VALUES (v_ad_key, p_captain_id, CASE WHEN v_safe_ad_verdict = 'positive' THEN 1 ELSE 0 END, CASE WHEN v_safe_ad_verdict = 'negative' THEN 1 ELSE 0 END, 1, CASE WHEN v_safe_ad_verdict = 'positive' THEN 1.0000 ELSE 0.0000 END, now())
    ON CONFLICT (ad_key) DO UPDATE SET
      positive_count = ad_listing_credibility_scores.positive_count + CASE WHEN v_safe_ad_verdict = 'positive' THEN 1 ELSE 0 END,
      negative_count = ad_listing_credibility_scores.negative_count + CASE WHEN v_safe_ad_verdict = 'negative' THEN 1 ELSE 0 END,
      total_count = ad_listing_credibility_scores.total_count + 1,
      credibility_ratio = round((ad_listing_credibility_scores.positive_count + CASE WHEN v_safe_ad_verdict = 'positive' THEN 1 ELSE 0 END)::numeric / (ad_listing_credibility_scores.total_count + 1)::numeric, 4),
      updated_at = now();
  END IF;

  RETURN jsonb_build_object('status', 'accepted_3way_split', 'rating_id', v_inserted_id, 'vehicle_id', v_vehicle_id, 'ad_key', v_ad_key);
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_captain_ad_rating(uuid, uuid, uuid, text, text, text, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.submit_captain_ad_rating(uuid, uuid, uuid, text, text, text, boolean) TO service_role;

-- 4. Permanent Captain Activity Period Counters (immune to 72h purge, zero PII)
CREATE TABLE IF NOT EXISTS public.captain_activity_period_counters (
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  month_key text NOT NULL,
  executed_trips_count integer NOT NULL DEFAULT 0 CHECK (executed_trips_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (captain_id, month_key)
);

ALTER TABLE public.captain_activity_period_counters ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS capc_select_own_or_admin ON public.captain_activity_period_counters;
CREATE POLICY capc_select_own_or_admin
  ON public.captain_activity_period_counters FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

CREATE OR REPLACE FUNCTION public.trg_increment_captain_activity_counter()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_new text := upper(coalesce(NEW.status::text, ''));
  v_old text := upper(coalesce(OLD.status::text, ''));
BEGIN
  IF NEW.accepted_captain_id IS NOT NULL
     AND v_new IN ('STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE')
     AND v_old NOT IN ('STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE') THEN
    INSERT INTO public.captain_activity_period_counters (captain_id, month_key, executed_trips_count, updated_at)
    VALUES (NEW.accepted_captain_id, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 1, now())
    ON CONFLICT (captain_id, month_key) DO UPDATE
      SET executed_trips_count = captain_activity_period_counters.executed_trips_count + 1, updated_at = now();
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_ride_requests_captain_activity_counter ON public.ride_requests;
CREATE TRIGGER trg_ride_requests_captain_activity_counter
  AFTER UPDATE OF status ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION public.trg_increment_captain_activity_counter();

COMMIT;
