-- =============================================================================
-- Migration #19: 20261222060000_restructuring_rank_stage_b_ledgers_and_reviews.sql
-- Purpose (Bridge R-2 — Stage B Ledgers, Anti-Inflation & Human Review Queue):
--   1. Permanent one-time monthly closing ledger (Option B 100% cumulative points):
--      public.captain_monthly_closed_summaries (PK captain_id, month_key).
--   2. Mandatory human eligibility review queue before any 1-step demotion:
--      public.captain_rank_eligibility_reviews (ZERO automatic multi-step drop).
--   3. Eliminate verified-favorites inflation in temporal reports (V2.11):
--      Add verified_unique_favorites_count to captain_temporal_part_snapshots,
--      uniqueness ledger public.captain_verified_favorite_credits, and trigger
--      on rider_favorite_captains (AFTER INSERT OR UPDATE OF is_trip_verified).
--   4. Upgrade get_captain_temporal_report() to return verifiedUniqueFavoritesCount,
--      inviteWithdrawalsCount, and previousCumulativeGrowthPoints.
--
-- LAW (99) NON-DESTRUCTIVE GUARANTEE: ZERO DROP TABLE / ZERO DROP COLUMN.
-- ZERO TOUCH ON PROTECTED SECTORS (1..9).
--
-- INSTANT ROLLBACK (if needed after staging verification):
--   DROP TRIGGER IF EXISTS trg_credit_verified_unique_favorite ON public.rider_favorite_captains;
--   DROP FUNCTION IF EXISTS public.fn_credit_verified_unique_favorite();
--   DROP TABLE IF EXISTS public.captain_verified_favorite_credits;
--   DROP TABLE IF EXISTS public.captain_rank_eligibility_reviews;
--   DROP TABLE IF EXISTS public.captain_monthly_closed_summaries;
--   -- Re-run get_captain_temporal_report() from 20261218080000_restructuring_invite_link_withdrawal_and_once_lock.sql
-- =============================================================================

BEGIN;

-- 1. Permanent Monthly Closed Summaries (Option B 100% Cumulative Ledger — immune to 72h purge)
CREATE TABLE IF NOT EXISTS public.captain_monthly_closed_summaries (
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  month_key text NOT NULL CHECK (month_key ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  best_two_average_score numeric(6,2) NOT NULL DEFAULT 0 CHECK (best_two_average_score >= 0),
  monthly_accumulated_points numeric(8,2) NOT NULL DEFAULT 0 CHECK (monthly_accumulated_points >= 0),
  cumulative_growth_points_after numeric(10,2) NOT NULL DEFAULT 0 CHECK (cumulative_growth_points_after >= 0),
  evaluated_rank text NOT NULL CHECK (evaluated_rank IN ('UNRANKED','BRONZE','SILVER','GOLD','PLATINUM','DIAMOND')),
  next_rank text NOT NULL CHECK (next_rank IN ('UNRANKED','BRONZE','SILVER','GOLD','PLATINUM','DIAMOND')),
  decision text NOT NULL,
  closed_by_engine text NOT NULL DEFAULT 'V2.15-UNIFIED',
  closed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (captain_id, month_key)
);

CREATE INDEX IF NOT EXISTS idx_cmcs_captain_month_desc
  ON public.captain_monthly_closed_summaries (captain_id, month_key DESC);

ALTER TABLE public.captain_monthly_closed_summaries ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.captain_monthly_closed_summaries FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS cmcs_select_own_or_admin ON public.captain_monthly_closed_summaries;
CREATE POLICY cmcs_select_own_or_admin
  ON public.captain_monthly_closed_summaries FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

-- 2. Mandatory Human Eligibility Review Queue (prevents automatic unreviewed demotions)
CREATE TABLE IF NOT EXISTS public.captain_rank_eligibility_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  month_key text NOT NULL CHECK (month_key ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  current_rank text NOT NULL CHECK (current_rank IN ('BRONZE','SILVER','GOLD','PLATINUM','DIAMOND')),
  proposed_rank text NOT NULL CHECK (proposed_rank IN ('BRONZE','SILVER','GOLD','PLATINUM','DIAMOND')),
  trigger_source text NOT NULL CHECK (trigger_source IN ('DOWNWARD_603010','PRICE_BURNING_REPEATED','CREDIBILITY_RED_GATE')),
  downward_score numeric(6,2) NOT NULL DEFAULT 0 CHECK (downward_score >= 0),
  reason_code text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','CONFIRMED_ONE_STEP_DEMOTE','DISMISSED_MAINTAIN')),
  reviewed_by_admin_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  review_notes text,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_crer_pending_captain_month_trigger
  ON public.captain_rank_eligibility_reviews (captain_id, month_key, trigger_source)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_crer_status_created
  ON public.captain_rank_eligibility_reviews (status, created_at DESC);

ALTER TABLE public.captain_rank_eligibility_reviews ENABLE ROW LEVEL SECURITY;
REVOKE INSERT, UPDATE, DELETE ON public.captain_rank_eligibility_reviews FROM PUBLIC, anon, authenticated;

DROP POLICY IF EXISTS crer_select_admin_only ON public.captain_rank_eligibility_reviews;
CREATE POLICY crer_select_admin_only
  ON public.captain_rank_eligibility_reviews FOR SELECT TO authenticated
  USING (public.is_admin());

-- 3. Verified Unique Favorites Anti-Inflation Ledger for V2.11 Temporal Snapshots
ALTER TABLE public.captain_temporal_part_snapshots
  ADD COLUMN IF NOT EXISTS verified_unique_favorites_count integer NOT NULL DEFAULT 0
  CHECK (verified_unique_favorites_count >= 0);

CREATE TABLE IF NOT EXISTS public.captain_verified_favorite_credits (
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  rider_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  credited_month_key text NOT NULL CHECK (credited_month_key ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  credited_part_number smallint NOT NULL CHECK (credited_part_number BETWEEN 1 AND 4),
  credited_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (captain_id, rider_id)
);

ALTER TABLE public.captain_verified_favorite_credits ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.captain_verified_favorite_credits FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.captain_verified_favorite_credits TO service_role;

CREATE OR REPLACE FUNCTION public.fn_credit_verified_unique_favorite()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_month text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_part smallint := public.resolve_month_part_number(now());
  v_inserted integer := 0;
BEGIN
  IF NEW.captain_id IS NULL OR NEW.rider_id IS NULL THEN
    RETURN NEW;
  END IF;

  IF coalesce(NEW.is_trip_verified, false) IS NOT TRUE THEN
    RETURN NEW;
  END IF;

  INSERT INTO public.captain_verified_favorite_credits (
    captain_id, rider_id, credited_month_key, credited_part_number, credited_at
  ) VALUES (NEW.captain_id, NEW.rider_id, v_month, v_part, now())
  ON CONFLICT (captain_id, rider_id) DO NOTHING;

  GET DIAGNOSTICS v_inserted = ROW_COUNT;

  IF v_inserted > 0 THEN
    INSERT INTO public.captain_temporal_part_snapshots (
      captain_id, month_key, part_number, verified_unique_favorites_count, updated_at
    ) VALUES (NEW.captain_id, v_month, v_part, 1, now())
    ON CONFLICT (captain_id, month_key, part_number) DO UPDATE
      SET verified_unique_favorites_count = captain_temporal_part_snapshots.verified_unique_favorites_count + 1,
          updated_at = now();
  END IF;

  RETURN NEW;
END;
$fn$;

DROP TRIGGER IF EXISTS trg_credit_verified_unique_favorite ON public.rider_favorite_captains;
CREATE TRIGGER trg_credit_verified_unique_favorite
  AFTER INSERT OR UPDATE OF is_trip_verified ON public.rider_favorite_captains
  FOR EACH ROW EXECUTE FUNCTION public.fn_credit_verified_unique_favorite();

-- 4. Upgrade get_captain_temporal_report() with verifiedUniqueFavoritesCount,
--    inviteWithdrawalsCount, and previousCumulativeGrowthPoints from closed ledger.
CREATE OR REPLACE FUNCTION public.get_captain_temporal_report(
  p_captain_id uuid,
  p_month_key text DEFAULT NULL
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_month text := coalesce(nullif(trim(p_month_key), ''), to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'));
  v_parts jsonb;
  v_history jsonb;
  v_prev_cumulative numeric := 0;
BEGIN
  IF p_captain_id IS NULL OR v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'invalid_temporal_report_arguments';
  END IF;

  SELECT coalesce(s.cumulative_growth_points_after, 0)
  INTO v_prev_cumulative
  FROM public.captain_monthly_closed_summaries s
  WHERE s.captain_id = p_captain_id
    AND s.month_key < v_month
  ORDER BY s.month_key DESC
  LIMIT 1;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'partNumber', s.part_number,
    'executedTripsCount', s.executed_trips_count,
    'favoritesAddedCount', s.favorites_added_count,
    'verifiedUniqueFavoritesCount', s.verified_unique_favorites_count,
    'favoritesRemovedCount', s.favorites_removed_count,
    'inviteWithdrawalsCount', coalesce(s.invite_withdrawals_count, 0),
    'captainPositiveCount', s.captain_positive_count,
    'captainNegativeCount', s.captain_negative_count,
    'vehiclePositiveCount', s.vehicle_positive_count,
    'vehicleNegativeCount', s.vehicle_negative_count
  ) ORDER BY s.part_number), '[]'::jsonb)
  INTO v_parts
  FROM public.captain_temporal_part_snapshots s
  WHERE s.captain_id = p_captain_id AND s.month_key = v_month;

  SELECT coalesce(jsonb_agg(row_obj ORDER BY month_key DESC), '[]'::jsonb)
  INTO v_history
  FROM (
    SELECT
      s.month_key,
      jsonb_build_object(
        'monthKey', s.month_key,
        'executedTripsCount', sum(s.executed_trips_count),
        'favoritesNetDelta', sum(s.favorites_added_count) - sum(s.favorites_removed_count),
        'inviteWithdrawalsCount', sum(coalesce(s.invite_withdrawals_count, 0)),
        'captainPositiveCount', sum(s.captain_positive_count),
        'captainNegativeCount', sum(s.captain_negative_count),
        'vehicleNegativeCount', sum(s.vehicle_negative_count)
      ) AS row_obj
    FROM public.captain_temporal_part_snapshots s
    WHERE s.captain_id = p_captain_id
    GROUP BY s.month_key
    ORDER BY s.month_key DESC
    LIMIT 6
  ) h;

  RETURN jsonb_build_object(
    'monthKey', v_month,
    'previousCumulativeGrowthPoints', coalesce(v_prev_cumulative, 0),
    'parts', v_parts,
    'historicalMonths', v_history
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.get_captain_temporal_report(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_captain_temporal_report(uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
