-- Record the available minutes of captains in their free month, without deducting anything.
-- Free rows keep type = radar_minute_consumption (the captain app stays quiet on them) but use
-- transaction_type = radar_minute_free, so code that pays rewards never counts them by accident.
-- Counting starts when this is applied: earlier free-month time was never stored.
-- Body taken from the live function (2026-12-23); only the free-month branch changes.

begin;

alter table public.wallet_accounts
  add column if not exists free_seconds_carry numeric not null default 0;

create or replace function public.consume_captain_radar_minutes()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  MAX_TICK_SECONDS constant numeric := 300;
  v_caller uuid := auth.uid();
  v_active_label text;
  v_idle_label text;
  v_profile_status text;
  v_on_active_trip boolean := false;
  v_wallet public.wallet_accounts%rowtype;
  v_elapsed_seconds numeric;
  v_total_debt_seconds numeric;
  v_whole_minutes integer;
  v_bonus_used integer := 0;
  v_paid_used integer := 0;
  v_total_used integer := 0;
  v_hour_price numeric := 1.0;
  v_cash_cost numeric := 0;
  v_remaining numeric := 0;
  v_bundle_expired boolean := false;
  v_auto_deactivated boolean := false;
begin
  if v_caller is null then
    raise exception 'authentication_required';
  end if;

  select e.enumlabel
    into v_active_label
  from pg_type t
  join pg_namespace n on n.oid = t.typnamespace
  join pg_enum e on e.enumtypid = t.oid
  where n.nspname = 'public'
    and t.typname = 'user_status'
    and lower(e.enumlabel) = 'active'
  limit 1;

  select e.enumlabel
    into v_idle_label
  from pg_type t
  join pg_namespace n on n.oid = t.typnamespace
  join pg_enum e on e.enumtypid = t.oid
  where n.nspname = 'public'
    and t.typname = 'user_status'
    and lower(e.enumlabel) = 'idle'
  limit 1;

  select p.status::text into v_profile_status
  from public.profiles p
  where p.id = v_caller
  for update;

  if not found then
    return jsonb_build_object(
      'consumed_minutes', 0,
      'reason', 'profile_not_found',
      'has_active_bundle', false,
      'on_active_trip', false
    );
  end if;

  select exists (
    select 1
    from public.ride_requests rr
    where rr.accepted_captain_id = v_caller
      and upper(coalesce(rr.status::text, '')) in (
        'ACCEPTED', 'EN_ROUTE', 'ARRIVED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'STARTED'
      )
  ) into v_on_active_trip;

  if upper(coalesce(v_profile_status, '')) not in ('ACTIVE', 'ONLINE', 'AVAILABLE', 'READY', 'BUSY')
     and not v_on_active_trip then
    return jsonb_build_object(
      'consumed_minutes', 0,
      'reason', 'not_active',
      'has_active_bundle', false,
      'on_active_trip', false
    );
  end if;

  if exists (
    select 1 from public.profiles fp
    where fp.id = v_caller
      and fp.ad_package_active
      and (fp.ad_package_expires_at is null or fp.ad_package_expires_at > clock_timestamp())
  ) then
    -- Free month: nothing is deducted, but the available time is still recorded (WhatsApp leader
    -- minutes, spec 4.2). Its own carry column keeps it apart from the paid seconds debt.
    insert into public.wallet_accounts (profile_id) values (v_caller)
    on conflict (profile_id) do nothing;

    select * into v_wallet from public.wallet_accounts where profile_id = v_caller for update;

    v_elapsed_seconds := least(
      MAX_TICK_SECONDS,
      greatest(0, extract(epoch from (clock_timestamp() - coalesce(v_wallet.last_minute_tick_at, clock_timestamp()))))
    );
    v_total_debt_seconds := v_wallet.free_seconds_carry + v_elapsed_seconds;
    v_whole_minutes      := floor(v_total_debt_seconds / 60)::integer;

    update public.wallet_accounts
    set free_seconds_carry  = v_total_debt_seconds - (v_whole_minutes * 60),
        last_minute_tick_at = clock_timestamp(),
        updated_at          = clock_timestamp()
    where profile_id = v_caller;

    if v_whole_minutes > 0 then
      insert into public.wallet_transactions (
        profile_id, type, transaction_type, amount, status, description_ar, metadata
      )
      values (
        v_caller, 'radar_minute_consumption', 'radar_minute_free', 0, 'COMPLETED',
        format('%s دقيقة متاح خلال الشهر المجاني (من غير خصم).', v_whole_minutes),
        jsonb_build_object('minutesConsumed', v_whole_minutes, 'fromBonus', 0, 'fromPaid', 0,
          'cashCost', 0, 'freeMonth', true, 'onActiveTrip', v_on_active_trip)
      );
    end if;

    return jsonb_build_object(
      'consumed_minutes', 0,
      'paid_minutes_remaining', 0,
      'bonus_minutes_remaining', 0,
      'has_active_bundle', true,
      'free_trial_active', true,
      'on_active_trip', v_on_active_trip,
      'auto_deactivated', false
    );
  end if;

  select * into v_wallet
  from public.wallet_accounts
  where profile_id = v_caller
  for update;

  if not found then
    if not v_on_active_trip and v_idle_label is not null then
      update public.profiles
      set status = v_idle_label::public.user_status,
          updated_at = clock_timestamp()
      where id = v_caller;
      v_auto_deactivated := true;
    end if;

    return jsonb_build_object(
      'consumed_minutes', 0,
      'reason', 'no_wallet',
      'has_active_bundle', false,
      'on_active_trip', v_on_active_trip,
      'auto_deactivated', v_auto_deactivated
    );
  end if;

  v_bundle_expired := v_wallet.time_bundle_expires_at is not null
    and v_wallet.time_bundle_expires_at <= clock_timestamp();

  if v_bundle_expired then
    update public.wallet_accounts
    set paid_minutes_remaining  = 0,
        bonus_minutes_remaining = 0,
        pending_seconds_debt    = 0,
        last_minute_tick_at     = clock_timestamp(),
        updated_at              = clock_timestamp()
    where profile_id = v_caller
    returning * into v_wallet;
  else
    v_elapsed_seconds := least(
      MAX_TICK_SECONDS,
      greatest(0, extract(epoch from (clock_timestamp() - coalesce(v_wallet.last_minute_tick_at, clock_timestamp()))))
    );

    v_total_debt_seconds := coalesce(v_wallet.pending_seconds_debt, 0) + v_elapsed_seconds;
    v_whole_minutes      := floor(v_total_debt_seconds / 60)::integer;

    if v_whole_minutes > 0 then
      v_bonus_used := least(greatest(0, coalesce(v_wallet.bonus_minutes_remaining, 0)), v_whole_minutes);
      v_paid_used  := least(greatest(0, coalesce(v_wallet.paid_minutes_remaining, 0)), v_whole_minutes - v_bonus_used);
      v_total_used := v_bonus_used + v_paid_used;

      if v_paid_used > 0 then
        select coalesce(d.radar_hour_price, g.radar_hour_price, c.radar_hour_price, 1.0)
          into v_hour_price
        from public.profiles p
        left join public.districts d on d.id = p.district_id
        left join public.governorates g on g.id = p.governorate_id
        left join public.countries c on c.id = p.country_id
        where p.id = v_caller;

        if v_hour_price is null or v_hour_price <= 0 then
          v_hour_price := 1.0;
        end if;

        v_cash_cost := round(v_paid_used * (v_hour_price / 60.0), 2);
      end if;
    end if;

    update public.wallet_accounts
    set bonus_minutes_remaining = greatest(0, coalesce(bonus_minutes_remaining, 0) - v_bonus_used),
        paid_minutes_remaining  = greatest(0, coalesce(paid_minutes_remaining, 0) - v_paid_used),
        balance                 = greatest(0, round(coalesce(balance, 0) - v_cash_cost, 2)),
        pending_seconds_debt    = v_total_debt_seconds - (v_whole_minutes * 60),
        last_minute_tick_at     = clock_timestamp(),
        updated_at              = clock_timestamp()
    where profile_id = v_caller
    returning * into v_wallet;

    if v_total_used > 0 then
      insert into public.wallet_transactions (
        profile_id, type, transaction_type, amount, status, description_ar, metadata
      )
      values (
        v_caller,
        'radar_minute_consumption',
        'radar_minute_consumption',
        v_cash_cost,
        'COMPLETED',
        format('استهلاك %s دقيقة (%s) أثناء تفعيل وضع متاح.', v_total_used, v_cash_cost),
        jsonb_build_object(
          'minutesConsumed', v_total_used,
          'fromBonus',       v_bonus_used,
          'fromPaid',        v_paid_used,
          'cashCost',        v_cash_cost,
          'hourPrice',       v_hour_price,
          'onActiveTrip',    v_on_active_trip,
          'elapsedSeconds',  round(v_elapsed_seconds, 2),
          'debtSeconds',     round(v_total_debt_seconds - (v_whole_minutes * 60), 2)
        )
      );
    end if;
  end if;

  v_remaining := greatest(0, coalesce(v_wallet.paid_minutes_remaining, 0))
               + greatest(0, coalesce(v_wallet.bonus_minutes_remaining, 0));

  if v_remaining <= 0 and not v_on_active_trip and v_idle_label is not null then
    update public.profiles
    set status     = v_idle_label::public.user_status,
        updated_at = clock_timestamp()
    where id = v_caller
      and status::text = v_active_label;
    v_auto_deactivated := true;
  end if;

  return jsonb_build_object(
    'consumed_minutes',        v_total_used,
    'paid_minutes_remaining',  greatest(0, coalesce(v_wallet.paid_minutes_remaining, 0)),
    'bonus_minutes_remaining', greatest(0, coalesce(v_wallet.bonus_minutes_remaining, 0)),
    'balance',                 greatest(0, coalesce(v_wallet.balance, 0)),
    'has_active_bundle',       v_remaining > 0,
    'on_active_trip',          v_on_active_trip,
    'auto_deactivated',        v_auto_deactivated
  );
end;
$$;

revoke all on function public.consume_captain_radar_minutes() from public, anon;
grant execute on function public.consume_captain_radar_minutes() to authenticated;

commit;
