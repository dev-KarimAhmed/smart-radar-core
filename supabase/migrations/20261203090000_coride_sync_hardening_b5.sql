-- ============================================================================
-- Co-Ride Sync Sector — Batch 5 Forensic Hardening & Completion Migration (Export-Only)
-- Reference: OP-CORIDE-0024 (Law 99 / Protocol 14 / Protocol 16)
-- Apply AFTER b15.sql, b3.sql, and b4.sql via human handover (NEVER live from AI Studio).
-- ============================================================================

-- 1. Partial unique index on manual-join idempotency_key inside coride_audit_events
create unique index if not exists idx_coride_audit_manual_join_idem
  on public.coride_audit_events ((payload->>'idempotency_key'))
  where action_type = 'MANUAL_SHORT_TRIP_JOIN_150M' and outcome = 'ACTIVATED';

-- 2. Add idempotency_key column on public.coride_scheduled_pool
alter table public.coride_scheduled_pool
  add column if not exists idempotency_key text unique;

-- 3. Upgrade public.coride_manual_join_atomic: bind actor/trip/passenger/request BEFORE replay
create or replace function public.coride_manual_join_atomic(
  p_trip_id uuid, p_captain_id uuid, p_passenger_id uuid, p_passenger_request_id text,
  p_measured_distance_meters double precision, p_direction_aligned boolean,
  p_both_consented_and_acked boolean, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_cap_state public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_is_blocked boolean; v_existing public.coride_audit_events%rowtype; v_audit_id uuid;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER', 'platform_imposed_discount_percent', 0); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY', 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_request_id is null or btrim(p_passenger_request_id) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_REQUEST_ID', 'platform_imposed_discount_percent', 0); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 2));

  select a.* into v_existing from public.coride_audit_events a
  where a.action_type = 'MANUAL_SHORT_TRIP_JOIN_150M' and a.outcome = 'ACTIVATED'
    and a.payload->>'idempotency_key' = p_idempotency_key limit 1;
  if found then
    if v_existing.actor_id is distinct from p_captain_id or v_existing.entity_id is distinct from p_trip_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'platform_imposed_discount_percent', 0);
    end if;
    if coalesce(v_existing.payload->>'passenger_id', '') <> coalesce(p_passenger_id::text, '')
       or coalesce(v_existing.payload->>'passenger_request_id', '') <> p_passenger_request_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH', 'platform_imposed_discount_percent', 0);
    end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'audit_event_id', v_existing.id, 'platform_imposed_discount_percent', 0);
  end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = p_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND', 'platform_imposed_discount_percent', 0); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN', 'platform_imposed_discount_percent', 0); end if;
  if v_trip.status <> 'ACTIVE' or v_trip.is_private_offplatform
     or v_cap_state.captain_id is null or v_cap_state.is_private_offplatform
     or v_cap_state.vehicle_state in ('OFFLINE_PRIVATE_TRIP', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'MASTER_TRIP_NOT_ACTIVE', 'platform_imposed_discount_percent', 0);
  end if;
  if p_passenger_id is null or p_passenger_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN', 'platform_imposed_discount_percent', 0); end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_captain_id and b.blocked_id = p_passenger_id)
       or (b.blocker_id = p_passenger_id and b.blocked_id = p_captain_id)
  ) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR', 'platform_imposed_discount_percent', 0); end if;
  if p_measured_distance_meters is null or p_measured_distance_meters < 0 or p_measured_distance_meters > 150 then return jsonb_build_object('ok', false, 'code', 'OUTSIDE_150M_CORRIDOR', 'platform_imposed_discount_percent', 0); end if;
  if p_direction_aligned is not true then return jsonb_build_object('ok', false, 'code', 'DIRECTION_NOT_ALIGNED', 'platform_imposed_discount_percent', 0); end if;
  if p_both_consented_and_acked is not true then return jsonb_build_object('ok', false, 'code', 'BOTH_CONSENT_AND_ACK_REQUIRED', 'platform_imposed_discount_percent', 0); end if;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_captain_id, 'MANUAL_SHORT_TRIP_JOIN_150M', 'coride_trip', p_trip_id, 'ACTIVATED',
    jsonb_build_object(
      'passenger_id', p_passenger_id, 'passenger_request_id', p_passenger_request_id,
      'measured_distance_meters', p_measured_distance_meters,
      'idempotency_key', p_idempotency_key, 'platform_imposed_discount_percent', 0
    )
  ) returning id into v_audit_id;
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'audit_event_id', v_audit_id, 'platform_imposed_discount_percent', 0);
end;
$$;

-- 4. Upgrade public.coride_reserve_seat_atomic:
--    Re-check v_trip after lock, enforce active_trip_id invariant, ISO consentRecordedAt, forbid client pricing keys.
create or replace function public.coride_reserve_seat_atomic(
  p_trip_id uuid, p_passenger_id uuid, p_seats_requested integer,
  p_consent_snapshot jsonb, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_caller_id uuid; v_captain_id uuid; v_consent_ts timestamptz;
  v_existing public.coride_reservations%rowtype; v_trip public.coride_trips%rowtype;
  v_cap_state public.coride_captain_states%rowtype; v_new_res public.coride_reservations%rowtype;
  v_is_blocked boolean; v_has_active boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_caller_id := auth.uid();
  if v_jwt_role <> 'service_role' and (v_caller_id is null or v_caller_id <> p_passenger_id) then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_seats_requested is null or p_seats_requested < 1 or p_seats_requested > 8 then return jsonb_build_object('ok', false, 'code', 'INVALID_SEATS'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));

  select * into v_existing from public.coride_reservations where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.passenger_id <> p_passenger_id or v_existing.trip_id <> p_trip_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_existing.seats_reserved <> p_seats_requested or v_existing.passenger_consent_snapshot is distinct from p_consent_snapshot then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH'); end if;
    return jsonb_build_object(
      'ok', true, 'idempotent_replay', true, 'reservation_id', v_existing.id,
      'remaining_seats', (select available_passenger_seats from public.coride_trips where id = v_existing.trip_id)
    );
  end if;

  select captain_id into v_captain_id from public.coride_trips where id = p_trip_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;

  if v_trip.captain_id = p_passenger_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN'); end if;
  if v_trip.is_private_offplatform
     or (v_cap_state.captain_id is not null and (v_cap_state.is_private_offplatform or v_cap_state.vehicle_state = 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_ON_PRIVATE_TRIP');
  end if;
  if v_cap_state.captain_id is null or v_cap_state.vehicle_state = 'COMPLETED' then return jsonb_build_object('ok', false, 'code', 'CAPTAIN_NOT_ACCEPTING_RESERVATIONS'); end if;
  if v_cap_state.active_trip_id is not null and v_cap_state.active_trip_id <> p_trip_id and v_cap_state.vehicle_state in ('RESERVED', 'ON_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_BOUND_TO_ANOTHER_TRIP');
  end if;
  if v_trip.status not in ('OPEN', 'ACTIVE') then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_ACCEPTING_REQUESTS'); end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = v_trip.captain_id and b.blocked_id = p_passenger_id)
       or (b.blocker_id = p_passenger_id and b.blocked_id = v_trip.captain_id)
  ) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR'); end if;

  if p_consent_snapshot is null or jsonb_typeof(p_consent_snapshot) <> 'object' then return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT'); end if;
  if p_consent_snapshot ?| array[
    'discountPercent','optionalShareDiscountPercent','platformImposedDiscountPercent',
    'platformImposedPenaltyAmount','perKmRate','perMinuteRate','minimumFare',
    'shortTripMaxMeters','pricingSnapshot','finalFare','platformCommission',
    'penaltyAmount','__proto__','prototype','constructor'
  ] then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN_CLIENT_PRICING_FIELD');
  end if;
  if p_consent_snapshot->'explicitlyConsented' is distinct from 'true'::jsonb
     or nullif(btrim(coalesce(p_consent_snapshot->>'agreementVersion', '')), '') is null
     or coalesce(p_consent_snapshot->>'consentRecordedAt', '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$'
     or jsonb_typeof(p_consent_snapshot->'baseFareBeforeDiscount') <> 'number'
     or (p_consent_snapshot->>'baseFareBeforeDiscount')::numeric < 0
     or btrim(coalesce(p_consent_snapshot->>'passengerId', '')) <> p_passenger_id::text
     or btrim(coalesce(p_consent_snapshot->>'tripId', '')) <> p_trip_id::text then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT');
  end if;
  begin
    v_consent_ts := (p_consent_snapshot->>'consentRecordedAt')::timestamptz;
  exception when others then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT');
  end;

  select exists (
    select 1 from public.coride_reservations r
    where r.trip_id = p_trip_id and r.passenger_id = p_passenger_id
      and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')
  ) into v_has_active;
  if v_has_active then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_RESERVATION'); end if;
  if v_trip.available_passenger_seats < p_seats_requested then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS'); end if;

  update public.coride_trips set available_passenger_seats = available_passenger_seats - p_seats_requested
  where id = p_trip_id returning * into v_trip;
  if v_cap_state.vehicle_state = 'AVAILABLE' then
    update public.coride_captain_states set vehicle_state = 'RESERVED', active_trip_id = p_trip_id where captain_id = v_captain_id;
  end if;

  insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key)
  values (p_trip_id, p_passenger_id, p_seats_requested, 'RESERVED', p_consent_snapshot, p_idempotency_key)
  returning * into v_new_res;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_passenger_id, 'RESERVE_SEAT_ATOMIC', 'coride_reservation', v_new_res.id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'seats_reserved', p_seats_requested, 'remaining_seats', v_trip.available_passenger_seats, 'consent_ts', v_consent_ts)
  );
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_new_res.id, 'remaining_seats', v_trip.available_passenger_seats);
end;
$$;

-- 5. Dedicated Atomic Scheduled Pool Enqueue RPC (6-160h isolated pool, idempotent, service_role only)
create or replace function public.coride_enqueue_scheduled_pool_atomic(
  p_requester_id uuid, p_desired_departure_at timestamptz,
  p_origin_lat double precision, p_origin_lng double precision,
  p_destination_lat double precision, p_destination_lng double precision,
  p_origin_h3 text, p_destination_h3 text, p_requested_seats integer, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_existing public.coride_scheduled_pool%rowtype; v_row public.coride_scheduled_pool%rowtype;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;
  if p_requested_seats is null or p_requested_seats < 1 or p_requested_seats > 8 then return jsonb_build_object('ok', false, 'code', 'INVALID_SEATS_REQUESTED'); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 3));

  select * into v_existing from public.coride_scheduled_pool where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.requester_id <> p_requester_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_existing.desired_departure_at <> p_desired_departure_at or v_existing.requested_seats <> p_requested_seats
       or v_existing.origin_h3 <> p_origin_h3 or v_existing.destination_h3 <> p_destination_h3 then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
    end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_existing.id, 'pool_status', v_existing.pool_status);
  end if;

  if p_desired_departure_at is null or p_desired_departure_at < now() + interval '6 hours' or p_desired_departure_at > now() + interval '160 hours' then
    return jsonb_build_object('ok', false, 'code', 'OUTSIDE_SCHEDULED_WINDOW_6_160H');
  end if;
  if p_origin_lat not between -90 and 90 or p_origin_lng not between -180 and 180
     or p_destination_lat not between -90 and 90 or p_destination_lng not between -180 and 180
     or nullif(btrim(coalesce(p_origin_h3, '')), '') is null or nullif(btrim(coalesce(p_destination_h3, '')), '') is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COORDINATES_OR_H3');
  end if;

  insert into public.coride_scheduled_pool (
    requester_id, desired_departure_at, expires_at, next_transition_at,
    origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, requested_seats, pool_status, idempotency_key
  ) values (
    p_requester_id, p_desired_departure_at, p_desired_departure_at, p_desired_departure_at - interval '90 minutes',
    p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    btrim(p_origin_h3), btrim(p_destination_h3), p_requested_seats, 'POOLED', p_idempotency_key
  ) returning * into v_row;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_requester_id, 'ENQUEUE_SCHEDULED_POOL_ATOMIC', 'coride_scheduled_pool', v_row.id, 'POOLED',
    jsonb_build_object('desired_departure_at', v_row.desired_departure_at, 'requested_seats', p_requested_seats, 'isolated_from_72h_purge', true)
  );
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', v_row.pool_status);
end;
$$;

-- 6. Dedicated Atomic Trip Leg Upsert RPC (public.coride_legs governance, service_role only)
create or replace function public.coride_upsert_leg_atomic(
  p_trip_id uuid, p_reservation_id uuid, p_passenger_id uuid,
  p_pickup_order integer, p_dropoff_order integer,
  p_pickup_lat double precision, p_pickup_lng double precision,
  p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_leg_distance_meters integer, p_leg_duration_seconds integer,
  p_trip_started_at timestamptz default null, p_trip_completed_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype; v_leg_id uuid;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_pickup_order is null or p_dropoff_order is null or p_pickup_order < 1 or p_dropoff_order <= p_pickup_order then return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_ORDER'); end if;
  if p_leg_distance_meters is null or p_leg_distance_meters < 0 or p_leg_duration_seconds is null or p_leg_duration_seconds < 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_METRICS'); end if;

  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found or v_res.trip_id <> p_trip_id or v_res.passenger_id <> p_passenger_id then return jsonb_build_object('ok', false, 'code', 'RESERVATION_MISMATCH'); end if;

  insert into public.coride_legs (
    trip_id, reservation_id, passenger_id, pickup_order, dropoff_order,
    pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
    leg_distance_meters, leg_duration_seconds, trip_started_at, trip_completed_at
  ) values (
    p_trip_id, p_reservation_id, p_passenger_id, p_pickup_order, p_dropoff_order,
    p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng,
    p_leg_distance_meters, p_leg_duration_seconds, p_trip_started_at, p_trip_completed_at
  ) on conflict (reservation_id) do update set
    pickup_order = excluded.pickup_order, dropoff_order = excluded.dropoff_order,
    leg_distance_meters = excluded.leg_distance_meters, leg_duration_seconds = excluded.leg_duration_seconds,
    trip_started_at = coalesce(excluded.trip_started_at, public.coride_legs.trip_started_at),
    trip_completed_at = coalesce(excluded.trip_completed_at, public.coride_legs.trip_completed_at)
  returning id into v_leg_id;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    v_trip.captain_id, 'UPSERT_LEG_ATOMIC', 'coride_leg', v_leg_id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'passenger_id', p_passenger_id)
  );
  return jsonb_build_object('ok', true, 'leg_id', v_leg_id);
end;
$$;

revoke all on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) to service_role;
revoke all on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) to service_role;
revoke all on function public.coride_enqueue_scheduled_pool_atomic(uuid, timestamptz, double precision, double precision, double precision, double precision, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.coride_enqueue_scheduled_pool_atomic(uuid, timestamptz, double precision, double precision, double precision, double precision, text, text, integer, text) to service_role;
revoke all on function public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz) to service_role;
