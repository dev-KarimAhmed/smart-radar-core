-- ============================================================================
-- Co-Ride Sync Sector — Batch 7 Scheduled Pool & Options Hardening (Export-Only)
-- Reference: OP-CORIDE-0026 (Law 99 / Protocol 14 / Protocol 16)
-- Apply AFTER init, b15, b3, b4, b5, and b6 via human handover (NEVER live from AI Studio).
-- Strictly preserves the 6-160h scheduled pool window, zero early captain freeze,
-- actual-departure pricing, 0% system discounts, and 72h purge isolation.
-- ============================================================================

-- 1. Add scheduled pool lock/confirmation columns
alter table public.coride_scheduled_pool
  add column if not exists locked_captain_id uuid,
  add column if not exists confirmed_trip_id uuid references public.coride_trips(id) on delete set null,
  add column if not exists confirmed_reservation_id uuid references public.coride_reservations(id) on delete set null;

-- 2. Enforce table-level requested_seats sanity cap (1..8, PEND-CORIDE-01)
do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.coride_scheduled_pool'::regclass
      and conname = 'coride_pool_seats_sanity_cap'
  ) then
    alter table public.coride_scheduled_pool
      add constraint coride_pool_seats_sanity_cap check (requested_seats >= 1 and requested_seats <= 8);
  end if;
end;
$$;

-- 3. Prevent duplicate active scheduled pool rows for the same requester & desired departure
create unique index if not exists idx_coride_pool_active_requester_departure
  on public.coride_scheduled_pool (requester_id, desired_departure_at)
  where pool_status in ('POOLED', 'RIDER_CONFIRM_WINDOW', 'CAPTAIN_LOCK_WINDOW', 'CONFIRMED');

-- 4. Upgrade public.coride_enqueue_scheduled_pool_atomic with >=100m Haversine & duplicate-active guards
create or replace function public.coride_enqueue_scheduled_pool_atomic(
  p_requester_id uuid, p_desired_departure_at timestamptz,
  p_origin_lat double precision, p_origin_lng double precision,
  p_destination_lat double precision, p_destination_lng double precision,
  p_origin_h3 text, p_destination_h3 text, p_requested_seats integer, p_idempotency_key text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_existing public.coride_scheduled_pool%rowtype; v_row public.coride_scheduled_pool%rowtype;
  v_dlat double precision; v_dlng double precision; v_a double precision; v_dist_m double precision;
  v_has_active_dup boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_idempotency_key is null or btrim(p_idempotency_key) = '' then return jsonb_build_object('ok', false, 'code', 'MISSING_IDEMPOTENCY_KEY'); end if;
  if p_requested_seats is null or p_requested_seats < 1 or p_requested_seats > 8 then return jsonb_build_object('ok', false, 'code', 'INVALID_SEATS_REQUESTED'); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_idempotency_key, 3));

  select * into v_existing from public.coride_scheduled_pool where idempotency_key = p_idempotency_key;
  if found then
    if v_existing.requester_id <> p_requester_id then return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_KEY_CONFLICT'); end if;
    if v_existing.desired_departure_at <> p_desired_departure_at or v_existing.requested_seats <> p_requested_seats
       or v_existing.origin_h3 <> btrim(p_origin_h3) or v_existing.destination_h3 <> btrim(p_destination_h3) then
      return jsonb_build_object('ok', false, 'code', 'IDEMPOTENCY_PAYLOAD_MISMATCH');
    end if;
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_existing.id, 'pool_status', v_existing.pool_status);
  end if;

  if p_desired_departure_at is null or p_desired_departure_at < now() + interval '6 hours' or p_desired_departure_at > now() + interval '160 hours' then
    return jsonb_build_object('ok', false, 'code', 'OUTSIDE_SCHEDULED_WINDOW_6_160H');
  end if;
  if p_origin_lat not between -90 and 90 or p_origin_lng not between -180 and 180
     or p_destination_lat not between -90 and 90 or p_destination_lng not between -180 and 180
     or nullif(btrim(coalesce(p_origin_h3, '')), '') is null or nullif(btrim(coalesce(p_destination_h3, '')), '') is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_COORDINATES_OR_H3');
  end if;

  v_dlat := radians(p_destination_lat - p_origin_lat);
  v_dlng := radians(p_destination_lng - p_origin_lng);
  v_a := power(sin(v_dlat / 2.0), 2) + cos(radians(p_origin_lat)) * cos(radians(p_destination_lat)) * power(sin(v_dlng / 2.0), 2);
  v_dist_m := 6371000.0 * 2.0 * asin(least(1.0, sqrt(greatest(0.0, v_a))));
  if v_dist_m < 100.0 then
    return jsonb_build_object('ok', false, 'code', 'ORIGIN_DESTINATION_TOO_CLOSE');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_requester_id::text || ':' || p_desired_departure_at::text, 31));
  select exists (
    select 1 from public.coride_scheduled_pool sp
    where sp.requester_id = p_requester_id and sp.desired_departure_at = p_desired_departure_at
      and sp.pool_status in ('POOLED', 'RIDER_CONFIRM_WINDOW', 'CAPTAIN_LOCK_WINDOW', 'CONFIRMED')
  ) into v_has_active_dup;
  if v_has_active_dup then
    return jsonb_build_object('ok', false, 'code', 'DUPLICATE_ACTIVE_SCHEDULED_REQUEST');
  end if;

  insert into public.coride_scheduled_pool (
    requester_id, desired_departure_at, expires_at, next_transition_at,
    origin_lat, origin_lng, destination_lat, destination_lng,
    origin_h3, destination_h3, requested_seats, pool_status, idempotency_key
  ) values (
    p_requester_id, p_desired_departure_at, p_desired_departure_at, p_desired_departure_at - interval '90 minutes',
    p_origin_lat, p_origin_lng, p_destination_lat, p_destination_lng,
    btrim(p_origin_h3), btrim(p_destination_h3), p_requested_seats, 'POOLED', p_idempotency_key
  ) returning * into v_row;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_requester_id, 'ENQUEUE_SCHEDULED_POOL_ATOMIC', 'coride_scheduled_pool', v_row.id, 'POOLED',
    jsonb_build_object('desired_departure_at', v_row.desired_departure_at, 'requested_seats', p_requested_seats, 'isolated_from_72h_purge', true)
  );
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', v_row.pool_status);
end;
$$;

-- 5. Atomic Rider Confirmation RPC (90-60 minutes before departure, service_role only)
create or replace function public.coride_confirm_scheduled_rider_atomic(
  p_pool_id uuid, p_requester_id uuid
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_row public.coride_scheduled_pool%rowtype; v_mins_left double precision;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_pool_id is null or p_requester_id is null then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT'); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_pool_id::text, 4));
  select * into v_row from public.coride_scheduled_pool where id = p_pool_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'POOL_NOT_FOUND'); end if;
  if v_row.requester_id <> p_requester_id then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_REQUESTER'); end if;
  if v_row.pool_status in ('CANCELLED', 'EXPIRED') then return jsonb_build_object('ok', false, 'code', 'POOL_TERMINAL_STATE'); end if;
  if v_row.rider_confirmed_at is not null then
    return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_row.id, 'pool_status', v_row.pool_status, 'freeze_captain_early', false);
  end if;

  v_mins_left := extract(epoch from (v_row.desired_departure_at - now())) / 60.0;
  if v_mins_left > 90.0 or v_mins_left < 60.0 then
    return jsonb_build_object('ok', false, 'code', 'OUTSIDE_RIDER_CONFIRM_WINDOW_90_60M');
  end if;

  update public.coride_scheduled_pool
  set pool_status = 'RIDER_CONFIRM_WINDOW',
      rider_confirmed_at = now(),
      next_transition_at = desired_departure_at - interval '45 minutes',
      lease_until = null
  where id = p_pool_id returning * into v_row;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_requester_id, 'CONFIRM_SCHEDULED_RIDER_ATOMIC', 'coride_scheduled_pool', v_row.id, 'RIDER_CONFIRMED',
    jsonb_build_object('next_transition_at', v_row.next_transition_at, 'freeze_captain_early', false)
  );
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', v_row.pool_status, 'freeze_captain_early', false);
end;
$$;

-- 6. Atomic Captain Lock RPC (45-30 minutes before departure, requires rider confirm + user_blocks check)
create or replace function public.coride_lock_scheduled_captain_atomic(
  p_pool_id uuid, p_captain_id uuid, p_trip_id uuid, p_reservation_id uuid
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_row public.coride_scheduled_pool%rowtype; v_mins_left double precision; v_is_blocked boolean;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_pool_id is null or p_captain_id is null or p_trip_id is null or p_reservation_id is null then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  perform pg_advisory_xact_lock(hashtextextended(p_pool_id::text, 4));
  select * into v_row from public.coride_scheduled_pool where id = p_pool_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'POOL_NOT_FOUND'); end if;
  if v_row.pool_status in ('CANCELLED', 'EXPIRED') then return jsonb_build_object('ok', false, 'code', 'POOL_TERMINAL_STATE'); end if;
  if v_row.pool_status = 'CONFIRMED' and v_row.captain_locked_at is not null then
    if v_row.locked_captain_id = p_captain_id and v_row.confirmed_trip_id = p_trip_id and v_row.confirmed_reservation_id = p_reservation_id then
      return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_row.id, 'pool_status', v_row.pool_status, 'pricing_computed_at_actual_departure', true);
    end if;
    return jsonb_build_object('ok', false, 'code', 'ALREADY_LOCKED_BY_ANOTHER_CAPTAIN');
  end if;
  if v_row.rider_confirmed_at is null then return jsonb_build_object('ok', false, 'code', 'RIDER_CONFIRMATION_REQUIRED'); end if;
  if v_row.requester_id = p_captain_id then return jsonb_build_object('ok', false, 'code', 'SELF_RESERVATION_FORBIDDEN'); end if;

  select exists (
    select 1 from public.user_blocks b
    where (b.blocker_id = p_captain_id and b.blocked_id = v_row.requester_id)
       or (b.blocker_id = v_row.requester_id and b.blocked_id = p_captain_id)
  ) into v_is_blocked;
  if v_is_blocked then return jsonb_build_object('ok', false, 'code', 'BLOCKED_PAIR'); end if;

  v_mins_left := extract(epoch from (v_row.desired_departure_at - now())) / 60.0;
  if v_mins_left > 45.0 or v_mins_left < 30.0 then
    return jsonb_build_object('ok', false, 'code', 'OUTSIDE_CAPTAIN_LOCK_WINDOW_45_30M');
  end if;

  update public.coride_scheduled_pool
  set pool_status = 'CONFIRMED',
      captain_locked_at = now(),
      locked_captain_id = p_captain_id,
      confirmed_trip_id = p_trip_id,
      confirmed_reservation_id = p_reservation_id,
      next_transition_at = null,
      lease_until = null
  where id = p_pool_id returning * into v_row;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_captain_id, 'LOCK_SCHEDULED_CAPTAIN_ATOMIC', 'coride_scheduled_pool', v_row.id, 'CONFIRMED',
    jsonb_build_object('trip_id', p_trip_id, 'reservation_id', p_reservation_id, 'pricing_computed_at_actual_departure', true, 'platform_imposed_discount_percent', 0)
  );
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', v_row.pool_status, 'pricing_computed_at_actual_departure', true);
end;
$$;

-- 7. Atomic Scheduled Pool Expiration RPC (closes missed confirmation/lock windows cleanly)
create or replace function public.coride_expire_scheduled_pool_atomic(
  p_pool_id uuid, p_reason text default 'WINDOW_MISSED'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_jwt_role text; v_row public.coride_scheduled_pool%rowtype; v_reason text;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER'); end if;
  if p_pool_id is null then return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT'); end if;

  perform pg_advisory_xact_lock(hashtextextended(p_pool_id::text, 4));
  select * into v_row from public.coride_scheduled_pool where id = p_pool_id for update;
  if not found then return jsonb_build_object('ok', false, 'code', 'POOL_NOT_FOUND'); end if;
  if v_row.pool_status = 'EXPIRED' then return jsonb_build_object('ok', true, 'idempotent_replay', true, 'pool_id', v_row.id, 'pool_status', 'EXPIRED'); end if;
  if v_row.pool_status in ('CONFIRMED', 'CANCELLED') then return jsonb_build_object('ok', false, 'code', 'POOL_CANNOT_EXPIRE_FROM_STATE'); end if;

  if not (
    now() >= v_row.expires_at
    or (v_row.rider_confirmed_at is null and now() > v_row.desired_departure_at - interval '60 minutes')
    or (v_row.captain_locked_at is null and now() > v_row.desired_departure_at - interval '30 minutes')
  ) then
    return jsonb_build_object('ok', false, 'code', 'NOT_ELIGIBLE_FOR_EXPIRATION');
  end if;

  v_reason := coalesce(nullif(btrim(p_reason), ''), 'WINDOW_MISSED');
  update public.coride_scheduled_pool
  set pool_status = 'EXPIRED', next_transition_at = null, lease_until = null
  where id = p_pool_id returning * into v_row;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    v_row.requester_id, 'EXPIRE_SCHEDULED_POOL_ATOMIC', 'coride_scheduled_pool', v_row.id, 'EXPIRED',
    jsonb_build_object('reason', v_reason)
  );
  return jsonb_build_object('ok', true, 'idempotent_replay', false, 'pool_id', v_row.id, 'pool_status', v_row.pool_status);
end;
$$;

revoke all on function public.coride_enqueue_scheduled_pool_atomic(uuid, timestamptz, double precision, double precision, double precision, double precision, text, text, integer, text) from public, anon, authenticated;
grant execute on function public.coride_enqueue_scheduled_pool_atomic(uuid, timestamptz, double precision, double precision, double precision, double precision, text, text, integer, text) to service_role;
revoke all on function public.coride_confirm_scheduled_rider_atomic(uuid, uuid) from public, anon, authenticated;
grant execute on function public.coride_confirm_scheduled_rider_atomic(uuid, uuid) to service_role;
revoke all on function public.coride_lock_scheduled_captain_atomic(uuid, uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.coride_lock_scheduled_captain_atomic(uuid, uuid, uuid, uuid) to service_role;
revoke all on function public.coride_expire_scheduled_pool_atomic(uuid, text) from public, anon, authenticated;
grant execute on function public.coride_expire_scheduled_pool_atomic(uuid, text) to service_role;
