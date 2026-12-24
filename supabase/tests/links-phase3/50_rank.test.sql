-- Run after 00_stub, phase 3, phase 5, phase 6 and phase 7 on a fresh database (30 and 40 not required).
alter table ride_requests add column if not exists created_at timestamptz default now();
create table if not exists reviews (id uuid primary key default gen_random_uuid(), reviewee_id uuid, detailed_stars jsonb, created_at timestamptz default now());
create or replace function sovereign_stars_to_rating(p jsonb) returns numeric language sql immutable as $$ select (p->>'avg')::numeric $$;
create or replace function t(label text, ok boolean) returns void language plpgsql as $$
begin if ok is true then raise notice 'OK: %', label; else raise exception 'FAIL: %', label; end if; end $$;
do $$
declare
  cap uuid := gen_random_uuid(); rider uuid := gen_random_uuid(); adm uuid := gen_random_uuid(); r jsonb; rid uuid;
begin
  insert into profiles (id, role, status, full_name, tier) values (cap, 'DRIVER', 'ACTIVE', 'cap', 'SILVER'), (rider, 'RIDER', 'ACTIVE', 'rider', null);
  insert into rider_favorite_captains (rider_id, captain_id) values (rider, cap);
  insert into ride_requests (rider_id, accepted_captain_id, status) select rider, cap, 'COMPLETED' from generate_series(1, 4);
  insert into reviews (reviewee_id, detailed_stars) select cap, '{"avg":5}' from generate_series(1, 3);
  perform t('closed until configured', links_admin_run_rank_evaluation(adm)->>'error' = 'policy_not_configured');
  perform t('snapshot closed until configured', links_take_rank_snapshot()->>'error' = 'policy_not_configured');
  perform links_admin_set_rank_formula(adm, 30, 10, 2, 1, 4, 2, 7);
  perform t('minimum sample gate', (links_admin_run_rank_evaluation(adm)->>'not_enough_evidence')::int >= 1);
  perform links_admin_set_rank_formula(adm, 30, 2, 2, 1, 4, 2, 7);
  perform t('no thresholds, no proposal', (links_admin_run_rank_evaluation(adm)->>'proposals')::int = 0);
  perform links_admin_set_rank_thresholds(adm, 'GOLD', 80, null);
  r := links_admin_run_rank_evaluation(adm);
  perform t('promotion proposed', (r->>'proposals')::int = 1);
  select id into rid from links_rank_reviews where captain_id = cap;
  perform t('score uses 40/35/25', (select (metrics->>'up')::int = 100 and proposed_tier = 'GOLD' from links_rank_reviews where id = rid));
  perform t('one open proposal per captain', (links_admin_run_rank_evaluation(adm)->>'proposals')::int = 0);
  perform t('approve records decision', (links_admin_decide_rank_review(adm, rid, true, 'ok')->>'success')::boolean);
  perform t('rank itself untouched', (select tier::text = 'SILVER' from profiles where id = cap));

  delete from reviews; delete from links_rank_snapshots;
  insert into reviews (reviewee_id, detailed_stars) select cap, '{"avg":1}' from generate_series(1, 3);
  perform links_admin_set_rank_thresholds(adm, 'SILVER', null, 50);
  perform links_admin_run_rank_evaluation(adm);
  select id into rid from links_rank_reviews where captain_id = cap and status = 'PENDING';
  perform t('demotion not hidden by full activity', (select reason = 'DEMOTION' and proposed_tier = 'BRONZE' from links_rank_reviews where id = rid));
  perform t('shield blocks early demotion', links_admin_decide_rank_review(adm, rid, true, null)->>'error' = 'shield_active');
  perform t('reject allowed inside shield', (links_admin_decide_rank_review(adm, rid, false, null)->>'success')::boolean);

  delete from reviews; delete from ride_requests;
  perform links_take_rank_snapshot();
  perform t('snapshot survives the purge', (select sum(reviews_total) = 3 and sum(trips_completed) = 4 from links_rank_snapshots where captain_id = cap));
  perform t('users cannot run it', not has_function_privilege('authenticated', 'links_admin_run_rank_evaluation(uuid)', 'execute')
     and not has_table_privilege('authenticated', 'links_rank_snapshots', 'select'));
end $$;
