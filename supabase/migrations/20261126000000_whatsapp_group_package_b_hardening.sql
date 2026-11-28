-- =============================================================================
-- Migration: 20261126000000_whatsapp_group_package_b_hardening.sql
-- Stage: CMD-WG-CAPTAIN-HARDENING-B (Package B SQL Hardening)
-- Reference: WhatsApp Group Special Referral Link Sovereign Law (Art. 1-47)
-- Strict Scope:
--   1. Enforce live leader eligibility (active CAPTAIN/DRIVER, non-banned,
--      non-suspended, and free of ACCOUNT_SUSPENDED in rank_audit_log) inside
--      join_whatsapp_group_by_code, confirm_whatsapp_group_switch,
--      record_whatsapp_group_completed_trip, and get_my_whatsapp_group_leader_minutes.
--   2. Harden record_whatsapp_group_completed_trip against NULL started_at by
--      falling back cleanly to coalesce(started_at, arrived_at, accepted_at)
--      without ever inventing now()/created_at.
--   Zero triggers or mutations on public.profiles, zero FK on ride_requests or
--   trips_72h_ledger, and zero edits to radar consumption or core tables.
-- =============================================================================

BEGIN;

-- 1. Server-side leader eligibility helper (read-only lookup on profiles)
CREATE OR REPLACE FUNCTION public.is_whatsapp_group_leader_eligible(p_leader_id uuid) RETURNS boolean
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_role text;
  v_status text;
  v_audit_log text[];
BEGIN
  IF p_leader_id IS NULL THEN
    RETURN false;
  END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), rank_audit_log
  INTO v_role, v_status, v_audit_log
  FROM public.profiles
  WHERE id = p_leader_id;

  IF v_role IS NULL OR v_role NOT IN ('CAPTAIN', 'DRIVER') THEN
    RETURN false;
  END IF;
  IF v_status IN ('BANNED', 'SUSPENDED') OR 'ACCOUNT_SUSPENDED' = ANY(coalesce(v_audit_log, '{}'::text[])) THEN
    RETURN false;
  END IF;
  RETURN true;
END;
$$;

-- 2. Harden join_whatsapp_group_by_code against links owned by restricted leaders
CREATE OR REPLACE FUNCTION public.join_whatsapp_group_by_code(p_group_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean_code text := lower(trim(coalesce(p_group_code, '')));
  v_profile_role text; v_profile_status text; v_audit_log text[]; v_member_role text;
  v_target record; v_current record;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'status', 'AUTHENTICATION_REQUIRED'); END IF;
  IF v_clean_code = '' THEN RETURN jsonb_build_object('success', false, 'status', 'MISSING_GROUP_CODE'); END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), rank_audit_log
  INTO v_profile_role, v_profile_status, v_audit_log FROM public.profiles WHERE id = v_uid;

  IF v_profile_role IS NULL THEN RETURN jsonb_build_object('success', false, 'status', 'PROFILE_NOT_FOUND'); END IF;
  IF v_profile_status IN ('BANNED', 'SUSPENDED') OR 'ACCOUNT_SUSPENDED' = ANY(coalesce(v_audit_log, '{}'::text[])) THEN
    RETURN jsonb_build_object('success', false, 'status', 'ACCOUNT_RESTRICTED');
  END IF;
  IF v_profile_role IN ('CAPTAIN', 'DRIVER') THEN v_member_role := 'CAPTAIN';
  ELSIF v_profile_role = 'RIDER' THEN v_member_role := 'RIDER';
  ELSE RETURN jsonb_build_object('success', false, 'status', 'INELIGIBLE_ACCOUNT_ROLE');
  END IF;

  SELECT id, group_code, group_name, leader_captain_id INTO v_target
  FROM public.whatsapp_group_links WHERE lower(group_code) = v_clean_code AND status = 'ACTIVE' LIMIT 1;
  IF NOT FOUND OR NOT public.is_whatsapp_group_leader_eligible(v_target.leader_captain_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'GROUP_NOT_FOUND');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('wg_member:' || v_uid::text));

  SELECT m.group_id, g.group_code, g.group_name, m.joined_at INTO v_current
  FROM public.whatsapp_group_memberships m
  JOIN public.whatsapp_group_links g ON g.id = m.group_id
  WHERE m.user_id = v_uid FOR UPDATE OF m;

  IF NOT FOUND THEN
    INSERT INTO public.whatsapp_group_memberships (user_id, group_id, user_role, joined_at, updated_at)
    VALUES (v_uid, v_target.id, v_member_role, now(), now());
    RETURN jsonb_build_object('success', true, 'status', 'JOINED', 'group_id', v_target.id,
      'group_code', v_target.group_code, 'group_name', v_target.group_name, 'user_role', v_member_role);
  END IF;

  IF v_current.group_id = v_target.id THEN
    RETURN jsonb_build_object('success', true, 'status', 'ALREADY_MEMBER', 'group_id', v_target.id,
      'group_code', v_target.group_code, 'group_name', v_target.group_name, 'user_role', v_member_role);
  END IF;

  RETURN jsonb_build_object(
    'success', false, 'status', 'SWITCH_CONFIRMATION_REQUIRED',
    'current_group_id', v_current.group_id, 'current_group_code', v_current.group_code,
    'current_group_name', v_current.group_name, 'target_group_id', v_target.id,
    'target_group_code', v_target.group_code, 'target_group_name', v_target.group_name
  );
END;
$$;

-- 3. Harden confirm_whatsapp_group_switch against links owned by restricted leaders
CREATE OR REPLACE FUNCTION public.confirm_whatsapp_group_switch(p_target_group_code text, p_confirm boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean_code text := lower(trim(coalesce(p_target_group_code, '')));
  v_profile_role text; v_profile_status text; v_audit_log text[]; v_member_role text;
  v_target record; v_previous_group_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'status', 'AUTHENTICATION_REQUIRED'); END IF;
  IF p_confirm IS NOT TRUE THEN RETURN jsonb_build_object('success', true, 'status', 'KEPT_CURRENT_GROUP'); END IF;
  IF v_clean_code = '' THEN RETURN jsonb_build_object('success', false, 'status', 'MISSING_GROUP_CODE'); END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), rank_audit_log
  INTO v_profile_role, v_profile_status, v_audit_log FROM public.profiles WHERE id = v_uid;

  IF v_profile_role IS NULL OR v_profile_status IN ('BANNED', 'SUSPENDED') OR 'ACCOUNT_SUSPENDED' = ANY(coalesce(v_audit_log, '{}'::text[])) THEN
    RETURN jsonb_build_object('success', false, 'status', 'ACCOUNT_RESTRICTED');
  END IF;
  IF v_profile_role IN ('CAPTAIN', 'DRIVER') THEN v_member_role := 'CAPTAIN';
  ELSIF v_profile_role = 'RIDER' THEN v_member_role := 'RIDER';
  ELSE RETURN jsonb_build_object('success', false, 'status', 'INELIGIBLE_ACCOUNT_ROLE');
  END IF;

  SELECT id, group_code, group_name, leader_captain_id INTO v_target
  FROM public.whatsapp_group_links WHERE lower(group_code) = v_clean_code AND status = 'ACTIVE' LIMIT 1;
  IF NOT FOUND OR NOT public.is_whatsapp_group_leader_eligible(v_target.leader_captain_id) THEN
    RETURN jsonb_build_object('success', false, 'status', 'GROUP_NOT_FOUND');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('wg_member:' || v_uid::text));

  SELECT group_id INTO v_previous_group_id FROM public.whatsapp_group_memberships WHERE user_id = v_uid FOR UPDATE;

  INSERT INTO public.whatsapp_group_memberships (user_id, group_id, user_role, joined_at, updated_at)
  VALUES (v_uid, v_target.id, v_member_role, now(), now())
  ON CONFLICT (user_id) DO UPDATE
  SET group_id = EXCLUDED.group_id, user_role = EXCLUDED.user_role, joined_at = now(), updated_at = now();

  RETURN jsonb_build_object(
    'success', true, 'status', 'SWITCHED_GROUP', 'previous_group_id', v_previous_group_id,
    'group_id', v_target.id, 'group_code', v_target.group_code, 'group_name', v_target.group_name,
    'user_role', v_member_role
  );
END;
$$;

-- 4. Harden record_whatsapp_group_completed_trip (started_at fallback + banned leader guard)
CREATE OR REPLACE FUNCTION public.record_whatsapp_group_completed_trip(p_trip_id uuid) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_trip record;
  v_effective_started_at timestamptz;
  v_captain_group_id uuid;
  v_rider_group_id uuid;
  v_group_status text;
  v_group_leader_id uuid;
  v_qualified_seconds integer := 0;
  v_period_month text;
  v_inserted_id uuid;
BEGIN
  IF p_trip_id IS NULL THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'MISSING_TRIP_ID', 'qualified_seconds', 0);
  END IF;

  SELECT id, status, accepted_captain_id, rider_id, started_at, arrived_at, accepted_at, completed_at
  INTO v_trip FROM public.ride_requests WHERE id = p_trip_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'TRIP_NOT_FOUND', 'qualified_seconds', 0);
  END IF;

  IF upper(coalesce(v_trip.status::text, '')) <> 'COMPLETED' THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'TRIP_NOT_COMPLETED', 'qualified_seconds', 0);
  END IF;

  v_effective_started_at := coalesce(v_trip.started_at, v_trip.arrived_at, v_trip.accepted_at);
  IF v_trip.accepted_captain_id IS NULL OR v_trip.rider_id IS NULL
     OR v_trip.accepted_captain_id = v_trip.rider_id
     OR v_effective_started_at IS NULL OR v_trip.completed_at IS NULL
     OR v_trip.completed_at <= v_effective_started_at THEN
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

  SELECT status, leader_captain_id INTO v_group_status, v_group_leader_id
  FROM public.whatsapp_group_links WHERE id = v_captain_group_id;
  IF v_group_status IS DISTINCT FROM 'ACTIVE' OR NOT public.is_whatsapp_group_leader_eligible(v_group_leader_id) THEN
    RETURN jsonb_build_object('credited', false, 'reason', 'GROUP_INACTIVE', 'qualified_seconds', 0);
  END IF;

  v_qualified_seconds := public.compute_non_overlapping_seconds(v_trip.accepted_captain_id, v_effective_started_at, v_trip.completed_at);

  INSERT INTO public.whatsapp_group_trip_dedup (
    trip_id, group_id, captain_id, rider_id, qualified_seconds, started_at, completed_at
  )
  VALUES (
    p_trip_id, v_captain_group_id, v_trip.accepted_captain_id, v_trip.rider_id,
    v_qualified_seconds, v_effective_started_at, v_trip.completed_at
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

-- 5. Harden get_my_whatsapp_group_leader_minutes against restricted leader accounts
CREATE OR REPLACE FUNCTION public.get_my_whatsapp_group_leader_minutes() RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_period_month text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_owned_links integer := 0;
  v_month_seconds bigint := 0;
  v_total_seconds bigint := 0;
BEGIN
  IF v_uid IS NULL OR NOT public.is_whatsapp_group_leader_eligible(v_uid) THEN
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

-- 6. Re-assert least-privilege execution grants
REVOKE ALL ON FUNCTION public.is_whatsapp_group_leader_eligible(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_whatsapp_group_leader_eligible(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.join_whatsapp_group_by_code(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.join_whatsapp_group_by_code(text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.confirm_whatsapp_group_switch(text, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_whatsapp_group_switch(text, boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.record_whatsapp_group_completed_trip(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_whatsapp_group_completed_trip(uuid) TO service_role;
REVOKE ALL ON FUNCTION public.get_my_whatsapp_group_leader_minutes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_whatsapp_group_leader_minutes() TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
