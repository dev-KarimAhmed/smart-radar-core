-- ============================================================================
-- Co-Ride Sync Sector — Batch 10 Forensic Hardening (Export-Only)
-- Reference: INT-FORENSIC-CORIDE-2026-12-06-003 (F3-01..F3-07)
-- Apply AFTER init..b9 migrations via human handover (NEVER live from AI Studio).
-- Preserves 0% neutrality, Append-Only audit immutability, 6-72h window, & isolation.
-- ============================================================================

-- 1. F3-01 / F3-02: Indexing created_at for unified 72h purge efficiency
create index if not exists idx_coride_trips_created_at on public.coride_trips (created_at);
create index if not exists idx_coride_pool_created_at on public.coride_scheduled_pool (created_at);

-- 2. F3-01 / F3-02 / F3-07: Safe Unified 72h Purge RPC (NEVER deletes coride_audit_events or active trips)
create or replace function public.coride_purge_expired_72h_records(
  p_cutoff_hours integer default 72, p_batch_limit integer default 500
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_hours integer; v_limit integer; v_cutoff timestamptz;
  v_trips_deleted integer := 0; v_pool_deleted integer := 0;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  v_hours := greatest(72, least(coalesce(p_cutoff_hours, 72), 720));
  v_limit := greatest(1, least(coalesce(p_batch_limit, 500), 2000));
  v_cutoff := now() - make_interval(hours => v_hours);

  with doomed_trips as (
    select t.id from public.coride_trips t
    where t.status in ('COMPLETED', 'CANCELLED') and t.updated_at < v_cutoff
      and not exists (
        select 1 from public.coride_reservations r
        where r.trip_id = t.id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')
      )
      and not exists (select 1 from public.coride_captain_states cs where cs.active_trip_id = t.id)
    order by t.updated_at asc limit v_limit
  )
  delete from public.coride_trips t using doomed_trips dt where t.id = dt.id;
  get diagnostics v_trips_deleted = row_count;

  with doomed_pool as (
    select sp.id from public.coride_scheduled_pool sp
    where sp.pool_status in ('EXPIRED', 'CANCELLED') and coalesce(sp.expires_at, sp.created_at) < v_cutoff
    order by sp.created_at asc limit v_limit
  )
  delete from public.coride_scheduled_pool sp using doomed_pool dp where sp.id = dp.id;
  get diagnostics v_pool_deleted = row_count;

  if (v_trips_deleted + v_pool_deleted) > 0 then
    insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
    values (null, 'PURGE_EXPIRED_72H_RECORDS', 'coride_purge_batch', gen_random_uuid(), 'PURGED',
      jsonb_build_object('cutoff_hours', v_hours, 'trips_deleted', v_trips_deleted, 'scheduled_pool_deleted', v_pool_deleted, 'audit_events_preserved', true));
  end if;
  return jsonb_build_object('ok', true, 'cutoff_hours', v_hours, 'trips_deleted', v_trips_deleted, 'scheduled_pool_deleted', v_pool_deleted, 'audit_events_preserved', true);
end;
$$;

-- 3. F3-03: Harden coride_lock_scheduled_captain_atomic with captain-state, trip & reservation ownership checks
create or replace function public.coride_lock_scheduled_captain_atomic(
  p_pool_id uuid, p_captain_id uuid, p_trip_id uuid, p_reservation_id uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_row public.coride_scheduled_pool%rowtype;
  v_cap_state public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_res public.coride_reservations%rowtype; v_mins_left double precision; v_is_blocked boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_pool_id is null or p_captain_id is null or p_trip_id is null or p_reservation_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_pool_id::text, 4));
  select * into v_cap_state from public.coride_captain_states where captain_id = p_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  select * into v_row from public.coride_scheduled_pool where id = p_pool_id for update;

  if v_row.id is null then return jsonb_build_object('ok', false, 'code', 'POOL_NOT_FOUND'); end if;
  if v_row.pool_status in ('CANCELLED', 'EXPIRED') then return jsonb_build_object('ok', false, 'code', 'POOL_TERMINAL_STATE'); end if;
  if v_row.pool_status = 'CONFIRMED' and v_row.captain_locked_at is not null then
    if v_row.locked_captain_id = p_captain_id and v_row.confirmed_trip_id = p_trip_id and v_row.confirmed_reservation_id = p_reservation_id then
      return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_row.id, 'pool_status', v_row.pool_status, 'pricing_computed_at_actual_departure', true);
    end if;
    return jsonb_build_object('ok', false, 'code', 'ALREADY_LOCKED_BY_ANOTHER_CAPTAIN');
  end if;
  if v_row.rider_confirmed_at is null then return jsonb_build_object('ok', false, 'code', 'RIDER_CONFIRMATION_REQUIRED'); end if;
  if v_row.requester_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN'); end if;
  if v_trip.id is null then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  if v_trip.is_private_offplatform or (v_cap_state.captain_id is not null and (v_cap_state.is_private_offplatform or v_cap_state.vehicle_state = 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_ON_PRIVATE_TRIP');
  end if;
  if v_cap_state.captain_id is null or v_cap_state.vehicle_state in ('ON_TRIP', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_NOT_ELIGIBLE_FOR_LOCK');
  end if;
  if v_res.id is null or v_res.trip_id <> p_trip_id or v_res.passenger_id <> v_row.requester_id then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_MISMATCH');
  end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ACTIVE');
  end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_captain_id and b.blocked_id = v_row.requester_id)
       or (b.blocker_id = v_row.requester_id and b.blocked_id = p_captain_id)
  ) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR'); end if;

  v_mins_left := extract(epoch from (v_row.desired_departure_at - now())) / 60.0;
  if v_mins_left > 45.0 or v_mins_left < 30.0 then return jsonb_build_object('ok', false, 'code', 'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M'); end if;

  update public.coride_scheduled_pool
  set pool_status = 'CONFIRMED', captain_locked_at = now(), locked_captain_id = p_captain_id,
      confirmed_trip_id = p_trip_id, confirmed_reservation_id = p_reservation_id, next_transition_at = null, lease_until = null
  where id = p_pool_id returning * into v_row;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'LOCK_SCHEDULED_CAPTAIN_ATOMIC', 'coride_scheduled_pool', v_row.id, 'CONFIRMED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'pricing_computed_at_actual_departure', true, 'platform_imposed_discount_percent', 0));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', v_row.pool_status, 'pricing_computed_at_actual_departure', true);
end;
$$;

-- 4. F3-04: Clear active_trip_id when returning RESERVED -> AVAILABLE in coride_release_seat_atomic
create or replace function public.coride_release_seat_atomic(
  p_reservation_id uuid, p_actor_id uuid, p_target_stage text, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_trip_id uuid; v_captain_id uuid;
  v_cap_state public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_res public.coride_reservations%rowtype; v_key_owner public.coride_reservations%rowtype; v_has_other_active boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_target_stage not in ('CANCELLED', 'NO_SHOW', 'COMPLETED') then return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 1));
  select r.trip_id, t.captain_id into v_trip_id, v_captain_id
  from public.coride_reservations r join public.coride_trips t on t.id = r.trip_id where r.id = p_reservation_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND'); end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;
  select * into v_trip from public.coride_trips where id = v_trip_id for update;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND'); end if;
  if p_actor_id <> v_res.passenger_id and p_actor_id <> v_trip.captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;

  select * into v_key_owner from public.coride_reservations where release_idempotency_key = p_idempotency_key;
  if found then
    if v_key_owner.id <> p_reservation_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_key_owner.commitment_stage <> p_target_stage then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH'); end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'reservation_id', v_res.id, 'remaining_seats', v_trip.available_passenger_seats, 'new_stage', v_res.commitment_stage);
  end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION');
  end if;

  update public.coride_reservations set commitment_stage = p_target_stage, release_idempotency_key = p_idempotency_key, updated_at = now() where id = p_reservation_id;
  update public.coride_trips set available_passenger_seats = least(passenger_seat_capacity, available_passenger_seats + v_res.seats_reserved), updated_at = now() where id = v_trip.id returning * into v_trip;

  select exists (
    select 1 from public.coride_reservations r where r.trip_id = v_trip.id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')
  ) into v_has_other_active;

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

-- 5. F3-04: Atomic Captain State Sync & Penalty-Free Scheduled Pool Cancellation RPCs
create or replace function public.coride_set_captain_state_atomic(
  p_captain_id uuid, p_target_state text, p_active_trip_id uuid default null,
  p_is_private_offplatform boolean default false, p_captain_confirmed_readiness boolean default false,
  p_captain_ended_private_trip boolean default false
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_cur public.coride_captain_states%rowtype; v_active_res integer := 0;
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
  if found and v_cur.vehicle_state = 'OFFLINE_PRIVATE_TRIP' and p_target_state = 'AVAILABLE'
     and (not coalesce(p_captain_ended_private_trip, false) or not coalesce(p_captain_confirmed_readiness, false)) then
    return jsonb_build_object('ok', false, 'code', 'PRIVATE_TRIP_REQUIRES_EXPLICIT_END');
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

create or replace function public.coride_cancel_scheduled_pool_atomic(
  p_pool_id uuid, p_requester_id uuid
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_row public.coride_scheduled_pool%rowtype;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_pool_id is null or p_requester_id is null then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT'); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_pool_id::text, 4));
  select * into v_row from public.coride_scheduled_pool where id = p_pool_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'POOL_NOT_FOUND'); end if;
  if v_row.requester_id <> p_requester_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_REQUESTER'); end if;
  if v_row.pool_status = 'CANCELLED' then
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_row.id, 'pool_status', 'CANCELLED', 'penalty_amount', 0);
  end if;
  if v_row.pool_status in ('CONFIRMED', 'EXPIRED') then return jsonb_build_object('ok', false, 'code', 'POOL_CANNOT_CANCEL_FROM_STATE'); end if;

  update public.coride_scheduled_pool set pool_status = 'CANCELLED', next_transition_at = null, lease_until = null where id = p_pool_id;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_requester_id, 'CANCEL_SCHEDULED_POOL_ATOMIC', 'coride_scheduled_pool', v_row.id, 'CANCELLED', jsonb_build_object('penalty_amount', 0, 'voluntary_withdrawal', true));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', 'CANCELLED', 'penalty_amount', 0);
end;
$$;

-- 6. F3-05: Symmetric Participant-Only RLS Policies (post-consent visibility only; zero PII leakage)
drop policy if exists coride_reservations_captain_select on public.coride_reservations;
create policy coride_reservations_captain_select on public.coride_reservations
  for select to authenticated using (exists (select 1 from public.coride_trips t where t.id = trip_id and t.captain_id = auth.uid()));

drop policy if exists coride_trips_confirmed_passenger_select on public.coride_trips;
create policy coride_trips_confirmed_passenger_select on public.coride_trips
  for select to authenticated using (
    exists (select 1 from public.coride_reservations r where r.trip_id = id and r.passenger_id = auth.uid()
      and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP', 'COMPLETED'))
  );

-- 7. F3-06: Harden coride_upsert_leg_atomic (active reservation stage + coordinate bounds + timestamp ordering)
create or replace function public.coride_upsert_leg_atomic(
  p_trip_id uuid, p_reservation_id uuid, p_passenger_id uuid, p_pickup_order integer, p_dropoff_order integer,
  p_pickup_lat double precision, p_pickup_lng double precision, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_leg_distance_meters integer, p_leg_duration_seconds integer,
  p_trip_started_at timestamptz default null, p_trip_completed_at timestamptz default null
) returns jsonb language plpgsql security definer set search_path = pg_catalog, public as $$
declare
  v_jwt_role text; v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype;
  v_existing_started timestamptz; v_effective_started timestamptz; v_leg_id uuid;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_pickup_order is null or p_dropoff_order is null or p_pickup_order < 1 or p_dropoff_order <= p_pickup_order then return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_ORDER'); end if;
  if p_leg_distance_meters is null or p_leg_distance_meters < 0 or p_leg_duration_seconds is null or p_leg_duration_seconds < 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_METRICS'); end if;
  if p_pickup_lat not between -90 and 90 or p_pickup_lng not between -180 and 180 or p_dropoff_lat not between -90 and 90 or p_dropoff_lng not between -180 and 180 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COORDINATES');
  end if;

  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found or v_res.trip_id <> p_trip_id or v_res.passenger_id <> p_passenger_id then return jsonb_build_object('ok', false, 'code', 'RESERVATION_MISMATCH'); end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP') then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ACTIVE'); end if;

  select trip_started_at into v_existing_started from public.coride_legs where reservation_id = p_reservation_id;
  v_effective_started := coalesce(p_trip_started_at, v_existing_started);
  if p_trip_completed_at is not null and (v_effective_started is null or p_trip_completed_at < v_effective_started) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_TIMESTAMPS');
  end if;

  insert into public.coride_legs (
    trip_id, reservation_id, passenger_id, pickup_order, dropoff_order, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
    leg_distance_meters, leg_duration_seconds, trip_started_at, trip_completed_at
  ) values (
    p_trip_id, p_reservation_id, p_passenger_id, p_pickup_order, p_dropoff_order, p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng,
    p_leg_distance_meters, p_leg_duration_seconds, p_trip_started_at, p_trip_completed_at
  ) on conflict (reservation_id) do update set
    pickup_order = excluded.pickup_order, dropoff_order = excluded.dropoff_order,
    leg_distance_meters = excluded.leg_distance_meters, leg_duration_seconds = excluded.leg_duration_seconds,
    trip_started_at = coalesce(excluded.trip_started_at, public.coride_legs.trip_started_at),
    trip_completed_at = coalesce(excluded.trip_completed_at, public.coride_legs.trip_completed_at)
  returning id into v_leg_id;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (v_trip.captain_id, 'UPSERT_LEG_ATOMIC', 'coride_leg', v_leg_id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'passenger_id', p_passenger_id));
  return jsonb_build_object('ok', true, 'leg_id', v_leg_id);
end;
$$;

revoke all on function public.coride_purge_expired_72h_records(integer, integer) from public, anon, authenticated;
grant execute on function public.coride_purge_expired_72h_records(integer, integer) to service_role;
revoke all on function public.coride_lock_scheduled_captain_atomic(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.coride_lock_scheduled_captain_atomic(uuid, uuid, uuid, uuid) to service_role;
revoke all on function public.coride_release_seat_atomic(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.coride_release_seat_atomic(uuid, uuid, text, text) to service_role;
revoke all on function public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean) from public, anon, authenticated;
grant execute on function public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean) to service_role;
revoke all on function public.coride_cancel_scheduled_pool_atomic(uuid, uuid) from public, anon, authenticated;
grant execute on function public.coride_cancel_scheduled_pool_atomic(uuid, uuid) to service_role;
revoke all on function public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz) to service_role;
