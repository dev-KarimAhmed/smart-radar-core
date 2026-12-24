-- Throwaway-Postgres stand-in for the live objects the phase 3 migration reads.
do $$ begin if not exists(select 1 from pg_roles where rolname='anon') then create role anon; create role authenticated; create role service_role; end if; end $$;
create schema if not exists auth;
create or replace function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.uid', true),'')::uuid $$;
grant usage on schema auth, public to anon, authenticated, service_role;
create table profiles(id uuid primary key, role text, status text, full_name text, serial_id text, phone text, tier text, governorate_id integer, district_id integer);
create function public.is_admin() returns boolean language sql stable security definer set search_path=public as $$ select exists(select 1 from profiles where id=auth.uid() and upper(role)='ADMIN') $$;
create function public.mask_display_name(p_full_name text) returns text language sql immutable as $$ select left(coalesce(p_full_name,''),1) || '***' $$;
create table app_flags(flag text primary key, enabled boolean not null default false, note text, updated_at timestamptz not null default now());
create table rider_favorite_captains(rider_id uuid, captain_id uuid, created_at timestamptz default now(), primary key(rider_id, captain_id));
create table captain_favorite_riders(captain_id uuid, rider_id uuid, created_at timestamptz default now(), primary key(captain_id, rider_id));
create table captain_rider_referrals(captain_id uuid, rider_id uuid, created_at timestamptz default now(), unlinked_at timestamptz);
create table ride_requests(id uuid primary key default gen_random_uuid(), rider_id uuid, accepted_captain_id uuid, status text);
grant select on all tables in schema public to authenticated;
