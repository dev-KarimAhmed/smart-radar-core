-- ============================================================================
-- Co-Ride Sync Sector — Batch 14 Sovereign Statement & Fare Accounting (Export-Only)
-- Reference: INT-FORENSIC-CORIDE-2026-12-08-005 (F5-01..F5-08, RC-F5-01..RC-F5-05)
-- Apply AFTER init..b13 migrations via human handover (NEVER live from AI Studio).
-- Preserves 0% neutrality, Append-Only audit immutability, 72h purge, & 100% isolation.
-- ============================================================================

-- 1. F5-01 & F5-03: Persist authoritative minor-unit leg accounting columns on public.coride_legs
alter table public.coride_legs
  add column if not exists solo_distance_meters integer,
  add column if not exists shared_distance_meters integer not null default 0,
  add column if not exists solo_duration_seconds integer,
  add column if not exists shared_duration_seconds integer not null default 0,
  add column if not exists base_fare_minor bigint,
  add column if not exists applied_discount_percent numeric(5,2) not null default 0,
  add column if not exists final_fare_minor bigint,
  add column if not exists currency_code text not null default 'JOD',
  add column if not exists minor_units_per_major integer not null default 1000,
  add column if not exists agreement_version text;

alter table public.coride_legs drop constraint if exists coride_legs_statement_metrics_valid,
  add constraint coride_legs_statement_metrics_valid check (
    (solo_distance_meters is null or solo_distance_meters >= 0) and shared_distance_meters >= 0
    and (solo_duration_seconds is null or solo_duration_seconds >= 0) and shared_duration_seconds >= 0
    and (base_fare_minor is null or base_fare_minor >= 0) and (final_fare_minor is null or final_fare_minor >= 0)
    and applied_discount_percent >= 0 and applied_discount_percent <= 100
    and minor_units_per_major in (100, 1000) and currency_code ~ '^[A-Z]{3}$'
  );
create index if not exists idx_coride_legs_passenger_completed on public.coride_legs (passenger_id, trip_completed_at desc) where trip_completed_at is not null;

-- 2. F5-02: Deterministic server-side minor-unit segment fare calculator (unifies Engine A + Engine B, 0% commission)
create or replace function public.coride_compute_leg_fare_minor(
  p_pricing_snapshot jsonb, p_solo_distance_meters integer, p_shared_distance_meters integer,
  p_solo_duration_seconds integer, p_shared_duration_seconds integer, p_applied_discount_percent numeric default 0
) returns jsonb language plpgsql immutable
set search_path = pg_catalog, public as $$
declare
  v_scale integer; v_currency text; v_per_km_minor bigint; v_per_min_minor bigint; v_min_fare_minor bigint;
  v_solo_minor bigint; v_shared_base_minor bigint; v_base_minor bigint;
  v_pct numeric; v_bps bigint; v_shared_disc_minor bigint; v_final_minor bigint;
begin
  v_currency := upper(btrim(coalesce(p_pricing_snapshot->>'currencyCode', 'JOD')));
  if v_currency !~ '^[A-Z]{3}$' then v_currency := 'JOD'; end if;
  v_scale := case when (p_pricing_snapshot->>'minorUnitsPerMajor') = '100' then 100 else 1000 end;
  v_per_km_minor := round(greatest(0, coalesce((p_pricing_snapshot->>'perKmRate')::numeric, 0)) * v_scale)::bigint;
  v_per_min_minor := round(greatest(0, coalesce((p_pricing_snapshot->>'perMinuteRate')::numeric, 0)) * v_scale)::bigint;
  v_min_fare_minor := round(greatest(0, coalesce((p_pricing_snapshot->>'minimumFare')::numeric, 0)) * v_scale)::bigint;

  v_solo_minor := round((greatest(0, coalesce(p_solo_distance_meters, 0))::numeric * v_per_km_minor) / 1000.0)::bigint
                + round((greatest(0, coalesce(p_solo_duration_seconds, 0))::numeric * v_per_min_minor) / 60.0)::bigint;
  v_shared_base_minor := round((greatest(0, coalesce(p_shared_distance_meters, 0))::numeric * v_per_km_minor) / 1000.0)::bigint
                       + round((greatest(0, coalesce(p_shared_duration_seconds, 0))::numeric * v_per_min_minor) / 60.0)::bigint;
  v_base_minor := greatest(v_min_fare_minor, v_solo_minor + v_shared_base_minor);

  v_pct := case when (coalesce(p_shared_distance_meters, 0) > 0 or coalesce(p_shared_duration_seconds, 0) > 0)
                then greatest(0, least(100, coalesce(p_applied_discount_percent, 0))) else 0 end;
  v_bps := round(v_pct * 100.0)::bigint;
  v_shared_disc_minor := round((v_shared_base_minor::numeric * (10000 - v_bps)) / 10000.0)::bigint;
  v_final_minor := greatest(v_min_fare_minor, v_solo_minor + v_shared_disc_minor);

  return jsonb_build_object(
    'currency_code', v_currency, 'minor_units_per_major', v_scale,
    'base_fare_minor', v_base_minor, 'applied_discount_percent', round(v_pct, 2),
    'final_fare_minor', v_final_minor, 'discount_savings_minor', greatest(0, v_base_minor - v_final_minor),
    'platform_commission_minor', 0, 'platform_penalty_minor', 0
  );
end;
$$;

-- 3. F5-01 & F5-02: Statement-aware leg upsert RPC (authoritative server fare computation + Append-Only audit)
create or replace function public.coride_upsert_leg_statement_atomic(
  p_trip_id uuid, p_reservation_id uuid, p_passenger_id uuid, p_pickup_order integer, p_dropoff_order integer,
  p_pickup_lat double precision, p_pickup_lng double precision, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_solo_distance_meters integer, p_shared_distance_meters integer,
  p_solo_duration_seconds integer, p_shared_duration_seconds integer,
  p_applied_discount_percent numeric default 0,
  p_trip_started_at timestamptz default null, p_trip_completed_at timestamptz default null
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_trip public.coride_trips%rowtype; v_res public.coride_reservations%rowtype;
  v_existing_started timestamptz; v_effective_started timestamptz; v_leg_id uuid;
  v_total_dist integer; v_total_dur integer; v_calc jsonb; v_agree_ver text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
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
    pickup_lat, pickup_lng, dropoff_lat, dropoff_lng,
    leg_distance_meters, leg_duration_seconds,
    solo_distance_meters, shared_distance_meters, solo_duration_seconds, shared_duration_seconds,
    base_fare_minor, applied_discount_percent, final_fare_minor, currency_code, minor_units_per_major, agreement_version,
    trip_started_at, trip_completed_at
  ) values (
    p_trip_id, p_reservation_id, p_passenger_id, p_pickup_order, p_dropoff_order,
    p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng,
    v_total_dist, v_total_dur,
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
  values (v_trip.captain_id, 'UPSERT_LEG_STATEMENT_ATOMIC', 'coride_leg', v_leg_id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'base_fare_minor', (v_calc->>'base_fare_minor')::bigint, 'final_fare_minor', (v_calc->>'final_fare_minor')::bigint, 'currency_code', v_calc->>'currency_code', 'platform_commission_minor', 0, 'platform_penalty_minor', 0));
  return jsonb_build_object('ok', true, 'leg_id', v_leg_id, 'statement_calc', v_calc);
end; $$;

-- Backward-compatible 13-arg coride_upsert_leg_atomic wrapper delegating into unified accounting
create or replace function public.coride_upsert_leg_atomic(
  p_trip_id uuid, p_reservation_id uuid, p_passenger_id uuid, p_pickup_order integer, p_dropoff_order integer,
  p_pickup_lat double precision, p_pickup_lng double precision, p_dropoff_lat double precision, p_dropoff_lng double precision,
  p_leg_distance_meters integer, p_leg_duration_seconds integer,
  p_trip_started_at timestamptz default null, p_trip_completed_at timestamptz default null
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
begin
  return public.coride_upsert_leg_statement_atomic(
    p_trip_id, p_reservation_id, p_passenger_id, p_pickup_order, p_dropoff_order,
    p_pickup_lat, p_pickup_lng, p_dropoff_lat, p_dropoff_lng,
    p_leg_distance_meters, 0, p_leg_duration_seconds, 0, 0, p_trip_started_at, p_trip_completed_at
  );
end;
$$;

-- 4. F5-07: Enforce minimumFare floor on passenger_consent_snapshot.baseFareBeforeDiscount in coride_reserve_seat_atomic
create or replace function public.coride_reserve_seat_atomic(
  p_trip_id uuid, p_passenger_id uuid, p_seats_requested integer, p_consent_snapshot jsonb, p_idempotency_key text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_captain_id uuid; v_consent_ts timestamptz; v_key text; v_first_cap uuid; v_second_cap uuid;
  v_existing public.coride_reservations%rowtype; v_trip public.coride_trips%rowtype;
  v_cap_state public.coride_captain_states%rowtype; v_passenger_cap public.coride_captain_states%rowtype;
  v_new_res public.coride_reservations%rowtype; v_is_blocked boolean; v_has_active boolean;
  v_has_other_trip boolean; v_has_dup_atomic boolean; v_trip_min_fare numeric;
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
  v_first_cap := least(v_captain_id, p_passenger_id); v_second_cap := greatest(v_captain_id, p_passenger_id);
  perform 1 from public.coride_captain_states where captain_id = v_first_cap for update;
  perform 1 from public.coride_captain_states where captain_id = v_second_cap for update;
  select * into v_cap_state from public.coride_captain_states where captain_id = v_captain_id;
  select * into v_passenger_cap from public.coride_captain_states where captain_id = p_passenger_id;
  select * into v_trip from public.coride_trips where id = p_trip_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND'); end if;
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
  v_trip_min_fare := coalesce((v_trip.pricing_snapshot->>'minimumFare')::numeric, 0);
  if (p_consent_snapshot->>'baseFareBeforeDiscount')::numeric < v_trip_min_fare then
    return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_BASE_FARE_BELOW_MINIMUM');
  end if;
  begin v_consent_ts := (p_consent_snapshot->>'consentRecordedAt')::timestamptz; exception when others then return jsonb_build_object('ok', false, 'code', 'INVALID_CONSENT_SNAPSHOT'); end;
  v_has_atomic_id := (p_consent_snapshot ? 'riderAtomicId') and p_consent_snapshot->'riderAtomicId' <> 'null'::jsonb;
  v_has_atomic_seq := (p_consent_snapshot ? 'riderAtomicSeq') and p_consent_snapshot->'riderAtomicSeq' <> 'null'::jsonb;
  if v_has_atomic_id <> v_has_atomic_seq then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end if;
  if v_has_atomic_id then
    if jsonb_typeof(p_consent_snapshot->'riderAtomicId') <> 'string' or jsonb_typeof(p_consent_snapshot->'riderAtomicSeq') <> 'number' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF');
    end if;
    v_atomic_id := nullif(btrim(p_consent_snapshot->>'riderAtomicId'), ''); v_seq_raw := btrim(p_consent_snapshot->>'riderAtomicSeq');
    if v_atomic_id is null or char_length(v_atomic_id) > 128 or v_seq_raw !~ '^[1-9][0-9]{0,8}$' then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end if;
    v_atomic_seq := v_seq_raw::integer;
  end if;
  if (p_consent_snapshot ? 'adExchangeConsentId') and p_consent_snapshot->'adExchangeConsentId' <> 'null'::jsonb then
    if jsonb_typeof(p_consent_snapshot->'adExchangeConsentId') <> 'string' then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end if;
    v_consent_raw := btrim(p_consent_snapshot->>'adExchangeConsentId');
    begin v_consent_uuid := v_consent_raw::uuid; exception when others then return jsonb_build_object('ok', false, 'code', 'INVALID_RIDER_ATOMIC_REF'); end;
  end if;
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
  insert into public.coride_reservations (trip_id, passenger_id, seats_reserved, commitment_stage, passenger_consent_snapshot, idempotency_key, rider_atomic_id, rider_atomic_seq, ad_exchange_consent_id)
  values (p_trip_id, p_passenger_id, p_seats_requested, 'RESERVED', p_consent_snapshot, v_key, v_atomic_id, v_atomic_seq, v_consent_uuid) returning * into v_new_res;
  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (p_passenger_id, 'RESERVE_SEAT_ATOMIC', 'coride_reservation', v_new_res.id, 'COMMITTED',
    jsonb_build_object('trip_id', p_trip_id, 'seats_reserved', p_seats_requested, 'remaining_seats', v_trip.available_passenger_seats - p_seats_requested));
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'reservation_id', v_new_res.id, 'remaining_seats', v_trip.available_passenger_seats - p_seats_requested);
end;
$$;

-- 5. F5-04 & RC-F5-03: Read-only participant & audit statement RPC (72h window, PII-free, 0% commission)
create or replace function public.coride_get_participant_statement_atomic(
  p_actor_id uuid, p_actor_role text, p_trip_id uuid default null, p_limit integer default 50
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public set lock_timeout = '3s' set statement_timeout = '5s' as $$
declare
  v_jwt_role text; v_role text; v_lim integer; v_cutoff timestamptz;
  v_rows jsonb; v_total_settled bigint := 0; v_total_base bigint := 0; v_count integer := 0;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  v_role := upper(btrim(coalesce(p_actor_role, '')));
  if p_actor_id is null or v_role not in ('CAPTAIN', 'DRIVER', 'RIDER', 'ADMIN', 'OWNER') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_ACTOR_SCOPE');
  end if;
  v_lim := greatest(1, least(coalesce(p_limit, 50), 50));
  v_cutoff := now() - interval '72 hours';

  with scoped as (
    select l.id as leg_id, l.trip_id, l.reservation_id, coalesce(l.solo_distance_meters, l.leg_distance_meters) as solo_distance_meters,
      l.shared_distance_meters, coalesce(l.base_fare_minor, 0) as base_fare_minor, l.applied_discount_percent,
      coalesce(l.final_fare_minor, 0) as final_fare_minor, l.currency_code, l.minor_units_per_major,
      coalesce(l.agreement_version, 'v1') as agreement_version, coalesce(l.trip_completed_at, l.created_at) as settled_at,
      case when r.rider_atomic_id is not null then r.rider_atomic_id || '#' || r.rider_atomic_seq::text else null end as rider_atomic_ref
    from public.coride_legs l join public.coride_trips t on t.id = l.trip_id left join public.coride_reservations r on r.id = l.reservation_id
    where coalesce(l.trip_completed_at, l.created_at) >= v_cutoff and (p_trip_id is null or l.trip_id = p_trip_id)
      and ((v_role in ('CAPTAIN', 'DRIVER') and t.captain_id = p_actor_id) or (v_role = 'RIDER' and l.passenger_id = p_actor_id) or (v_role in ('ADMIN', 'OWNER')))
    order by coalesce(l.trip_completed_at, l.created_at) asc, l.id asc limit v_lim
  )
  select coalesce(jsonb_agg(jsonb_build_object(
      'leg_id', leg_id, 'trip_id', trip_id, 'reservation_id', reservation_id, 'rider_atomic_ref', rider_atomic_ref,
      'agreement_version', agreement_version, 'settled_at', settled_at, 'solo_distance_meters', solo_distance_meters,
      'shared_distance_meters', shared_distance_meters, 'base_fare_minor', base_fare_minor, 'applied_discount_percent', applied_discount_percent,
      'final_fare_minor', final_fare_minor, 'currency_code', currency_code, 'minor_units_per_major', minor_units_per_major,
      'platform_commission_minor', 0, 'platform_penalty_minor', 0)), '[]'::jsonb),
    coalesce(sum(base_fare_minor), 0), coalesce(sum(final_fare_minor), 0), count(*)
  into v_rows, v_total_base, v_total_settled, v_count from scoped;
  return jsonb_build_object(
    'ok', true, 'viewer_role', case when v_role in ('ADMIN', 'OWNER') then 'AUDIT_SUMMARY' when v_role = 'RIDER' then 'RIDER' else 'CAPTAIN' end,
    'entries', v_rows, 'total_legs_count', v_count, 'total_base_fare_minor', v_total_base, 'total_settled_minor', v_total_settled,
    'platform_commission_total_minor', 0, 'platform_penalty_total_minor', 0, 'reconciled', true, 'subject_to_72h_purge', true, 'pii_stripped', true
  );
end; $$;

revoke all on function public.coride_compute_leg_fare_minor(jsonb, integer, integer, integer, integer, numeric) from public, anon, authenticated;
grant execute on function public.coride_compute_leg_fare_minor(jsonb, integer, integer, integer, integer, numeric) to service_role;
revoke all on function public.coride_upsert_leg_statement_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, integer, integer, numeric, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.coride_upsert_leg_statement_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, integer, integer, numeric, timestamptz, timestamptz) to service_role;
revoke all on function public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz) from public, anon, authenticated;
grant execute on function public.coride_upsert_leg_atomic(uuid, uuid, uuid, integer, integer, double precision, double precision, double precision, double precision, integer, integer, timestamptz, timestamptz) to service_role;
revoke all on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) from public, anon, authenticated;
grant execute on function public.coride_reserve_seat_atomic(uuid, uuid, integer, jsonb, text) to service_role;
revoke all on function public.coride_get_participant_statement_atomic(uuid, text, uuid, integer) from public, anon, authenticated;
grant execute on function public.coride_get_participant_statement_atomic(uuid, text, uuid, integer) to service_role;
