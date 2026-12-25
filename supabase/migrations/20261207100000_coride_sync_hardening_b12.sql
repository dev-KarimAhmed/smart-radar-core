-- ============================================================================
-- Co-Ride Sync Sector — Batch 12 Forensic Hardening (Export-Only)
-- Reference: INT-FORENSIC-CORIDE-2026-12-07-004 (F4-01a/c/d, F4-02, F4-03, F4-06b)
-- Apply AFTER init..b11 migrations via human handover (NEVER live from AI Studio).
-- Preserves 0% neutrality, Append-Only audit immutability, & 100% isolation.
-- ============================================================================

-- 1. F4-03 / F4-06b: Optional idempotency_key on coride_trips + unified key regex validator
alter table public.coride_trips add column if not exists idempotency_key text;
create unique index if not exists idx_coride_trips_idempotency_key
  on public.coride_trips (idempotency_key) where idempotency_key is not null;

create or replace function public.coride_is_valid_idempotency_key(p_key text)
returns boolean language sql immutable set search_path = pg_catalog, public as $$
  select p_key is not null and btrim(p_key) ~ '^[A-Za-z0-9._:-]{8,128}$';
$$;

-- 2. F4-03: Platform-neutral forbidden key scanner for captain pricing snapshots (allows captain rates)
create or replace function public.coride_jsonb_has_forbidden_platform_key(
  p_val jsonb, p_depth integer default 0
) returns boolean language plpgsql immutable set search_path = pg_catalog, public as $$
declare v_key text; v_norm text; v_child jsonb;
begin
  if p_depth > 8 then return true; end if;
  if p_val is null then return false; end if;
  if jsonb_typeof(p_val) = 'object' then
    for v_key, v_child in select key, value from jsonb_each(p_val) loop
      v_norm := regexp_replace(lower(v_key), '[_-]', '', 'g');
      if v_key in ('__proto__', 'prototype', 'constructor') or v_norm = any(array[
        'platformimposeddiscountpercent', 'platformimposedpenaltyamount', 'platformcommission',
        'commissionpercent', 'platformfee', 'disputefee', 'penaltyamount',
        'userrestrictionflag', 'shadowbanflag', 'proto', 'prototype', 'constructor'
      ]) then return true; end if;
      if public.coride_jsonb_has_forbidden_platform_key(v_child, p_depth + 1) then return true; end if;
    end loop;
  elsif jsonb_typeof(p_val) = 'array' then
    for v_child in select value from jsonb_array_elements(p_val) loop
      if public.coride_jsonb_has_forbidden_platform_key(v_child, p_depth + 1) then return true; end if;
    end loop;
  end if;
  return false;
end;
$$;

-- 3. F4-01a/c + F4-02: Canonical lock order (captain_states -> trips) & strict transition matrix
create or replace function public.coride_transition_trip_status_atomic(
  p_trip_id uuid, p_captain_id uuid, p_target_status text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_owner_id uuid; v_cap public.coride_captain_states%rowtype;
  v_trip public.coride_trips%rowtype; v_active_res integer := 0;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_trip_id is null or p_captain_id is null or p_target_status not in ('OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET_STATUS');
  end if;
  -- Canonical lock order: coride_captain_states -> coride_trips (eliminates 40P01 deadlock)
  select captain_id into v_owner_id from public.coride_trips where id = p_trip_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_owner_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  select * into v_cap from public.coride_captain_states where captain_id = v_owner_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  if v_trip.status = p_target_status then
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'trip_id', v_trip.id, 'status', v_trip.status);
  end if;
  if v_trip.status in ('COMPLETED', 'CANCELLED') then return jsonb_build_object('ok', false, 'code', 'TRIP_TERMINAL_STATE'); end if;
  if v_trip.status = 'ACTIVE' and p_target_status = 'OPEN' then return jsonb_build_object('ok', false, 'code', 'INVALID_TRIP_STATUS_TRANSITION'); end if;
  select count(*) into v_active_res from public.coride_reservations
  where trip_id = p_trip_id and commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP');
  if p_target_status = 'COMPLETED' and v_active_res > 0 then return jsonb_build_object('ok', false, 'code', 'ACTIVE_RESERVATIONS_PREVENT_COMPLETION'); end if;
  if p_target_status = 'CANCELLED' and v_active_res > 0 then return jsonb_build_object('ok', false, 'code', 'ACTIVE_RESERVATIONS_PREVENT_CANCELLATION'); end if;
  update public.coride_trips set status = p_target_status, updated_at = now() where id = p_trip_id returning * into v_trip;
  if p_target_status = 'ACTIVE' then
    update public.coride_captain_states set vehicle_state = 'ON_TRIP', active_trip_id = p_trip_id, updated_at = now() where captain_id = p_captain_id;
  elsif p_target_status = 'COMPLETED' then
    update public.coride_captain_states set vehicle_state = 'COMPLETED', active_trip_id = null, updated_at = now() where captain_id = p_captain_id;
  elsif p_target_status = 'CANCELLED' then
    update public.coride_captain_states set vehicle_state = 'AVAILABLE', active_trip_id = null, updated_at = now() where captain_id = p_captain_id and active_trip_id = p_trip_id;
  end if;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'TRANSITION_TRIP_STATUS_ATOMIC', 'coride_trip', p_trip_id, p_target_status, jsonb_build_object('target_status', p_target_status));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'trip_id', v_trip.id, 'status', v_trip.status);
end;
$$;

-- 4. F4-01a + F4-02: Enforce legal captain state transitions & COMPLETED -> AVAILABLE readiness
create or replace function public.coride_set_captain_state_atomic(
  p_captain_id uuid, p_target_state text, p_active_trip_id uuid default null,
  p_is_private_offplatform boolean default false, p_captain_confirmed_readiness boolean default false,
  p_captain_ended_private_trip boolean default false
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare v_jwt_role text; v_cur public.coride_captain_states%rowtype; v_active_res integer := 0;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_captain_id is null or p_target_state not in ('AVAILABLE', 'RESERVED', 'ON_TRIP', 'COMPLETED', 'OFFLINE_PRIVATE_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;
  select * into v_cur from public.coride_captain_states where captain_id = p_captain_id for update;
  if found and v_cur.active_trip_id is not null then
    select count(*) into v_active_res from public.coride_reservations
    where trip_id = v_cur.active_trip_id and commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP');
  end if;
  if p_target_state = 'AVAILABLE' and v_active_res > 0 then
    return jsonb_build_object('ok', false, 'code', 'CANNOT_RETURN_AVAILABLE_WITH_ACTIVE_PASSENGERS');
  end if;
  if found and v_cur.vehicle_state <> p_target_state then
    if v_cur.vehicle_state = 'OFFLINE_PRIVATE_TRIP' then
      if p_target_state <> 'AVAILABLE' or not coalesce(p_captain_ended_private_trip, false) or not coalesce(p_captain_confirmed_readiness, false) then
        return jsonb_build_object('ok', false, 'code', 'PRIVATE_TRIP_REQUIRES_EXPLICIT_END');
      end if;
    elsif v_cur.vehicle_state = 'COMPLETED' then
      if p_target_state = 'AVAILABLE' and not coalesce(p_captain_confirmed_readiness, false) then
        return jsonb_build_object('ok', false, 'code', 'CAPTAIN_READINESS_CONFIRMATION_REQUIRED');
      elsif p_target_state not in ('AVAILABLE', 'OFFLINE_PRIVATE_TRIP') then
        return jsonb_build_object('ok', false, 'code', 'INVALID_STATE_TRANSITION');
      end if;
    elsif v_cur.vehicle_state = 'AVAILABLE' and p_target_state in ('ON_TRIP', 'COMPLETED') then
      return jsonb_build_object('ok', false, 'code', 'INVALID_STATE_TRANSITION');
    elsif v_cur.vehicle_state = 'ON_TRIP' and p_target_state = 'RESERVED' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_STATE_TRANSITION');
    end if;
  end if;
  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id, is_private_offplatform, last_verified_at, updated_at)
  values (p_captain_id, p_target_state, case when p_target_state = 'AVAILABLE' then null else coalesce(p_active_trip_id, v_cur.active_trip_id) end,
    coalesce(p_is_private_offplatform, p_target_state = 'OFFLINE_PRIVATE_TRIP'), now(), now())
  on conflict (captain_id) do update set
    vehicle_state = excluded.vehicle_state, active_trip_id = excluded.active_trip_id,
    is_private_offplatform = excluded.is_private_offplatform, last_verified_at = now(), updated_at = now();
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'SET_CAPTAIN_STATE_ATOMIC', 'coride_captain_state', p_captain_id, p_target_state,
    jsonb_build_object('previous_state', v_cur.vehicle_state, 'target_state', p_target_state, 'is_private_offplatform', coalesce(p_is_private_offplatform, p_target_state = 'OFFLINE_PRIVATE_TRIP')));
  return jsonb_build_object('ok', true, 'captain_id', p_captain_id, 'vehicle_state', p_target_state);
end;
$$;

-- 5. F4-01a + F4-03 + F4-06b: Prevent duplicate OPEN trips, validate pricing snapshot, support idempotency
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
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_captain_id is null or p_passenger_seat_capacity is null or p_passenger_seat_capacity < 1 or p_passenger_seat_capacity > 8 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SEAT_CAPACITY');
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
      if v_existing.passenger_seat_capacity <> p_passenger_seat_capacity or v_existing.origin_h3 <> btrim(p_origin_h3) or v_existing.destination_h3 <> btrim(p_destination_h3) then
        return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
      end if;
      return jsonb_build_object('ok', true, 'idempotent_replay', true, 'trip_id', v_existing.id, 'status', v_existing.status, 'available_passenger_seats', v_existing.available_passenger_seats);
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
  insert into public.coride_trips (
    captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats,
    pricing_snapshot, shared_discount_matrix, is_private_offplatform, idempotency_key
  ) values (
    p_captain_id, 'OPEN', p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    btrim(p_origin_h3), btrim(p_destination_h3), coalesce(p_corridor_h3_cells, '{}'::text[]),
    p_polyline, p_route_source, p_route_version, p_distance_meters, p_duration_seconds, p_heading_degrees,
    p_passenger_seat_capacity, p_passenger_seat_capacity, p_pricing_snapshot, p_shared_discount_matrix,
    coalesce(p_is_private_offplatform, false), v_idem
  ) returning * into v_trip;
  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id, is_private_offplatform, last_verified_at, updated_at)
  values (p_captain_id, case when v_trip.is_private_offplatform then 'OFFLINE_PRIVATE_TRIP' else 'AVAILABLE' end, v_trip.id, v_trip.is_private_offplatform, now(), now())
  on conflict (captain_id) do update set
    vehicle_state = excluded.vehicle_state, active_trip_id = excluded.active_trip_id,
    is_private_offplatform = excluded.is_private_offplatform, last_verified_at = now(), updated_at = now();
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'CREATE_TRIP_ATOMIC', 'coride_trip', v_trip.id, 'OPEN', jsonb_build_object('seat_capacity', p_passenger_seat_capacity, 'is_private_offplatform', v_trip.is_private_offplatform));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'trip_id', v_trip.id, 'status', v_trip.status, 'available_passenger_seats', v_trip.available_passenger_seats);
end;
$$;

-- Backward-compatible 18-arg wrapper preserving existing callers & verify_coride_sync_b10_b11.sql
create or replace function public.coride_create_trip_atomic(
  p_captain_id uuid, p_origin_lat double precision, p_origin_lng double precision,
  p_destination_lat double precision, p_destination_lng double precision,
  p_origin_h3 text, p_destination_h3 text, p_corridor_h3_cells text[],
  p_polyline text, p_route_source text, p_route_version text,
  p_distance_meters integer, p_duration_seconds integer, p_heading_degrees double precision,
  p_passenger_seat_capacity integer, p_pricing_snapshot jsonb,
  p_shared_discount_matrix jsonb default null, p_is_private_offplatform boolean default false
) returns jsonb language sql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
  select public.coride_create_trip_atomic(
    p_captain_id, p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    p_origin_h3, p_destination_h3, p_corridor_h3_cells, p_polyline, p_route_source, p_route_version,
    p_distance_meters, p_duration_seconds, p_heading_degrees, p_passenger_seat_capacity,
    p_pricing_snapshot, p_shared_discount_matrix, p_is_private_offplatform, null::text
  );
$$;

-- 6. F4-01a + F4-06b: Harden coride_release_seat_atomic with unified regex & lock/statement timeouts
create or replace function public.coride_release_seat_atomic(
  p_reservation_id uuid, p_actor_id uuid, p_target_stage text, p_idempotency_key text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_trip_id uuid; v_captain_id uuid; v_key text;
  v_cap_state public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_res public.coride_reservations%rowtype; v_key_owner public.coride_reservations%rowtype; v_has_other_active boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_target_stage not in ('CANCELLED', 'NO_SHOW', 'COMPLETED') then return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;
  v_key := btrim(p_idempotency_key);
  if not public.coride_is_valid_idempotency_key(v_key) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_key, 1));
  select r.trip_id, t.captain_id into v_trip_id, v_captain_id
  from public.coride_reservations r join public.coride_trips t on t.id = r.trip_id where r.id = p_reservation_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND'); end if;
  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;
  select * into v_trip from public.coride_trips where id = v_trip_id for update;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND'); end if;
  if p_actor_id <> v_res.passenger_id and p_actor_id <> v_trip.captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  select * into v_key_owner from public.coride_reservations where release_idempotency_key = v_key;
  if found then
    if v_key_owner.id <> p_reservation_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_key_owner.commitment_stage <> p_target_stage then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH'); end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'reservation_id', v_res.id, 'remaining_seats', v_trip.available_passenger_seats, 'new_stage', v_res.commitment_stage);
  end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION');
  end if;
  update public.coride_reservations set commitment_stage = p_target_stage, release_idempotency_key = v_key, updated_at = now() where id = p_reservation_id;
  update public.coride_trips set available_passenger_seats = least(passenger_seat_capacity, available_passenger_seats + v_res.seats_reserved), updated_at = now() where id = v_trip.id returning * into v_trip;
  select exists (select 1 from public.coride_reservations r where r.trip_id = v_trip.id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_other_active;
  if not v_has_other_active and v_cap_state.captain_id is not null and v_cap_state.vehicle_state = 'RESERVED'
     and v_cap_state.is_private_offplatform = false and v_trip.is_private_offplatform = false and v_trip.status <> 'ACTIVE' then
    update public.coride_captain_states set vehicle_state = 'AVAILABLE', active_trip_id = null, updated_at = now() where captain_id = v_captain_id;
  end if;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_actor_id, 'RELEASE_SEAT_ATOMIC', 'coride_reservation', v_res.id, p_target_stage,
    jsonb_build_object('trip_id', v_trip.id, 'seats_released', v_res.seats_reserved, 'remaining_seats', v_trip.available_passenger_seats));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_res.id, 'remaining_seats', v_trip.available_passenger_seats, 'new_stage', p_target_stage);
end;
$$;

-- 7. F4-01a/d: Unify search_path = pg_catalog, public & bounded lock/statement timeouts across existing RPCs
alter function public.coride_jsonb_has_forbidden_pricing_key(jsonb, integer) set search_path = pg_catalog, public;
alter function public.coride_purge_expired_72h_records(integer, integer) set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s';
alter function public.coride_lock_scheduled_captain_atomic(uuid, uuid, uuid, uuid) set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s';
alter function public.coride_cancel_scheduled_pool_atomic(uuid, uuid) set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s';
alter function public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz) set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s';
alter function public.coride_confirm_scheduled_rider_atomic(uuid, uuid) set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s';
alter function public.coride_expire_scheduled_pool_atomic(uuid, text) set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s';
alter function public.coride_claim_due_scheduled_pool(integer, text, integer) set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s';

-- 8. Enforce service_role-only execution privileges
revoke all on function public.coride_is_valid_idempotency_key(text) from public, anon, authenticated;
grant execute on function public.coride_is_valid_idempotency_key(text) to service_role;
revoke all on function public.coride_jsonb_has_forbidden_platform_key(jsonb, integer) from public, anon, authenticated;
grant execute on function public.coride_jsonb_has_forbidden_platform_key(jsonb, integer) to service_role;
revoke all on function public.coride_transition_trip_status_atomic(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.coride_transition_trip_status_atomic(uuid, uuid, text) to service_role;
revoke all on function public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean) to service_role;
revoke all on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text) to service_role;
revoke all on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean) to service_role;
revoke all on function public.coride_release_seat_atomic(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.coride_release_seat_atomic(uuid, uuid, text, text) to service_role;
