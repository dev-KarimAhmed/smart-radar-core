-- Run on a fresh database after 00_stub.sql and the 20261221090000, 20261222100000 and
-- 20261223090000 migrations. Every NOTICE must start with "OK:".
create function ok(p boolean, n text) returns void language plpgsql as $$
begin raise notice '%: %', case when coalesce(p,false) then 'OK' else 'FAIL' end, n; end $$;
create function uid(i int) returns uuid language sql immutable as $$ select ('00000000-0000-0000-0000-00000000000'||i)::uuid $$;
create function as_user(i int) returns text language sql as $$ select set_config('request.jwt.uid', uid(i)::text, false) $$;

update app_flags set enabled = true where flag = 'links_sector_v1';
insert into profiles(id, role, status, full_name, serial_id, phone, tier) values
  (uid(1),'CAPTAIN','IDLE','Founder','C-1','+1','PLATINUM'),
  (uid(2),'CAPTAIN','IDLE','Second','C-2','+2','SILVER'),
  (uid(3),'CAPTAIN','IDLE','Third','C-3','+3','SILVER'),
  (uid(4),'RIDER','IDLE','Rider','R-4','+4','PLATINUM'),
  (uid(5),'ADMIN','IDLE','Admin','A-5','+5',null);

select ok(not has_table_privilege('authenticated','links_rank_policies','SELECT'), 'policies not readable directly');
select ok(not has_function_privilege('authenticated','links_captain_policy(uuid)','EXECUTE'), 'policy helper is internal');
select as_user(2); select ok(links_found_nucleus('Nope')->>'error' = 'rank_not_eligible', 'silver cannot found');
select as_user(4); select ok(links_found_nucleus('Nope')->>'error' = 'rank_not_eligible', 'rider cannot found');
select as_user(1); select ok((links_found_nucleus('Amman core')->>'success')::boolean, 'platinum founds');
select ok(links_found_nucleus('Again')->>'error' = 'already_founded', 'one nucleus per captain');
select id as nucleus from links_nuclei \gset
select as_user(2); select ok(links_request_join_nucleus(:'nucleus')->>'error' = 'policy_not_configured', 'join refused until decided');
select ok(not has_function_privilege('authenticated','links_admin_set_rank_policy(uuid,text,boolean,integer,integer,integer,integer)','EXECUTE'), 'captain cannot set policy');
select as_user(5); select ok((links_admin_set_rank_policy(uid(5), 'SILVER', true, null, null, null, null)->>'success')::boolean, 'admin allows silver to join');
select as_user(2); select links_request_join_nucleus(:'nucleus')->>'membership_id' as m2 \gset
select ok(links_request_join_nucleus(:'nucleus')->>'error' = 'already_requested', 'one open request');
select ok(links_decide_nucleus_request(:'m2', true)->>'error' = 'request_not_found', 'only the founder decides');
select as_user(1); select ok(links_decide_nucleus_request(:'m2', true)->>'error' = 'policy_not_configured', 'no approval without a member limit');
select as_user(5); select links_admin_set_rank_policy(uid(5), 'PLATINUM', null, 1, 1, null, null);
select as_user(1); select ok(links_decide_nucleus_request(:'m2', true)->>'nucleus_status' = 'ACTIVE', 'minimum reached activates');
select ok(links_decide_nucleus_request(:'m2', false)->>'error' = 'already_decided', 'decision is final');
select as_user(3); select links_request_join_nucleus(:'nucleus')->>'membership_id' as m3 \gset
select as_user(1); select ok(links_decide_nucleus_request(:'m3', true)->>'error' = 'nucleus_full', 'maximum respected');
select ok(links_get_my_nuclei()::text not like '%+2%', 'no phones in the founder view');
update profiles set tier = 'GOLD' where id = uid(1);
select ok(links_decide_nucleus_request(:'m3', true)->>'error' = 'founder_not_eligible', 'demoted founder cannot approve');
select as_user(2); select ok((links_leave_nucleus(:'nucleus')->>'success')::boolean, 'member leaves alone');
select ok((select status from links_nuclei) = 'PENDING', 'below minimum goes back to pending');
select links_admin_set_nucleus_frozen(uid(5), :'nucleus', true, 'test');
select ok(links_request_join_nucleus(:'nucleus')->>'error' = 'nucleus_frozen', 'frozen nucleus takes no requests');
update app_flags set enabled = false where flag = 'links_sector_v1';
select ok(links_request_join_nucleus(:'nucleus')->>'error' = 'sector_disabled', 'flag off blocks');
