-- ============================================================================
-- Co-Ride Sync Sector — Staging Verification Harness for Batch 14 (b14.sql)
-- Reference: INT-FORENSIC-CORIDE-2026-12-08-005 (CMD-HARDENING-PHASE6-F5-06)
-- Placement: OUTSIDE supabase/migrations/ (manual Staging verification only).
-- Safety: Wrapped in BEGIN ... ROLLBACK — leaves ZERO residual data in Staging.
-- ============================================================================

begin;

-- 1. Verify Batch 14 accounting columns & constraint on public.coride_legs
do $$
declare
  v_col_count integer;
begin
  select count(*) into v_col_count
  from information_schema.columns
  where table_schema = 'public' and table_name = 'coride_legs'
    and column_name in (
      'solo_distance_meters', 'shared_distance_meters',
      'solo_duration_seconds', 'shared_duration_seconds',
      'base_fare_minor', 'applied_discount_percent', 'final_fare_minor',
      'currency_code', 'minor_units_per_major', 'agreement_version'
    );
  if v_col_count <> 10 then
    raise exception 'F5-01 failed: expected 10 statement columns on coride_legs, found %', v_col_count;
  end if;

  if not exists (
    select 1 from pg_constraint where conname = 'coride_legs_statement_metrics_valid'
  ) then
    raise exception 'F5-01 failed: missing coride_legs_statement_metrics_valid constraint';
  end if;

  if not exists (
    select 1 from pg_indexes where schemaname = 'public' and indexname = 'idx_coride_legs_passenger_completed'
  ) then
    raise exception 'F5-04 failed: missing idx_coride_legs_passenger_completed index';
  end if;
end $$;

-- 2. Verify lock_timeout='3s', statement_timeout='5s', and search_path on b14 RPCs
do $$
declare
  v_fn record;
  v_cfg text;
begin
  for v_fn in
    select p.proname, array_to_string(p.proconfig, ',') as cfg
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in (
        'coride_upsert_leg_statement_atomic',
        'coride_upsert_leg_atomic',
        'coride_reserve_seat_atomic',
        'coride_get_participant_statement_atomic'
      )
  loop
    v_cfg := coalesce(v_fn.cfg, '');
    if position('lock_timeout=3s' in v_cfg) = 0
       or position('statement_timeout=5s' in v_cfg) = 0
       or position('search_path=pg_catalog, public' in v_cfg) = 0 then
      raise exception 'b14 RPC config missing on %: %', v_fn.proname, v_cfg;
    end if;
  end loop;
end $$;

-- 3. End-to-end transactional check: F5-02 fare calc + F5-07 minimumFare rejection + F5-01/04 statement read
do $$
declare
  v_cap_id uuid := gen_random_uuid();
  v_rider_id uuid := gen_random_uuid();
  v_trip_id uuid;
  v_res_id uuid;
  v_out jsonb;
  v_stmt jsonb;
  v_pricing jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  v_pricing := jsonb_build_object(
    'captainId', v_cap_id::text, 'minimumFare', 2.0, 'perKmRate', 0.40,
    'perMinuteRate', 0.06, 'shortTripMaxMeters', 1500, 'optionalShareDiscountPercent', 20,
    'currencyCode', 'JOD', 'minorUnitsPerMajor', 1000,
    'frozenAt', '2026-12-08T08:00:00.000Z', 'agreementVersion', 'v1'
  );

  -- F5-02 deterministic calculation: 2km solo + 3km shared, 300s solo + 300s shared, 20% discount on shared only
  v_out := public.coride_compute_leg_fare_minor(v_pricing, 2000, 3000, 300, 300, 20);
  -- Solo = 800 + 300 = 1100; Shared base = 1200 + 300 = 1500; Shared after 20% = 1200; Final = 2300 (Base = 2600)
  if (v_out->>'base_fare_minor')::bigint <> 2600
     or (v_out->>'final_fare_minor')::bigint <> 2300
     or (v_out->>'platform_commission_minor')::bigint <> 0 then
    raise exception 'F5-02 failed: unexpected calculation output %', v_out;
  end if;

  -- Create master trip via b12 RPC
  v_out := public.coride_create_trip_atomic(
    v_cap_id, 31.9539, 35.9106, 31.995, 35.865, '892d5434c03ffff', '892d5434c13ffff',
    array['892d5434c03ffff', '892d5434c13ffff'], 'poly_b14', 'OSRM', 'v1', 6200, 720, 315,
    3, v_pricing, null, false, 'idem_b14_trip_0001'
  );
  if (v_out->>'ok')::boolean is not true then
    raise exception 'Trip create failed: %', v_out;
  end if;
  v_trip_id := (v_out->>'trip_id')::uuid;

  -- F5-07: Reject forged baseFareBeforeDiscount < minimumFare (0 < 2.0)
  v_out := public.coride_reserve_seat_atomic(
    v_trip_id, v_rider_id, 1,
    jsonb_build_object(
      'explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-08T08:05:00.000Z',
      'baseFareBeforeDiscount', 0, 'passengerId', v_rider_id::text, 'tripId', v_trip_id::text
    ),
    'idem_b14_forged_0001'
  );
  if (v_out->>'code') <> 'INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM' then
    raise exception 'F5-07 failed: expected INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM, got %', v_out;
  end if;

  -- Commit valid reservation
  v_out := public.coride_reserve_seat_atomic(
    v_trip_id, v_rider_id, 1,
    jsonb_build_object(
      'explicitlyConsented', true, 'agreementVersion', 'v1', 'consentRecordedAt', '2026-12-08T08:05:00.000Z',
      'baseFareBeforeDiscount', 2.6, 'passengerId', v_rider_id::text, 'tripId', v_trip_id::text,
      'riderAtomicId', 'RDR-B14-01', 'riderAtomicSeq', 1
    ),
    'idem_b14_valid_0001'
  );
  if (v_out->>'ok')::boolean is not true then
    raise exception 'Valid reservation failed: %', v_out;
  end if;
  v_res_id := (v_out->>'reservation_id')::uuid;

  -- Persist authoritative leg statement
  v_out := public.coride_upsert_leg_statement_atomic(
    v_trip_id, v_res_id, v_rider_id, 1, 2,
    31.9539, 35.9106, 31.995, 35.865,
    2000, 3000, 300, 300, 20,
    now() - interval '15 minutes', now() - interval '2 minutes'
  );
  if (v_out->>'ok')::boolean is not true then
    raise exception 'F5-01 leg statement upsert failed: %', v_out;
  end if;

  -- Query participant statement for RIDER & CAPTAIN
  v_stmt := public.coride_get_participant_statement_atomic(v_rider_id, 'RIDER', v_trip_id, 20);
  if (v_stmt->>'ok')::boolean is not true
     or (v_stmt->>'total_legs_count')::integer <> 1
     or (v_stmt->>'total_settled_minor')::bigint <> 2300
     or (v_stmt->>'platform_commission_total_minor')::bigint <> 0 then
    raise exception 'F5-04 rider statement verification failed: %', v_stmt;
  end if;
end $$;

rollback;
