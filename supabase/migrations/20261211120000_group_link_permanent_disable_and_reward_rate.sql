-- Admin WhatsApp group links:
--   1. Disabling a link is permanent: INACTIVE -> ACTIVE is rejected at the database level,
--      and the moment a link is disabled is stamped in disabled_at.
--   2. Each link can carry its own reward_hour_rate (per hour of credit minutes consumed by the
--      captains who joined through it). NULL means "use the leader zone default"
--      (district -> governorate -> country radar_hour_price), resolved by the admin API.

begin;

alter table public.whatsapp_group_links
  add column if not exists disabled_at timestamptz,
  add column if not exists reward_hour_rate numeric(12, 3);

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conname = 'whatsapp_group_links_reward_hour_rate_range'
      and conrelid = 'public.whatsapp_group_links'::regclass
  ) then
    alter table public.whatsapp_group_links
      add constraint whatsapp_group_links_reward_hour_rate_range
      check (reward_hour_rate is null or (reward_hour_rate >= 0 and reward_hour_rate <= 100000));
  end if;
end $$;

-- Links that are already disabled keep their last update time as the disable moment.
update public.whatsapp_group_links
set disabled_at = coalesce(owner_unlinked_at, updated_at, now())
where upper(coalesce(status, '')) = 'INACTIVE'
  and disabled_at is null;

create or replace function public.whatsapp_group_links_guard_disable()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if upper(coalesce(old.status, '')) = 'INACTIVE' and upper(coalesce(new.status, '')) = 'ACTIVE' then
    raise exception 'whatsapp_group_link_disabled_permanently'
      using errcode = 'P0001', hint = 'تعطيل رابط المجموعة نهائي ولا يمكن إعادة تفعيله.';
  end if;

  if upper(coalesce(old.status, '')) <> 'INACTIVE' and upper(coalesce(new.status, '')) = 'INACTIVE' then
    new.disabled_at := coalesce(new.disabled_at, now());
  end if;

  return new;
end;
$$;

drop trigger if exists whatsapp_group_links_guard_disable on public.whatsapp_group_links;
create trigger whatsapp_group_links_guard_disable
  before update of status on public.whatsapp_group_links
  for each row
  execute function public.whatsapp_group_links_guard_disable();

commit;
