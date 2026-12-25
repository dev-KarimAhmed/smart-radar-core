-- =============================================================================
-- Migration: 20261218030000_restructuring_cross_link_security_and_zip_bridge.sql
-- Purpose: Cross-Sector Security Bridge (Rating x Referral x Rank Stripping)
--          + Safe Soft-Click (.zip) Gradual Cutover Protection
--
-- SOFT-CLICK (.zip) DEPLOY ORDER FOR HUMAN ENGINEER:
--   Step 1: Deploy updated app code (.zip) first so /api/rating/ad-credibility,
--           /api/rating/rider-feedback, and sw.js (bynkcom-pwa-v4) are live.
--   Step 2: Apply 20261217160000 -> 20261218020000 -> 20261218030000 in order.
--
-- LAW (99) NON-DESTRUCTIVE GUARANTEE:
--   * ZERO DROP TABLE / ZERO DROP COLUMN on existing live tables.
--   * SELECT on public.reviews remains intact so Rider & Captain History keep working.
--   * Does NOT overwrite claim_captain_referral or legacy 20261207130000 functions.
--
-- INSTANT ROLLBACK (if needed):
--   DROP TRIGGER IF EXISTS trg_verify_fav_ref_on_trip_exec ON public.ride_requests;
--   DROP FUNCTION IF EXISTS public.fn_verify_fav_ref_on_trip_exec();
--   DROP TRIGGER IF EXISTS trg_cleanup_ref_fav_on_block ON public.user_blocks;
--   DROP FUNCTION IF EXISTS public.fn_cleanup_ref_fav_on_block();
--   DROP TRIGGER IF EXISTS trg_log_favorite_captain_events ON public.rider_favorite_captains;
--   DROP FUNCTION IF EXISTS public.fn_log_favorite_captain_events();
--   DROP TRIGGER IF EXISTS trg_tag_referral_favorite_source ON public.rider_favorite_captains;
--   DROP FUNCTION IF EXISTS public.fn_tag_referral_favorite_source();
--   DROP TABLE IF EXISTS public.favorite_captain_events;
--   GRANT INSERT ON public.reviews TO authenticated;
--   CREATE POLICY "Enable insert for authenticated users" ON public.reviews
--     FOR INSERT TO authenticated WITH CHECK (auth.uid() = reviewer_id);
-- =============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Close Direct Client INSERT Loophole on public.reviews
--    All ratings must flow through server-authoritative API routes (service_role):
--    - Rider -> Captain Ad Credibility: POST /api/rating/ad-credibility
--    - Captain -> Rider Feedback:       POST /api/rating/rider-feedback
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS "Enable insert for authenticated users" ON public.reviews;
REVOKE INSERT ON public.reviews FROM anon, authenticated;
GRANT INSERT ON public.reviews TO service_role;

-- ---------------------------------------------------------------------------
-- 2. Separate Zero-Trip Referral Favorites from Verified / Manual Favorites
--    Prevents farming 0-trip invite clicks to mask real favorite removals in V2.2
-- ---------------------------------------------------------------------------
ALTER TABLE public.rider_favorite_captains
  ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'MANUAL',
  ADD COLUMN IF NOT EXISTS is_trip_verified boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'rider_favorite_captains_source_check'
  ) THEN
    ALTER TABLE public.rider_favorite_captains
      ADD CONSTRAINT rider_favorite_captains_source_check
      CHECK (source IN ('MANUAL', 'REFERRAL_LINK'));
  END IF;
END $$;

CREATE OR REPLACE FUNCTION public.fn_tag_referral_favorite_source()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  -- If inserted immediately alongside a freshly created active referral with no trip yet,
  -- classify as REFERRAL_LINK (unverified until first agreed-execution or completed trip).
  IF NEW.source = 'MANUAL' AND NEW.is_trip_verified = false THEN
    IF EXISTS (
      SELECT 1 FROM public.captain_rider_referrals crr
      WHERE crr.rider_id = NEW.rider_id
        AND crr.captain_id = NEW.captain_id
        AND crr.unlinked_at IS NULL
        AND crr.created_at >= (now() - INTERVAL '5 seconds')
    ) AND NOT EXISTS (
      SELECT 1 FROM public.ride_requests rr
      WHERE rr.rider_id = NEW.rider_id
        AND rr.accepted_captain_id = NEW.captain_id
        AND upper(coalesce(rr.status::text, '')) IN (
          'STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE'
        )
    ) THEN
      NEW.source := 'REFERRAL_LINK';
      NEW.is_trip_verified := false;
    END IF;
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_tag_referral_favorite_source ON public.rider_favorite_captains;
CREATE TRIGGER trg_tag_referral_favorite_source
  BEFORE INSERT ON public.rider_favorite_captains
  FOR EACH ROW EXECUTE FUNCTION public.fn_tag_referral_favorite_source();

-- ---------------------------------------------------------------------------
-- 3. Tamper-Proof Favorites Event Ledger (feeds V2.2 net-loss axis cleanly)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.favorite_captain_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rider_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_type text NOT NULL CHECK (event_type IN ('ADDED', 'REMOVED')),
  source text NOT NULL DEFAULT 'MANUAL',
  is_trip_verified boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_fav_events_captain_created
  ON public.favorite_captain_events (captain_id, created_at DESC);

ALTER TABLE public.favorite_captain_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.favorite_captain_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.favorite_captain_events TO service_role;

DROP POLICY IF EXISTS fav_events_select_admin_only ON public.favorite_captain_events;
CREATE POLICY fav_events_select_admin_only
  ON public.favorite_captain_events FOR SELECT TO authenticated
  USING (public.is_admin());

CREATE OR REPLACE FUNCTION public.fn_log_favorite_captain_events()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.favorite_captain_events (rider_id, captain_id, event_type, source, is_trip_verified)
    VALUES (NEW.rider_id, NEW.captain_id, 'ADDED', coalesce(NEW.source, 'MANUAL'), coalesce(NEW.is_trip_verified, false));
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.favorite_captain_events (rider_id, captain_id, event_type, source, is_trip_verified)
    VALUES (OLD.rider_id, OLD.captain_id, 'REMOVED', coalesce(OLD.source, 'MANUAL'), coalesce(OLD.is_trip_verified, false));
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_log_favorite_captain_events ON public.rider_favorite_captains;
CREATE TRIGGER trg_log_favorite_captain_events
  AFTER INSERT OR DELETE ON public.rider_favorite_captains
  FOR EACH ROW EXECUTE FUNCTION public.fn_log_favorite_captain_events();

-- ---------------------------------------------------------------------------
-- 4. Mutual Block Enforcement: Auto-Archive Active Referral & Clear Favorites
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_cleanup_ref_fav_on_block()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
BEGIN
  UPDATE public.captain_rider_referrals
  SET unlinked_at = now(),
      unlinked_by = NEW.blocker_id,
      unlink_reason = 'user_blocked'
  WHERE unlinked_at IS NULL
    AND (
      (rider_id = NEW.blocker_id AND captain_id = NEW.blocked_id)
      OR (rider_id = NEW.blocked_id AND captain_id = NEW.blocker_id)
    );

  DELETE FROM public.rider_favorite_captains
  WHERE (rider_id = NEW.blocker_id AND captain_id = NEW.blocked_id)
     OR (rider_id = NEW.blocked_id AND captain_id = NEW.blocker_id);

  DELETE FROM public.captain_favorite_riders
  WHERE (captain_id = NEW.blocker_id AND rider_id = NEW.blocked_id)
     OR (captain_id = NEW.blocked_id AND rider_id = NEW.blocker_id);

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_cleanup_ref_fav_on_block ON public.user_blocks;
CREATE TRIGGER trg_cleanup_ref_fav_on_block
  AFTER INSERT ON public.user_blocks
  FOR EACH ROW EXECUTE FUNCTION public.fn_cleanup_ref_fav_on_block();

-- ---------------------------------------------------------------------------
-- 5. Agreed-Execution / Completed Trip Verification Bridge (V2.4 Alignment)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_verify_fav_ref_on_trip_exec()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_new_status text := upper(coalesce(NEW.status::text, ''));
  v_old_status text := upper(coalesce(OLD.status::text, ''));
BEGIN
  IF NEW.accepted_captain_id IS NOT NULL
     AND v_new_status IN ('STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE')
     AND v_old_status NOT IN ('STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE')
  THEN
    UPDATE public.rider_favorite_captains
    SET is_trip_verified = true
    WHERE rider_id = NEW.rider_id
      AND captain_id = NEW.accepted_captain_id
      AND is_trip_verified = false;

    UPDATE public.captain_rider_referrals
    SET last_interacted_at = now()
    WHERE unlinked_at IS NULL
      AND rider_id IN (NEW.rider_id, NEW.accepted_captain_id);
  END IF;
  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_verify_fav_ref_on_trip_exec ON public.ride_requests;
CREATE TRIGGER trg_verify_fav_ref_on_trip_exec
  AFTER UPDATE OF status ON public.ride_requests
  FOR EACH ROW EXECUTE FUNCTION public.fn_verify_fav_ref_on_trip_exec();

COMMIT;
