-- Links sector: quotas, campaigns, central distribution and the admin controls. Additive only.
--
-- Fail closed: every number starts NULL and whatever needs it is refused (or returns nothing)
-- until an admin sets it. Sector campaigns live in their own table on purpose: an ACTIVE row in
-- ad_campaigns is served to everybody by /api/ads/active, while a captain's campaign may only
-- reach riders who favorited that captain or a participating colleague. Behind links_sector_v1.
-- Deliberately absent (not approved in the spec): priority/conflict scheduling and any money.

CREATE TABLE IF NOT EXISTS public.links_platform_config (
  id boolean PRIMARY KEY DEFAULT true CHECK (id),
  quota_period_days integer CHECK (quota_period_days > 0),
  user_daily_cap integer CHECK (user_daily_cap >= 0),
  user_hourly_cap integer CHECK (user_hourly_cap >= 0),
  dedupe_window_hours integer CHECK (dedupe_window_hours > 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid
);
INSERT INTO public.links_platform_config (id) VALUES (true) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.links_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  atomic_key uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  publisher_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_key uuid NOT NULL,
  title text NOT NULL CHECK (char_length(title) BETWEEN 3 AND 80),
  body text NOT NULL DEFAULT '' CHECK (char_length(body) <= 300),
  link_url text CHECK (link_url ~* '^https://[^\s]+$' AND char_length(link_url) <= 500),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'PAUSED')),
  governorate_id integer,
  district_id integer,
  max_deliveries integer CHECK (max_deliveries >= 0),
  reviewed_by uuid,
  reviewed_at timestamptz,
  review_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (publisher_id, request_key),
  CHECK (ends_at > starts_at)
);

-- A nucleus founder agrees to open the nucleus to a campaign; members still opt in one by one.
CREATE TABLE IF NOT EXISTS public.links_campaign_scopes (
  campaign_id uuid NOT NULL REFERENCES public.links_campaigns(id) ON DELETE CASCADE,
  nucleus_id uuid NOT NULL REFERENCES public.links_nuclei(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'APPROVED', 'REJECTED')),
  decided_at timestamptz,
  PRIMARY KEY (campaign_id, nucleus_id)
);

CREATE TABLE IF NOT EXISTS public.links_campaign_participations (
  campaign_id uuid NOT NULL REFERENCES public.links_campaigns(id) ON DELETE CASCADE,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  PRIMARY KEY (campaign_id, captain_id)
);

-- One row per delivery, with the four measurement stages kept apart. "Exposure" = viewed_at.
CREATE TABLE IF NOT EXISTS public.links_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES public.links_campaigns(id) ON DELETE CASCADE,
  atomic_key uuid NOT NULL,
  rider_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sent_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz,
  viewed_at timestamptz,
  clicked_at timestamptz
);
CREATE INDEX IF NOT EXISTS links_deliveries_rider ON public.links_deliveries (rider_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS links_deliveries_campaign ON public.links_deliveries (campaign_id);

-- Demotion reviews are recorded and decided by people. Nothing here changes a tier.
CREATE TABLE IF NOT EXISTS public.links_rank_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  current_tier text NOT NULL,
  proposed_tier text NOT NULL,
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz,
  decision_note text
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['links_platform_config', 'links_campaigns', 'links_campaign_scopes',
      'links_campaign_participations', 'links_deliveries', 'links_rank_reviews'] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON public.%I FROM PUBLIC, anon, authenticated', t);
    EXECUTE format('GRANT ALL ON public.%I TO service_role', t);
  END LOOP;
END $$;

-- Two captains are colleagues when they share a structural ring (as founder or member).
CREATE OR REPLACE FUNCTION public.links_same_ring(p_a uuid, p_b uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  WITH rings AS (
    SELECT g.id AS group_id, g.founder_id AS captain_id FROM public.links_structural_groups g
    UNION ALL
    SELECT m.group_id, m.member_id FROM public.links_group_memberships m WHERE m.left_at IS NULL
  )
  SELECT EXISTS (SELECT 1 FROM rings a JOIN rings b USING (group_id)
                  WHERE a.captain_id = p_a AND b.captain_id = p_b AND p_a <> p_b);
$$;

CREATE OR REPLACE FUNCTION public.links_may_participate(p_captain uuid, p_campaign uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.links_campaigns c
     WHERE c.id = p_campaign AND c.publisher_id <> p_captain
       AND (public.links_same_ring(p_captain, c.publisher_id)
            OR EXISTS (SELECT 1 FROM public.links_campaign_scopes s
                         JOIN public.links_nuclei n ON n.id = s.nucleus_id AND n.status = 'ACTIVE'
                         JOIN public.links_nucleus_memberships m
                           ON m.nucleus_id = n.id AND m.status = 'ACTIVE' AND m.captain_id = p_captain
                        WHERE s.campaign_id = c.id AND s.status = 'APPROVED')));
$$;

-- Publish and participation quotas are separate counters; neither borrows from the other.
CREATE OR REPLACE FUNCTION public.links_quota_left(p_captain uuid, p_kind text)
RETURNS integer LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_policy public.links_rank_policies := public.links_captain_policy(p_captain);
  v_days integer;
  v_limit integer;
  v_used integer;
BEGIN
  SELECT quota_period_days INTO v_days FROM public.links_platform_config;
  v_limit := CASE p_kind WHEN 'PUBLISH' THEN v_policy.publish_quota ELSE v_policy.participation_quota END;
  IF v_limit IS NULL OR v_days IS NULL THEN RETURN NULL; END IF;
  IF p_kind = 'PUBLISH' THEN
    SELECT count(*) INTO v_used FROM public.links_campaigns
     WHERE publisher_id = p_captain AND status <> 'REJECTED' AND created_at > now() - make_interval(days => v_days);
  ELSE
    SELECT count(*) INTO v_used FROM public.links_campaign_participations
     WHERE captain_id = p_captain AND created_at > now() - make_interval(days => v_days);
  END IF;
  RETURN greatest(v_limit - v_used, 0);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_submit_campaign(
  p_request_key uuid, p_title text, p_body text, p_link_url text,
  p_starts_at timestamptz, p_ends_at timestamptz, p_nucleus_ids uuid[] DEFAULT '{}')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_title text := trim(coalesce(p_title, ''));
  v_body text := trim(coalesce(p_body, ''));
  v_link text := nullif(trim(coalesce(p_link_url, '')), '');
  v_left integer;
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  IF p_request_key IS NULL OR char_length(v_title) NOT BETWEEN 3 AND 80 OR char_length(v_body) > 300
     OR (v_link IS NOT NULL AND (v_link !~* '^https://[^\s]+$' OR char_length(v_link) > 500))
     OR p_starts_at IS NULL OR p_ends_at IS NULL OR p_ends_at <= p_starts_at OR p_ends_at <= now() THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_campaign');
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('links_quota:' || v_uid::text, 0));
  SELECT id INTO v_id FROM public.links_campaigns WHERE publisher_id = v_uid AND request_key = p_request_key;
  IF v_id IS NOT NULL THEN RETURN jsonb_build_object('success', true, 'campaign_id', v_id, 'status', 'already_submitted'); END IF;

  v_left := public.links_quota_left(v_uid, 'PUBLISH');
  IF v_left IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'policy_not_configured'); END IF;
  IF v_left = 0 THEN RETURN jsonb_build_object('success', false, 'error', 'publish_quota_exhausted'); END IF;

  INSERT INTO public.links_campaigns (publisher_id, request_key, title, body, link_url, starts_at, ends_at)
  VALUES (v_uid, p_request_key, v_title, v_body, v_link, p_starts_at, p_ends_at) RETURNING id INTO v_id;

  -- The publisher's own nucleus is open at once; another founder has to agree.
  INSERT INTO public.links_campaign_scopes (campaign_id, nucleus_id, status, decided_at)
  SELECT v_id, n.id,
         CASE WHEN n.founder_id = v_uid THEN 'APPROVED' ELSE 'REQUESTED' END,
         CASE WHEN n.founder_id = v_uid THEN now() END
    FROM public.links_nuclei n
   WHERE n.id = ANY (coalesce(p_nucleus_ids, '{}')) AND n.status = 'ACTIVE'
     AND (n.founder_id = v_uid OR public.links_same_ring(v_uid, n.founder_id));

  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id)
  VALUES (v_uid, 'CAMPAIGN_SUBMITTED', v_id);
  RETURN jsonb_build_object('success', true, 'campaign_id', v_id, 'status', 'PENDING');
END;
$$;

CREATE OR REPLACE FUNCTION public.links_decide_campaign_scope(p_campaign_id uuid, p_approve boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  IF p_approve IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_decision'); END IF;
  UPDATE public.links_campaign_scopes s
     SET status = CASE WHEN p_approve THEN 'APPROVED' ELSE 'REJECTED' END, decided_at = now()
    FROM public.links_nuclei n
   WHERE s.campaign_id = p_campaign_id AND s.nucleus_id = n.id AND n.founder_id = v_uid AND s.status = 'REQUESTED';
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'request_not_found'); END IF;
  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
  VALUES (v_uid, 'CAMPAIGN_SCOPE_DECIDED', p_campaign_id, jsonb_build_object('approved', p_approve));
  RETURN jsonb_build_object('success', true);
END;
$$;

-- Each captain joins or leaves for himself. Rejoining the same campaign is not charged twice.
CREATE OR REPLACE FUNCTION public.links_set_participation(p_campaign_id uuid, p_join boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_left integer;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;

  IF NOT coalesce(p_join, false) THEN
    UPDATE public.links_campaign_participations SET ended_at = now()
     WHERE campaign_id = p_campaign_id AND captain_id = v_uid AND ended_at IS NULL;
    IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'not_participating'); END IF;
  ELSE
    IF (public.links_captain_policy(v_uid)).tier IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.links_campaigns WHERE id = p_campaign_id AND status = 'APPROVED' AND ends_at > now())
       OR NOT public.links_may_participate(v_uid, p_campaign_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'not_eligible');
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('links_quota:' || v_uid::text, 0));
    UPDATE public.links_campaign_participations SET ended_at = NULL
     WHERE campaign_id = p_campaign_id AND captain_id = v_uid;
    IF NOT FOUND THEN
      v_left := public.links_quota_left(v_uid, 'PARTICIPATE');
      IF v_left IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'policy_not_configured'); END IF;
      IF v_left = 0 THEN RETURN jsonb_build_object('success', false, 'error', 'participation_quota_exhausted'); END IF;
      INSERT INTO public.links_campaign_participations (campaign_id, captain_id) VALUES (p_campaign_id, v_uid);
    END IF;
  END IF;
  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
  VALUES (v_uid, 'CAMPAIGN_PARTICIPATION', p_campaign_id, jsonb_build_object('joined', coalesce(p_join, false)));
  RETURN jsonb_build_object('success', true);
END;
$$;

-- Everything the captain's screen needs: quotas, own campaigns with counts, what can be joined.
CREATE OR REPLACE FUNCTION public.links_get_my_campaigns()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  RETURN jsonb_build_object(
    'success', true,
    'publish_left', public.links_quota_left(v_uid, 'PUBLISH'),
    'participation_left', public.links_quota_left(v_uid, 'PARTICIPATE'),
    'mine', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'status', c.status,
               'ends_at', c.ends_at, 'reason', c.review_reason,
               'participants', (SELECT count(*) FROM public.links_campaign_participations p WHERE p.campaign_id = c.id AND p.ended_at IS NULL),
               'sent', (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id),
               'viewed', (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id AND d.viewed_at IS NOT NULL),
               'clicked', (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id AND d.clicked_at IS NOT NULL))
             ORDER BY c.created_at DESC)
        FROM public.links_campaigns c WHERE c.publisher_id = v_uid), '[]'::jsonb),
    'available', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', c.id, 'title', c.title, 'body', c.body,
               'publisher', public.mask_display_name(pr.full_name), 'ends_at', c.ends_at,
               'joined', EXISTS (SELECT 1 FROM public.links_campaign_participations p
                                  WHERE p.campaign_id = c.id AND p.captain_id = v_uid AND p.ended_at IS NULL),
               'views_through_me', (SELECT count(*) FROM public.links_deliveries d
                                     WHERE d.campaign_id = c.id AND d.captain_id = v_uid AND d.viewed_at IS NOT NULL))
             ORDER BY c.created_at DESC)
        FROM public.links_campaigns c JOIN public.profiles pr ON pr.id = c.publisher_id
       WHERE c.status = 'APPROVED' AND c.ends_at > now() AND public.links_may_participate(v_uid, c.id)), '[]'::jsonb),
    'scope_requests', coalesce((
      SELECT jsonb_agg(jsonb_build_object('campaign_id', c.id, 'title', c.title,
               'publisher', public.mask_display_name(pr.full_name)) ORDER BY c.created_at)
        FROM public.links_campaign_scopes s
        JOIN public.links_nuclei n ON n.id = s.nucleus_id AND n.founder_id = v_uid
        JOIN public.links_campaigns c ON c.id = s.campaign_id
        JOIN public.profiles pr ON pr.id = c.publisher_id
       WHERE s.status = 'REQUESTED'), '[]'::jsonb),
    'nuclei', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', n.id, 'name', n.name, 'mine', n.founder_id = v_uid))
        FROM public.links_nuclei n
       WHERE n.status = 'ACTIVE' AND (n.founder_id = v_uid OR public.links_same_ring(v_uid, n.founder_id))), '[]'::jsonb));
END;
$$;

-- Nuclei founded by captains who share a ring with me and that I have not joined.
CREATE OR REPLACE FUNCTION public.links_list_joinable_nuclei()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  RETURN jsonb_build_object('success', true,
    'can_found', coalesce((public.links_captain_policy(v_uid)).can_found_nucleus, false),
    'nuclei', coalesce((
      SELECT jsonb_agg(jsonb_build_object('id', n.id, 'name', n.name, 'founder', public.mask_display_name(p.full_name)))
        FROM public.links_nuclei n JOIN public.profiles p ON p.id = n.founder_id
       WHERE n.status <> 'FROZEN' AND public.links_same_ring(v_uid, n.founder_id)
         AND NOT EXISTS (SELECT 1 FROM public.links_nucleus_memberships m
                          WHERE m.nucleus_id = n.id AND m.captain_id = v_uid AND m.status IN ('REQUESTED', 'ACTIVE'))), '[]'::jsonb));
END;
$$;

-- The distribution decision. The server alone picks what a rider receives.
--   * audience: riders who favorited the publisher or a participating captain
--   * one atomic_key per campaign: never twice to a rider inside the dedupe window, however many
--     captains carry it; an unseen delivery is re-served, not counted again
--   * the rider's hourly and daily caps and the campaign's capacity are reserved at send time
--   * favorites rotate (least recently heard from first), completed trips break ties
CREATE OR REPLACE FUNCTION public.links_get_sector_ads()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_cfg public.links_platform_config;
  v_gov integer;
  v_district integer;
  v_room integer;
  r record;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  SELECT * INTO v_cfg FROM public.links_platform_config;
  SELECT governorate_id, district_id INTO v_gov, v_district FROM public.profiles
   WHERE id = v_uid AND public.links_normalize_role(role::text) = 'RIDER'
     AND upper(coalesce(status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED');
  IF NOT FOUND OR v_cfg.user_daily_cap IS NULL OR v_cfg.user_hourly_cap IS NULL
     OR v_cfg.dedupe_window_hours IS NULL THEN
    RETURN jsonb_build_object('success', true, 'items', '[]'::jsonb);
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('links_rider:' || v_uid::text, 0));
  SELECT least(
      v_cfg.user_daily_cap - (SELECT count(*) FROM public.links_deliveries WHERE rider_id = v_uid AND sent_at > now() - interval '24 hours'),
      v_cfg.user_hourly_cap - (SELECT count(*) FROM public.links_deliveries WHERE rider_id = v_uid AND sent_at > now() - interval '1 hour'))
    INTO v_room;

  IF v_room > 0 THEN
    FOR r IN
      WITH carriers AS (
        SELECT c.id AS campaign_id, c.publisher_id AS captain_id, true AS is_publisher
          FROM public.links_campaigns c
        UNION ALL
        SELECT p.campaign_id, p.captain_id, false FROM public.links_campaign_participations p
          JOIN public.profiles cp ON cp.id = p.captain_id
         WHERE p.ended_at IS NULL AND upper(coalesce(cp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
           AND public.links_may_participate(p.captain_id, p.campaign_id)
      ),
      eligible AS (
        SELECT DISTINCT ON (c.id) c.id, c.atomic_key, c.created_at, k.captain_id,
               (SELECT max(d.sent_at) FROM public.links_deliveries d WHERE d.rider_id = v_uid AND d.captain_id = k.captain_id) AS last_heard,
               (SELECT count(*) FROM public.ride_requests t WHERE t.rider_id = v_uid AND t.accepted_captain_id = k.captain_id
                   AND upper(t.status::text) = 'COMPLETED') AS trips
          FROM public.links_campaigns c
          JOIN carriers k ON k.campaign_id = c.id
          JOIN public.rider_favorite_captains f ON f.rider_id = v_uid AND f.captain_id = k.captain_id
         WHERE c.status = 'APPROVED' AND now() >= c.starts_at AND now() < c.ends_at
           AND coalesce((public.links_captain_policy(c.publisher_id)).publish_quota, 0) > 0
           AND (c.governorate_id IS NULL OR c.governorate_id = v_gov)
           AND (c.district_id IS NULL OR c.district_id = v_district)
           AND NOT EXISTS (SELECT 1 FROM public.links_deliveries d WHERE d.rider_id = v_uid AND d.atomic_key = c.atomic_key
                             AND d.sent_at > now() - make_interval(hours => v_cfg.dedupe_window_hours))
         ORDER BY c.id, k.is_publisher DESC, trips DESC
      )
      SELECT e.*, row_number() OVER (PARTITION BY e.captain_id ORDER BY e.created_at) AS turn FROM eligible e
       ORDER BY turn, e.last_heard NULLS FIRST, e.trips DESC, e.created_at
    LOOP
      EXIT WHEN v_room <= 0;
      -- Locking the campaign row serialises the capacity reservation.
      PERFORM 1 FROM public.links_campaigns c WHERE c.id = r.id
        AND c.max_deliveries > (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id)
        FOR UPDATE;
      CONTINUE WHEN NOT FOUND;
      INSERT INTO public.links_deliveries (campaign_id, atomic_key, rider_id, captain_id)
      VALUES (r.id, r.atomic_key, v_uid, r.captain_id);
      v_room := v_room - 1;
    END LOOP;
  END IF;

  -- Still unseen and still valid: favorites, schedule, status and participation are rechecked.
  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(jsonb_build_object('delivery_id', d.id, 'title', c.title, 'body', c.body, 'link_url', c.link_url,
             'captain', public.mask_display_name(p.full_name)) ORDER BY d.sent_at, d.id)
      FROM public.links_deliveries d
      JOIN public.links_campaigns c ON c.id = d.campaign_id
      JOIN public.profiles p ON p.id = d.captain_id
      JOIN public.rider_favorite_captains f ON f.rider_id = d.rider_id AND f.captain_id = d.captain_id
     WHERE d.rider_id = v_uid AND d.viewed_at IS NULL AND d.sent_at > now() - interval '24 hours'
       AND c.status = 'APPROVED' AND now() < c.ends_at
       AND (d.captain_id = c.publisher_id OR EXISTS (SELECT 1 FROM public.links_campaign_participations x
              WHERE x.campaign_id = c.id AND x.captain_id = d.captain_id AND x.ended_at IS NULL))), '[]'::jsonb));
END;
$$;

-- Each stage is stamped once, so a retry changes nothing.
CREATE OR REPLACE FUNCTION public.links_record_exposure(p_delivery_id uuid, p_stage text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_stage text := upper(coalesce(p_stage, ''));
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  IF v_stage NOT IN ('DELIVERED', 'VIEWED', 'CLICKED') THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_stage'); END IF;
  UPDATE public.links_deliveries SET
      delivered_at = coalesce(delivered_at, now()),
      viewed_at = CASE WHEN v_stage IN ('VIEWED', 'CLICKED') THEN coalesce(viewed_at, now()) ELSE viewed_at END,
      clicked_at = CASE WHEN v_stage = 'CLICKED' THEN coalesce(clicked_at, now()) ELSE clicked_at END
   WHERE id = p_delivery_id AND rider_id = v_uid;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'delivery_not_found'); END IF;
  RETURN jsonb_build_object('success', true);
END;
$$;

-- Admin functions: service_role only. The API route authenticates the admin and passes its id.
CREATE OR REPLACE FUNCTION public.links_admin_get_state()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT jsonb_build_object(
    'success', true,
    'enabled', coalesce((SELECT enabled FROM public.app_flags WHERE flag = 'links_sector_v1'), false),
    'config', (SELECT to_jsonb(c) FROM public.links_platform_config c),
    'policies', (SELECT jsonb_agg(to_jsonb(p) ORDER BY array_position(ARRAY['BRONZE','SILVER','GOLD','PLATINUM','DIAMOND'], p.tier))
                   FROM public.links_rank_policies p),
    'campaigns', coalesce((SELECT jsonb_agg(x) FROM (
        SELECT c.id, c.title, c.body, c.link_url, c.status, c.starts_at, c.ends_at, c.governorate_id, c.district_id,
               c.max_deliveries, c.review_reason, p.full_name AS publisher, p.serial_id,
               (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id) AS sent,
               (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id AND d.viewed_at IS NOT NULL) AS viewed
          FROM public.links_campaigns c JOIN public.profiles p ON p.id = c.publisher_id
         ORDER BY (c.status = 'PENDING') DESC, c.created_at DESC LIMIT 100) x), '[]'::jsonb),
    'nuclei', coalesce((SELECT jsonb_agg(x) FROM (
        SELECT n.id, n.name, n.status, p.full_name AS founder, p.serial_id,
               (SELECT count(*) FROM public.links_nucleus_memberships m WHERE m.nucleus_id = n.id AND m.status = 'ACTIVE') AS members
          FROM public.links_nuclei n JOIN public.profiles p ON p.id = n.founder_id
         ORDER BY n.created_at DESC LIMIT 100) x), '[]'::jsonb),
    'audit', coalesce((SELECT jsonb_agg(x) FROM (
        SELECT event_type, actor_id, payload, created_at FROM public.links_audit_events ORDER BY id DESC LIMIT 50) x), '[]'::jsonb));
$$;

CREATE OR REPLACE FUNCTION public.links_admin_set_config(
  p_actor uuid, p_quota_period_days integer, p_daily_cap integer, p_hourly_cap integer, p_dedupe_hours integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_old jsonb;
BEGIN
  SELECT to_jsonb(c) INTO v_old FROM public.links_platform_config c FOR UPDATE;
  UPDATE public.links_platform_config SET quota_period_days = p_quota_period_days, user_daily_cap = p_daily_cap,
    user_hourly_cap = p_hourly_cap, dedupe_window_hours = p_dedupe_hours, updated_at = now(), updated_by = p_actor;
  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (p_actor, 'PLATFORM_CONFIG_CHANGED', jsonb_build_object('old', v_old,
    'new', (SELECT to_jsonb(c) FROM public.links_platform_config c)));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_set_rank_policy(
  p_actor uuid, p_tier text, p_can_join boolean, p_min_members integer, p_max_members integer,
  p_publish_quota integer, p_participation_quota integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_old jsonb;
BEGIN
  SELECT to_jsonb(p) INTO v_old FROM public.links_rank_policies p WHERE tier = upper(coalesce(p_tier, '')) FOR UPDATE;
  IF v_old IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'unknown_tier'); END IF;
  UPDATE public.links_rank_policies
     SET can_join_nucleus = p_can_join, nucleus_min_members = p_min_members, nucleus_max_members = p_max_members,
         publish_quota = p_publish_quota, participation_quota = p_participation_quota, updated_at = now(), updated_by = p_actor
   WHERE tier = upper(p_tier);
  PERFORM public.links_refresh_nucleus_status(id) FROM public.links_nuclei;
  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (p_actor, 'RANK_POLICY_CHANGED', jsonb_build_object('old', v_old,
    'new', (SELECT to_jsonb(p) FROM public.links_rank_policies p WHERE tier = upper(p_tier))));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_review_campaign(
  p_actor uuid, p_campaign_id uuid, p_status text, p_reason text,
  p_max_deliveries integer, p_governorate_id integer, p_district_id integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_status text := upper(coalesce(p_status, ''));
  v_old text;
BEGIN
  IF v_status NOT IN ('APPROVED', 'REJECTED', 'PAUSED') THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_decision'); END IF;
  IF v_status = 'APPROVED' AND p_max_deliveries IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'capacity_required');
  END IF;
  SELECT status INTO v_old FROM public.links_campaigns WHERE id = p_campaign_id FOR UPDATE;
  IF v_old IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'campaign_not_found'); END IF;
  UPDATE public.links_campaigns SET status = v_status, review_reason = nullif(trim(coalesce(p_reason, '')), ''),
    reviewed_by = p_actor, reviewed_at = now(),
    max_deliveries = CASE WHEN v_status = 'APPROVED' THEN p_max_deliveries ELSE max_deliveries END,
    governorate_id = CASE WHEN v_status = 'APPROVED' THEN p_governorate_id ELSE governorate_id END,
    district_id = CASE WHEN v_status = 'APPROVED' THEN p_district_id ELSE district_id END
   WHERE id = p_campaign_id;
  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
  VALUES (p_actor, 'CAMPAIGN_REVIEWED', p_campaign_id, jsonb_build_object('old', v_old, 'new', v_status,
    'reason', p_reason, 'capacity', p_max_deliveries, 'governorate_id', p_governorate_id, 'district_id', p_district_id));
  RETURN jsonb_build_object('success', true);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_set_nucleus_frozen(p_actor uuid, p_nucleus_id uuid, p_frozen boolean, p_reason text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  UPDATE public.links_nuclei SET status = CASE WHEN p_frozen THEN 'FROZEN' ELSE 'PENDING' END WHERE id = p_nucleus_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'nucleus_not_found'); END IF;
  IF NOT p_frozen THEN PERFORM public.links_refresh_nucleus_status(p_nucleus_id); END IF;
  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
  VALUES (p_actor, CASE WHEN p_frozen THEN 'NUCLEUS_FROZEN' ELSE 'NUCLEUS_UNFROZEN' END, p_nucleus_id,
          jsonb_build_object('reason', p_reason));
  RETURN jsonb_build_object('success', true);
END;
$$;

DO $$
DECLARE f text;
BEGIN
  -- internal helpers and admin functions: never callable by a signed-in user
  FOREACH f IN ARRAY ARRAY[
    'links_same_ring(uuid, uuid)', 'links_may_participate(uuid, uuid)', 'links_quota_left(uuid, text)',
    'links_admin_get_state()', 'links_admin_set_config(uuid, integer, integer, integer, integer)',
    'links_admin_set_rank_policy(uuid, text, boolean, integer, integer, integer, integer)',
    'links_admin_review_campaign(uuid, uuid, text, text, integer, integer, integer)',
    'links_admin_set_nucleus_frozen(uuid, uuid, boolean, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'links_submit_campaign(uuid, text, text, text, timestamptz, timestamptz, uuid[])',
    'links_decide_campaign_scope(uuid, boolean)', 'links_set_participation(uuid, boolean)',
    'links_get_my_campaigns()', 'links_list_joinable_nuclei()', 'links_get_sector_ads()',
    'links_record_exposure(uuid, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', f);
  END LOOP;
END $$;
