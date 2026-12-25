-- ============================================================================
-- Co-Ride Sync Sector — Batch 16 Manual Short-Trip Join (150m) Hardening (Export-Only)
-- Reference: CMD-HARDENING-P13-MANUAL-JOIN-09 (INT-FORENSIC-CORIDE-2026-12-08-008-P13: M7-A, M7-B, M7-D)
-- Apply AFTER init..b15_spatial migrations via human handover (NEVER live from AI Studio).
-- Preserves 8-arg coride_manual_join_atomic backward compatibility AND adds 12-arg
-- coride_manual_join_with_location_atomic recording explicit time + location (lat/lng/H3),
-- master route reference check, H3 corridor membership, auto_sync_allowed=false, and 0% discount.
-- ============================================================================

-- 1. M7-B + M7-D: Upgrade 8-arg public.coride_manual_join_atomic (preserves legacy signature)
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
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  v_key := btrim(p_idempotency_key);
  if not public.coride_is_valid_idempotency_key(v_key) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_request_id is null or btrim(p_passenger_request_id) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_REQUEST_ID', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id is null then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_ID', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;

  perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  perform pg_advisory_xact_lock(hashtextextended(v_key, 2));
  select a.* into v_existing from public.coride_audit_events a
  where a.action_type = 'MANUAL_SHORT_TRIP_JOIN_150M' and a.outcome = 'ACTIVATED' and a.payload->>'idempotency_key' = v_key limit 1;
  if found then
    if v_existing.actor_id is distinct from p_captain_id or v_existing.entity_id is distinct from p_trip_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
    end if;
    if coalesce(v_existing.payload->>'passenger_id', '') <> p_passenger_id::text or coalesce(v_existing.payload->>'passenger_request_id', '') <> p_passenger_request_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
    end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'audit_event_id', v_existing.id, 'reservation_id', v_existing.payload->>'reservation_id',
      'remaining_seats', (select available_passenger_seats from public.coride_trips where id = p_trip_id), 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  select exists (select 1 from public.coride_reservations r where r.idempotency_key = v_key) into v_res_idem_conflict;
  if v_res_idem_conflict then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;

  v_first_cap := least(p_captain_id, p_passenger_id);
  v_second_cap := greatest(p_captain_id, p_passenger_id);
  perform 1 from public.coride_captain_states where captain_id = v_first_cap for update;
  perform 1 from public.coride_captain_states where captain_id = v_second_cap for update;
  select * into v_cap_state from public.coride_captain_states where captain_id = p_captain_id;
  select * into v_passenger_cap from public.coride_captain_states where captain_id = p_passenger_id;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if v_trip.status <> 'ACTIVE' or v_trip.is_private_offplatform or v_cap_state.captain_id is null or v_cap_state.is_private_offplatform or v_cap_state.vehicle_state in ('OFFLINE_PRIVATE_TRIP', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'MASTER_TRIP_NOT_ACTIVE', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  if nullif(btrim(coalesce(v_trip.route_polyline, '')), '') is null or coalesce(cardinality(v_trip.corridor_h3_cells), 0) = 0 then
    return jsonb_build_object('ok', false, 'code', 'MISSING_MASTER_ROUTE_REF', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  if v_trip.available_passenger_seats < 1 then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if v_passenger_cap.captain_id is not null and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('RESERVED', 'ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'PASSENGER_IS_ACTIVE_CAPTAIN', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  select exists (select 1 from public.user_blocks b where (b.blocker_id = p_captain_id and b.blocked_id = p_passenger_id) or (b.blocker_id = p_passenger_id and b.blocked_id = p_captain_id)) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_measured_distance_meters is null or p_measured_distance_meters < 0 or p_measured_distance_meters > 150 then return jsonb_build_object('ok', false, 'code', 'OUTSIDE_150M_CORRIDOR', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_direction_aligned is not true then return jsonb_build_object('ok', false, 'code', 'DIRECTION_NOT_ALIGNED', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_both_consented_and_acked is not true then return jsonb_build_object('ok', false, 'code', 'BOTH_CONSENT_AND_ACK_REQUIRED', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_passenger_id::text, 6));
  select exists (select 1 from public.coride_reservations r where r.trip_id = p_trip_id and r.passenger_id = p_passenger_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_dup;
  if v_has_dup then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_RESERVATION', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  select exists (select 1 from public.coride_reservations r where r.passenger_id = p_passenger_id and r.trip_id <> p_trip_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_other_trip;
  if v_has_other_trip then return jsonb_build_object('ok', false, 'code', 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0, 'penalty_amount', 0); end if;

  update public.coride_trips set available_passenger_seats = available_passenger_seats - 1, updated_at = now() where id = p_trip_id returning available_passenger_seats into v_remaining;
  insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key)
  values (
    p_trip_id, p_passenger_id, 1, 'RESERVED',
    jsonb_build_object('explicitlyConsented', true, 'captainAcknowledgmentRecorded', true, 'autoSyncAllowed', false,
      'agreementVersion', coalesce(v_trip.pricing_snapshot->>'agreementVersion', 'manual-join-150m'),
      'consentRecordedAt', now(), 'baseFareBeforeDiscount', coalesce((v_trip.pricing_snapshot->>'minimumFare')::numeric, 0),
      'passengerId', p_passenger_id::text, 'tripId', p_trip_id::text, 'passengerRequestId', p_passenger_request_id, 'manualShortTripJoin150m', true),
    v_key
  ) returning id into v_res_id;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'MANUAL_SHORT_TRIP_JOIN_150M', 'coride_trip', p_trip_id, 'ACTIVATED',
    jsonb_build_object('reservation_id', v_res_id, 'remaining_seats', v_remaining, 'passenger_id', p_passenger_id,
      'passenger_request_id', p_passenger_request_id, 'measured_distance_meters', p_measured_distance_meters,
      'idempotency_key', v_key, 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0))
  returning id into v_audit_id;
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_res_id, 'remaining_seats', v_remaining, 'audit_event_id', v_audit_id, 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
end;
$$;

-- 2. M7-A + M7-B + M7-D: 12-arg authoritative RPC recording explicit time + location (lat/lng/H3) & corridor H3 membership
create or replace function public.coride_manual_join_with_location_atomic(
  p_trip_id uuid, p_captain_id uuid, p_passenger_id uuid, p_passenger_request_id text,
  p_passenger_lat double precision, p_passenger_lng double precision, p_passenger_h3 text,
  p_measured_distance_meters double precision, p_direction_aligned boolean,
  p_both_consented_and_acked boolean, p_activated_at timestamptz, p_idempotency_key text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_key text; v_h3 text; v_first_cap uuid; v_second_cap uuid;
  v_cap_state public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_passenger_cap public.coride_captain_states%rowtype; v_is_blocked boolean; v_has_dup boolean;
  v_has_other_trip boolean; v_existing public.coride_audit_events%rowtype; v_res_idem_conflict boolean;
  v_res_id uuid; v_audit_id uuid; v_remaining integer;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  v_key := btrim(p_idempotency_key);
  if not public.coride_is_valid_idempotency_key(v_key) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_request_id is null or btrim(p_passenger_request_id) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_REQUEST_ID', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id is null then return jsonb_build_object('ok', false, 'code', 'MISSING_PASSENGER_ID', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_passenger_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_activated_at is null then return jsonb_build_object('ok', false, 'code', 'MISSING_ACTIVATED_AT', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  v_h3 := nullif(btrim(coalesce(p_passenger_h3, '')), '');
  if p_passenger_lat is null or p_passenger_lng is null or p_passenger_lat not between -90 and 90 or p_passenger_lng not between -180 and 180 or v_h3 is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COORDINATES', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_key, 0));
  perform pg_advisory_xact_lock(hashtextextended(v_key, 2));
  select a.* into v_existing from public.coride_audit_events a
  where a.action_type = 'MANUAL_SHORT_TRIP_JOIN_150M' and a.outcome = 'ACTIVATED' and a.payload->>'idempotency_key' = v_key limit 1;
  if found then
    if v_existing.actor_id is distinct from p_captain_id or v_existing.entity_id is distinct from p_trip_id then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
    end if;
    if coalesce(v_existing.payload->>'passenger_id', '') <> p_passenger_id::text
       or coalesce(v_existing.payload->>'passenger_request_id', '') <> p_passenger_request_id
       or coalesce(v_existing.payload->>'passenger_h3', '') <> v_h3 then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
    end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'audit_event_id', v_existing.id, 'reservation_id', v_existing.payload->>'reservation_id',
      'remaining_seats', (select available_passenger_seats from public.coride_trips where id = p_trip_id),
      'passenger_h3', v_h3, 'activated_at', v_existing.payload->>'activated_at', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  select exists (select 1 from public.coride_reservations r where r.idempotency_key = v_key) into v_res_idem_conflict;
  if v_res_idem_conflict then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;

  v_first_cap := least(p_captain_id, p_passenger_id);
  v_second_cap := greatest(p_captain_id, p_passenger_id);
  perform 1 from public.coride_captain_states where captain_id = v_first_cap for update;
  perform 1 from public.coride_captain_states where captain_id = v_second_cap for update;
  select * into v_cap_state from public.coride_captain_states where captain_id = p_captain_id;
  select * into v_passenger_cap from public.coride_captain_states where captain_id = p_passenger_id;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if v_trip.status <> 'ACTIVE' or v_trip.is_private_offplatform or v_cap_state.captain_id is null or v_cap_state.is_private_offplatform or v_cap_state.vehicle_state in ('OFFLINE_PRIVATE_TRIP', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'MASTER_TRIP_NOT_ACTIVE', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  if nullif(btrim(coalesce(v_trip.route_polyline, '')), '') is null or coalesce(cardinality(v_trip.corridor_h3_cells), 0) = 0 then
    return jsonb_build_object('ok', false, 'code', 'MISSING_MASTER_ROUTE_REF', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  if not (v_h3 = any(v_trip.corridor_h3_cells)) then
    return jsonb_build_object('ok', false, 'code', 'OUTSIDE_CORRIDOR_H3', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  if v_trip.available_passenger_seats < 1 then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if v_passenger_cap.captain_id is not null and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('RESERVED', 'ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then
    return jsonb_build_object('ok', false, 'code', 'PASSENGER_IS_ACTIVE_CAPTAIN', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
  end if;
  select exists (select 1 from public.user_blocks b where (b.blocker_id = p_captain_id and b.blocked_id = p_passenger_id) or (b.blocker_id = p_passenger_id and b.blocked_id = p_captain_id)) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_measured_distance_meters is null or p_measured_distance_meters < 0 or p_measured_distance_meters > 150 then return jsonb_build_object('ok', false, 'code', 'OUTSIDE_150M_CORRIDOR', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_direction_aligned is not true then return jsonb_build_object('ok', false, 'code', 'DIRECTION_NOT_ALIGNED', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  if p_both_consented_and_acked is not true then return jsonb_build_object('ok', false, 'code', 'BOTH_CONSENT_AND_ACK_REQUIRED', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_passenger_id::text, 6));
  select exists (select 1 from public.coride_reservations r where r.trip_id = p_trip_id and r.passenger_id = p_passenger_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_dup;
  if v_has_dup then return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_RESERVATION', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0); end if;
  select exists (select 1 from public.coride_reservations r where r.passenger_id = p_passenger_id and r.trip_id <> p_trip_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_other_trip;
  if v_has_other_trip then return jsonb_build_object('ok', false, 'code', 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION', 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0, 'penalty_amount', 0); end if;

  update public.coride_trips set available_passenger_seats = available_passenger_seats - 1, updated_at = now() where id = p_trip_id returning available_passenger_seats into v_remaining;
  insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key)
  values (
    p_trip_id, p_passenger_id, 1, 'RESERVED',
    jsonb_build_object('explicitlyConsented', true, 'captainAcknowledgmentRecorded', true, 'autoSyncAllowed', false,
      'agreementVersion', coalesce(v_trip.pricing_snapshot->>'agreementVersion', 'manual-join-150m'),
      'consentRecordedAt', p_activated_at, 'activatedAt', p_activated_at,
      'passengerLat', p_passenger_lat, 'passengerLng', p_passenger_lng, 'passengerH3', v_h3,
      'baseFareBeforeDiscount', coalesce((v_trip.pricing_snapshot->>'minimumFare')::numeric, 0),
      'passengerId', p_passenger_id::text, 'tripId', p_trip_id::text, 'passengerRequestId', p_passenger_request_id, 'manualShortTripJoin150m', true),
    v_key
  ) returning id into v_res_id;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'MANUAL_SHORT_TRIP_JOIN_150M', 'coride_trip', p_trip_id, 'ACTIVATED',
    jsonb_build_object('reservation_id', v_res_id, 'remaining_seats', v_remaining, 'passenger_id', p_passenger_id,
      'passenger_request_id', p_passenger_request_id, 'passenger_lat', p_passenger_lat, 'passenger_lng', p_passenger_lng,
      'passenger_h3', v_h3, 'activated_at', p_activated_at, 'measured_distance_meters', p_measured_distance_meters,
      'idempotency_key', v_key, 'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0))
  returning id into v_audit_id;
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_res_id, 'remaining_seats', v_remaining,
    'audit_event_id', v_audit_id, 'passenger_h3', v_h3, 'activated_at', p_activated_at,
    'auto_sync_allowed', false, 'platform_imposed_discount_percent', 0);
end;
$$;

revoke all on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text) to service_role;
revoke all on function public.coride_manual_join_with_location_atomic(uuid, uuid, uuid, text, double precision, double precision, text, double precision, boolean, boolean, timestamptz, text) from public, anon, authenticated;
grant execute on function public.coride_manual_join_with_location_atomic(uuid, uuid, uuid, text, double precision, double precision, text, double precision, boolean, boolean, timestamptz, text) to service_role;
