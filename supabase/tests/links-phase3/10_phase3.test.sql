\set ON_ERROR_STOP 1
insert into profiles values
 ('00000000-0000-0000-0000-00000000000a','CAPTAIN','ACTIVE','Ahmed Ali','C-1001','0100'),
 ('00000000-0000-0000-0000-00000000000b','DRIVER','ACTIVE','Mohamed Saad','C-1002','0101'),
 ('00000000-0000-0000-0000-00000000000c','RIDER','ACTIVE','Sara Adel','R-1003','0102'),
 ('00000000-0000-0000-0000-00000000000d','CAPTAIN','ACTIVE','Ali Omar','C-1004','0103'),
 ('00000000-0000-0000-0000-00000000000e','ADMIN','ACTIVE','Admin','A-1','0104');
create or replace function t_as(p uuid, r text) returns void language plpgsql as $$ begin perform set_config('request.jwt.uid', coalesce(p::text,''), false); execute format('set role %I', r); end $$;
grant execute on function t_as(uuid,text) to anon, authenticated;
create or replace function ok(c boolean, m text) returns void language plpgsql as $$ begin if c then raise notice 'OK: %', m; else raise notice 'FAIL: %', m; end if; end $$;
grant execute on function ok(boolean,text) to anon, authenticated;

-- 1. Flag off: nothing works for users
select t_as('00000000-0000-0000-0000-00000000000a','authenticated');
select ok((links_get_or_create_invite_link('CAPTAIN')->>'error') = 'sector_disabled', 'flag off blocks link creation');
reset role;
select t_as(null,'anon');
select ok((links_resolve_invite('x')->>'error') = 'sector_disabled', 'flag off blocks resolve');
reset role;
select ok(not has_table_privilege('authenticated','links_direct_invitations','SELECT'), 'no direct table access for users');
select ok(not has_function_privilege('anon','links_claim_invite(text)','EXECUTE'), 'anon cannot claim');
select ok(not has_function_privilege('authenticated','links_admin_unlink_invitation(uuid,text)','EXECUTE'), 'users cannot unlink');

update app_flags set enabled = true where flag = 'links_sector_v1';

-- 2. Rider cannot create links; captain gets stable links per kind
select t_as('00000000-0000-0000-0000-00000000000c','authenticated');
select ok((links_get_or_create_invite_link('RIDER')->>'error') = 'captains_only', 'rider cannot create invite links');
reset role;
select t_as('00000000-0000-0000-0000-00000000000a','authenticated');
select (links_get_or_create_invite_link('CAPTAIN')->>'token') as cap_token \gset
select (links_get_or_create_invite_link('RIDER')->>'token') as rider_token \gset
select ok(links_get_or_create_invite_link('CAPTAIN')->>'token' = :'cap_token', 'same link returned on repeat');
select ok(length(:'cap_token') = 64 and :'cap_token' <> :'rider_token', 'token is long and per kind');
reset role;

-- 3. Anonymous resolve shows only validity and kind
select t_as(null,'anon');
select ok(links_resolve_invite(:'cap_token') = '{"kind": "CAPTAIN", "valid": true}'::jsonb, 'resolve returns only kind');
select ok((links_resolve_invite('guess')->>'valid')::boolean = false, 'unknown token invalid');
reset role;

-- 4. Captain B claims captain link -> joins A''s group; no favorites created
select t_as('00000000-0000-0000-0000-00000000000b','authenticated');
select ok((links_claim_invite(:'rider_token')->>'error') = 'link_kind_mismatch', 'captain cannot use rider link');
select ok((links_claim_invite(:'cap_token')->>'status') = 'newly_linked', 'captain B linked to A');
select ok((links_claim_invite(:'cap_token')->>'status') = 'already_linked', 'repeat claim is idempotent');
reset role;
select ok((select count(*) from links_group_memberships m join links_structural_groups g on g.id=m.group_id where g.founder_id='00000000-0000-0000-0000-00000000000a' and m.member_id='00000000-0000-0000-0000-00000000000b' and m.left_at is null) = 1, 'B is in A''s structural group');

-- 5. Rider C claims rider link -> invitation only, no favorites, no referral row, no group
select t_as('00000000-0000-0000-0000-00000000000c','authenticated');
select ok((links_claim_invite(:'rider_token')->>'joined_group')::boolean = false, 'rider linked without group');
reset role;
select ok((select count(*) from rider_favorite_captains) = 0 and (select count(*) from captain_favorite_riders) = 0, 'invite never creates favorites');
select ok((select count(*) from captain_rider_referrals) = 0, 'old referral table untouched');

-- 6. Other captain D cannot steal B; self invite refused
select t_as('00000000-0000-0000-0000-00000000000d','authenticated');
select (links_get_or_create_invite_link('CAPTAIN')->>'token') as d_token \gset
reset role;
select t_as('00000000-0000-0000-0000-00000000000b','authenticated');
select ok((links_claim_invite(:'d_token')->>'error') = 'already_linked_to_other_inviter', 'one active source per account');
reset role;
select t_as('00000000-0000-0000-0000-00000000000a','authenticated');
select ok((links_claim_invite(:'cap_token')->>'error') = 'cannot_invite_self', 'self invite refused');

-- 7. Audience = riders who favorited, network has no phones
reset role;
insert into rider_favorite_captains(rider_id, captain_id) values ('00000000-0000-0000-0000-00000000000c','00000000-0000-0000-0000-00000000000a');
select t_as('00000000-0000-0000-0000-00000000000a','authenticated');
select links_get_my_network() as net \gset
select ok((:'net'::jsonb->>'audience_size')::int = 1 and (:'net'::jsonb->>'invited_captains')::int = 1 and (:'net'::jsonb->>'invited_riders')::int = 1, 'network counts correct');
select ok(position('0101' in :'net') = 0 and position('Mohamed' in :'net') = 0, 'no phone or full name in network');
reset role;
delete from rider_favorite_captains where rider_id='00000000-0000-0000-0000-00000000000c' and captain_id='00000000-0000-0000-0000-00000000000a';
select t_as('00000000-0000-0000-0000-00000000000a','authenticated');
select ok((links_get_my_network()->>'audience_size')::int = 0, 'unfavorite removes rider from audience');
reset role;
insert into rider_favorite_captains(rider_id, captain_id) values ('00000000-0000-0000-0000-00000000000c','00000000-0000-0000-0000-00000000000a');

-- 8. Revoked link stops working; admin unlink archives, keeps history and favorites
select t_as('00000000-0000-0000-0000-00000000000d','authenticated');
select ok((links_revoke_invite_link('CAPTAIN')->>'success')::boolean, 'captain can revoke link');
reset role;
select t_as(null,'anon');
select ok((links_resolve_invite(:'d_token')->>'valid')::boolean = false, 'revoked link invalid');
reset role;
select ok((links_admin_unlink_invitation('00000000-0000-0000-0000-00000000000c','test')->>'success')::boolean, 'admin unlink works');
select ok((select count(*) from links_direct_invitations where invitee_id='00000000-0000-0000-0000-00000000000c') = 1, 'unlink keeps history row');
select ok((select count(*) from rider_favorite_captains) = 1, 'unlink keeps favorites');
select links_admin_unlink_invitation('00000000-0000-0000-0000-00000000000b','test');
select ok((select left_at is not null from links_group_memberships where member_id='00000000-0000-0000-0000-00000000000b'), 'unlink ends group membership');

-- 9. Pending attribution survives until first session
insert into profiles values ('00000000-0000-0000-0000-0000000000f1','DRIVER','ACTIVE','New Cap','C-2000','0200');
insert into links_pending_attributions(user_id, token) values ('00000000-0000-0000-0000-0000000000f1', :'cap_token');
select t_as('00000000-0000-0000-0000-0000000000f1','authenticated');
select ok((links_claim_pending_attribution()->>'status') = 'newly_linked', 'pending attribution claimed on first session');
reset role;
select ok((select count(*) from links_pending_attributions) = 0, 'pending row cleared after claim');

-- 10. Flag off again blocks claim but keeps pending row for later
update app_flags set enabled = false where flag = 'links_sector_v1';
insert into profiles values ('00000000-0000-0000-0000-0000000000f2','RIDER','ACTIVE','New Rider','R-2001','0201');
insert into links_pending_attributions(user_id, token) values ('00000000-0000-0000-0000-0000000000f2', :'rider_token');
select t_as('00000000-0000-0000-0000-0000000000f2','authenticated');
select ok((links_claim_pending_attribution()->>'error') = 'sector_disabled', 'flag off blocks claim');
reset role;
select ok((select count(*) from links_pending_attributions) = 1, 'pending row kept while flag off');
