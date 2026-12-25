-- ============================================================================
-- Co-Ride Sync — Staging Self-Verification Script (Safe ROLLBACK Wrapper)
-- Location: docs/coride-sync/ (kept OUTSIDE supabase/migrations/ so Supabase CLI
--           never treats this verification harness as a schema migration).
-- Usage:    Human developer runs against a staging PostgreSQL instance AFTER
--           applying init, b15, b3, b4, b5, b6, b7, b8, and b9 migrations in order.
-- ============================================================================

begin;

-- 1. Verify all 6 tables exist and have RLS enabled
do $$
declare
  v_tbl text;
  v_rls boolean;
begin
  foreach v_tbl in array array[
    'coride_captain_states',
    'coride_trips',
    'coride_legs',
    'coride_scheduled_pool',
    'coride_reservations',
    'coride_audit_events'
  ] loop
    select relrowsecurity into v_rls
    from pg_class
    where relnamespace = 'public'::regnamespace and relname = v_tbl;
    if coalesce(v_rls, false) is not true then
      raise exception 'RLS not enabled on public.%', v_tbl;
    end if;
  end loop;
end;
$$;

-- 2. Verify GIN corridor H3 index & active reservation unique index exist
do $$
begin
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_trips_corridor_h3_active') then
    raise exception 'Missing GIN index idx_coride_trips_corridor_h3_active';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_res_active_trip_passenger') then
    raise exception 'Missing unique partial index idx_coride_res_active_trip_passenger';
  end if;
end;
$$;

-- 3. Verify coride_audit_events blocks UPDATE, DELETE, and TRUNCATE
do $$
declare
  v_id uuid;
  v_blocked boolean := false;
begin
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (gen_random_uuid(), 'SELFTEST', 'coride_trip', gen_random_uuid(), 'OK', '{}'::jsonb)
  returning id into v_id;

  begin
    update public.coride_audit_events set outcome = 'TAMPERED' where id = v_id;
  exception when others then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'Audit UPDATE was NOT blocked!'; end if;

  v_blocked := false;
  begin
    delete from public.coride_audit_events where id = v_id;
  exception when others then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'Audit DELETE was NOT blocked!'; end if;

  v_blocked := false;
  begin
    truncate table public.coride_audit_events;
  exception when others then
    v_blocked := true;
  end;
  if not v_blocked then raise exception 'Audit TRUNCATE was NOT blocked!'; end if;
end;
$$;

-- 4. Verify service_role atomic reservation, canonical jsonb replay, release idempotent_replay, and captain AVAILABLE sync
do $$
declare
  v_captain uuid := gen_random_uuid(); v_rider uuid := gen_random_uuid(); v_trip uuid := gen_random_uuid();
  v_res1 jsonb; v_res2 jsonb; v_mismatch jsonb; v_rel1 jsonb; v_rel2 jsonb; v_rel_mismatch jsonb; v_cap_vehicle_state text;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id) values (v_captain, 'AVAILABLE', null);
  insert into public.coride_trips (
    id, captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats, pricing_snapshot
  ) values (
    v_trip, v_captain, 'OPEN', 31.9539, 35.9106, 31.9950, 35.8600,
    '893e6126c07ffff', '893e61261a7ffff', array['893e6126c07ffff','893e61261a7ffff'],
    'selftest_poly', 'osrm', '1', 8500, 900, 310, 2, 2, '{}'::jsonb
  );
  v_res1 := public.coride_reserve_seat_atomic(v_trip, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-04T00:00:00.000Z', 'baseFareBeforeDiscount', 3.5, 'passengerId', v_rider::text, 'tripId', v_trip::text), 'selftest-key-001');
  if coalesce((v_res1->>'ok')::boolean, false) is not true or (v_res1->>'remaining_seats')::int <> 1 then raise exception 'Initial reserve failed: %', v_res1; end if;

  v_res2 := public.coride_reserve_seat_atomic(v_trip, v_rider, 1,
    jsonb_build_object('tripId', v_trip::text, 'passengerId', v_rider::text, 'baseFareBeforeDiscount', 3.5, 'consentRecordedAt', '2026-12-04T00:00:00.000Z', 'agreementVersion', 'v1', 'explicitlyConsented', true), 'selftest-key-001');
  if coalesce((v_res2->>'idempotent_replay')::boolean, false) is not true then raise exception 'Idempotent replay failed: %', v_res2; end if;

  v_mismatch := public.coride_reserve_seat_atomic(v_trip, v_rider, 2,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-04T00:00:00.000Z', 'baseFareBeforeDiscount', 3.5, 'passengerId', v_rider::text, 'tripId', v_trip::text), 'selftest-key-001');
  if (v_mismatch->>'code') <> 'IDEMPOTENCY_PAYLOAD_MISMATCH' then raise exception 'Payload mismatch not caught: %', v_mismatch; end if;

  v_rel1 := public.coride_release_seat_atomic((v_res1->>'reservation_id')::uuid, v_rider, 'CANCELLED', 'selftest-rel-001');
  if coalesce((v_rel1->>'ok')::boolean, false) is not true or coalesce((v_rel1->>'idempotent_replay')::boolean, true) is not false or (v_rel1->>'remaining_seats')::int <> 2 then raise exception 'Seat release failed: %', v_rel1; end if;

  select vehicle_state into v_cap_vehicle_state from public.coride_captain_states where captain_id = v_captain;
  if v_cap_vehicle_state <> 'AVAILABLE' then raise exception 'Captain vehicle_state did not return to AVAILABLE: %', v_cap_vehicle_state; end if;

  v_rel2 := public.coride_release_seat_atomic((v_res1->>'reservation_id')::uuid, v_rider, 'CANCELLED', 'selftest-rel-001');
  if coalesce((v_rel2->>'ok')::boolean, false) is not true or coalesce((v_rel2->>'idempotent_replay')::boolean, false) is not true then raise exception 'Release idempotent replay failed: %', v_rel2; end if;

  v_rel_mismatch := public.coride_release_seat_atomic((v_res1->>'reservation_id')::uuid, v_rider, 'COMPLETED', 'selftest-rel-001');
  if (v_rel_mismatch->>'code') <> 'IDEMPOTENCY_PAYLOAD_MISMATCH' then raise exception 'Release stage mismatch not caught: %', v_rel_mismatch; end if;
end;
$$;

-- 5. Verify Batch 4 (OP-CORIDE-0023): COMPLETED/missing captain reject, consent validation,
--    coride_legs RLS policy, lease_until double-claim protection, and coride_manual_join_atomic
do $$
declare
  v_captain uuid := gen_random_uuid(); v_rider uuid := gen_random_uuid(); v_trip uuid := gen_random_uuid(); v_pool_id uuid := gen_random_uuid();
  v_bad_cap jsonb; v_bad_consent jsonb; v_claim1 int; v_claim2 int; v_join1 jsonb; v_join2 jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'coride_legs' and policyname = 'coride_legs_participant_select') then
    raise exception 'Missing RLS policy coride_legs_participant_select';
  end if;

  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id)
  values (v_captain, 'COMPLETED', null);

  insert into public.coride_trips (
    id, captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity,
    available_passenger_seats, pricing_snapshot
  ) values (
    v_trip, v_captain, 'ACTIVE', 31.9539, 35.9106, 31.9950, 35.8600,
    '893e6126c07ffff', '893e61261a7ffff', array['893e6126c07ffff','893e61261a7ffff'],
    'selftest_poly_b4', 'osrm', '1', 8500, 900, 310, 3, 3, '{}'::jsonb
  );

  v_bad_cap := public.coride_reserve_seat_atomic(
    v_trip, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-04T00:00:00.000Z', 'baseFareBeforeDiscount', 3.5, 'passengerId', v_rider::text, 'tripId', v_trip::text),
    'selftest-b4-completed'
  );
  if (v_bad_cap->>'code') <> 'CAPTAIN_NOT_ACCEPTING_RESERVATIONS' then
    raise exception 'COMPLETED captain was not rejected: %', v_bad_cap;
  end if;

  update public.coride_captain_states set vehicle_state = 'ON_TRIP', active_trip_id = v_trip where captain_id = v_captain;

  v_bad_consent := public.coride_reserve_seat_atomic(
    v_trip, v_rider, 1, '{"explicitlyConsented":true}'::jsonb, 'selftest-b4-bad-consent'
  );
  if (v_bad_consent->>'code') <> 'INVALID_CONSENT_SNAPSHOT' then
    raise exception 'Incomplete consent was not rejected in SQL: %', v_bad_consent;
  end if;

  insert into public.coride_scheduled_pool (
    id, requester_id, desired_departure_at, expires_at, next_transition_at,
    origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, requested_seats, pool_status
  ) values (
    v_pool_id, v_rider, now() + interval '10 hours', now() + interval '10 hours', now() - interval '1 minute',
    31.9539, 35.9106, 31.9950, 35.8600, '893e6126c07ffff', '893e61261a7ffff', 1, 'POOLED'
  );

  select count(*) into v_claim1 from public.coride_claim_due_scheduled_pool(10, 'worker-a', 120) where id = v_pool_id;
  select count(*) into v_claim2 from public.coride_claim_due_scheduled_pool(10, 'worker-b', 120) where id = v_pool_id;
  if v_claim1 <> 1 or v_claim2 <> 0 then
    raise exception 'Scheduled pool lease guard failed: claim1=%, claim2=%', v_claim1, v_claim2;
  end if;

  v_join1 := public.coride_manual_join_atomic(v_trip, v_captain, v_rider, 'req-b4-1', 95.0, true, true, 'selftest-join-001');
  v_join2 := public.coride_manual_join_atomic(v_trip, v_captain, v_rider, 'req-b4-1', 95.0, true, true, 'selftest-join-001');
  if coalesce((v_join1->>'ok')::boolean, false) is not true
     or coalesce((v_join2->>'idempotent_replay')::boolean, false) is not true
     or (v_join1->>'platform_imposed_discount_percent')::int <> 0 then
    raise exception 'coride_manual_join_atomic failed: j1=%, j2=%', v_join1, v_join2;
  end if;
end;
$$;

-- 6. Verify Batch 5 (OP-CORIDE-0024): manual-join idempotency ownership & index, active_trip_id guard,
--    forbidden pricing key in SQL consent, coride_enqueue_scheduled_pool_atomic, and coride_upsert_leg_atomic
do $$
declare
  v_cap uuid := gen_random_uuid();
  v_cap2 uuid := gen_random_uuid();
  v_rider uuid := gen_random_uuid();
  v_trip1 uuid := gen_random_uuid();
  v_trip2 uuid := gen_random_uuid();
  v_res jsonb;
  v_bound jsonb;
  v_forbid jsonb;
  v_join_conflict jsonb;
  v_pool1 jsonb;
  v_pool2 jsonb;
  v_leg jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_audit_manual_join_idem') then
    raise exception 'Missing partial unique index idx_coride_audit_manual_join_idem';
  end if;

  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id) values (v_cap, 'AVAILABLE', null);
  insert into public.coride_trips (
    id, captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats, pricing_snapshot
  ) values
    (v_trip1, v_cap, 'ACTIVE', 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', array['893e6126c07ffff'], 'p1', 'osrm', '1', 8000, 900, 310, 3, 3, '{}'::jsonb),
    (v_trip2, v_cap, 'OPEN',   31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', array['893e6126c07ffff'], 'p2', 'osrm', '1', 8000, 900, 310, 3, 3, '{}'::jsonb);

  v_forbid := public.coride_reserve_seat_atomic(
    v_trip1, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-04T00:00:00.000Z', 'baseFareBeforeDiscount', 3.5, 'passengerId', v_rider::text, 'tripId', v_trip1::text, 'discountPercent', 50),
    'selftest-b5-forbid'
  );
  if (v_forbid->>'code') <> 'FORBIDDEN_CLIENT_PRICING_FIELD' then raise exception 'Forbidden pricing key not rejected: %', v_forbid; end if;

  v_res := public.coride_reserve_seat_atomic(
    v_trip1, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-04T00:00:00.000Z', 'baseFareBeforeDiscount', 3.5, 'passengerId', v_rider::text, 'tripId', v_trip1::text),
    'selftest-b5-res1'
  );
  v_bound := public.coride_reserve_seat_atomic(
    v_trip2, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-04T00:00:00.000Z', 'baseFareBeforeDiscount', 3.5, 'passengerId', v_rider::text, 'tripId', v_trip2::text),
    'selftest-b5-res2'
  );
  if (v_bound->>'code') <> 'CAPTAIN_BOUND_TO_ANOTHER_TRIP' then raise exception 'active_trip_id conflict not caught: %', v_bound; end if;

  perform public.coride_manual_join_atomic(v_trip1, v_cap, gen_random_uuid(), 'req-b5', 80.0, true, true, 'selftest-b5-join');
  v_join_conflict := public.coride_manual_join_atomic(v_trip1, v_cap2, v_rider, 'req-b5', 80.0, true, true, 'selftest-b5-join');
  if (v_join_conflict->>'code') <> 'IDEMPOTENCY_KEY_CONFLICT' then raise exception 'Manual join conflict not caught: %', v_join_conflict; end if;

  v_pool1 := public.coride_enqueue_scheduled_pool_atomic(v_rider, now() + interval '12 hours', 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 1, 'selftest-b5-pool');
  v_pool2 := public.coride_enqueue_scheduled_pool_atomic(v_rider, now() + interval '12 hours', 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 1, 'selftest-b5-pool');
  if coalesce((v_pool1->>'ok')::boolean, false) is not true or coalesce((v_pool2->>'idempotent_replay')::boolean, false) is not true then
    raise exception 'coride_enqueue_scheduled_pool_atomic failed: p1=%, p2=%', v_pool1, v_pool2;
  end if;

  v_leg := public.coride_upsert_leg_atomic(v_trip1, (v_res->>'reservation_id')::uuid, v_rider, 1, 2, 31.9539, 35.9106, 31.995, 35.86, 8000, 900, now(), null);
  if coalesce((v_leg->>'ok')::boolean, false) is not true then raise exception 'coride_upsert_leg_atomic failed: %', v_leg; end if;
end;
$$;

-- 7. Verify Batch 6 (OP-CORIDE-0025): coride_manual_join_atomic rejects INSUFFICIENT_SEATS when 0 seats remain
do $$
declare
  v_cap uuid := gen_random_uuid(); v_rider uuid := gen_random_uuid(); v_trip uuid := gen_random_uuid(); v_full jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id) values (v_cap, 'ON_TRIP', v_trip);
  insert into public.coride_trips (
    id, captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats, pricing_snapshot
  ) values (
    v_trip, v_cap, 'ACTIVE', 31.9539, 35.9106, 31.995, 35.86,
    '893e6126c07ffff', '893e61261a7ffff', array['893e6126c07ffff'], 'p6', 'osrm', '1', 8000, 900, 310, 3, 0, '{}'::jsonb
  );
  v_full := public.coride_manual_join_atomic(v_trip, v_cap, v_rider, 'req-b6-full', 40.0, true, true, 'selftest-b6-full');
  if (v_full->>'code') <> 'INSUFFICIENT_SEATS' then raise exception 'Manual join on 0 seats not rejected: %', v_full; end if;
end;
$$;

-- 8. Verify Batch 7 (OP-CORIDE-0026): scheduled pool cap 1..8, active duplicate index, >=100m guard, and 3 lifecycle RPCs
do $$
declare
  v_cap uuid := gen_random_uuid(); v_rider uuid := gen_random_uuid(); v_trip uuid := gen_random_uuid();
  v_res_id uuid := gen_random_uuid(); v_pool_confirm uuid := gen_random_uuid(); v_pool_lock uuid := gen_random_uuid();
  v_pool_exp uuid := gen_random_uuid(); v_dep timestamptz := now() + interval '14 hours';
  v_close jsonb; v_ok jsonb; v_dup jsonb; v_c1 jsonb; v_c2 jsonb; v_l1 jsonb; v_e1 jsonb; v_cap_blocked boolean := false;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_pool_active_requester_departure') then
    raise exception 'Missing partial unique index idx_coride_pool_active_requester_departure';
  end if;
  begin
    insert into public.coride_scheduled_pool (requester_id, desired_departure_at, expires_at, next_transition_at, origin_lat, origin_lng, destination_lat, destination_lng, origin_h3, destination_h3, requested_seats, pool_status)
    values (v_rider, v_dep, v_dep, v_dep - interval '90 minutes', 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 9, 'POOLED');
  exception when check_violation then v_cap_blocked := true; end;
  if not v_cap_blocked then raise exception 'requested_seats > 8 check constraint did not fire'; end if;

  v_close := public.coride_enqueue_scheduled_pool_atomic(v_rider, v_dep, 31.9539, 35.9106, 31.95391, 35.91061, '893e6126c07ffff', '893e6126c07ffff', 1, 'selftest-b7-close');
  if (v_close->>'code') <> 'ORIGIN_DESTINATION_TOO_CLOSE' then raise exception 'Zero-distance scheduled pool not rejected: %', v_close; end if;

  v_ok := public.coride_enqueue_scheduled_pool_atomic(v_rider, v_dep, 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 1, 'selftest-b7-ok1');
  v_dup := public.coride_enqueue_scheduled_pool_atomic(v_rider, v_dep, 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 1, 'selftest-b7-ok2');
  if coalesce((v_ok->>'ok')::boolean, false) is not true or (v_dup->>'code') <> 'DUPLICATE_ACTIVE_SCHEDULED_REQUEST' then
    raise exception 'Duplicate active scheduled pool not rejected: ok=%, dup=%', v_ok, v_dup;
  end if;

  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id) values (v_cap, 'AVAILABLE', null);
  insert into public.coride_trips (id, captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng, origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version, distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats, pricing_snapshot)
  values (v_trip, v_cap, 'OPEN', 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', array['893e6126c07ffff'], 'p7', 'osrm', '1', 8000, 900, 310, 3, 2, '{}'::jsonb);
  insert into public.coride_reservations (id, trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key)
  values (v_res_id, v_trip, v_rider, 1, 'RESERVED', '{"explicitlyConsented":true}'::jsonb, 'selftest-b7-res');

  insert into public.coride_scheduled_pool (id, requester_id, desired_departure_at, expires_at, next_transition_at, origin_lat, origin_lng, destination_lat, destination_lng, origin_h3, destination_h3, requested_seats, pool_status, created_at)
  values
    (v_pool_confirm, v_rider, now() + interval '75 minutes', now() + interval '75 minutes', now(), 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 1, 'POOLED', now() - interval '10 hours'),
    (v_pool_lock,    v_rider, now() + interval '38 minutes', now() + interval '38 minutes', now(), 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 1, 'RIDER_CONFIRM_WINDOW', now() - interval '10 hours'),
    (v_pool_exp,     v_rider, now() + interval '50 minutes', now() + interval '50 minutes', now(), 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 1, 'POOLED', now() - interval '10 hours');
  update public.coride_scheduled_pool set rider_confirmed_at = now() - interval '30 minutes' where id = v_pool_lock;

  v_c1 := public.coride_confirm_scheduled_rider_atomic(v_pool_confirm, v_rider);
  v_c2 := public.coride_confirm_scheduled_rider_atomic(v_pool_confirm, v_rider);
  if coalesce((v_c1->>'ok')::boolean, false) is not true or coalesce((v_c2->>'idempotent_replay')::boolean, false) is not true then
    raise exception 'coride_confirm_scheduled_rider_atomic failed: c1=%, c2=%', v_c1, v_c2;
  end if;
  v_l1 := public.coride_lock_scheduled_captain_atomic(v_pool_lock, v_cap, v_trip, v_res_id);
  if coalesce((v_l1->>'ok')::boolean, false) is not true or (v_l1->>'pool_status') <> 'CONFIRMED' then
    raise exception 'coride_lock_scheduled_captain_atomic failed: %', v_l1;
  end if;
  v_e1 := public.coride_expire_scheduled_pool_atomic(v_pool_exp, 'RIDER_WINDOW_MISSED');
  if coalesce((v_e1->>'ok')::boolean, false) is not true or (v_e1->>'pool_status') <> 'EXPIRED' then raise exception 'coride_expire_scheduled_pool_atomic failed: %', v_e1; end if;
  -- Batch 8 (OP-CORIDE-0045) & Batch 9 (CMD-HARDENING-PHASE2-02: F2-02, F2-04, F2-05)
  if (public.coride_enqueue_scheduled_pool_atomic(v_rider, now() + interval '73 hours', 31.9539, 35.9106, 31.995, 35.86, '893e6126c07ffff', '893e61261a7ffff', 1, 'selftest-b8-73h')->>'code') <> 'OUTSIDE_SCHEDULED_WINDOW_6_72H' then raise exception '73h scheduled window not rejected'; end if;
  update public.coride_captain_states set vehicle_state = 'ON_TRIP', active_trip_id = v_trip where captain_id = v_cap;
  update public.coride_trips set status = 'ACTIVE', available_passenger_seats = 1 where id = v_trip;
  if (public.coride_manual_join_atomic(v_trip, v_cap, null, 'req-b9-null', 50.0, true, true, 'selftest-b9-null')->>'code') <> 'MISSING_PASSENGER_ID' then raise exception 'F2-05 null passenger_id not rejected'; end if;
  if (public.coride_manual_join_atomic(v_trip, v_cap, gen_random_uuid(), 'req-b9-cross', 50.0, true, true, 'selftest-b7-res')->>'code') <> 'IDEMPOTENCY_KEY_CONFLICT' then raise exception 'F2-04 cross-table idempotency conflict not caught'; end if;
  if (public.coride_reserve_seat_atomic(v_trip, gen_random_uuid(), 1, jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-04T00:00:00.000Z', 'baseFareBeforeDiscount', 3.5, 'meta', jsonb_build_object('discount_percent', 25)), 'selftest-b9-snake')->>'code') <> 'FORBIDDEN_CLIENT_PRICING_FIELD' then raise exception 'F2-02 nested snake_case pricing key not rejected'; end if;
  if (public.coride_manual_join_atomic(v_trip, v_cap, gen_random_uuid(), 'req-b8-1', 50.0, true, true, 'selftest-b8-j1')->>'remaining_seats')::int <> 0 then raise exception 'F-02 manual join did not decrement seat'; end if;
  if (public.coride_manual_join_atomic(v_trip, v_cap, gen_random_uuid(), 'req-b8-2', 50.0, true, true, 'selftest-b8-j2')->>'code') <> 'INSUFFICIENT_SEATS' then raise exception 'F-02 second manual join on 0 seats not rejected'; end if;
  if (public.coride_reserve_seat_atomic(v_trip, v_cap, 1, '{}'::jsonb, 'selftest-b8-self')->>'code') <> 'SELF_RESERVATION_FORBIDDEN' then raise exception 'Self reservation guard failed'; end if;
end;
$$;
rollback;
