-- Favorites inserts were always refused: the INSERT policies look up the OTHER party in
-- public.profiles, and profiles RLS only lets a user read their own row.
-- The lookups move into SECURITY DEFINER functions. The rules themselves are unchanged.
-- Additive: no table, grant or data change.

CREATE OR REPLACE FUNCTION public.can_favorite_captain(p_rider_id uuid, p_captain_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_rider_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.profiles cp
      WHERE cp.id = p_captain_id
        AND upper(coalesce(cp.role::text, '')) IN ('CAPTAIN', 'DRIVER')
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.user_blocks ub
      WHERE (ub.blocker_id = p_rider_id AND ub.blocked_id = p_captain_id)
         OR (ub.blocker_id = p_captain_id AND ub.blocked_id = p_rider_id)
    );
$$;

CREATE OR REPLACE FUNCTION public.can_favorite_rider(p_captain_id uuid, p_rider_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT p_captain_id = auth.uid()
    AND EXISTS (
      SELECT 1 FROM public.profiles me
      WHERE me.id = p_captain_id
        AND upper(coalesce(me.role::text, '')) IN ('CAPTAIN', 'DRIVER')
    )
    AND EXISTS (
      SELECT 1 FROM public.profiles rp
      WHERE rp.id = p_rider_id
        AND upper(coalesce(rp.role::text, '')) = 'RIDER'
    )
    AND NOT EXISTS (
      SELECT 1 FROM public.user_blocks ub
      WHERE (ub.blocker_id = p_captain_id AND ub.blocked_id = p_rider_id)
         OR (ub.blocker_id = p_rider_id AND ub.blocked_id = p_captain_id)
    );
$$;

REVOKE ALL ON FUNCTION public.can_favorite_captain(uuid, uuid) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.can_favorite_rider(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_favorite_captain(uuid, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.can_favorite_rider(uuid, uuid) TO authenticated, service_role;

ALTER POLICY rider_favorite_captains_insert ON public.rider_favorite_captains
  WITH CHECK (public.is_admin() OR public.can_favorite_captain(rider_id, captain_id));

ALTER POLICY captain_favorite_riders_insert ON public.captain_favorite_riders
  WITH CHECK (public.is_admin() OR public.can_favorite_rider(captain_id, rider_id));
