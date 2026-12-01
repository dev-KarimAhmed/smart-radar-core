-- Migration: 20261130020000_referral_allow_captains.sql
-- Description: Allow both Captains and Riders to register/claim via a Captain's referral link.
-- Preserves mutual passenger favorites for Riders only, keeps notifications PII-free,
-- and exposes referred_role in get_captain_referred_riders().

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

  -- 1. Find the referring captain by serial_id OR uuid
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

  -- 2. Cannot refer oneself
  IF v_captain.id = v_caller_id THEN
    RETURN jsonb_build_object('success', false, 'error', 'cannot_refer_self');
  END IF;

  -- 3. Check existing referral for this user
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

  -- 4. Link user (Rider OR Captain) with referring captain
  INSERT INTO public.captain_rider_referrals (captain_id, rider_id, created_at)
  VALUES (v_captain.id, v_caller_id, now());

  -- 5. Mutual favorites apply only when the referred account is a RIDER
  IF v_caller_role = 'RIDER' THEN
    INSERT INTO public.rider_favorite_captains (rider_id, captain_id, created_at)
    VALUES (v_caller_id, v_captain.id, now())
    ON CONFLICT (rider_id, captain_id) DO NOTHING;

    INSERT INTO public.captain_favorite_riders (captain_id, rider_id, created_at)
    VALUES (v_captain.id, v_caller_id, now())
    ON CONFLICT (captain_id, rider_id) DO NOTHING;
  END IF;

  -- 6. Privacy-safe notification to referring captain (never exposes PII)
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

COMMIT;
