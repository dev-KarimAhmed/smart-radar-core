-- One rank order everywhere: BRONZE < SILVER < GOLD < PLATINUM < DIAMOND.
-- NOT to be applied without the owner's approval: it swaps the displayed increase of BRONZE (5%)
-- and SILVER (0%). The floor (85%) and the warning line (15% for both) do not change.
-- Compares text so it also works where the captain_tier enum has no DIAMOND yet.
CREATE OR REPLACE FUNCTION public.offer_band_for_rank(p_tier public.captain_tier)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $band$
  WITH rank_factor AS (
    SELECT CASE p_tier::text
      WHEN 'DIAMOND'  THEN 0.25
      WHEN 'PLATINUM' THEN 0.20
      WHEN 'GOLD'     THEN 0.10
      WHEN 'SILVER'   THEN 0.05
      ELSE 0.00
    END AS granted
  )
  SELECT jsonb_build_object(
    'floorFactor', 0.85,
    'rankIncreaseFactor', granted,
    'warnFactor', greatest(granted, 0.15),
    'ceilingFactor', 1 + greatest(granted, 0.15),
    'rankAffectsPrice', true
  )
  FROM rank_factor;
$band$;
