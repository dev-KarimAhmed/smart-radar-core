-- Migration: 20261207131000_referral_phase2_radar_single_source.sql
-- Phase 2 (continued). Both functions below were copied from the LIVE database on 2026-12-07
-- (they were missing from the repo: schema drift noted by the audit), with only these changes:
--   * get_captain_radar_requests.rider_favorited_me reads ONE source: rider_favorite_captains.
--     (Before: OR of rider_favorite_captains, captain_favorite_riders, captain_rider_referrals, reviews.gave_heart.)
--   * get_safe_captain_cards: the referral branch counts ACTIVE referrals only (unlinked_at IS NULL).

BEGIN;

CREATE OR REPLACE FUNCTION public.get_captain_radar_requests(
  p_origin_h3 text[] DEFAULT NULL::text[],
  p_request_ids uuid[] DEFAULT NULL::uuid[],
  p_since timestamp with time zone DEFAULT NULL::timestamp with time zone,
  p_limit integer DEFAULT 50
)
RETURNS TABLE(id uuid, rider_id uuid, origin_lat numeric, origin_lng numeric, destination_lat numeric, destination_lng numeric, origin_h3 text, h3_cell text, destination_h3 text, destination_address_ar text, destination_address_en text, destination_address text, server_estimated_fare numeric, country_id integer, status text, created_at timestamp with time zone, accepted_offer_id uuid, accepted_captain_id uuid, final_fare numeric, arrived_at timestamp with time zone, started_at timestamp with time zone, completed_at timestamp with time zone, updated_at timestamp with time zone, origin_address text, origin_google_maps_url text, estimated_distance_km numeric, estimated_duration_minutes numeric, rider_rating numeric, rider_rating_count integer, rider_favorited_me boolean, rider_completed_trips bigint, accepted_at timestamp with time zone, pickup_eta_minutes integer, pricing_preference text, number_of_riders integer, seats integer)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_role text;
  v_status text;
  v_country_id integer;
  v_is_active_captain boolean := false;
  v_has_h3 boolean := p_origin_h3 IS NOT NULL AND coalesce(array_length(p_origin_h3, 1), 0) > 0;
  v_has_ids boolean := p_request_ids IS NOT NULL AND coalesce(array_length(p_request_ids, 1), 0) > 0;
  v_safe_limit integer := least(greatest(coalesce(p_limit, 50), 1), 100);
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'authentication_required';
  END IF;

  IF NOT v_has_h3 AND NOT v_has_ids THEN
    RETURN;
  END IF;

  SELECT
    upper(coalesce(p.role::text, '')),
    upper(coalesce(p.status::text, 'ACTIVE')),
    p.country_id
  INTO v_role, v_status, v_country_id
  FROM public.profiles p
  WHERE p.id = v_caller;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_is_active_captain := v_role IN ('DRIVER', 'CAPTAIN')
    AND v_status NOT IN ('BANNED', 'SUSPENDED');

  IF NOT v_is_active_captain THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    rr.id::uuid,
    rr.rider_id::uuid,
    CASE WHEN rr.accepted_captain_id = v_caller THEN rr.origin_lat::numeric ELSE NULL::numeric END AS origin_lat,
    CASE WHEN rr.accepted_captain_id = v_caller THEN rr.origin_lng::numeric ELSE NULL::numeric END AS origin_lng,
    rr.destination_lat::numeric,
    rr.destination_lng::numeric,
    rr.origin_h3::text,
    rr.origin_h3::text AS h3_cell,
    rr.destination_h3::text,
    rr.destination_address_ar::text,
    NULL::text AS destination_address_en,
    rr.destination_address_ar::text AS destination_address,
    rr.server_estimated_fare::numeric,
    rr.country_id::integer,
    rr.status::text,
    rr.created_at::timestamptz,
    rr.accepted_offer_id::uuid,
    rr.accepted_captain_id::uuid,
    rr.final_fare::numeric,
    rr.arrived_at::timestamptz,
    rr.started_at::timestamptz,
    rr.completed_at::timestamptz,
    rr.updated_at::timestamptz,
    rr.origin_address::text,
    CASE
      WHEN rr.accepted_captain_id = v_caller
        AND rr.origin_google_maps_url IS NOT NULL
        AND rr.origin_google_maps_url !~* '(^|[?&](query|q)=)0([.]0+)?(,|%2[cC]|%20|[[:space:]])+0([.]0+)?([^0-9]|$)'
      THEN rr.origin_google_maps_url::text
      ELSE NULL::text
    END AS origin_google_maps_url,
    rr.estimated_distance_km::numeric,
    rr.estimated_duration_minutes::numeric,
    (
      SELECT pr.rating::numeric
      FROM public.profiles pr
      WHERE pr.id = rr.rider_id
        AND coalesce(pr.rating_count, 0) > 0
    ) AS rider_rating,
    (
      SELECT coalesce(pr.rating_count, 0)::integer
      FROM public.profiles pr
      WHERE pr.id = rr.rider_id
    ) AS rider_rating_count,
    -- Single source of truth: did THIS rider keep THIS captain in their favorites?
    EXISTS (
      SELECT 1 FROM public.rider_favorite_captains fav
      WHERE fav.rider_id = rr.rider_id AND fav.captain_id = v_caller
    ) AS rider_favorited_me,
    (
      SELECT count(*)::bigint
      FROM public.ride_requests done
      WHERE done.rider_id = rr.rider_id
        AND upper(coalesce(done.status::text, '')) = 'COMPLETED'
    ) AS rider_completed_trips,
    rr.accepted_at::timestamptz,
    rr.pickup_eta_minutes::integer,
    rr.pricing_preference::text,
    coalesce(rr.number_of_riders, 1)::integer AS number_of_riders,
    coalesce(rr.number_of_riders, 1)::integer AS seats
  FROM public.ride_requests rr
  WHERE
    (p_since IS NULL OR rr.created_at >= p_since)
    AND (
      (v_has_h3 AND rr.origin_h3 = ANY(p_origin_h3[1:250]))
      OR (v_has_ids AND rr.id = ANY(p_request_ids[1:100]))
    )
    AND (
      (
        upper(coalesce(rr.status::text, '')) = 'PENDING'
        AND (rr.country_id IS NULL OR v_country_id IS NULL OR rr.country_id = v_country_id)
        AND NOT EXISTS (
          SELECT 1
          FROM public.user_blocks ub
          WHERE (ub.blocker_id = rr.rider_id AND ub.blocked_id = v_caller)
             OR (ub.blocker_id = v_caller AND ub.blocked_id = rr.rider_id)
        )
      )
      OR rr.accepted_captain_id = v_caller
    )
  ORDER BY rr.created_at DESC
  LIMIT v_safe_limit;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_safe_captain_cards(p_captain_ids uuid[])
RETURNS TABLE(id uuid, full_name text, serial_id text, rating numeric, behavior_rating numeric, vehicle_rating numeric, rating_count integer, tier text, heart_count integer, vehicle_type text, vehicle_brand text, vehicle_model text, vehicle_color text, vehicle_year integer, plate_number text, nickname text, pricing_mode text, affiliation_type text, employment_type text, base_fare numeric, price_per_km numeric, price_per_min numeric, flag_fall_fee numeric, included_km numeric, verification_status text, facebook_url text, instagram_url text)
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_caller_admin boolean := public.is_admin();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'authentication_required';
  END IF;

  IF p_captain_ids IS NULL OR coalesce(array_length(p_captain_ids, 1), 0) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id,
    p.full_name,
    p.serial_id,
    p.rating,
    p.behavior_rating,
    p.vehicle_rating,
    p.rating_count,
    p.tier::text,
    p.heart_count,
    cp.vehicle_type,
    coalesce(cp.vehicle_brand, p.vehicle_make) AS vehicle_brand,
    cp.vehicle_model,
    coalesce(cp.vehicle_color, p.vehicle_color) AS vehicle_color,
    coalesce(
      cp.vehicle_year,
      CASE WHEN p.vehicle_year ~ '^\d+$' THEN p.vehicle_year::integer ELSE NULL END
    ) AS vehicle_year,
    coalesce(cp.plate_number, p.vehicle_plate) AS plate_number,
    cp.nickname,
    cp.pricing_mode,
    cp.affiliation_type,
    cp.employment_type,
    cp.base_fare,
    cp.price_per_km,
    cp.price_per_min,
    cp.flag_fall_fee,
    cp.included_km,
    cp.verification_status,
    cp.facebook_url,
    cp.instagram_url
  FROM public.profiles p
  LEFT JOIN public.captain_profiles cp ON cp.id = p.id
  WHERE p.id = ANY(p_captain_ids)
    AND upper(coalesce(p.role::text, '')) IN ('CAPTAIN', 'DRIVER')
    AND (
      v_caller_admin
      OR p.id = v_caller
      OR (
        upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
        AND (
          EXISTS (
            SELECT 1
            FROM public.ride_offers ro
            JOIN public.ride_requests rr ON rr.id = ro.request_id
            WHERE ro.captain_id = p.id
              AND rr.rider_id = v_caller
          )
          OR EXISTS (
            SELECT 1
            FROM public.ride_requests rr
            WHERE rr.rider_id = v_caller
              AND rr.accepted_captain_id = p.id
          )
          OR EXISTS (
            SELECT 1
            FROM public.trips_72h_ledger tl
            WHERE tl.rider_id = v_caller
              AND tl.captain_id = p.id
          )
          OR EXISTS (
            SELECT 1
            FROM public.rider_favorite_captains rfc
            WHERE rfc.rider_id = v_caller
              AND rfc.captain_id = p.id
          )
          OR EXISTS (
            SELECT 1
            FROM public.captain_rider_referrals crr
            WHERE crr.rider_id = v_caller
              AND crr.captain_id = p.id
              AND crr.unlinked_at IS NULL
          )
        )
      )
    )
  LIMIT 100;
END;
$function$;

COMMIT;
