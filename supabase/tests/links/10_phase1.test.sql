-- Links Phase 1 checks. Every NOTICE must start with "OK:".
\set ON_ERROR_STOP 1
insert into profiles(id, role, status, tier, rating, heart_count, penalty_count, rank_audit_log) values
  ('00000000-0000-0000-0000-00000000000a', 'CAPTAIN', 'SUSPENDED', 'BRONZE', 3.2, 25, 2, array['ACCOUNT_SUSPENDED','x']),
  ('00000000-0000-0000-0000-000000000001', 'RIDER',   'ACTIVE',    null,     4.0, 0,  1, '{}'),
  ('00000000-0000-0000-0000-000000000002', 'ADMIN',   'ACTIVE',    null,     5.0, 0,  0, '{}');
insert into ad_campaigns(id, advertiser_id, title, media_url, impressions_requested, status)
  values ('00000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-000000000002', 't', 'm', 100, 'ACTIVE');
create function pg_temp.as_user(u text) returns void language sql as $$ select set_config('request.jwt.uid', u, false) $$;

-- serial_id generator
do $$ declare v text; begin
  insert into profiles(id, role) values ('00000000-0000-0000-0000-0000000000d1', 'RIDER') returning serial_id into v;
  if v ~ '^R-[0-9]+$' then raise notice 'OK: serial_id generated (%)', v; else raise notice 'FAIL: serial_id %', v; end if;
end $$;

-- profiles public read policy is gone
do $$ begin
  if exists(select 1 from pg_policies where tablename='profiles' and policyname='Enable select for authenticated users')
  then raise notice 'FAIL: public profiles policy still present'; else raise notice 'OK: public profiles policy dropped'; end if;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001'); set role authenticated;
do $$ declare n int; begin select count(*) into n from profiles;
  if n = 1 then raise notice 'OK: rider reads only own profile'; else raise notice 'FAIL: rider reads % profiles', n; end if; end $$;

-- ad metrics: authenticated allowed, anon denied
do $$ begin perform flush_ad_campaign_metrics('[{"ad_id":"00000000-0000-0000-0000-0000000000c1","event_type":"impression"}]'::jsonb);
  raise notice 'OK: authenticated can flush ad metrics'; end $$;
reset role; set role anon;
do $$ begin perform flush_ad_campaign_metrics('[{"ad_id":"00000000-0000-0000-0000-0000000000c1","event_type":"impression"}]'::jsonb);
  raise notice 'FAIL: anon flushed metrics'; exception when insufficient_privilege then raise notice 'OK: anon cannot flush ad metrics'; end $$;
reset role;
do $$ declare n bigint; begin select impressions_count into n from ad_campaigns;
  if n = 1 then raise notice 'OK: impressions_count = 1'; else raise notice 'FAIL: impressions_count = %', n; end if; end $$;
do $$ begin if has_function_privilege('anon','public.flush_ad_campaign_metrics(jsonb)','EXECUTE')
  then raise notice 'FAIL: anon has EXECUTE'; else raise notice 'OK: anon has no EXECUTE on flush'; end if; end $$;

-- admin_reset_captain_penalties: authenticated (even admin) cannot call directly
select pg_temp.as_user('00000000-0000-0000-0000-000000000001'); set role authenticated;
do $$ begin perform admin_reset_captain_penalties('00000000-0000-0000-0000-00000000000a');
  raise notice 'FAIL: rider reset penalties'; exception when insufficient_privilege then raise notice 'OK: rider cannot reset penalties'; end $$;
reset role;

-- as service_role: role never flips, values reset, ACCOUNT_SUSPENDED removed, audit entry added
create temp table role_seen(role text);
grant all on role_seen to service_role;
create function pg_temp.track_role() returns trigger language plpgsql as $$ begin insert into role_seen values (new.role); return new; end $$;
create trigger zz_track_role after update on profiles for each row execute function pg_temp.track_role();
set role service_role; select set_config('request.jwt.role', 'service_role', false);
select 'reset' t, admin_reset_captain_penalties('00000000-0000-0000-0000-00000000000a');
reset role;
do $$ declare r record; n int; begin
  select * into r from profiles where id='00000000-0000-0000-0000-00000000000a';
  select count(*) into n from role_seen where role <> 'CAPTAIN';
  if n = 0 then raise notice 'OK: role stayed CAPTAIN on every write'; else raise notice 'FAIL: role changed % times', n; end if;
  if r.penalty_count = 0 and r.rating = 5.0 and r.trust_score = 5.0 and r.behavior_rating = 5.0 and r.status = 'IDLE' and r.rank_penalty_expires_at is null
    then raise notice 'OK: penalty fields reset'; else raise notice 'FAIL: fields %', r; end if;
  if not ('ACCOUNT_SUSPENDED' = any(r.rank_audit_log)) and r.rank_audit_log[array_length(r.rank_audit_log,1)] like 'RESET_PENALTIES_%' and 'x' = any(r.rank_audit_log)
    then raise notice 'OK: audit log updated'; else raise notice 'FAIL: audit log %', r.rank_audit_log; end if;
  if r.tier = 'GOLD' then raise notice 'OK: tier re-derived by rank engine (rating 5.0, 25 hearts -> GOLD)'; else raise notice 'FAIL: tier %', r.tier; end if;
  if coalesce(current_setting('radar.rank_engine', true),'') <> 'on' then raise notice 'OK: rank_engine flag not left on'; else raise notice 'FAIL: flag left on'; end if;
end $$;
drop trigger zz_track_role on profiles;

-- rider reset: role untouched, tier untouched
set role service_role;
select 'reset rider' t, admin_reset_captain_penalties('00000000-0000-0000-0000-000000000001')->>'is_captain' is_captain;
reset role;
do $$ declare r record; begin select * into r from profiles where id='00000000-0000-0000-0000-000000000001';
  if r.role = 'RIDER' and r.penalty_count = 0 then raise notice 'OK: rider reset keeps role'; else raise notice 'FAIL: rider %', r; end if; end $$;

-- unknown profile
set role service_role;
do $$ begin perform admin_reset_captain_penalties('00000000-0000-0000-0000-0000000000ff'); raise notice 'FAIL: unknown accepted';
  exception when no_data_found then raise notice 'OK: unknown profile rejected'; end $$;
reset role;
