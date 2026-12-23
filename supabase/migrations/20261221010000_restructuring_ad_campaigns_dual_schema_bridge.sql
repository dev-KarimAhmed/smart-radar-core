-- =============================================================================
-- Migration: 20261221010000_restructuring_ad_campaigns_dual_schema_bridge.sql
-- Purpose:   100% Additive, Zero-Drop Dual-Schema Bridge for public.ad_campaigns
--            allowing Family A (live platform-ads / active route) and Family B
--            (ad-campaigns-service.server.ts / advertiser & admin portals) to
--            coexist safely while giving the human engineer full authority to
--            choose the canonical column set in production.
-- Safety:    ZERO DROP, ZERO RENAME, ZERO breaking NOT NULL, ZERO Ad Nucleus
--            (lg_ad_nuclei), ZERO flush_ad_campaign_metrics.
-- =============================================================================

BEGIN;

-- 1. Additive columns for BOTH schema families (all nullable or safe-defaulted)
ALTER TABLE IF EXISTS public.ad_campaigns
  ADD COLUMN IF NOT EXISTS advertiser_id uuid,
  ADD COLUMN IF NOT EXISTS owner_id uuid,
  ADD COLUMN IF NOT EXISTS serial_id text,
  ADD COLUMN IF NOT EXISTS description text DEFAULT '',
  ADD COLUMN IF NOT EXISTS media_url text,
  ADD COLUMN IF NOT EXISTS poster_url text,
  ADD COLUMN IF NOT EXISTS image_url text,
  ADD COLUMN IF NOT EXISTS button_text text DEFAULT 'عرض التفاصيل',
  ADD COLUMN IF NOT EXISTS action_url text DEFAULT '',
  ADD COLUMN IF NOT EXISTS whatsapp_link text,
  ADD COLUMN IF NOT EXISTS whatsapp text,
  ADD COLUMN IF NOT EXISTS phone_link text,
  ADD COLUMN IF NOT EXISTS phone text,
  ADD COLUMN IF NOT EXISTS location_url text,
  ADD COLUMN IF NOT EXISTS geo_loc text,
  ADD COLUMN IF NOT EXISTS target_governorate text DEFAULT 'عمّان',
  ADD COLUMN IF NOT EXISTS target_district text,
  ADD COLUMN IF NOT EXISTS target_role text DEFAULT 'all',
  ADD COLUMN IF NOT EXISTS for_driver boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_video boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS ad_type text DEFAULT 'SOVEREIGN_NATIVE',
  ADD COLUMN IF NOT EXISTS package_id text,
  ADD COLUMN IF NOT EXISTS impressions_requested bigint DEFAULT 10000,
  ADD COLUMN IF NOT EXISTS target_impressions bigint DEFAULT 10000,
  ADD COLUMN IF NOT EXISTS impressions_delivered bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS impressions_count bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS clicks_count bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS swipes_count bigint DEFAULT 0,
  ADD COLUMN IF NOT EXISTS is_premium boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_premium_retention_paid boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS is_sovereign_stopped boolean DEFAULT false,
  ADD COLUMN IF NOT EXISTS rejection_reason text,
  ADD COLUMN IF NOT EXISTS end_date text,
  ADD COLUMN IF NOT EXISTS expires_at timestamptz,
  ADD COLUMN IF NOT EXISTS updated_at timestamptz DEFAULT now();

-- 2. Bidirectional sync trigger (INSERT coalesces; UPDATE mirrors only changed column via IS DISTINCT FROM OLD)
CREATE OR REPLACE FUNCTION public.sync_ad_campaigns_dual_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_media text; v_owner uuid; v_wa text; v_phone text; v_geo text;
  v_target_imp bigint; v_deliv_imp bigint; v_premium boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    v_owner := COALESCE(NEW.owner_id, NEW.advertiser_id);
    NEW.owner_id := v_owner; NEW.advertiser_id := v_owner;
    v_media := COALESCE(NULLIF(NEW.media_url, ''), NULLIF(NEW.poster_url, ''), NULLIF(NEW.image_url, ''));
    NEW.media_url := v_media;
    NEW.poster_url := COALESCE(NULLIF(NEW.poster_url, ''), v_media);
    NEW.image_url := COALESCE(NULLIF(NEW.image_url, ''), v_media);
    v_wa := COALESCE(NULLIF(NEW.whatsapp, ''), NULLIF(NEW.whatsapp_link, ''));
    NEW.whatsapp := v_wa; NEW.whatsapp_link := v_wa;
    v_phone := COALESCE(NULLIF(NEW.phone, ''), NULLIF(NEW.phone_link, ''));
    NEW.phone := v_phone; NEW.phone_link := v_phone;
    v_geo := COALESCE(NULLIF(NEW.geo_loc, ''), NULLIF(NEW.location_url, ''));
    NEW.geo_loc := v_geo; NEW.location_url := v_geo;
    v_target_imp := COALESCE(NEW.target_impressions, NEW.impressions_requested, 10000);
    NEW.target_impressions := v_target_imp; NEW.impressions_requested := v_target_imp;
    v_deliv_imp := GREATEST(COALESCE(NEW.impressions_count, 0), COALESCE(NEW.impressions_delivered, 0));
    NEW.impressions_count := v_deliv_imp; NEW.impressions_delivered := v_deliv_imp;
    v_premium := COALESCE(NEW.is_premium_retention_paid, false) OR COALESCE(NEW.is_premium, false);
    NEW.is_premium_retention_paid := v_premium; NEW.is_premium := v_premium;
    NEW.updated_at := COALESCE(NEW.updated_at, now());
    RETURN NEW;
  END IF;

  -- TG_OP = 'UPDATE': mirror strictly from whichever column changed (supports NULL clears & boolean resets)
  IF NEW.owner_id IS DISTINCT FROM OLD.owner_id AND NEW.advertiser_id IS NOT DISTINCT FROM OLD.advertiser_id THEN NEW.advertiser_id := NEW.owner_id;
  ELSIF NEW.advertiser_id IS DISTINCT FROM OLD.advertiser_id AND NEW.owner_id IS NOT DISTINCT FROM OLD.owner_id THEN NEW.owner_id := NEW.advertiser_id; END IF;

  IF NEW.media_url IS DISTINCT FROM OLD.media_url THEN
    IF NEW.poster_url IS NOT DISTINCT FROM OLD.poster_url THEN NEW.poster_url := NEW.media_url; END IF;
    IF NEW.image_url IS NOT DISTINCT FROM OLD.image_url THEN NEW.image_url := NEW.media_url; END IF;
  ELSIF NEW.poster_url IS DISTINCT FROM OLD.poster_url THEN
    NEW.media_url := NEW.poster_url;
    IF NEW.image_url IS NOT DISTINCT FROM OLD.image_url THEN NEW.image_url := NEW.poster_url; END IF;
  ELSIF NEW.image_url IS DISTINCT FROM OLD.image_url THEN
    NEW.media_url := NEW.image_url; NEW.poster_url := NEW.image_url;
  END IF;

  IF NEW.whatsapp IS DISTINCT FROM OLD.whatsapp AND NEW.whatsapp_link IS NOT DISTINCT FROM OLD.whatsapp_link THEN NEW.whatsapp_link := NEW.whatsapp;
  ELSIF NEW.whatsapp_link IS DISTINCT FROM OLD.whatsapp_link AND NEW.whatsapp IS NOT DISTINCT FROM OLD.whatsapp THEN NEW.whatsapp := NEW.whatsapp_link; END IF;

  IF NEW.phone IS DISTINCT FROM OLD.phone AND NEW.phone_link IS NOT DISTINCT FROM OLD.phone_link THEN NEW.phone_link := NEW.phone;
  ELSIF NEW.phone_link IS DISTINCT FROM OLD.phone_link AND NEW.phone IS NOT DISTINCT FROM OLD.phone THEN NEW.phone := NEW.phone_link; END IF;

  IF NEW.geo_loc IS DISTINCT FROM OLD.geo_loc AND NEW.location_url IS NOT DISTINCT FROM OLD.location_url THEN NEW.location_url := NEW.geo_loc;
  ELSIF NEW.location_url IS DISTINCT FROM OLD.location_url AND NEW.geo_loc IS NOT DISTINCT FROM OLD.geo_loc THEN NEW.geo_loc := NEW.location_url; END IF;

  IF NEW.target_impressions IS DISTINCT FROM OLD.target_impressions AND NEW.impressions_requested IS NOT DISTINCT FROM OLD.impressions_requested THEN NEW.impressions_requested := NEW.target_impressions;
  ELSIF NEW.impressions_requested IS DISTINCT FROM OLD.impressions_requested AND NEW.target_impressions IS NOT DISTINCT FROM OLD.target_impressions THEN NEW.target_impressions := NEW.impressions_requested; END IF;

  IF NEW.impressions_count IS DISTINCT FROM OLD.impressions_count AND NEW.impressions_delivered IS NOT DISTINCT FROM OLD.impressions_delivered THEN NEW.impressions_delivered := NEW.impressions_count;
  ELSIF NEW.impressions_delivered IS DISTINCT FROM OLD.impressions_delivered AND NEW.impressions_count IS NOT DISTINCT FROM OLD.impressions_count THEN NEW.impressions_count := NEW.impressions_delivered; END IF;

  IF NEW.is_premium_retention_paid IS DISTINCT FROM OLD.is_premium_retention_paid AND NEW.is_premium IS NOT DISTINCT FROM OLD.is_premium THEN NEW.is_premium := NEW.is_premium_retention_paid;
  ELSIF NEW.is_premium IS DISTINCT FROM OLD.is_premium AND NEW.is_premium_retention_paid IS NOT DISTINCT FROM OLD.is_premium_retention_paid THEN NEW.is_premium_retention_paid := NEW.is_premium; END IF;

  NEW.updated_at := CASE WHEN NEW.updated_at IS DISTINCT FROM OLD.updated_at THEN COALESCE(NEW.updated_at, now()) ELSE now() END;
  RETURN NEW;
END;
$$;

DO $$
BEGIN
  IF to_regclass('public.ad_campaigns') IS NOT NULL THEN
    -- Safe idempotent backfill of existing rows (fills empty counterpart columns only)
    UPDATE public.ad_campaigns
    SET
      owner_id = COALESCE(owner_id, advertiser_id),
      advertiser_id = COALESCE(advertiser_id, owner_id),
      media_url = COALESCE(NULLIF(media_url, ''), NULLIF(poster_url, ''), NULLIF(image_url, '')),
      poster_url = COALESCE(NULLIF(poster_url, ''), NULLIF(media_url, ''), NULLIF(image_url, '')),
      image_url = COALESCE(NULLIF(image_url, ''), NULLIF(media_url, ''), NULLIF(poster_url, '')),
      whatsapp = COALESCE(NULLIF(whatsapp, ''), NULLIF(whatsapp_link, '')),
      whatsapp_link = COALESCE(NULLIF(whatsapp_link, ''), NULLIF(whatsapp, '')),
      phone = COALESCE(NULLIF(phone, ''), NULLIF(phone_link, '')),
      phone_link = COALESCE(NULLIF(phone_link, ''), NULLIF(phone, '')),
      geo_loc = COALESCE(NULLIF(geo_loc, ''), NULLIF(location_url, '')),
      location_url = COALESCE(NULLIF(location_url, ''), NULLIF(geo_loc, '')),
      target_impressions = COALESCE(target_impressions, impressions_requested, 10000),
      impressions_requested = COALESCE(impressions_requested, target_impressions, 10000),
      impressions_count = GREATEST(COALESCE(impressions_count, 0), COALESCE(impressions_delivered, 0)),
      impressions_delivered = GREATEST(COALESCE(impressions_delivered, 0), COALESCE(impressions_count, 0)),
      is_premium_retention_paid = COALESCE(is_premium_retention_paid, false) OR COALESCE(is_premium, false),
      is_premium = COALESCE(is_premium, false) OR COALESCE(is_premium_retention_paid, false),
      updated_at = COALESCE(updated_at, now())
    WHERE
      (owner_id IS NULL AND advertiser_id IS NOT NULL)
      OR (advertiser_id IS NULL AND owner_id IS NOT NULL)
      OR (media_url IS NULL AND (poster_url IS NOT NULL OR image_url IS NOT NULL))
      OR (poster_url IS NULL AND media_url IS NOT NULL)
      OR (whatsapp IS NULL AND whatsapp_link IS NOT NULL)
      OR (whatsapp_link IS NULL AND whatsapp IS NOT NULL)
      OR (phone IS NULL AND phone_link IS NOT NULL)
      OR (phone_link IS NULL AND phone IS NOT NULL)
      OR (geo_loc IS NULL AND location_url IS NOT NULL)
      OR (location_url IS NULL AND geo_loc IS NOT NULL);

    DROP TRIGGER IF EXISTS trg_sync_ad_campaigns_dual_columns ON public.ad_campaigns;
    CREATE TRIGGER trg_sync_ad_campaigns_dual_columns
      BEFORE INSERT OR UPDATE ON public.ad_campaigns
      FOR EACH ROW
      EXECUTE FUNCTION public.sync_ad_campaigns_dual_columns();

    CREATE INDEX IF NOT EXISTS idx_ad_campaigns_owner_id ON public.ad_campaigns (owner_id);
    CREATE INDEX IF NOT EXISTS idx_ad_campaigns_advertiser_id ON public.ad_campaigns (advertiser_id);
    CREATE INDEX IF NOT EXISTS idx_ad_campaigns_serial_id ON public.ad_campaigns (serial_id);
  END IF;
END;
$$;

-- 3. Supporting scope & immutable audit tables + atomic campaign serial sequence
CREATE SEQUENCE IF NOT EXISTS public.ad_campaign_serial_seq START WITH 1001 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION public.next_ad_campaign_serial()
RETURNS text
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT 'A-' || nextval('public.ad_campaign_serial_seq')::text;
$$;

REVOKE ALL ON FUNCTION public.next_ad_campaign_serial() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.next_ad_campaign_serial() TO service_role;

CREATE TABLE IF NOT EXISTS public.ad_campaign_scopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL,
  scope_type text NOT NULL CHECK (scope_type IN ('DISTRICT', 'GOVERNORATE', 'NATIONWIDE')),
  governorate text NOT NULL,
  district text NOT NULL,
  max_district_slots integer NOT NULL DEFAULT 10,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (campaign_id, governorate, district)
);

CREATE TABLE IF NOT EXISTS public.ad_audit_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL,
  actor_id uuid,
  actor_role text NOT NULL,
  action text NOT NULL,
  previous_status text,
  next_status text NOT NULL,
  reason text,
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.prevent_ad_audit_events_mutation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'ad_audit_events_immutable';
END;
$$;

DROP TRIGGER IF EXISTS trg_ad_audit_events_immutable ON public.ad_audit_events;
CREATE TRIGGER trg_ad_audit_events_immutable
  BEFORE UPDATE OR DELETE ON public.ad_audit_events
  FOR EACH ROW
  EXECUTE FUNCTION public.prevent_ad_audit_events_mutation();

ALTER TABLE public.ad_campaign_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ad_audit_events ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ad_campaign_scopes_service_only ON public.ad_campaign_scopes;
CREATE POLICY ad_campaign_scopes_service_only
  ON public.ad_campaign_scopes FOR ALL TO service_role USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS ad_audit_events_service_only ON public.ad_audit_events;
CREATE POLICY ad_audit_events_service_only
  ON public.ad_audit_events FOR ALL TO service_role USING (true) WITH CHECK (true);

COMMIT;

-- =============================================================================
-- INSTANT ROLLBACK (Zero Data Loss — stops dual-column trigger only):
--   DROP TRIGGER IF EXISTS trg_sync_ad_campaigns_dual_columns ON public.ad_campaigns;
--   DROP FUNCTION IF EXISTS public.sync_ad_campaigns_dual_columns();
-- =============================================================================
