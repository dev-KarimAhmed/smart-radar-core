-- Client offer rules. NOT part of the normal migrations: apply only with the owner's approval,
-- together with NEXT_PUBLIC_CLIENT_OFFER_RULES=true, after 20261222070000.
--
-- What changes for users, compared with the rules in use:
--   * Rank percentages: Silver 10% and Gold 15% (ours: Silver 5%, Gold 10%).
--   * An offer 15% or more under the market fare is refused (now: accepted and shown late).
--   * An offer under the market fare is shown at once (now: after 3 minutes). From 10% under,
--     a warning is recorded for the captain.
--   * TAXI meter offers are exempt from both.
--
-- To go back: re-run 20261223100000_rank_order_bronze_below_silver.sql and
-- 20261128153000_fix_delay_check_use_offer_price.sql, and remove the environment flag.

BEGIN;

-- 1. Strictly monotonic offer_band_for_rank() (matches src/features/captain/services/offer-band.ts)
CREATE OR REPLACE FUNCTION public.offer_band_for_rank(p_tier public.captain_tier)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path = public, pg_temp
AS $fn$
  SELECT CASE p_tier::text
    WHEN 'DIAMOND'  THEN jsonb_build_object('floorFactor', 0.85, 'ceilingFactor', 1.25, 'rankIncreaseFactor', 0.25, 'warnFactor', 0.25, 'rankAffectsPrice', true)
    WHEN 'PLATINUM' THEN jsonb_build_object('floorFactor', 0.85, 'ceilingFactor', 1.20, 'rankIncreaseFactor', 0.20, 'warnFactor', 0.20, 'rankAffectsPrice', true)
    WHEN 'GOLD'     THEN jsonb_build_object('floorFactor', 0.85, 'ceilingFactor', 1.15, 'rankIncreaseFactor', 0.15, 'warnFactor', 0.15, 'rankAffectsPrice', true)
    WHEN 'SILVER'   THEN jsonb_build_object('floorFactor', 0.85, 'ceilingFactor', 1.15, 'rankIncreaseFactor', 0.10, 'warnFactor', 0.15, 'rankAffectsPrice', true)
    ELSE                 jsonb_build_object('floorFactor', 0.85, 'ceilingFactor', 1.15, 'rankIncreaseFactor', 0.00, 'warnFactor', 0.15, 'rankAffectsPrice', true)
  END;
$fn$;

REVOKE ALL ON FUNCTION public.offer_band_for_rank(public.captain_tier) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.offer_band_for_rank(public.captain_tier) TO authenticated, service_role;

-- 4. Align submit_ride_offer() with Constitutional V2.26 Price-Burning Gate
CREATE OR REPLACE FUNCTION public.submit_ride_offer(
  p_request_id uuid,
  p_offer_price numeric,
  p_wait_seconds integer DEFAULT 90,
  p_pricing_mode text DEFAULT 'FREE'
) RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  req public.ride_requests%rowtype;
  captain_profile public.profiles%rowtype;
  captain_location public.captain_locations%rowtype;
  tariff public.captain_profiles%rowtype;
  cfg public.countries%rowtype;
  distance_km numeric;
  new_offer public.ride_offers%rowtype;
  max_distance_km constant numeric := 9;
  band jsonb;
  reference_fare numeric;
  floor_price numeric;
  ceiling_price numeric;
  v_tier public.captain_tier;
  metrics jsonb;
  road_km numeric;
  billable_km numeric;
  minutes numeric;
  km_charge numeric;
  min_charge numeric;
  meter_fare numeric;
  breakdown jsonb;
  is_above_band boolean := false;
  is_below_floor boolean := false;
  is_below_market boolean := false;
  v_under_pct numeric := 0;
  v_price_burning_status text := 'NORMAL';
  v_pricing_mode text := upper(coalesce(nullif(trim(p_pricing_mode), ''), 'FREE'));
BEGIN
  IF auth.uid() IS NULL THEN RAISE EXCEPTION 'authentication_required'; END IF;
  IF p_request_id IS NULL THEN RAISE EXCEPTION 'request_id_required'; END IF;
  IF p_offer_price IS NULL OR p_offer_price <= 0 THEN RAISE EXCEPTION 'invalid_offer_price'; END IF;
  IF p_wait_seconds IS NULL OR p_wait_seconds < 5 THEN RAISE EXCEPTION 'invalid_wait_seconds'; END IF;
  IF v_pricing_mode NOT IN ('FREE', 'APP', 'TAXI') THEN RAISE EXCEPTION 'invalid_pricing_mode'; END IF;

  SELECT * INTO captain_profile FROM public.profiles WHERE id = auth.uid();
  IF NOT FOUND OR upper(coalesce(captain_profile.role::text, '')) NOT IN ('CAPTAIN', 'DRIVER') THEN
    RAISE EXCEPTION 'captain_profile_required';
  END IF;
  IF upper(coalesce(captain_profile.status::text, '')) IN ('BANNED', 'SUSPENDED') THEN
    RAISE EXCEPTION 'captain_account_restricted';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('captain_booking:' || auth.uid()::text));

  IF EXISTS (
    SELECT 1 FROM public.ride_requests active_rr
    WHERE active_rr.accepted_captain_id = auth.uid()
      AND upper(coalesce(active_rr.status::text, '')) IN ('ACCEPTED','EN_ROUTE','ARRIVED','STARTED','TRIP_ACTIVE','ACTIVE','IN_PROGRESS')
      AND coalesce(active_rr.started_at, active_rr.accepted_at, active_rr.updated_at, active_rr.created_at, clock_timestamp()) >= clock_timestamp() - interval '4 hours'
  ) THEN RAISE EXCEPTION 'captain_already_busy'; END IF;

  SELECT * INTO tariff FROM public.captain_profiles WHERE id = auth.uid();
  SELECT * INTO req FROM public.ride_requests WHERE id = p_request_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'ride_request_not_found'; END IF;
  IF upper(coalesce(req.status::text, '')) NOT IN ('PENDING', 'RECEIVING_OFFERS') THEN RAISE EXCEPTION 'ride_request_not_pending'; END IF;
  IF req.country_id IS NOT NULL AND captain_profile.country_id IS NOT NULL AND req.country_id <> captain_profile.country_id THEN
    RAISE EXCEPTION 'request_outside_captain_country';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks
    WHERE (blocker_id = req.rider_id AND blocked_id = auth.uid()) OR (blocker_id = auth.uid() AND blocked_id = req.rider_id)
  ) THEN RAISE EXCEPTION 'user_block_active'; END IF;

  SELECT * INTO captain_location FROM public.captain_locations WHERE captain_id = auth.uid();
  IF NOT FOUND OR captain_location.location_lat IS NULL OR captain_location.location_lng IS NULL THEN
    RAISE EXCEPTION 'captain_location_required';
  END IF;
  IF req.origin_lat IS NOT NULL AND req.origin_lng IS NOT NULL THEN
    distance_km := 6371 * 2 * asin(sqrt(
      power(sin(radians(req.origin_lat - captain_location.location_lat) / 2), 2) +
      cos(radians(captain_location.location_lat)) * cos(radians(req.origin_lat)) *
      power(sin(radians(req.origin_lng - captain_location.location_lng) / 2), 2)
    ));
    IF distance_km > max_distance_km THEN RAISE EXCEPTION 'captain_too_far_from_pickup'; END IF;
  END IF;

  reference_fare := req.server_estimated_fare;
  v_tier := coalesce(captain_profile.tier, 'BRONZE'::public.captain_tier);
  band := public.offer_band_for_rank(v_tier);

  IF reference_fare IS NOT NULL AND reference_fare > 0 THEN
    floor_price := round(reference_fare * (band->>'floorFactor')::numeric, 2);
    ceiling_price := round(reference_fare * (band->>'ceilingFactor')::numeric, 2);
    is_below_floor := p_offer_price < floor_price;
    is_above_band := p_offer_price > ceiling_price;
    v_under_pct := greatest(0, round(((reference_fare - p_offer_price) / reference_fare) * 100, 2));

    -- Constitutional V2.26 Price-Burning Gate (TAXI mode exempt)
    IF v_pricing_mode <> 'TAXI' THEN
      IF v_under_pct >= 15.0 OR p_offer_price < floor_price THEN
        RAISE EXCEPTION 'offer_below_market_floor_crimson_block'
          USING HINT = 'العرض أقل من الحد الأدنى للسوق بنسبة 15% أو أكثر ومرفوض حمايةً لتوازن السوق.';
      ELSIF v_under_pct >= 10.0 THEN
        v_price_burning_status := 'AMBER_WARNING';
        is_below_market := true;
        INSERT INTO public.captain_price_burning_events (
          captain_id, request_id, month_key, part_number, reference_fare, offer_price, deviation_pct, severity, pricing_mode
        ) VALUES (
          auth.uid(), p_request_id, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'),
          public.resolve_month_part_number(now()), reference_fare, p_offer_price, v_under_pct, 'AMBER_WARNING', v_pricing_mode
        );
      END IF;
    END IF;
  END IF;

  SELECT * INTO cfg FROM public.countries WHERE id = coalesce(req.country_id, captain_profile.country_id);
  metrics := public.resolve_trip_metrics(
    req.estimated_distance_km, req.estimated_duration_minutes,
    req.origin_lat, req.origin_lng, req.destination_lat, req.destination_lng,
    coalesce(req.country_id, captain_profile.country_id)
  );
  road_km := (metrics->>'roadKm')::numeric;
  minutes := (metrics->>'minutes')::numeric;

  IF tariff.base_fare IS NOT NULL AND tariff.price_per_km IS NOT NULL AND tariff.price_per_min IS NOT NULL THEN
    billable_km := greatest(0, road_km - coalesce(tariff.included_km, 0));
    km_charge := round(billable_km * tariff.price_per_km, 2);
    min_charge := round(minutes * tariff.price_per_min, 2);
    meter_fare := round(greatest(coalesce(cfg.min_fare, tariff.base_fare), tariff.base_fare, tariff.base_fare + km_charge + min_charge), 2);
    breakdown := jsonb_build_object(
      'baseFare', tariff.base_fare, 'perKm', tariff.price_per_km, 'perMin', tariff.price_per_min,
      'includedKm', coalesce(tariff.included_km, 0), 'roadKm', road_km, 'billableKm', round(billable_km, 2),
      'minutes', minutes, 'kmCharge', km_charge, 'minCharge', min_charge, 'meterFare', meter_fare,
      'marketFare', reference_fare, 'floorPrice', floor_price, 'ceilingPrice', ceiling_price,
      'isAboveBand', is_above_band, 'isBelowFloor', is_below_floor, 'isBelowMarket', is_below_market,
      'underMarketPct', v_under_pct, 'priceBurningStatus', v_price_burning_status,
      'visibilityDelaySeconds', 0, 'visibleAt', NULL, 'tier', v_tier::text,
      'adjustment', round(p_offer_price - meter_fare, 2), 'offeredFare', p_offer_price,
      'minTripFare', cfg.min_fare, 'kmSource', metrics->>'kmSource', 'minutesSource', metrics->>'minutesSource',
      'currencyAr', cfg.currency_ar, 'currencyEn', cfg.currency_en
    );
  ELSE
    breakdown := jsonb_build_object(
      'marketFare', reference_fare, 'floorPrice', floor_price, 'ceilingPrice', ceiling_price,
      'isAboveBand', is_above_band, 'isBelowFloor', is_below_floor, 'isBelowMarket', is_below_market,
      'underMarketPct', v_under_pct, 'priceBurningStatus', v_price_burning_status,
      'visibilityDelaySeconds', 0, 'visibleAt', NULL, 'tier', v_tier::text,
      'offeredFare', p_offer_price, 'roadKm', road_km, 'minutes', minutes,
      'kmSource', metrics->>'kmSource', 'minutesSource', metrics->>'minutesSource', 'tariffMissing', true,
      'currencyAr', cfg.currency_ar, 'currencyEn', cfg.currency_en
    );
  END IF;

  INSERT INTO public.ride_offers (
    request_id, captain_id, offered_fare, offer_price, eta_minutes,
    wait_seconds, fare_breakdown, status, created_at, updated_at, pricing_mode
  ) VALUES (
    p_request_id, auth.uid(), p_offer_price, p_offer_price, 5,
    p_wait_seconds, breakdown, 'PENDING', now(), now(), v_pricing_mode
  ) RETURNING * INTO new_offer;

  RETURN jsonb_build_object(
    'id', new_offer.id, 'request_id', new_offer.request_id, 'captain_id', new_offer.captain_id,
    'offer_price', coalesce(new_offer.offer_price, new_offer.offered_fare),
    'eta_minutes', new_offer.eta_minutes, 'wait_seconds', new_offer.wait_seconds,
    'fare_breakdown', new_offer.fare_breakdown, 'status', new_offer.status, 'pricing_mode', new_offer.pricing_mode
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.submit_ride_offer(uuid, numeric, integer, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_ride_offer(uuid, numeric, integer, text) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
