-- ============================================================================
-- Co-Ride Sync Sector — Batch 11 Forensic Hardening (Export-Only)
-- Reference: INT-FORENSIC-CORIDE-2026-12-06-003 (F3-04, RC-CORIDE-02, RC-CORIDE-03)
-- Apply AFTER init..b10 migrations via human handover (NEVER live from AI Studio).
-- Preserves 0% sovereign neutrality, backward-compatible RPC signatures, and
-- 100% isolation from private trips & ?wg=.
-- ============================================================================

-- 1. RC-CORIDE-03: Additive nullable columns unifying Ad-Exchange, Rider Atomic Tracker & SxS Matrix
alter table public.coride_reservations
  add column if not exists rider_atomic_id text,
  add column if not exists rider_atomic_seq integer,
  add column if not exists ad_exchange_consent_id uuid;

alter table public.coride_reservations
  drop constraint if exists coride_res_rider_atomic_seq_pos,
  add constraint coride_res_rider_atomic_seq_pos check (rider_atomic_seq is null or rider_atomic_seq >= 1);

create index if not exists idx_coride_res_rider_atomic_id
  on public.coride_reservations (rider_atomic_id) where rider_atomic_id is not null;

alter table public.coride_scheduled_pool
  add column if not exists rider_atomic_id text,
  add column if not exists rider_atomic_seq integer,
  add column if not exists ad_exchange_consent_id uuid;

alter table public.coride_scheduled_pool
  drop constraint if exists coride_pool_rider_atomic_seq_pos,
  add constraint coride_pool_rider_atomic_seq_pos check (rider_atomic_seq is null or rider_atomic_seq >= 1);

alter table public.coride_trips
  add column if not exists shared_discount_matrix jsonb;

-- 2. RC-CORIDE-02: Block RESERVED captains as passengers in coride_manual_join_atomic (preserves all b9 guards)
create or replace function public.coride_manual_join_atomic(
  p_trip_id uuid, p_captain_id uuid, p_passenger_id uuid, p_passenger_request_id text,
  p_measured_distance_meters double precision, p_direction_aligned boolean,
  p_both_consented_and_acked boolean, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_cap_state public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_passenger_cap public.coride_captain_states%rowtype; v_is_blocked boolean; v_has_dup boolean;
  v_existing public.coride_audit_events%rowtype; v_res_idem_conflict boolean;
  v_res_id uuid; v_audit_id uuid; v_remaining integer;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER', 'platform_imposed_discount_percent', 0); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY', 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_request_id is null or btrim(p_passenger_request_id) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_REQUEST_ID', 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id is null then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_ID', 'platform_imposed_discount_percent', 0); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));
  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 2));

  select a.* into v_existing from public.coride_audit_events a
  where a.action_type = 'MANUAL_SHORT_TRIP_JOIN_150M' and a.outcome = 'ACTIVATED'
    and a.payload->>'idempotency_key' = p_idempotency_key limit 1;
  if found then
    if v_existing.actor_id is distinct from p_captain_id or v_existing.entity_id is distinct from p_trip_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'platform_imposed_discount_percent', 0);
    end if;
    if coalesce(v_existing.payload->>'passenger_id', '') <> p_passenger_id::text
       or coalesce(v_existing.payload->>'passenger_request_id', '') <> p_passenger_request_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH', 'platform_imposed_discount_percent', 0);
    end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'audit_event_id', v_existing.id,
      'reservation_id', v_existing.payload->>'reservation_id',
      'remaining_seats', (select available_passenger_seats from public.coride_trips where id = p_trip_id),
      'platform_imposed_discount_percent', 0);
  end if;

  select exists (select 1 from public.coride_reservations r where r.idempotency_key = p_idempotency_key) into v_res_idem_conflict;
  if v_res_idem_conflict then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'platform_imposed_discount_percent', 0); end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = p_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND', 'platform_imposed_discount_percent', 0); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN', 'platform_imposed_discount_percent', 0); end if;
  if v_trip.status <> 'ACTIVE' or v_trip.is_private_offplatform or v_cap_state.captain_id is null
     or v_cap_state.is_private_offplatform or v_cap_state.vehicle_state in ('OFFLINE_PRIVATE_TRIP', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'MASTER_TRIP_NOT_ACTIVE', 'platform_imposed_discount_percent', 0);
  end if;
  if v_trip.available_passenger_seats < 1 then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS', 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN', 'platform_imposed_discount_percent', 0); end if;

  select * into v_passenger_cap from public.coride_captain_states where captain_id = p_passenger_id;
  if found and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('RESERVED', 'ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'PASSENGER_IS_ACTIVE_CAPTAIN', 'platform_imposed_discount_percent', 0);
  end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_captain_id and b.blocked_id = p_passenger_id) or (b.blocker_id = p_passenger_id and b.blocked_id = p_captain_id)
  ) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR', 'platform_imposed_discount_percent', 0); end if;
  if p_measured_distance_meters is null or p_measured_distance_meters < 0 or p_measured_distance_meters > 150 then return jsonb_build_object('ok', false, 'code', 'OUTSIDE_150M_CORRIDOR', 'platform_imposed_discount_percent', 0); end if;
  if p_direction_aligned is not true then return jsonb_build_object('ok', false, 'code', 'DIRECTION_NOT_ALIGNED', 'platform_imposed_discount_percent', 0); end if;
  if p_both_consented_and_acked is not true then return jsonb_build_object('ok', false, 'code', 'BOTH_CONSENT_AND_ACK_REQUIRED', 'platform_imposed_discount_percent', 0); end if;

  select exists (
    select 1 from public.coride_reservations r
    where r.trip_id = p_trip_id and r.passenger_id = p_passenger_id
      and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')
  ) into v_has_dup;
  if v_has_dup then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_RESERVATION', 'platform_imposed_discount_percent', 0); end if;

  update public.coride_trips set available_passenger_seats = available_passenger_seats - 1, updated_at = now()
  where id = p_trip_id returning available_passenger_seats into v_remaining;

  insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key)
  values (
    p_trip_id, p_passenger_id, 1, 'RESERVED',
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', coalesce(v_trip.pricing_snapshot->>'agreementVersion', 'manual-join-150m'),
      'consentRecordedAt', now(), 'baseFareBeforeDiscount', coalesce((v_trip.pricing_snapshot->>'minimumFare')::numeric, 0),
      'passengerId', p_passenger_id::text, 'tripId', p_trip_id::text, 'passengerRequestId', p_passenger_request_id, 'manualShortTripJoin150m', true),
    p_idempotency_key
  ) returning id into v_res_id;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'MANUAL_SHORT_TRIP_JOIN_150M', 'coride_trip', p_trip_id, 'ACTIVATED',
    jsonb_build_object('reservation_id', v_res_id, 'remaining_seats', v_remaining, 'passenger_id', p_passenger_id,
      'passenger_request_id', p_passenger_request_id, 'measured_distance_meters', p_measured_distance_meters,
      'idempotency_key', p_idempotency_key, 'platform_imposed_discount_percent', 0))
  returning id into v_audit_id;
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_res_id, 'remaining_seats', v_remaining, 'audit_event_id', v_audit_id, 'platform_imposed_discount_percent', 0);
end;
$$;

-- 3. RC-CORIDE-02 + RC-CORIDE-03: Block RESERVED captains & persist optional atomic tracker refs in coride_reserve_seat_atomic
create or replace function public.coride_reserve_seat_atomic(
  p_trip_id uuid, p_passenger_id uuid, p_seats_requested integer,
  p_consent_snapshot jsonb, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_captain_id uuid; v_consent_ts timestamptz;
  v_existing public.coride_reservations%rowtype; v_trip public.coride_trips%rowtype;
  v_cap_state public.coride_captain_states%rowtype; v_passenger_cap public.coride_captain_states%rowtype;
  v_new_res public.coride_reservations%rowtype; v_is_blocked boolean; v_has_active boolean;
  v_atomic_id text; v_atomic_seq integer; v_consent_uuid uuid;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_seats_requested is null or p_seats_requested < 1 or p_seats_requested > 8 then return jsonb_build_object('ok', false, 'code', 'INVALID_SEATS'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));
  select * into v_existing from public.coride_reservations where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.passenger_id <> p_passenger_id or v_existing.trip_id <> p_trip_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_existing.seats_reserved <> p_seats_requested or v_existing.passenger_consent_snapshot is distinct from p_consent_snapshot then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH'); end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'reservation_id', v_existing.id, 'remaining_seats', (select available_passenger_seats from public.coride_trips where id = v_existing.trip_id));
  end if;

  select captain_id into v_captain_id from public.coride_trips where id = p_trip_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_trip.captain_id = p_passenger_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN'); end if;

  select * into v_passenger_cap from public.coride_captain_states where captain_id = p_passenger_id;
  if found and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('RESERVED', 'ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'PASSENGER_IS_ACTIVE_CAPTAIN');
  end if;

  if v_trip.is_private_offplatform or (v_cap_state.captain_id is not null and (v_cap_state.is_private_offplatform or v_cap_state.vehicle_state = 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_ON_PRIVATE_TRIP');
  end if;
  if v_cap_state.captain_id is null or v_cap_state.vehicle_state = 'COMPLETED' then return jsonb_build_object('ok', false, 'code', 'CAPTAIN_NOT_ACCEPTING_RESERVATIONS'); end if;
  if v_cap_state.active_trip_id is not null and v_cap_state.active_trip_id <> p_trip_id and v_cap_state.vehicle_state in ('RESERVED', 'ON_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_BOUND_TO_ANOTHER_TRIP');
  end if;
  if v_trip.status not in ('OPEN', 'ACTIVE') then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_ACCEPTING_REQUESTS'); end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = v_trip.captain_id and b.blocked_id = p_passenger_id) or (b.blocker_id = p_passenger_id and b.blocked_id = v_trip.captain_id)
  ) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR'); end if;

  if p_consent_snapshot is null or jsonb_typeof(p_consent_snapshot) <> 'object' then return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT'); end if;
  if public.coride_jsonb_has_forbidden_pricing_key(p_consent_snapshot, 0) then return jsonb_build_object('ok', false, 'code', 'FORBIDDEN_CLIENT_PRICING_FIELD'); end if;
  if p_consent_snapshot->'explicitlyConsented' is distinct from 'true'::jsonb
     or nullif(btrim(coalesce(p_consent_snapshot->>'agreementVersion', '')), '') is null
     or coalesce(p_consent_snapshot->>'consentRecordedAt', '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$'
     or jsonb_typeof(p_consent_snapshot->'baseFareBeforeDiscount') <> 'number'
     or (p_consent_snapshot->>'baseFareBeforeDiscount')::numeric < 0
     or btrim(coalesce(p_consent_snapshot->>'passengerId', '')) <> p_passenger_id::text
     or btrim(coalesce(p_consent_snapshot->>'tripId', '')) <> p_trip_id::text then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT');
  end if;
  begin v_consent_ts := (p_consent_snapshot->>'consentRecordedAt')::timestamptz; exception when others then return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT'); end;

  v_atomic_id := nullif(btrim(coalesce(p_consent_snapshot->>'riderAtomicId', '')), '');
  if jsonb_typeof(p_consent_snapshot->'riderAtomicSeq') = 'number' and (p_consent_snapshot->>'riderAtomicSeq')::integer >= 1 then
    v_atomic_seq := (p_consent_snapshot->>'riderAtomicSeq')::integer;
  end if;
  if nullif(btrim(coalesce(p_consent_snapshot->>'adExchangeConsentId', '')), '') is not null then
    begin v_consent_uuid := (p_consent_snapshot->>'adExchangeConsentId')::uuid; exception when others then v_consent_uuid := null; end;
  end if;

  select exists (
    select 1 from public.coride_reservations r
    where r.trip_id = p_trip_id and r.passenger_id = p_passenger_id
      and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')
  ) into v_has_active;
  if v_has_active then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_RESERVATION'); end if;
  if v_trip.available_passenger_seats < p_seats_requested then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS'); end if;

  update public.coride_trips set available_passenger_seats = available_passenger_seats - p_seats_requested, updated_at = now() where id = p_trip_id;
  update public.coride_captain_states set vehicle_state = 'RESERVED', active_trip_id = p_trip_id, updated_at = now()
  where captain_id = v_trip.captain_id and vehicle_state = 'AVAILABLE';

  insert into public.coride_reservations (
    trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot,
    idempotency_key, rider_atomic_id, rider_atomic_seq, ad_exchange_consent_id
  ) values (
    p_trip_id, p_passenger_id, p_seats_requested, 'RESERVED', p_consent_snapshot,
    p_idempotency_key, v_atomic_id, v_atomic_seq, v_consent_uuid
  ) returning * into v_new_res;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_passenger_id, 'RESERVE_SEAT_ATOMIC', 'coride_reservation', v_new_res.id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'seats_reserved', p_seats_requested, 'remaining_seats', v_trip.available_passenger_seats - p_seats_requested));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_new_res.id, 'remaining_seats', v_trip.available_passenger_seats - p_seats_requested);
end;
$$;

-- 4. F3-04: Atomic Trip Creation & Status Transition RPCs (synchronized with coride_captain_states)
create or replace function public.coride_create_trip_atomic(
  p_captain_id uuid, p_origin_lat double precision, p_origin_lng double precision,
  p_destination_lat double precision, p_destination_lng double precision,
  p_origin_h3 text, p_destination_h3 text, p_corridor_h3_cells text[],
  p_polyline text, p_route_source text, p_route_version text,
  p_distance_meters integer, p_duration_seconds integer, p_heading_degrees double precision,
  p_passenger_seat_capacity integer, p_pricing_snapshot jsonb,
  p_shared_discount_matrix jsonb default null, p_is_private_offplatform boolean default false
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_cap public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_captain_id is null or p_passenger_seat_capacity is null or p_passenger_seat_capacity < 1 or p_passenger_seat_capacity > 8 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SEAT_CAPACITY');
  end if;
  if p_pricing_snapshot is null or jsonb_typeof(p_pricing_snapshot) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PRICING_SNAPSHOT');
  end if;

  select * into v_cap from public.coride_captain_states where captain_id = p_captain_id for update;
  if found and (v_cap.is_private_offplatform or v_cap.vehicle_state <> 'AVAILABLE') then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_NOT_AVAILABLE_FOR_NEW_TRIP');
  end if;

  insert into public.coride_trips (
    captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats,
    pricing_snapshot, shared_discount_matrix, is_private_offplatform
  ) values (
    p_captain_id, 'OPEN', p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    btrim(p_origin_h3), btrim(p_destination_h3), coalesce(p_corridor_h3_cells, '{}'::text[]),
    p_polyline, p_route_source, p_route_version, p_distance_meters, p_duration_seconds, p_heading_degrees,
    p_passenger_seat_capacity, p_passenger_seat_capacity, p_pricing_snapshot, p_shared_discount_matrix,
    coalesce(p_is_private_offplatform, false)
  ) returning * into v_trip;

  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id, is_private_offplatform, last_verified_at, updated_at)
  values (p_captain_id, case when v_trip.is_private_offplatform then 'OFFLINE_PRIVATE_TRIP' else 'AVAILABLE' end, v_trip.id, v_trip.is_private_offplatform, now(), now())
  on conflict (captain_id) do update set
    vehicle_state = excluded.vehicle_state, active_trip_id = excluded.active_trip_id,
    is_private_offplatform = excluded.is_private_offplatform, last_verified_at = now(), updated_at = now();

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'CREATE_TRIP_ATOMIC', 'coride_trip', v_trip.id, 'OPEN', jsonb_build_object('seat_capacity', p_passenger_seat_capacity, 'is_private_offplatform', v_trip.is_private_offplatform));
  return jsonb_build_object('ok', true, 'trip_id', v_trip.id, 'status', v_trip.status, 'available_passenger_seats', v_trip.available_passenger_seats);
end;
$$;

create or replace function public.coride_transition_trip_status_atomic(
  p_trip_id uuid, p_captain_id uuid, p_target_status text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_trip public.coride_trips%rowtype; v_active_res integer := 0;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_target_status not in ('OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED') then return jsonb_build_object('ok', false, 'code', 'INVALID_TARGET_STATUS'); end if;

  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  if v_trip.status = p_target_status then return jsonb_build_object('ok', true, 'idempotent_replay', true, 'trip_id', v_trip.id, 'status', v_trip.status); end if;
  if v_trip.status in ('COMPLETED', 'CANCELLED') then return jsonb_build_object('ok', false, 'code', 'TRIP_TERMINAL_STATE'); end if;

  select count(*) into v_active_res from public.coride_reservations
  where trip_id = p_trip_id and commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP');
  if p_target_status = 'COMPLETED' and v_active_res > 0 then
    return jsonb_build_object('ok', false, 'code', 'ACTIVE_RESERVATIONS_PREVENT_COMPLETION');
  end if;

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

revoke all on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) to service_role;
revoke all on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) to service_role;
revoke all on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean) to service_role;
revoke all on function public.coride_transition_trip_status_atomic(uuid, uuid, text) from public, anon, authenticated;
grant execute on function public.coride_transition_trip_status_atomic(uuid, uuid, text) to service_role;
