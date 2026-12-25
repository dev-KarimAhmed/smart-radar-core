-- ============================================================================
-- Co-Ride Sync Sector — Batch 4 Forensic Hardening Migration (Export-Only)
-- Reference: BNK-FORENSIC-INFRA-2026-12-02-001 + OP-CORIDE-0023 (Law 99 / P14)
-- Deployment: Apply AFTER 20261203050000_coride_sync_init.sql,
--             20261203060000_coride_sync_hardening_b15.sql, and
--             20261203070000_coride_sync_hardening_b3.sql via human handover.
--             Do NOT execute automatically against live Supabase from AI Studio.
-- ============================================================================

-- 1. Atomic worker lease columns & index for coride_scheduled_pool (PostgREST-safe claiming)
alter table public.coride_scheduled_pool
  add column if not exists lease_until timestamptz,
  add column if not exists claimed_by text;

create index if not exists idx_coride_pool_claim_lease
  on public.coride_scheduled_pool (next_transition_at, lease_until)
  where pool_status in ('POOLED', 'RIDER_CONFIRM_WINDOW', 'CAPTAIN_LOCK_WINDOW');

-- 2. Participant-only SELECT RLS policy on public.coride_legs (zero pre-commit counterpart PII)
drop policy if exists coride_legs_participant_select on public.coride_legs;
create policy coride_legs_participant_select on public.coride_legs
  for select to authenticated
  using (
    auth.uid() = passenger_id
    or exists (
      select 1
      from public.coride_trips t
      where t.id = trip_id and t.captain_id = auth.uid()
    )
  );

-- 3. Upgrade public.coride_reserve_seat_atomic:
--    - Fail-Closed parity with SemiVirtualCorideStore: rejects missing captain state or COMPLETED
--      with CAPTAIN_NOT_ACCEPTING_RESERVATIONS.
--    - Enforces SQL-level defense-in-depth validation of p_consent_snapshot structure & bindings.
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

  if v_cap_state.captain_id is null or v_cap_state.vehicle_state = 'COMPLETED' then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_NOT_ACCEPTING_RESERVATIONS');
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

  if p_consent_snapshot is null
     or jsonb_typeof(p_consent_snapshot) <> 'object'
     or p_consent_snapshot->'explicitlyConsented' is distinct from 'true'::jsonb
     or nullif(btrim(coalesce(p_consent_snapshot->>'agreementVersion', '')), '') is null
     or nullif(btrim(coalesce(p_consent_snapshot->>'consentRecordedAt', '')), '') is null
     or jsonb_typeof(p_consent_snapshot->'baseFareBeforeDiscount') <> 'number'
     or (p_consent_snapshot->>'baseFareBeforeDiscount')::numeric < 0
     or btrim(coalesce(p_consent_snapshot->>'passengerId', '')) <> p_passenger_id::text
     or btrim(coalesce(p_consent_snapshot->>'tripId', '')) <> p_trip_id::text then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT');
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

  if v_cap_state.vehicle_state = 'AVAILABLE' then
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

  return jsonb_build_object(
    'ok', true,
    'idempotent_replay', false,
    'reservation_id', v_new_res.id,
    'remaining_seats', v_trip.available_passenger_seats
  );
end;
$$;

-- 4. Upgrade public.coride_claim_due_scheduled_pool with atomic lease_until + claimed_by
drop function if exists public.coride_claim_due_scheduled_pool(integer);

create or replace function public.coride_claim_due_scheduled_pool(
  p_batch_limit integer default 25,
  p_worker_id text default 'coride-scheduler',
  p_lease_seconds integer default 120
) returns setof public.coride_scheduled_pool
language plpgsql
security definer
set search_path = public
as $$
declare
  v_jwt_role text;
  v_limit integer;
  v_lease_secs integer;
  v_worker text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then
    raise exception 'UNAUTHORIZED_CALLER';
  end if;

  v_limit := greatest(1, least(coalesce(p_batch_limit, 25), 100));
  v_lease_secs := greatest(30, least(coalesce(p_lease_seconds, 120), 900));
  v_worker := coalesce(nullif(btrim(p_worker_id), ''), 'coride-scheduler');

  return query
  with due as (
    select p.id from public.coride_scheduled_pool p
    where p.pool_status in ('POOLED', 'RIDER_CONFIRM_WINDOW', 'CAPTAIN_LOCK_WINDOW')
      and p.next_transition_at is not null and p.next_transition_at <= now()
      and (p.lease_until is null or p.lease_until <= now())
    order by p.next_transition_at asc
    limit v_limit
    for update skip locked
  )
  update public.coride_scheduled_pool p
  set lease_until = now() + make_interval(secs => v_lease_secs), claimed_by = v_worker
  from due where p.id = due.id
  returning p.*;
end;
$$;

-- 5. Dedicated Atomic Manual Short-Trip Join RPC (150m rule, 0% platform discounts, service_role only)
create or replace function public.coride_manual_join_atomic(
  p_trip_id uuid, p_captain_id uuid, p_passenger_id uuid, p_passenger_request_id text,
  p_measured_distance_meters double precision, p_direction_aligned boolean,
  p_both_consented_and_acked boolean, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text;
  v_cap_state public.coride_captain_states%rowtype;
  v_trip public.coride_trips%rowtype;
  v_is_blocked boolean;
  v_existing_audit_id uuid;
  v_audit_id uuid;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER', 'platform_imposed_discount_percent', 0);
  end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then
    return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY', 'platform_imposed_discount_percent', 0);
  end if;
  if p_passenger_request_id is null or btrim(p_passenger_request_id) = '' then
    return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_REQUEST_ID', 'platform_imposed_discount_percent', 0);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 2));

  select a.id into v_existing_audit_id from public.coride_audit_events a
  where a.action_type = 'MANUAL_SHORT_TRIP_JOIN_150M' and a.outcome = 'ACTIVATED'
    and a.payload->>'idempotency_key' = p_idempotency_key limit 1;
  if found then
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'audit_event_id', v_existing_audit_id, 'platform_imposed_discount_percent', 0);
  end if;

  select * into v_cap_state from public.coride_captain_states where captain_id = p_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND', 'platform_imposed_discount_percent', 0);
  end if;
  if v_trip.captain_id <> p_captain_id then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN', 'platform_imposed_discount_percent', 0);
  end if;
  if v_trip.status <> 'ACTIVE' or v_trip.is_private_offplatform
     or v_cap_state.captain_id is null or v_cap_state.is_private_offplatform
     or v_cap_state.vehicle_state in ('OFFLINE_PRIVATE_TRIP', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'MASTER_TRIP_NOT_ACTIVE', 'platform_imposed_discount_percent', 0);
  end if;
  if p_passenger_id is null or p_passenger_id = p_captain_id then
    return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN', 'platform_imposed_discount_percent', 0);
  end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_captain_id and b.blocked_id = p_passenger_id)
       or (b.blocker_id = p_passenger_id and b.blocked_id = p_captain_id)
  ) into v_is_blocked;
  if v_is_blocked then
    return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR', 'platform_imposed_discount_percent', 0);
  end if;
  if p_measured_distance_meters is null or p_measured_distance_meters < 0 or p_measured_distance_meters > 150 then
    return jsonb_build_object('ok', false, 'code', 'OUTSIDE_150M_CORRIDOR', 'platform_imposed_discount_percent', 0);
  end if;
  if p_direction_aligned is not true then
    return jsonb_build_object('ok', false, 'code', 'DIRECTION_NOT_ALIGNED', 'platform_imposed_discount_percent', 0);
  end if;
  if p_both_consented_and_acked is not true then
    return jsonb_build_object('ok', false, 'code', 'BOTH_CONSENT_AND_ACK_REQUIRED', 'platform_imposed_discount_percent', 0);
  end if;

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

revoke all on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) to service_role;

revoke all on function public.coride_claim_due_scheduled_pool(integer, text, integer) from public, anon, authenticated;
grant execute on function public.coride_claim_due_scheduled_pool(integer, text, integer) to service_role;

revoke all on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) to service_role;
