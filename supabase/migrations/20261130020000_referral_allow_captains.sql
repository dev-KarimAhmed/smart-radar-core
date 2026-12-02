-- Migration: 20261130020000_referral_allow_captains.sql
-- Description:
-- 1. Allow both Captains and Riders to register/claim via a Captain's referral link.
-- 2. Preserve mutual passenger favorites for Riders only, keep notifications PII-free.
-- 3. Preserve inactivity metrics (is_active, days_inactive, last_interacted_at) + referred_role in get_captain_referred_riders() without read-time write side-effects.
-- 4. Track referred Captain activity on completed trips (accepted_captain_id).
-- 5. Restrict inactivity/simulation RPCs strictly to service_role and harden RLS against direct client tampering.

BEGIN;

CREATE OR REPLACE FUNCTION public.claim_captain_referral(p_captain_ref text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_role text := '';
  v_captain RECORD;
  v_existing_captain_id uuid;
  v_existing_captain_name text;
  v_existing_captain_serial text;
  v_clean_ref text := trim(coalesce(p_captain_ref, ''));
  v_title_ar text;
  v_title_en text;
  v_desc_ar text;
  v_desc_en text;
  v_payload text;
BEGIN
  IF v_caller_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;

  IF v_clean_ref = '' THEN
    RETURN jsonb_build_object('success', false, 'error', 'missing_referral_ref');
  END IF;

  SELECT upper(coalesce(role::text, ''))
  INTO v_caller_role
  FROM public.profiles
  WHERE id = v_caller_id;

  SELECT id, full_name, phone, serial_id, role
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
      IF v_caller_role = 'RIDER' THEN
        INSERT INTO public.rider_favorite_captains (rider_id, captain_id, created_at)
        VALUES (v_caller_id, v_captain.id, now())
        ON CONFLICT (rider_id, captain_id) DO NOTHING;

        INSERT INTO public.captain_favorite_riders (captain_id, rider_id, created_at)
        VALUES (v_captain.id, v_caller_id, now())
        ON CONFLICT (captain_id, rider_id) DO NOTHING;
      END IF;

      RETURN jsonb_build_object(
        'success', true,
        'status', 'already_linked_to_this_captain',
        'captain_id', v_captain.id,
        'captain_name', v_captain.full_name,
        'captain_serial', v_captain.serial_id,
        'captain_phone', v_captain.phone
      );
    ELSE
      RETURN jsonb_build_object(
        'success', false,
        'error', 'already_linked_to_other_captain',
        'existing_captain_id', v_existing_captain_id,
        'existing_captain_name', v_existing_captain_name,
        'existing_captain_serial', v_existing_captain_serial
      );
    END IF;
  END IF;

  INSERT INTO public.captain_rider_referrals (captain_id, rider_id, created_at)
  VALUES (v_captain.id, v_caller_id, now());

  IF v_caller_role = 'RIDER' THEN
    INSERT INTO public.rider_favorite_captains (rider_id, captain_id, created_at)
    VALUES (v_caller_id, v_captain.id, now())
    ON CONFLICT (rider_id, captain_id) DO NOTHING;

    INSERT INTO public.captain_favorite_riders (captain_id, rider_id, created_at)
    VALUES (v_captain.id, v_caller_id, now())
    ON CONFLICT (captain_id, rider_id) DO NOTHING;
  END IF;

  IF v_caller_role IN ('CAPTAIN', 'DRIVER') THEN
    v_title_ar := 'انضمام كابتن جديد عبر رابط الإحالة 🎉';
    v_title_en := 'New Captain Joined via Referral Link 🎉';
    v_desc_ar := 'انضم كابتن جديد إلى المنصة عبر رابط الإحالة الخاص بك بنجاح.';
    v_desc_en := 'A new captain has joined the platform through your referral link.';
  ELSE
    v_title_ar := 'انضمام شخص جديد عبر رابط الإحالة 🎉';
    v_title_en := 'New User Joined via Referral Link 🎉';
    v_desc_ar := 'لقد انضم شخص جديد إلى المنصة عبر رابط الإحالة الخاص بك بنجاح.';
    v_desc_en := 'A new person has joined the platform through your referral link.';
  END IF;

  v_payload := v_desc_ar || E'\n\n<!--i18n:' || json_build_object(
    'title_ar', v_title_ar,
    'body_ar', v_desc_ar,
    'title_en', v_title_en,
    'body_en', v_desc_en
  )::text || '-->';

  INSERT INTO public.user_notifications (
    id, user_id, title, description, type, is_read, created_at
  )
  VALUES (
    'notif_ref_' || v_captain.id::text || '_' || v_caller_id::text,
    v_captain.id,
    v_title_ar,
    v_payload,
    'referral',
    false,
    now()
  )
  ON CONFLICT (id) DO UPDATE
  SET description = EXCLUDED.description,
      title = EXCLUDED.title;

  RETURN jsonb_build_object(
    'success', true,
    'status', 'newly_linked',
    'captain_id', v_captain.id,
    'captain_name', v_captain.full_name,
    'captain_serial', v_captain.serial_id,
    'captain_phone', v_captain.phone
  );
END;
$$;

GRANT EXECUTE ON FUNCTION public.claim_captain_referral(text) TO authenticated;

-- Pure read RPC: includes referred_role + inactivity status without write side-effects
CREATE OR REPLACE FUNCTION public.get_captain_referred_riders()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
        'rider_name', p.full_name,
        'rider_phone', p.phone,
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
$$;

GRANT EXECUTE ON FUNCTION public.get_captain_referred_riders() TO authenticated;

-- Track activity for BOTH referred riders (new request) and referred captains (completed trip)
CREATE OR REPLACE FUNCTION public.trg_record_rider_trip_activity()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.rider_id IS NOT NULL THEN
    UPDATE public.captain_rider_referrals
    SET last_interacted_at = now()
    WHERE rider_id = NEW.rider_id;
  ELSIF TG_OP = 'UPDATE'
        AND NEW.accepted_captain_id IS NOT NULL
        AND upper(coalesce(NEW.status::text, '')) = 'COMPLETED'
        AND upper(coalesce(OLD.status::text, '')) IS DISTINCT FROM 'COMPLETED' THEN
    UPDATE public.captain_rider_referrals
    SET last_interacted_at = now()
    WHERE rider_id = NEW.accepted_captain_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_update_referral_activity_on_ride ON public.ride_requests;
CREATE TRIGGER trg_update_referral_activity_on_ride
AFTER INSERT OR UPDATE OF status ON public.ride_requests
FOR EACH ROW
EXECUTE FUNCTION public.trg_record_rider_trip_activity();

-- PII-free inactivity notifications & service_role-only restriction
CREATE OR REPLACE FUNCTION public.check_captain_inactive_riders(p_captain_id uuid DEFAULT auth.uid())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_target_captain uuid := coalesce(p_captain_id, auth.uid());
  v_record RECORD;
  v_notif_count integer := 0;
  v_title_ar text := 'تنبيه انقطاع مستخدم مسجل برابطك ⚠️';
  v_title_en text := 'Referred User Inactivity Alert ⚠️';
  v_desc_ar text;
  v_desc_en text;
  v_payload text;
  v_notif_id text;
  v_days_inactive integer;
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
    v_days_inactive := v_record.days_inactive;
    v_desc_ar := 'أحد المستخدمين المنضمين عبر رابط إحالتك غير متفاعل منذ ' || v_days_inactive::text || ' يوماً. شجع مستخدميك على الاستمرار بالتفاعل عبر المنصة.';
    v_desc_en := 'A user who joined via your referral link has been inactive for ' || v_days_inactive::text || ' days.';
    v_payload := v_desc_ar || E'\n\n<!--i18n:' || json_build_object(
      'title_ar', v_title_ar,
      'body_ar', v_desc_ar,
      'title_en', v_title_en,
      'body_en', v_desc_en
    )::text || '-->';

    v_notif_id := 'notif_inact_' || v_record.captain_id::text || '_' || v_record.rider_id::text || '_' || to_char(now(), 'YYYYMMDD');

    INSERT INTO public.user_notifications (
      id, user_id, title, description, type, is_read, created_at
    )
    VALUES (
      v_notif_id, v_record.captain_id, v_title_ar, v_payload, 'referral_inactivity', false, now()
    )
    ON CONFLICT (id) DO UPDATE
    SET description = EXCLUDED.description,
        created_at = now(),
        is_read = false;

    UPDATE public.captain_rider_referrals
    SET last_inactivity_notified_at = now()
    WHERE id = v_record.referral_id;

    v_notif_count := v_notif_count + 1;
  END LOOP;

  RETURN jsonb_build_object(
    'success', true,
    'captain_id', v_target_captain,
    'notifications_dispatched', v_notif_count
  );
END;
$$;

-- Restrict inactivity and simulation RPCs strictly to service_role
REVOKE ALL ON FUNCTION public.check_captain_inactive_riders(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_captain_inactive_riders(uuid) TO service_role;

REVOKE ALL ON FUNCTION public.check_and_notify_inactive_referred_riders() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.check_and_notify_inactive_referred_riders() TO service_role;

REVOKE ALL ON FUNCTION public.simulate_referral_inactivity(uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.simulate_referral_inactivity(uuid, integer) TO service_role;

-- Harden RLS: lock direct writes on captain_rider_referrals (must go through SECURITY DEFINER RPCs)
DROP POLICY IF EXISTS rider_reads_and_deletes_own_referral ON public.captain_rider_referrals;
DROP POLICY IF EXISTS rider_reads_own_referral ON public.captain_rider_referrals;
CREATE POLICY rider_reads_own_referral
  ON public.captain_rider_referrals
  FOR SELECT
  TO authenticated
  USING (rider_id = auth.uid());

REVOKE INSERT, UPDATE, DELETE ON public.captain_rider_referrals FROM anon, authenticated;

-- Harden RLS on favorites tables with role & block verification
DROP POLICY IF EXISTS rider_manages_own_favorites ON public.rider_favorite_captains;
CREATE POLICY rider_manages_own_favorites
  ON public.rider_favorite_captains
  FOR ALL
  TO authenticated
  USING (rider_id = auth.uid())
  WITH CHECK (
    rider_id = auth.uid()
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
  );

DROP POLICY IF EXISTS captain_manages_own_favorite_riders ON public.captain_favorite_riders;
CREATE POLICY captain_manages_own_favorite_riders
  ON public.captain_favorite_riders
  FOR ALL
  TO authenticated
  USING (captain_id = auth.uid())
  WITH CHECK (
    captain_id = auth.uid()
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
  );

COMMIT;
