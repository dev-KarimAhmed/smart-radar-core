-- =============================================================================
-- Migration: 20261218020000_restructuring_captain_ads_media_and_geo_discovery_bridge.sql
-- Purpose: Safe Gradual Cutover (Strangler Bridge) for F-07 & F-10:
--   1. F-07: Additive media/quota columns on public.captain_ads (IMAGE / POST / VIDEO)
--      + public.captain_ad_quota_entitlements (base 1 post + 1 video; extra paid slots).
--   2. F-10 Part B: Hardened read-only service_role RPC public.get_geographic_captain_ads()
--      that serves ACTIVE ads for rank-scoped geographic discovery with ZERO PII, while
--      keeping raw public.captain_ads RLS locked (captain_ads_select_owner_admin_or_favorited).
--   3. F-10 Part A Reminder: Verify 20261215120000_phase2_profiles_rls_and_serial_seq.sql
--      against STAGE_A live snapshot before enabling NEXT_PUBLIC_ENABLE_GEO_AD_DISCOVERY.
--
-- LAW (99) NON-DESTRUCTIVE GUARANTEE:
--   * ZERO DROP COLUMN / ZERO alteration of existing image_url or seat_number constraints.
--   * ZERO weakening of public.captain_ads or public.profiles RLS policies.
--   * Existing Control Room image uploads continue operating with 0 breakage.
--
-- INSTANT ROLLBACK:
--   DROP FUNCTION IF EXISTS public.get_geographic_captain_ads(integer);
--   DROP TABLE IF EXISTS public.captain_ad_quota_entitlements;
--   ALTER TABLE public.captain_ads
--     DROP COLUMN IF EXISTS quota_tier,
--     DROP COLUMN IF EXISTS is_paid_addon,
--     DROP COLUMN IF EXISTS video_url,
--     DROP COLUMN IF EXISTS post_body,
--     DROP COLUMN IF EXISTS media_type;
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. F-07: Additive media & quota columns on public.captain_ads (non-breaking)
-- ---------------------------------------------------------------------------
ALTER TABLE public.captain_ads
  ADD COLUMN IF NOT EXISTS media_type text NOT NULL DEFAULT 'IMAGE',
  ADD COLUMN IF NOT EXISTS post_body text,
  ADD COLUMN IF NOT EXISTS video_url text,
  ADD COLUMN IF NOT EXISTS is_paid_addon boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS quota_tier text NOT NULL DEFAULT 'BASE_INCLUDED';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'captain_ads_media_type_check'
  ) THEN
    ALTER TABLE public.captain_ads
      ADD CONSTRAINT captain_ads_media_type_check
      CHECK (media_type IN ('IMAGE', 'POST', 'VIDEO'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'captain_ads_quota_tier_check'
  ) THEN
    ALTER TABLE public.captain_ads
      ADD CONSTRAINT captain_ads_quota_tier_check
      CHECK (quota_tier IN ('BASE_INCLUDED', 'PAID_ADDON'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_captain_ads_status_media_type
  ON public.captain_ads (status, media_type);

-- ---------------------------------------------------------------------------
-- 2. F-07: Control Room Quota Entitlements (1 base post + 1 base video + paid extras)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.captain_ad_quota_entitlements (
  captain_id uuid PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  base_post_limit integer NOT NULL DEFAULT 1 CHECK (base_post_limit >= 1),
  base_video_limit integer NOT NULL DEFAULT 1 CHECK (base_video_limit >= 1),
  paid_extra_posts integer NOT NULL DEFAULT 0 CHECK (paid_extra_posts >= 0),
  paid_extra_videos integer NOT NULL DEFAULT 0 CHECK (paid_extra_videos >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.captain_ad_quota_entitlements ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS captain_ad_quota_select_own_or_admin ON public.captain_ad_quota_entitlements;
CREATE POLICY captain_ad_quota_select_own_or_admin
  ON public.captain_ad_quota_entitlements FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

-- Direct client writes remain closed (paid entitlements are granted exclusively by server/service_role)
REVOKE INSERT, UPDATE, DELETE ON public.captain_ad_quota_entitlements FROM anon, authenticated;

-- ---------------------------------------------------------------------------
-- 3. F-10: Safe Read-Only Geographic Discovery RPC (service_role only, ZERO PII)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_geographic_captain_ads(
  p_limit integer DEFAULT 60
) RETURNS TABLE (
  ad_id uuid,
  captain_id uuid,
  captain_tier text,
  home_district text,
  home_governorate text,
  media_type text,
  seat_label text,
  image_url text,
  video_url text,
  post_body text,
  caption text,
  status text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
  SELECT
    ca.id AS ad_id,
    ca.captain_id,
    coalesce(p.tier::text, 'BRONZE') AS captain_tier,
    coalesce(to_jsonb(p)->>'district', to_jsonb(p)->>'home_district', '') AS home_district,
    coalesce(to_jsonb(p)->>'governorate', to_jsonb(p)->>'home_governorate', '') AS home_governorate,
    ca.media_type,
    coalesce(ca.seat_label, 'إعلان ترويجي') AS seat_label,
    ca.image_url,
    ca.video_url,
    ca.post_body,
    ca.caption,
    ca.status
  FROM public.captain_ads ca
  JOIN public.profiles p ON p.id = ca.captain_id
  WHERE upper(coalesce(ca.status, '')) = 'ACTIVE'
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
  ORDER BY ca.updated_at DESC
  LIMIT greatest(1, least(coalesce(p_limit, 60), 120));
$fn$;

REVOKE ALL ON FUNCTION public.get_geographic_captain_ads(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_geographic_captain_ads(integer) TO service_role;

COMMIT;
