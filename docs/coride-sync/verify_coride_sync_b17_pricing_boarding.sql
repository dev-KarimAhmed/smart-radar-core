-- ============================================================================
-- Co-Ride Sync Sector — Staging Verification Harness for Batch 17 (Pricing & Boarding)
-- Reference: CMD-HARDENING-P13-PRICING-BOARDING-10 / INT-FORENSIC-CORIDE-2026-12-08-009-P13
-- Run ONLY in Staging AFTER applying init..b17 migrations in order.
-- Entire script runs inside BEGIN ... ROLLBACK (zero persistent mutation).
-- ============================================================================

begin;

select set_config('request.jwt.claim.role', 'service_role', true);

do $$
declare
  v_captain uuid := '17171717-1717-4171-8171-171717171701';
  v_p1 uuid := '17171717-1717-4171-8171-171717171711';
  v_p2 uuid := '17171717-1717-4171-8171-171717171712';
  v_p3 uuid := '17171717-1717-4171-8171-171717171713';
  v_trip_id uuid;
  v_res1 uuid; v_res2 uuid; v_res3 uuid;
  v_bad jsonb; v_ok jsonb;
  v_b1 jsonb; v_b2 jsonb; v_b3 jsonb;
  v_d1_early jsonb; v_d2 jsonb; v_d3 jsonb; v_d1_last jsonb;
begin
  -- 1. Reject invalid currencyCode and invalid minorUnitsPerMajor in coride_create_trip_atomic
  v_bad := public.coride_create_trip_atomic(
    v_captain, 31.95, 35.91, 32.02, 35.87, '892d590d69bffff', '892d590d22bffff',
    array['892d590d69bffff', '892d590d22bffff'], 'poly', 'OSRM', 'v1', 8000, 900, 320, 4,
    jsonb_build_object('captainId', v_captain, 'perKmRate', 0.4, 'perMinuteRate', 0.05, 'minimumFare', 1.5, 'currencyCode', 'BAD1', 'minorUnitsPerMajor', 1000, 'frozenAt', '2026-12-08T10:00:00.000Z', 'agreementVersion', 'v2-b17'),
    null, false, 'b17-bad-currency-01'
  );
  if (v_bad->>'code') <> 'INVALID_CURRENCY_CODE' then
    raise exception 'Expected INVALID_CURRENCY_CODE, got %', v_bad;
  end if;

  v_bad := public.coride_create_trip_atomic(
    v_captain, 31.95, 35.91, 32.02, 35.87, '892d590d69bffff', '892d590d22bffff',
    array['892d590d69bffff', '892d590d22bffff'], 'poly', 'OSRM', 'v1', 8000, 900, 320, 4,
    jsonb_build_object('captainId', v_captain, 'perKmRate', 0.4, 'perMinuteRate', 0.05, 'minimumFare', 1.5, 'currencyCode', 'SAR', 'minorUnitsPerMajor', 500, 'frozenAt', '2026-12-08T10:00:00.000Z', 'agreementVersion', 'v2-b17'),
    null, false, 'b17-bad-scale-01'
  );
  if (v_bad->>'code') <> 'INVALID_MINOR_UNITS_SCALE' then
    raise exception 'Expected INVALID_MINOR_UNITS_SCALE, got %', v_bad;
  end if;

  -- 2. Create trip with valid 100-minor-unit currency (SAR) & optional 20% captain discount
  v_ok := public.coride_create_trip_atomic(
    v_captain, 31.95, 35.91, 32.02, 35.87, '892d590d69bffff', '892d590d22bffff',
    array['892d590d69bffff', '892d590d22bffff'], 'poly', 'OSRM', 'v1', 8000, 900, 320, 4,
    jsonb_build_object('captainId', v_captain, 'perKmRate', 1.5, 'perMinuteRate', 0.25, 'minimumFare', 5.0, 'optionalShareDiscountPercent', 20, 'currencyCode', 'SAR', 'minorUnitsPerMajor', 100, 'frozenAt', '2026-12-08T10:00:00.000Z', 'agreementVersion', 'v2-b17'),
    null, false, 'b17-valid-trip-01'
  );
  if coalesce((v_ok->>'ok')::boolean, false) is not true or (v_ok->>'minor_units_per_major')::integer <> 100 then
    raise exception 'Expected valid SAR trip with minor_units_per_major=100, got %', v_ok;
  end if;
  v_trip_id := (v_ok->>'trip_id')::uuid;

  -- 3. Reserve 3 distinct passengers
  v_res1 := ((public.coride_reserve_seat_atomic(v_trip_id, v_p1, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v2-b17', 'consentRecordedAt', '2026-12-08T10:01:00.000Z', 'baseFareBeforeDiscount', 10.0, 'passengerId', v_p1, 'tripId', v_trip_id),
    'b17-res-p1-0001'))->>'reservation_id')::uuid;
  v_res2 := ((public.coride_reserve_seat_atomic(v_trip_id, v_p2, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v2-b17', 'consentRecordedAt', '2026-12-08T10:02:00.000Z', 'baseFareBeforeDiscount', 7.5, 'passengerId', v_p2, 'tripId', v_trip_id),
    'b17-res-p2-0001'))->>'reservation_id')::uuid;
  v_res3 := ((public.coride_reserve_seat_atomic(v_trip_id, v_p3, 1,
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', 'v2-b17', 'consentRecordedAt', '2026-12-08T10:03:00.000Z', 'baseFareBeforeDiscount', 8.0, 'passengerId', v_p3, 'tripId', v_trip_id),
    'b17-res-p3-0001'))->>'reservation_id')::uuid;

  -- 4. Board P1 -> Step 1, chime ON, NO popup, is_first_passenger=true, verbal off-system agreement
  v_b1 := public.coride_board_passenger_atomic(v_trip_id, v_res1, v_captain, 31.95, 35.91, 32.02, 35.87, 8000, 900, '2026-12-08T10:05:00.000Z');
  if (v_b1->>'actual_step')::integer <> 1 or (v_b1->>'is_first_passenger')::boolean is not true
     or (v_b1->>'agreement_channel') <> 'VERBAL_OFF_SYSTEM' or (v_b1->>'system_consent_gate_enforced')::boolean is not false
     or (v_b1->'popup_targets') <> '[]'::jsonb then
    raise exception 'Unexpected P1 boarding result: %', v_b1;
  end if;

  -- 5. Board P2 -> Step 2, chime ON, POPUP to PASSENGER_1 & PASSENGER_2
  v_b2 := public.coride_board_passenger_atomic(v_trip_id, v_res2, v_captain, 31.96, 35.90, 31.99, 35.89, 3000, 360, '2026-12-08T10:07:00.000Z');
  if (v_b2->>'actual_step')::integer <> 2 or (v_b2->'popup_targets') <> '["PASSENGER_1","PASSENGER_2"]'::jsonb then
    raise exception 'Unexpected P2 boarding result: %', v_b2;
  end if;

  -- 6. Guard: P1 CANNOT drop off while P2/P3 remain when enforce_first_passenger_until_last=true
  v_d1_early := public.coride_dropoff_passenger_atomic(v_trip_id, v_res1, v_captain, 4000, 4000, 450, 450, 20, true, '2026-12-08T10:08:00.000Z');
  if (v_d1_early->>'code') <> 'FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF' then
    raise exception 'Expected FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF, got %', v_d1_early;
  end if;

  -- 7. Drop off P2 while P1 stays onboard
  v_d2 := public.coride_dropoff_passenger_atomic(v_trip_id, v_res2, v_captain, 0, 3000, 0, 360, 20, true, '2026-12-08T10:12:00.000Z');
  if coalesce((v_d2->>'ok')::boolean, false) is not true
     or (v_d2->>'master_trip_remains_active')::boolean is not true
     or (v_d2->>'first_passenger_remains_onboard')::boolean is not true then
    raise exception 'Unexpected P2 dropoff result: %', v_d2;
  end if;

  -- 8. Step 3 Drift Fix: P3 boards after P2 dropped off (P1 still onboard) -> MUST be Step 3 (PASSENGER_3 ONLY!)
  v_b3 := public.coride_board_passenger_atomic(v_trip_id, v_res3, v_captain, 31.99, 35.89, 32.01, 35.88, 3000, 360, '2026-12-08T10:15:00.000Z');
  if (v_b3->>'actual_step')::integer <> 3 or (v_b3->'popup_targets') <> '["PASSENGER_3"]'::jsonb then
    raise exception 'Step 3 Drift Fix failed — expected actual_step=3 & [PASSENGER_3], got %', v_b3;
  end if;

  -- 9. Drop off P3, then drop off P1 LAST with split solo+shared fare continuity
  v_d3 := public.coride_dropoff_passenger_atomic(v_trip_id, v_res3, v_captain, 0, 3000, 0, 360, 20, true, '2026-12-08T10:20:00.000Z');
  if coalesce((v_d3->>'ok')::boolean, false) is not true or (v_d3->>'first_passenger_remains_onboard')::boolean is not true then
    raise exception 'Unexpected P3 dropoff result: %', v_d3;
  end if;

  v_d1_last := public.coride_dropoff_passenger_atomic(v_trip_id, v_res1, v_captain, 2000, 6000, 180, 720, 20, true, '2026-12-08T10:25:00.000Z');
  if coalesce((v_d1_last->>'ok')::boolean, false) is not true
     or (v_d1_last->>'master_trip_remains_active')::boolean is not false
     or (v_d1_last->'statement_calc'->>'platform_commission_minor')::bigint <> 0 then
    raise exception 'Unexpected P1 final dropoff result: %', v_d1_last;
  end if;
end $$;

rollback;
