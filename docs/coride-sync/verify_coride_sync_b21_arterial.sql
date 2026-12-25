-- ============================================================================
-- Co-Ride Sync Sector — Staging Verification Script for Batch 21 Arterial Fixes
-- Reference: CMD-ARTERIAL-REMEDIATION-B21-16
-- Runs entirely inside BEGIN ... ROLLBACK so ZERO persistent rows remain.
-- Verifies:
--   1) Zero leftover legacy SQL overloads in pg_proc (zero PGRST203 / bypass risk).
--   2) coride_release_seat_atomic rejects COMPLETED & passenger NO_SHOW.
--   3) coride_dropoff_passenger_atomic & coride_upsert_leg_statement_atomic enforce
--      0% discount when solo (no 2nd distinct rider) and read shared_discount_matrix when shared.
--   4) coride_lock_scheduled_captain_atomic atomically creates reservation when p_reservation_id IS NULL.
-- ============================================================================

begin;

-- 1. Verify ZERO multi-overload Co-Ride functions remain & legacy unpatched RPCs are dropped
do $$
declare
  v_dup record;
  v_legacy_count integer;
begin
  for v_dup in
    select p.proname, count(*) as overload_count
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname like 'coride_%'
    group by p.proname having count(*) > 1
  loop
    raise exception 'Overloaded Co-Ride function still exists in pg_proc: % (count=%)', v_dup.proname, v_dup.overload_count;
  end loop;

  select count(*) into v_legacy_count
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.proname in ('coride_upsert_leg_atomic', 'coride_manual_join_atomic');
  if v_legacy_count > 0 then
    raise exception 'Legacy unpatched RPCs were not dropped (count=%)', v_legacy_count;
  end if;
end;
$$;

-- 2. End-to-end verification of release_seat hardening, matrix discount, and atomic LOCK_CAPTAIN
do $$
declare
  v_cap uuid := gen_random_uuid();
  v_cap2 uuid := gen_random_uuid();
  v_rider1 uuid := gen_random_uuid();
  v_rider2 uuid := gen_random_uuid();
  v_rider3 uuid := gen_random_uuid();
  v_trip uuid;
  v_trip2 uuid;
  v_res1 uuid;
  v_res2 uuid;
  v_pool_id uuid;
  v_out jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- Create master trip with 3x3 shared_discount_matrix (cells[0][1] = 20% for 1st rider with 2 concurrent riders)
  v_out := public.coride_create_trip_atomic(
    v_cap, 31.9500, 35.9100, 31.9800, 35.9100, '892d0c24903ffff', '892d0c2496bffff',
    array['892d0c24903ffff', '892d0c2493bffff', '892d0c2496bffff'], 'poly_b21', 'OSRM', 'v1', 4000, 480, 45, 3,
    jsonb_build_object('captainId', v_cap::text, 'perKmRate', 0.5, 'perMinuteRate', 0.0, 'minimumFare', 1.0, 'currencyCode', 'JOD', 'minorUnitsPerMajor', 1000, 'agreementVersion', 'b21-v1'),
    jsonb_build_object('passengerSeatCapacity', 3, 'cells', jsonb_build_array(jsonb_build_array(0, 20, 30), jsonb_build_array(null, 15, 25), jsonb_build_array(null, null, 20))),
    false, 'idem-b21-trip-1'
  );
  if coalesce((v_out->>'ok')::boolean, false) is not true then raise exception 'Trip create failed: %', v_out; end if;
  v_trip := (v_out->>'trip_id')::uuid;

  -- Reserve rider1 & test release_seat restrictions
  v_out := public.coride_reserve_seat_atomic(
    v_trip, v_rider1, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'b21-v1', 'consentRecordedAt', now()::text, 'baseFareBeforeDiscount', 2.0, 'passengerId', v_rider1::text, 'tripId', v_trip::text),
    'idem-b21-res-1'
  );
  v_res1 := (v_out->>'reservation_id')::uuid;

  -- (a) COMPLETED via release_seat MUST fail with USE_DROPOFF_FOR_COMPLETION
  v_out := public.coride_release_seat_atomic(v_res1, v_rider1, 'COMPLETED', 'idem-b21-rel-comp');
  if (v_out->>'code') <> 'USE_DROPOFF_FOR_COMPLETION' then
    raise exception 'Expected USE_DROPOFF_FOR_COMPLETION, got: %', v_out;
  end if;

  -- (b) Passenger attempting NO_SHOW MUST fail with UNAUTHORIZED_CAPTAIN
  v_out := public.coride_release_seat_atomic(v_res1, v_rider1, 'NO_SHOW', 'idem-b21-rel-noshow');
  if (v_out->>'code') <> 'UNAUTHORIZED_CAPTAIN' then
    raise exception 'Expected UNAUTHORIZED_CAPTAIN on passenger NO_SHOW, got: %', v_out;
  end if;

  -- (c) Solo rider1 dropoff with spoofed 50% discount MUST enforce 0% discount (no 2nd distinct rider!)
  perform public.coride_transition_trip_status_atomic(v_trip, v_cap, 'ACTIVE');
  perform public.coride_board_passenger_atomic(v_trip, v_res1, v_cap, 31.9500, 35.9100, 31.9800, 35.9100, 4000, 480, now());
  v_out := public.coride_dropoff_passenger_atomic(v_trip, v_res1, v_cap, 2000, 2000, 240, 240, 50, true, now());
  if coalesce((v_out->>'ok')::boolean, false) is not true
     or (v_out->'statement_calc'->>'applied_discount_percent')::numeric <> 0 then
    raise exception 'Solo rider must pay 100%% (0%% discount), got: %', v_out;
  end if;

  -- (d) Shared trip with 2 distinct riders MUST apply matrix cell[0][1] = 20% (ignoring spoofed 90%)
  v_out := public.coride_reserve_seat_atomic(
    v_trip, v_rider2, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'b21-v1', 'consentRecordedAt', now()::text, 'baseFareBeforeDiscount', 2.0, 'passengerId', v_rider2::text, 'tripId', v_trip::text),
    'idem-b21-res-2'
  );
  v_res2 := (v_out->>'reservation_id')::uuid;
  perform public.coride_board_passenger_atomic(v_trip, v_res2, v_cap, 31.9600, 35.9100, 31.9800, 35.9100, 2000, 240, now());
  v_out := public.coride_upsert_leg_statement_atomic(
    v_trip, v_res1, v_rider1, 1, 2, 31.9500, 35.9100, 31.9800, 35.9100, 2000, 2000, 240, 240, 90,
    now() - interval '10 minutes', now(), v_cap
  );
  if coalesce((v_out->>'ok')::boolean, false) is not true
     or (v_out->'statement_calc'->>'applied_discount_percent')::numeric <> 20 then
    raise exception 'Expected matrix cell[0][1]=20%% when 2 distinct riders share, got: %', v_out;
  end if;

  -- (e) Atomic LOCK_CAPTAIN with p_reservation_id = NULL creates reservation & decrements seats
  v_out := public.coride_create_trip_atomic(
    v_cap2, 31.9500, 35.9100, 31.9800, 35.9100, '892d0c24903ffff', '892d0c2496bffff',
    array['892d0c24903ffff', '892d0c2496bffff'], 'poly_b21_sched', 'OSRM', 'v1', 3500, 420, 45, 3,
    jsonb_build_object('captainId', v_cap2::text, 'perKmRate', 0.4, 'perMinuteRate', 0.05, 'minimumFare', 1.5, 'currencyCode', 'JOD', 'minorUnitsPerMajor', 1000, 'agreementVersion', 'b21-v1'),
    '{}'::jsonb, false, 'idem-b21-trip-2'
  );
  v_trip2 := (v_out->>'trip_id')::uuid;
  insert into public.coride_scheduled_pool (
    requester_id, desired_departure_at, expires_at, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, requested_seats, pool_status, rider_confirmed_at
  ) values (
    v_rider3, now() + interval '38 minutes', now() + interval '50 minutes', 31.9500, 35.9100, 31.9800, 35.9100,
    '892d0c24903ffff', '892d0c2496bffff', 2, 'RIDER_CONFIRM_WINDOW', now() - interval '25 minutes'
  ) returning id into v_pool_id;

  v_out := public.coride_lock_scheduled_captain_atomic(v_pool_id, v_cap2, v_trip2, null);
  if coalesce((v_out->>'ok')::boolean, false) is not true
     or (v_out->>'pool_status') <> 'CONFIRMED'
     or nullif(v_out->>'reservation_id', '') is null
     or (v_out->>'remaining_seats')::int <> 1 then
    raise exception 'Atomic LOCK_CAPTAIN auto-reservation failed: %', v_out;
  end if;
end;
$$;

rollback;
