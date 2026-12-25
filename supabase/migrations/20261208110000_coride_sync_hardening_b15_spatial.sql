-- ============================================================================
-- Co-Ride Sync Sector — Batch 15 Spatial H3 Pre-Filter & Route Hardening (Export-Only)
-- Reference: INT-FORENSIC-CORIDE-2026-12-08-006-P13 (Protocol 13 Approved Scope)
-- Scope: G1-B/C, G2-A/B, G3-C, G4-A/C, G5-B (G1-A route-update explicitly excluded).
-- Deployment: Apply AFTER 20261208100000_coride_sync_hardening_b14.sql via human handover.
--             Do NOT execute automatically against live Supabase from AI Studio.
-- ============================================================================

-- 1. Persist one-time deterministic route fingerprint on coride_trips (G5-B)
alter table public.coride_trips
  add column if not exists route_signature text;

-- 2. Partial H3 spatial index on active pooled candidates for captain-side pre-filter (G2-B)
create index if not exists idx_coride_pool_active_h3_seats
  on public.coride_scheduled_pool (origin_h3, destination_h3, desired_departure_at)
  where pool_status = 'POOLED';

-- 3. Harden coride_create_trip_atomic: non-empty H3 corridor, <= 2500 cells, endpoint coherence & route_signature (G1-C, G3-C, G5-B)
create or replace function public.coride_create_trip_atomic(
  p_captain_id uuid, p_origin_lat double precision, p_origin_lng double precision,
  p_destination_lat double precision, p_destination_lng double precision,
  p_origin_h3 text, p_destination_h3 text, p_corridor_h3_cells text[],
  p_polyline text, p_route_source text, p_route_version text,
  p_distance_meters integer, p_duration_seconds integer, p_heading_degrees double precision,
  p_passenger_seat_capacity integer, p_pricing_snapshot jsonb,
  p_shared_discount_matrix jsonb, p_is_private_offplatform boolean, p_idempotency_key text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_cap public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_existing public.coride_trips%rowtype; v_has_open boolean := false; v_idem text;
  v_origin_h3 text; v_dest_h3 text; v_corridor_len integer; v_sig text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_captain_id is null or p_passenger_seat_capacity is null or p_passenger_seat_capacity < 1 or p_passenger_seat_capacity > 8 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SEAT_CAPACITY');
  end if;

  v_origin_h3 := btrim(coalesce(p_origin_h3, ''));
  v_dest_h3 := btrim(coalesce(p_destination_h3, ''));
  if v_origin_h3 = '' or v_dest_h3 = '' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_H3_CELL');
  end if;
  v_corridor_len := coalesce(array_length(p_corridor_h3_cells, 1), 0);
  if v_corridor_len < 1 then
    return jsonb_build_object('ok', false, 'code', 'EMPTY_CORRIDOR_H3_CELLS');
  end if;
  if v_corridor_len > 2500 then
    return jsonb_build_object('ok', false, 'code', 'CORRIDOR_H3_LIMIT_EXCEEDED');
  end if;
  if not (v_origin_h3 = any(p_corridor_h3_cells) and v_dest_h3 = any(p_corridor_h3_cells)) then
    return jsonb_build_object('ok', false, 'code', 'CORRIDOR_ENDPOINT_MISMATCH');
  end if;

  if p_pricing_snapshot is null or jsonb_typeof(p_pricing_snapshot) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PRICING_SNAPSHOT');
  end if;
  if public.coride_jsonb_has_forbidden_platform_key(p_pricing_snapshot, 0) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN_CLIENT_PRICING_FIELD');
  end if;
  if btrim(coalesce(p_pricing_snapshot->>'captainId', '')) <> p_captain_id::text then
    return jsonb_build_object('ok', false, 'code', 'PRICING_SNAPSHOT_CAPTAIN_MISMATCH');
  end if;
  if jsonb_typeof(p_pricing_snapshot->'minimumFare') <> 'number' or (p_pricing_snapshot->>'minimumFare')::numeric < 0
     or (p_pricing_snapshot ? 'perKmRate' and (jsonb_typeof(p_pricing_snapshot->'perKmRate') <> 'number' or (p_pricing_snapshot->>'perKmRate')::numeric < 0))
     or (p_pricing_snapshot ? 'perMinuteRate' and (jsonb_typeof(p_pricing_snapshot->'perMinuteRate') <> 'number' or (p_pricing_snapshot->>'perMinuteRate')::numeric < 0))
     or (p_pricing_snapshot ? 'shortTripMaxMeters' and p_pricing_snapshot->'shortTripMaxMeters' <> 'null'::jsonb and (jsonb_typeof(p_pricing_snapshot->'shortTripMaxMeters') <> 'number' or (p_pricing_snapshot->>'shortTripMaxMeters')::numeric < 0))
     or (p_pricing_snapshot ? 'optionalShareDiscountPercent' and p_pricing_snapshot->'optionalShareDiscountPercent' <> 'null'::jsonb and (jsonb_typeof(p_pricing_snapshot->'optionalShareDiscountPercent') <> 'number' or (p_pricing_snapshot->>'optionalShareDiscountPercent')::numeric < 0 or (p_pricing_snapshot->>'optionalShareDiscountPercent')::numeric > 100)) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PRICING_NUMERIC_FIELDS');
  end if;

  if p_idempotency_key is not null then
    v_idem := btrim(p_idempotency_key);
    if not public.coride_is_valid_idempotency_key(v_idem) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY'); end if;
    perform pg_advisory_xact_lock(hashtextextended(v_idem, 5));
    select * into v_existing from public.coride_trips where idempotency_key = v_idem;
    if found then
      if v_existing.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
      if v_existing.passenger_seat_capacity <> p_passenger_seat_capacity or v_existing.origin_h3 <> v_origin_h3 or v_existing.destination_h3 <> v_dest_h3 then
        return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
      end if;
      return jsonb_build_object('ok', true, 'idempotent_replay', true, 'trip_id', v_existing.id, 'status', v_existing.status, 'available_passenger_seats', v_existing.available_passenger_seats, 'route_signature', v_existing.route_signature);
    end if;
  end if;

  select * into v_cap from public.coride_captain_states where captain_id = p_captain_id for update;
  if found and (v_cap.is_private_offplatform or v_cap.vehicle_state <> 'AVAILABLE') then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_NOT_AVAILABLE_FOR_NEW_TRIP');
  end if;
  select exists (select 1 from public.coride_trips t where t.captain_id = p_captain_id and t.status in ('OPEN', 'ACTIVE')) into v_has_open;
  if (found and v_cap.active_trip_id is not null) or v_has_open then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_ALREADY_HAS_OPEN_TRIP');
  end if;

  v_sig := 'rsig_' || substring(md5(
    round(p_origin_lat::numeric, 5)::text || '|' || round(p_origin_lng::numeric, 5)::text || '|' ||
    round(p_destination_lat::numeric, 5)::text || '|' || round(p_destination_lng::numeric, 5)::text || '|' ||
    btrim(coalesce(p_polyline, ''))
  ) from 1 for 16);

  insert into public.coride_trips (
    captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_signature, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats,
    pricing_snapshot, shared_discount_matrix, is_private_offplatform, idempotency_key
  ) values (
    p_captain_id, 'OPEN', p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    v_origin_h3, v_dest_h3, p_corridor_h3_cells, p_polyline, v_sig, p_route_source, p_route_version,
    p_distance_meters, p_duration_seconds, p_heading_degrees, p_passenger_seat_capacity, p_passenger_seat_capacity,
    p_pricing_snapshot, p_shared_discount_matrix, coalesce(p_is_private_offplatform, false), v_idem
  ) returning * into v_trip;

  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id, is_private_offplatform, last_verified_at, updated_at)
  values (p_captain_id, case when v_trip.is_private_offplatform then 'OFFLINE_PRIVATE_TRIP' else 'AVAILABLE' end, v_trip.id, v_trip.is_private_offplatform, now(), now())
  on conflict (captain_id) do update set
    vehicle_state = excluded.vehicle_state, active_trip_id = excluded.active_trip_id,
    is_private_offplatform = excluded.is_private_offplatform, last_verified_at = now(), updated_at = now();

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_captain_id, 'CREATE_TRIP_ATOMIC', 'coride_trip', v_trip.id, 'OPEN',
    jsonb_build_object('seat_capacity', p_passenger_seat_capacity, 'corridor_cell_count', v_corridor_len, 'route_signature', v_sig, 'is_private_offplatform', v_trip.is_private_offplatform)
  );
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'trip_id', v_trip.id, 'status', v_trip.status, 'available_passenger_seats', v_trip.available_passenger_seats, 'route_signature', v_sig);
end;
$$;

-- 4. Server-Side Deterministic H3 Resolution 9 Spatial Pre-Filter RPC (ZERO LLM, ZERO Pre-Commit PII, Decisive Seat-Closure — G2-A, G4-A, G4-C)
create or replace function public.coride_match_candidates_h3_atomic(
  p_trip_id uuid,
  p_captain_id uuid,
  p_max_count integer default null
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
set lock_timeout = '3s'
set statement_timeout = '5s'
as $$
declare
  v_jwt_role text;
  v_trip public.coride_trips%rowtype;
  v_cap public.coride_captain_states%rowtype;
  v_effective_limit integer;
  v_candidates jsonb;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;
  if p_trip_id is null or p_captain_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MATCH_PARAMETERS');
  end if;

  select * into v_trip from public.coride_trips where id = p_trip_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND');
  end if;
  if v_trip.captain_id <> p_captain_id then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN');
  end if;
  if v_trip.status not in ('OPEN', 'ACTIVE') then
    return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_ACCEPTING_REQUESTS');
  end if;

  select * into v_cap from public.coride_captain_states where captain_id = p_captain_id;
  if v_trip.is_private_offplatform or (found and (v_cap.is_private_offplatform or v_cap.vehicle_state in ('OFFLINE_PRIVATE_TRIP', 'COMPLETED'))) then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_ON_PRIVATE_TRIP');
  end if;

  -- Decisive immediate scan closure as soon as available passenger seats reach 0 (G4-C)
  if v_trip.available_passenger_seats <= 0 then
    return jsonb_build_object(
      'ok', true,
      'scan_closed', true,
      'reason', 'NO_AVAILABLE_SEATS_SCAN_CLOSED',
      'passenger_seat_capacity', v_trip.passenger_seat_capacity,
      'available_passenger_seats', 0,
      'pii_stripped', true,
      'llm_used', false,
      'candidates', '[]'::jsonb
    );
  end if;

  -- maxCount depends strictly on vehicle seat capacity and available seats (G4-C)
  if p_max_count is not null and (p_max_count < 1 or p_max_count > v_trip.passenger_seat_capacity) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_MAX_COUNT_EXCEEDS_CAPACITY');
  end if;

  v_effective_limit := least(
    coalesce(p_max_count, v_trip.available_passenger_seats),
    v_trip.available_passenger_seats,
    v_trip.passenger_seat_capacity
  );

  -- Pure H3 Resolution 9 corridor membership pre-filter; ZERO PII (no requester_id/phone/email/name);
  -- coordinates coarsened to 3 decimal places (~110m grid) so doorstep GPS is never exposed pre-commit (G4-A).
  select coalesce(jsonb_agg(row_json), '[]'::jsonb)
  into v_candidates
  from (
    select jsonb_build_object(
      'candidateId', sp.id,
      'pickupLat', round(sp.origin_lat::numeric, 3)::double precision,
      'pickupLng', round(sp.origin_lng::numeric, 3)::double precision,
      'pickupH3', sp.origin_h3,
      'dropoffLat', round(sp.destination_lat::numeric, 3)::double precision,
      'dropoffLng', round(sp.destination_lng::numeric, 3)::double precision,
      'dropoffH3', sp.destination_h3,
      'requestedSeats', sp.requested_seats,
      'departureWindowStart', sp.desired_departure_at,
      'departureWindowEnd', sp.expires_at
    ) as row_json
    from public.coride_scheduled_pool sp
    where sp.pool_status = 'POOLED'
      and sp.expires_at > now()
      and sp.requester_id <> v_trip.captain_id
      and sp.requested_seats <= v_trip.available_passenger_seats
      and sp.origin_h3 = any(v_trip.corridor_h3_cells)
      and sp.destination_h3 = any(v_trip.corridor_h3_cells)
      and not exists (
        select 1 from public.user_blocks b
        where (b.blocker_id = v_trip.captain_id and b.blocked_id = sp.requester_id)
           or (b.blocker_id = sp.requester_id and b.blocked_id = v_trip.captain_id)
      )
    order by sp.desired_departure_at asc, sp.id asc
    limit v_effective_limit
  ) ranked;

  return jsonb_build_object(
    'ok', true,
    'scan_closed', false,
    'passenger_seat_capacity', v_trip.passenger_seat_capacity,
    'available_passenger_seats', v_trip.available_passenger_seats,
    'effective_limit', v_effective_limit,
    'pii_stripped', true,
    'llm_used', false,
    'candidates', v_candidates
  );
end;
$$;

revoke all on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text) to service_role;

revoke all on function public.coride_match_candidates_h3_atomic(uuid, uuid, integer) from public, anon, authenticated;
grant execute on function public.coride_match_candidates_h3_atomic(uuid, uuid, integer) to service_role;
