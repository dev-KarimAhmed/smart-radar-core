-- ============================================================================
-- Co-Ride Sync Sector — Staging Rollback Verification Harness for b10 & b11
-- Reference: INT-FORENSIC-CORIDE-2026-12-06-003 (F3-01..F3-07, RC-CORIDE-02, RC-CORIDE-03)
-- Location: Intentionally stored in docs/coride-sync/ (OUTSIDE supabase/migrations/).
-- Usage (HUMAN STAGING ONLY after init..b11 migrations in order):
--   psql "$STAGING_DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/coride-sync/verify_coride_sync_b10_b11.sql
-- ============================================================================

begin;

-- 1. Verify created_at purge indexes (F3-01/F3-02) & additive RC-CORIDE-03 columns exist
do $$
begin
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_trips_created_at') then
    raise exception 'Missing idx_coride_trips_created_at';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_pool_created_at') then
    raise exception 'Missing idx_coride_pool_created_at';
  end if;
  if not exists (select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_res_rider_atomic_id') then
    raise exception 'Missing idx_coride_res_rider_atomic_id';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'coride_reservations' and column_name = 'rider_atomic_id'
  ) then
    raise exception 'Missing coride_reservations.rider_atomic_id';
  end if;
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'coride_trips' and column_name = 'shared_discount_matrix'
  ) then
    raise exception 'Missing coride_trips.shared_discount_matrix';
  end if;
end;
$$;

-- 2. Verify F3-05 symmetric participant-only RLS policies exist
do $$
begin
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'coride_reservations' and policyname = 'coride_reservations_captain_select'
  ) then
    raise exception 'Missing RLS policy coride_reservations_captain_select';
  end if;
  if not exists (
    select 1 from pg_policies
    where schemaname = 'public' and tablename = 'coride_trips' and policyname = 'coride_trips_confirmed_passenger_select'
  ) then
    raise exception 'Missing RLS policy coride_trips_confirmed_passenger_select';
  end if;
end;
$$;

-- 3. Verify all new b10/b11 RPCs are service_role-only (revoked from public/anon/authenticated)
do $$
declare
  v_fn text;
  v_funcs text[] := array[
    'public.coride_purge_expired_72h_records(integer, integer)',
    'public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean)',
    'public.coride_cancel_scheduled_pool_atomic(uuid, uuid)',
    'public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean)',
    'public.coride_transition_trip_status_atomic(uuid, uuid, text)'
  ];
begin
  foreach v_fn in array v_funcs loop
    if has_function_privilege('authenticated', v_fn, 'EXECUTE') or has_function_privilege('anon', v_fn, 'EXECUTE') then
      raise exception 'Function % must NOT be executable by anon/authenticated', v_fn;
    end if;
  end loop;
end;
$$;

-- 4. End-to-end transactional smoke test of b10/b11 invariants (all rolled back at end)
do $$
declare
  v_cap_a uuid := 'aaaaaaaa-1111-4111-8111-111111111111';
  v_cap_b uuid := 'bbbbbbbb-2222-4222-8222-222222222222';
  v_rider uuid := 'cccccccc-3333-4333-8333-333333333333';
  v_create jsonb; v_trip_id uuid; v_res jsonb; v_res_id uuid;
  v_blocked_cap jsonb; v_rel jsonb; v_active_ptr uuid;
  v_leg_bad jsonb; v_pool jsonb; v_pool_cancel jsonb; v_purge jsonb;
  v_audit_before bigint; v_audit_after bigint;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  -- Create trip via coride_create_trip_atomic (F3-04)
  v_create := public.coride_create_trip_atomic(
    v_cap_a, 31.9539, 35.9106, 32.0156, 35.8729, '892d48c4003ffff', '892d48c4123ffff',
    array['892d48c4003ffff', '892d48c4123ffff'], 'encoded_poly', 'OSRM', 'v1', 8500, 900, 45.0,
    3, jsonb_build_object('captainId', v_cap_a::text, 'minimumFare', 1.5, 'agreementVersion', 'v1'),
    jsonb_build_object('vehicleSeats', 3, 'rows', jsonb_build_array()), false
  );
  if (v_create->>'ok')::boolean is not true then
    raise exception 'coride_create_trip_atomic failed: %', v_create;
  end if;
  v_trip_id := (v_create->>'trip_id')::uuid;

  -- Put cap_b into RESERVED state and verify RC-CORIDE-02 blocks cap_b as passenger
  perform public.coride_set_captain_state_atomic(v_cap_b, 'RESERVED', null, false, false, false);
  v_blocked_cap := public.coride_reserve_seat_atomic(
    v_trip_id, v_cap_b, 1,
    jsonb_build_object(
      'explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-06T12:00:00.000Z',
      'baseFareBeforeDiscount', 1.5, 'passengerId', v_cap_b::text, 'tripId', v_trip_id::text
    ),
    'b11-verify-reserved-cap-blocked-01'
  );
  if coalesce(v_blocked_cap->>'code', '') <> 'PASSENGER_IS_ACTIVE_CAPTAIN' then
    raise exception 'Expected PASSENGER_IS_ACTIVE_CAPTAIN for RESERVED captain, got: %', v_blocked_cap;
  end if;

  -- Reserve seat with RC-CORIDE-03 riderAtomicId metadata
  v_res := public.coride_reserve_seat_atomic(
    v_trip_id, v_rider, 1,
    jsonb_build_object(
      'explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-06T12:00:00.000Z',
      'baseFareBeforeDiscount', 1.5, 'passengerId', v_rider::text, 'tripId', v_trip_id::text,
      'riderAtomicId', 'RDR-ATOM-VERIFY01', 'riderAtomicSeq', 1
    ),
    'b11-verify-reserve-ok-01'
  );
  if (v_res->>'ok')::boolean is not true then
    raise exception 'Expected reserve ok, got: %', v_res;
  end if;
  v_res_id := (v_res->>'reservation_id')::uuid;

  -- F3-06: Reject inverted leg timestamps (completed < started)
  v_leg_bad := public.coride_upsert_leg_atomic(
    v_trip_id, v_res_id, v_rider, 1, 2, 31.9539, 35.9106, 32.0156, 35.8729, 4000, 600,
    '2026-12-06T12:30:00Z'::timestamptz, '2026-12-06T12:15:00Z'::timestamptz
  );
  if coalesce(v_leg_bad->>'code', '') <> 'INVALID_LEG_TIMESTAMPS' then
    raise exception 'Expected INVALID_LEG_TIMESTAMPS, got: %', v_leg_bad;
  end if;

  -- F3-04: Release last seat clears captain active_trip_id back to NULL
  v_rel := public.coride_release_seat_atomic(v_res_id, v_rider, 'CANCELLED', 'b10-verify-release-01');
  if (v_rel->>'ok')::boolean is not true then
    raise exception 'Expected release ok, got: %', v_rel;
  end if;
  select active_trip_id into v_active_ptr from public.coride_captain_states where captain_id = v_cap_a;
  if v_active_ptr is not null then
    raise exception 'Expected active_trip_id = NULL after release to AVAILABLE, got %', v_active_ptr;
  end if;

  -- F3-04: Penalty-free scheduled pool cancellation (0%)
  v_pool := public.coride_enqueue_scheduled_pool_atomic(
    v_rider, now() + interval '12 hours', 31.9539, 35.9106, 32.0156, 35.8729,
    '892d48c4003ffff', '892d48c4123ffff', 1, 'b10-verify-pool-cancel-01'
  );
  v_pool_cancel := public.coride_cancel_scheduled_pool_atomic((v_pool->>'pool_id')::uuid, v_rider);
  if (v_pool_cancel->>'ok')::boolean is not true or (v_pool_cancel->>'penalty_amount')::integer <> 0 then
    raise exception 'Expected 0% penalty-free cancel, got: %', v_pool_cancel;
  end if;

  -- F3-01/02/07: Verify 72h purge preserves coride_audit_events (Append-Only) and active rows
  select count(*) into v_audit_before from public.coride_audit_events;
  v_purge := public.coride_purge_expired_72h_records(72, 100);
  select count(*) into v_audit_after from public.coride_audit_events;
  if (v_purge->>'ok')::boolean is not true or (v_purge->>'audit_events_preserved')::boolean is not true or v_audit_after < v_audit_before then
    raise exception 'Purge failed or violated audit immutability: %', v_purge;
  end if;
end;
$$;

rollback;
