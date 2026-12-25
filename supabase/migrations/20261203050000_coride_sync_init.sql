-- ============================================================================
-- Co-Ride Sync Sector — Phase 1 & 2 Isolated Schema & Atomic RPC Migration
-- Reference: CORIDE-DECISIVE-REF-V1.0 (OP-CORIDE-0004) & OP-CORIDE-0005 fixes
-- Deployment: EXPORT-ONLY artifact for human developer handover (CR-CORIDE-03).
--             Do NOT execute automatically against live Supabase from AI Studio.
-- ============================================================================

-- 1. Unified single-row captain state (prevents state split across multiple trips)
create table if not exists public.coride_captain_states (
  captain_id uuid primary key,
  vehicle_state text not null check (
    vehicle_state in ('AVAILABLE', 'RESERVED', 'ON_TRIP', 'COMPLETED', 'OFFLINE_PRIVATE_TRIP')
  ),
  active_trip_id uuid,
  is_private_offplatform boolean not null default false,
  last_verified_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Master Trips with H3 Resolution 9 indexing (CR-CORIDE-05) & PEND-CORIDE-01 tag
create table if not exists public.coride_trips (
  id uuid primary key default gen_random_uuid(),
  captain_id uuid not null,
  status text not null check (status in ('DRAFT', 'OPEN', 'ACTIVE', 'COMPLETED', 'CANCELLED')),
  origin_lat double precision not null,
  origin_lng double precision not null,
  destination_lat double precision not null,
  destination_lng double precision not null,
  origin_h3 text not null,
  destination_h3 text not null,
  polyline text not null,
  route_source text not null,
  route_version text not null,
  distance_meters integer not null check (distance_meters >= 0),
  duration_seconds integer not null check (duration_seconds >= 0),
  heading_degrees double precision not null,
  -- PEND-CORIDE-01: temporary sandbox capacity input until bound to real vehicle DB seat capacity
  passenger_seat_capacity integer not null check (passenger_seat_capacity >= 1),
  available_passenger_seats integer not null check (available_passenger_seats >= 0),
  pricing_snapshot jsonb not null,
  is_private_offplatform boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint coride_trips_seats_within_capacity check (available_passenger_seats <= passenger_seat_capacity)
);

-- 3. Shared Trip Legs per passenger
create table if not exists public.coride_legs (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.coride_trips(id) on delete cascade,
  passenger_id uuid not null,
  pickup_order integer not null check (pickup_order >= 1),
  dropoff_order integer not null check (dropoff_order >= 1),
  pickup_lat double precision not null,
  pickup_lng double precision not null,
  dropoff_lat double precision not null,
  dropoff_lng double precision not null,
  leg_distance_meters integer not null check (leg_distance_meters >= 0),
  leg_duration_seconds integer not null check (leg_duration_seconds >= 0),
  trip_started_at timestamptz,
  trip_completed_at timestamptz,
  created_at timestamptz not null default now()
);

-- 4. Independent Scheduled Sync Pool (6-160h window, isolated from 72h purge worker — CR-CORIDE-04)
--    PEND-CORIDE-LEGAL: retention > 72h requires High Command contractual approval prior to production launch.
create table if not exists public.coride_scheduled_pool (
  id uuid primary key default gen_random_uuid(),
  requester_id uuid not null,
  desired_departure_at timestamptz not null,
  expires_at timestamptz not null,
  origin_lat double precision not null,
  origin_lng double precision not null,
  destination_lat double precision not null,
  destination_lng double precision not null,
  origin_h3 text not null,
  destination_h3 text not null,
  requested_seats integer not null check (requested_seats >= 1),
  pool_status text not null check (
    pool_status in ('POOLED', 'RIDER_CONFIRM_WINDOW', 'CAPTAIN_LOCK_WINDOW', 'CONFIRMED', 'CANCELLED', 'EXPIRED')
  ),
  rider_confirmed_at timestamptz,
  captain_locked_at timestamptz,
  created_at timestamptz not null default now()
);

-- 5. Atomic Seat Reservations & Idempotency Keys
create table if not exists public.coride_reservations (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references public.coride_trips(id) on delete cascade,
  passenger_id uuid not null,
  seats_reserved integer not null check (seats_reserved >= 1),
  commitment_stage text not null check (
    commitment_stage in (
      'CANDIDATE', 'OFFER_ACCEPTED', 'RESERVED',
      'ARRIVED_PICKUP', 'ON_TRIP', 'COMPLETED', 'CANCELLED', 'NO_SHOW'
    )
  ),
  passenger_consent_snapshot jsonb not null,
  idempotency_key text not null unique,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 6. Immutable Append-Only Audit Events
create table if not exists public.coride_audit_events (
  id uuid primary key default gen_random_uuid(),
  actor_id uuid,
  action_type text not null,
  entity_type text not null,
  entity_id uuid not null,
  outcome text not null,
  payload jsonb not null default '{}'::jsonb,
  occurred_at timestamptz not null default now()
);

-- Indexes (including H3 Resolution 9 composite indexes)
create index if not exists idx_coride_trips_status_captain on public.coride_trips (status, captain_id);
create index if not exists idx_coride_trips_h3_status on public.coride_trips (origin_h3, destination_h3, status);
create index if not exists idx_coride_legs_trip_id on public.coride_legs (trip_id);
create index if not exists idx_coride_pool_departure_status on public.coride_scheduled_pool (desired_departure_at, pool_status);
create index if not exists idx_coride_pool_h3_departure on public.coride_scheduled_pool (origin_h3, destination_h3, desired_departure_at);
create index if not exists idx_coride_pool_expires on public.coride_scheduled_pool (expires_at);
create index if not exists idx_coride_reservations_trip_passenger on public.coride_reservations (trip_id, passenger_id);
create index if not exists idx_coride_audit_entity_time on public.coride_audit_events (entity_type, entity_id, occurred_at desc);

-- Fail-Closed RLS enabled across all 6 isolated tables
alter table public.coride_captain_states enable row level security;
alter table public.coride_trips enable row level security;
alter table public.coride_legs enable row level security;
alter table public.coride_scheduled_pool enable row level security;
alter table public.coride_reservations enable row level security;
alter table public.coride_audit_events enable row level security;

drop policy if exists coride_audit_no_update on public.coride_audit_events;
create policy coride_audit_no_update on public.coride_audit_events
  for update using (false);

drop policy if exists coride_audit_no_delete on public.coride_audit_events;
create policy coride_audit_no_delete on public.coride_audit_events
  for delete using (false);

create or replace function public.coride_prevent_audit_mutation()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  raise exception 'coride_audit_events is append-only; UPDATE and DELETE are forbidden';
end;
$$;

drop trigger if exists trg_coride_audit_immutable on public.coride_audit_events;
create trigger trg_coride_audit_immutable
  before update or delete on public.coride_audit_events
  for each row execute function public.coride_prevent_audit_mutation();

-- Hardened Atomic Seat Reservation RPC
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
  v_existing public.coride_reservations%rowtype;
  v_trip public.coride_trips%rowtype;
  v_cap_state public.coride_captain_states%rowtype;
  v_is_blocked boolean;
  v_new_res public.coride_reservations%rowtype;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_caller_id := auth.uid();
  if v_jwt_role <> 'service_role' and (v_caller_id is null or v_caller_id <> p_passenger_id) then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;

  if p_seats_requested is null or p_seats_requested < 1 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SEATS');
  end if;

  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then
    return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 0));

  select * into v_existing
  from public.coride_reservations
  where idempotency_key = p_idempotency_key;

  if found then
    if v_existing.passenger_id <> p_passenger_id or v_existing.trip_id <> p_trip_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT');
    end if;
    return jsonb_build_object(
      'ok', true,
      'idempotent_replay', true,
      'reservation_id', v_existing.id,
      'remaining_seats', (
        select available_passenger_seats from public.coride_trips where id = v_existing.trip_id
      )
    );
  end if;

  select * into v_trip
  from public.coride_trips
  where id = p_trip_id
  for update;

  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND');
  end if;

  if v_trip.captain_id = p_passenger_id then
    return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN');
  end if;

  select * into v_cap_state
  from public.coride_captain_states
  where captain_id = v_trip.captain_id
  for update;

  if v_trip.is_private_offplatform or (found and (v_cap_state.is_private_offplatform or v_cap_state.vehicle_state = 'OFFLINE_PRIVATE_TRIP')) then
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

  if v_trip.available_passenger_seats < p_seats_requested then
    return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS');
  end if;

  update public.coride_trips
  set available_passenger_seats = available_passenger_seats - p_seats_requested,
      updated_at = now()
  where id = p_trip_id
  returning * into v_trip;

  insert into public.coride_reservations (
    trip_id, passenger_id, seats_reserved, commitment_stage,
    passenger_consent_snapshot, idempotency_key
  ) values (
    p_trip_id, p_passenger_id, p_seats_requested, 'RESERVED',
    p_consent_snapshot, p_idempotency_key
  ) returning * into v_new_res;

  insert into public.coride_audit_events (
    actor_id, action_type, entity_type, entity_id, outcome, payload
  ) values (
    p_passenger_id,
    'RESERVE_SEAT_ATOMIC',
    'coride_reservation',
    v_new_res.id,
    'COMMITTED',
    jsonb_build_object(
      'trip_id', p_trip_id,
      'seats_reserved', p_seats_requested,
      'remaining_seats', v_trip.available_passenger_seats
    )
  );

  return jsonb_build_object(
    'ok', true,
    'idempotent_replay', false,
    'reservation_id', v_new_res.id,
    'remaining_seats', v_trip.available_passenger_seats
  );
end;
$$;

revoke all on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) to service_role;
