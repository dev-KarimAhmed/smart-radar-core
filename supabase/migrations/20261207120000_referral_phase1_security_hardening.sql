-- Migration: 20261207120000_referral_phase1_security_hardening.sql
-- Phase 1 of the referral & favorites remediation plan (audit RC-02..RC-05, RC-07, RC-08).
--
-- Written against the LIVE definitions on 2026-12-07 (live had hand-applied fixes that were
-- never committed), and it supersedes 20261130020000_referral_allow_captains.sql, which was
-- never applied live. It is safe to run whether or not 20261130020000 ran first: every
-- function is CREATE OR REPLACE and every policy this migration owns is dropped by name first.
--
-- Product decisions taken by the owner (2026-12-07):
--   * Captain -> captain referral is allowed, but a referred captain never enters any favorites table.
--   * A rider's phone is shown to a captain only inside an active or completed trip between them.
--   * Captain ads are readable (directly through PostgREST) only by the owner, admins,
--     and riders who have the captain in rider_favorite_captains.
--
-- The ?wg= WhatsApp group system is NOT touched by this migration.

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. claim_captain_referral: role-aware, no phone in the response, no duplicate notification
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

  -- Only riders and captains can be referred. Admins, advertisers and delegates cannot.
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
  WHERE r.rider_id = v_caller_id;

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

  -- The PII-free notification is sent by trg_notify_captain_on_new_referral on this insert.
  INSERT INTO public.captain_rider_referrals (captain_id, rider_id, created_at)
  VALUES (v_captain.id, v_caller_id, now());

  -- Initial favorites seed for riders only. Phase 2 decouples later changes from the referral.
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

REVOKE ALL ON FUNCTION public.claim_captain_referral(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_captain_referral(text) TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 2. get_captain_referred_riders: pure read, no phone, shortened name
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.mask_display_name(p_full_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO 'public', 'pg_temp'
AS $function$
  -- "Ahmed Mohamed Ali" -> "Ahmed M."
  SELECT CASE
    WHEN nullif(trim(coalesce(p_full_name, '')), '') IS NULL THEN NULL
    WHEN array_length(regexp_split_to_array(trim(p_full_name), '\s+'), 1) = 1 THEN trim(p_full_name)
    ELSE (regexp_split_to_array(trim(p_full_name), '\s+'))[1] || ' '
         || left((regexp_split_to_array(trim(p_full_name), '\s+'))[2], 1) || '.'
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
  WHERE r.captain_id = auth.uid();

  RETURN v_riders;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_captain_referred_riders() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_referred_riders() TO authenticated, service_role;

-- ---------------------------------------------------------------------------
-- 3. Inactivity checks: service_role only, PII-free notification text
-- ---------------------------------------------------------------------------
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

REVOKE ALL ON FUNCTION public.check_captain_inactive_riders(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_captain_inactive_riders(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.check_and_notify_inactive_referred_riders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_notify_inactive_referred_riders() TO service_role;

REVOKE ALL ON FUNCTION public.simulate_referral_inactivity(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.simulate_referral_inactivity(uuid, integer) TO service_role;

-- ---------------------------------------------------------------------------
-- 4. flush_ad_campaign_metrics: no side effect on referral activity
-- ---------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.flush_ad_campaign_metrics(p_events jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  event_row jsonb;
  v_count integer;
  v_etype text;
BEGIN
  IF jsonb_typeof(p_events) <> 'array' THEN
    RAISE EXCEPTION 'events_must_be_array';
  END IF;

  v_count := jsonb_array_length(p_events);
  IF v_count > 50 THEN
    RAISE EXCEPTION 'too_many_ad_events';
  END IF;

  FOR event_row IN SELECT * FROM jsonb_array_elements(p_events)
  LOOP
    v_etype := lower(coalesce(event_row->>'event_type', ''));
    IF v_etype NOT IN ('impression', 'click', 'swipe') THEN
      CONTINUE;
    END IF;

    UPDATE public.ad_campaigns
    SET impressions_count = impressions_count + CASE WHEN v_etype = 'impression' THEN 1 ELSE 0 END,
        clicks_count = clicks_count + CASE WHEN v_etype = 'click' THEN 1 ELSE 0 END,
        swipes_count = swipes_count + CASE WHEN v_etype = 'swipe' THEN 1 ELSE 0 END
    WHERE id::text = nullif(event_row->>'ad_id', '')
      AND upper(coalesce(status, '')) = 'ACTIVE';
  END LOOP;

  RETURN jsonb_build_object('accepted', v_count);
END;
$function$;

-- ---------------------------------------------------------------------------
-- 5. get_safe_counterpart_profiles: a rider's phone reaches a captain only through a trip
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
    p.id,
    p.full_name,
    p.rating,
    p.rating_count,
    p.tier::text,
    p.serial_id,
    p.country_id,
    p.governorate_id,
    p.district_id,
    p.role::text,
    CASE
      WHEN v_caller_admin
        OR p.id = v_caller
        -- Either side, inside an active or completed trip between the two.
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
        -- A rider may still see the phone of a captain they favorited or were referred by.
        -- The reverse direction (captain -> rider phone) was removed on purpose.
        OR EXISTS (
          SELECT 1 FROM public.rider_favorite_captains rfc
          WHERE rfc.rider_id = v_caller AND rfc.captain_id = p.id
        )
        OR EXISTS (
          SELECT 1 FROM public.captain_rider_referrals crr
          WHERE crr.rider_id = v_caller AND crr.captain_id = p.id
        )
      THEN p.phone
      ELSE NULL::text
    END AS phone
  FROM public.profiles p
  WHERE p.id = ANY(p_user_ids)
  LIMIT 100;
END;
$function$;

-- ---------------------------------------------------------------------------
-- 6. captain_rider_referrals: no direct client writes, only through SECURITY DEFINER RPCs
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS captain_rider_referrals_delete_rider ON public.captain_rider_referrals;
DROP POLICY IF EXISTS rider_reads_and_deletes_own_referral ON public.captain_rider_referrals;
DROP POLICY IF EXISTS rider_reads_own_referral ON public.captain_rider_referrals;
REVOKE INSERT, UPDATE, DELETE ON public.captain_rider_referrals FROM anon, authenticated;
-- captain_rider_referrals_select (captain, rider or admin) is kept as is.

-- ---------------------------------------------------------------------------
-- 7. Favorites tables: replace the policies (not add next to them) with role + block checks
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS rider_manages_own_favorites ON public.rider_favorite_captains;
DROP POLICY IF EXISTS rider_favorite_captains_insert ON public.rider_favorite_captains;
DROP POLICY IF EXISTS rider_favorite_captains_delete ON public.rider_favorite_captains;
DROP POLICY IF EXISTS rider_favorite_captains_select ON public.rider_favorite_captains;

CREATE POLICY rider_favorite_captains_select
  ON public.rider_favorite_captains FOR SELECT TO authenticated
  USING (rider_id = (SELECT auth.uid()) OR captain_id = (SELECT auth.uid()) OR public.is_admin());

CREATE POLICY rider_favorite_captains_insert
  ON public.rider_favorite_captains FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR (
      rider_id = (SELECT auth.uid())
      AND EXISTS (
        SELECT 1 FROM public.profiles cp
        WHERE cp.id = captain_id
          AND upper(coalesce(cp.role::text, '')) IN ('CAPTAIN', 'DRIVER')
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.user_blocks ub
        WHERE (ub.blocker_id = rider_id AND ub.blocked_id = captain_id)
           OR (ub.blocker_id = captain_id AND ub.blocked_id = rider_id)
      )
    )
  );

CREATE POLICY rider_favorite_captains_delete
  ON public.rider_favorite_captains FOR DELETE TO authenticated
  USING (rider_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS captain_manages_own_favorite_riders ON public.captain_favorite_riders;
DROP POLICY IF EXISTS captain_favorite_riders_manage ON public.captain_favorite_riders;
DROP POLICY IF EXISTS captain_favorite_riders_delete ON public.captain_favorite_riders;
DROP POLICY IF EXISTS captain_favorite_riders_select ON public.captain_favorite_riders;

CREATE POLICY captain_favorite_riders_select
  ON public.captain_favorite_riders FOR SELECT TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR rider_id = (SELECT auth.uid()) OR public.is_admin());

CREATE POLICY captain_favorite_riders_insert
  ON public.captain_favorite_riders FOR INSERT TO authenticated
  WITH CHECK (
    public.is_admin()
    OR (
      captain_id = (SELECT auth.uid())
      AND EXISTS (
        SELECT 1 FROM public.profiles me
        WHERE me.id = captain_id
          AND upper(coalesce(me.role::text, '')) IN ('CAPTAIN', 'DRIVER')
      )
      AND EXISTS (
        SELECT 1 FROM public.profiles rp
        WHERE rp.id = rider_id
          AND upper(coalesce(rp.role::text, '')) = 'RIDER'
      )
      AND NOT EXISTS (
        SELECT 1 FROM public.user_blocks ub
        WHERE (ub.blocker_id = captain_id AND ub.blocked_id = rider_id)
           OR (ub.blocker_id = rider_id AND ub.blocked_id = captain_id)
      )
    )
  );

CREATE POLICY captain_favorite_riders_delete
  ON public.captain_favorite_riders FOR DELETE TO authenticated
  USING (captain_id = (SELECT auth.uid()) OR public.is_admin());

-- ---------------------------------------------------------------------------
-- 8. captain_ads: direct reads only for owner, admins, and riders who favorited the captain.
--    The app itself reads ads on the server with the service role (captain-ads-queries.ts).
-- ---------------------------------------------------------------------------
DROP POLICY IF EXISTS captain_ads_select_active_or_owner ON public.captain_ads;
DROP POLICY IF EXISTS captain_ads_select_owner_admin_or_favorited ON public.captain_ads;
REVOKE SELECT ON public.captain_ads FROM anon;

CREATE POLICY captain_ads_select_owner_admin_or_favorited
  ON public.captain_ads FOR SELECT TO authenticated
  USING (
    captain_id = (SELECT auth.uid())
    OR public.is_admin()
    OR (
      upper(coalesce(status, '')) = 'ACTIVE'
      AND EXISTS (
        SELECT 1 FROM public.rider_favorite_captains rfc
        WHERE rfc.rider_id = (SELECT auth.uid())
          AND rfc.captain_id = captain_ads.captain_id
      )
    )
  );

COMMIT;
