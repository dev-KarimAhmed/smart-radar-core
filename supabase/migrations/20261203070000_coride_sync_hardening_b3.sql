-- ============================================================================
-- Co-Ride Sync Sector — Batch 3 Immediate Hardening Migration (Export-Only)
-- Reference: CORIDE-DECISIVE-REF-V1.0 + Technical Audit Fixes (OP-CORIDE-0011)
-- Deployment: Apply AFTER 20261203050000_coride_sync_init.sql and
--             20261203060000_coride_sync_hardening_b15.sql via human handover.
--             Do NOT execute automatically against live Supabase from AI Studio.
-- ============================================================================

-- 1. Persist release idempotency key on coride_reservations (enables true idempotent_replay on retries)
alter table public.coride_reservations
  add column if not exists release_idempotency_key text unique;

-- 2. Temporary PEND-CORIDE-01 upper capacity sanity cap (until bound to real vehicle DB seat capacity)
alter table public.coride_trips
  drop constraint if exists coride_trips_capacity_sanity_cap,
  add constraint coride_trips_capacity_sanity_cap
    check (passenger_seat_capacity >= 1 and passenger_seat_capacity <= 8);

-- 3. Upgrade coride_reserve_seat_atomic:
--    Add structural jsonb consent_snapshot comparison on idempotent replay (mirrors canonical equality).
create or replace function public.coride_reserve_seat_atomic(
  p_trip_id uuid,
  p_passenger_id uuid,
  p_seats_requested integer,
  p_consent_snapshot jsonb,
  p_idempotency_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jwt_role text;
  v_caller_id uuid;
  v_captain_id uuid;
  v_existing public.coride_reservations%rowtype;
  v_trip public.coride_trips%rowtype;
  v_cap_state public.coride_captain_states%rowtype;
  v_is_blocked boolean;
  v_has_active boolean;
  v_new_res public.coride_reservations%rowtype;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_caller_id := auth.uid();
  if v_jwt_role <> 'service_role' and (v_caller_id is null or v_caller_id <> p_passenger_id) then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;

  if p_seats_requested is null or p_seats_requested < 1 or p_seats_requested > 8 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SEATS');
  end if;

  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then
    return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));

  select * into v_existing from public.coride_reservations where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.passenger_id <> p_passenger_id or v_existing.trip_id <> p_trip_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT');
    end if;
    if v_existing.seats_reserved <> p_seats_requested
       or v_existing.passenger_consent_snapshot is distinct from p_consent_snapshot then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
    end if;
    return jsonb_build_object(
      'ok', true,
      'idempotent_replay', true,
      'reservation_id', v_existing.id,
      'remaining_seats', (select available_passenger_seats from public.coride_trips where id = v_existing.trip_id)
    );
  end if;

  -- Canonical lock order: coride_captain_states -> coride_trips -> coride_reservations
  select captain_id into v_captain_id from public.coride_trips where id = p_trip_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND');
  end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;

  if v_trip.captain_id = p_passenger_id then
    return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN');
  end if;

  if v_trip.is_private_offplatform
     or (v_cap_state.captain_id is not null and (v_cap_state.is_private_offplatform or v_cap_state.vehicle_state = 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_ON_PRIVATE_TRIP');
  end if;

  if v_trip.status not in ('OPEN', 'ACTIVE') then
    return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_ACCEPTING_REQUESTS');
  end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = v_trip.captain_id and b.blocked_id = p_passenger_id)
       or (b.blocker_id = p_passenger_id and b.blocked_id = v_trip.captain_id)
  ) into v_is_blocked;
  if v_is_blocked then
    return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR');
  end if;

  select exists (
    select 1 from public.coride_reservations r
    where r.trip_id = p_trip_id
      and r.passenger_id = p_passenger_id
      and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')
  ) into v_has_active;
  if v_has_active then
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_RESERVATION');
  end if;

  if v_trip.available_passenger_seats < p_seats_requested then
    return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS');
  end if;

  update public.coride_trips
  set available_passenger_seats = available_passenger_seats - p_seats_requested
  where id = p_trip_id
  returning * into v_trip;

  if v_cap_state.captain_id is not null and v_cap_state.vehicle_state = 'AVAILABLE' then
    update public.coride_captain_states
    set vehicle_state = 'RESERVED', active_trip_id = p_trip_id
    where captain_id = v_captain_id;
  end if;

  insert into public.coride_reservations (
    trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key
  ) values (
    p_trip_id, p_passenger_id, p_seats_requested, 'RESERVED', p_consent_snapshot, p_idempotency_key
  ) returning * into v_new_res;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_passenger_id, 'RESERVE_SEAT_ATOMIC', 'coride_reservation', v_new_res.id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'seats_reserved', p_seats_requested, 'remaining_seats', v_trip.available_passenger_seats)
  );

  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_new_res.id, 'remaining_seats', v_trip.available_passenger_seats);
end;
$$;

-- 4. Upgrade coride_release_seat_atomic:
--    - Strict canonical lock order: coride_captain_states -> coride_trips -> coride_reservations
--    - Verifies reservation existence & caller authorization BEFORE returning any idempotent replay
--    - Supports true idempotent_replay + IDEMPOTENCY_KEY_CONFLICT + IDEMPOTENCY_PAYLOAD_MISMATCH
--    - Returns captain vehicle_state from RESERVED -> AVAILABLE when last active reservation is released (and no ACTIVE/private trip)
create or replace function public.coride_release_seat_atomic(
  p_reservation_id uuid,
  p_actor_id uuid,
  p_target_stage text,
  p_idempotency_key text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jwt_role text;
  v_trip_id uuid;
  v_captain_id uuid;
  v_cap_state public.coride_captain_states%rowtype;
  v_trip public.coride_trips%rowtype;
  v_res public.coride_reservations%rowtype;
  v_key_owner public.coride_reservations%rowtype;
  v_has_other_active boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;
  if p_target_stage not in ('CANCELLED', 'NO_SHOW', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION');
  end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then
    return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 1));

  -- Read-only lookup first so locks follow canonical order: coride_captain_states -> coride_trips -> coride_reservations
  select r.trip_id, t.captain_id
  into v_trip_id, v_captain_id
  from public.coride_reservations r
  join public.coride_trips t on t.id = r.trip_id
  where r.id = p_reservation_id;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND');
  end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;
  select * into v_trip from public.coride_trips where id = v_trip_id for update;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND');
  end if;

  -- Verify caller authorization BEFORE any idempotent replay
  if p_actor_id <> v_res.passenger_id and p_actor_id <> v_trip.captain_id then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;

  select * into v_key_owner from public.coride_reservations where release_idempotency_key = p_idempotency_key;
  if found then
    if v_key_owner.id <> p_reservation_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT');
    end if;
    if v_key_owner.commitment_stage <> p_target_stage then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
    end if;
    return jsonb_build_object(
      'ok', true,
      'idempotent_replay', true,
      'reservation_id', v_res.id,
      'remaining_seats', v_trip.available_passenger_seats,
      'new_stage', v_res.commitment_stage
    );
  end if;

  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION');
  end if;

  update public.coride_reservations
  set commitment_stage = p_target_stage,
      release_idempotency_key = p_idempotency_key
  where id = p_reservation_id;

  update public.coride_trips
  set available_passenger_seats = least(passenger_seat_capacity, available_passenger_seats + v_res.seats_reserved)
  where id = v_trip.id
  returning * into v_trip;

  select exists (
    select 1 from public.coride_reservations r
    where r.trip_id = v_trip.id
      and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')
  ) into v_has_other_active;

  if not v_has_other_active
     and v_cap_state.captain_id is not null
     and v_cap_state.vehicle_state = 'RESERVED'
     and v_cap_state.is_private_offplatform = false
     and v_trip.is_private_offplatform = false
     and v_trip.status <> 'ACTIVE' then
    update public.coride_captain_states
    set vehicle_state = 'AVAILABLE'
    where captain_id = v_captain_id;
  end if;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_actor_id, 'RELEASE_SEAT_ATOMIC', 'coride_reservation', v_res.id, p_target_stage,
    jsonb_build_object('trip_id', v_trip.id, 'seats_released', v_res.seats_reserved, 'remaining_seats', v_trip.available_passenger_seats)
  );

  return jsonb_build_object(
    'ok', true,
    'idempotent_replay', false,
    'reservation_id', v_res.id,
    'remaining_seats', v_trip.available_passenger_seats,
    'new_stage', p_target_stage
  );
end;
$$;

-- 5. Defense-in-depth service_role guard on coride_claim_due_scheduled_pool
create or replace function public.coride_claim_due_scheduled_pool(
  p_batch_limit integer default 25
) returns setof public.coride_scheduled_pool
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jwt_role text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then
    raise exception 'UNAUTHORIZED_CALLER';
  end if;

  return query
  select *
  from public.coride_scheduled_pool
  where pool_status in ('POOLED', 'RIDER_CONFIRM_WINDOW', 'CAPTAIN_LOCK_WINDOW')
    and next_transition_at is not null
    and next_transition_at <= now()
  order by next_transition_at asc
  limit greatest(1, least(coalesce(p_batch_limit, 25), 100))
  for update skip locked;
end;
$$;

revoke all on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) to service_role;

revoke all on function public.coride_release_seat_atomic(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.coride_release_seat_atomic(uuid, uuid, text, text) to service_role;

revoke all on function public.coride_claim_due_scheduled_pool(integer) from public, anon, authenticated;
grant execute on function public.coride_claim_due_scheduled_pool(integer) to service_role;
