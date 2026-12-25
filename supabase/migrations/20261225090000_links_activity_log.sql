-- =====================================================================
-- Links sector: the captain's advertising activity log (spec gate 16).
-- Read only and additive. A captain sees only his own campaigns and the
-- ads he agreed to carry, including ended ones. No rider data.
-- =====================================================================

CREATE OR REPLACE FUNCTION public.links_get_my_activity()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;

  RETURN jsonb_build_object('success', true, 'items', coalesce((
    SELECT jsonb_agg(to_jsonb(e) ORDER BY e.at DESC)
      FROM (
        SELECT 'PUBLISHED' AS kind, c.title, c.status, c.created_at AS at, NULL::timestamptz AS ended_at,
               (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id AND d.viewed_at IS NOT NULL) AS views,
               (SELECT count(*) FROM public.links_deliveries d WHERE d.campaign_id = c.id AND d.clicked_at IS NOT NULL) AS clicks
          FROM public.links_campaigns c
         WHERE c.publisher_id = v_uid
        UNION ALL
        SELECT 'CARRIED', c.title, c.status, p.created_at, p.ended_at,
               (SELECT count(*) FROM public.links_deliveries d
                 WHERE d.campaign_id = c.id AND d.captain_id = v_uid AND d.viewed_at IS NOT NULL),
               (SELECT count(*) FROM public.links_deliveries d
                 WHERE d.campaign_id = c.id AND d.captain_id = v_uid AND d.clicked_at IS NOT NULL)
          FROM public.links_campaign_participations p
          JOIN public.links_campaigns c ON c.id = p.campaign_id
         WHERE p.captain_id = v_uid
        ORDER BY at DESC
        LIMIT 100
      ) e), '[]'::jsonb));
END;
$$;

REVOKE ALL ON FUNCTION public.links_get_my_activity() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.links_get_my_activity() TO authenticated, service_role;
