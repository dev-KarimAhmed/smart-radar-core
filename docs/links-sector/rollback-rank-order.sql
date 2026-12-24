-- Restores offer_band_for_rank as it was on the live database on 2026-12-22.
CREATE OR REPLACE FUNCTION public.offer_band_for_rank(p_tier public.captain_tier)
RETURNS jsonb LANGUAGE sql IMMUTABLE SET search_path TO 'public', 'pg_temp'
AS $function$
  WITH rank_factor AS (
    SELECT CASE p_tier
      WHEN 'PLATINUM' THEN 0.20
      WHEN 'GOLD'     THEN 0.10
      WHEN 'BRONZE'   THEN 0.05
      WHEN 'SILVER'   THEN 0.00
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
$function$;
