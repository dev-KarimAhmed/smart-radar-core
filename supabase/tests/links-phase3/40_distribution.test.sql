-- Run on a fresh database after 00_stub.sql and the 20261221090000, 20261222100000 and
-- 20261223090000 migrations. Every NOTICE must start with "OK:".
create function ok(p boolean, n text) returns void language plpgsql as $$
begin raise notice '%: %', case when coalesce(p,false) then 'OK' else 'FAIL' end, n; end $$;
create function uid(i int) returns uuid language sql immutable as $$ select ('00000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid $$;
create function as_user(i int) returns text language sql as $$ select set_config('request.jwt.uid', uid(i)::text, false) $$;
create function ads() returns int language sql as $$ select jsonb_array_length(links_get_sector_ads()->'items') $$;
create function submit(k int, t text, n uuid[] default '{}') returns jsonb language sql as $$
  select links_submit_campaign(uid(k), t, 'body', 'https://example.com', now() - interval '1 minute', now() + interval '1 day', n) $$;

update app_flags set enabled = true where flag = 'links_sector_v1';
insert into profiles(id, role, status, full_name, serial_id, phone, tier, governorate_id, district_id) values
  (uid(1),'CAPTAIN','IDLE','Publisher','C-1','+1','PLATINUM',1,10),
  (uid(2),'CAPTAIN','IDLE','Colleague','C-2','+2','SILVER',1,10),
  (uid(3),'CAPTAIN','IDLE','Stranger','C-3','+3','SILVER',1,10),
  (uid(4),'RIDER','IDLE','Fan of publisher','R-4','+4',null,1,10),
  (uid(5),'ADMIN','IDLE','Admin','A-5','+5',null,null,null),
  (uid(6),'RIDER','IDLE','Fan of colleague','R-6','+6',null,1,10),
  (uid(7),'RIDER','IDLE','Fan of nobody','R-7','+7',null,1,10),
  (uid(8),'RIDER','IDLE','Fan of both','R-8','+8',null,1,10);
insert into rider_favorite_captains(rider_id, captain_id) values
  (uid(4),uid(1)), (uid(6),uid(2)), (uid(8),uid(1)), (uid(8),uid(2));
-- colleague is in the publisher's ring
insert into links_structural_groups(id, founder_id) values (uid(100), uid(1));
insert into links_group_memberships(group_id, member_id) values (uid(100), uid(2));

select ok(not has_table_privilege('authenticated','links_deliveries','SELECT'), 'deliveries not readable directly');
select ok(not has_function_privilege('authenticated','links_admin_get_state()','EXECUTE'), 'admin state is service only');
select ok(not has_function_privilege('authenticated','links_quota_left(uuid,text)','EXECUTE'), 'quota helper is internal');

select as_user(1); select ok(submit(201,'First')->>'error' = 'policy_not_configured', 'no quota number means no publishing');
select links_admin_set_config(uid(5), 30, null, null, null);
select links_admin_set_rank_policy(uid(5), 'PLATINUM', null, null, null, 2, null);
select as_user(1); select submit(201,'First')->>'campaign_id' as c1 \gset
select ok(submit(201,'First')->>'status' = 'already_submitted', 'retry does not create or charge twice');
select ok((links_get_my_campaigns()->>'publish_left')::int = 1, 'one publish slot left');
select ok(submit(202,'Second')->>'success' = 'true', 'second campaign');
select ok(submit(203,'Third')->>'error' = 'publish_quota_exhausted', 'publish quota enforced');
select as_user(2); select ok(submit(204,'Silver')->>'error' = 'policy_not_configured', 'rank without a number cannot publish');

select as_user(4); select ok(ads() = 0, 'pending campaign is not served');
select ok(links_admin_review_campaign(uid(5), :'c1', 'APPROVED', '', null, null, null)->>'error' = 'capacity_required', 'approval needs a capacity');
select links_admin_review_campaign(uid(5), :'c1', 'APPROVED', '', 3, null, null);
select ok(ads() = 0, 'no exposure caps set means nothing is served');
select links_admin_set_config(uid(5), 30, 5, 5, 24);
select ok(ads() = 1, 'favoriting rider receives it');
select ok(ads() = 1 and (select count(*) from links_deliveries) = 1, 'unseen delivery is re-served, not recounted');
select id as d4 from links_deliveries where rider_id = uid(4) \gset
select as_user(7); select ok(ads() = 0, 'rider who favorited nobody receives nothing');
select ok(links_record_exposure(:'d4', 'VIEWED')->>'error' = 'delivery_not_found', 'cannot stamp another rider');
select as_user(4); select links_record_exposure(:'d4', 'VIEWED');
select ok(ads() = 0, 'never twice inside the dedupe window');
select ok((select viewed_at is not null and delivered_at is not null and clicked_at is null from links_deliveries where id = :'d4'), 'stages stamped separately');

select as_user(6); select ok(ads() = 0, 'colleague audience not reached before he opts in');
select as_user(3); select ok(links_set_participation(:'c1', true)->>'error' = 'not_eligible', 'stranger cannot participate');
select as_user(2); select ok(links_set_participation(:'c1', true)->>'error' = 'policy_not_configured', 'no participation number, no participation');
select links_admin_set_rank_policy(uid(5), 'SILVER', null, null, null, null, 1);
select ok(links_set_participation(:'c1', true)->>'success' = 'true', 'colleague joins');
select ok((links_get_my_campaigns()->>'participation_left')::int = 0, 'participation counted');
select ok(links_set_participation(:'c1', false)->>'success' = 'true' and links_set_participation(:'c1', true)->>'success' = 'true', 'leave and rejoin is not charged twice');
select as_user(6); select ok(ads() = 1, 'colleague audience reached after opt in');
select as_user(8); select ok(ads() = 1, 'fan of both gets one copy only');
select ok((select count(*) from links_deliveries where rider_id = uid(8)) = 1, 'one row for two carriers');
select ok((select count(*) from links_deliveries) = 3, 'capacity used');
delete from links_deliveries where rider_id = uid(8);
update links_campaigns set max_deliveries = 2 where id = :'c1';
select ok(ads() = 0, 'campaign capacity enforced');

-- caps, geography, pause, favorites removal
select id as c2 from links_campaigns where title = 'Second' \gset
select links_admin_review_campaign(uid(5), :'c2', 'APPROVED', '', 100, 99, null);
select ok(ads() = 0, 'outside the governorate');
select links_admin_review_campaign(uid(5), :'c2', 'APPROVED', '', 100, 1, 10);
select links_admin_set_config(uid(5), 30, 0, 5, 24);
select ok(ads() = 0, 'daily cap enforced');
select links_admin_set_config(uid(5), 30, 5, 0, 24);
select ok(ads() = 0, 'hourly cap enforced');
select links_admin_set_config(uid(5), 30, 5, 5, 24);
select ok(ads() = 1, 'inside scope and caps');
select links_admin_review_campaign(uid(5), :'c2', 'PAUSED', 'check', null, null, null);
select ok(ads() = 0, 'paused campaign withdrawn even if already sent');
select links_admin_review_campaign(uid(5), :'c2', 'APPROVED', '', 100, null, null);
delete from rider_favorite_captains where rider_id = uid(8);
select ok(ads() = 0, 'unfavoriting cuts the reach');
select ok(links_admin_get_state()::text not like '%+4%', 'no phones in admin state');
select ok((select count(*) from links_audit_events where event_type = 'PLATFORM_CONFIG_CHANGED' and payload ? 'old') > 0, 'old value kept in audit');

-- another founder must agree before his nucleus is used
select links_admin_set_rank_policy(uid(5), 'PLATINUM', null, 1, 5, 10, null);
select links_admin_set_rank_policy(uid(5), 'SILVER', true, null, null, null, 5);
select as_user(1); select links_found_nucleus('Core')->>'nucleus_id' as n1 \gset
select as_user(3); select links_request_join_nucleus(:'n1')->>'membership_id' as m \gset
select as_user(1); select links_decide_nucleus_request(:'m', true);
select submit(205,'Through nucleus', array[:'n1'::uuid])->>'campaign_id' as c3 \gset
select links_admin_review_campaign(uid(5), :'c3', 'APPROVED', '', 10, null, null);
select as_user(3); select ok(links_set_participation(:'c3', true)->>'success' = 'true', 'nucleus member opts in without sharing a ring');
select as_user(7); select ok(links_record_exposure(gen_random_uuid(), 'VIEWED')->>'error' = 'delivery_not_found', 'unknown delivery refused');

update app_flags set enabled = false where flag = 'links_sector_v1';
select as_user(4); select ok(links_get_sector_ads()->>'error' = 'sector_disabled', 'flag off serves nothing');
