-- Privacy-safe referral notification: never include the referred user's name or personal details.
CREATE OR REPLACE FUNCTION public.notify_captain_on_new_referral()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_title_ar text := 'انضمام شخص جديد عبر رابط الإحالة 🎉';
  v_title_en text := 'New User Joined via Referral Link 🎉';
  v_desc_ar text := 'لقد انضم شخص جديد إلى المنصة عبر رابط الإحالة الخاص بك بنجاح.';
  v_desc_en text := 'A new person has joined the platform through your referral link.';
  v_payload text;
BEGIN
  v_payload := v_desc_ar || E'\n\n<!--i18n:' || json_build_object(
    'title_ar', v_title_ar,
    'body_ar', v_desc_ar,
    'title_en', v_title_en,
    'body_en', v_desc_en
  )::text || '-->';

  INSERT INTO public.user_notifications (
    id,
    user_id,
    title,
    description,
    type,
    is_read,
    created_at
  )
  VALUES (
    'notif_ref_' || NEW.captain_id::text || '_' || NEW.rider_id::text,
    NEW.captain_id,
    v_title_ar,
    v_payload,
    'referral',
    false,
    now()
  )
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;
