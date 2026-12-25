-- Run on the database used for 40_distribution.test.sql, after 20261225090000.
do $$
declare
  cap uuid; res jsonb;
begin
  select publisher_id into cap from links_campaigns order by created_at limit 1;
  perform set_config('request.jwt.uid', cap::text, false);
  update app_flags set enabled = true where flag = 'links_sector_v1';
  res := links_get_my_activity();
  assert (res->>'success')::boolean, res::text;
  assert exists (select 1 from jsonb_array_elements(res->'items') i where i->>'kind' = 'PUBLISHED'), 'own campaign listed';
  assert res::text not like '%rider%', 'no rider data';
  raise notice 'OK: publisher sees own campaigns';

  select captain_id into cap from links_campaign_participations limit 1;
  perform set_config('request.jwt.uid', cap::text, false);
  res := links_get_my_activity();
  assert exists (select 1 from jsonb_array_elements(res->'items') i where i->>'kind' = 'CARRIED'), 'carried listed';
  raise notice 'OK: carried campaigns listed';

  update app_flags set enabled = false where flag = 'links_sector_v1';
  assert links_get_my_activity()->>'error' = 'sector_disabled';
  raise notice 'OK: closed with the flag off';
  assert not has_function_privilege('anon', 'links_get_my_activity()', 'execute');
  raise notice 'OK: anon cannot call it';
end $$;
