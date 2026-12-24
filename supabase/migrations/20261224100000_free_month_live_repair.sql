-- Free launch month on live: 20261129233000 reached the live database without its
-- free-month parts, so captains on the package were set back to IDLE at 0 minutes.
-- Safe to run where that migration is complete: every step skips what already exists.
-- Applied live 2026-12-22 (with a one-off backfill of 3 accounts, not repeated here).

begin;

alter table public.profiles
  add column if not exists ad_package_active boolean not null default false,
  add column if not exists ad_package_subscribed_at timestamptz,
  add column if not exists ad_package_expires_at timestamptz;

-- Only the server may grant or extend the free month.
create or replace function public.guard_ad_package_columns()
returns trigger language plpgsql set search_path = public, pg_temp as $g$
begin
  if current_user in ('postgres', 'supabase_admin', 'service_role') then
    return new;
  end if;
  new.ad_package_active := old.ad_package_active;
  new.ad_package_subscribed_at := old.ad_package_subscribed_at;
  new.ad_package_expires_at := old.ad_package_expires_at;
  return new;
end;
$g$;

drop trigger if exists guard_ad_package_columns on public.profiles;
create trigger guard_ad_package_columns before update on public.profiles
for each row execute function public.guard_ad_package_columns();

-- Patch the live functions in place, so nothing else in them changes.
do $do$
declare
  d text;
  o text;
begin
  d := replace(pg_get_functiondef('public.set_captain_status(text)'::regprocedure), chr(13), '');
  if d not like '%ad_package_active%' then
    o := d;
    d := replace(d, '    has_bundle := coalesce(wallet_minutes, 0) > 0
      and (wallet_expiry is null or wallet_expiry > clock_timestamp());',
'    has_bundle := (coalesce(wallet_minutes, 0) > 0
      and (wallet_expiry is null or wallet_expiry > clock_timestamp()))
      or exists (
        select 1 from public.profiles fp
        where fp.id = auth.uid()
          and fp.ad_package_active
          and (fp.ad_package_expires_at is null or fp.ad_package_expires_at > clock_timestamp())
      );');
    if d = o then raise exception 'set_captain_status: anchor not found'; end if;
    execute d;
  end if;

  d := replace(pg_get_functiondef('public.consume_captain_radar_minutes()'::regprocedure), chr(13), '');
  if d not like '%ad_package_active%' then
    o := d;
    d := replace(d, '  select * into v_wallet
  from public.wallet_accounts',
'  if exists (
    select 1 from public.profiles fp
    where fp.id = v_caller
      and fp.ad_package_active
      and (fp.ad_package_expires_at is null or fp.ad_package_expires_at > clock_timestamp())
  ) then
    -- Free month: keep the baseline fresh and skip the deduction
    update public.wallet_accounts
    set last_minute_tick_at = clock_timestamp(),
        updated_at          = clock_timestamp()
    where profile_id = v_caller;

    return jsonb_build_object(
      ''consumed_minutes'', 0,
      ''paid_minutes_remaining'', 0,
      ''bonus_minutes_remaining'', 0,
      ''has_active_bundle'', true,
      ''free_trial_active'', true,
      ''on_active_trip'', v_on_active_trip,
      ''auto_deactivated'', false
    );
  end if;

  select * into v_wallet
  from public.wallet_accounts');
    if d = o then raise exception 'consume_captain_radar_minutes: anchor not found'; end if;
    execute d;
  end if;
end;
$do$;

notify pgrst, 'reload schema';

commit;
