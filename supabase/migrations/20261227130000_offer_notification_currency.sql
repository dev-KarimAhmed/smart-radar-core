-- The "new offer" notification always said Egyptian pounds. It now uses the currency of the trip's country.
CREATE OR REPLACE FUNCTION public.notify_rider_on_new_offer()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_rider_id uuid;
  v_captain_name text;
  v_fare numeric;
  v_eta integer;
  v_title_ar text;
  v_desc_ar text;
  v_title_en text;
  v_desc_en text;
  v_payload text;
  v_currency_ar text;
  v_currency_en text;
BEGIN
  -- Get rider_id from ride_requests
  SELECT rr.rider_id, c.currency_ar, c.currency_en
  INTO v_rider_id, v_currency_ar, v_currency_en
  FROM public.ride_requests rr
  LEFT JOIN public.profiles p ON p.id = rr.rider_id
  LEFT JOIN public.countries c ON c.id = coalesce(rr.country_id, p.country_id)
  WHERE rr.id = NEW.request_id;

  IF v_rider_id IS NOT NULL THEN
    -- Get captain's name from profiles
    SELECT coalesce(full_name, 'كابتن') INTO v_captain_name
    FROM public.profiles
    WHERE id = NEW.captain_id;

    v_fare := coalesce(NEW.offer_price, NEW.offered_fare, 0);
    v_eta := coalesce(NEW.eta_minutes, 5);

    v_title_ar := 'عرض كابتن جديد 🚗';
    v_desc_ar := 'وصلك عرض بقيمة ' || v_fare || coalesce(' ' || v_currency_ar, '') || ' من الكابتن ' || coalesce(v_captain_name, 'كابتن') || ' (وصول خلال ' || v_eta || ' د)';
    v_title_en := 'New Captain Offer 🚗';
    v_desc_en := 'You received an offer of ' || v_fare || coalesce(' ' || v_currency_en, '') || ' from Captain ' || coalesce(v_captain_name, 'Captain') || ' (arrival in ' || v_eta || ' min)';

    v_payload := v_desc_ar || E'\n\n<!--i18n:' || json_build_object(
      'title_ar', v_title_ar,
      'body_ar', v_desc_ar,
      'title_en', v_title_en,
      'body_en', v_desc_en
    )::text || '-->';

    -- Insert notification for rider
    INSERT INTO public.user_notifications (
      id,
      user_id,
      title,
      description,
      type,
      is_read,
      created_at
    ) VALUES (
      'notif_offer_' || NEW.id::text,
      v_rider_id,
      v_title_ar,
      v_payload,
      'offer',
      false,
      coalesce(NEW.created_at, now())
    )
    ON CONFLICT (id) DO UPDATE SET
      title = EXCLUDED.title,
      description = EXCLUDED.description;
  END IF;

  RETURN NEW;
END;
$function$;
