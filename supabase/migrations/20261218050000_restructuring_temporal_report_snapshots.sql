-- =============================================================================
-- Migration: 20261218050000_restructuring_temporal_report_snapshots.sql
-- Purpose: Safe Gradual Cutover (Strangler Bridge) for Pillar (9) Temporal Reports:
--   1. Permanent zero-PII table public.captain_temporal_part_snapshots
--      (fixed 4 parts/month: 1-7, 8-14, 15-21, 22-end; immune to 72h trip purge)
--   2. Strict RLS (SELECT own or admin only; zero client INSERT/UPDATE/DELETE)
--   3. Additive SECURITY DEFINER triggers from ride_requests, ad_credibility_ratings,
--      and favorite_captain_events (keeps vehicle track strictly isolated)
--   4. Read-only service_role RPC public.get_captain_temporal_report(uuid, text)
--
-- LAW (99) NON-DESTRUCTIVE GUARANTEE: ZERO DROP TABLE / ZERO DROP COLUMN.
-- Apply ONLY after human engineer verifies STAGE_A & GitHub smart-radar-core.
--
-- INSTANT ROLLBACK (if needed after staging verification):
--   DROP FUNCTION IF EXISTS public.get_captain_temporal_report(uuid, text);
--   DROP TRIGGER IF EXISTS trg_fav_events_temporal_snapshot ON public.favorite_captain_events;
--   DROP FUNCTION IF EXISTS public.fn_sync_temporal_snapshot_from_favorite();
--   DROP TRIGGER IF EXISTS trg_ad_ratings_temporal_snapshot ON public.ad_credibility_ratings;
--   DROP FUNCTION IF EXISTS public.fn_sync_temporal_snapshot_from_rating();
--   DROP TRIGGER IF EXISTS trg_ride_requests_temporal_snapshot ON public.ride_requests;
--   DROP FUNCTION IF EXISTS public.fn_sync_temporal_snapshot_from_trip();
--   DROP FUNCTION IF EXISTS public.resolve_month_part_number(timestamptz);
--   DROP TABLE IF EXISTS public.captain_temporal_part_snapshots;
-- =============================================================================

BEGIN;

-- 1. Calendar month 4-part resolver (UTC): 1: 1-7, 2: 8-14, 3: 15-21, 4: 22-31
CREATE OR REPLACE FUNCTION public.resolve_month_part_number(p_ts timestamptz)
RETURNS smallint LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE
    WHEN extract(day FROM coalesce(p_ts, now()) AT TIME ZONE 'UTC') <= 7  THEN 1::smallint
    WHEN extract(day FROM coalesce(p_ts, now()) AT TIME ZONE 'UTC') <= 14 THEN 2::smallint
    WHEN extract(day FROM coalesce(p_ts, now()) AT TIME ZONE 'UTC') <= 21 THEN 3::smallint
    ELSE 4::smallint
  END;
$$;

-- 2. Permanent zero-PII temporal snapshots table (immune to 72h trip purge)
CREATE TABLE IF NOT EXISTS public.captain_temporal_part_snapshots (
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  month_key text NOT NULL CHECK (month_key ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  part_number smallint NOT NULL CHECK (part_number BETWEEN 1 AND 4),
  executed_trips_count integer NOT NULL DEFAULT 0 CHECK (executed_trips_count >= 0),
  favorites_added_count integer NOT NULL DEFAULT 0 CHECK (favorites_added_count >= 0),
  favorites_removed_count integer NOT NULL DEFAULT 0 CHECK (favorites_removed_count >= 0),
  captain_positive_count integer NOT NULL DEFAULT 0 CHECK (captain_positive_count >= 0),
  captain_negative_count integer NOT NULL DEFAULT 0 CHECK (captain_negative_count >= 0),
  vehicle_positive_count integer NOT NULL DEFAULT 0 CHECK (vehicle_positive_count >= 0),
  vehicle_negative_count integer NOT NULL DEFAULT 0 CHECK (vehicle_negative_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (captain_id, month_key, part_number)
);

CREATE INDEX IF NOT EXISTS idx_ctps_month_part
  ON public.captain_temporal_part_snapshots (month_key, part_number, captain_id);

ALTER TABLE public.captain_temporal_part_snapshots ENABLE ROW LEVEL SECURITY;

REVOKE INSERT, UPDATE, DELETE ON public.captain_temporal_part_snapshots FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS ctps_select_own_or_admin ON public.captain_temporal_part_snapshots;
CREATE POLICY ctps_select_own_or_admin
  ON public.captain_temporal_part_snapshots FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

-- 3. Trigger A: Executed field trips from public.ride_requests (once per trip entering execution)
CREATE OR REPLACE FUNCTION public.fn_sync_temporal_snapshot_from_trip()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_new text := upper(coalesce(NEW.status::text, ''));
  v_old text := upper(coalesce(OLD.status::text, ''));
  v_month text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_part smallint := public.resolve_month_part_number(now());
BEGIN
  IF NEW.accepted_captain_id IS NOT NULL
     AND v_new IN ('STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE')
     AND v_old NOT IN ('STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE') THEN
    INSERT INTO public.captain_temporal_part_snapshots (captain_id, month_key, part_number, executed_trips_count, updated_at)
    VALUES (NEW.accepted_captain_id, v_month, v_part, 1, now())
    ON CONFLICT (captain_id, month_key, part_number) DO UPDATE
      SET executed_trips_count = captain_temporal_part_snapshots.executed_trips_count + 1, updated_at = now();
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_ride_requests_temporal_snapshot ON public.ride_requests;
CREATE TRIGGER trg_ride_requests_temporal_snapshot
  AFTER UPDATE OF status ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION public.fn_sync_temporal_snapshot_from_trip();

-- 4. Trigger B: Separated captain & isolated vehicle counts from ad_credibility_ratings
CREATE OR REPLACE FUNCTION public.fn_sync_temporal_snapshot_from_rating()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_month text := to_char(coalesce(NEW.created_at, now()) AT TIME ZONE 'UTC', 'YYYY-MM');
  v_part smallint := public.resolve_month_part_number(coalesce(NEW.created_at, now()));
  v_cpos int := CASE WHEN NEW.service_verdict = 'positive' THEN 1 ELSE 0 END;
  v_cneg int := CASE WHEN NEW.service_verdict = 'negative' THEN 1 ELSE 0 END;
  v_vpos int := CASE WHEN NEW.vehicle_verdict = 'positive' THEN 1 ELSE 0 END;
  v_vneg int := CASE WHEN NEW.vehicle_verdict = 'negative' THEN 1 ELSE 0 END;
BEGIN
  IF NEW.captain_id IS NOT NULL AND (v_cpos + v_cneg + v_vpos + v_vneg) > 0 THEN
    INSERT INTO public.captain_temporal_part_snapshots (
      captain_id, month_key, part_number,
      captain_positive_count, captain_negative_count, vehicle_positive_count, vehicle_negative_count, updated_at
    ) VALUES (NEW.captain_id, v_month, v_part, v_cpos, v_cneg, v_vpos, v_vneg, now())
    ON CONFLICT (captain_id, month_key, part_number) DO UPDATE SET
      captain_positive_count = captain_temporal_part_snapshots.captain_positive_count + EXCLUDED.captain_positive_count,
      captain_negative_count = captain_temporal_part_snapshots.captain_negative_count + EXCLUDED.captain_negative_count,
      vehicle_positive_count = captain_temporal_part_snapshots.vehicle_positive_count + EXCLUDED.vehicle_positive_count,
      vehicle_negative_count = captain_temporal_part_snapshots.vehicle_negative_count + EXCLUDED.vehicle_negative_count,
      updated_at = now();
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_ad_ratings_temporal_snapshot ON public.ad_credibility_ratings;
CREATE TRIGGER trg_ad_ratings_temporal_snapshot
  AFTER INSERT ON public.ad_credibility_ratings
  FOR EACH ROW EXECUTE FUNCTION public.fn_sync_temporal_snapshot_from_rating();

-- 5. Trigger C: Favorites added/removed aggregate counters from favorite_captain_events
CREATE OR REPLACE FUNCTION public.fn_sync_temporal_snapshot_from_favorite()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_month text := to_char(coalesce(NEW.created_at, now()) AT TIME ZONE 'UTC', 'YYYY-MM');
  v_part smallint := public.resolve_month_part_number(coalesce(NEW.created_at, now()));
  v_add int := CASE WHEN upper(coalesce(NEW.event_type, '')) = 'ADDED' THEN 1 ELSE 0 END;
  v_rem int := CASE WHEN upper(coalesce(NEW.event_type, '')) = 'REMOVED' THEN 1 ELSE 0 END;
BEGIN
  IF NEW.captain_id IS NOT NULL AND (v_add + v_rem) > 0 THEN
    INSERT INTO public.captain_temporal_part_snapshots (
      captain_id, month_key, part_number, favorites_added_count, favorites_removed_count, updated_at
    ) VALUES (NEW.captain_id, v_month, v_part, v_add, v_rem, now())
    ON CONFLICT (captain_id, month_key, part_number) DO UPDATE SET
      favorites_added_count = captain_temporal_part_snapshots.favorites_added_count + EXCLUDED.favorites_added_count,
      favorites_removed_count = captain_temporal_part_snapshots.favorites_removed_count + EXCLUDED.favorites_removed_count,
      updated_at = now();
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_fav_events_temporal_snapshot ON public.favorite_captain_events;
CREATE TRIGGER trg_fav_events_temporal_snapshot
  AFTER INSERT ON public.favorite_captain_events
  FOR EACH ROW EXECUTE FUNCTION public.fn_sync_temporal_snapshot_from_favorite();

-- 6. Read-only service_role RPC returning zero-PII snapshots for target month + last 6 months
CREATE OR REPLACE FUNCTION public.get_captain_temporal_report(
  p_captain_id uuid,
  p_month_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_month text := coalesce(nullif(trim(p_month_key), ''), to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'));
  v_parts jsonb;
  v_history jsonb;
BEGIN
  IF p_captain_id IS NULL OR v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'invalid_temporal_report_arguments';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'partNumber', s.part_number,
    'executedTripsCount', s.executed_trips_count,
    'favoritesAddedCount', s.favorites_added_count,
    'favoritesRemovedCount', s.favorites_removed_count,
    'captainPositiveCount', s.captain_positive_count,
    'captainNegativeCount', s.captain_negative_count,
    'vehiclePositiveCount', s.vehicle_positive_count,
    'vehicleNegativeCount', s.vehicle_negative_count
  ) ORDER BY s.part_number), '[]'::jsonb)
  INTO v_parts
  FROM public.captain_temporal_part_snapshots s
  WHERE s.captain_id = p_captain_id AND s.month_key = v_month;

  SELECT coalesce(jsonb_agg(row_obj ORDER BY month_key DESC), '[]'::jsonb)
  INTO v_history
  FROM (
    SELECT
      s.month_key,
      jsonb_build_object(
        'monthKey', s.month_key,
        'executedTripsCount', sum(s.executed_trips_count),
        'favoritesNetDelta', sum(s.favorites_added_count) - sum(s.favorites_removed_count),
        'captainPositiveCount', sum(s.captain_positive_count),
        'captainNegativeCount', sum(s.captain_negative_count),
        'vehicleNegativeCount', sum(s.vehicle_negative_count)
      ) AS row_obj
    FROM public.captain_temporal_part_snapshots s
    WHERE s.captain_id = p_captain_id
    GROUP BY s.month_key
    ORDER BY s.month_key DESC
    LIMIT 6
  ) h;

  RETURN jsonb_build_object('monthKey', v_month, 'parts', v_parts, 'historicalMonths', v_history);
END;
$fn$;

REVOKE ALL ON FUNCTION public.get_captain_temporal_report(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_captain_temporal_report(uuid, text) TO service_role;

COMMIT;
