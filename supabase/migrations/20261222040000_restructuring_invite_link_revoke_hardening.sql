-- ============================================================================
-- Migration #17 (V2.45 — Bridge #1 Defense-in-Depth Hardening):
-- Explicit REVOKE ALL FROM PUBLIC, anon + GRANT EXECUTE TO authenticated, service_role
-- for the 3 SECURITY DEFINER invite/profile RPCs upgraded in Migration #10 (20261221020000).
-- 100% ADDITIVE | ZERO DROP | ZERO TRIGGERS ON ride_requests | ZERO_FIREBASE_POLICY_LOCKED
-- ============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.get_rider_linked_captain()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.get_rider_linked_captain() FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.get_rider_linked_captain() TO authenticated, service_role;
  END IF;

  IF to_regprocedure('public.get_captain_referred_riders()') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.get_captain_referred_riders() FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.get_captain_referred_riders() TO authenticated, service_role;
  END IF;

  IF to_regprocedure('public.get_safe_counterpart_profiles(uuid[])') IS NOT NULL THEN
    REVOKE ALL ON FUNCTION public.get_safe_counterpart_profiles(uuid[]) FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.get_safe_counterpart_profiles(uuid[]) TO authenticated, service_role;
  END IF;
END;
$$;

COMMIT;
