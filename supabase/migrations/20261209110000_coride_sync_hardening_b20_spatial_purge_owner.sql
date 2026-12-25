-- ============================================================================
-- Co-Ride Sync Sector — Batch 20 Spatial Merge, 72h Purge & Captain Ownership (Export-Only)
-- Reference: CMD-FORENSIC-FIX-P0-14 (Priority 0 — Fixes #2, #4 & #5)
-- Apply AFTER init..b19_sql_integrity via human handover (NEVER live from AI Studio).
-- Fixes:
--   1) coride_create_trip_atomic (19-arg): re-merges b15_spatial guards & route_signature
--      with b17 minor-unit pricing freeze & VERBAL_OFF_SYSTEM enrichment.
--   2) coride_purge_expired_72h_records: closes purge gaps for CONFIRMED scheduled_pool
--      rows >72h and abandoned OPEN/DRAFT trips >72h without active reservations/bindings,
--      while preserving coride_audit_events immutability.
--   3) coride_upsert_leg_statement_atomic (17-arg): enforces p_captain_id ownership check
--      (UNAUTHORIZED_CAPTAIN) alongside backward-compatible 16-arg b14 signature.
-- ============================================================================

-- 1. Fix Bug #2: Unified coride_create_trip_atomic (b15_spatial + b17 merged)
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
  v_origin_h3 text; v_dest_h3 text; v_corridor_len integer; v_sig text;
  v_currency text; v_scale integer; v_frozen_ts timestamptz; v_agree_ver text; v_enriched_pricing jsonb;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_captain_id is null or p_passenger_seat_capacity is null or p_passenger_seat_capacity < 1 or p_passenger_seat_capacity > 8 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_SEAT_CAPACITY');
  end if;

  -- Re-merged b15_spatial H3 & corridor guards (G1-C, G3-C)
  v_origin_h3 := btrim(coalesce(p_origin_h3, ''));
  v_dest_h3 := btrim(coalesce(p_destination_h3, ''));
  if v_origin_h3 = '' or v_dest_h3 = '' then return jsonb_build_object('ok', false, 'code', 'INVALID_H3_CELL'); end if;
  v_corridor_len := coalesce(array_length(p_corridor_h3_cells, 1), 0);
  if v_corridor_len < 1 then return jsonb_build_object('ok', false, 'code', 'EMPTY_CORRIDOR_H3_CELLS'); end if;
  if v_corridor_len > 2500 then return jsonb_build_object('ok', false, 'code', 'CORRIDOR_H3_LIMIT_EXCEEDED'); end if;
  if not (v_origin_h3 = any(p_corridor_h3_cells) and v_dest_h3 = any(p_corridor_h3_cells)) then
    return jsonb_build_object('ok', false, 'code', 'CORRIDOR_ENDPOINT_MISMATCH');
  end if;

  -- Preserved b17 pricing & minor-units validation (P8-A)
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
    'currencyCode', v_currency, 'minorUnitsPerMajor', v_scale, 'agreementVersion', v_agree_ver,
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
      if v_existing.passenger_seat_capacity <> p_passenger_seat_capacity or v_existing.origin_h3 <> v_origin_h3 or v_existing.destination_h3 <> v_dest_h3 then
        return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
      end if;
      return jsonb_build_object('ok', true, 'idempotent_replay', true, 'trip_id', v_existing.id, 'status', v_existing.status,
        'available_passenger_seats', v_existing.available_passenger_seats, 'route_signature', v_existing.route_signature,
        'currency_code', v_currency, 'minor_units_per_major', v_scale);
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

  v_sig := 'rsig_' || substring(md5(
    round(p_origin_lat::numeric, 5)::text || '|' || round(p_origin_lng::numeric, 5)::text || '|' ||
    round(p_destination_lat::numeric, 5)::text || '|' || round(p_destination_lng::numeric, 5)::text || '|' ||
    btrim(coalesce(p_polyline, ''))
  ) from 1 for 16);

  insert into public.coride_trips (
    captain_id, status, origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, corridor_h3_cells, polyline, route_signature, route_source, route_version,
    distance_meters, duration_seconds, heading_degrees, passenger_seat_capacity, available_passenger_seats,
    pricing_snapshot, shared_discount_matrix, is_private_offplatform, idempotency_key
  ) values (
    p_captain_id, 'OPEN', p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    v_origin_h3, v_dest_h3, p_corridor_h3_cells, p_polyline, v_sig, p_route_source, p_route_version,
    p_distance_meters, p_duration_seconds, p_heading_degrees, p_passenger_seat_capacity, p_passenger_seat_capacity,
    v_enriched_pricing, p_shared_discount_matrix, coalesce(p_is_private_offplatform, false), v_idem
  ) returning * into v_trip;

  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id, is_private_offplatform, last_verified_at, updated_at)
  values (p_captain_id, case when v_trip.is_private_offplatform then 'OFFLINE_PRIVATE_TRIP' else 'AVAILABLE' end, v_trip.id, v_trip.is_private_offplatform, now(), now())
  on conflict (captain_id) do update set
    vehicle_state = excluded.vehicle_state, active_trip_id = excluded.active_trip_id,
    is_private_offplatform = excluded.is_private_offplatform, last_verified_at = now(), updated_at = now();

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'CREATE_TRIP_ATOMIC', 'coride_trip', v_trip.id, 'OPEN',
    jsonb_build_object('seat_capacity', p_passenger_seat_capacity, 'corridor_cell_count', v_corridor_len,
      'route_signature', v_sig, 'is_private_offplatform', v_trip.is_private_offplatform,
      'currency_code', v_currency, 'minor_units_per_major', v_scale, 'agreement_channel', 'VERBAL_OFF_SYSTEM'));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'trip_id', v_trip.id, 'status', v_trip.status,
    'available_passenger_seats', v_trip.available_passenger_seats, 'route_signature', v_sig,
    'currency_code', v_currency, 'minor_units_per_major', v_scale);
end; $$;

-- 2. Fix Bug #4: Close 72h purge gaps for CONFIRMED scheduled_pool rows & abandoned OPEN/DRAFT trips
create or replace function public.coride_purge_expired_72h_records(
  p_cutoff_hours integer default 72, p_batch_limit integer default 500
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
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
    where t.status in ('COMPLETED', 'CANCELLED', 'OPEN', 'DRAFT') and t.updated_at < v_cutoff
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
    where sp.pool_status in ('EXPIRED', 'CANCELLED', 'CONFIRMED')
      and coalesce(sp.expires_at, sp.desired_departure_at, sp.created_at) < v_cutoff
    order by sp.created_at asc limit v_limit
  )
  delete from public.coride_scheduled_pool sp using doomed_pool dp where sp.id = dp.id;
  get diagnostics v_pool_deleted = row_count;

  if (v_trips_deleted + v_pool_deleted) > 0 then
    insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
    values (null, 'PURGE_EXPIRED_72H_RECORDS', 'coride_purge_batch', gen_random_uuid(), 'PURGED',
      jsonb_build_object('cutoff_hours', v_hours, 'trips_deleted', v_trips_deleted,
        'scheduled_pool_deleted', v_pool_deleted, 'audit_events_preserved', true));
  end if;
  return jsonb_build_object('ok', true, 'cutoff_hours', v_hours, 'trips_deleted', v_trips_deleted,
    'scheduled_pool_deleted', v_pool_deleted, 'audit_events_preserved', true);
end; $$;

-- 3. Fix Bug #5: Captain-ownership-enforced 17-arg coride_upsert_leg_statement_atomic (preserves 16-arg b14)
create or replace function public.coride_upsert_leg_statement_atomic(
  p_trip_id uuid, p_reservation_id uuid, p_passenger_id uuid, p_pickup_order integer, p_dropoff_order integer,
  p_pickup_lat double precision, p_pickup_lng double precision, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_solo_distance_meters integer, p_shared_distance_meters integer,
  p_solo_duration_seconds integer, p_shared_duration_seconds integer,
  p_applied_discount_percent numeric, p_trip_started_at timestamptz, p_trip_completed_at timestamptz,
  p_captain_id uuid
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype;
  v_existing_started timestamptz; v_effective_started timestamptz; v_leg_id uuid;
  v_total_dist integer; v_total_dur integer; v_calc jsonb; v_agree_ver text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_captain_id is null then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  if p_pickup_order is null or p_dropoff_order is null or p_pickup_order < 1 or p_dropoff_order <= p_pickup_order then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_ORDER');
  end if;
  if coalesce(p_solo_distance_meters, -1) < 0 or coalesce(p_shared_distance_meters, -1) < 0
     or coalesce(p_solo_duration_seconds, -1) < 0 or coalesce(p_shared_duration_seconds, -1) < 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_METRICS');
  end if;
  if p_applied_discount_percent is null or p_applied_discount_percent < 0 or p_applied_discount_percent > 100 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_DISCOUNT_PERCENT');
  end if;
  if p_pickup_lat not between -90 and 90 or p_pickup_lng not between -180 and 180
     or p_dropoff_lat not between -90 and 90 or p_dropoff_lng not between -180 and 180 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COORDINATES');
  end if;

  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
  if v_trip.captain_id <> p_captain_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN'); end if;
  select * into v_res from public.coride_reservations where id = p_reservation_id for update;
  if not found or v_res.trip_id <> p_trip_id or v_res.passenger_id <> p_passenger_id then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_MISMATCH');
  end if;
  if v_res.commitment_stage not in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP', 'COMPLETED') then
    return jsonb_build_object('ok', false, 'code', 'RESERVATION_NOT_ACTIVE');
  end if;

  select trip_started_at into v_existing_started from public.coride_legs where reservation_id = p_reservation_id;
  v_effective_started := coalesce(p_trip_started_at, v_existing_started);
  if p_trip_completed_at is not null and (v_effective_started is null or p_trip_completed_at < v_effective_started) then
    return jsonb_build_object('ok', false, 'code', 'INVALID_LEG_TIMESTAMPS');
  end if;

  v_total_dist := p_solo_distance_meters + p_shared_distance_meters;
  v_total_dur := p_solo_duration_seconds + p_shared_duration_seconds;
  v_calc := public.coride_compute_leg_fare_minor(
    v_trip.pricing_snapshot, p_solo_distance_meters, p_shared_distance_meters,
    p_solo_duration_seconds, p_shared_duration_seconds, p_applied_discount_percent
  );
  v_agree_ver := coalesce(nullif(btrim(v_res.passenger_consent_snapshot->>'agreementVersion'), ''), v_trip.pricing_snapshot->>'agreementVersion', 'v1');

  insert into public.coride_legs (
    trip_id, reservation_id, passenger_id, pickup_order, dropoff_order,
    pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, leg_distance_meters, leg_duration_seconds,
    solo_distance_meters, shared_distance_meters, solo_duration_seconds, shared_duration_seconds,
    base_fare_minor, applied_discount_percent, final_fare_minor, currency_code, minor_units_per_major, agreement_version,
    trip_started_at, trip_completed_at
  ) values (
    p_trip_id, p_reservation_id, p_passenger_id, p_pickup_order, p_dropoff_order,
    p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng, v_total_dist, v_total_dur,
    p_solo_distance_meters, p_shared_distance_meters, p_solo_duration_seconds, p_shared_duration_seconds,
    (v_calc->>'base_fare_minor')::bigint, (v_calc->>'applied_discount_percent')::numeric, (v_calc->>'final_fare_minor')::bigint,
    v_calc->>'currency_code', (v_calc->>'minor_units_per_major')::integer, v_agree_ver,
    p_trip_started_at, p_trip_completed_at
  ) on conflict (reservation_id) do update set
    pickup_order = excluded.pickup_order, dropoff_order = excluded.dropoff_order,
    leg_distance_meters = excluded.leg_distance_meters, leg_duration_seconds = excluded.leg_duration_seconds,
    solo_distance_meters = excluded.solo_distance_meters, shared_distance_meters = excluded.shared_distance_meters,
    solo_duration_seconds = excluded.solo_duration_seconds, shared_duration_seconds = excluded.shared_duration_seconds,
    base_fare_minor = excluded.base_fare_minor, applied_discount_percent = excluded.applied_discount_percent,
    final_fare_minor = excluded.final_fare_minor, currency_code = excluded.currency_code,
    minor_units_per_major = excluded.minor_units_per_major, agreement_version = excluded.agreement_version,
    trip_started_at = coalesce(excluded.trip_started_at, public.coride_legs.trip_started_at),
    trip_completed_at = coalesce(excluded.trip_completed_at, public.coride_legs.trip_completed_at)
  returning id into v_leg_id;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_captain_id, 'UPSERT_LEG_STATEMENT_ATOMIC', 'coride_leg', v_leg_id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'base_fare_minor', (v_calc->>'base_fare_minor')::bigint,
      'final_fare_minor', (v_calc->>'final_fare_minor')::bigint, 'currency_code', v_calc->>'currency_code',
      'platform_commission_minor', 0, 'platform_penalty_minor', 0));
  return jsonb_build_object('ok', true, 'leg_id', v_leg_id, 'statement_calc', v_calc);
end; $$;

revoke all on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text) from public, anon, authenticated;
grant execute on function public.coride_create_trip_atomic(uuid, double precision, double precision, double precision, double precision, text, text, text[], text, text, text, integer, integer, double precision, integer, jsonb, jsonb, boolean, text) to service_role;
revoke all on function public.coride_purge_expired_72h_records(integer, integer) from public, anon, authenticated;
grant execute on function public.coride_purge_expired_72h_records(integer, integer) to service_role;
revoke all on function public.coride_upsert_leg_statement_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, integer, integer, numeric, timestamptz, timestamptz, uuid) from public, anon, authenticated;
grant execute on function public.coride_upsert_leg_statement_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, integer, integer, numeric, timestamptz, timestamptz, uuid) to service_role;
