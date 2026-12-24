-- live flush_ad_campaign_metrics (body as on 2026-12-16) with its live grant (anon + authenticated)
create or replace function public.flush_ad_campaign_metrics(p_events jsonb) returns jsonb language plpgsql security definer set search_path = public as $$
declare event_row jsonb; v_count integer; v_etype text;
begin
  if jsonb_typeof(p_events) <> 'array' then raise exception 'events_must_be_array'; end if;
  v_count := jsonb_array_length(p_events);
  if v_count > 50 then raise exception 'too_many_ad_events'; end if;
  for event_row in select * from jsonb_array_elements(p_events) loop
    v_etype := lower(coalesce(event_row->>'event_type', ''));
    if v_etype not in ('impression','click','swipe') then continue; end if;
    update public.ad_campaigns set impressions_count = impressions_count + case when v_etype='impression' then 1 else 0 end,
      clicks_count = clicks_count + case when v_etype='click' then 1 else 0 end,
      swipes_count = swipes_count + case when v_etype='swipe' then 1 else 0 end
    where id::text = nullif(event_row->>'ad_id','') and upper(coalesce(status::text,''))='ACTIVE';
  end loop;
  return jsonb_build_object('accepted', v_count);
end $$;
grant execute on function public.flush_ad_campaign_metrics(jsonb) to anon, authenticated;
