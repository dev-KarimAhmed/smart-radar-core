-- Links sector: hybrid rank recommendation (shadow mode), 72h-safe governance snapshots and
-- AI screening notes. Additive only. Every number starts NULL, and NULL keeps the feature closed.
-- NOTHING here writes profiles.tier: the live rank engine stays the only owner of the rank.

ALTER TABLE public.links_platform_config
  ADD COLUMN IF NOT EXISTS rank_period_days integer CHECK (rank_period_days > 0),
  ADD COLUMN IF NOT EXISTS rank_min_reviews integer CHECK (rank_min_reviews > 0),
  ADD COLUMN IF NOT EXISTS rank_min_opportunities integer CHECK (rank_min_opportunities > 0),
  ADD COLUMN IF NOT EXISTS rank_favorites_target integer CHECK (rank_favorites_target > 0),
  ADD COLUMN IF NOT EXISTS rank_positive_min numeric CHECK (rank_positive_min BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rank_negative_max numeric CHECK (rank_negative_max BETWEEN 1 AND 5),
  ADD COLUMN IF NOT EXISTS rank_shield_days integer CHECK (rank_shield_days >= 0);

ALTER TABLE public.links_rank_policies
  ADD COLUMN IF NOT EXISTS promote_score integer CHECK (promote_score BETWEEN 0 AND 100),
  ADD COLUMN IF NOT EXISTS demote_score integer CHECK (demote_score BETWEEN 0 AND 100);

ALTER TABLE public.links_rank_reviews ADD COLUMN IF NOT EXISTS metrics jsonb;
CREATE UNIQUE INDEX IF NOT EXISTS links_rank_reviews_open
  ON public.links_rank_reviews (captain_id) WHERE status = 'PENDING';

ALTER TABLE public.links_campaigns
  ADD COLUMN IF NOT EXISTS ai_verdict text CHECK (ai_verdict IN ('CLEAN', 'FLAGGED')),
  ADD COLUMN IF NOT EXISTS ai_notes text,
  ADD COLUMN IF NOT EXISTS ai_checked_at timestamptz;

-- Counts only: no rider, no comment, no trip. Survives the 72h purge.
CREATE TABLE IF NOT EXISTS public.links_rank_snapshots (
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  day date NOT NULL,
  trips_assigned integer NOT NULL DEFAULT 0,
  trips_completed integer NOT NULL DEFAULT 0,
  reviews_total integer NOT NULL DEFAULT 0,
  reviews_positive integer NOT NULL DEFAULT 0,
  reviews_negative integer NOT NULL DEFAULT 0,
  favorites integer,
  PRIMARY KEY (captain_id, day)
);
ALTER TABLE public.links_rank_snapshots ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.links_rank_snapshots FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.links_rank_snapshots TO service_role;

CREATE OR REPLACE FUNCTION public.links_take_rank_snapshot()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  c public.links_platform_config;
BEGIN
  SELECT * INTO c FROM public.links_platform_config;
  IF c.rank_positive_min IS NULL OR c.rank_negative_max IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'policy_not_configured');
  END IF;

  -- The source rows are purged after 72h, so a later recount can only be smaller: keep the larger.
  INSERT INTO public.links_rank_snapshots AS s (captain_id, day, trips_assigned, trips_completed)
  SELECT t.accepted_captain_id, (t.created_at AT TIME ZONE 'UTC')::date, count(*),
         count(*) FILTER (WHERE upper(t.status::text) = 'COMPLETED')
    FROM public.ride_requests t JOIN public.profiles p ON p.id = t.accepted_captain_id
   WHERE t.created_at > now() - interval '4 days'
   GROUP BY 1, 2
  ON CONFLICT (captain_id, day) DO UPDATE SET
    trips_assigned = greatest(s.trips_assigned, excluded.trips_assigned),
    trips_completed = greatest(s.trips_completed, excluded.trips_completed);

  INSERT INTO public.links_rank_snapshots AS s (captain_id, day, reviews_total, reviews_positive, reviews_negative)
  SELECT r.reviewee_id, (r.created_at AT TIME ZONE 'UTC')::date, count(*),
         count(*) FILTER (WHERE public.sovereign_stars_to_rating(r.detailed_stars) >= c.rank_positive_min),
         count(*) FILTER (WHERE public.sovereign_stars_to_rating(r.detailed_stars) <= c.rank_negative_max)
    FROM public.reviews r JOIN public.profiles p ON p.id = r.reviewee_id
   WHERE r.created_at > now() - interval '4 days'
     AND public.links_normalize_role(p.role::text) = 'CAPTAIN'
   GROUP BY 1, 2
  ON CONFLICT (captain_id, day) DO UPDATE SET
    reviews_total = greatest(s.reviews_total, excluded.reviews_total),
    reviews_positive = greatest(s.reviews_positive, excluded.reviews_positive),
    reviews_negative = greatest(s.reviews_negative, excluded.reviews_negative);

  INSERT INTO public.links_rank_snapshots AS s (captain_id, day, favorites)
  SELECT p.id, (now() AT TIME ZONE 'UTC')::date,
         (SELECT count(DISTINCT f.rider_id) FROM public.rider_favorite_captains f WHERE f.captain_id = p.id)
    FROM public.profiles p WHERE public.links_normalize_role(p.role::text) = 'CAPTAIN'
  ON CONFLICT (captain_id, day) DO UPDATE SET favorites = excluded.favorites;

  RETURN jsonb_build_object('success', true);
END;
$$;

-- Promotion and demotion are two separate tracks (weights from the spec). A demotion signal is
-- never hidden by activity. The result is a proposal for an admin, not a rank change.
CREATE OR REPLACE FUNCTION public.links_admin_run_rank_evaluation(p_actor uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  c public.links_platform_config;
  v_tiers constant text[] := ARRAY['BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND'];
  r record;
  v_rank integer;
  v_up numeric;
  v_down numeric;
  v_activity numeric;
  v_target text;
  v_count integer := 0;
  v_short integer := 0;
BEGIN
  SELECT * INTO c FROM public.links_platform_config;
  IF c.rank_period_days IS NULL OR c.rank_min_reviews IS NULL OR c.rank_min_opportunities IS NULL
     OR c.rank_favorites_target IS NULL OR c.rank_positive_min IS NULL OR c.rank_negative_max IS NULL
     OR c.rank_shield_days IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'policy_not_configured');
  END IF;
  PERFORM public.links_take_rank_snapshot();

  FOR r IN
    SELECT p.id, upper(coalesce(p.tier::text, 'BRONZE')) AS tier,
           coalesce(sum(s.trips_assigned), 0) AS assigned, coalesce(sum(s.trips_completed), 0) AS completed,
           coalesce(sum(s.reviews_total), 0) AS reviews, coalesce(sum(s.reviews_positive), 0) AS positive,
           coalesce(sum(s.reviews_negative), 0) AS negative,
           coalesce((array_agg(s.favorites ORDER BY s.day DESC) FILTER (WHERE s.favorites IS NOT NULL))[1], 0) AS fav_now,
           coalesce((array_agg(s.favorites ORDER BY s.day) FILTER (WHERE s.favorites IS NOT NULL))[1], 0) AS fav_start
      FROM public.profiles p
      JOIN public.links_rank_snapshots s ON s.captain_id = p.id
       AND s.day > (now() AT TIME ZONE 'UTC')::date - c.rank_period_days
     WHERE public.links_normalize_role(p.role::text) = 'CAPTAIN'
     GROUP BY p.id, p.tier
  LOOP
    IF r.reviews < c.rank_min_reviews OR r.assigned < c.rank_min_opportunities THEN
      v_short := v_short + 1;
      CONTINUE;
    END IF;
    v_rank := array_position(v_tiers, r.tier);
    CONTINUE WHEN v_rank IS NULL;
    v_activity := least(r.completed::numeric / r.assigned, 1);
    v_up := round(100 * (0.40 * least(r.fav_now::numeric / c.rank_favorites_target, 1)
                         + 0.35 * v_activity + 0.25 * (r.positive::numeric / r.reviews)));
    v_down := round(100 * (0.60 * (r.negative::numeric / r.reviews) + 0.30 * (1 - v_activity)
                           + 0.10 * CASE WHEN r.fav_start > 0
                                         THEN greatest(r.fav_start - r.fav_now, 0)::numeric / r.fav_start ELSE 0 END));
    v_target := NULL;
    IF v_rank > 1 AND v_down >= (SELECT demote_score FROM public.links_rank_policies WHERE tier = r.tier) THEN
      v_target := v_tiers[v_rank - 1];
    ELSIF v_rank < 5 AND v_up >= (SELECT promote_score FROM public.links_rank_policies WHERE tier = v_tiers[v_rank + 1])
          AND NOT coalesce(v_down >= (SELECT demote_score FROM public.links_rank_policies WHERE tier = r.tier), false) THEN
      v_target := v_tiers[v_rank + 1];
    END IF;
    CONTINUE WHEN v_target IS NULL;

    INSERT INTO public.links_rank_reviews (captain_id, current_tier, proposed_tier, reason, metrics)
    VALUES (r.id, r.tier, v_target,
            CASE WHEN array_position(v_tiers, v_target) > v_rank THEN 'PROMOTION' ELSE 'DEMOTION' END,
            jsonb_build_object('up', v_up, 'down', v_down, 'favorites', r.fav_now, 'completed', r.completed,
              'assigned', r.assigned, 'reviews', r.reviews, 'positive', r.positive, 'negative', r.negative))
    ON CONFLICT (captain_id) WHERE status = 'PENDING' DO NOTHING;
    IF FOUND THEN v_count := v_count + 1; END IF;
  END LOOP;

  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (p_actor, 'RANK_EVALUATION', jsonb_build_object('proposals', v_count, 'not_enough_evidence', v_short));
  RETURN jsonb_build_object('success', true, 'proposals', v_count, 'not_enough_evidence', v_short);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_decide_rank_review(p_actor uuid, p_review_id uuid, p_approve boolean, p_note text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v public.links_rank_reviews;
  v_shield integer;
BEGIN
  SELECT * INTO v FROM public.links_rank_reviews WHERE id = p_review_id AND status = 'PENDING' FOR UPDATE;
  IF v.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'request_not_found'); END IF;
  SELECT rank_shield_days INTO v_shield FROM public.links_platform_config;
  IF p_approve AND v.reason = 'DEMOTION'
     AND (v_shield IS NULL OR v.created_at > now() - make_interval(days => v_shield)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'shield_active');
  END IF;
  UPDATE public.links_rank_reviews SET status = CASE WHEN p_approve THEN 'APPROVED' ELSE 'REJECTED' END,
    decided_by = p_actor, decided_at = now(), decision_note = left(p_note, 300) WHERE id = v.id;
  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
  VALUES (p_actor, 'RANK_REVIEW_DECIDED', v.captain_id,
          jsonb_build_object('approved', p_approve, 'from', v.current_tier, 'to', v.proposed_tier));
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
    updated_at = now(), updated_by = p_actor;
  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (p_actor, 'RANK_FORMULA_CHANGED', jsonb_build_object('old', v_old));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_set_rank_thresholds(p_actor uuid, p_tier text, p_promote integer, p_demote integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.links_rank_policies SET promote_score = p_promote, demote_score = p_demote,
    updated_at = now(), updated_by = p_actor WHERE tier = upper(coalesce(p_tier, ''));
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'unknown_tier'); END IF;
  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (p_actor, 'RANK_THRESHOLDS_CHANGED', jsonb_build_object('tier', p_tier, 'promote', p_promote, 'demote', p_demote));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_record_screening(p_actor uuid, p_campaign_id uuid, p_verdict text, p_notes text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.links_campaigns SET ai_verdict = p_verdict, ai_notes = left(p_notes, 500), ai_checked_at = now()
   WHERE id = p_campaign_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'campaign_not_found'); END IF;
  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
  VALUES (p_actor, 'CAMPAIGN_SCREENED', p_campaign_id, jsonb_build_object('verdict', p_verdict));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_get_rank_state()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'success', true,
    'reviews', coalesce((SELECT jsonb_agg(x) FROM (
        SELECT v.id, v.current_tier, v.proposed_tier, v.reason, v.metrics, v.created_at, p.full_name, p.serial_id
          FROM public.links_rank_reviews v JOIN public.profiles p ON p.id = v.captain_id
         WHERE v.status = 'PENDING' ORDER BY v.created_at LIMIT 100) x), '[]'::jsonb),
    'screenings', coalesce((SELECT jsonb_object_agg(id, jsonb_build_object('verdict', ai_verdict, 'notes', ai_notes))
        FROM public.links_campaigns WHERE ai_verdict IS NOT NULL), '{}'::jsonb));
$$;

DO $$
DECLARE f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'links_take_rank_snapshot()', 'links_admin_run_rank_evaluation(uuid)',
    'links_admin_decide_rank_review(uuid, uuid, boolean, text)',
    'links_admin_set_rank_formula(uuid, integer, integer, integer, integer, numeric, numeric, integer)',
    'links_admin_set_rank_thresholds(uuid, text, integer, integer)',
    'links_admin_record_screening(uuid, uuid, text, text)', 'links_admin_get_rank_state()'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
END $$;
