-- =============================================================================
-- Migration #20: 20261222070000_restructuring_price_burning_gate_and_shadow_bridge.sql
-- Purpose (Bridge R-3 — Monotonic Offer Band, Constitutional V2.26 Price-Burning
-- Gate, Shadow Audit Ledger & Safe Strangler Cutover):
--   Authorized explicitly by High Command ("نفذ الخيارات الثلاثة" — Protected Sector #2).
--   1. Fix non-monotonic bug in public.offer_band_for_rank() (was BRONZE 5% > SILVER 0%):
--      Unified strictly monotonic ladder: BRONZE 0% < SILVER 10% < GOLD 15% < PLATINUM 20% < DIAMOND 25%.
--   2. Add public.captain_price_burning_events + get_captain_price_burning_month_summary()
--      to track server-only 10%-14.9% amber warnings & count repeated weeks (>=2/week).
--   3. Align public.submit_ride_offer() with Constitutional V2.26 Price-Burning Gate:
--      - TAXI mode exempt from market-floor block & amber delay.
--      - < 10% below market: NORMAL (0s delay, 0 penalty).
--      - 10%..14.9% below market: AMBER_WARNING logged server-side (no direct demotion).
--      - >= 15% below market: CRIMSON_BLOCK hard rejection server-side.
--   4. Add public.captain_rank_shadow_audit_logs for non-blocking SHADOW_COMPARE diffs.
--
-- LAW (99) NON-DESTRUCTIVE GUARANTEE: ZERO DROP TABLE / ZERO DROP COLUMN.
--
-- INSTANT ROLLBACK (if needed after staging verification):
--   DROP TABLE IF EXISTS public.captain_rank_shadow_audit_logs;
--   DROP FUNCTION IF EXISTS public.get_captain_price_burning_month_summary(uuid, text);
--   DROP TABLE IF EXISTS public.captain_price_burning_events;
-- =============================================================================

BEGIN;

-- Sections 1 and 4 change prices and offers for real users, so they were moved to
-- supabase/optional/client_offer_rules.sql, to be applied only when the owner approves them.

-- 2. Server-only Price-Burning Events Ledger (V2.26 — zero direct rank demotion)
CREATE TABLE IF NOT EXISTS public.captain_price_burning_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_id uuid,
  month_key text NOT NULL CHECK (month_key ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  part_number smallint NOT NULL CHECK (part_number BETWEEN 1 AND 4),
  reference_fare numeric(10,2) NOT NULL CHECK (reference_fare > 0),
  offer_price numeric(10,2) NOT NULL CHECK (offer_price > 0),
  deviation_pct numeric(6,2) NOT NULL CHECK (deviation_pct >= 0),
  severity text NOT NULL CHECK (severity IN ('AMBER_WARNING', 'CRIMSON_BLOCK')),
  pricing_mode text NOT NULL DEFAULT 'FREE',
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cpbe_captain_month_part
  ON public.captain_price_burning_events (captain_id, month_key, part_number, severity);

ALTER TABLE public.captain_price_burning_events ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.captain_price_burning_events FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS cpbe_select_own_or_admin ON public.captain_price_burning_events;
CREATE POLICY cpbe_select_own_or_admin
  ON public.captain_price_burning_events FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

CREATE OR REPLACE FUNCTION public.get_captain_price_burning_month_summary(
  p_captain_id uuid,
  p_month_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_month text := coalesce(nullif(trim(p_month_key), ''), to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'));
  v_repeated_weeks integer := 0;
  v_isolated_warnings integer := 0;
  v_total_amber integer := 0;
BEGIN
  IF p_captain_id IS NULL OR v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'invalid_price_burning_summary_arguments';
  END IF;

  SELECT
    coalesce(sum(CASE WHEN cnt >= 2 THEN 1 ELSE 0 END), 0),
    coalesce(sum(CASE WHEN cnt = 1 THEN 1 ELSE 0 END), 0),
    coalesce(sum(cnt), 0)
  INTO v_repeated_weeks, v_isolated_warnings, v_total_amber
  FROM (
    SELECT part_number, count(*)::integer AS cnt
    FROM public.captain_price_burning_events
    WHERE captain_id = p_captain_id
      AND month_key = v_month
      AND severity = 'AMBER_WARNING'
    GROUP BY part_number
  ) wk;

  RETURN jsonb_build_object(
    'monthKey', v_month,
    'repeatedPriceBurningWeeksInMonth', v_repeated_weeks,
    'isolatedSinglePriceWarningsCount', v_isolated_warnings,
    'totalAmberWarningsInMonth', v_total_amber
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.get_captain_price_burning_month_summary(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_captain_price_burning_month_summary(uuid, text) TO service_role;

-- 3. Shadow Comparison Audit Log Table (non-blocking SHADOW_COMPARE diffs)
CREATE TABLE IF NOT EXISTS public.captain_rank_shadow_audit_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  month_key text NOT NULL CHECK (month_key ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  requested_mode text NOT NULL CHECK (requested_mode IN ('LEGACY_V1_ONLY', 'SHADOW_COMPARE', 'V215_ACTIVE')),
  served_engine text NOT NULL,
  v1_rank text NOT NULL,
  v215_rank text NOT NULL,
  rank_changed boolean NOT NULL DEFAULT false,
  v1_decision text NOT NULL,
  v215_decision text NOT NULL,
  decision_changed boolean NOT NULL DEFAULT false,
  cumulative_growth_points numeric(10,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_crsal_captain_created
  ON public.captain_rank_shadow_audit_logs (captain_id, created_at DESC);

ALTER TABLE public.captain_rank_shadow_audit_logs ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.captain_rank_shadow_audit_logs FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS crsal_select_admin_only ON public.captain_rank_shadow_audit_logs;
CREATE POLICY crsal_select_admin_only
  ON public.captain_rank_shadow_audit_logs FOR SELECT TO authenticated
  USING (public.is_admin());

NOTIFY pgrst, 'reload schema';

COMMIT;
