-- Run through run.sh. Every NOTICE must start with "OK:".
\set QUIET on
create function ok(p boolean, n text) returns void language plpgsql as $$
begin raise notice '%: %', case when coalesce(p,false) then 'OK' else 'FAIL' end, n; end $$;
create function uid(i int) returns uuid language sql immutable as $$ select ('00000000-0000-0000-0000-'||lpad(i::text,12,'0'))::uuid $$;
create function as_user(i int) returns void language plpgsql as $$ begin perform set_config('request.jwt.uid', uid(i)::text, false); end $$;
create function err(j jsonb) returns text language sql immutable as $$ select j->>'error' $$;
create function yes(j jsonb) returns boolean language sql immutable as $$ select coalesce((j->>'success')::boolean, false) $$;

update app_flags set enabled = true where flag = 'links_sector_v1';
insert into countries values (1,1,'د','JOD'); insert into governorates values (1,'عمان','Amman',now(),1);
insert into districts values (1,1,'ا','a'), (2,1,'ب','b');
insert into profiles(id,serial_id,role,full_name,phone,governorate_id,district_id,status,country_id,tier)
  select uid(g), 'C-'||g, 'CAPTAIN', 'Captain '||g, '+9'||g, 1, case when g = 6 then 2 else 1 end, 'ACTIVE', 1, 'SILVER' from generate_series(1,7) g;
insert into profiles(id,serial_id,role,full_name,phone,governorate_id,district_id,status,country_id)
  select uid(g), 'R-'||g, 'RIDER', 'Rider '||g, '+8'||g, 1, 1, 'ACTIVE', 1 from generate_series(11,13) g;

-- inviting a captain opens an invitation and nothing more
insert into links_direct_invitations(inviter_id, invitee_id, invitee_role) values (uid(1), uid(2), 'CAPTAIN'), (uid(1), uid(11), 'RIDER');
select ok((select status = 'PENDING_CONSENT' and parent_captain_id = uid(1) from captain_group_memberships where captain_id = uid(2)), 'invited captain has a pending invitation');
select ok((select count(*) from captain_group_memberships) = 1, 'an invited rider gets none');
select ok(not links_same_ring(uid(1), uid(2)), 'no colleague status before both agree');
insert into links_direct_invitations(inviter_id, invitee_id, invitee_role) values (uid(2), uid(1), 'CAPTAIN');
select ok(not exists (select 1 from captain_group_memberships where captain_id = uid(1)), 'a circle of invitations is recorded without a group');

set role authenticated;
select as_user(2); select ok(links_get_my_group_extras()->'pending_inviter'->>'serial_id' = 'C-1', 'the invited captain sees who invited them');
select ok(links_get_my_group_extras()::text not like '%+9%', 'no phones in the extras');
select as_user(2); select ok(yes(accept_captain_group_invitation(null)), 'captain 2 accepts before captain 1 has started a group');
select as_user(1); select ok((links_get_my_group_extras()->>'waiting_captains')::int = 1, 'captain 1 sees that a captain is waiting');
select ok(yes(accept_captain_group_invitation(null)), 'captain 1 starts a group');
select ok(jsonb_array_length(get_my_captain_advertising_group()->'green_layer') = 1, 'starting the group keeps the captain who was waiting');
select ok((links_get_my_group_extras()->>'waiting_captains')::int = 0, 'and nobody is waiting any more');
reset role;
select ok(links_same_ring(uid(1), uid(2)), 'they are colleagues now');

-- joining by serial: any active member decides
set role authenticated;
select as_user(3); select ok(yes(request_captain_blue_group_join_v2('C-1', 'GREEN')), 'captain 3 asks to join');
select as_user(4); select ok(yes(request_captain_blue_group_join_v2('C-2', 'WHITE')), 'captain 4 asks for the group above captain 2');
select as_user(2); select ok(jsonb_array_length(get_captain_blue_group_join_requests()->'incoming_requests') = 2, 'a member who is not the leader sees both requests');
select ok(yes(review_captain_blue_group_join((get_captain_blue_group_join_requests()->'incoming_requests'->0->>'request_id')::uuid, true)), 'and can approve one');
select ok(yes(review_captain_blue_group_join((get_captain_blue_group_join_requests()->'incoming_requests'->0->>'request_id')::uuid, false)), 'and refuse the other');
select as_user(1); select ok((get_captain_group_wallet_summary(uid(1))->>'wallet_capacity')::int = 3, 'one seat for each member of the same district');
select ok(jsonb_array_length(get_my_captain_advertising_group()->'green_layer') = 2, 'two direct members');
reset role;

-- links campaigns reach colleagues through the group; the nucleus is closed
select ok(not has_function_privilege('authenticated', 'links_found_nucleus(text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'links_request_join_nucleus(uuid)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'links_get_my_nuclei()', 'EXECUTE'), 'nucleus functions are closed to users');
select ok(not has_function_privilege('authenticated', 'links_admin_set_rank_quotas(uuid,text,integer,integer)', 'EXECUTE'), 'captains cannot set quotas');
select links_admin_set_config(uid(5), 30, 5, 5, 24) \g /dev/null
select ok(yes(links_admin_set_rank_quotas(uid(5), 'silver', 2, 1)), 'admin sets the two quotas');
select ok(err(links_admin_set_rank_quotas(uid(5), 'IRON', 2, 1)) = 'unknown_tier', 'unknown rank refused');
select ok((select payload->'new'->>'publish_quota' = '2' and payload ? 'old' from links_audit_events where event_type = 'RANK_POLICY_CHANGED' order by created_at desc limit 1), 'quota change is audited');
set role authenticated;
select as_user(1);
select links_submit_campaign(uid(201), 'Group campaign', 'body', null, now() - interval '1 minute', now() + interval '1 day', array[uid(99)])->>'campaign_id' as c1 \gset
select ok(not (links_get_my_campaigns() ? 'nuclei') and not (links_get_my_campaigns() ? 'scope_requests') and yes(links_get_my_campaigns()), 'no nucleus parts in my campaigns');
reset role;
select links_admin_review_campaign(uid(5), :'c1', 'APPROVED', '', 10, null, null) \g /dev/null
select ok(links_admin_get_state()->'groups'->0->>'members' = '3' and not (links_admin_get_state() ? 'nuclei')
  and links_admin_get_state()->'policies'->0 ? 'publish_quota' and not (links_admin_get_state()->'policies'->0 ? 'nucleus_min_members'), 'admin sees groups instead of nuclei');
select ok(links_admin_get_state()::text not like '%+9%', 'no phones in the admin state');
set role authenticated;
select as_user(5); select ok(err(links_set_participation(:'c1', true)) = 'not_eligible', 'a captain outside the group cannot carry it');
select as_user(2); select ok(yes(links_set_participation(:'c1', true)), 'a group colleague carries it');
reset role;
insert into rider_favorite_captains(rider_id, captain_id) values (uid(12), uid(2));
set role authenticated;
select as_user(12); select ok(jsonb_array_length(links_get_sector_ads()->'items') = 1, 'and it reaches that colleague''s rider');
reset role;

-- group ads: own ad, invitation to another group, individual answer
insert into captain_ads(id, captain_id, seat_number, image_url, caption) values (uid(301), uid(5), 1, 'https://i/1', 'Car wash'), (uid(302), uid(1), 1, 'https://i/2', 'Tyres');
set role authenticated;
select as_user(5); select ok(err(links_send_group_ad(uid(301), 'CAPTAIN_SELF_AD', 'C-1', 'GREEN')) = 'sender_group_consent_required', 'the sender needs a group first');
select accept_captain_group_invitation(null) \g /dev/null
select ok(err(links_send_group_ad(uid(302), 'CAPTAIN_SELF_AD', 'C-1', 'GREEN')) = 'not_your_ad', 'cannot send another captain''s ad');
select ok(err(links_send_group_ad(uid(301), 'CAPTAIN_SELF_AD', 'C-9', 'GREEN')) = 'target_member_not_in_active_group', 'unknown serial refused');
select ok(err(links_send_group_ad(uid(301), 'CAPTAIN_SELF_AD', 'C-1', 'WHITE')) = 'target_member_has_no_white_group', 'no group above the leader');
select ok((links_send_group_ad(uid(301), 'CAPTAIN_SELF_AD', 'c-2', 'WHITE')->>'sent_count')::int = 3, 'sent to the three members');
select ok(links_get_my_group_extras()->'ads'->0->>'title' = 'Car wash', 'the sender sees their ad');
select as_user(2); select ok(links_get_my_group_extras()->'ads' @> '[{"title":"Car wash","mine":false}]', 'the invited captain sees what the ad is');
select ok(not (links_get_my_group_extras()->'ads' @> '[{"title":"Tyres"}]'), 'but not unrelated ads');
select as_user(12); select ok(jsonb_array_length(links_get_group_ads()->'items') = 0, 'riders see nothing before a captain accepts');
select as_user(2); select ok(yes(respond_captain_group_ad_invitation((get_captain_group_ad_inbox_and_active_ads(uid(1))->'incoming_invitations'->0->>'invitation_id')::uuid, true)), 'captain 2 accepts');
reset role;
select ok((select count(*) from captain_group_ad_participations where status = 'OPTED_IN') = 1, 'nobody else is signed up by it');

-- riders
insert into rider_favorite_captains(rider_id, captain_id) values (uid(13), uid(1));
set role authenticated;
select as_user(12); select ok(links_get_group_ads()->'items'->0->>'title' = 'Car wash', 'the rider of captain 2 sees the ad');
select ok(links_get_group_ads()::text not like '%+9%', 'without phones');
select as_user(13); select ok(jsonb_array_length(links_get_group_ads()->'items') = 0, 'the rider of a captain who did not accept does not');
select ok(err(links_record_group_ad_view(uid(301))) = 'delivery_not_found', 'and cannot stamp a view');
select as_user(12); select ok((links_record_group_ad_view(uid(301))->>'recorded')::boolean, 'view recorded');
select ok(not (links_record_group_ad_view(uid(301))->>'recorded')::boolean, 'counted once');
select ok(jsonb_array_length(links_get_group_ads()->'items') = 0, 'not repeated inside the window');
select as_user(2); select ok(links_get_my_group_extras()->'ads' @> '[{"title":"Car wash","views":1}]', 'the carrier sees one view');
reset role;
delete from ad_campaign_exposure_events; update ad_exposure_cap_config set max_per_rider_per_hour = 1;
insert into ad_campaign_exposure_events(rider_id, campaign_id, atomic_key, stage, window_bucket) values (uid(12), uid(999), 'grp:other', 'EXPOSURE', 'x');
set role authenticated;
select as_user(12); select ok(jsonb_array_length(links_get_group_ads()->'items') = 0, 'hourly cap respected');
reset role; delete from ad_campaign_exposure_events;

-- joining a group keeps the ads of the captain's own group
set role authenticated;
select as_user(5); select set_captain_group_wallet_ad_participation(uid(1), uid(301), true) \g /dev/null
select ok(err(set_captain_group_wallet_ad_participation(uid(1), uid(301), true)) = 'not_active_group_member', 'an outsider cannot add an ad to the group');
select as_user(7); select accept_captain_group_invitation('C-5') \g /dev/null
select as_user(5); select ok(yes(set_captain_group_wallet_ad_participation(uid(5), uid(301), true)), 'a leader adds their own ad');
select ok(yes(request_captain_blue_group_join_v2('C-1', 'GREEN')), 'the leader asks to move into another group');
select as_user(1); select ok(yes(review_captain_blue_group_join((get_captain_blue_group_join_requests()->'incoming_requests'->0->>'request_id')::uuid, true)), 'and is approved');
reset role;
select ok(exists (select 1 from captain_group_ad_participations where captain_id = uid(5) and group_anchor_captain_id = uid(5) and status = 'OPTED_IN'), 'their own group ads are kept');

-- a block or leaving ends it at once
insert into user_blocks(blocker_id, blocked_id) values (uid(1), uid(2));
select ok(not links_same_ring(uid(1), uid(2)), 'a block ends colleague status'); delete from user_blocks;
insert into user_blocks(blocker_id, blocked_id) values (uid(12), uid(2));
set role authenticated; select as_user(12); select ok(jsonb_array_length(links_get_group_ads()->'items') = 0, 'a rider who blocked the captain sees nothing'); reset role; delete from user_blocks;
insert into rider_favorite_captains(rider_id, captain_id) values (uid(12), uid(2)) on conflict do nothing;
set role authenticated; select as_user(12); select ok(jsonb_array_length(links_get_group_ads()->'items') = 1, 'visible again');
reset role; begin; update profiles set district_id = (select max(id) from districts) where role::text <> 'RIDER' and id <> uid(2);
set local role authenticated; select as_user(12); select ok(jsonb_array_length(links_get_group_ads()->'items') = 0, 'one captain left in the district: shared ads stop');
rollback; set role authenticated;
select as_user(2); select ok(yes(leave_captain_advertising_group()), 'captain 2 leaves');
select as_user(12); select ok(jsonb_array_length(links_get_group_ads()->'items') = 0, 'and their rider stops seeing group ads');
reset role;
select ok(not links_same_ring(uid(1), uid(2)), 'no longer a colleague');
select ok(not exists (select 1 from captain_group_ad_participations where captain_id = uid(2) and status = 'OPTED_IN'), 'the seat they used is free again');
select ok((select count(*) from links_direct_invitations where invitee_id = uid(2)) = 1, 'the original invitation stays');

update app_flags set enabled = false where flag = 'links_sector_v1';
set role authenticated; select as_user(12);
select ok(err(links_get_group_ads()) = 'sector_disabled' and err(links_get_my_group_extras()) = 'sector_disabled', 'flag off closes it');
reset role;
select ok(not has_table_privilege('authenticated', 'captain_group_ad_participations', 'INSERT') and not has_table_privilege('authenticated', 'vehicles', 'INSERT')
  and not has_function_privilege('anon', 'links_get_group_ads()', 'EXECUTE') and not has_function_privilege('authenticated', 'links_group_ads_for_rider(uuid)', 'EXECUTE')
  and not has_table_privilege('authenticated', 'links_group_rings', 'SELECT'), 'nothing left open');
