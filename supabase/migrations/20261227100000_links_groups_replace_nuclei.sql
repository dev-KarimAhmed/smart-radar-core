-- =====================================================================
-- Links sector: captain groups take the place of the advertising nuclei.
-- Needs the client's group migrations (20261221020000 .. 20261223060000).
--
-- * "Colleagues" are now captains who agreed to be in the same group. Leaving ends it at once.
-- * A captain invited with one of our links gets a pending group invitation to accept.
-- * The nucleus functions are closed. Its tables and rows stay as they are.
-- * Two helpers for the group screen: what the ads look like, and sending an ad by serial number.
-- * Riders are shown the group ads their captains agreed to carry, inside the client's caps.
-- =====================================================================

BEGIN;

-- One row per captain per group. A captain is in the group they lead and in the one above them.
CREATE OR REPLACE VIEW public.links_group_rings WITH (security_invoker = true) AS
  SELECT m.captain_id AS anchor_id, m.captain_id
    FROM public.captain_group_memberships m WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
  UNION
  SELECT m.parent_captain_id, m.captain_id
    FROM public.captain_group_memberships m
   WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND m.parent_captain_id IS NOT NULL;
REVOKE ALL ON public.links_group_rings FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.links_group_rings TO service_role;

CREATE OR REPLACE FUNCTION public.links_same_ring(p_a uuid, p_b uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  SELECT p_a <> p_b
     AND EXISTS (SELECT 1 FROM public.links_group_rings a JOIN public.links_group_rings b USING (anchor_id)
                  WHERE a.captain_id = p_a AND b.captain_id = p_b)
     AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub
                      WHERE (ub.blocker_id = p_a AND ub.blocked_id = p_b) OR (ub.blocker_id = p_b AND ub.blocked_id = p_a));
$fn$;

CREATE OR REPLACE FUNCTION public.links_may_participate(p_captain uuid, p_campaign uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  SELECT EXISTS (SELECT 1 FROM public.links_campaigns c
                  WHERE c.id = p_campaign AND public.links_same_ring(p_captain, c.publisher_id));
$fn$;

-- p_nucleus_ids is kept so that older app versions keep working. It is ignored.
CREATE OR REPLACE FUNCTION public.links_submit_campaign(p_request_key uuid, p_title text, p_body text, p_link_url text, p_starts_at timestamp with time zone, p_ends_at timestamp with time zone, p_nucleus_ids uuid[] DEFAULT '{}'::uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $fn$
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

  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id)
  VALUES (v_uid, 'CAMPAIGN_SUBMITTED', v_id);
  RETURN jsonb_build_object('success', true, 'campaign_id', v_id, 'status', 'PENDING');
END;
$fn$;

CREATE OR REPLACE FUNCTION public.links_get_my_campaigns()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $fn$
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
       WHERE c.status = 'APPROVED' AND c.ends_at > now() AND public.links_may_participate(v_uid, c.id)), '[]'::jsonb));
END;
$fn$;

CREATE OR REPLACE FUNCTION public.links_admin_get_state()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $fn$
  SELECT jsonb_build_object(
    'success', true,
    'enabled', coalesce((SELECT enabled FROM public.app_flags WHERE flag = 'links_sector_v1'), false),
    'config', (SELECT to_jsonb(c) FROM public.links_platform_config c),
    'policies', (SELECT jsonb_agg(to_jsonb(p) - '{can_found_nucleus,can_join_nucleus,nucleus_min_members,nucleus_max_members}'::text[] ORDER BY array_position(ARRAY['BRONZE','SILVER','GOLD','PLATINUM','DIAMOND'], p.tier))
                   FROM public.links_rank_policies p),
    'campaigns', coalesce((SELECT jsonb_agg(x) FROM (
        SELECT c.id, c.title, c.body, c.link_url, c.status, c.starts_at, c.ends_at, c.governorate_id, c.district_id,
               c.max_deliveries, c.review_reason, p.full_name AS publisher, p.serial_id,
               (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id) AS sent,
               (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id AND d.viewed_at IS NOT NULL) AS viewed
          FROM public.links_campaigns c JOIN public.profiles p ON p.id = c.publisher_id
         ORDER BY (c.status = 'PENDING') DESC, c.created_at DESC LIMIT 100) x), '[]'::jsonb),
    'groups', coalesce((SELECT jsonb_agg(x) FROM (
        SELECT a.id, a.full_name AS anchor, a.serial_id, count(DISTINCT r.captain_id) AS members
          FROM public.links_group_rings r JOIN public.profiles a ON a.id = r.anchor_id
         GROUP BY a.id, a.full_name, a.serial_id HAVING count(DISTINCT r.captain_id) > 1
         ORDER BY count(DISTINCT r.captain_id) DESC, a.id LIMIT 100) x), '[]'::jsonb),
    'audit', coalesce((SELECT jsonb_agg(x) FROM (
        SELECT event_type, actor_id, payload, created_at FROM public.links_audit_events ORDER BY id DESC LIMIT 50) x), '[]'::jsonb));
$fn$;

CREATE OR REPLACE FUNCTION public.links_admin_set_rank_quotas(
  p_actor uuid, p_tier text, p_publish_quota integer, p_participation_quota integer)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_old jsonb;
BEGIN
  SELECT jsonb_build_object('publish_quota', publish_quota, 'participation_quota', participation_quota) INTO v_old
    FROM public.links_rank_policies WHERE tier = upper(coalesce(p_tier, '')) FOR UPDATE;
  IF v_old IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'unknown_tier'); END IF;
  UPDATE public.links_rank_policies
     SET publish_quota = p_publish_quota, participation_quota = p_participation_quota, updated_at = now(), updated_by = p_actor
   WHERE tier = upper(p_tier);
  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (p_actor, 'RANK_POLICY_CHANGED', jsonb_build_object('tier', upper(p_tier), 'old', v_old,
    'new', jsonb_build_object('publish_quota', p_publish_quota, 'participation_quota', p_participation_quota)));
  RETURN jsonb_build_object('success', true);
END;
$fn$;
REVOKE ALL ON FUNCTION public.links_admin_set_rank_quotas(uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.links_admin_set_rank_quotas(uuid, text, integer, integer) TO service_role;

-- A captain invited with our link: keep the client's one-time record and open the group invitation.
-- Nothing is joined here; the captain accepts or ignores it from the group screen.
CREATE OR REPLACE FUNCTION public.links_open_group_invitation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF NEW.invitee_role <> 'CAPTAIN' OR NEW.unlinked_at IS NOT NULL THEN RETURN NEW; END IF;
  BEGIN
    INSERT INTO public.captain_peer_invitations (inviter_captain_id, invitee_captain_id)
    VALUES (NEW.inviter_id, NEW.invitee_id) ON CONFLICT DO NOTHING;
    INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, status)
    VALUES (NEW.invitee_id, NEW.inviter_id, 'PENDING_CONSENT') ON CONFLICT DO NOTHING;
  EXCEPTION WHEN raise_exception THEN
    -- Two captains inviting each other in a circle: the invitation is recorded, no group opens.
    IF SQLERRM <> 'captain_peer_cycle_blocked' THEN RAISE; END IF;
  END;
  RETURN NEW;
END;
$fn$;
REVOKE ALL ON FUNCTION public.links_open_group_invitation() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS links_open_group_invitation ON public.links_direct_invitations;
CREATE TRIGGER links_open_group_invitation AFTER INSERT ON public.links_direct_invitations
  FOR EACH ROW EXECUTE FUNCTION public.links_open_group_invitation();

-- Captains who already came through a link get the same invitation to accept.
INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, status)
SELECT i.invitee_id, i.inviter_id, 'PENDING_CONSENT'
  FROM public.links_direct_invitations i
 WHERE i.invitee_role = 'CAPTAIN' AND i.unlinked_at IS NULL
   AND NOT EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = i.invitee_id)
ON CONFLICT DO NOTHING;

-- A captain who is no longer in a group stops carrying its ads, so the seat is free for the others,
-- and their unanswered ad invitations for it close. Checked at commit, because switching groups ends
-- the old membership just before it writes the new one.
CREATE OR REPLACE FUNCTION public.links_close_group_leftovers()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
BEGIN
  UPDATE public.captain_group_ad_participations gp SET status = 'OPTED_OUT', updated_at = now()
   WHERE gp.captain_id = NEW.captain_id AND gp.status = 'OPTED_IN'
     AND NOT EXISTS (SELECT 1 FROM public.links_group_rings r
                      WHERE r.captain_id = NEW.captain_id AND r.anchor_id = gp.group_anchor_captain_id);
  UPDATE public.captain_group_ad_invitations i SET status = 'EXPIRED', responded_at = now()
   WHERE i.recipient_captain_id = NEW.captain_id AND i.status = 'PENDING'
     AND NOT EXISTS (SELECT 1 FROM public.links_group_rings r
                      WHERE r.captain_id = NEW.captain_id AND r.anchor_id = i.target_group_anchor_id);
  RETURN NULL;
END;
$fn$;
REVOKE ALL ON FUNCTION public.links_close_group_leftovers() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS links_close_group_leftovers ON public.captain_group_memberships;
CREATE CONSTRAINT TRIGGER links_close_group_leftovers AFTER UPDATE ON public.captain_group_memberships
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION public.links_close_group_leftovers();

-- What the group screen needs besides the client's functions. Only ads the caller already has
-- to do with: their own, offered to or by them, or running in one of their groups.
CREATE OR REPLACE FUNCTION public.links_get_my_group_extras()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;

  RETURN jsonb_build_object(
    'success', true,
    'pending_inviter', (
      SELECT jsonb_build_object('name', public.mask_display_name(p.full_name), 'serial_id', p.serial_id)
        FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.parent_captain_id
       WHERE m.captain_id = v_uid AND m.status = 'PENDING_CONSENT'),
    -- Accepted this captain's invitation before the captain started the group.
    'waiting_captains', (
      SELECT count(*) FROM public.captain_group_memberships m
       WHERE m.parent_captain_id = v_uid AND m.status = 'ACTIVE'
         AND NOT EXISTS (SELECT 1 FROM public.captain_group_memberships own WHERE own.captain_id = v_uid AND own.status = 'ACTIVE')),
    'ads', coalesce((
      WITH related AS (
        SELECT i.ad_id FROM public.captain_group_ad_invitations i
         WHERE v_uid IN (i.sender_captain_id, i.recipient_captain_id) AND i.status = 'PENDING' AND i.expires_at > now()
        UNION
        SELECT gp.campaign_id FROM public.captain_group_ad_participations gp
         WHERE gp.status = 'OPTED_IN' AND gp.group_anchor_captain_id IN (
           SELECT r.anchor_id FROM public.links_group_rings r WHERE r.captain_id = v_uid)
      ), ads AS (
        SELECT a.id AS ad_id, 'CAPTAIN_SELF_AD' AS ad_source, coalesce(nullif(a.caption, ''), a.seat_label) AS title,
               a.image_url, a.captain_id AS owner_id
          FROM public.captain_ads a
         WHERE (a.captain_id = v_uid AND a.status = 'ACTIVE') OR a.id IN (SELECT ad_id FROM related)
        UNION ALL
        SELECT c.id, 'CAPTAIN_MARKETER_CAMPAIGN', c.title, c.media_url, c.advertiser_id
          FROM public.ad_campaigns c
         WHERE (c.advertiser_id = v_uid AND c.status = 'ACTIVE') OR c.id IN (SELECT ad_id FROM related)
      )
      SELECT jsonb_agg(jsonb_build_object('ad_id', ads.ad_id, 'ad_source', ads.ad_source, 'title', ads.title,
               'image_url', ads.image_url, 'mine', ads.owner_id = v_uid,
               'views', (SELECT count(*) FROM public.ad_campaign_exposure_events e
                          WHERE e.campaign_id = ads.ad_id AND e.stage = 'EXPOSURE' AND (ads.owner_id = v_uid OR e.source_captain_id = v_uid)),
                'owner', public.mask_display_name(p.full_name)))
        FROM ads JOIN public.profiles p ON p.id = ads.owner_id), '[]'::jsonb));
END;
$fn$;

-- Send an ad to the group of the captain with this serial number: the group they lead (GREEN) or
-- the one above them (WHITE). All the client's rules run inside send_captain_group_ad_invitation.
CREATE OR REPLACE FUNCTION public.links_send_group_ad(p_ad_id uuid, p_ad_source text, p_member_ref text, p_layer text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_ref text := lower(trim(coalesce(p_member_ref, '')));
  v_member public.captain_group_memberships;
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  -- The ad has to be the sender's own.
  IF NOT EXISTS (SELECT 1 FROM public.captain_ads WHERE id = p_ad_id AND captain_id = auth.uid())
     AND NOT EXISTS (SELECT 1 FROM public.ad_campaigns WHERE id = p_ad_id AND advertiser_id = auth.uid()) THEN
    RETURN jsonb_build_object('success', false, 'error', 'not_your_ad');
  END IF;
  SELECT m.* INTO v_member FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
   WHERE v_ref <> '' AND lower(p.serial_id) = v_ref AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL;
  IF v_member.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'target_member_not_in_active_group'); END IF;
  IF p_layer = 'WHITE' AND v_member.parent_captain_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'target_member_has_no_white_group');
  END IF;
  RETURN public.send_captain_group_ad_invitation(p_ad_id, p_ad_source,
    CASE WHEN p_layer = 'WHITE' THEN v_member.parent_captain_id ELSE v_member.captain_id END);
END;
$fn$;
REVOKE ALL ON FUNCTION public.links_get_my_group_extras(), public.links_send_group_ad(uuid, text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.links_get_my_group_extras(), public.links_send_group_ad(uuid, text, text, text)
  TO authenticated, service_role;

-- Showing group ads to riders. The rider is one of the carrying captain's own riders (came through
-- their link, or added them to favourites), which is exactly who the client's audience count counts.
CREATE OR REPLACE FUNCTION public.links_group_ads_for_rider(p_rider uuid)
RETURNS TABLE (ad_id uuid, ad_source text, captain_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
  SELECT DISTINCT ON (gp.campaign_id) gp.campaign_id, gp.ad_source, gp.captain_id
    FROM public.captain_group_ad_participations gp
    JOIN public.links_group_rings r ON r.anchor_id = gp.group_anchor_captain_id AND r.captain_id = gp.captain_id
    JOIN public.profiles rider ON rider.id = p_rider AND rider.district_id = gp.district_id
     AND public.links_normalize_role(rider.role::text) = 'RIDER'
     AND upper(coalesce(rider.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    JOIN public.profiles cap ON cap.id = gp.captain_id AND cap.district_id = gp.district_id
     AND upper(coalesce(cap.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
   WHERE gp.status = 'OPTED_IN'
     -- Shared ads need two captains of the district; they stop when the group drops to one.
     AND EXISTS (SELECT 1 FROM public.links_group_rings o JOIN public.profiles op ON op.id = o.captain_id
                  WHERE o.anchor_id = gp.group_anchor_captain_id AND o.captain_id <> gp.captain_id AND op.district_id = gp.district_id)
     AND public.is_captain_group_ad_eligible(gp.campaign_id, gp.ad_source, gp.district_id)
     AND (EXISTS (SELECT 1 FROM public.rider_favorite_captains f WHERE f.rider_id = p_rider AND f.captain_id = gp.captain_id)
       OR EXISTS (SELECT 1 FROM public.captain_rider_referrals c
                   WHERE c.rider_id = p_rider AND c.captain_id = gp.captain_id AND c.unlinked_at IS NULL))
     AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub
                      WHERE (ub.blocker_id = p_rider AND ub.blocked_id = gp.captain_id)
                         OR (ub.blocker_id = gp.captain_id AND ub.blocked_id = p_rider))
   ORDER BY gp.campaign_id, gp.updated_at;
$fn$;
REVOKE ALL ON FUNCTION public.links_group_ads_for_rider(uuid) FROM PUBLIC, anon, authenticated;

-- At most what is left of the hourly and daily caps, and never an ad seen inside the repeat window.
CREATE OR REPLACE FUNCTION public.links_get_group_ads()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_cap public.ad_exposure_cap_config;
  v_room integer;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  SELECT * INTO v_cap FROM public.ad_exposure_cap_config WHERE scope_key = 'GLOBAL';
  SELECT least(v_cap.max_per_rider_per_day - count(*),
               v_cap.max_per_rider_per_hour - count(*) FILTER (WHERE recorded_at >= now() - interval '1 hour'))
    INTO v_room FROM public.ad_campaign_exposure_events
   WHERE rider_id = v_uid AND stage = 'EXPOSURE' AND recorded_at >= now() - interval '24 hours';

  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(to_jsonb(x)) FROM (
      SELECT g.ad_id, g.captain_id, public.mask_display_name(p.full_name) AS captain,
             coalesce(nullif(a.caption, ''), a.seat_label, c.title) AS title, coalesce(a.image_url, c.media_url) AS image_url
        FROM public.links_group_ads_for_rider(v_uid) g
        JOIN public.profiles p ON p.id = g.captain_id
        LEFT JOIN public.captain_ads a ON g.ad_source = 'CAPTAIN_SELF_AD' AND a.id = g.ad_id
        LEFT JOIN public.ad_campaigns c ON g.ad_source = 'CAPTAIN_MARKETER_CAMPAIGN' AND c.id = g.ad_id
       WHERE NOT EXISTS (SELECT 1 FROM public.ad_campaign_exposure_events e
                          WHERE e.rider_id = v_uid AND e.campaign_id = g.ad_id AND e.stage = 'EXPOSURE'
                            AND e.recorded_at > now() - make_interval(hours => v_cap.dedup_window_hours))
       ORDER BY g.ad_id LIMIT greatest(coalesce(v_room, 0), 0)) x), '[]'::jsonb));
END;
$fn$;

-- Called once the ad really stayed on the rider's screen. The client's function applies the caps.
CREATE OR REPLACE FUNCTION public.links_record_group_ad_view(p_ad_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_uid uuid := auth.uid();
  v_captain uuid;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  SELECT g.captain_id INTO v_captain FROM public.links_group_ads_for_rider(v_uid) g WHERE g.ad_id = p_ad_id;
  IF v_captain IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'delivery_not_found'); END IF;
  -- One at a time per rider, so two screens cannot pass the cap together.
  PERFORM pg_advisory_xact_lock(hashtextextended('links_rider:' || v_uid::text, 0));
  v_result := public.record_group_ad_exposure_event(v_uid, p_ad_id, 'grp:' || p_ad_id::text, 'EXPOSURE', v_captain);
  RETURN jsonb_build_object('success', true, 'recorded', v_result->'recorded');
END;
$fn$;
REVOKE ALL ON FUNCTION public.links_get_group_ads(), public.links_record_group_ad_view(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.links_get_group_ads(), public.links_record_group_ad_view(uuid) TO authenticated, service_role;

-- Close the nucleus.
REVOKE EXECUTE ON FUNCTION public.links_found_nucleus(text), public.links_request_join_nucleus(uuid),
  public.links_decide_nucleus_request(uuid, boolean), public.links_leave_nucleus(uuid), public.links_get_my_nuclei(),
  public.links_list_joinable_nuclei(), public.links_decide_campaign_scope(uuid, boolean) FROM authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
