-- =============================================================================================
-- قطاع الروابط والانتشار — المرحلة الأولى: هجرة الأساس (Schema Baseline)
-- Links & Growth sector — Phase 1: document live objects that have no definition in this repo.
--
-- Read off the live project (shjbchvmwrtfmtrdwlum) on 2026-12-16, read-only. Every statement is
-- idempotent: on the live project it changes nothing; on a database rebuilt from this repo it
-- recreates what live already has.
--
--   1. public.campaign_status + public.ad_campaigns (columns, FK, RLS, policies, grants)   [SEC-06]
--   2. public.profile_serial_seq + generate_profile_serial_id() + its BEFORE INSERT trigger
--   3. DROP of the public "Enable select for authenticated users" policy on profiles, created by
--      20260710_create_reviews_and_blocks.sql and already gone on live                         [SEC-01]
--
-- NOT applied to the live project. ?wg= (whatsapp_group_*) untouched.
-- =============================================================================================

-- ---------------------------------------------------------------------------------------------
-- 1. ad_campaigns
-- ---------------------------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
    WHERE n.nspname = 'public' AND t.typname = 'campaign_status'
  ) THEN
    CREATE TYPE public.campaign_status AS ENUM ('PENDING', 'ACTIVE', 'REJECTED', 'EXPIRED');
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.ad_campaigns (
  id                    uuid NOT NULL DEFAULT gen_random_uuid(),
  advertiser_id         uuid NOT NULL,
  title                 text NOT NULL,
  media_url             text NOT NULL,
  target_district       text,
  impressions_requested integer NOT NULL,
  impressions_delivered integer NOT NULL DEFAULT 0,
  is_premium            boolean NOT NULL DEFAULT false,
  whatsapp_link         text,
  phone_link            text,
  status                public.campaign_status NOT NULL DEFAULT 'PENDING'::public.campaign_status,
  created_at            timestamptz NOT NULL DEFAULT now(),
  swipes_delivered      integer NOT NULL DEFAULT 0,
  clicks_delivered      integer NOT NULL DEFAULT 0,
  impressions_count     bigint NOT NULL DEFAULT 0,
  clicks_count          bigint NOT NULL DEFAULT 0,
  swipes_count          bigint NOT NULL DEFAULT 0,
  location_url          text,
  is_video              boolean DEFAULT false,
  for_driver            boolean DEFAULT false,
  CONSTRAINT ad_campaigns_pkey PRIMARY KEY (id),
  CONSTRAINT ad_campaigns_advertiser_id_fkey
    FOREIGN KEY (advertiser_id) REFERENCES public.profiles(id) ON DELETE CASCADE
);

ALTER TABLE public.ad_campaigns ENABLE ROW LEVEL SECURITY;

-- Policies and trigger are created only when missing, so the file never drops anything that
-- already exists on the live project.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ad_campaigns'
                 AND policyname = 'ad_campaigns_manage_admin') THEN
    CREATE POLICY ad_campaigns_manage_admin ON public.ad_campaigns
      FOR ALL TO authenticated
      USING (public.is_admin())
      WITH CHECK (public.is_admin());
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'ad_campaigns'
                 AND policyname = 'ad_campaigns_select_active_or_owner') THEN
    CREATE POLICY ad_campaigns_select_active_or_owner ON public.ad_campaigns
      FOR SELECT TO anon, authenticated
      USING (
        upper(coalesce(status::text, '')) = 'ACTIVE'
        OR advertiser_id = (SELECT auth.uid())
        OR public.is_admin()
      );
  END IF;
END $$;

GRANT SELECT ON public.ad_campaigns TO anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.ad_campaigns TO authenticated;
GRANT ALL ON public.ad_campaigns TO service_role;

-- ---------------------------------------------------------------------------------------------
-- 2. serial_id generator (R-/C-/A-/D-/M- prefix + one shared sequence)
-- ---------------------------------------------------------------------------------------------
CREATE SEQUENCE IF NOT EXISTS public.profile_serial_seq START WITH 1000 INCREMENT BY 1;

CREATE OR REPLACE FUNCTION public.generate_profile_serial_id()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  role_prefix CHAR(1);
BEGIN
  role_prefix := CASE NEW.role
    WHEN 'RIDER' THEN 'R'
    WHEN 'CAPTAIN' THEN 'C'
    WHEN 'ADVERTISER' THEN 'A'
    WHEN 'DELEGATE' THEN 'D'
    WHEN 'ADMIN' THEN 'M'
    ELSE 'U'
  END;

  NEW.serial_id := role_prefix || '-' || nextval('public.profile_serial_seq');
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION public.generate_profile_serial_id() FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgrelid = 'public.profiles'::regclass
                 AND tgname = 'tr_generate_profile_serial_id' AND NOT tgisinternal) THEN
    CREATE TRIGGER tr_generate_profile_serial_id
      BEFORE INSERT ON public.profiles
      FOR EACH ROW EXECUTE FUNCTION public.generate_profile_serial_id();
  END IF;
END $$;

-- ---------------------------------------------------------------------------------------------
-- 3. profiles: drop the read-everything policy (live already has only self-or-admin policies)
-- ---------------------------------------------------------------------------------------------
-- (live already has no such policy, so this is a no-op there)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = 'public' AND tablename = 'profiles'
             AND policyname = 'Enable select for authenticated users') THEN
    EXECUTE 'DROP POLICY "Enable select for authenticated users" ON public.profiles';
  END IF;
END $$;
