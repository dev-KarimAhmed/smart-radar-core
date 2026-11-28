-- =============================================================================
-- Migration: 20261124010000_whatsapp_group_qualified_minutes.sql
-- Stage: CMD-STAGE-04 (Server-Authoritative Qualified Group Minutes Accounting)
-- Reference: WhatsApp Group Special Referral Link Sovereign Law (Art. 1-47)
-- Strict Scope: Records qualified operational seconds ONLY on COMPLETED trips
--   where captain & rider independently belong to the exact same ACTIVE group;
--   deduplicates per trip_id, clips multi-rider overlapping intervals, updates
--   cumulative & monthly non-financial counters (immune to 72h purge), and
--   exposes a read-only minutes-only RPC for the special link owner.
--   Zero edits to existing radar consumption, trip billing, individual
--   referrals, favorites, captain ranks, or 72h purge routines.
-- =============================================================================

BEGIN;

-- 1. Extend dedup ledger with trip start timestamp for interval overlap clipping
ALTER TABLE public.whatsapp_group_trip_dedup
  ADD COLUMN IF NOT EXISTS started_at timestamptz;

CREATE INDEX IF NOT EXISTS idx_whatsapp_group_trip_dedup_captain_window
  ON public.whatsapp_group_trip_dedup (captain_id, completed_at DESC);

-- 2. Monthly non-financial operational counter (isolated from 72h purge)
CREATE TABLE IF NOT EXISTS public.whatsapp_group_monthly_counters (
  group_id uuid NOT NULL REFERENCES public.whatsapp_group_links (id) ON DELETE RESTRICT,
  period_month text NOT NULL CHECK (period_month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$'),
  total_qualified_seconds bigint NOT NULL DEFAULT 0 CHECK (total_qualified_seconds >= 0),
  qualified_trips_count integer NOT NULL DEFAULT 0 CHECK (qualified_trips_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (group_id, period_month)
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_group_monthly_counters_period
  ON public.whatsapp_group_monthly_counters (period_month, group_id);

ALTER TABLE public.whatsapp_group_monthly_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.whatsapp_group_monthly_counters FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.whatsapp_group_monthly_counters TO authenticated;
GRANT ALL ON TABLE public.whatsapp_group_monthly_counters TO service_role;

DROP POLICY IF EXISTS wgmc_select_leader_or_admin ON public.whatsapp_group_monthly_counters;
CREATE POLICY wgmc_select_leader_or_admin ON public.whatsapp_group_monthly_counters
  FOR SELECT TO authenticated
  USING (
    public.is_admin() OR EXISTS (
      SELECT 1 FROM public.whatsapp_group_links g
      WHERE g.id = whatsapp_group_monthly_counters.group_id
        AND g.leader_captain_id = (SELECT auth.uid())
    )
  );

-- 3. Non-overlapping seconds calculator for a captain's completed trip window
--    Prevents multi-rider overlap inflation (Art. 15) and multi-group assignment.
CREATE OR REPLACE FUNCTION public.compute_non_overlapping_seconds(
  p_captain_id uuid,
  p_started_at timestamptz,
  p_completed_at timestamptz
) RETURNS integer
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  MAX_QUALIFIED_SECONDS constant integer := 14400;
  v_start timestamptz;
  v_end timestamptz;
  v_total_seconds integer;
  v_overlap_seconds integer := 0;
  v_merged_start timestamptz := NULL;
  v_merged_end timestamptz := NULL;
  v_rec record;
  v_clamped_start timestamptz;
  v_clamped_end timestamptz;
BEGIN
  IF p_captain_id IS NULL OR p_started_at IS NULL OR p_completed_at IS NULL OR p_completed_at <= p_started_at THEN
    RETURN 0;
  END IF;

  v_start := p_started_at;
  v_end := least(p_completed_at, p_started_at + make_interval(secs => MAX_QUALIFIED_SECONDS));
  v_total_seconds := greatest(0, floor(EXTRACT(EPOCH FROM (v_end - v_start)))::integer);
  IF v_total_seconds <= 0 THEN RETURN 0; END IF;

  FOR v_rec IN
    SELECT
      coalesce(d.started_at, d.completed_at - make_interval(secs => d.qualified_seconds)) AS iv_start,
      d.completed_at AS iv_end
    FROM public.whatsapp_group_trip_dedup d
    WHERE d.captain_id = p_captain_id
      AND d.qualified_seconds > 0
      AND d.completed_at > v_start
      AND coalesce(d.started_at, d.completed_at - make_interval(secs => d.qualified_seconds)) < v_end
    ORDER BY 1 ASC, 2 ASC
  LOOP
    v_clamped_start := greatest(v_start, v_rec.iv_start);
    v_clamped_end := least(v_end, v_rec.iv_end);
    IF v_clamped_end <= v_clamped_start THEN CONTINUE; END IF;

    IF v_merged_start IS NULL THEN
      v_merged_start := v_clamped_start;
      v_merged_end := v_clamped_end;
    ELSIF v_clamped_start <= v_merged_end THEN
      v_merged_end := greatest(v_merged_end, v_clamped_end);
    ELSE
      v_overlap_seconds := v_overlap_seconds + greatest(0, floor(EXTRACT(EPOCH FROM (v_merged_end - v_merged_start)))::integer);
      v_merged_start := v_clamped_start;
      v_merged_end := v_clamped_end;
    END IF;
  END LOOP;

  IF v_merged_start IS NOT NULL THEN
    v_overlap_seconds := v_overlap_seconds + greatest(0, floor(EXTRACT(EPOCH FROM (v_merged_end - v_merged_start)))::integer);
  END IF;

  RETURN greatest(0, v_total_seconds - v_overlap_seconds);
END;
$$;

-- 4. Server-authoritative completed-trip qualified minutes recorder
CREATE OR REPLACE FUNCTION public.record_whatsapp_group_completed_trip(p_trip_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_trip record;
  v_captain_group_id uuid;
  v_rider_group_id uuid;
  v_group_status text;
  v_qualified_seconds integer := 0;
  v_period_month text;
  v_inserted_id uuid;
BEGIN
  IF p_trip_id IS NULL THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'MISSING_TRIP_ID', 'qualified_seconds', 0);
  END IF;

  SELECT id, status, accepted_captain_id, rider_id, started_at, completed_at
  INTO v_trip FROM public.ride_requests WHERE id = p_trip_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'TRIP_NOT_FOUND', 'qualified_seconds', 0);
  END IF;

  IF upper(coalesce(v_trip.status::text, '')) <> 'COMPLETED' THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'TRIP_NOT_COMPLETED', 'qualified_seconds', 0);
  END IF;

  IF v_trip.accepted_captain_id IS NULL OR v_trip.rider_id IS NULL
     OR v_trip.accepted_captain_id = v_trip.rider_id
     OR v_trip.started_at IS NULL OR v_trip.completed_at IS NULL
     OR v_trip.completed_at <= v_trip.started_at THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'INVALID_TRIP_WINDOW', 'qualified_seconds', 0);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('wg_captain:' || v_trip.accepted_captain_id::text));

  IF EXISTS (SELECT 1 FROM public.whatsapp_group_trip_dedup WHERE trip_id = p_trip_id) THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'ALREADY_RECORDED', 'qualified_seconds', 0);
  END IF;

  SELECT group_id INTO v_captain_group_id FROM public.whatsapp_group_memberships WHERE user_id = v_trip.accepted_captain_id;
  SELECT group_id INTO v_rider_group_id FROM public.whatsapp_group_memberships WHERE user_id = v_trip.rider_id;

  IF v_captain_group_id IS NULL OR v_rider_group_id IS NULL THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'MEMBERSHIP_MISSING', 'qualified_seconds', 0);
  END IF;
  IF v_captain_group_id <> v_rider_group_id THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'GROUP_MISMATCH', 'qualified_seconds', 0);
  END IF;

  SELECT status INTO v_group_status FROM public.whatsapp_group_links WHERE id = v_captain_group_id;
  IF v_group_status IS DISTINCT FROM 'ACTIVE' THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'GROUP_INACTIVE', 'qualified_seconds', 0);
  END IF;

  v_qualified_seconds := public.compute_non_overlapping_seconds(v_trip.accepted_captain_id, v_trip.started_at, v_trip.completed_at);

  INSERT INTO public.whatsapp_group_trip_dedup (
    trip_id, group_id, captain_id, rider_id, qualified_seconds, started_at, completed_at
  )
  VALUES (
    p_trip_id, v_captain_group_id, v_trip.accepted_captain_id, v_trip.rider_id,
    v_qualified_seconds, v_trip.started_at, v_trip.completed_at
  )
  ON CONFLICT (trip_id) DO NOTHING
  RETURNING trip_id INTO v_inserted_id;

  IF v_inserted_id IS NULL THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'ALREADY_RECORDED', 'qualified_seconds', 0);
  END IF;
  IF v_qualified_seconds <= 0 THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'OVERLAPPING_TIME_ALREADY_CREDITED', 'group_id', v_captain_group_id, 'qualified_seconds', 0);
  END IF;

  v_period_month := to_char(v_trip.completed_at AT TIME ZONE 'UTC', 'YYYY-MM');

  INSERT INTO public.whatsapp_group_time_counters (group_id, total_qualified_seconds, qualified_trips_count, updated_at)
  VALUES (v_captain_group_id, v_qualified_seconds, 1, now())
  ON CONFLICT (group_id) DO UPDATE
  SET total_qualified_seconds = public.whatsapp_group_time_counters.total_qualified_seconds + EXCLUDED.total_qualified_seconds,
      qualified_trips_count = public.whatsapp_group_time_counters.qualified_trips_count + 1,
      updated_at = now();

  INSERT INTO public.whatsapp_group_monthly_counters (group_id, period_month, total_qualified_seconds, qualified_trips_count, updated_at)
  VALUES (v_captain_group_id, v_period_month, v_qualified_seconds, 1, now())
  ON CONFLICT (group_id, period_month) DO UPDATE
  SET total_qualified_seconds = public.whatsapp_group_monthly_counters.total_qualified_seconds + EXCLUDED.total_qualified_seconds,
      qualified_trips_count = public.whatsapp_group_monthly_counters.qualified_trips_count + 1,
      updated_at = now();

  RETURN jsonb_build_object(
    'credited', true, 'reason', 'CREDITED', 'group_id', v_captain_group_id,
    'period_month', v_period_month, 'qualified_seconds', v_qualified_seconds
  );
END;
$$;

-- 5. Non-blocking AFTER UPDATE trigger on ride_requests (only on transition to COMPLETED)
CREATE OR REPLACE FUNCTION public.trg_record_whatsapp_group_completed_trip_fn() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  IF upper(coalesce(NEW.status::text, '')) = 'COMPLETED'
     AND upper(coalesce(OLD.status::text, '')) IS DISTINCT FROM 'COMPLETED' THEN
    BEGIN
      PERFORM public.record_whatsapp_group_completed_trip(NEW.id);
    EXCEPTION WHEN OTHERS THEN
      RAISE WARNING '[whatsapp_group_completed_trip] trip %: % (%)', NEW.id, SQLERRM, SQLSTATE;
    END;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_ride_requests_whatsapp_group_minutes ON public.ride_requests;
CREATE TRIGGER trg_ride_requests_whatsapp_group_minutes
  AFTER UPDATE OF status ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION public.trg_record_whatsapp_group_completed_trip_fn();

-- 6. Read-only minutes-only RPC for the special link owner (Art. 16-17)
CREATE OR REPLACE FUNCTION public.get_my_whatsapp_group_leader_minutes() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_period_month text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_owned_links integer := 0;
  v_month_seconds bigint := 0;
  v_total_seconds bigint := 0;
BEGIN
  IF v_uid IS NULL THEN
    RETURN jsonb_build_object('is_group_leader', false, 'period_month', v_period_month,
      'current_month_seconds', 0, 'current_month_minutes', 0, 'total_qualified_seconds', 0, 'total_qualified_minutes', 0);
  END IF;

  SELECT count(*)::integer INTO v_owned_links FROM public.whatsapp_group_links g WHERE g.leader_captain_id = v_uid;
  IF v_owned_links <= 0 THEN
    RETURN jsonb_build_object('is_group_leader', false, 'period_month', v_period_month,
      'current_month_seconds', 0, 'current_month_minutes', 0, 'total_qualified_seconds', 0, 'total_qualified_minutes', 0);
  END IF;

  SELECT coalesce(sum(m.total_qualified_seconds), 0)::bigint INTO v_month_seconds
  FROM public.whatsapp_group_links g
  LEFT JOIN public.whatsapp_group_monthly_counters m ON m.group_id = g.id AND m.period_month = v_period_month
  WHERE g.leader_captain_id = v_uid;

  SELECT coalesce(sum(c.total_qualified_seconds), 0)::bigint INTO v_total_seconds
  FROM public.whatsapp_group_links g
  LEFT JOIN public.whatsapp_group_time_counters c ON c.group_id = g.id
  WHERE g.leader_captain_id = v_uid;

  RETURN jsonb_build_object(
    'is_group_leader', true, 'period_month', v_period_month,
    'current_month_seconds', v_month_seconds, 'current_month_minutes', floor(v_month_seconds / 60.0)::integer,
    'total_qualified_seconds', v_total_seconds, 'total_qualified_minutes', floor(v_total_seconds / 60.0)::integer
  );
END;
$$;

-- 7. Strict function execution privileges
REVOKE ALL ON FUNCTION public.compute_non_overlapping_seconds(uuid, timestamptz, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_non_overlapping_seconds(uuid, timestamptz, timestamptz) TO service_role;
REVOKE ALL ON FUNCTION public.record_whatsapp_group_completed_trip(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_whatsapp_group_completed_trip(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.trg_record_whatsapp_group_completed_trip_fn() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.trg_record_whatsapp_group_completed_trip_fn() TO service_role;
REVOKE ALL ON FUNCTION public.get_my_whatsapp_group_leader_minutes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_whatsapp_group_leader_minutes() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
