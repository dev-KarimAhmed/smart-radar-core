-- ============================================================================
-- Co-Ride Sync Sector — Staging Rollback Verification Harness for b12 & b13
-- Reference: INT-FORENSIC-CORIDE-2026-12-07-004 (F4-01..F4-06)
-- Location: Intentionally stored in docs/coride-sync/ (OUTSIDE supabase/migrations/).
-- Usage (HUMAN STAGING ONLY after init..b13 migrations in order):
--   psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b12_b13.sql
-- ============================================================================

begin;

-- 1. Verify b12/b13 indexes & paired CHECK constraints exist
do $$
begin
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_trips_idempotency_key') then
    raise exception 'Missing idx_coride_trips_idempotency_key';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_res_active_atomic_ref') then
    raise exception 'Missing idx_coride_res_active_atomic_ref';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_res_single_active_passenger') then
    raise exception 'Missing idx_coride_res_single_active_passenger';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.coride_reservations'::regclass and conname = 'coride_res_rider_atomic_pair') then
    raise exception 'Missing coride_res_rider_atomic_pair constraint';
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.coride_scheduled_pool'::regclass and conname = 'coride_pool_rider_atomic_pair') then
    raise exception 'Missing coride_pool_rider_atomic_pair constraint';
  end if;
end;
$$;

-- 2. Verify F4-01a/d: search_path = pg_catalog, public & lock/statement timeouts + service_role-only grants
do $$
declare
  v_fn text;
  v_cfg text[];
  v_rpcs text[] := array[
    'public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text)',
    'public.coride_release_seat_atomic(uuid, uuid, text, text)',
    'public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text)',
    'public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text)',
    'public.coride_transition_trip_status_atomic(uuid, uuid, text)',
    'public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean)',
    'public.coride_enqueue_scheduled_pool_atomic(uuid, timestamptz, double precision, double precision, double precision, double precision, text, text, integer, text, text, integer, uuid)',
    'public.coride_confirm_scheduled_rider_atomic(uuid, uuid)',
    'public.coride_lock_scheduled_captain_atomic(uuid, uuid, uuid, uuid)',
    'public.coride_expire_scheduled_pool_atomic(uuid, text)',
    'public.coride_cancel_scheduled_pool_atomic(uuid, uuid)',
    'public.coride_claim_due_scheduled_pool(integer, text, integer)',
    'public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz)',
    'public.coride_purge_expired_72h_records(integer, integer)'
  ];
begin
  foreach v_fn in array v_rpcs loop
    if has_function_privilege('authenticated', v_fn, 'EXECUTE') or has_function_privilege('anon', v_fn, 'EXECUTE') then
      raise exception 'Function % must NOT be executable by anon/authenticated', v_fn;
    end if;
    select proconfig into v_cfg from pg_proc where oid = v_fn::regprocedure;
    if v_cfg is null or not ('search_path=pg_catalog, public' = any(v_cfg))
       or not ('lock_timeout=3s' = any(v_cfg)) or not ('statement_timeout=5s' = any(v_cfg)) then
      raise exception 'Missing search_path/timeout config on %: %', v_fn, v_cfg;
    end if;
  end loop;
end;
$$;

-- 3. End-to-end transactional smoke test for F4-01..F4-06 (fully rolled back)
do $$
declare
  v_cap1 uuid := '11111111-aaaa-4111-8111-111111111111';
  v_cap2 uuid := '22222222-bbbb-4222-8222-222222222222';
  v_rider uuid := '33333333-cccc-4333-8333-333333333333';
  v_t1 jsonb; v_t1_replay jsonb; v_t1_dup jsonb; v_t2 jsonb;
  v_trip1 uuid; v_trip2 uuid;
  v_bad_price jsonb; v_bad_idem jsonb; v_bad_float jsonb; v_bad_half jsonb;
  v_res1 jsonb; v_res_cross jsonb; v_cancel_blocked jsonb; v_regress jsonb;
  v_state_jump jsonb; v_pool_bad jsonb; v_pool_ok jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- F4-03: Reject captain mismatch in pricing snapshot
  v_bad_price := public.coride_create_trip_atomic(
    v_cap1, 31.9539, 35.9106, 32.0156, 35.8729, '892d48c4003ffff', '892d48c4123ffff',
    array['892d48c4003ffff'], 'poly', 'OSRM', 'v1', 8000, 900, 45.0, 3,
    jsonb_build_object('captainId', v_cap2::text, 'minimumFare', 1.5), null, false, 'b12-verify-trip-bad-price'
  );
  if coalesce(v_bad_price->>'code', '') <> 'PRICING_SNAPSHOT_CAPTAIN_MISMATCH' then
    raise exception 'Expected PRICING_SNAPSHOT_CAPTAIN_MISMATCH, got: %', v_bad_price;
  end if;

  -- F4-03 + F4-06b: Create trip with idempotency key, replay cleanly, then block 2nd OPEN trip
  v_t1 := public.coride_create_trip_atomic(
    v_cap1, 31.9539, 35.9106, 32.0156, 35.8729, '892d48c4003ffff', '892d48c4123ffff',
    array['892d48c4003ffff'], 'poly1', 'OSRM', 'v1', 8000, 900, 45.0, 3,
    jsonb_build_object('captainId', v_cap1::text, 'minimumFare', 1.5, 'perKmRate', 0.35), null, false, 'b12-verify-trip-001'
  );
  if (v_t1->>'ok')::boolean is not true then raise exception 'Trip 1 creation failed: %', v_t1; end if;
  v_trip1 := (v_t1->>'trip_id')::uuid;

  v_t1_replay := public.coride_create_trip_atomic(
    v_cap1, 31.9539, 35.9106, 32.0156, 35.8729, '892d48c4003ffff', '892d48c4123ffff',
    array['892d48c4003ffff'], 'poly1', 'OSRM', 'v1', 8000, 900, 45.0, 3,
    jsonb_build_object('captainId', v_cap1::text, 'minimumFare', 1.5, 'perKmRate', 0.35), null, false, 'b12-verify-trip-001'
  );
  if coalesce((v_t1_replay->>'idempotent_replay')::boolean, false) is not true then
    raise exception 'Expected idempotent_replay on coride_create_trip_atomic, got: %', v_t1_replay;
  end if;

  v_t1_dup := public.coride_create_trip_atomic(
    v_cap1, 31.9539, 35.9106, 32.0156, 35.8729, '892d48c4003ffff', '892d48c4123ffff',
    array['892d48c4003ffff'], 'poly1b', 'OSRM', 'v1', 8000, 900, 45.0, 3,
    jsonb_build_object('captainId', v_cap1::text, 'minimumFare', 1.5), null, false, 'b12-verify-trip-002'
  );
  if coalesce(v_t1_dup->>'code', '') <> 'CAPTAIN_ALREADY_HAS_OPEN_TRIP' then
    raise exception 'Expected CAPTAIN_ALREADY_HAS_OPEN_TRIP, got: %', v_t1_dup;
  end if;

  -- Create second trip under cap2 for F4-05 cross-trip concurrency test
  v_t2 := public.coride_create_trip_atomic(
    v_cap2, 31.9539, 35.9106, 32.0156, 35.8729, '892d48c4003ffff', '892d48c4123ffff',
    array['892d48c4003ffff'], 'poly2', 'OSRM', 'v1', 8000, 900, 45.0, 3,
    jsonb_build_object('captainId', v_cap2::text, 'minimumFare', 1.5), null, false, 'b12-verify-trip-cap2'
  );
  v_trip2 := (v_t2->>'trip_id')::uuid;

  -- F4-06b: Reject short/invalid idempotency key format (< 8 chars)
  v_bad_idem := public.coride_reserve_seat_atomic(
    v_trip1, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-07T10:00:00.000Z', 'baseFareBeforeDiscount', 1.5, 'passengerId', v_rider::text, 'tripId', v_trip1::text),
    'short'
  );
  if coalesce(v_bad_idem->>'code', '') <> 'INVALID_IDEMPOTENCY_KEY' then
    raise exception 'Expected INVALID_IDEMPOTENCY_KEY, got: %', v_bad_idem;
  end if;

  -- F4-04: Float riderAtomicSeq (1.5) & half-paired ref return INVALID_RIDER_ATOMIC_REF (zero 22P02 crash)
  v_bad_float := public.coride_reserve_seat_atomic(
    v_trip1, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-07T10:00:00.000Z', 'baseFareBeforeDiscount', 1.5, 'passengerId', v_rider::text, 'tripId', v_trip1::text, 'riderAtomicId', 'RDR-FLOAT-01', 'riderAtomicSeq', 1.5),
    'b13-verify-float-seq-01'
  );
  if coalesce(v_bad_float->>'code', '') <> 'INVALID_RIDER_ATOMIC_REF' then
    raise exception 'Expected INVALID_RIDER_ATOMIC_REF for float seq, got: %', v_bad_float;
  end if;

  v_bad_half := public.coride_reserve_seat_atomic(
    v_trip1, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-07T10:00:00.000Z', 'baseFareBeforeDiscount', 1.5, 'passengerId', v_rider::text, 'tripId', v_trip1::text, 'riderAtomicId', 'RDR-HALF-01'),
    'b13-verify-half-ref-01'
  );
  if coalesce(v_bad_half->>'code', '') <> 'INVALID_RIDER_ATOMIC_REF' then
    raise exception 'Expected INVALID_RIDER_ATOMIC_REF for half pair, got: %', v_bad_half;
  end if;

  -- F4-05: Reserve on trip1 succeeds, simultaneous active reservation on trip2 rejected neutrally (0% penalty)
  v_res1 := public.coride_reserve_seat_atomic(
    v_trip1, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-07T10:00:00.000Z', 'baseFareBeforeDiscount', 1.5, 'passengerId', v_rider::text, 'tripId', v_trip1::text, 'riderAtomicId', 'RDR-CROSS-01', 'riderAtomicSeq', 1),
    'b13-verify-res-trip1-01'
  );
  if (v_res1->>'ok')::boolean is not true then raise exception 'Trip 1 reserve failed: %', v_res1; end if;

  v_res_cross := public.coride_reserve_seat_atomic(
    v_trip2, v_rider, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-07T10:00:00.000Z', 'baseFareBeforeDiscount', 1.5, 'passengerId', v_rider::text, 'tripId', v_trip2::text, 'riderAtomicId', 'RDR-CROSS-01', 'riderAtomicSeq', 2),
    'b13-verify-res-trip2-01'
  );
  if coalesce(v_res_cross->>'code', '') <> 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION' or coalesce((v_res_cross->>'penalty_amount')::int, -1) <> 0 then
    raise exception 'Expected neutral PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION, got: %', v_res_cross;
  end if;

  -- F4-02: Block CANCELLED with active reservations & block ACTIVE -> OPEN regression
  v_cancel_blocked := public.coride_transition_trip_status_atomic(v_trip1, v_cap1, 'CANCELLED');
  if coalesce(v_cancel_blocked->>'code', '') <> 'ACTIVE_RESERVATIONS_PREVENT_CANCELLATION' then
    raise exception 'Expected ACTIVE_RESERVATIONS_PREVENT_CANCELLATION, got: %', v_cancel_blocked;
  end if;
  perform public.coride_transition_trip_status_atomic(v_trip1, v_cap1, 'ACTIVE');
  v_regress := public.coride_transition_trip_status_atomic(v_trip1, v_cap1, 'OPEN');
  if coalesce(v_regress->>'code', '') <> 'INVALID_TRIP_STATUS_TRANSITION' then
    raise exception 'Expected INVALID_TRIP_STATUS_TRANSITION on ACTIVE->OPEN, got: %', v_regress;
  end if;

  -- F4-02: Block illegal AVAILABLE -> ON_TRIP jump via coride_set_captain_state_atomic
  v_state_jump := public.coride_set_captain_state_atomic(v_cap2, 'ON_TRIP', v_trip2, false, false, false);
  if coalesce(v_state_jump->>'code', '') <> 'INVALID_STATE_TRANSITION' then
    raise exception 'Expected INVALID_STATE_TRANSITION on AVAILABLE->ON_TRIP, got: %', v_state_jump;
  end if;

  -- F4-04: Scheduled pool atomic refs paired validation & persistence
  v_pool_bad := public.coride_enqueue_scheduled_pool_atomic(
    v_rider, now() + interval '12 hours', 31.9539, 35.9106, 32.0156, 35.8729,
    '892d48c4003ffff', '892d48c4123ffff', 1, 'b13-verify-pool-bad-01', 'RDR-POOL-01', null, null
  );
  if coalesce(v_pool_bad->>'code', '') <> 'INVALID_RIDER_ATOMIC_REF' then
    raise exception 'Expected INVALID_RIDER_ATOMIC_REF on scheduled pool, got: %', v_pool_bad;
  end if;
  v_pool_ok := public.coride_enqueue_scheduled_pool_atomic(
    v_rider, now() + interval '12 hours', 31.9539, 35.9106, 32.0156, 35.8729,
    '892d48c4003ffff', '892d48c4123ffff', 1, 'b13-verify-pool-ok-01', 'RDR-POOL-01', 1, null
  );
  if (v_pool_ok->>'ok')::boolean is not true then
    raise exception 'Expected valid scheduled pool with atomic refs, got: %', v_pool_ok;
  end if;
end;
$$;

rollback;
