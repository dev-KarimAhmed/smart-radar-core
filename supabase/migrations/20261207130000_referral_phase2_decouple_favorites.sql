-- Migration: 20261207130000_referral_phase2_decouple_favorites.sql
-- Phase 2 of the referral & favorites remediation plan (audit RC-01, RC-06, radar SSOT).
-- Requires 20261207120000_referral_phase1_security_hardening.sql.
--
--   * Unlinking a referral is a soft archive (unlinked_at) and never touches favorites.
--   * Removing a favorite never touches the referral.
--   * Referral activity counts only when a ride reaches COMPLETED (no INSERT, no ad views,
--     no client-callable "record activity").
--   * The radar's rider_favorited_me has one source of truth: rider_favorite_captains.
--   * Owner decision 2026-12-07: a rider may link to another captain right after unlinking (no cooldown).
--
-- The ?wg= WhatsApp group system is NOT touched by this migration.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. Soft-unlink columns and "one ACTIVE referral per user" instead of "one row per user"
-- ---------------------------------------------------------------------------
ALTER TABLE public.captain_rider_referrals
  ADD COLUMN IF NOT EXISTS unlinked_at timestamptz,
  ADD COLUMN IF NOT EXISTS unlinked_by uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS unlink_reason text;

ALTER TABLE public.captain_rider_referrals DROP CONSTRAINT IF EXISTS captain_rider_referrals_rider_id_key;
DROP INDEX IF EXISTS public.idx_captain_rider_referrals_rider;

CREATE UNIQUE INDEX IF NOT EXISTS idx_captain_rider_referrals_active_rider
  ON public.captain_rider_referrals (rider_id)
  WHERE unlinked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_captain_rider_referrals_rider_history
  ON public.captain_rider_referrals (rider_id, created_at DESC);

-- ---------------------------------------------------------------------------
-- 2. remove_captain_referral: soft archive only
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_captain_referral()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_referral_id uuid;
  v_captain_id uuid;
  v_captain_name text;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;

  SELECT r.id, r.captain_id, p.full_name
  INTO v_referral_id, v_captain_id, v_captain_name
  FROM public.captain_rider_referrals r
  JOIN public.profiles p ON p.id = r.captain_id
  WHERE r.rider_id = v_user_id
    AND r.unlinked_at IS NULL
  FOR UPDATE OF r;

  IF v_referral_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'no_active_referral');
  END IF;

  UPDATE public.captain_rider_referrals
  SET unlinked_at = now(),
      unlinked_by = v_user_id,
      unlink_reason = 'self_unlink'
  WHERE id = v_referral_id;

  -- Favorites are intentionally left untouched (RC-01).
  RETURN jsonb_build_object(
    'success', true,
    'removed_captain_id', v_captain_id,
    'removed_captain_name', v_captain_name,
    'favorites_kept', true
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.remove_captain_referral() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_captain_referral() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. claim_captain_referral: only ACTIVE referrals count, re-link allowed right away
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.claim_captain_referral(p_captain_ref text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_role text;
  v_caller_status text;
  v_captain RECORD;
  v_existing_captain_id uuid;
  v_existing_captain_name text;
  v_existing_captain_serial text;
  v_clean_ref text := trim(coalesce(p_captain_ref, ''));
  v_is_rider boolean;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE'))
  INTO v_caller_role, v_caller_status
  FROM public.profiles
  WHERE id = v_caller_id;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;

  IF v_caller_status IN ('BANNED', 'SUSPENDED') THEN
    RETURN jsonb_build_object('success', false, 'error', 'account_restricted');
  END IF;

  IF v_caller_role NOT IN ('RIDER', 'CAPTAIN', 'DRIVER') THEN
    RETURN jsonb_build_object('success', false, 'error', 'role_not_eligible');
  END IF;
  v_is_rider := v_caller_role = 'RIDER';

  IF v_clean_ref = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'missing_referral_ref');
  END IF;

  SELECT id, full_name, serial_id, upper(coalesce(status::text, 'ACTIVE')) AS captain_status
  INTO v_captain
  FROM public.profiles
  WHERE (
    (serial_id IS NOT NULL AND lower(serial_id) = lower(v_clean_ref))
    OR id::text = v_clean_ref
  )
  AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER')
  LIMIT 1;

  IF v_captain.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_not_found');
  END IF;

  IF v_captain.captain_status IN ('BANNED', 'SUSPENDED') THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_account_restricted');
  END IF;

  IF v_captain.id = v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'cannot_refer_self');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks ub
    WHERE (ub.blocker_id = v_caller_id AND ub.blocked_id = v_captain.id)
       OR (ub.blocker_id = v_captain.id AND ub.blocked_id = v_caller_id)
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_block_active');
  END IF;

  SELECT r.captain_id, p.full_name, p.serial_id
  INTO v_existing_captain_id, v_existing_captain_name, v_existing_captain_serial
  FROM public.captain_rider_referrals r
  JOIN public.profiles p ON p.id = r.captain_id
  WHERE r.rider_id = v_caller_id
    AND r.unlinked_at IS NULL;

  IF v_existing_captain_id IS NOT NULL THEN
    IF v_existing_captain_id = v_captain.id THEN
      RETURN jsonb_build_object(
        'success', true,
        'status', 'already_linked_to_this_captain',
        'referred_role', v_caller_role,
        'captain_id', v_captain.id,
        'captain_name', v_captain.full_name,
        'captain_serial', v_captain.serial_id
      );
    END IF;

    RETURN jsonb_build_object(
      'success', false,
      'error', 'already_linked_to_other_captain',
      'existing_captain_id', v_existing_captain_id,
      'existing_captain_name', v_existing_captain_name,
      'existing_captain_serial', v_existing_captain_serial
    );
  END IF;

  INSERT INTO public.captain_rider_referrals (captain_id, rider_id, created_at)
  VALUES (v_captain.id, v_caller_id, now());

  -- One-time favorites seed for riders. After this, favorites and referral live independently.
  IF v_is_rider THEN
    INSERT INTO public.rider_favorite_captains (rider_id, captain_id, created_at)
    VALUES (v_caller_id, v_captain.id, now())
    ON CONFLICT (rider_id, captain_id) DO NOTHING;

    INSERT INTO public.captain_favorite_riders (captain_id, rider_id, created_at)
    VALUES (v_captain.id, v_caller_id, now())
    ON CONFLICT (captain_id, rider_id) DO NOTHING;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'status', 'newly_linked',
    'referred_role', v_caller_role,
    'captain_id', v_captain.id,
    'captain_name', v_captain.full_name,
    'captain_serial', v_captain.serial_id
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 4. Read paths: only ACTIVE referrals
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_rider_linked_captain()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('is_linked', false);
  END IF;

  -- The referring captain's phone stays visible to the rider (captain -> rider direction is allowed).
  SELECT jsonb_build_object(
    'is_linked', true,
    'captain_id', p.id,
    'captain_name', p.full_name,
    'captain_phone', p.phone,
    'captain_serial', p.serial_id,
    'linked_at', r.created_at,
    'rating', p.rating,
    'rating_count', p.rating_count
  )
  INTO v_result
  FROM public.captain_rider_referrals r
  JOIN public.profiles p ON p.id = r.captain_id
  WHERE r.rider_id = auth.uid()
    AND r.unlinked_at IS NULL;

  RETURN coalesce(v_result, jsonb_build_object('is_linked', false));
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_captain_referred_riders()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_riders jsonb;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN '[]'::jsonb;
  END IF;

  SELECT coalesce(
    jsonb_agg(
      jsonb_build_object(
        'rider_id', r.rider_id,
        'rider_name', public.mask_display_name(p.full_name),
        'rider_serial', p.serial_id,
        'referred_role', upper(coalesce(p.role::text, 'RIDER')),
        'linked_at', r.created_at,
        'last_interacted_at', r.last_interacted_at,
        'is_active', (coalesce(r.last_interacted_at, r.created_at) >= (now() - INTERVAL '10 days')),
        'days_inactive', greatest(0, floor(extract(epoch from (now() - coalesce(r.last_interacted_at, r.created_at))) / 86400))::int,
        'rating', p.rating,
        'rating_count', p.rating_count
      ) ORDER BY r.created_at DESC
    ),
    '[]'::jsonb
  )
  INTO v_riders
  FROM public.captain_rider_referrals r
  JOIN public.profiles p ON p.id = r.rider_id
  WHERE r.captain_id = auth.uid()
    AND r.unlinked_at IS NULL;

  RETURN v_riders;
END;
$function$;

CREATE OR REPLACE FUNCTION public.check_captain_inactive_riders(p_captain_id uuid DEFAULT auth.uid())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_target_captain uuid := coalesce(p_captain_id, auth.uid());
  v_record RECORD;
  v_notif_count integer := 0;
  v_title_ar text := 'تنبيه انقطاع مستخدم مسجل برابطك ⚠️';
  v_title_en text := 'Referred User Inactivity Alert ⚠️';
  v_desc_ar text;
  v_desc_en text;
  v_payload text;
BEGIN
  IF v_target_captain IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_id_required');
  END IF;

  FOR v_record IN
    SELECT
      r.id AS referral_id,
      r.rider_id,
      r.captain_id,
      greatest(10, floor(extract(epoch from (now() - coalesce(r.last_interacted_at, r.created_at))) / 86400))::int AS days_inactive
    FROM public.captain_rider_referrals r
    WHERE r.captain_id = v_target_captain
      AND r.unlinked_at IS NULL
      AND coalesce(r.last_interacted_at, r.created_at) < (now() - INTERVAL '10 days')
      AND (r.last_inactivity_notified_at IS NULL OR r.last_inactivity_notified_at <= (now() - INTERVAL '10 days'))
  LOOP
    v_desc_ar := 'أحد المستخدمين المنضمين عبر رابط إحالتك غير متفاعل منذ ' || v_record.days_inactive::text || ' يوماً. شجّع مستخدميك على الاستمرار في استخدام المنصة.';
    v_desc_en := 'A user who joined via your referral link has been inactive for ' || v_record.days_inactive::text || ' days.';
    v_payload := v_desc_ar || E'\n\n<!--i18n:' || json_build_object(
      'title_ar', v_title_ar,
      'body_ar', v_desc_ar,
      'title_en', v_title_en,
      'body_en', v_desc_en
    )::text || '-->';

    INSERT INTO public.user_notifications (id, user_id, title, description, type, is_read, created_at)
    VALUES (
      'notif_inact_' || v_record.captain_id::text || '_' || v_record.rider_id::text || '_' || to_char(now(), 'YYYYMMDD'),
      v_record.captain_id, v_title_ar, v_payload, 'referral_inactivity', false, now()
    )
    ON CONFLICT (id) DO UPDATE
    SET description = EXCLUDED.description, title = EXCLUDED.title, created_at = now(), is_read = false;

    UPDATE public.captain_rider_referrals
    SET last_inactivity_notified_at = now()
    WHERE id = v_record.referral_id;

    v_notif_count := v_notif_count + 1;
  END LOOP;

  RETURN jsonb_build_object('success', true, 'captain_id', v_target_captain, 'notifications_dispatched', v_notif_count);
END;
$function$;

CREATE OR REPLACE FUNCTION public.check_and_notify_inactive_referred_riders()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_captain RECORD;
  v_total_notifications integer := 0;
  v_result jsonb;
BEGIN
  FOR v_captain IN
    SELECT DISTINCT captain_id
    FROM public.captain_rider_referrals
    WHERE unlinked_at IS NULL
      AND coalesce(last_interacted_at, created_at) < (now() - INTERVAL '10 days')
      AND (last_inactivity_notified_at IS NULL OR last_inactivity_notified_at <= (now() - INTERVAL '10 days'))
  LOOP
    v_result := public.check_captain_inactive_riders(v_captain.captain_id);
    v_total_notifications := v_total_notifications + coalesce((v_result->>'notifications_dispatched')::int, 0);
  END LOOP;

  RETURN jsonb_build_object('success', true, 'total_notifications_dispatched', v_total_notifications, 'checked_at', now());
END;
$function$;

CREATE OR REPLACE FUNCTION public.simulate_referral_inactivity(p_rider_id uuid, p_days_ago integer DEFAULT 11)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_referral RECORD;
  v_shift_interval interval;
BEGIN
  IF NOT (
    current_user IN ('postgres', 'supabase_admin', 'service_role')
    OR coalesce(current_setting('role', true), '') = 'service_role'
    OR public.is_admin()
  ) THEN
    RAISE EXCEPTION 'admin_required';
  END IF;

  v_shift_interval := (greatest(1, coalesce(p_days_ago, 11)) || ' days')::interval;

  SELECT id, rider_id, captain_id INTO v_referral
  FROM public.captain_rider_referrals
  WHERE rider_id = p_rider_id
    AND unlinked_at IS NULL
  LIMIT 1;

  IF v_referral.id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'referral_not_found');
  END IF;

  UPDATE public.captain_rider_referrals
  SET last_interacted_at = now() - v_shift_interval,
      last_inactivity_notified_at = NULL
  WHERE id = v_referral.id;

  RETURN jsonb_build_object(
    'success', true,
    'referral_id', v_referral.id,
    'rider_id', v_referral.rider_id,
    'simulated_days_ago', coalesce(p_days_ago, 11),
    'simulated_last_interacted_at', now() - v_shift_interval
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 5. Activity: only a ride that reaches COMPLETED counts (RC-06)
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.trg_record_rider_trip_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF upper(coalesce(NEW.status::text, '')) = 'COMPLETED'
     AND upper(coalesce(OLD.status::text, '')) IS DISTINCT FROM 'COMPLETED' THEN
    -- The referred rider who took the ride, and the referred captain who drove it.
    UPDATE public.captain_rider_referrals
    SET last_interacted_at = now()
    WHERE unlinked_at IS NULL
      AND rider_id IN (NEW.rider_id, NEW.accepted_captain_id);
  END IF;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_update_referral_activity_on_ride ON public.ride_requests;
CREATE TRIGGER trg_update_referral_activity_on_ride
AFTER UPDATE OF status ON public.ride_requests
FOR EACH ROW
EXECUTE FUNCTION public.trg_record_rider_trip_activity();

-- Client-callable activity ping no longer moves the inactivity clock.
-- Kept as a harmless no-op so older clients do not error; remove once no client calls it.
CREATE OR REPLACE FUNCTION public.record_rider_activity(p_activity_type text DEFAULT 'ad_view')
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;
  RETURN jsonb_build_object(
    'success', true,
    'activity_type', p_activity_type,
    'updated_referral', false,
    'recorded_at', now(),
    'note', 'activity_counts_on_completed_trips_only'
  );
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. Visibility helpers: only ACTIVE referrals grant anything
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_safe_counterpart_profiles(p_user_ids uuid[])
RETURNS TABLE(id uuid, full_name text, rating numeric, rating_count integer, tier text, serial_id text, country_id integer, governorate_id integer, district_id integer, role text, phone text)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_caller uuid := auth.uid();
  v_caller_admin boolean := public.is_admin();
BEGIN
  IF v_caller IS NULL THEN
    RAISE EXCEPTION 'authentication_required';
  END IF;

  IF p_user_ids IS NULL OR coalesce(array_length(p_user_ids, 1), 0) = 0 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    p.id, p.full_name, p.rating, p.rating_count, p.tier::text, p.serial_id,
    p.country_id, p.governorate_id, p.district_id, p.role::text,
    CASE
      WHEN v_caller_admin
        OR p.id = v_caller
        OR EXISTS (
          SELECT 1 FROM public.ride_requests rr
          WHERE rr.accepted_captain_id IS NOT NULL
            AND (
              (rr.rider_id = v_caller AND rr.accepted_captain_id = p.id)
              OR (rr.accepted_captain_id = v_caller AND rr.rider_id = p.id)
            )
            AND upper(coalesce(rr.status::text, '')) IN (
              'ACCEPTED', 'ARRIVED', 'TRIP_ACTIVE', 'ACTIVE', 'STARTED', 'IN_PROGRESS', 'COMPLETED'
            )
        )
        OR EXISTS (
          SELECT 1 FROM public.trips_72h_ledger tl
          WHERE (tl.rider_id = v_caller AND tl.captain_id = p.id)
             OR (tl.captain_id = v_caller AND tl.rider_id = p.id)
        )
        OR EXISTS (
          SELECT 1 FROM public.rider_favorite_captains rfc
          WHERE rfc.rider_id = v_caller AND rfc.captain_id = p.id
        )
        OR EXISTS (
          SELECT 1 FROM public.captain_rider_referrals crr
          WHERE crr.rider_id = v_caller AND crr.captain_id = p.id AND crr.unlinked_at IS NULL
        )
      THEN p.phone
      ELSE NULL::text
    END AS phone
  FROM public.profiles p
  WHERE p.id = ANY(p_user_ids)
  LIMIT 100;
END;
$function$;

COMMIT;

-- ---------------------------------------------------------------------------
-- NOT IN THIS FILE (needs the live body, which is not in the repo):
--   get_captain_radar_requests: rider_favorited_me must become
--     EXISTS (SELECT 1 FROM rider_favorite_captains fav WHERE fav.rider_id = rr.rider_id AND fav.captain_id = v_caller)
--   and get_safe_captain_cards: add "AND crr.unlinked_at IS NULL" to its referral branch.
--   Both are in 20261207131000_referral_phase2_radar_single_source.sql.
-- ---------------------------------------------------------------------------
