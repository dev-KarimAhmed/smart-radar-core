-- ============================================================================
-- Co-Ride Sync Sector — Batch 21 Arterial Remediation & Overload Purge (Export-Only)
-- Reference: CMD-ARTERIAL-REMEDIATION-B21-16
-- Apply AFTER init..b20_spatial_purge_owner via human handover (NEVER live from AI Studio).
-- Fixes: (1) Drop 4 legacy SQL overloads (zero PGRST203/bypass risk),
--        (2) coride_release_seat_atomic forbids COMPLETED & restricts NO_SHOW to captain,
--        (3) coride_resolve_shared_discount_percent enforces 2nd distinct rider + shared_discount_matrix,
--        (4) coride_lock_scheduled_captain_atomic creates reservation atomically when p_reservation_id IS NULL.
-- ============================================================================

-- 1. Drop all 4 legacy unpatched / ambiguous function overloads
drop function if exists public.coride_upsert_leg_statement_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, integer, integer, numeric, timestamptz, timestamptz);
drop function if exists public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz);
drop function if exists public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean);
drop function if exists public.coride_manual_join_atomic(uuid, uuid, uuid, text, double precision, boolean, boolean, text);

-- 2. Authoritative SQL shared-distance discount resolver (requires 2nd distinct rider + reads shared_discount_matrix)
create or replace function public.coride_resolve_shared_discount_percent(
  p_trip_id uuid, p_passenger_id uuid, p_pricing_snapshot jsonb, p_shared_discount_matrix jsonb,
  p_pickup_order integer, p_shared_distance_meters integer, p_shared_duration_seconds integer,
  p_requested_discount_percent numeric default 0
) returns numeric language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_distinct_riders integer := 0; v_cells jsonb; v_dim integer; v_row_idx integer; v_col_idx integer; v_cell jsonb;
begin
  if coalesce(p_shared_distance_meters, 0) <= 0 and coalesce(p_shared_duration_seconds, 0) <= 0 then return 0; end if;
  select count(distinct participant_id) into v_distinct_riders from (
    select r.passenger_id as participant_id from public.coride_reservations r where r.trip_id = p_trip_id and r.commitment_stage in ('ARRIVED_PICKUP', 'ON_TRIP', 'COMPLETED')
    union select l.passenger_id as participant_id from public.coride_legs l where l.trip_id = p_trip_id
    union select p_passenger_id as participant_id
  ) riders where participant_id is not null;
  -- Sovereign rule: first/solo passenger pays 100% when no second distinct passenger actually shared the trip
  if v_distinct_riders < 2 then return 0; end if;
  v_cells := case when p_shared_discount_matrix is not null and jsonb_typeof(p_shared_discount_matrix->'cells') = 'array' then p_shared_discount_matrix->'cells' else null end;
  if v_cells is not null and jsonb_array_length(v_cells) > 0 then
    v_dim := jsonb_array_length(v_cells);
    v_row_idx := greatest(0, least(coalesce(p_pickup_order, 1) - 1, v_dim - 1));
    v_col_idx := greatest(v_row_idx, least(v_distinct_riders - 1, v_dim - 1));
    v_cell := v_cells->v_row_idx->v_col_idx;
    if v_cell is not null and jsonb_typeof(v_cell) = 'number' then
      return round(greatest(0, least(100, (v_cell #>> '{}')::numeric)), 2);
    end if;
  end if;
  if p_pricing_snapshot is not null and jsonb_typeof(p_pricing_snapshot->'optionalShareDiscountPercent') = 'number' then
    return round(greatest(0, least(100, (p_pricing_snapshot->>'optionalShareDiscountPercent')::numeric)), 2);
  end if;
  return round(greatest(0, least(100, coalesce(p_requested_discount_percent, 0))), 2);
end; $$;

-- 3. Harden coride_dropoff_passenger_atomic with authoritative matrix + 2nd-rider discount enforcement
create or replace function public.coride_dropoff_passenger_atomic(
  p_trip_id uuid, p_reservation_id uuid, p_captain_id uuid,
  p_solo_distance_meters integer, p_shared_distance_meters integer,
  p_solo_duration_seconds integer, p_shared_duration_seconds integer,
  p_applied_discount_percent numeric default 0,
  p_enforce_first_passenger_until_last boolean default true,
  p_completed_at timestamptz default now()
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_owner_id uuid; v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype;
  v_leg public.coride_legs%rowtype; v_rem_on_trip integer; v_pending_unboarded integer; v_first_remains boolean;
  v_calc jsonb; v_done_ts timestamptz; v_agree_ver text; v_available_seats integer; v_effective_discount numeric;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_trip_id is null or p_reservation_id is null or p_captain_id is null then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT'); end if;
  if coalesce(p_solo_distance_meters, -1) < 0 or coalesce(p_shared_distance_meters, -1) < 0 or coalesce(p_solo_duration_seconds, -1) < 0 or coalesce(p_shared_duration_seconds, -1) < 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_METRICS');
  end if;
  if p_applied_discount_percent is null or p_applied_discount_percent < 0 or p_applied_discount_percent > 100 then return jsonb_build_object('ok', false, 'code', 'INVALID_DISCOUNT_PERCENT'); end if;

  select captain_id into v_owner_id from public.coride_trips where id = p_trip_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_owner_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  perform 1 from public.coride_captain_states where captain_id = v_owner_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found or v_res.trip_id <> p_trip_id then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND'); end if;
  select * into v_leg from public.coride_legs where reservation_id = p_reservation_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'ACTIVE_BOARDED_LEG_NOT_FOUND'); end if;

  if v_res.commitment_stage = 'COMPLETED' then
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'leg_id', v_leg.id, 'final_fare_minor', v_leg.final_fare_minor,
      'available_passenger_seats', v_trip.available_passenger_seats, 'other_passengers_ended', false, 'system_consent_gate_enforced', false);
  end if;
  if v_res.commitment_stage <> 'ON_TRIP' then return jsonb_build_object('ok', false, 'code', 'PASSENGER_NOT_ON_TRIP'); end if;

  select count(*) into v_rem_on_trip from public.coride_reservations where trip_id = p_trip_id and id <> p_reservation_id and commitment_stage = 'ON_TRIP';
  select count(*) into v_pending_unboarded from public.coride_reservations where trip_id = p_trip_id and id <> p_reservation_id and commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP');
  if coalesce(p_enforce_first_passenger_until_last, true) and v_leg.is_first_passenger and (v_rem_on_trip > 0 or v_pending_unboarded > 0) then
    return jsonb_build_object('ok', false, 'code', 'FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF', 'remaining_on_trip_count', v_rem_on_trip, 'pending_unboarded_count', v_pending_unboarded);
  end if;

  v_done_ts := greatest(coalesce(p_completed_at, now()), coalesce(v_leg.trip_started_at, now()));
  v_effective_discount := public.coride_resolve_shared_discount_percent(p_trip_id, v_res.passenger_id, v_trip.pricing_snapshot, v_trip.shared_discount_matrix, v_leg.pickup_order, p_shared_distance_meters, p_shared_duration_seconds, p_applied_discount_percent);
  v_calc := public.coride_compute_leg_fare_minor(v_trip.pricing_snapshot, p_solo_distance_meters, p_shared_distance_meters, p_solo_duration_seconds, p_shared_duration_seconds, v_effective_discount);
  v_agree_ver := coalesce(nullif(btrim(v_trip.pricing_snapshot->>'agreementVersion'), ''), 'v1');

  update public.coride_legs set
    leg_distance_meters = p_solo_distance_meters + p_shared_distance_meters, leg_duration_seconds = p_solo_duration_seconds + p_shared_duration_seconds,
    solo_distance_meters = p_solo_distance_meters, shared_distance_meters = p_shared_distance_meters,
    solo_duration_seconds = p_solo_duration_seconds, shared_duration_seconds = p_shared_duration_seconds,
    base_fare_minor = (v_calc->>'base_fare_minor')::bigint, applied_discount_percent = (v_calc->>'applied_discount_percent')::numeric,
    final_fare_minor = (v_calc->>'final_fare_minor')::bigint, currency_code = v_calc->>'currency_code',
    minor_units_per_major = (v_calc->>'minor_units_per_major')::integer, agreement_version = v_agree_ver, trip_completed_at = v_done_ts
  where id = v_leg.id;

  update public.coride_reservations set commitment_stage = 'COMPLETED', updated_at = now() where id = p_reservation_id;
  update public.coride_trips set available_passenger_seats = least(passenger_seat_capacity, available_passenger_seats + v_res.seats_reserved), updated_at = now()
  where id = p_trip_id returning available_passenger_seats into v_available_seats;
  select exists (select 1 from public.coride_legs l join public.coride_reservations r on r.id = l.reservation_id where l.trip_id = p_trip_id and l.is_first_passenger = true and r.commitment_stage = 'ON_TRIP') into v_first_remains;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'DROPOFF_PASSENGER_ATOMIC', 'coride_leg', v_leg.id, 'COMPLETED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'is_first_passenger', v_leg.is_first_passenger,
      'seats_restored', v_res.seats_reserved, 'available_passenger_seats', v_available_seats, 'applied_discount_percent', v_effective_discount,
      'final_fare_minor', (v_calc->>'final_fare_minor')::bigint, 'remaining_on_trip', v_rem_on_trip, 'pending_unboarded', v_pending_unboarded,
      'other_passengers_ended', false, 'platform_commission_minor', 0, 'platform_penalty_minor', 0));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'leg_id', v_leg.id, 'dropped_reservation_id', p_reservation_id,
    'seats_restored', v_res.seats_reserved, 'available_passenger_seats', v_available_seats, 'other_passengers_ended', false,
    'master_trip_remains_active', (v_rem_on_trip > 0 or v_pending_unboarded > 0), 'remaining_on_trip_count', v_rem_on_trip,
    'pending_unboarded_count', v_pending_unboarded, 'first_passenger_remains_onboard', v_first_remains, 'system_consent_gate_enforced', false, 'statement_calc', v_calc);
end; $$;

-- 4. Harden 17-arg coride_upsert_leg_statement_atomic with authoritative matrix + 2nd-rider discount enforcement
create or replace function public.coride_upsert_leg_statement_atomic(
  p_trip_id uuid, p_reservation_id uuid, p_passenger_id uuid, p_pickup_order integer, p_dropoff_order integer,
  p_pickup_lat double precision, p_pickup_lng double precision, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_solo_distance_meters integer, p_shared_distance_meters integer, p_solo_duration_seconds integer, p_shared_duration_seconds integer,
  p_applied_discount_percent numeric, p_trip_started_at timestamptz, p_trip_completed_at timestamptz, p_captain_id uuid
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype;
  v_existing_started timestamptz; v_effective_started timestamptz; v_leg_id uuid;
  v_total_dist integer; v_total_dur integer; v_effective_discount numeric; v_calc jsonb; v_agree_ver text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_captain_id is null then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  if p_pickup_order is null or p_dropoff_order is null or p_pickup_order < 1 or p_dropoff_order <= p_pickup_order then return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_ORDER'); end if;
  if coalesce(p_solo_distance_meters, -1) < 0 or coalesce(p_shared_distance_meters, -1) < 0 or coalesce(p_solo_duration_seconds, -1) < 0 or coalesce(p_shared_duration_seconds, -1) < 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_METRICS');
  end if;
  if p_applied_discount_percent is null or p_applied_discount_percent < 0 or p_applied_discount_percent > 100 then return jsonb_build_object('ok', false, 'code', 'INVALID_DISCOUNT_PERCENT'); end if;
  if p_pickup_lat not between -90 and 90 or p_pickup_lng not between -180 and 180 or p_dropoff_lat not between -90 and 90 or p_dropoff_lng not between -180 and 180 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COORDINATES');
  end if;

  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found or v_res.trip_id <> p_trip_id or v_res.passenger_id <> p_passenger_id then return jsonb_build_object('ok', false, 'code', 'RESERVATION_MISMATCH'); end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP', 'COMPLETED') then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ACTIVE'); end if;

  select trip_started_at into v_existing_started from public.coride_legs where reservation_id = p_reservation_id;
  v_effective_started := coalesce(p_trip_started_at, v_existing_started);
  if p_trip_completed_at is not null and (v_effective_started is null or p_trip_completed_at < v_effective_started) then return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_TIMESTAMPS'); end if;

  v_total_dist := p_solo_distance_meters + p_shared_distance_meters; v_total_dur := p_solo_duration_seconds + p_shared_duration_seconds;
  v_effective_discount := public.coride_resolve_shared_discount_percent(p_trip_id, p_passenger_id, v_trip.pricing_snapshot, v_trip.shared_discount_matrix, p_pickup_order, p_shared_distance_meters, p_shared_duration_seconds, p_applied_discount_percent);
  v_calc := public.coride_compute_leg_fare_minor(v_trip.pricing_snapshot, p_solo_distance_meters, p_shared_distance_meters, p_solo_duration_seconds, p_shared_duration_seconds, v_effective_discount);
  v_agree_ver := coalesce(nullif(btrim(v_res.passenger_consent_snapshot->>'agreementVersion'), ''), v_trip.pricing_snapshot->>'agreementVersion', 'v1');

  insert into public.coride_legs (
    trip_id, reservation_id, passenger_id, pickup_order, dropoff_order, pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
    leg_distance_meters, leg_duration_seconds, solo_distance_meters, shared_distance_meters, solo_duration_seconds, shared_duration_seconds,
    base_fare_minor, applied_discount_percent, final_fare_minor, currency_code, minor_units_per_major, agreement_version, trip_started_at, trip_completed_at
  ) values (
    p_trip_id, p_reservation_id, p_passenger_id, p_pickup_order, p_dropoff_order, p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng,
    v_total_dist, v_total_dur, p_solo_distance_meters, p_shared_distance_meters, p_solo_duration_seconds, p_shared_duration_seconds,
    (v_calc->>'base_fare_minor')::bigint, (v_calc->>'applied_discount_percent')::numeric, (v_calc->>'final_fare_minor')::bigint,
    v_calc->>'currency_code', (v_calc->>'minor_units_per_major')::integer, v_agree_ver, p_trip_started_at, p_trip_completed_at
  ) on conflict (reservation_id) do update set
    pickup_order = excluded.pickup_order, dropoff_order = excluded.dropoff_order, leg_distance_meters = excluded.leg_distance_meters,
    leg_duration_seconds = excluded.leg_duration_seconds, solo_distance_meters = excluded.solo_distance_meters, shared_distance_meters = excluded.shared_distance_meters,
    solo_duration_seconds = excluded.solo_duration_seconds, shared_duration_seconds = excluded.shared_duration_seconds, base_fare_minor = excluded.base_fare_minor,
    applied_discount_percent = excluded.applied_discount_percent, final_fare_minor = excluded.final_fare_minor, currency_code = excluded.currency_code,
    minor_units_per_major = excluded.minor_units_per_major, agreement_version = excluded.agreement_version,
    trip_started_at = coalesce(excluded.trip_started_at, public.coride_legs.trip_started_at), trip_completed_at = coalesce(excluded.trip_completed_at, public.coride_legs.trip_completed_at)
  returning id into v_leg_id;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'UPSERT_LEG_STATEMENT_ATOMIC', 'coride_leg', v_leg_id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'applied_discount_percent', v_effective_discount,
      'base_fare_minor', (v_calc->>'base_fare_minor')::bigint, 'final_fare_minor', (v_calc->>'final_fare_minor')::bigint,
      'currency_code', v_calc->>'currency_code', 'platform_commission_minor', 0, 'platform_penalty_minor', 0));
  return jsonb_build_object('ok', true, 'leg_id', v_leg_id, 'statement_calc', v_calc);
end; $$;

-- 5. Harden coride_release_seat_atomic: forbid COMPLETED bypass & restrict NO_SHOW to trip captain
create or replace function public.coride_release_seat_atomic(
  p_reservation_id uuid, p_actor_id uuid, p_target_stage text, p_idempotency_key text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_trip_id uuid; v_captain_id uuid; v_key text; v_cap_state public.coride_captain_states%rowtype;
  v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype; v_key_owner public.coride_reservations%rowtype; v_has_other_active boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_target_stage = 'COMPLETED' then return jsonb_build_object('ok', false, 'code', 'USE_DROPOFF_FOR_COMPLETION'); end if;
  if p_target_stage not in ('CANCELLED', 'NO_SHOW') then return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;
  v_key := btrim(p_idempotency_key);
  if not public.coride_is_valid_idempotency_key(v_key) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY'); end if;

  perform pg_advisory_xact_lock(hashtextextended(v_key, 1));
  select r.trip_id, t.captain_id into v_trip_id, v_captain_id from public.coride_reservations r join public.coride_trips t on t.id = r.trip_id where r.id = p_reservation_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND'); end if;
  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id for update;
  select * into v_trip from public.coride_trips where id = v_trip_id for update;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND'); end if;
  if p_actor_id <> v_res.passenger_id and p_actor_id <> v_trip.captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_target_stage = 'NO_SHOW' and p_actor_id <> v_trip.captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;

  select * into v_key_owner from public.coride_reservations where release_idempotency_key = v_key;
  if found then
    if v_key_owner.id <> p_reservation_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_key_owner.commitment_stage <> p_target_stage then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH'); end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'reservation_id', v_res.id, 'remaining_seats', v_trip.available_passenger_seats, 'new_stage', v_res.commitment_stage);
  end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP') then return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_TRANSITION'); end if;

  update public.coride_reservations set commitment_stage = p_target_stage, release_idempotency_key = v_key, updated_at = now() where id = p_reservation_id;
  update public.coride_trips set available_passenger_seats = least(passenger_seat_capacity, available_passenger_seats + v_res.seats_reserved), updated_at = now() where id = v_trip.id returning * into v_trip;
  select exists (select 1 from public.coride_reservations r where r.trip_id = v_trip.id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_other_active;
  if not v_has_other_active and v_cap_state.captain_id is not null and v_cap_state.vehicle_state = 'RESERVED'
     and v_cap_state.is_private_offplatform = false and v_trip.is_private_offplatform = false and v_trip.status <> 'ACTIVE' then
    update public.coride_captain_states set vehicle_state = 'AVAILABLE', active_trip_id = null, updated_at = now() where captain_id = v_captain_id;
  end if;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_actor_id, 'RELEASE_SEAT_ATOMIC', 'coride_reservation', v_res.id, p_target_stage,
    jsonb_build_object('trip_id', v_trip.id, 'seats_released', v_res.seats_reserved, 'remaining_seats', v_trip.available_passenger_seats));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_res.id, 'remaining_seats', v_trip.available_passenger_seats, 'new_stage', p_target_stage);
end; $$;

-- 6. Harden coride_lock_scheduled_captain_atomic: atomic reservation creation when p_reservation_id IS NULL
create or replace function public.coride_lock_scheduled_captain_atomic(
  p_pool_id uuid, p_captain_id uuid, p_trip_id uuid, p_reservation_id uuid default null
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_row public.coride_scheduled_pool%rowtype; v_cap_state public.coride_captain_states%rowtype;
  v_passenger_cap public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype;
  v_mins_left double precision; v_is_blocked boolean; v_res_id uuid; v_has_other_res boolean; v_lock_idem text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_pool_id is null or p_captain_id is null or p_trip_id is null then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT'); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_pool_id::text, 4));
  select * into v_cap_state from public.coride_captain_states where captain_id = p_captain_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  select * into v_row from public.coride_scheduled_pool where id = p_pool_id for update;

  if v_row.id is null then return jsonb_build_object('ok', false, 'code', 'POOL_NOT_FOUND'); end if;
  if v_row.pool_status in ('CANCELLED', 'EXPIRED') then return jsonb_build_object('ok', false, 'code', 'POOL_TERMINAL_STATE'); end if;
  if v_row.pool_status = 'CONFIRMED' and v_row.captain_locked_at is not null then
    if v_row.locked_captain_id = p_captain_id and v_row.confirmed_trip_id = p_trip_id and (p_reservation_id is null or v_row.confirmed_reservation_id = p_reservation_id) then
      return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_row.id, 'pool_status', v_row.pool_status, 'reservation_id', v_row.confirmed_reservation_id, 'pricing_computed_at_actual_departure', true);
    end if;
    return jsonb_build_object('ok', false, 'code', 'ALREADY_LOCKED_BY_ANOTHER_CAPTAIN');
  end if;
  if v_row.rider_confirmed_at is null then return jsonb_build_object('ok', false, 'code', 'RIDER_CONFIRMATION_REQUIRED'); end if;
  if v_row.requester_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN'); end if;
  if v_trip.id is null then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  if v_trip.is_private_offplatform or (v_cap_state.captain_id is not null and (v_cap_state.is_private_offplatform or v_cap_state.vehicle_state = 'OFFLINE_PRIVATE_TRIP')) then return jsonb_build_object('ok', false, 'code', 'CAPTAIN_ON_PRIVATE_TRIP'); end if;
  if v_cap_state.captain_id is null or v_cap_state.vehicle_state in ('ON_TRIP', 'COMPLETED') then return jsonb_build_object('ok', false, 'code', 'CAPTAIN_NOT_ELIGIBLE_FOR_LOCK'); end if;
  select exists (select 1 from public.user_blocks b where (b.blocker_id = p_captain_id and b.blocked_id = v_row.requester_id) or (b.blocker_id = v_row.requester_id and b.blocked_id = p_captain_id)) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR'); end if;
  v_mins_left := extract(epoch from (v_row.desired_departure_at - now())) / 60.0;
  if v_mins_left > 45.0 or v_mins_left < 30.0 then return jsonb_build_object('ok', false, 'code', 'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M'); end if;

  if p_reservation_id is not null then
    select * into v_res from public.coride_reservations where id = p_reservation_id for update;
    if v_res.id is null or v_res.trip_id <> p_trip_id or v_res.passenger_id <> v_row.requester_id then return jsonb_build_object('ok', false, 'code', 'RESERVATION_MISMATCH'); end if;
    if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP') then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ACTIVE'); end if;
    v_res_id := v_res.id;
  else
    if v_trip.status not in ('OPEN', 'ACTIVE') then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_ACCEPTING_REQUESTS'); end if;
    if v_trip.available_passenger_seats < v_row.requested_seats then return jsonb_build_object('ok', false, 'code', 'INSUFFICIENT_SEATS'); end if;
    select * into v_passenger_cap from public.coride_captain_states where captain_id = v_row.requester_id;
    if v_passenger_cap.captain_id is not null and (v_passenger_cap.is_private_offplatform or v_passenger_cap.vehicle_state in ('RESERVED', 'ON_TRIP', 'OFFLINE_PRIVATE_TRIP')) then return jsonb_build_object('ok', false, 'code', 'PASSENGER_IS_ACTIVE_CAPTAIN'); end if;
    perform pg_advisory_xact_lock(hashtextextended(v_row.requester_id::text, 6));
    select exists (select 1 from public.coride_reservations r where r.passenger_id = v_row.requester_id and r.commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP')) into v_has_other_res;
    if v_has_other_res then return jsonb_build_object('ok', false, 'code', 'PASSENGER_HAS_ANOTHER_ACTIVE_RESERVATION', 'penalty_amount', 0); end if;
    v_lock_idem := 'sched-lock:' || p_pool_id::text;
    update public.coride_trips set available_passenger_seats = available_passenger_seats - v_row.requested_seats, updated_at = now() where id = p_trip_id returning * into v_trip;
    update public.coride_captain_states set vehicle_state = 'RESERVED', active_trip_id = p_trip_id, updated_at = now() where captain_id = p_captain_id and vehicle_state = 'AVAILABLE';
    insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key, rider_atomic_id, rider_atomic_seq, ad_exchange_consent_id)
    values (p_trip_id, v_row.requester_id, v_row.requested_seats, 'RESERVED',
      jsonb_build_object('explicitlyConsented', true, 'agreementVersion', coalesce(v_trip.pricing_snapshot->>'agreementVersion', 'scheduled-lock-v1'),
        'consentRecordedAt', v_row.rider_confirmed_at, 'baseFareBeforeDiscount', coalesce((v_trip.pricing_snapshot->>'minimumFare')::numeric, 0),
        'passengerId', v_row.requester_id::text, 'tripId', p_trip_id::text, 'scheduledPoolId', p_pool_id::text),
      v_lock_idem, v_row.rider_atomic_id, v_row.rider_atomic_seq, v_row.ad_exchange_consent_id)
    returning id into v_res_id;
  end if;

  update public.coride_scheduled_pool set pool_status = 'CONFIRMED', captain_locked_at = now(), locked_captain_id = p_captain_id,
    confirmed_trip_id = p_trip_id, confirmed_reservation_id = v_res_id, next_transition_at = null, lease_until = null where id = p_pool_id returning * into v_row;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'LOCK_SCHEDULED_CAPTAIN_ATOMIC', 'coride_scheduled_pool', v_row.id, 'CONFIRMED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', v_res_id, 'auto_created_reservation', (p_reservation_id is null),
      'remaining_seats', v_trip.available_passenger_seats, 'pricing_computed_at_actual_departure', true, 'platform_imposed_discount_percent', 0));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', v_row.pool_status,
    'reservation_id', v_res_id, 'remaining_seats', v_trip.available_passenger_seats, 'pricing_computed_at_actual_departure', true);
end; $$;

revoke all on function public.coride_resolve_shared_discount_percent(uuid, uuid, jsonb, jsonb, integer, integer, integer, numeric) from public, anon, authenticated;
grant execute on function public.coride_resolve_shared_discount_percent(uuid, uuid, jsonb, jsonb, integer, integer, integer, numeric) to service_role;
revoke all on function public.coride_dropoff_passenger_atomic(uuid, uuid, uuid, integer, integer, integer, integer, numeric, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.coride_dropoff_passenger_atomic(uuid, uuid, uuid, integer, integer, integer, integer, numeric, boolean, timestamptz) to service_role;
revoke all on function public.coride_upsert_leg_statement_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, integer, integer, numeric, timestamptz, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.coride_upsert_leg_statement_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, integer, integer, numeric, timestamptz, timestamptz, uuid) to service_role;
revoke all on function public.coride_release_seat_atomic(uuid, uuid, text, text) from public, anon, authenticated;
grant execute on function public.coride_release_seat_atomic(uuid, uuid, text, text) to service_role;
revoke all on function public.coride_lock_scheduled_captain_atomic(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.coride_lock_scheduled_captain_atomic(uuid, uuid, uuid, uuid) to service_role;
