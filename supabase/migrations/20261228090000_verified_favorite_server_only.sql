-- "Verified" favourites feed the captain rank, so only the server may decide them.
-- 1) A signed-in user could send is_trip_verified = true with no trip at all.
-- 2) A heart added after the trip was over stayed unverified until another trip.

REVOKE INSERT, UPDATE ON public.rider_favorite_captains FROM anon, authenticated;
GRANT INSERT (rider_id, captain_id, created_at, source)
  ON public.rider_favorite_captains TO authenticated;

CREATE OR REPLACE FUNCTION public.fn_verify_favorite_from_past_trip()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF coalesce(NEW.is_trip_verified, false) IS NOT TRUE AND EXISTS (
    SELECT 1 FROM public.ride_requests rr
    WHERE rr.rider_id = NEW.rider_id
      AND rr.accepted_captain_id = NEW.captain_id
      AND upper(coalesce(rr.status::text, '')) IN
        ('STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE')
  ) THEN
    NEW.is_trip_verified := true;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.fn_verify_favorite_from_past_trip() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_verify_favorite_from_past_trip ON public.rider_favorite_captains;
CREATE TRIGGER trg_verify_favorite_from_past_trip
  BEFORE INSERT ON public.rider_favorite_captains
  FOR EACH ROW EXECUTE FUNCTION public.fn_verify_favorite_from_past_trip();
