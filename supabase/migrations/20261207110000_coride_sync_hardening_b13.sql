-- ============================================================================
-- Co-Ride Sync Sector — Batch 13 Forensic Hardening (Export-Only)
-- Reference: INT-FORENSIC-CORIDE-2026-12-07-004 (F4-01b, F4-04, F4-05, F4-06b)
-- Apply AFTER init..b12 migrations via human handover (NEVER live from AI Studio).
-- Preserves 0% neutrality, Append-Only audit immutability, & 100% isolation.
-- ============================================================================

-- 1. F4-04: Paired rider_atomic_id + rider_atomic_seq CHECK constraints & active uniqueness
alter table public.coride_reservations drop constraint if exists coride_res_rider_atomic_pair,
  add constraint coride_res_rider_atomic_pair check (
    (rider_atomic_id is null and rider_atomic_seq is null)
    or (rider_atomic_id is not null and btrim(rider_atomic_id) <> '' and char_length(btrim(rider_atomic_id)) <= 128 and rider_atomic_seq is not null and rider_atomic_seq >= 1)
  );
alter table public.coride_scheduled_pool drop constraint if exists coride_pool_rider_atomic_pair,
  add constraint coride_pool_rider_atomic_pair check (
    (rider_atomic_id is null and rider_atomic_seq is null)
    or (rider_atomic_id is not null and btrim(rider_atomic_id) <> '' and char_length(btrim(rider_atomic_id)) <= 128 and rider_atomic_seq is not null and rider_atomic_seq >= 1)
  );
create unique index if not exists idx_coride_res_active_atomic_ref
  on public.coride_reservations (rider_atomic_id, rider_atomic_seq)
  where rider_atomic_id is not null and rider_atomic_seq is not null and commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP');

-- 2. F4-05: Prevent concurrent cross-trip active reservations for the same passenger (0% neutral)
create unique index if not exists idx_coride_res_single_active_passenger
  on public.coride_reservations (passenger_id)
  where commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP');

-- 3. F4-01b + F4-04 + F4-05 + F4-06b: Harden public.coride_reserve_seat_atomic
create or replace function public.coride_reserve_seat_atomic(
  p_trip_id uuid, p_passenger_id uuid, p_seats_requested integer, p_consent_snapshot jsonb, p_idempotency_key text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_captain_id uuid; v_consent_ts timestamptz; v_key text; v_first_cap uuid; v_second_cap uuid;
  v_existing public.coride_reservations%rowtype; v_trip public.coride_trips%rowtype;
  v_cap_state public.coride_captain_states%rowtype; v_passenger_cap public.coride_captain_states%rowtype;
  v_new_res public.coride_reservations%rowtype; v_is_blocked boolean; v_has_active boolean;
  v_has_other_trip boolean; v_has_dup_atomic boolean;
  v_has_atomic_id boolean; v_has_atomic_seq boolean; v_seq_raw text; v_consent_raw text;
  v_atomic_id text; v_atomic_seq integer; v_consent_uuid uuid;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_seats_requested is null or p_seats_requested < 1 or p_seats_requested > 8 then return jsonb_build_object('ok', false, 'code', 'INVALID_SEATS'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;
  v_key := btrim(p_idempotency_key);
  if not public.coride_is_valid_idempotency_key(v_key) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  select * into v_existing from public.coride_reservations where idempotency_key = v_key;
  if found then
    if v_existing.passenger_id <> p_passenger_id or v_existing.trip_id <> p_trip_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_existing.seats_reserved <> p_seats_requested or v_existing.passenger_consent_snapshot is distinct from p_consent_snapshot then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH'); end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'reservation_id', v_existing.id, 'remaining_seats', (select available_passenger_seats from public.coride_trips where id = v_existing.trip_id));
  end if;
  select captain_id into v_captain_id from public.coride_trips where id = p_trip_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_captain_id = p_passenger_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN'); end if;
  -- Canonical ascending UUID FOR UPDATE order on coride_captain_states (closes TOCTOU & 40P01)
  v_first_cap := least(v_captain_id, p_passenger_id);
  v_second_cap := greatest(v_captain_id, p_passenger_id);
  perform 1 from public.coride_captain_states where captain_id = v_first_cap for update;
  perform 1 from public.coride_captain_states where captain_id = v_second_cap for update;
  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id;
  select * into v_passenger_cap from public.coride_captain_states where captain_id = p_passenger_id;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_trip.captain_id = p_passenger_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN'); end if;
  if v_passenger_cap.captain_id is not null and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('RESERVED', 'ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then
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
  select exists (select 1 from public.user_blocks b where (b.blocker_id = v_trip.captain_id and b.blocked_id = p_passenger_id) or (b.blocker_id = p_passenger_id and b.blocked_id = v_trip.captain_id)) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR'); end if;
  if p_consent_snapshot is null or jsonb_typeof(p_consent_snapshot) <> 'object' then return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT'); end if;
  if public.coride_jsonb_has_forbidden_pricing_key(p_consent_snapshot, 0) then return jsonb_build_object('ok', false, 'code', 'FORBIDDEN_CLIENT_PRICING_FIELD'); end if;
  if p_consent_snapshot->'explicitlyConsented' is distinct from 'true'::jsonb
     or nullif(btrim(coalesce(p_consent_snapshot->>'agreementVersion', '')), '') is null
     or coalesce(p_consent_snapshot->>'consentRecordedAt', '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$'
     or jsonb_typeof(p_consent_snapshot->'baseFareBeforeDiscount') <> 'number' or (p_consent_snapshot->>'baseFareBeforeDiscount')::numeric < 0
     or btrim(coalesce(p_consent_snapshot->>'passengerId', '')) <> p_passenger_id::text
     or btrim(coalesce(p_consent_snapshot->>'tripId', '')) <> p_trip_id::text then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT');
  end if;
  begin v_consent_ts := (p_consent_snapshot->>'consentRecordedAt')::timestamptz; exception when others then return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT'); end;
  -- F4-04: Safe paired riderAtomicId + riderAtomicSeq + adExchangeConsentId validation (zero 22P02/22003 crash)
  v_has_atomic_id := (p_consent_snapshot ? 'riderAtomicId') and p_consent_snapshot->'riderAtomicId' <> 'null'::jsonb;
  v_has_atomic_seq := (p_consent_snapshot ? 'riderAtomicSeq') and p_consent_snapshot->'riderAtomicSeq' <> 'null'::jsonb;
  if v_has_atomic_id <> v_has_atomic_seq then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end if;
  if v_has_atomic_id then
    if jsonb_typeof(p_consent_snapshot->'riderAtomicId') <> 'string' or jsonb_typeof(p_consent_snapshot->'riderAtomicSeq') <> 'number' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF');
    end if;
    v_atomic_id := nullif(btrim(p_consent_snapshot->>'riderAtomicId'), '');
    v_seq_raw := btrim(p_consent_snapshot->>'riderAtomicSeq');
    if v_atomic_id is null or char_length(v_atomic_id) > 128 or v_seq_raw !~ '^[1-9][0-9]{0,8}$' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF');
    end if;
    v_atomic_seq := v_seq_raw::integer;
  end if;
  if (p_consent_snapshot ? 'adExchangeConsentId') and p_consent_snapshot->'adExchangeConsentId' <> 'null'::jsonb then
    if jsonb_typeof(p_consent_snapshot->'adExchangeConsentId') <> 'string' then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end if;
    v_consent_raw := btrim(p_consent_snapshot->>'adExchangeConsentId');
    begin v_consent_uuid := v_consent_raw::uuid; exception when others then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end;
  end if;
  -- F4-05: Serialize passenger cross-trip commitment checks (0% neutral reason)
  perform pg_advisory_xact_lock(hashtextextended(p_passenger_id::text, 6));
  select exists (select 1 from public.coride_reservations r where r.trip_id = p_trip_id and r.passenger_id = p_passenger_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_active;
  if v_has_active then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_RESERVATION'); end if;
  select exists (select 1 from public.coride_reservations r where r.passenger_id = p_passenger_id and r.trip_id <> p_trip_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_other_trip;
  if v_has_other_trip then return jsonb_build_object('ok', false, 'code', 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION', 'penalty_amount', 0); end if;
  if v_atomic_id is not null then
    select exists (select 1 from public.coride_reservations r where r.rider_atomic_id = v_atomic_id and r.rider_atomic_seq = v_atomic_seq and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_dup_atomic;
    if v_has_dup_atomic then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_RIDER_ATOMIC_REF'); end if;
  end if;
  if v_trip.available_passenger_seats < p_seats_requested then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS'); end if;
  update public.coride_trips set available_passenger_seats = available_passenger_seats - p_seats_requested, updated_at = now() where id = p_trip_id;
  update public.coride_captain_states set vehicle_state = 'RESERVED', active_trip_id = p_trip_id, updated_at = now() where captain_id = v_trip.captain_id and vehicle_state = 'AVAILABLE';
  insert into public.coride_reservations (
    trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot,
    idempotency_key, rider_atomic_id, rider_atomic_seq, ad_exchange_consent_id
  ) values (
    p_trip_id, p_passenger_id, p_seats_requested, 'RESERVED', p_consent_snapshot,
    v_key, v_atomic_id, v_atomic_seq, v_consent_uuid
  ) returning * into v_new_res;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_passenger_id, 'RESERVE_SEAT_ATOMIC', 'coride_reservation', v_new_res.id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'seats_reserved', p_seats_requested, 'remaining_seats', v_trip.available_passenger_seats - p_seats_requested));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_new_res.id, 'remaining_seats', v_trip.available_passenger_seats - p_seats_requested);
end;
$$;

-- 4. F4-01b + F4-05 + F4-06b: Harden public.coride_manual_join_atomic
create or replace function public.coride_manual_join_atomic(
  p_trip_id uuid, p_captain_id uuid, p_passenger_id uuid, p_passenger_request_id text,
  p_measured_distance_meters double precision, p_direction_aligned boolean,
  p_both_consented_and_acked boolean, p_idempotency_key text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_key text; v_first_cap uuid; v_second_cap uuid;
  v_cap_state public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_passenger_cap public.coride_captain_states%rowtype; v_is_blocked boolean; v_has_dup boolean;
  v_has_other_trip boolean; v_existing public.coride_audit_events%rowtype; v_res_idem_conflict boolean;
  v_res_id uuid; v_audit_id uuid; v_remaining integer;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER', 'platform_imposed_discount_percent', 0); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY', 'platform_imposed_discount_percent', 0); end if;
  v_key := btrim(p_idempotency_key);
  if not public.coride_is_valid_idempotency_key(v_key) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY', 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_request_id is null or btrim(p_passenger_request_id) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_REQUEST_ID', 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id is null then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_ID', 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN', 'platform_imposed_discount_percent', 0); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  perform pg_advisory_xact_lock(hashtextextended(v_key, 2));
  select a.* into v_existing from public.coride_audit_events a
  where a.action_type = 'MANUAL_SHORT_TRIP_JOIN_150M' and a.outcome = 'ACTIVATED' and a.payload->>'idempotency_key' = v_key limit 1;
  if found then
    if v_existing.actor_id is distinct from p_captain_id or v_existing.entity_id is distinct from p_trip_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'platform_imposed_discount_percent', 0);
    end if;
    if coalesce(v_existing.payload->>'passenger_id', '') <> p_passenger_id::text or coalesce(v_existing.payload->>'passenger_request_id', '') <> p_passenger_request_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH', 'platform_imposed_discount_percent', 0);
    end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'audit_event_id', v_existing.id, 'reservation_id', v_existing.payload->>'reservation_id',
      'remaining_seats', (select available_passenger_seats from public.coride_trips where id = p_trip_id), 'platform_imposed_discount_percent', 0);
  end if;
  select exists (select 1 from public.coride_reservations r where r.idempotency_key = v_key) into v_res_idem_conflict;
  if v_res_idem_conflict then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'platform_imposed_discount_percent', 0); end if;
  -- Canonical ascending UUID FOR UPDATE order on coride_captain_states
  v_first_cap := least(p_captain_id, p_passenger_id);
  v_second_cap := greatest(p_captain_id, p_passenger_id);
  perform 1 from public.coride_captain_states where captain_id = v_first_cap for update;
  perform 1 from public.coride_captain_states where captain_id = v_second_cap for update;
  select * into v_cap_state from public.coride_captain_states where captain_id = p_captain_id;
  select * into v_passenger_cap from public.coride_captain_states where captain_id = p_passenger_id;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND', 'platform_imposed_discount_percent', 0); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN', 'platform_imposed_discount_percent', 0); end if;
  if v_trip.status <> 'ACTIVE' or v_trip.is_private_offplatform or v_cap_state.captain_id is null or v_cap_state.is_private_offplatform or v_cap_state.vehicle_state in ('OFFLINE_PRIVATE_TRIP', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'MASTER_TRIP_NOT_ACTIVE', 'platform_imposed_discount_percent', 0);
  end if;
  if v_trip.available_passenger_seats < 1 then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS', 'platform_imposed_discount_percent', 0); end if;
  if v_passenger_cap.captain_id is not null and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('RESERVED', 'ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'PASSENGER_IS_ACTIVE_CAPTAIN', 'platform_imposed_discount_percent', 0);
  end if;
  select exists (select 1 from public.user_blocks b where (b.blocker_id = p_captain_id and b.blocked_id = p_passenger_id) or (b.blocker_id = p_passenger_id and b.blocked_id = p_captain_id)) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR', 'platform_imposed_discount_percent', 0); end if;
  if p_measured_distance_meters is null or p_measured_distance_meters < 0 or p_measured_distance_meters > 150 then return jsonb_build_object('ok', false, 'code', 'OUTSIDE_150M_CORRIDOR', 'platform_imposed_discount_percent', 0); end if;
  if p_direction_aligned is not true then return jsonb_build_object('ok', false, 'code', 'DIRECTION_NOT_ALIGNED', 'platform_imposed_discount_percent', 0); end if;
  if p_both_consented_and_acked is not true then return jsonb_build_object('ok', false, 'code', 'BOTH_CONSENT_AND_ACK_REQUIRED', 'platform_imposed_discount_percent', 0); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_passenger_id::text, 6));
  select exists (select 1 from public.coride_reservations r where r.trip_id = p_trip_id and r.passenger_id = p_passenger_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_dup;
  if v_has_dup then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_RESERVATION', 'platform_imposed_discount_percent', 0); end if;
  select exists (select 1 from public.coride_reservations r where r.passenger_id = p_passenger_id and r.trip_id <> p_trip_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_other_trip;
  if v_has_other_trip then return jsonb_build_object('ok', false, 'code', 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION', 'platform_imposed_discount_percent', 0, 'penalty_amount', 0); end if;
  update public.coride_trips set available_passenger_seats = available_passenger_seats - 1, updated_at = now() where id = p_trip_id returning available_passenger_seats into v_remaining;
  insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key)
  values (
    p_trip_id, p_passenger_id, 1, 'RESERVED',
    jsonb_build_object('explicitlyConsented', true, 'agreementVersion', coalesce(v_trip.pricing_snapshot->>'agreementVersion', 'manual-join-150m'),
      'consentRecordedAt', now(), 'baseFareBeforeDiscount', coalesce((v_trip.pricing_snapshot->>'minimumFare')::numeric, 0),
      'passengerId', p_passenger_id::text, 'tripId', p_trip_id::text, 'passengerRequestId', p_passenger_request_id, 'manualShortTripJoin150m', true),
    v_key
  ) returning id into v_res_id;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'MANUAL_SHORT_TRIP_JOIN_150M', 'coride_trip', p_trip_id, 'ACTIVATED',
    jsonb_build_object('reservation_id', v_res_id, 'remaining_seats', v_remaining, 'passenger_id', p_passenger_id,
      'passenger_request_id', p_passenger_request_id, 'measured_distance_meters', p_measured_distance_meters,
      'idempotency_key', v_key, 'platform_imposed_discount_percent', 0))
  returning id into v_audit_id;
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_res_id, 'remaining_seats', v_remaining, 'audit_event_id', v_audit_id, 'platform_imposed_discount_percent', 0);
end;
$$;

-- 5. F4-01d + F4-04 + F4-06b: Upgrade coride_enqueue_scheduled_pool_atomic with optional atomic refs & regex check
drop function if exists public.coride_enqueue_scheduled_pool_atomic(uuid, timestamptz, double precision, double precision, double precision, double precision, text, text, integer, text);
create or replace function public.coride_enqueue_scheduled_pool_atomic(
  p_requester_id uuid, p_desired_departure_at timestamptz,
  p_origin_lat double precision, p_origin_lng double precision,
  p_destination_lat double precision, p_destination_lng double precision,
  p_origin_h3 text, p_destination_h3 text, p_requested_seats integer, p_idempotency_key text,
  p_rider_atomic_id text default null, p_rider_atomic_seq integer default null, p_ad_exchange_consent_id uuid default null
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_key text; v_atomic_id text; v_existing public.coride_scheduled_pool%rowtype; v_row public.coride_scheduled_pool%rowtype;
  v_dlat double precision; v_dlng double precision; v_a double precision; v_dist_m double precision; v_has_active_dup boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;
  v_key := btrim(p_idempotency_key);
  if not public.coride_is_valid_idempotency_key(v_key) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY'); end if;
  if p_requested_seats is null or p_requested_seats < 1 or p_requested_seats > 8 then return jsonb_build_object('ok', false, 'code', 'INVALID_SEATS_REQUESTED'); end if;
  v_atomic_id := nullif(btrim(coalesce(p_rider_atomic_id, '')), '');
  if (v_atomic_id is null) <> (p_rider_atomic_seq is null) then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end if;
  if v_atomic_id is not null and (char_length(v_atomic_id) > 128 or p_rider_atomic_seq < 1) then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end if;
  perform pg_advisory_xact_lock(hashtextextended(v_key, 3));
  select * into v_existing from public.coride_scheduled_pool where idempotency_key = v_key;
  if found then
    if v_existing.requester_id <> p_requester_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_existing.desired_departure_at <> p_desired_departure_at or v_existing.requested_seats <> p_requested_seats
       or v_existing.origin_h3 <> btrim(p_origin_h3) or v_existing.destination_h3 <> btrim(p_destination_h3)
       or v_existing.rider_atomic_id is distinct from v_atomic_id or v_existing.rider_atomic_seq is distinct from p_rider_atomic_seq then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
    end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_existing.id, 'pool_status', v_existing.pool_status);
  end if;
  if p_desired_departure_at is null or p_desired_departure_at < now() + interval '6 hours' or p_desired_departure_at > now() + interval '72 hours' then
    return jsonb_build_object('ok', false, 'code', 'OUTSIDE_SCHEDULED_WINDOW_6_72H');
  end if;
  if p_origin_lat not between -90 and 90 or p_origin_lng not between -180 and 180 or p_destination_lat not between -90 and 90 or p_destination_lng not between -180 and 180
     or nullif(btrim(coalesce(p_origin_h3, '')), '') is null or nullif(btrim(coalesce(p_destination_h3, '')), '') is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COORDINATES_OR_H3');
  end if;
  v_dlat := radians(p_destination_lat - p_origin_lat); v_dlng := radians(p_destination_lng - p_origin_lng);
  v_a := power(sin(v_dlat / 2.0), 2) + cos(radians(p_origin_lat)) * cos(radians(p_destination_lat)) * power(sin(v_dlng / 2.0), 2);
  v_dist_m := 6371000.0 * 2.0 * asin(least(1.0, sqrt(greatest(0.0, v_a))));
  if v_dist_m < 100.0 then return jsonb_build_object('ok', false, 'code', 'ORIGIN_DESTINATION_TOO_CLOSE'); end if;
  perform pg_advisory_xact_lock(hashtextextended(p_requester_id::text || ':' || p_desired_departure_at::text, 31));
  select exists (select 1 from public.coride_scheduled_pool sp where sp.requester_id = p_requester_id and sp.desired_departure_at = p_desired_departure_at and sp.pool_status in ('POOLED', 'RIDER_CONFIRM_WINDOW', 'CAPTAIN_LOCK_WINDOW', 'CONFIRMED')) into v_has_active_dup;
  if v_has_active_dup then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_SCHEDULED_REQUEST'); end if;
  insert into public.coride_scheduled_pool (
    requester_id, desired_departure_at, expires_at, next_transition_at, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, requested_seats, pool_status, idempotency_key, rider_atomic_id, rider_atomic_seq, ad_exchange_consent_id
  ) values (
    p_requester_id, p_desired_departure_at, p_desired_departure_at, p_desired_departure_at - interval '90 minutes',
    p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng, btrim(p_origin_h3), btrim(p_destination_h3),
    p_requested_seats, 'POOLED', v_key, v_atomic_id, p_rider_atomic_seq, p_ad_exchange_consent_id
  ) returning * into v_row;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_requester_id, 'ENQUEUE_SCHEDULED_POOL_ATOMIC', 'coride_scheduled_pool', v_row.id, 'POOLED',
    jsonb_build_object('desired_departure_at', v_row.desired_departure_at, 'requested_seats', p_requested_seats, 'subject_to_72h_purge', true));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', v_row.pool_status);
end;
$$;

revoke all on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) to service_role;
revoke all on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) to service_role;
revoke all on function public.coride_enqueue_scheduled_pool_atomic(uuid, timestamptz, double precision, double precision, double precision, double precision, text, text, integer, text, text, integer, uuid) from public, anon, authenticated;
grant execute on function public.coride_enqueue_scheduled_pool_atomic(uuid, timestamptz, double precision, double precision, double precision, double precision, text, text, integer, text, text, integer, uuid) to service_role;
