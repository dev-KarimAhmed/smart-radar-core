-- Security Hardening (F-030): Prevent client-side privilege escalation by locking
-- authoritative role, status, rank, and admin permission columns in public.profiles
-- and verification_status in public.captain_profiles from non-service_role updates.

CREATE OR REPLACE FUNCTION public.protect_profiles_privileged_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_db_role text := coalesce(current_user, '');
BEGIN
  IF v_jwt_role = 'service_role' OR v_db_role IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF NEW.role IS DISTINCT FROM OLD.role THEN
    RAISE EXCEPTION 'forbidden_privileged_column_modification: role';
  END IF;
  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'forbidden_privileged_column_modification: status';
  END IF;
  IF NEW.allowed_sectors IS DISTINCT FROM OLD.allowed_sectors THEN
    RAISE EXCEPTION 'forbidden_privileged_column_modification: allowed_sectors';
  END IF;
  IF NEW.rank_audit_log IS DISTINCT FROM OLD.rank_audit_log THEN
    RAISE EXCEPTION 'forbidden_privileged_column_modification: rank_audit_log';
  END IF;
  IF NEW.serial_id IS DISTINCT FROM OLD.serial_id THEN
    RAISE EXCEPTION 'forbidden_privileged_column_modification: serial_id';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_profiles_privileged_columns ON public.profiles;
CREATE TRIGGER trg_protect_profiles_privileged_columns
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_profiles_privileged_columns();

CREATE OR REPLACE FUNCTION public.protect_captain_profiles_verification()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_jwt_role text := coalesce(current_setting('request.jwt.claim.role', true), '');
  v_db_role text := coalesce(current_user, '');
BEGIN
  IF v_jwt_role = 'service_role' OR v_db_role IN ('postgres', 'supabase_admin', 'service_role') THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    NEW.verification_status := 'PENDING';
  ELSIF TG_OP = 'UPDATE' AND NEW.verification_status IS DISTINCT FROM OLD.verification_status THEN
    RAISE EXCEPTION 'forbidden_privileged_column_modification: verification_status';
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_captain_profiles_verification ON public.captain_profiles;
CREATE TRIGGER trg_protect_captain_profiles_verification
  BEFORE INSERT OR UPDATE ON public.captain_profiles
  FOR EACH ROW
  EXECUTE FUNCTION public.protect_captain_profiles_verification();
