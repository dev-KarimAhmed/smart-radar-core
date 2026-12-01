-- Continuous per-minute billing whenever Captain Available ('ACTIVE') is toggled ON
-- (both while waiting on radar and during active trips), blocking activation at 0 balance,
-- auto-deactivating when balance exhausts outside a trip, and preventing trip-end double-charging.

begin;

-- 0. Ensure Launch Package free-month columns exist on profiles
alter table public.profiles
  add column if not exists ad_package_active boolean not null default false,
  add column if not exists ad_package_subscribed_at timestamptz,
  add column if not exists ad_package_expires_at timestamptz;

-- 1. Enforce free-month Launch Package OR positive wallet minutes when activating 'active' status & reset tick baseline
create or replace function public.set_captain_status(p_status text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  requested_status text := lower(trim(coalesce(p_status, '')));
  captain_role text;
  current_status text;
  status_value text;
  wallet_minutes numeric := 0;
  wallet_expiry timestamptz;
  free_month_active boolean := false;
  free_month_expires timestamptz;
  has_free_month boolean := false;
  has_bundle boolean := false;
begin
  if auth.uid() is null then
    raise exception 'authentication_required';
  end if;

  if requested_status not in ('active', 'idle') then
    raise exception 'invalid_captain_status';
  end if;

  select e.enumlabel
    into status_value
  from pg_type t
  join pg_namespace n on n.oid = t.typnamespace
  join pg_enum e on e.enumtypid = t.oid
  where n.nspname = 'public'
    and t.typname = 'user_status'
    and lower(e.enumlabel) = requested_status
  limit 1;

  if status_value is null then
    raise exception 'invalid_captain_status';
  end if;

  select
    upper(p.role::text),
    upper(coalesce(p.status::text, '')),
    coalesce(p.ad_package_active, false),
    p.ad_package_expires_at
  into captain_role, current_status, free_month_active, free_month_expires
  from public.profiles p
  where p.id = auth.uid();

  if captain_role not in ('CAPTAIN', 'DRIVER') then
    raise exception 'captain_role_required';
  end if;

  if current_status = 'BANNED' then
    raise exception 'captain_account_banned' using hint = 'حسابك محظور نهائياً من قبل إدارة المنظومة.';
  end if;

  if current_status = 'SUSPENDED' and requested_status = 'active' then
    raise exception 'captain_account_suspended' using hint = 'حسابك معلق مؤقتاً من قبل الإدارة، ولا يمكنك الاتصال بالرادار.';
  end if;

  if requested_status = 'active' then
    select
      greatest(0, coalesce(w.paid_minutes_remaining, 0))
        + greatest(0, coalesce(w.bonus_minutes_remaining, 0)),
      w.time_bundle_expires_at
    into wallet_minutes, wallet_expiry
    from public.wallet_accounts w
    where w.profile_id = auth.uid();

    has_free_month := coalesce(free_month_active, false)
      and (free_month_expires is null or free_month_expires > clock_timestamp());

    has_bundle := has_free_month
      or (
        coalesce(wallet_minutes, 0) > 0
        and (wallet_expiry is null or wallet_expiry > clock_timestamp())
      );

    if not has_bundle then
      raise exception 'captain_time_bundle_required';
    end if;

    -- Stamp tick baseline to NOW so previously idle time is never charged
    update public.wallet_accounts
    set last_minute_tick_at = clock_timestamp(),
        updated_at          = clock_timestamp()
    where profile_id = auth.uid();
  end if;

  update public.profiles
  set status     = status_value::public.user_status,
      updated_at = clock_timestamp()
  where id = auth.uid();

  if not found then
    raise exception 'captain_profile_not_found';
  end if;

  return jsonb_build_object(
    'profile_id',             auth.uid(),
    'status',                 requested_status,
    'wallet_minutes',         coalesce(wallet_minutes, 0),
    'time_bundle_expires_at', wallet_expiry,
    'has_active_bundle',      case when requested_status = 'idle' then true else has_bundle end
  );
end;
$$;

grant execute on function public.set_captain_status(text) to authenticated;

-- 2. Continuous per-minute deduction (bonus first, then paid + equivalent cash balance)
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
  v_ad_pkg_active boolean := false;
  v_ad_pkg_expires timestamptz;
  v_has_free_month boolean := false;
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

  select
    p.status::text,
    coalesce(p.ad_package_active, false),
    p.ad_package_expires_at
  into v_profile_status, v_ad_pkg_active, v_ad_pkg_expires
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

  v_has_free_month := coalesce(v_ad_pkg_active, false)
    and (v_ad_pkg_expires is null or v_ad_pkg_expires > clock_timestamp());

  if v_has_free_month then
    -- Launch Package 30-day free operating period: keep baseline fresh and skip wallet deduction
    update public.wallet_accounts
    set last_minute_tick_at = clock_timestamp(),
        updated_at          = clock_timestamp()
    where profile_id = v_caller;

    return jsonb_build_object(
      'consumed_minutes',        0,
      'paid_minutes_remaining',  0,
      'bonus_minutes_remaining', 0,
      'has_active_bundle',       true,
      'free_trial_active',       true,
      'on_active_trip',          v_on_active_trip,
      'auto_deactivated',        false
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

grant execute on function public.consume_captain_radar_minutes() to authenticated;

-- 3. Prevent double-charging when trip ends or cancels because active time is already billed continuously
create or replace function public.charge_wallet_for_trip_time()
returns trigger
language plpgsql
security definer
set search_path = public
as $fn$
declare
  v_status text := upper(coalesce(new.status::text, ''));
begin
  if v_status in ('COMPLETED', 'CANCELLED') and new.wallet_minutes_charged is null then
    update public.ride_requests
    set wallet_minutes_charged = 0
    where id = new.id;
  end if;
  return null;
end;
$fn$;

notify pgrst, 'reload schema';

commit;
