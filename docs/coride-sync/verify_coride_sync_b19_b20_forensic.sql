-- ============================================================================
-- Co-Ride Sync Sector — Staging Verification Script for Batches 19 & 20 (Forensic P0 Fixes)
-- Reference: CMD-FORENSIC-FIX-P0-14
-- Runs entirely inside BEGIN ... ROLLBACK so ZERO persistent rows remain.
-- Verifies all 5 SQL forensic fixes end-to-end on Staging PostgreSQL.
-- ============================================================================

begin;

-- 1. Verify service_role-only grants & hardened proconfig on all b19/b20 RPCs
do $$
declare
  v_fn text;
  v_cfg text[];
  v_rpcs text[] := array[
    'public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text)',
    'public.coride_manual_join_with_location_atomic(uuid, uuid, uuid, text, double precision, double precision, text, double precision, boolean, boolean, timestamptz, text)',
    'public.coride_dropoff_passenger_atomic(uuid, uuid, uuid, integer, integer, integer, integer, numeric, boolean, timestamptz)',
    'public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text)',
    'public.coride_purge_expired_72h_records(integer, integer)',
    'public.coride_upsert_leg_statement_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, integer, integer, numeric, timestamptz, timestamptz, uuid)'
  ];
begin
  foreach v_fn in array v_rpcs loop
    if has_function_privilege('authenticated', v_fn, 'EXECUTE') or has_function_privilege('anon', v_fn, 'EXECUTE') then
      raise exception 'Function % must NOT be executable by anon/authenticated', v_fn;
    end if;
    select proconfig into v_cfg from pg_proc where oid = v_fn::regprocedure;
    if v_cfg is null or not ('search_path=pg_catalog, public' = any(v_cfg))
       or not ('lock_timeout=3s' = any(v_cfg)) or not ('statement_timeout=5s' = any(v_cfg)) then
      raise exception 'Function % missing hardened config: %', v_fn, v_cfg;
    end if;
  end loop;
end;
$$;

-- 2. End-to-end verification of Bugs #1..#5 inside rolled-back transaction
do $$
declare
  v_cap uuid := gen_random_uuid();
  v_other_cap uuid := gen_random_uuid();
  v_rider1 uuid := gen_random_uuid();
  v_rider2 uuid := gen_random_uuid();
  v_bad_corridor jsonb;
  v_created jsonb;
  v_trip uuid;
  v_res1 uuid;
  v_join jsonb;
  v_res2 uuid;
  v_board1 jsonb;
  v_board2 jsonb;
  v_drop2 jsonb;
  v_wrong_owner jsonb;
  v_purge jsonb;
  v_abandoned_trip uuid := gen_random_uuid();
  v_confirmed_pool uuid := gen_random_uuid();
  v_audit_before bigint;
  v_audit_after bigint;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- Bug #2: create_trip rejects CORRIDOR_ENDPOINT_MISMATCH AND persists route_signature + minor units
  v_bad_corridor := public.coride_create_trip_atomic(
    v_cap, 31.9500, 35.9100, 31.9800, 35.9100, '892d0c24903ffff', '892d0c2496bffff',
    array['892d0c24903ffff'], 'poly_b20_test', 'osrm', 'v1', 3300, 420, 45, 3,
    jsonb_build_object('captainId', v_cap::text, 'perKmRate', 0.25, 'perMinuteRate', 0.05, 'minimumFare', 1.5, 'currencyCode', 'JOD', 'minorUnitsPerMajor', 1000, 'agreementVersion', 'b20-v1'),
    '{}'::jsonb, false, 'idem-b20-bad-corridor'
  );
  if (v_bad_corridor->>'code') <> 'CORRIDOR_ENDPOINT_MISMATCH' then
    raise exception 'Expected CORRIDOR_ENDPOINT_MISMATCH, got: %', v_bad_corridor;
  end if;

  v_created := public.coride_create_trip_atomic(
    v_cap, 31.9500, 35.9100, 31.9800, 35.9100, '892d0c24903ffff', '892d0c2496bffff',
    array['892d0c24903ffff', '892d0c2493bffff', '892d0c2496bffff'], 'poly_b20_test', 'osrm', 'v1', 3300, 420, 45, 3,
    jsonb_build_object('captainId', v_cap::text, 'perKmRate', 0.25, 'perMinuteRate', 0.05, 'minimumFare', 1.5, 'currencyCode', 'JOD', 'minorUnitsPerMajor', 1000, 'agreementVersion', 'b20-v1'),
    '{}'::jsonb, false, 'idem-b20-create-ok'
  );
  if coalesce((v_created->>'ok')::boolean, false) is not true or coalesce(v_created->>'route_signature', '') not like 'rsig_%' then
    raise exception 'Merged create_trip failed or missing route_signature: %', v_created;
  end if;
  v_trip := (v_created->>'trip_id')::uuid;

  -- Activate trip & insert rider1 reservation, then test Bug #1 (manual join reading v_trip.polyline)
  update public.coride_trips set status = 'ACTIVE', available_passenger_seats = 2 where id = v_trip;
  update public.coride_captain_states set vehicle_state = 'ON_TRIP' where captain_id = v_cap;
  insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key)
  values (v_trip, v_rider1, 1, 'RESERVED', jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'b20-v1', 'baseFareBeforeDiscount', 1.5), 'idem-b19-res1')
  returning id into v_res1;

  v_join := public.coride_manual_join_with_location_atomic(
    v_trip, v_cap, v_rider2, 'req-b19-r2', 31.9650, 35.9100, '892d0c2493bffff', 40.0, true, true, now(), 'idem-b19-join-ok'
  );
  if coalesce((v_join->>'ok')::boolean, false) is not true or (v_join->>'remaining_seats')::int <> 1 then
    raise exception 'Manual join (v_trip.polyline) failed: %', v_join;
  end if;
  v_res2 := (v_join->>'reservation_id')::uuid;

  -- Bug #3: Board both riders and drop off rider2 -> available_passenger_seats MUST restore 1 -> 2
  v_board1 := public.coride_board_passenger_atomic(v_trip, v_res1, v_cap, 31.9500, 35.9100, 31.9800, 35.9100, 3300, 420, now());
  v_board2 := public.coride_board_passenger_atomic(v_trip, v_res2, v_cap, 31.9650, 35.9100, 31.9750, 35.9100, 1200, 180, now());
  v_drop2 := public.coride_dropoff_passenger_atomic(v_trip, v_res2, v_cap, 200, 1000, 30, 150, 0, true, now());
  if coalesce((v_drop2->>'ok')::boolean, false) is not true or (v_drop2->>'available_passenger_seats')::int <> 2 then
    raise exception 'Dropoff did not restore seat (expected 2): %', v_drop2;
  end if;

  -- Bug #5: 17-arg coride_upsert_leg_statement_atomic rejects foreign captain
  v_wrong_owner := public.coride_upsert_leg_statement_atomic(
    v_trip, v_res2, v_rider2, 2, 3, 31.9650, 35.9100, 31.9750, 35.9100, 200, 1000, 30, 150, 0,
    now() - interval '5 minutes', now(), v_other_cap
  );
  if (v_wrong_owner->>'code') <> 'UNAUTHORIZED_CAPTAIN' then
    raise exception 'Expected UNAUTHORIZED_CAPTAIN for foreign captain, got: %', v_wrong_owner;
  end if;

  -- Bug #4: 72h purge removes old CONFIRMED pool & abandoned OPEN trip while preserving audit events
  insert into public.coride_trips (
    id, captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats,
    pricing_snapshot, is_private_offplatform, created_at, updated_at
  ) values (
    v_abandoned_trip, v_other_cap, 'OPEN', 31.9500, 35.9100, 31.9800, 35.9100,
    '892d0c24903ffff', '892d0c2496bffff', array['892d0c24903ffff', '892d0c2496bffff'], 'poly_old', 'osrm', 'v1',
    3000, 360, 0, 3, 3, jsonb_build_object('captainId', v_other_cap::text, 'minimumFare', 1.5), false,
    now() - interval '90 hours', now() - interval '90 hours'
  );
  insert into public.coride_scheduled_pool (
    id, requester_id, desired_departure_at, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, requested_seats, pool_status, created_at, expires_at
  ) values (
    v_confirmed_pool, v_rider1, now() - interval '80 hours', 31.9500, 35.9100, 31.9800, 35.9100,
    '892d0c24903ffff', '892d0c2496bffff', 1, 'CONFIRMED', now() - interval '96 hours', now() - interval '78 hours'
  );

  select count(*) into v_audit_before from public.coride_audit_events;
  v_purge := public.coride_purge_expired_72h_records(72, 100);
  select count(*) into v_audit_after from public.coride_audit_events;
  if coalesce((v_purge->>'ok')::boolean, false) is not true
     or (v_purge->>'trips_deleted')::int < 1
     or (v_purge->>'scheduled_pool_deleted')::int < 1
     or v_audit_after < v_audit_before then
    raise exception '72h purge failed or harmed audit events: % (before=%, after=%)', v_purge, v_audit_before, v_audit_after;
  end if;
end;
$$;

rollback;
