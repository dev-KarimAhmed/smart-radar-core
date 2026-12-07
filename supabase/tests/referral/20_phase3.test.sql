\set ON_ERROR_STOP 1
insert into profiles(id,full_name,phone,serial_id,role,status) values
('00000000-0000-0000-0000-00000000000a','Cap One','0101','C1','CAPTAIN','ACTIVE'),
('00000000-0000-0000-0000-000000000001','Rider','0111','R1','RIDER','ACTIVE');
insert into auth.users values ('00000000-0000-0000-0000-000000000001'),('00000000-0000-0000-0000-000000000003');
insert into pending_referrals(user_id,captain_ref) values ('00000000-0000-0000-0000-000000000001','c1'),('00000000-0000-0000-0000-000000000003','C1');
select set_config('request.jwt.uid','00000000-0000-0000-0000-000000000001',false); set role authenticated;
do $$ begin perform 1 from pending_referrals; raise notice 'FAIL read'; exception when insufficient_privilege then raise notice 'OK: pending table not readable'; end $$;
select claim_pending_referral(); select claim_pending_referral();
reset role; select set_config('request.jwt.uid','00000000-0000-0000-0000-000000000003',false); set role authenticated;
select 'no profile yet' t, claim_pending_referral();
reset role; select user_id, attempts from pending_referrals;
