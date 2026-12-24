-- Admin access hardening. Applied live on 2026-12-22 with Karim's approval.
--
-- 1) rag_* (AI assistant chats) had RLS off while anon and authenticated held full
--    grants, so anyone with the public API key could read, change or delete them.
--    The AI service connects as postgres, the table owner, and is not affected.
-- 2) is_admin() is true for every admin, so an assistant admin could skip the sector
--    limits of the admin API by writing to these tables directly. The admin screens
--    write through the API with service_role, so direct writes stay with general admins.

BEGIN;

DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['rag_messages', 'rag_sessions', 'rag_upload_logs'] LOOP
    IF to_regclass('public.' || v_table) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated', v_table);
    END IF;
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.is_general_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce(public.is_admin(), false) AND EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND 'RANK_GENERAL_ADMIN' = ANY (coalesce(p.rank_audit_log, '{}'))
  );
$$;

REVOKE ALL ON FUNCTION public.is_general_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.is_general_admin() TO authenticated, service_role;

ALTER POLICY app_flags_manage_admin ON public.app_flags
  USING (public.is_general_admin()) WITH CHECK (public.is_general_admin());

ALTER POLICY ad_campaigns_manage_admin ON public.ad_campaigns
  USING (public.is_general_admin()) WITH CHECK (public.is_general_admin());

ALTER POLICY profiles_update_self_or_admin ON public.profiles
  USING (id = (SELECT auth.uid()) OR public.is_general_admin())
  WITH CHECK (id = (SELECT auth.uid()) OR public.is_general_admin());

ALTER POLICY captain_profiles_update_self_or_admin ON public.captain_profiles
  USING (id = (SELECT auth.uid()) OR public.is_general_admin())
  WITH CHECK (id = (SELECT auth.uid()) OR public.is_general_admin());

COMMIT;
