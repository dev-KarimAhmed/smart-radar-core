-- Co-Ride Sync Isolated Migration (Hardening Batch 18 — CMD-HARDENING-P13-CAPACITY-STATE-SCHEDULE-11)
-- Scope: Vehicle State & OFFLINE_PRIVATE_TRIP Recovery Parity, 10m Non-Forced Trip-End Timer Audit,
-- and 6-72h Scheduled Pool In-App Reminder Window Promotion (90-60m & 45-30m, 0 external push cost).
-- DO NOT APPLY LIVE AUTOMATICALLY. Staging/Canary human execution only.

-- 1. Upgrade public.coride_set_captain_state_atomic with recovery confirmation & TS parity (V9-E)
drop function if exists public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean);

create or replace function public.coride_set_captain_state_atomic(
  p_captain_id uuid,
  p_target_state text,
  p_active_trip_id uuid default null,
  p_is_private_offplatform boolean default false,
  p_captain_confirmed_readiness boolean default false,
  p_captain_ended_private_trip boolean default false,
  p_recovery_confirmation text default null,
  p_voluntary_override boolean default false
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
set lock_timeout = '3s'
set statement_timeout = '5s'
as $$
declare
  v_jwt_role text;
  v_cur public.coride_captain_states%rowtype;
  v_active_res integer := 0;
  v_recovery text := upper(nullif(btrim(coalesce(p_recovery_confirmation, '')), ''));
  v_audit_action text := 'SET_CAPTAIN_STATE_ATOMIC';
  v_audit_outcome text := p_target_state;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;
  if p_captain_id is null or p_target_state not in ('AVAILABLE', 'RESERVED', 'ON_TRIP', 'COMPLETED', 'OFFLINE_PRIVATE_TRIP') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;
  if v_recovery is not null and v_recovery not in ('COMPLETED_OR_ENDED', 'STILL_ONGOING') then
    return jsonb_build_object('ok', false, 'code', 'INVALID_RECOVERY_CONFIRMATION');
  end if;

  select * into v_cur from public.coride_captain_states where captain_id = p_captain_id for update;
  if found and v_cur.active_trip_id is not null then
    select count(*) into v_active_res from public.coride_reservations
    where trip_id = v_cur.active_trip_id
      and commitment_stage in ('OFFER_ACCEPTED', 'RESERVED', 'ARRIVED_PICKUP', 'ON_TRIP');
  end if;

  if p_target_state = 'AVAILABLE' and v_active_res > 0 then
    return jsonb_build_object('ok', false, 'code', 'CANNOT_RETURN_AVAILABLE_WITH_ACTIVE_PASSENGERS');
  end if;

  if found and v_cur.vehicle_state = 'OFFLINE_PRIVATE_TRIP' and v_recovery = 'STILL_ONGOING' then
    update public.coride_captain_states
    set last_verified_at = now(), updated_at = now(), is_private_offplatform = true
    where captain_id = p_captain_id;
    insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
    values (
      p_captain_id, 'OFFLINE_PRIVATE_TRIP_RECOVERY', 'coride_captain_state', p_captain_id, 'STILL_ONGOING_ISOLATED',
      jsonb_build_object('previous_state', v_cur.vehicle_state, 'next_state', 'OFFLINE_PRIVATE_TRIP', 'auto_returned_to_radar', false)
    );
    return jsonb_build_object('ok', true, 'captain_id', p_captain_id, 'vehicle_state', 'OFFLINE_PRIVATE_TRIP', 'recovery_outcome', 'STILL_ONGOING_ISOLATED');
  end if;

  if found and v_cur.vehicle_state <> p_target_state then
    if v_cur.vehicle_state = 'OFFLINE_PRIVATE_TRIP' then
      if p_target_state <> 'AVAILABLE'
         or not (coalesce(p_captain_ended_private_trip, false) or v_recovery = 'COMPLETED_OR_ENDED')
         or not coalesce(p_captain_confirmed_readiness, false) then
        return jsonb_build_object('ok', false, 'code', 'PRIVATE_TRIP_REQUIRES_EXPLICIT_END');
      end if;
      v_audit_action := 'OFFLINE_PRIVATE_TRIP_RECOVERY';
      v_audit_outcome := 'RECOVERED_TO_AVAILABLE';
    elsif v_cur.vehicle_state = 'COMPLETED' then
      if p_target_state = 'AVAILABLE' and not coalesce(p_captain_confirmed_readiness, false) then
        return jsonb_build_object('ok', false, 'code', 'CAPTAIN_READINESS_CONFIRMATION_REQUIRED');
      elsif p_target_state = 'OFFLINE_PRIVATE_TRIP' and not coalesce(p_voluntary_override, false) then
        return jsonb_build_object('ok', false, 'code', 'VOLUNTARY_CAPTAIN_OVERRIDE_REQUIRED');
      elsif p_target_state not in ('AVAILABLE', 'OFFLINE_PRIVATE_TRIP') then
        return jsonb_build_object('ok', false, 'code', 'INVALID_STATE_TRANSITION');
      end if;
    elsif v_cur.vehicle_state = 'AVAILABLE' and p_target_state in ('ON_TRIP', 'COMPLETED') then
      return jsonb_build_object('ok', false, 'code', 'INVALID_STATE_TRANSITION');
    elsif v_cur.vehicle_state = 'ON_TRIP' and p_target_state = 'RESERVED' then
      return jsonb_build_object('ok', false, 'code', 'INVALID_STATE_TRANSITION');
    end if;
  end if;

  insert into public.coride_captain_states (captain_id, vehicle_state, active_trip_id, is_private_offplatform, last_verified_at, updated_at)
  values (
    p_captain_id, p_target_state,
    case when p_target_state = 'AVAILABLE' then null else coalesce(p_active_trip_id, v_cur.active_trip_id) end,
    coalesce(p_is_private_offplatform, p_target_state = 'OFFLINE_PRIVATE_TRIP'), now(), now()
  )
  on conflict (captain_id) do update set
    vehicle_state = excluded.vehicle_state,
    active_trip_id = excluded.active_trip_id,
    is_private_offplatform = excluded.is_private_offplatform,
    last_verified_at = now(),
    updated_at = now();

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_captain_id, v_audit_action, 'coride_captain_state', p_captain_id, v_audit_outcome,
    jsonb_build_object(
      'previous_state', v_cur.vehicle_state,
      'target_state', p_target_state,
      'recovery_confirmation', v_recovery,
      'is_private_offplatform', coalesce(p_is_private_offplatform, p_target_state = 'OFFLINE_PRIVATE_TRIP')
    )
  );
  return jsonb_build_object('ok', true, 'captain_id', p_captain_id, 'vehicle_state', p_target_state, 'audit_action', v_audit_action);
end;
$$;

revoke all on function public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean, text, boolean) from public, anon, authenticated;
grant execute on function public.coride_set_captain_state_atomic(uuid, text, uuid, boolean, boolean, boolean, text, boolean) to service_role;

-- 2. In-App Scheduled Pool Reminder Window Promotion RPC (90-60m & 45-30m, 0 external push cost — V9-G)
create or replace function public.coride_advance_scheduled_reminder_window_atomic(
  p_batch_limit integer default 25,
  p_worker_id text default 'coride-in-app-reminder-worker'
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
set lock_timeout = '3s'
set statement_timeout = '5s'
as $$
declare
  v_jwt_role text;
  v_limit integer := greatest(1, least(coalesce(p_batch_limit, 25), 100));
  v_worker text := coalesce(nullif(btrim(p_worker_id), ''), 'coride-in-app-reminder-worker');
  v_row record;
  v_events jsonb := '[]'::jsonb;
  v_count integer := 0;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;

  for v_row in
    select p.id, p.requester_id, p.pool_status, p.desired_departure_at, p.rider_confirmed_at
    from public.coride_scheduled_pool p
    where (
      p.pool_status = 'POOLED'
      and p.desired_departure_at - now() <= interval '90 minutes'
      and p.desired_departure_at - now() >= interval '60 minutes'
    ) or (
      p.pool_status = 'RIDER_CONFIRM_WINDOW'
      and p.rider_confirmed_at is not null
      and p.desired_departure_at - now() <= interval '45 minutes'
      and p.desired_departure_at - now() >= interval '30 minutes'
    )
    order by p.desired_departure_at asc
    limit v_limit
    for update skip locked
  loop
    if v_row.pool_status = 'POOLED' then
      update public.coride_scheduled_pool
      set pool_status = 'RIDER_CONFIRM_WINDOW',
          next_transition_at = v_row.desired_departure_at - interval '45 minutes',
          claimed_by = v_worker
      where id = v_row.id;

      v_events := v_events || jsonb_build_array(jsonb_build_object(
        'pool_id', v_row.id, 'requester_id', v_row.requester_id,
        'reminder_gate', 'RIDER_CONFIRM_90_60M', 'next_pool_status', 'RIDER_CONFIRM_WINDOW',
        'delivery_channel', 'IN_APP_ONLY', 'external_notification_cost_minor', 0
      ));
    else
      update public.coride_scheduled_pool
      set pool_status = 'CAPTAIN_LOCK_WINDOW',
          next_transition_at = v_row.desired_departure_at - interval '30 minutes',
          claimed_by = v_worker
      where id = v_row.id;

      v_events := v_events || jsonb_build_array(jsonb_build_object(
        'pool_id', v_row.id, 'requester_id', v_row.requester_id,
        'reminder_gate', 'CAPTAIN_LOCK_45_30M', 'next_pool_status', 'CAPTAIN_LOCK_WINDOW',
        'delivery_channel', 'IN_APP_ONLY', 'external_notification_cost_minor', 0
      ));
    end if;

    insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
    values (
      v_row.requester_id, 'SCHEDULED_IN_APP_REMINDER_GATE', 'coride_scheduled_pool', v_row.id,
      case when v_row.pool_status = 'POOLED' then 'RIDER_CONFIRM_WINDOW' else 'CAPTAIN_LOCK_WINDOW' end,
      jsonb_build_object('worker_id', v_worker, 'delivery_channel', 'IN_APP_ONLY', 'external_notification_cost_minor', 0)
    );
    v_count := v_count + 1;
  end loop;

  return jsonb_build_object(
    'ok', true,
    'promoted_count', v_count,
    'delivery_channel', 'IN_APP_ONLY',
    'external_notification_cost_minor', 0,
    'events', v_events
  );
end;
$$;

revoke all on function public.coride_advance_scheduled_reminder_window_atomic(integer, text) from public, anon, authenticated;
grant execute on function public.coride_advance_scheduled_reminder_window_atomic(integer, text) to service_role;

-- 3. Non-Forced 10-Minute Trip-End Timer Audit RPC (V9-D / V9-E)
create or replace function public.coride_record_trip_end_timer_audit_atomic(
  p_captain_id uuid,
  p_trip_id uuid,
  p_passenger_request_id text,
  p_elapsed_minutes numeric,
  p_chime_triggered boolean default true,
  p_popup_shown boolean default true
) returns jsonb
language plpgsql
security definer
set search_path = pg_catalog, public
set lock_timeout = '3s'
set statement_timeout = '5s'
as $$
declare
  v_jwt_role text;
  v_trip public.coride_trips%rowtype;
  v_audit_id uuid;
begin
  v_jwt_role := coalesce(current_setting('request.jwt.claim.role', true), '');
  if v_jwt_role <> 'service_role' then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CALLER');
  end if;
  if p_captain_id is null or p_trip_id is null or nullif(btrim(coalesce(p_passenger_request_id, '')), '') is null or p_elapsed_minutes is null or p_elapsed_minutes < 0 then
    return jsonb_build_object('ok', false, 'code', 'INVALID_INPUT');
  end if;

  select * into v_trip from public.coride_trips where id = p_trip_id;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'TRIP_NOT_FOUND');
  end if;
  if v_trip.captain_id <> p_captain_id then
    return jsonb_build_object('ok', false, 'code', 'UNAUTHORIZED_CAPTAIN');
  end if;

  insert into public.coride_audit_events (actor_id, action_type, entity_type, entity_id, outcome, payload)
  values (
    p_captain_id, 'TRIP_END_10M_TIMER_AUDIT', 'coride_trip', p_trip_id,
    case when p_elapsed_minutes >= 10 then 'POPUP_AND_CHIME_TRIGGERED' else 'WAITING_BEFORE_10M' end,
    jsonb_build_object(
      'passenger_request_id', btrim(p_passenger_request_id),
      'elapsed_minutes', p_elapsed_minutes,
      'chime_triggered', coalesce(p_chime_triggered, false),
      'popup_shown', coalesce(p_popup_shown, false),
      'delivery_channel', 'POPUP_MODAL_ONLY',
      'silent_forced_termination', false,
      'other_passengers_ended', false
    )
  )
  returning id into v_audit_id;

  return jsonb_build_object(
    'ok', true,
    'audit_id', v_audit_id,
    'delivery_channel', 'POPUP_MODAL_ONLY',
    'silent_forced_termination', false
  );
end;
$$;

revoke all on function public.coride_record_trip_end_timer_audit_atomic(uuid, uuid, text, numeric, boolean, boolean) from public, anon, authenticated;
grant execute on function public.coride_record_trip_end_timer_audit_atomic(uuid, uuid, text, numeric, boolean, boolean) to service_role;
