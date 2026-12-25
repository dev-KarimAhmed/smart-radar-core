-- ============================================================================
-- Co-Ride Sync Sector — Batch 9 Phase 2 Forensic Hardening (Export-Only)
-- Reference: CMD-HARDENING-PHASE2-02 (INT-FORENSIC-CORIDE-2026-12-06-002: F2-02, F2-04, F2-05)
-- Apply AFTER init..b8 migrations via human handover (NEVER live from AI Studio).
-- ============================================================================

-- 1. F2-02 (SQL): Recursive, case/separator-insensitive forbidden client pricing/restriction key scanner (Fail-Closed depth > 8)
create or replace function public.coride_jsonb_has_forbidden_pricing_key(
  p_val jsonb,
  p_depth integer default 0
) returns boolean language plpgsql immutable set search_path = public as $$
declare
  v_key text;
  v_norm text;
  v_child jsonb;
begin
  if p_depth > 8 then return true; end if;
  if p_val is null then return false; end if;
  if jsonb_typeof(p_val) = 'object' then
    for v_key, v_child in select key, value from jsonb_each(p_val) loop
      v_norm := regexp_replace(lower(v_key), '[_-]', '', 'g');
      if v_key in ('__proto__', 'prototype', 'constructor')
         or v_norm = any(array[
           'discountpercent', 'optionalsharediscountpercent', 'platformimposeddiscountpercent',
           'platformimposedpenaltyamount', 'perkmrate', 'perminuterate', 'minimumfare',
           'shorttripmaxmeters', 'pricingsnapshot', 'finalfare', 'platformcommission',
           'commissionpercent', 'platformfee', 'disputefee', 'penaltyamount',
           'userrestrictionflag', 'shadowbanflag', 'proto', 'prototype', 'constructor'
         ]) then
        return true;
      end if;
      if public.coride_jsonb_has_forbidden_pricing_key(v_child, p_depth + 1) then
        return true;
      end if;
    end loop;
  elsif jsonb_typeof(p_val) = 'array' then
    for v_child in select value from jsonb_array_elements(p_val) loop
      if public.coride_jsonb_has_forbidden_pricing_key(v_child, p_depth + 1) then
        return true;
      end if;
    end loop;
  end if;
  return false;
end;
$$;

-- 2. F2-04 + F2-05 (SQL): Separate MISSING_PASSENGER_ID and prevent cross-table 23505 idempotency crash in coride_manual_join_atomic
create or replace function public.coride_manual_join_atomic(
  p_trip_id uuid, p_captain_id uuid, p_passenger_id uuid, p_passenger_request_id text,
  p_measured_distance_meters double precision, p_direction_aligned boolean,
  p_both_consented_and_acked boolean, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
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

  -- Lock namespace 0 first (shared with coride_reserve_seat_atomic), then namespace 2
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
    return jsonb_build_object(
      'ok', true, 'idempotent_replay', true, 'audit_event_id', v_existing.id,
      'reservation_id', v_existing.payload->>'reservation_id',
      'remaining_seats', (select available_passenger_seats from public.coride_trips where id = p_trip_id),
      'platform_imposed_discount_percent', 0
    );
  end if;

  select exists (
    select 1 from public.coride_reservations r where r.idempotency_key = p_idempotency_key
  ) into v_res_idem_conflict;
  if v_res_idem_conflict then
    return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'platform_imposed_discount_percent', 0);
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
  if v_trip.available_passenger_seats < 1 then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS', 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN', 'platform_imposed_discount_percent', 0); end if;

  select * into v_passenger_cap from public.coride_captain_states where captain_id = p_passenger_id;
  if found and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'PASSENGER_IS_ACTIVE_CAPTAIN', 'platform_imposed_discount_percent', 0);
  end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_captain_id and b.blocked_id = p_passenger_id)
       or (b.blocker_id = p_passenger_id and b.blocked_id = p_captain_id)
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

  update public.coride_trips
  set available_passenger_seats = available_passenger_seats - 1, updated_at = now()
  where id = p_trip_id returning available_passenger_seats into v_remaining;

  insert into public.coride_reservations (
    trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key
  ) values (
    p_trip_id, p_passenger_id, 1, 'RESERVED',
    jsonb_build_object(
      'explicitlyConsented', true, 'agreementVersion', coalesce(v_trip.pricing_snapshot->>'agreementVersion', 'manual-join-150m'),
      'consentRecordedAt', now(), 'baseFareBeforeDiscount', coalesce((v_trip.pricing_snapshot->>'minimumFare')::numeric, 0),
      'passengerId', p_passenger_id::text, 'tripId', p_trip_id::text, 'passengerRequestId', p_passenger_request_id, 'manualShortTripJoin150m', true
    ),
    p_idempotency_key
  ) returning id into v_res_id;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_captain_id, 'MANUAL_SHORT_TRIP_JOIN_150M', 'coride_trip', p_trip_id, 'ACTIVATED',
    jsonb_build_object(
      'reservation_id', v_res_id, 'remaining_seats', v_remaining,
      'passenger_id', p_passenger_id, 'passenger_request_id', p_passenger_request_id,
      'measured_distance_meters', p_measured_distance_meters,
      'idempotency_key', p_idempotency_key, 'platform_imposed_discount_percent', 0
    )
  ) returning id into v_audit_id;
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_res_id, 'remaining_seats', v_remaining, 'audit_event_id', v_audit_id, 'platform_imposed_discount_percent', 0);
end;
$$;

-- 3. F2-02 (SQL): Wire recursive case/separator-insensitive forbidden key scanner into coride_reserve_seat_atomic
create or replace function public.coride_reserve_seat_atomic(
  p_trip_id uuid, p_passenger_id uuid, p_seats_requested integer,
  p_consent_snapshot jsonb, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_captain_id uuid; v_consent_ts timestamptz;
  v_existing public.coride_reservations%rowtype; v_trip public.coride_trips%rowtype;
  v_cap_state public.coride_captain_states%rowtype; v_passenger_cap public.coride_captain_states%rowtype;
  v_new_res public.coride_reservations%rowtype; v_is_blocked boolean; v_has_active boolean;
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
  if found and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then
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
  if public.coride_jsonb_has_forbidden_pricing_key(p_consent_snapshot, 0) then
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
  begin v_consent_ts := (p_consent_snapshot->>'consentRecordedAt')::timestamptz; exception when others then return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT'); end;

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

  insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key)
  values (p_trip_id, p_passenger_id, p_seats_requested, 'RESERVED', p_consent_snapshot, p_idempotency_key)
  returning * into v_new_res;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_passenger_id, 'RESERVE_SEAT_ATOMIC', 'coride_reservation', v_new_res.id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'seats_reserved', p_seats_requested, 'remaining_seats', v_trip.available_passenger_seats - p_seats_requested));

  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_new_res.id, 'remaining_seats', v_trip.available_passenger_seats - p_seats_requested);
end;
$$;

revoke all on function public.coride_jsonb_has_forbidden_pricing_key(jsonb, integer) from public, anon, authenticated;
grant execute on function public.coride_jsonb_has_forbidden_pricing_key(jsonb, integer) to service_role;
revoke all on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) to service_role;
revoke all on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) to service_role;
