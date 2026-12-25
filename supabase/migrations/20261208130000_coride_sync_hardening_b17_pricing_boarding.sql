-- ============================================================================
-- Co-Ride Sync Sector — Batch 17 Pricing Minor-Units & Boarding Sequence (Export-Only)
-- Reference: CMD-HARDENING-P13-PRICING-BOARDING-10 / INT-FORENSIC-CORIDE-2026-12-08-009-P13
-- Owner Directive: Verbal off-system agreement between rider & captain (zero electronic consent gate).
-- Apply AFTER init..b16 migrations via human handover (NEVER live from AI Studio).
-- Preserves 0% neutrality, Append-Only audit immutability, 72h purge, & 100% isolation.
-- ============================================================================

-- 1. P8-D: Persist actual boarding order & first-passenger flag on public.coride_legs
alter table public.coride_legs
  add column if not exists boarding_order integer,
  add column if not exists is_first_passenger boolean not null default false;

alter table public.coride_legs drop constraint if exists coride_legs_boarding_order_valid,
  add constraint coride_legs_boarding_order_valid check (boarding_order is null or boarding_order >= 1);

create index if not exists idx_coride_legs_trip_boarding_order
  on public.coride_legs (trip_id, boarding_order) where boarding_order is not null;

-- 2. P8-A: Upgrade coride_create_trip_atomic to validate & freeze minor-unit pricing fields (19-arg + 18-arg wrapper)
create or replace function public.coride_create_trip_atomic(
  p_captain_id uuid, p_origin_lat double precision, p_origin_lng double precision,
  p_destination_lat double precision, p_destination_lng double precision,
  p_origin_h3 text, p_destination_h3 text, p_corridor_h3_cells text[],
  p_polyline text, p_route_source text, p_route_version text,
  p_distance_meters integer, p_duration_seconds integer, p_heading_degrees double precision,
  p_passenger_seat_capacity integer, p_pricing_snapshot jsonb,
  p_shared_discount_matrix jsonb, p_is_private_offplatform boolean, p_idempotency_key text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_cap public.coride_captain_states%rowtype; v_trip public.coride_trips%rowtype;
  v_existing public.coride_trips%rowtype; v_has_open boolean := false; v_idem text;
  v_currency text; v_scale integer; v_frozen_ts timestamptz; v_agree_ver text;
  v_enriched_pricing jsonb;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_captain_id is null or p_passenger_seat_capacity is null or p_passenger_seat_capacity < 1 or p_passenger_seat_capacity > 8 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SEAT_CAPACITY');
  end if;
  if p_pricing_snapshot is null or jsonb_typeof(p_pricing_snapshot) <> 'object' then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PRICING_SNAPSHOT');
  end if;
  if public.coride_jsonb_has_forbidden_platform_key(p_pricing_snapshot, 0) then
    return jsonb_build_object('ok', false, 'code', 'FORBIDDEN_CLIENT_PRICING_FIELD');
  end if;
  if btrim(coalesce(p_pricing_snapshot->>'captainId', '')) <> p_captain_id::text then
    return jsonb_build_object('ok', false, 'code', 'PRICING_SNAPSHOT_CAPTAIN_MISMATCH');
  end if;
  if jsonb_typeof(p_pricing_snapshot->'minimumFare') <> 'number' or (p_pricing_snapshot->>'minimumFare')::numeric < 0
     or (p_pricing_snapshot ? 'perKmRate' and (jsonb_typeof(p_pricing_snapshot->'perKmRate') <> 'number' or (p_pricing_snapshot->>'perKmRate')::numeric < 0))
     or (p_pricing_snapshot ? 'perMinuteRate' and (jsonb_typeof(p_pricing_snapshot->'perMinuteRate') <> 'number' or (p_pricing_snapshot->>'perMinuteRate')::numeric < 0))
     or (p_pricing_snapshot ? 'shortTripMaxMeters' and p_pricing_snapshot->'shortTripMaxMeters' <> 'null'::jsonb and (jsonb_typeof(p_pricing_snapshot->'shortTripMaxMeters') <> 'number' or (p_pricing_snapshot->>'shortTripMaxMeters')::numeric < 0))
     or (p_pricing_snapshot ? 'optionalShareDiscountPercent' and p_pricing_snapshot->'optionalShareDiscountPercent' <> 'null'::jsonb and (jsonb_typeof(p_pricing_snapshot->'optionalShareDiscountPercent') <> 'number' or (p_pricing_snapshot->>'optionalShareDiscountPercent')::numeric < 0 or (p_pricing_snapshot->>'optionalShareDiscountPercent')::numeric > 100)) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_PRICING_NUMERIC_FIELDS');
  end if;

  -- P8-A: Validate optional ISO currencyCode, minorUnitsPerMajor (100|1000), frozenAt, agreementVersion
  v_currency := upper(btrim(coalesce(p_pricing_snapshot->>'currencyCode', 'JOD')));
  if v_currency !~ '^[A-Z]{3}$' then return jsonb_build_object('ok', false, 'code', 'INVALID_CURRENCY_CODE'); end if;
  if p_pricing_snapshot ? 'minorUnitsPerMajor' and p_pricing_snapshot->'minorUnitsPerMajor' <> 'null'::jsonb then
    if jsonb_typeof(p_pricing_snapshot->'minorUnitsPerMajor') <> 'number'
       or (p_pricing_snapshot->>'minorUnitsPerMajor') not in ('100', '1000') then
      return jsonb_build_object('ok', false, 'code', 'INVALID_MINOR_UNITS_SCALE');
    end if;
    v_scale := (p_pricing_snapshot->>'minorUnitsPerMajor')::integer;
  else
    v_scale := 1000;
  end if;
  if p_pricing_snapshot ? 'frozenAt' and p_pricing_snapshot->'frozenAt' <> 'null'::jsonb then
    if coalesce(p_pricing_snapshot->>'frozenAt', '') !~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_PRICING_FROZEN_AT');
    end if;
    begin v_frozen_ts := (p_pricing_snapshot->>'frozenAt')::timestamptz;
    exception when others then return jsonb_build_object('ok', false, 'code', 'INVALID_PRICING_FROZEN_AT'); end;
  end if;
  if p_pricing_snapshot ? 'agreementVersion' and p_pricing_snapshot->'agreementVersion' <> 'null'::jsonb then
    v_agree_ver := nullif(btrim(coalesce(p_pricing_snapshot->>'agreementVersion', '')), '');
    if v_agree_ver is null then return jsonb_build_object('ok', false, 'code', 'INVALID_AGREEMENT_VERSION'); end if;
  else
    v_agree_ver := 'v1';
  end if;

  v_enriched_pricing := p_pricing_snapshot || jsonb_build_object(
    'currencyCode', v_currency,
    'minorUnitsPerMajor', v_scale,
    'agreementVersion', v_agree_ver,
    'perKmRateMinor', round(greatest(0, coalesce((p_pricing_snapshot->>'perKmRate')::numeric, 0)) * v_scale)::bigint,
    'perMinuteRateMinor', round(greatest(0, coalesce((p_pricing_snapshot->>'perMinuteRate')::numeric, 0)) * v_scale)::bigint,
    'minimumFareMinor', round(greatest(0, coalesce((p_pricing_snapshot->>'minimumFare')::numeric, 0)) * v_scale)::bigint,
    'agreementChannel', 'VERBAL_OFF_SYSTEM'
  );

  if p_idempotency_key is not null then
    v_idem := btrim(p_idempotency_key);
    if not public.coride_is_valid_idempotency_key(v_idem) then return jsonb_build_object('ok', false, 'code', 'INVALID_IDEMPOTENCY_KEY'); end if;
    perform pg_advisory_xact_lock(hashtextextended(v_idem, 5));
    select * into v_existing from public.coride_trips where idempotency_key = v_idem;
    if found then
      if v_existing.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
      if v_existing.passenger_seat_capacity <> p_passenger_seat_capacity or v_existing.origin_h3 <> btrim(p_origin_h3) or v_existing.destination_h3 <> btrim(p_destination_h3) then
        return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
      end if;
      return jsonb_build_object('ok', true, 'idempotent_replay', true, 'trip_id', v_existing.id, 'status', v_existing.status, 'available_passenger_seats', v_existing.available_passenger_seats, 'currency_code', v_currency, 'minor_units_per_major', v_scale);
    end if;
  end if;

  select * into v_cap from public.coride_captain_states where captain_id = p_captain_id for update;
  if found and (v_cap.is_private_offplatform or v_cap.vehicle_state <> 'AVAILABLE') then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_NOT_AVAILABLE_FOR_NEW_TRIP');
  end if;
  select exists (select 1 from public.coride_trips t where t.captain_id = p_captain_id and t.status in ('OPEN', 'ACTIVE')) into v_has_open;
  if (found and v_cap.active_trip_id is not null) or v_has_open then
    return jsonb_build_object('ok', false, 'code', 'CAPTAIN_ALREADY_HAS_OPEN_TRIP');
  end if;

  insert into public.coride_trips (
    captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats,
    pricing_snapshot, shared_discount_matrix, is_private_offplatform, idempotency_key
  ) values (
    p_captain_id, 'OPEN', p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    btrim(p_origin_h3), btrim(p_destination_h3), coalesce(p_corridor_h3_cells, '{}'::text[]),
    p_polyline, p_route_source, p_route_version, p_distance_meters, p_duration_seconds, p_heading_degrees,
    p_passenger_seat_capacity, p_passenger_seat_capacity, v_enriched_pricing, p_shared_discount_matrix,
    coalesce(p_is_private_offplatform, false), v_idem
  ) returning * into v_trip;

  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id, is_private_offplatform, last_verified_at, updated_at)
  values (p_captain_id, case when v_trip.is_private_offplatform then 'OFFLINE_PRIVATE_TRIP' else 'AVAILABLE' end, v_trip.id, v_trip.is_private_offplatform, now(), now())
  on conflict (captain_id) do update set
    vehicle_state = excluded.vehicle_state, active_trip_id = excluded.active_trip_id,
    is_private_offplatform = excluded.is_private_offplatform, last_verified_at = now(), updated_at = now();

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'CREATE_TRIP_ATOMIC', 'coride_trip', v_trip.id, 'OPEN',
    jsonb_build_object('seat_capacity', p_passenger_seat_capacity, 'is_private_offplatform', v_trip.is_private_offplatform, 'currency_code', v_currency, 'minor_units_per_major', v_scale, 'agreement_channel', 'VERBAL_OFF_SYSTEM'));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'trip_id', v_trip.id, 'status', v_trip.status, 'available_passenger_seats', v_trip.available_passenger_seats, 'currency_code', v_currency, 'minor_units_per_major', v_scale);
end; $$;

create or replace function public.coride_create_trip_atomic(
  p_captain_id uuid, p_origin_lat double precision, p_origin_lng double precision,
  p_destination_lat double precision, p_destination_lng double precision,
  p_origin_h3 text, p_destination_h3 text, p_corridor_h3_cells text[],
  p_polyline text, p_route_source text, p_route_version text,
  p_distance_meters integer, p_duration_seconds integer, p_heading_degrees double precision,
  p_passenger_seat_capacity integer, p_pricing_snapshot jsonb,
  p_shared_discount_matrix jsonb default null, p_is_private_offplatform boolean default false
) returns jsonb language sql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
  select public.coride_create_trip_atomic(
    p_captain_id, p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    p_origin_h3, p_destination_h3, p_corridor_h3_cells, p_polyline, p_route_source, p_route_version,
    p_distance_meters, p_duration_seconds, p_heading_degrees, p_passenger_seat_capacity,
    p_pricing_snapshot, p_shared_discount_matrix, p_is_private_offplatform, null::text
  );
$$;

-- 3. P8-C & P8-D: Atomic passenger boarding RPC (cumulative Step 3 Drift fix, chime+popup targets, verbal off-system agreement)
create or replace function public.coride_board_passenger_atomic(
  p_trip_id uuid, p_reservation_id uuid, p_captain_id uuid,
  p_pickup_lat double precision, p_pickup_lng double precision,
  p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_leg_distance_meters integer, p_leg_duration_seconds integer,
  p_boarded_at timestamptz default now()
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_owner_id uuid; v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype;
  v_existing_leg public.coride_legs%rowtype; v_active_after integer; v_ever_boarded integer;
  v_actual_step integer; v_is_first boolean; v_popups jsonb; v_leg_id uuid; v_ts timestamptz;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_trip_id is null or p_reservation_id is null or p_captain_id is null then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT'); end if;
  if coalesce(p_leg_distance_meters, -1) < 0 or coalesce(p_leg_duration_seconds, -1) < 0 then return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_METRICS'); end if;
  if p_pickup_lat not between -90 and 90 or p_pickup_lng not between -180 and 180 or p_dropoff_lat not between -90 and 90 or p_dropoff_lng not between -180 and 180 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COORDINATES');
  end if;

  -- Canonical lock order: coride_captain_states -> coride_trips -> coride_reservations
  select captain_id into v_owner_id from public.coride_trips where id = p_trip_id;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_owner_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  perform 1 from public.coride_captain_states where captain_id = v_owner_id for update;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found or v_res.trip_id <> p_trip_id then return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_FOUND'); end if;
  if v_trip.status not in ('OPEN', 'ACTIVE') then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_ACTIVE'); end if;

  if v_res.commitment_stage = 'ON_TRIP' then
    select * into v_existing_leg from public.coride_legs where reservation_id = p_reservation_id;
    return jsonb_build_object(
      'ok', true, 'idempotent_replay', true, 'leg_id', v_existing_leg.id,
      'actual_step', coalesce(v_existing_leg.boarding_order, 1), 'is_first_passenger', coalesce(v_existing_leg.is_first_passenger, false),
      'captain_chime_enabled', true, 'delivery_channel', 'POPUP_MODAL_ONLY',
      'agreement_channel', 'VERBAL_OFF_SYSTEM', 'system_consent_gate_enforced', false
    );
  end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_STAGE_FOR_BOARDING');
  end if;

  v_ts := coalesce(p_boarded_at, now());
  update public.coride_reservations set commitment_stage = 'ON_TRIP', updated_at = now() where id = p_reservation_id;
  if v_trip.status = 'OPEN' then
    update public.coride_trips set status = 'ACTIVE', updated_at = now() where id = p_trip_id;
  end if;
  update public.coride_captain_states set vehicle_state = 'ON_TRIP', active_trip_id = p_trip_id, updated_at = now() where captain_id = p_captain_id;

  select count(distinct id) into v_active_after from public.coride_reservations where trip_id = p_trip_id and commitment_stage = 'ON_TRIP';
  select count(distinct r.id) into v_ever_boarded from public.coride_reservations r
  left join public.coride_legs l on l.reservation_id = r.id
  where r.trip_id = p_trip_id and (r.commitment_stage = 'ON_TRIP' or l.boarding_order is not null or l.trip_started_at is not null);

  v_actual_step := case when v_active_after <= 1 then 1 else greatest(v_active_after, v_ever_boarded) end;
  v_is_first := (v_ever_boarded = 1);
  v_popups := case
    when v_actual_step = 1 then '[]'::jsonb
    when v_actual_step = 2 then '["PASSENGER_1","PASSENGER_2"]'::jsonb
    else jsonb_build_array('PASSENGER_' || v_actual_step::text)
  end;

  insert into public.coride_legs (
    trip_id, reservation_id, passenger_id, pickup_order, dropoff_order,
    pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
    leg_distance_meters, leg_duration_seconds, boarding_order, is_first_passenger, trip_started_at
  ) values (
    p_trip_id, p_reservation_id, v_res.passenger_id, v_ever_boarded, v_ever_boarded + 1,
    p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng,
    p_leg_distance_meters, p_leg_duration_seconds, v_actual_step, v_is_first, v_ts
  ) on conflict (reservation_id) do update set
    boarding_order = excluded.boarding_order, is_first_passenger = excluded.is_first_passenger,
    trip_started_at = coalesce(public.coride_legs.trip_started_at, excluded.trip_started_at)
  returning id into v_leg_id;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'BOARD_PASSENGER_ATOMIC', 'coride_leg', v_leg_id, 'ON_TRIP',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'actual_step', v_actual_step, 'active_on_trip', v_active_after, 'ever_boarded', v_ever_boarded, 'is_first_passenger', v_is_first, 'popup_targets', v_popups, 'agreement_channel', 'VERBAL_OFF_SYSTEM', 'system_consent_gate_enforced', false, 'platform_commission_minor', 0));

  return jsonb_build_object(
    'ok', true, 'idempotent_replay', false, 'leg_id', v_leg_id,
    'actual_step', v_actual_step, 'boarding_order', v_actual_step, 'is_first_passenger', v_is_first,
    'active_on_trip_count', v_active_after, 'ever_boarded_count', v_ever_boarded,
    'captain_chime_enabled', true, 'delivery_channel', 'POPUP_MODAL_ONLY',
    'popup_targets', v_popups, 'passenger1_fare_unchanged', (v_actual_step = 1),
    'shows_discounted_fare', (v_actual_step >= 2),
    'agreement_channel', 'VERBAL_OFF_SYSTEM', 'system_consent_gate_enforced', false,
    'platform_commission_minor', 0, 'platform_penalty_minor', 0
  );
end; $$;

-- 4. P8-D: Atomic passenger dropoff RPC (first passenger stays until last dropoff + unified minor-unit settlement)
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
  v_leg public.coride_legs%rowtype; v_rem_on_trip integer; v_pending_unboarded integer;
  v_first_remains boolean; v_calc jsonb; v_done_ts timestamptz; v_agree_ver text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_trip_id is null or p_reservation_id is null or p_captain_id is null then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT'); end if;
  if coalesce(p_solo_distance_meters, -1) < 0 or coalesce(p_shared_distance_meters, -1) < 0
     or coalesce(p_solo_duration_seconds, -1) < 0 or coalesce(p_shared_duration_seconds, -1) < 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_METRICS');
  end if;
  if p_applied_discount_percent is null or p_applied_discount_percent < 0 or p_applied_discount_percent > 100 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_DISCOUNT_PERCENT');
  end if;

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
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'leg_id', v_leg.id, 'final_fare_minor', v_leg.final_fare_minor, 'other_passengers_ended', false, 'system_consent_gate_enforced', false);
  end if;
  if v_res.commitment_stage <> 'ON_TRIP' then return jsonb_build_object('ok', false, 'code', 'PASSENGER_NOT_ON_TRIP'); end if;

  select count(*) into v_rem_on_trip from public.coride_reservations where trip_id = p_trip_id and id <> p_reservation_id and commitment_stage = 'ON_TRIP';
  select count(*) into v_pending_unboarded from public.coride_reservations where trip_id = p_trip_id and id <> p_reservation_id and commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP');

  if coalesce(p_enforce_first_passenger_until_last, true) and v_leg.is_first_passenger and (v_rem_on_trip > 0 or v_pending_unboarded > 0) then
    return jsonb_build_object('ok', false, 'code', 'FIRST_PASSENGER_STAYS_UNTIL_LAST_DROPOFF', 'remaining_on_trip_count', v_rem_on_trip, 'pending_unboarded_count', v_pending_unboarded);
  end if;

  v_done_ts := greatest(coalesce(p_completed_at, now()), coalesce(v_leg.trip_started_at, now()));
  v_calc := public.coride_compute_leg_fare_minor(v_trip.pricing_snapshot, p_solo_distance_meters, p_shared_distance_meters, p_solo_duration_seconds, p_shared_duration_seconds, p_applied_discount_percent);
  v_agree_ver := coalesce(nullif(btrim(v_trip.pricing_snapshot->>'agreementVersion'), ''), 'v1');

  update public.coride_legs set
    leg_distance_meters = p_solo_distance_meters + p_shared_distance_meters,
    leg_duration_seconds = p_solo_duration_seconds + p_shared_duration_seconds,
    solo_distance_meters = p_solo_distance_meters, shared_distance_meters = p_shared_distance_meters,
    solo_duration_seconds = p_solo_duration_seconds, shared_duration_seconds = p_shared_duration_seconds,
    base_fare_minor = (v_calc->>'base_fare_minor')::bigint,
    applied_discount_percent = (v_calc->>'applied_discount_percent')::numeric,
    final_fare_minor = (v_calc->>'final_fare_minor')::bigint,
    currency_code = v_calc->>'currency_code', minor_units_per_major = (v_calc->>'minor_units_per_major')::integer,
    agreement_version = v_agree_ver, trip_completed_at = v_done_ts
  where id = v_leg.id;

  update public.coride_reservations set commitment_stage = 'COMPLETED', updated_at = now() where id = p_reservation_id;
  select exists (
    select 1 from public.coride_legs l join public.coride_reservations r on r.id = l.reservation_id
    where l.trip_id = p_trip_id and l.is_first_passenger = true and r.commitment_stage = 'ON_TRIP'
  ) into v_first_remains;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'DROPOFF_PASSENGER_ATOMIC', 'coride_leg', v_leg.id, 'COMPLETED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'is_first_passenger', v_leg.is_first_passenger, 'final_fare_minor', (v_calc->>'final_fare_minor')::bigint, 'remaining_on_trip', v_rem_on_trip, 'pending_unboarded', v_pending_unboarded, 'other_passengers_ended', false, 'platform_commission_minor', 0, 'platform_penalty_minor', 0));

  return jsonb_build_object(
    'ok', true, 'idempotent_replay', false, 'leg_id', v_leg.id, 'dropped_reservation_id', p_reservation_id,
    'other_passengers_ended', false, 'master_trip_remains_active', (v_rem_on_trip > 0 or v_pending_unboarded > 0),
    'remaining_on_trip_count', v_rem_on_trip, 'pending_unboarded_count', v_pending_unboarded,
    'first_passenger_remains_onboard', v_first_remains, 'system_consent_gate_enforced', false,
    'statement_calc', v_calc
  );
end; $$;

revoke all on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text) to service_role;
revoke all on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean) from public, anon, authenticated;
grant execute on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean) to service_role;
revoke all on function public.coride_board_passenger_atomic(uuid, uuid, uuid, double precision, double precision, double precision, double precision, integer, integer, timestamptz) from public, anon, authenticated;
grant execute on function public.coride_board_passenger_atomic(uuid, uuid, uuid, double precision, double precision, double precision, double precision, integer, integer, timestamptz) to service_role;
revoke all on function public.coride_dropoff_passenger_atomic(uuid, uuid, uuid, integer, integer, integer, integer, numeric, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.coride_dropoff_passenger_atomic(uuid, uuid, uuid, integer, integer, integer, integer, numeric, boolean, timestamptz) to service_role;
