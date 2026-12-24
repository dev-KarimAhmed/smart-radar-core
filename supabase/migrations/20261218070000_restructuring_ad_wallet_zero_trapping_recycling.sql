-- ============================================================================
-- Migration: 20261218070000_restructuring_ad_wallet_zero_trapping_recycling.sql
-- Scope: Option (A) Zero Ad-Trapping & Non-Punitive Stale-Slot Recycling (V2.12)
-- Constitutional Guarantees (Law 99):
--   * 100% ADDITIVE ONLY (ZERO DROP TABLE, ZERO DROP COLUMN).
--   * Strictly forbids ad trapping with any captain: paid impressions belong to
--     the shared live delivery pool and are counted ONLY on verified rider trips.
--   * Releases stale unviewed wallet slots back to the continuous ring with 0%
--     penalty to captain rank, rating, or qualification.
--
-- INSTANT ROLLBACK (run manually only if reverting this additive bridge):
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.recycle_stale_unviewed_wallet_slots(integer);
--   DROP FUNCTION IF EXISTS public.record_verified_trip_ad_impression(uuid, uuid, uuid);
--   DROP TABLE IF EXISTS public.captain_ad_wallet_verified_impressions;
--   COMMIT;
-- ============================================================================

BEGIN;

-- 1. Additive Zero-Trapping Impression & Recycle Tracking Columns
ALTER TABLE public.captain_ad_wallet_allocations
  ADD COLUMN IF NOT EXISTS verified_impressions_count integer NOT NULL DEFAULT 0
    CHECK (verified_impressions_count >= 0);

ALTER TABLE public.captain_ad_wallet_allocations
  ADD COLUMN IF NOT EXISTS last_impression_at timestamptz NULL;

ALTER TABLE public.captain_ad_wallet_allocations
  ADD COLUMN IF NOT EXISTS released_at timestamptz NULL;

ALTER TABLE public.captain_ad_wallet_allocations
  ADD COLUMN IF NOT EXISTS released_reason text NULL;

CREATE INDEX IF NOT EXISTS idx_captain_ad_wallet_alloc_stale_recycle
  ON public.captain_ad_wallet_allocations (status, verified_impressions_count, allocated_at)
  WHERE status = 'ACTIVE';

-- 1b. Additive Idempotency Ledger: One Verified Impression Per (trip_id, campaign_id) (V2.28)
CREATE TABLE IF NOT EXISTS public.captain_ad_wallet_verified_impressions (
  trip_id uuid NOT NULL,
  campaign_id uuid NOT NULL,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (trip_id, campaign_id)
);

ALTER TABLE public.captain_ad_wallet_verified_impressions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.captain_ad_wallet_verified_impressions FROM PUBLIC, anon, authenticated;

-- 2. Service-Role RPC: Record Verified Rider-Trip Ad Impression (Idempotent & Zero Captain Self-Views)
CREATE OR REPLACE FUNCTION public.record_verified_trip_ad_impression(
  p_trip_id uuid,
  p_rider_id uuid,
  p_campaign_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_captain_id uuid;
  v_trip_status text := '';
  v_active_alloc_id uuid;
  v_inserted_trip_id uuid;
  v_updated_id uuid;
BEGIN
  SELECT rr.accepted_captain_id, UPPER(COALESCE(rr.status::text, ''))
  INTO v_captain_id, v_trip_status
  FROM public.ride_requests rr
  WHERE rr.id = p_trip_id
    AND rr.rider_id = p_rider_id;

  IF v_captain_id IS NULL OR v_trip_status NOT IN ('ACCEPTED', 'ARRIVED', 'STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED') THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'trip_not_eligible');
  END IF;

  SELECT id
  INTO v_active_alloc_id
  FROM public.captain_ad_wallet_allocations
  WHERE captain_id = v_captain_id
    AND campaign_id = p_campaign_id
    AND status = 'ACTIVE'
    AND (expires_at IS NULL OR expires_at > now())
  LIMIT 1;

  IF v_active_alloc_id IS NULL THEN
    RETURN jsonb_build_object('recorded', false, 'reason', 'active_slot_not_found');
  END IF;

  INSERT INTO public.captain_ad_wallet_verified_impressions (trip_id, campaign_id, captain_id)
  VALUES (p_trip_id, p_campaign_id, v_captain_id)
  ON CONFLICT (trip_id, campaign_id) DO NOTHING
  RETURNING trip_id INTO v_inserted_trip_id;

  IF v_inserted_trip_id IS NULL THEN
    RETURN jsonb_build_object('recorded', false, 'duplicate', true, 'reason', 'impression_already_recorded');
  END IF;

  UPDATE public.captain_ad_wallet_allocations
  SET
    verified_impressions_count = verified_impressions_count + 1,
    last_impression_at = now()
  WHERE id = v_active_alloc_id
  RETURNING id INTO v_updated_id;

  RETURN jsonb_build_object('recorded', true, 'duplicate', false, 'allocationId', v_updated_id);
END;
$$;

-- 3. Service-Role RPC: Option (A) Non-Punitive Stale Unviewed Slot Recycler (Zero Ad Trapping)
CREATE OR REPLACE FUNCTION public.recycle_stale_unviewed_wallet_slots(p_max_idle_hours integer)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_recycled_count integer := 0;
BEGIN
  IF p_max_idle_hours IS NULL OR p_max_idle_hours <= 0 THEN
    RETURN jsonb_build_object('status', 'CONFIG_PENDING_APPROVAL', 'recycledCount', 0, 'captainRankPenalty', 0);
  END IF;

  UPDATE public.captain_ad_wallet_allocations
  SET
    status = 'RELEASED',
    released_at = now(),
    released_reason = 'STALE_UNVIEWED_RECYCLED'
  WHERE status = 'ACTIVE'
    AND verified_impressions_count = 0
    AND allocated_at <= (now() - make_interval(hours => p_max_idle_hours));

  GET DIAGNOSTICS v_recycled_count = ROW_COUNT;

  RETURN jsonb_build_object(
    'status', 'RECYCLED_TO_RING',
    'recycledCount', v_recycled_count,
    'captainRankPenalty', 0
  );
END;
$$;

REVOKE ALL ON FUNCTION public.record_verified_trip_ad_impression(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_verified_trip_ad_impression(uuid, uuid, uuid) TO service_role;

REVOKE ALL ON FUNCTION public.recycle_stale_unviewed_wallet_slots(integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.recycle_stale_unviewed_wallet_slots(integer) TO service_role;

COMMIT;
