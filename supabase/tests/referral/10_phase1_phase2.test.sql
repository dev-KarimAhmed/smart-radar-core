\set ON_ERROR_STOP 1
insert into profiles(id,full_name,phone,serial_id,role,status) values
('00000000-0000-0000-0000-00000000000a','Cap One Ali','0101','C1','CAPTAIN','ACTIVE'),
('00000000-0000-0000-0000-00000000000b','Cap Two','0102','C2','CAPTAIN','ACTIVE'),
('00000000-0000-0000-0000-000000000001','Rider Ahmed Mohamed','0111','R1','RIDER','ACTIVE'),
('00000000-0000-0000-0000-000000000002','Admin','0999','A1','ADMIN','ACTIVE');
create function pg_temp.as_user(u text) returns void language sql as $$ select set_config('request.jwt.uid', u, false) $$;
-- rider claims C1
select pg_temp.as_user('00000000-0000-0000-0000-000000000001'); set role authenticated;
select 'rider claim' t, claim_captain_referral('C1');
reset role; select 'favs after claim' t, (select count(*) from rider_favorite_captains) rfc, (select count(*) from captain_favorite_riders) cfr, (select count(*) from user_notifications) notifs;
-- captain C2 claims C1 (allowed, no favorites)
select pg_temp.as_user('00000000-0000-0000-0000-00000000000b'); set role authenticated;
select 'captain claim' t, claim_captain_referral('C1');
reset role; select 'favs after captain claim' t, (select count(*) from rider_favorite_captains) rfc, (select count(*) from captain_favorite_riders) cfr;
-- admin claim rejected
select pg_temp.as_user('00000000-0000-0000-0000-000000000002'); set role authenticated;
select 'admin claim' t, claim_captain_referral('C1');
-- captain reads referred list
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a'); 
select 'referred list' t, get_captain_referred_riders();
-- check inactive is forbidden for authenticated
do $$ begin perform check_captain_inactive_riders(); raise notice 'FAIL: callable'; exception when insufficient_privilege then raise notice 'OK: check_captain_inactive_riders denied'; end $$;
-- direct delete of referral forbidden
do $$ begin delete from captain_rider_referrals; raise notice 'FAIL delete'; exception when insufficient_privilege then raise notice 'OK: direct delete denied'; end $$;
-- captain sees rider phone? (no trip) 
select 'captain sees rider phone' t, phone from get_safe_counterpart_profiles(array['00000000-0000-0000-0000-000000000001'::uuid]);
-- captain favorites another captain as rider -> rejected
do $$ begin insert into captain_favorite_riders values ('00000000-0000-0000-0000-00000000000a','00000000-0000-0000-0000-00000000000b'); raise notice 'FAIL cap fav cap'; exception when insufficient_privilege then raise notice 'OK: captain cannot favorite a captain as rider'; end $$;
reset role;
-- rider sees captain phone
select pg_temp.as_user('00000000-0000-0000-0000-000000000001'); set role authenticated;
select 'rider sees captain phone' t, phone from get_safe_counterpart_profiles(array['00000000-0000-0000-0000-00000000000a'::uuid]);
-- unlink keeps favorites
select 'unlink' t, remove_captain_referral();
reset role; select 'after unlink' t, (select count(*) from rider_favorite_captains) rfc, (select count(*) from captain_favorite_riders) cfr, (select count(*) from captain_rider_referrals where unlinked_at is null) active, (select count(*) from captain_rider_referrals) total;
-- relink to C2 immediately
select pg_temp.as_user('00000000-0000-0000-0000-000000000001'); set role authenticated;
select 'relink C2' t, claim_captain_referral('C2');
select 'linked captain' t, get_rider_linked_captain()->>'captain_serial';
select 'record activity no-op' t, record_rider_activity();
reset role;
-- activity: insert ride does nothing, complete does
update captain_rider_referrals set last_interacted_at = now() - interval '20 days';
insert into ride_requests(id,rider_id,accepted_captain_id,status) values ('00000000-0000-0000-0000-0000000000f1','00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-00000000000a','PENDING');
select 'after insert' t, rider_id, last_interacted_at < now() - interval '19 days' still_old from captain_rider_referrals where unlinked_at is null order by rider_id;
update ride_requests set status='COMPLETED' where id='00000000-0000-0000-0000-0000000000f1';
select 'after complete' t, rider_id, last_interacted_at > now() - interval '1 minute' fresh from captain_rider_referrals where unlinked_at is null order by rider_id;
-- captain C1 sees rider phone now (completed trip)
select pg_temp.as_user('00000000-0000-0000-0000-00000000000a'); set role authenticated;
select 'captain sees rider phone after trip' t, phone from get_safe_counterpart_profiles(array['00000000-0000-0000-0000-000000000001'::uuid]);
reset role;
-- ads: anon denied, non-fav rider sees nothing, fav rider sees ACTIVE
insert into captain_ads(captain_id,status) values ('00000000-0000-0000-0000-00000000000a','ACTIVE'),('00000000-0000-0000-0000-00000000000b','ACTIVE');
set role anon; do $$ begin perform 1 from captain_ads; raise notice 'FAIL anon ads'; exception when insufficient_privilege then raise notice 'OK: anon cannot read ads'; end $$; reset role;
select pg_temp.as_user('00000000-0000-0000-0000-000000000001'); set role authenticated;
select 'rider visible ads (favs C1 only)' t, string_agg(captain_id::text, ',') from captain_ads;
select 'rider favs' t, string_agg(captain_id::text, ',') from rider_favorite_captains;
