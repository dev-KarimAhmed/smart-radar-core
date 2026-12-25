-- Throwaway database only. Run from the repo root on an empty database:
--   psql -v ON_ERROR_STOP=1 -d fav -f supabase/tests/favorites-insert/10_favorites.test.sql
-- Every NOTICE must start with "OK:".
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon; END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN CREATE ROLE service_role; END IF;
END $$;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('test.uid', true), '')::uuid $$;
CREATE FUNCTION public.is_admin() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT false $$;
CREATE TABLE public.profiles (id uuid PRIMARY KEY, role text);
CREATE TABLE public.user_blocks (blocker_id uuid, blocked_id uuid);
CREATE TABLE public.rider_favorite_captains (rider_id uuid, captain_id uuid, PRIMARY KEY (rider_id, captain_id));
CREATE TABLE public.captain_favorite_riders (captain_id uuid, rider_id uuid, PRIMARY KEY (captain_id, rider_id));
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rider_favorite_captains ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.captain_favorite_riders ENABLE ROW LEVEL SECURITY;
CREATE POLICY own ON public.profiles FOR SELECT TO authenticated USING (id = auth.uid());
CREATE POLICY own ON public.user_blocks FOR SELECT TO authenticated USING (blocker_id = auth.uid());
CREATE POLICY s ON public.rider_favorite_captains FOR SELECT TO authenticated USING (rider_id = auth.uid());
CREATE POLICY s ON public.captain_favorite_riders FOR SELECT TO authenticated USING (captain_id = auth.uid());
CREATE POLICY rider_favorite_captains_insert ON public.rider_favorite_captains FOR INSERT TO authenticated
  WITH CHECK (rider_id = auth.uid() AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = captain_id AND p.role = 'CAPTAIN'));
CREATE POLICY captain_favorite_riders_insert ON public.captain_favorite_riders FOR INSERT TO authenticated
  WITH CHECK (captain_id = auth.uid() AND EXISTS (SELECT 1 FROM public.profiles p WHERE p.id = rider_id AND p.role = 'RIDER'));
GRANT USAGE ON SCHEMA auth, public TO authenticated;
GRANT SELECT ON public.profiles, public.user_blocks TO authenticated;
GRANT SELECT, INSERT ON public.rider_favorite_captains, public.captain_favorite_riders TO authenticated;

\ir ../../migrations/20261222090000_favorites_insert_policy_fix.sql

INSERT INTO public.profiles VALUES
  ('00000000-0000-0000-0000-000000000001','RIDER'),
  ('00000000-0000-0000-0000-000000000002','CAPTAIN'),
  ('00000000-0000-0000-0000-000000000003','CAPTAIN'),
  ('00000000-0000-0000-0000-000000000004','RIDER');
-- captain 3 blocked rider 1: the rider cannot see that row, the check still must.
INSERT INTO public.user_blocks VALUES ('00000000-0000-0000-0000-000000000003','00000000-0000-0000-0000-000000000001');

CREATE FUNCTION public.try(p_uid int, p_sql text, p_allowed boolean, p_name text) RETURNS void LANGUAGE plpgsql AS $$
DECLARE ok boolean := true;
BEGIN
  PERFORM set_config('test.uid', '00000000-0000-0000-0000-00000000000' || p_uid, true);
  SET LOCAL ROLE authenticated;
  BEGIN EXECUTE p_sql; EXCEPTION WHEN insufficient_privilege THEN ok := false; END;
  RESET ROLE;
  RAISE NOTICE '%: %', CASE WHEN ok = p_allowed THEN 'OK' ELSE 'FAIL' END, p_name;
END $$;

\set R '''00000000-0000-0000-0000-000000000001'''
SELECT public.try(1, $q$INSERT INTO public.rider_favorite_captains VALUES ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002') ON CONFLICT (rider_id,captain_id) DO NOTHING$q$, true, 'rider adds captain');
SELECT public.try(1, $q$INSERT INTO public.rider_favorite_captains VALUES ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002') ON CONFLICT (rider_id,captain_id) DO NOTHING$q$, true, 'adding twice is harmless');
SELECT public.try(1, $q$INSERT INTO public.rider_favorite_captains VALUES ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000003')$q$, false, 'blocked pair refused');
SELECT public.try(1, $q$INSERT INTO public.rider_favorite_captains VALUES ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000004')$q$, false, 'a rider is not a captain');
SELECT public.try(4, $q$INSERT INTO public.rider_favorite_captains VALUES ('00000000-0000-0000-0000-000000000001','00000000-0000-0000-0000-000000000002')$q$, false, 'cannot write another rider''s list');
SELECT public.try(2, $q$INSERT INTO public.captain_favorite_riders VALUES ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000001') ON CONFLICT (captain_id,rider_id) DO NOTHING$q$, true, 'captain adds rider');
SELECT public.try(2, $q$INSERT INTO public.captain_favorite_riders VALUES ('00000000-0000-0000-0000-000000000002','00000000-0000-0000-0000-000000000003')$q$, false, 'captain cannot add a captain');
