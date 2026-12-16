-- Minimal stand-in for the live objects the 20261216* links migrations touch, as they were on
-- the live project on 2026-12-16 (sync_captain_rank and a_guard_profiles_sovereign_update are
-- reduced to the branches these tests exercise). Throwaway local Postgres only.
do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; create role authenticated; create role service_role; end if; end $$;
create schema auth;
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.uid', true),'')::uuid $$;
create function auth.role() returns text language sql stable as $$ select nullif(current_setting('request.jwt.role', true),'') $$;
grant usage on schema auth, public to anon, authenticated, service_role;
create type captain_tier as enum ('SILVER','BRONZE','GOLD','PLATINUM');
create table profiles(id uuid primary key, role text, status text, serial_id text, tier captain_tier default 'SILVER', rating numeric default 5, trust_score numeric, trust_rating numeric, behavior_rating numeric, heart_count int default 0, penalty_count int default 0, rank_penalty_expires_at timestamptz, rank_audit_log text[] not null default '{}', updated_at timestamptz);
alter table profiles enable row level security;
grant select, update on profiles to authenticated;
create policy "Enable select for authenticated users" on profiles for select to authenticated using (true);
create policy profiles_select_self_or_admin on profiles for select to authenticated using (id = auth.uid());
create function public.is_admin() returns boolean language sql stable security definer as $$ select exists(select 1 from profiles where id=auth.uid() and upper(role)='ADMIN') $$;
create function calculate_sovereign_rank(p_rating numeric, p_hearts int) returns captain_tier language sql immutable as $$
  select case when p_rating >= 4.8 and p_hearts >= 50 then 'PLATINUM' when p_rating >= 4.5 and p_hearts >= 20 then 'GOLD' when p_rating >= 4.0 then 'SILVER' else 'BRONZE' end::captain_tier $$;
create function a_guard_profiles_sovereign_update() returns trigger language plpgsql as $$ begin
  if current_user in ('postgres','service_role') or coalesce(current_setting('radar.rank_engine', true),'')='on' or public.is_admin() then return new; end if;
  if new.role is distinct from old.role then raise exception 'cannot_modify_profile_role'; end if;
  new.penalty_count := old.penalty_count; new.rating := old.rating; new.tier := old.tier; new.rank_audit_log := old.rank_audit_log; return new; end $$;
create trigger a_guard_profiles_sovereign_update before update on profiles for each row execute function a_guard_profiles_sovereign_update();
create function sync_captain_rank() returns trigger language plpgsql as $$ declare v_engine boolean := coalesce(current_setting('radar.rank_engine', true),'')='on'; begin
  if upper(coalesce(new.role,'')) not in ('CAPTAIN','DRIVER') then return new; end if;
  if not v_engine then new.tier := old.tier; new.rating := old.rating; new.penalty_count := old.penalty_count; new.rank_penalty_expires_at := old.rank_penalty_expires_at; new.rank_audit_log := old.rank_audit_log; return new; end if;
  if new.rank_penalty_expires_at is not null and new.rank_penalty_expires_at > now() then new.tier := old.tier; return new; end if;
  new.tier := calculate_sovereign_rank(new.rating, new.heart_count); return new; end $$;
create trigger profiles_captain_rank_sync before update on profiles for each row execute function sync_captain_rank();
-- live flush_ad_campaign_metrics needs ad_campaigns, which the baseline creates; define it after.
