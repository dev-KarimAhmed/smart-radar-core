-- Co-Ride Sync Staging Verification Harness for Hardening Batch 18 (b18)
-- Run ONLY on Staging after applying init..b18 migrations in order. Wrapped in BEGIN / ROLLBACK.

begin;

do $$
declare
  v_cap uuid := gen_random_uuid();
  v_rider uuid := gen_random_uuid();
  v_trip uuid := gen_random_uuid();
  v_pool uuid := gen_random_uuid();
  v_res jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- 1. Verify OFFLINE_PRIVATE_TRIP reconnect recovery (STILL_ONGOING vs COMPLETED_OR_ENDED + readiness)
  v_res := public.coride_set_captain_state_atomic(v_cap, 'OFFLINE_PRIVATE_TRIP', null, true, false, false, null, false);
  if coalesce((v_res->>'ok')::boolean, false) <> true then
    raise exception 'Expected OFFLINE_PRIVATE_TRIP set to succeed: %', v_res;
  end if;

  v_res := public.coride_set_captain_state_atomic(v_cap, 'OFFLINE_PRIVATE_TRIP', null, true, false, false, 'STILL_ONGOING', false);
  if v_res->>'recovery_outcome' <> 'STILL_ONGOING_ISOLATED' then
    raise exception 'Expected STILL_ONGOING_ISOLATED recovery outcome: %', v_res;
  end if;

  v_res := public.coride_set_captain_state_atomic(v_cap, 'AVAILABLE', null, false, false, true, 'COMPLETED_OR_ENDED', false);
  if v_res->>'code' <> 'PRIVATE_TRIP_REQUIRES_EXPLICIT_END' then
    raise exception 'Expected readiness gate block when readiness=false: %', v_res;
  end if;

  v_res := public.coride_set_captain_state_atomic(v_cap, 'AVAILABLE', null, false, true, true, 'COMPLETED_OR_ENDED', false);
  if coalesce((v_res->>'ok')::boolean, false) <> true or v_res->>'audit_action' <> 'OFFLINE_PRIVATE_TRIP_RECOVERY' then
    raise exception 'Expected OFFLINE_PRIVATE_TRIP recovery to AVAILABLE: %', v_res;
  end if;

  -- 2. Verify COMPLETED -> OFFLINE_PRIVATE_TRIP requires voluntary override (TS parity)
  insert into public.coride_captain_states (captain_id, vehicle_state, is_private_offplatform)
  values (v_cap, 'COMPLETED', false)
  on conflict (captain_id) do update set vehicle_state = 'COMPLETED', is_private_offplatform = false;

  v_res := public.coride_set_captain_state_atomic(v_cap, 'OFFLINE_PRIVATE_TRIP', null, true, false, false, null, false);
  if v_res->>'code' <> 'VOLUNTARY_CAPTAIN_OVERRIDE_REQUIRED' then
    raise exception 'Expected VOLUNTARY_CAPTAIN_OVERRIDE_REQUIRED: %', v_res;
  end if;

  -- 3. Verify 90-60m in-app scheduled reminder window promotion (0 external push cost)
  insert into public.coride_scheduled_pool (
    id, requester_id, desired_departure_at, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, requested_seats, pool_status, created_at, expires_at, next_transition_at
  ) values (
    v_pool, v_rider, now() + interval '75 minutes', 31.9539, 35.9106, 32.012, 35.875,
    '892d34a9123ffff', '892d34a9567ffff', 1, 'POOLED', now() - interval '10 hours', now() + interval '75 minutes', now() - interval '5 minutes'
  );

  v_res := public.coride_advance_scheduled_reminder_window_atomic(10, 'staging-verify-worker');
  if coalesce((v_res->>'ok')::boolean, false) <> true or coalesce((v_res->>'promoted_count')::int, 0) < 1 or v_res->>'delivery_channel' <> 'IN_APP_ONLY' then
    raise exception 'Expected in-app scheduled reminder promotion: %', v_res;
  end if;

  -- 4. Verify 10-minute trip-end non-forced timer audit RPC
  insert into public.coride_trips (
    id, captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, passenger_seat_capacity, available_passenger_seats, pricing_snapshot
  ) values (
    v_trip, v_cap, 'ACTIVE', 31.9539, 35.9106, 32.012, 35.875,
    '892d34a9123ffff', '892d34a9567ffff', array['892d34a9123ffff'], 'encoded_poly', 'osrm', 'v1',
    8000, 900, 4, 2, '{"currencyCode":"JOD","minimumFare":1.5}'::jsonb
  );

  v_res := public.coride_record_trip_end_timer_audit_atomic(v_cap, v_trip, 'req-p1', 10.5, true, true);
  if coalesce((v_res->>'ok')::boolean, false) <> true or coalesce((v_res->>'silent_forced_termination')::boolean, true) <> false then
    raise exception 'Expected non-forced 10m timer audit success: %', v_res;
  end if;
end $$;

rollback;
