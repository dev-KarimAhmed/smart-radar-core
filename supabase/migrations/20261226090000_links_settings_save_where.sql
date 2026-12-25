-- Supabase loads the `safeupdate` library for API roles, which refuses any UPDATE without WHERE.
-- The two single-row settings saves from the admin panel failed because of it.

CREATE OR REPLACE FUNCTION public.links_admin_set_config(
  p_actor uuid, p_quota_period_days integer, p_daily_cap integer, p_hourly_cap integer, p_dedupe_hours integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_old jsonb;
BEGIN
  SELECT to_jsonb(c) INTO v_old FROM public.links_platform_config c FOR UPDATE;
  UPDATE public.links_platform_config SET quota_period_days = p_quota_period_days, user_daily_cap = p_daily_cap,
    user_hourly_cap = p_hourly_cap, dedupe_window_hours = p_dedupe_hours, updated_at = now(), updated_by = p_actor
   WHERE id;
  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (p_actor, 'PLATFORM_CONFIG_CHANGED', jsonb_build_object('old', v_old,
    'new', (SELECT to_jsonb(c) FROM public.links_platform_config c)));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_set_rank_formula(
  p_actor uuid, p_period_days integer, p_min_reviews integer, p_min_opportunities integer,
  p_favorites_target integer, p_positive_min numeric, p_negative_max numeric, p_shield_days integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_old jsonb;
BEGIN
  SELECT to_jsonb(c) INTO v_old FROM public.links_platform_config c FOR UPDATE;
  UPDATE public.links_platform_config SET rank_period_days = p_period_days, rank_min_reviews = p_min_reviews,
    rank_min_opportunities = p_min_opportunities, rank_favorites_target = p_favorites_target,
    rank_positive_min = p_positive_min, rank_negative_max = p_negative_max, rank_shield_days = p_shield_days,
    updated_at = now(), updated_by = p_actor
   WHERE id;
  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (p_actor, 'RANK_FORMULA_CHANGED', jsonb_build_object('old', v_old));
  RETURN jsonb_build_object('success', true);
END;
$$;
