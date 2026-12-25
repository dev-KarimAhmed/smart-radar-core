-- ============================================================================
-- Co-Ride Sync Sector — Batch 1.5 Hardening Migration (Export-Only)
-- Reference: CORIDE-DECISIVE-REF-V1.0 + Forensic Gap Audit (OP-CORIDE-0007)
-- Deployment: Apply AFTER 20261203050000_coride_sync_init.sql via human handover.
--             Do NOT execute automatically against live Supabase from AI Studio.
-- ============================================================================

-- 1. H3 Corridor GIN Index on coride_trips (matches mid-route pickups/dropoffs in O(log N))
alter table public.coride_trips
  add column if not exists corridor_h3_cells text[] not null default '{}'::text[];

create index if not exists idx_coride_trips_corridor_h3_active
  on public.coride_trips using gin (corridor_h3_cells)
  where status in ('OPEN', 'ACTIVE');

-- 2. Scheduled pool non-overlapping transition scheduling + semantic constraints
alter table public.coride_scheduled_pool
  add column if not exists next_transition_at timestamptz;

create index if not exists idx_coride_pool_next_transition
  on public.coride_scheduled_pool (next_transition_at)
  where pool_status in ('POOLED', 'RIDER_CONFIRM_WINDOW', 'CAPTAIN_LOCK_WINDOW');

alter table public.coride_scheduled_pool
  drop constraint if exists coride_pool_expires_after_departure,
  add constraint coride_pool_expires_after_departure check (expires_at >= desired_departure_at),
  drop constraint if exists coride_pool_lead_window_6_160h,
  add constraint coride_pool_lead_window_6_160h check (
    desired_departure_at >= created_at + interval '6 hours'
    and desired_departure_at <= created_at + interval '160 hours'
  ),
  drop constraint if exists coride_pool_coords_valid,
  add constraint coride_pool_coords_valid check (
    origin_lat between -90 and 90 and origin_lng between -180 and 180
    and destination_lat between -90 and 90 and destination_lng between -180 and 180
  );

-- 3. Semantic constraints on coride_trips, coride_legs, and coride_captain_states
alter table public.coride_trips
  drop constraint if exists coride_trips_coords_heading_valid,
  add constraint coride_trips_coords_heading_valid check (
    origin_lat between -90 and 90 and origin_lng between -180 and 180
    and destination_lat between -90 and 90 and destination_lng between -180 and 180
    and heading_degrees >= 0 and heading_degrees < 360
  );

alter table public.coride_legs
  add column if not exists reservation_id uuid unique references public.coride_reservations(id) on delete cascade;

alter table public.coride_legs
  drop constraint if exists coride_legs_dropoff_after_pickup,
  add constraint coride_legs_dropoff_after_pickup check (dropoff_order > pickup_order),
  drop constraint if exists coride_legs_coords_valid,
  add constraint coride_legs_coords_valid check (
    pickup_lat between -90 and 90 and pickup_lng between -180 and 180
    and dropoff_lat between -90 and 90 and dropoff_lng between -180 and 180
  );

alter table public.coride_captain_states
  drop constraint if exists fk_coride_captain_active_trip,
  add constraint fk_coride_captain_active_trip
    foreign key (active_trip_id) references public.coride_trips(id) on delete set null;

-- 4. Prevent duplicate active reservation by same passenger on same trip with different Idempotency-Keys
create unique index if not exists idx_coride_res_active_trip_passenger
  on public.coride_reservations (trip_id, passenger_id)
  where commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP');

-- 5. Absolute immutability of coride_audit_events (including TRUNCATE protection + privilege revoke)
revoke all on table public.coride_audit_events from public, anon, authenticated;

create or replace function public.coride_prevent_audit_truncate()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'coride_audit_events cannot be truncated';
end;
$$;

drop trigger if exists trg_coride_audit_no_truncate on public.coride_audit_events;
create trigger trg_coride_audit_no_truncate
  before truncate on public.coride_audit_events
  for each statement execute function public.coride_prevent_audit_truncate();

-- 6. Auto-touch updated_at trigger across mutable tables
create or replace function public.coride_touch_updated_at()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists trg_coride_trips_updated_at on public.coride_trips;
create trigger trg_coride_trips_updated_at
  before update on public.coride_trips
  for each row execute function public.coride_touch_updated_at();

drop trigger if exists trg_coride_reservations_updated_at on public.coride_reservations;
create trigger trg_coride_reservations_updated_at
  before update on public.coride_reservations
  for each row execute function public.coride_touch_updated_at();

drop trigger if exists trg_coride_captain_states_updated_at on public.coride_captain_states;
create trigger trg_coride_captain_states_updated_at
  before update on public.coride_captain_states
  for each row execute function public.coride_touch_updated_at();

-- 7. Least-privilege participant SELECT RLS policies (zero pre-commit counterpart PII exposure)
drop policy if exists coride_trips_captain_select on public.coride_trips;
create policy coride_trips_captain_select on public.coride_trips
  for select to authenticated using (auth.uid() = captain_id);

drop policy if exists coride_reservations_passenger_select on public.coride_reservations;
create policy coride_reservations_passenger_select on public.coride_reservations
  for select to authenticated using (auth.uid() = passenger_id);

drop policy if exists coride_captain_states_self_select on public.coride_captain_states;
create policy coride_captain_states_self_select on public.coride_captain_states
  for select to authenticated using (auth.uid() = captain_id);

drop policy if exists coride_pool_requester_select on public.coride_scheduled_pool;
create policy coride_pool_requester_select on public.coride_scheduled_pool
  for select to authenticated using (auth.uid() = requester_id);

-- 8. Upgraded Atomic Reservation RPC:
--    Canonical lock order: advisory_lock(idempotency_key) -> coride_captain_states -> coride_trips
--    Prevents 40P01 deadlock, checks payload mismatch, prevents duplicate active reservation, syncs captain state.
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
    if v_existing.seats_reserved <> p_seats_requested then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
    end if;
    return jsonb_build_object(
      'ok', true,
      'idempotent_replay', true,
      'reservation_id', v_existing.id,
      'remaining_seats', (select available_passenger_seats from public.coride_trips where id = v_existing.trip_id)
    );
  end if;

  -- Lookup captain_id read-only first so we lock coride_captain_states BEFORE coride_trips (canonical order)
  select captain_id into v_captain_id from public.coride_trips where id = p_trip_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND');
  end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;

  if v_trip.captain_id = p_passenger_id then
    return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN');
  end if;

  if v_trip.is_private_offplatform or (v_cap_state.captain_id is not null and (v_cap_state.is_private_offplatform or v_cap_state.vehicle_state = 'OFFLINE_PRIVATE_TRIP')) then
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

-- 9. Atomic Seat Release RPC (Cancel / No-Show / Complete — never exceeds passenger_seat_capacity)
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
  v_res public.coride_reservations%rowtype;
  v_trip public.coride_trips%rowtype;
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

  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND');
  end if;

  select * into v_trip from public.coride_trips where id = v_res.trip_id for update;
  if p_actor_id <> v_res.passenger_id and p_actor_id <> v_trip.captain_id then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION');
  end if;

  update public.coride_reservations set commitment_stage = p_target_stage where id = p_reservation_id;
  update public.coride_trips
  set available_passenger_seats = least(passenger_seat_capacity, available_passenger_seats + v_res.seats_reserved)
  where id = v_trip.id
  returning * into v_trip;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_actor_id, 'RELEASE_SEAT_ATOMIC', 'coride_reservation', v_res.id, p_target_stage,
    jsonb_build_object('trip_id', v_trip.id, 'seats_released', v_res.seats_reserved, 'remaining_seats', v_trip.available_passenger_seats)
  );

  return jsonb_build_object('ok', true, 'reservation_id', v_res.id, 'remaining_seats', v_trip.available_passenger_seats, 'new_stage', p_target_stage);
end;
$$;

-- 10. Race-safe Scheduled Pool Worker Claim RPC (FOR UPDATE SKIP LOCKED)
create or replace function public.coride_claim_due_scheduled_pool(
  p_batch_limit integer default 25
) returns setof public.coride_scheduled_pool
language plpgsql
security definer
set search_path = public
as $$
begin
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
