-- ============================================================================
-- Co-Ride Sync Sector — Export-Only Transactional Verifier for Batch 15 Spatial
-- Reference: INT-FORENSIC-CORIDE-2026-12-08-006-P13 (Protocol 13 Approved Scope)
-- Safe rollback script for human Staging validation (zero persistent writes).
-- ============================================================================

begin;

do $$
declare
  v_cap uuid := gen_random_uuid();
  v_rider_ok uuid := gen_random_uuid();
  v_rider_blk uuid := gen_random_uuid();
  v_h3_a text := '892d34a1b67ffff';
  v_h3_b text := '892d34a1b6bffff';
  v_h3_far text := '892d3400003ffff';
  v_pricing jsonb;
  v_res jsonb;
  v_trip_id uuid;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);
  v_pricing := jsonb_build_object('captainId', v_cap::text, 'minimumFare', 1.5, 'perKmRate', 0.35, 'perMinuteRate', 0.05);

  -- 1. Reject empty corridor_h3_cells on trip creation (G1-C)
  v_res := public.coride_create_trip_atomic(
    v_cap, 31.9539, 35.9106, 31.9950, 35.8600,
    v_h3_a, v_h3_b, '{}'::text[], 'poly_test', 'osrm', '1',
    8500, 900, 310, 3, v_pricing, null, false, 'idem-b15sp-empty-001'
  );
  assert (v_res->>'ok')::boolean = false and (v_res->>'code') = 'EMPTY_CORRIDOR_H3_CELLS',
    format('Expected EMPTY_CORRIDOR_H3_CELLS, got: %s', v_res);

  -- 2. Reject endpoint mismatch in corridor_h3_cells (G1-C)
  v_res := public.coride_create_trip_atomic(
    v_cap, 31.9539, 35.9106, 31.9950, 35.8600,
    v_h3_a, v_h3_b, array[v_h3_a], 'poly_test', 'osrm', '1',
    8500, 900, 310, 3, v_pricing, null, false, 'idem-b15sp-mismatch-001'
  );
  assert (v_res->>'ok')::boolean = false and (v_res->>'code') = 'CORRIDOR_ENDPOINT_MISMATCH',
    format('Expected CORRIDOR_ENDPOINT_MISMATCH, got: %s', v_res);

  -- 3. Create valid trip and verify one-time route_signature persistence (G5-B)
  v_res := public.coride_create_trip_atomic(
    v_cap, 31.9539, 35.9106, 31.9950, 35.8600,
    v_h3_a, v_h3_b, array[v_h3_a, v_h3_b], 'poly_valid_01', 'osrm', '1',
    8500, 900, 310, 2, v_pricing, null, false, 'idem-b15sp-valid-001'
  );
  assert (v_res->>'ok')::boolean = true and (v_res->>'route_signature') like 'rsig_%',
    format('Expected valid creation with route_signature, got: %s', v_res);
  v_trip_id := (v_res->>'trip_id')::uuid;

  -- 4. Seed pooled candidates (1 valid in-corridor, 1 out-of-corridor)
  insert into public.coride_scheduled_pool (
    requester_id, desired_departure_at, expires_at,
    origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, requested_seats, pool_status
  ) values
    (v_rider_ok, now() + interval '12 hours', now() + interval '14 hours', 31.953912, 35.910612, 31.995012, 35.860012, v_h3_a, v_h3_b, 1, 'POOLED'),
    (v_rider_blk, now() + interval '12 hours', now() + interval '14 hours', 32.556800, 35.846900, 32.560000, 35.850000, v_h3_far, v_h3_far, 1, 'POOLED');

  -- 5. Verify maxCount > passenger_seat_capacity rejected (G4-C)
  v_res := public.coride_match_candidates_h3_atomic(v_trip_id, v_cap, 5);
  assert (v_res->>'ok')::boolean = false and (v_res->>'code') = 'INVALID_MAX_COUNT_EXCEEDS_CAPACITY',
    format('Expected INVALID_MAX_COUNT_EXCEEDS_CAPACITY, got: %s', v_res);

  -- 6. Verify H3 spatial match returns only in-corridor candidate with coarsened GPS & zero PII (G2-A, G4-A)
  v_res := public.coride_match_candidates_h3_atomic(v_trip_id, v_cap, 2);
  assert (v_res->>'ok')::boolean = true and (v_res->>'scan_closed')::boolean = false,
    format('Expected ok match response, got: %s', v_res);
  assert jsonb_array_length(v_res->'candidates') = 1,
    format('Expected 1 H3 matched candidate, got: %s', v_res);
  assert not ((v_res->'candidates'->0) ? 'requester_id') and not ((v_res->'candidates'->0) ? 'phone'),
    format('PII leaked in candidate payload: %s', v_res);
  assert ((v_res->'candidates'->0)->>'pickupLat')::double precision = 31.954,
    format('Expected 3-decimal coarsened lat 31.954, got: %s', v_res->'candidates'->0);

  -- 7. Fill all seats -> verify immediate scan closure (G4-C)
  update public.coride_trips set available_passenger_seats = 0 where id = v_trip_id;
  v_res := public.coride_match_candidates_h3_atomic(v_trip_id, v_cap, 1);
  assert (v_res->>'ok')::boolean = true
    and (v_res->>'scan_closed')::boolean = true
    and (v_res->>'reason') = 'NO_AVAILABLE_SEATS_SCAN_CLOSED'
    and jsonb_array_length(v_res->'candidates') = 0,
    format('Expected immediate NO_AVAILABLE_SEATS_SCAN_CLOSED, got: %s', v_res);
end;
$$;

rollback;
