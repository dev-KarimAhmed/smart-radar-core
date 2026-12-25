-- ============================================================================
-- Co-Ride Sync Sector — Staging Verification Script for Batch 16 (Manual Join 150m Time & Location)
-- Reference: CMD-HARDENING-P13-MANUAL-JOIN-09 (INT-FORENSIC-CORIDE-2026-12-08-008-P13)
-- Runs entirely inside BEGIN ... ROLLBACK so ZERO persistent rows remain.
-- ============================================================================

begin;

-- 1. Verify service_role-only grants and hardened function configs on both RPCs
do $$
declare
  v_fn text;
  v_cfg text[];
  v_rpcs text[] := array[
    'public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text)',
    'public.coride_manual_join_with_location_atomic(uuid, uuid, uuid, text, double precision, double precision, text, double precision, boolean, boolean, timestamptz, text)'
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

-- 2. Verify M7-A, M7-B, M7-D end-to-end inside rolled-back Staging transaction
do $$
declare
  v_cap uuid := gen_random_uuid();
  v_rider uuid := gen_random_uuid();
  v_trip uuid := gen_random_uuid();
  v_bad_h3 jsonb;
  v_no_ts jsonb;
  v_ok jsonb;
  v_replay jsonb;
  v_snap jsonb;
  v_audit jsonb;
begin
  perform set_config('request.jwt.claim.role', 'service_role', true);

  insert into public.coride_captain_states (captain_id, vehicle_state, is_private_offplatform)
  values (v_cap, 'ON_TRIP', false);

  insert into public.coride_trips (
    id, captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats,
    pricing_snapshot, is_private_offplatform
  ) values (
    v_trip, v_cap, 'ACTIVE', 31.9500, 35.9100, 31.9800, 35.9100,
    '892d0c24903ffff', '892d0c2496bffff', array['892d0c24903ffff', '892d0c2493bffff', '892d0c2496bffff'],
    'poly_b16_test', 'osrm', 'v1', 3300, 420, 0, 3, 2,
    jsonb_build_object('captainId', v_cap::text, 'perKmRate', 0.25, 'perMinuteRate', 0.05, 'minimumFare', 1.5, 'agreementVersion', 'b16-v1', 'frozenAt', now()),
    false
  );

  -- Outside corridor H3 cell must be rejected
  v_bad_h3 := public.coride_manual_join_with_location_atomic(
    v_trip, v_cap, v_rider, 'req-b16-badh3', 31.9650, 35.9100, '892d0c2ffffffff', 45.0, true, true, now(), 'selftest-b16-badh3'
  );
  if (v_bad_h3->>'code') <> 'OUTSIDE_CORRIDOR_H3' or (v_bad_h3->>'auto_sync_allowed')::boolean <> false then
    raise exception 'Expected OUTSIDE_CORRIDOR_H3 with auto_sync_allowed=false, got: %', v_bad_h3;
  end if;

  -- Missing timestamp must be rejected
  v_no_ts := public.coride_manual_join_with_location_atomic(
    v_trip, v_cap, v_rider, 'req-b16-nots', 31.9650, 35.9100, '892d0c2493bffff', 45.0, true, true, null, 'selftest-b16-nots'
  );
  if (v_no_ts->>'code') <> 'MISSING_ACTIVATED_AT' then
    raise exception 'Expected MISSING_ACTIVATED_AT, got: %', v_no_ts;
  end if;

  -- Valid join records time + location in BOTH reservation consent snapshot AND audit event
  v_ok := public.coride_manual_join_with_location_atomic(
    v_trip, v_cap, v_rider, 'req-b16-ok', 31.9650, 35.9100, '892d0c2493bffff', 45.0, true, true, '2026-12-08T10:00:00Z'::timestamptz, 'selftest-b16-ok-001'
  );
  if coalesce((v_ok->>'ok')::boolean, false) is not true
     or (v_ok->>'auto_sync_allowed')::boolean <> false
     or (v_ok->>'platform_imposed_discount_percent')::int <> 0
     or (v_ok->>'remaining_seats')::int <> 1 then
    raise exception 'Valid b16 manual join failed: %', v_ok;
  end if;

  select passenger_consent_snapshot into v_snap from public.coride_reservations where id = (v_ok->>'reservation_id')::uuid;
  if v_snap->>'passengerH3' <> '892d0c2493bffff' or (v_snap->>'autoSyncAllowed')::boolean <> false or v_snap->>'activatedAt' is null then
    raise exception 'Reservation consent snapshot missing location/time/autoSyncAllowed: %', v_snap;
  end if;

  select payload into v_audit from public.coride_audit_events where id = (v_ok->>'audit_event_id')::uuid;
  if v_audit->>'passenger_h3' <> '892d0c2493bffff' or v_audit->>'activated_at' is null or (v_audit->>'auto_sync_allowed')::boolean <> false then
    raise exception 'Audit event missing location/time/auto_sync_allowed: %', v_audit;
  end if;

  -- Idempotent replay must succeed without decrementing seats again
  v_replay := public.coride_manual_join_with_location_atomic(
    v_trip, v_cap, v_rider, 'req-b16-ok', 31.9650, 35.9100, '892d0c2493bffff', 45.0, true, true, '2026-12-08T10:00:00Z'::timestamptz, 'selftest-b16-ok-001'
  );
  if coalesce((v_replay->>'idempotent_replay')::boolean, false) is not true or (v_replay->>'remaining_seats')::int <> 1 then
    raise exception 'Idempotent replay failed: %', v_replay;
  end if;
end;
$$;

rollback;
