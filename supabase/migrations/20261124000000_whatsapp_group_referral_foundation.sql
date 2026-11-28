-- =============================================================================
-- Migration: 20261124000000_whatsapp_group_referral_foundation.sql
-- Stage: CMD-STAGE-01 (Foundation DB Schema, RLS & Free Membership RPCs)
-- Reference: WhatsApp Group Special Referral Link Sovereign Law (Art. 1-47)
-- Strict Scope: Isolated non-financial membership, counter & completed-trip
--   dedup schema only. Zero edits to individual referrals, wallets,
--   delegates, favorites, captain ranks, or 72h purge logic.
-- =============================================================================

BEGIN;

DO $$
BEGIN
  IF to_regprocedure('public.is_admin()') IS NULL THEN
    CREATE FUNCTION public.is_admin() RETURNS boolean
    LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
      SELECT CASE WHEN auth.uid() IS NULL THEN false ELSE EXISTS (
        SELECT 1 FROM public.profiles p
        WHERE p.id = auth.uid()
          AND upper(coalesce(p.role::text, '')) = 'ADMIN'
          AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
      ) END;
    $fn$;
    REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
    GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated, service_role;
  END IF;
END $$;

-- 1. WhatsApp group special links table (non-financial, no admin/badge role)
CREATE TABLE IF NOT EXISTS public.whatsapp_group_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_code text NOT NULL UNIQUE,
  group_name text NOT NULL,
  leader_captain_id uuid NOT NULL REFERENCES public.profiles (id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'INACTIVE')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_whatsapp_group_code_format CHECK (char_length(trim(group_code)) BETWEEN 4 AND 64 AND group_code = trim(group_code)),
  CONSTRAINT chk_whatsapp_group_name_format CHECK (char_length(trim(group_name)) BETWEEN 2 AND 120)
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_group_links_leader_status ON public.whatsapp_group_links (leader_captain_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS idx_whatsapp_group_links_code_lower ON public.whatsapp_group_links (lower(group_code));

-- 2. Single active membership per user (free join, explicit switch, instant leave)
CREATE TABLE IF NOT EXISTS public.whatsapp_group_memberships (
  user_id uuid PRIMARY KEY REFERENCES public.profiles (id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.whatsapp_group_links (id) ON DELETE RESTRICT,
  user_role text NOT NULL CHECK (user_role IN ('CAPTAIN', 'RIDER')),
  joined_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
COMMENT ON COLUMN public.whatsapp_group_memberships.user_role IS
  'Neutral descriptive classification normalized from profiles.role (CAPTAIN/DRIVER -> CAPTAIN, RIDER -> RIDER). Confers zero privileges and never mutates profiles.role.';
CREATE INDEX IF NOT EXISTS idx_whatsapp_group_memberships_group ON public.whatsapp_group_memberships (group_id, joined_at DESC);

-- 3. Non-financial cumulative operational time counter (immune to 72h purge)
CREATE TABLE IF NOT EXISTS public.whatsapp_group_time_counters (
  group_id uuid PRIMARY KEY REFERENCES public.whatsapp_group_links (id) ON DELETE RESTRICT,
  total_qualified_seconds bigint NOT NULL DEFAULT 0 CHECK (total_qualified_seconds >= 0),
  qualified_trips_count integer NOT NULL DEFAULT 0 CHECK (qualified_trips_count >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Completed-trip deduplication ledger (isolated from ride_requests cascade)
CREATE TABLE IF NOT EXISTS public.whatsapp_group_trip_dedup (
  trip_id uuid PRIMARY KEY,
  group_id uuid NOT NULL REFERENCES public.whatsapp_group_links (id) ON DELETE RESTRICT,
  captain_id uuid NOT NULL,
  rider_id uuid NOT NULL,
  qualified_seconds integer NOT NULL CHECK (qualified_seconds >= 0),
  completed_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_whatsapp_group_trip_dedup_group_completed ON public.whatsapp_group_trip_dedup (group_id, completed_at DESC);

-- 4b. Integrity triggers: validate active leader captain & auto-init counter row
CREATE OR REPLACE FUNCTION public.validate_whatsapp_group_link_leader() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_role text; v_status text; v_audit_log text[];
BEGIN
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), rank_audit_log
  INTO v_role, v_status, v_audit_log FROM public.profiles WHERE id = NEW.leader_captain_id;
  IF v_role IS NULL OR v_role NOT IN ('CAPTAIN', 'DRIVER') THEN
    RAISE EXCEPTION 'leader_captain_id must reference a CAPTAIN/DRIVER profile';
  END IF;
  IF v_status IN ('BANNED', 'SUSPENDED') OR 'ACCOUNT_SUSPENDED' = ANY(coalesce(v_audit_log, '{}'::text[])) THEN
    RAISE EXCEPTION 'leader_captain_id must reference an active non-restricted profile';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.init_whatsapp_group_time_counter() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
BEGIN
  INSERT INTO public.whatsapp_group_time_counters (group_id, total_qualified_seconds, qualified_trips_count, updated_at)
  VALUES (NEW.id, 0, 0, now()) ON CONFLICT (group_id) DO NOTHING;
  INSERT INTO public.whatsapp_group_memberships (user_id, group_id, user_role, joined_at, updated_at)
  VALUES (NEW.leader_captain_id, NEW.id, 'CAPTAIN', now(), now()) ON CONFLICT (user_id) DO NOTHING;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_whatsapp_group_link_leader() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.validate_whatsapp_group_link_leader() TO service_role;
REVOKE ALL ON FUNCTION public.init_whatsapp_group_time_counter() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.init_whatsapp_group_time_counter() TO service_role;

DROP TRIGGER IF EXISTS trg_validate_whatsapp_group_link_leader ON public.whatsapp_group_links;
CREATE TRIGGER trg_validate_whatsapp_group_link_leader
  BEFORE INSERT OR UPDATE OF leader_captain_id ON public.whatsapp_group_links
  FOR EACH ROW EXECUTE FUNCTION public.validate_whatsapp_group_link_leader();

DROP TRIGGER IF EXISTS trg_init_whatsapp_group_time_counter ON public.whatsapp_group_links;
CREATE TRIGGER trg_init_whatsapp_group_time_counter
  AFTER INSERT ON public.whatsapp_group_links
  FOR EACH ROW EXECUTE FUNCTION public.init_whatsapp_group_time_counter();

-- 5. Strict Row-Level Security & Least-Privilege Grants (writes via service_role only)
ALTER TABLE public.whatsapp_group_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_group_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_group_time_counters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.whatsapp_group_trip_dedup ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.whatsapp_group_links FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_group_memberships FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_group_time_counters FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.whatsapp_group_trip_dedup FROM PUBLIC, anon, authenticated;

GRANT SELECT ON TABLE public.whatsapp_group_links TO authenticated;
GRANT SELECT, DELETE ON TABLE public.whatsapp_group_memberships TO authenticated;
GRANT SELECT ON TABLE public.whatsapp_group_time_counters TO authenticated;
GRANT SELECT ON TABLE public.whatsapp_group_trip_dedup TO authenticated;

GRANT ALL ON TABLE public.whatsapp_group_links TO service_role;
GRANT ALL ON TABLE public.whatsapp_group_memberships TO service_role;
GRANT ALL ON TABLE public.whatsapp_group_time_counters TO service_role;
GRANT ALL ON TABLE public.whatsapp_group_trip_dedup TO service_role;

DROP POLICY IF EXISTS wgl_select_active_leader_admin ON public.whatsapp_group_links;
CREATE POLICY wgl_select_active_leader_admin ON public.whatsapp_group_links FOR SELECT TO authenticated
  USING (
    leader_captain_id = (SELECT auth.uid())
    OR public.is_admin()
    OR EXISTS (
      SELECT 1 FROM public.whatsapp_group_memberships m
      WHERE m.group_id = whatsapp_group_links.id AND m.user_id = (SELECT auth.uid())
    )
  );

DROP POLICY IF EXISTS wgm_select_own_or_admin ON public.whatsapp_group_memberships;
CREATE POLICY wgm_select_own_or_admin ON public.whatsapp_group_memberships FOR SELECT TO authenticated
  USING (user_id = (SELECT auth.uid()) OR public.is_admin());

DROP POLICY IF EXISTS wgm_delete_own ON public.whatsapp_group_memberships;
CREATE POLICY wgm_delete_own ON public.whatsapp_group_memberships FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS wgtc_select_leader_or_admin ON public.whatsapp_group_time_counters;
CREATE POLICY wgtc_select_leader_or_admin ON public.whatsapp_group_time_counters FOR SELECT TO authenticated
  USING (public.is_admin() OR EXISTS (
    SELECT 1 FROM public.whatsapp_group_links g
    WHERE g.id = whatsapp_group_time_counters.group_id AND g.leader_captain_id = (SELECT auth.uid())
  ));

DROP POLICY IF EXISTS wgtd_select_admin_only ON public.whatsapp_group_trip_dedup;
CREATE POLICY wgtd_select_admin_only ON public.whatsapp_group_trip_dedup FOR SELECT TO authenticated
  USING (public.is_admin());

-- 6. Server-authoritative membership RPCs (free join, anti-auto-switch, instant leave)
CREATE OR REPLACE FUNCTION public.join_whatsapp_group_by_code(p_group_code text) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean_code text := lower(trim(coalesce(p_group_code, '')));
  v_profile_role text; v_profile_status text; v_audit_log text[]; v_member_role text;
  v_target record; v_current record;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'status', 'AUTHENTICATION_REQUIRED'); END IF;
  IF v_clean_code = '' THEN RETURN jsonb_build_object('success', false, 'status', 'MISSING_GROUP_CODE'); END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), rank_audit_log
  INTO v_profile_role, v_profile_status, v_audit_log FROM public.profiles WHERE id = v_uid;

  IF v_profile_role IS NULL THEN RETURN jsonb_build_object('success', false, 'status', 'PROFILE_NOT_FOUND'); END IF;
  IF v_profile_status IN ('BANNED', 'SUSPENDED') OR 'ACCOUNT_SUSPENDED' = ANY(coalesce(v_audit_log, '{}'::text[])) THEN RETURN jsonb_build_object('success', false, 'status', 'ACCOUNT_RESTRICTED'); END IF;
  IF v_profile_role IN ('CAPTAIN', 'DRIVER') THEN v_member_role := 'CAPTAIN';
  ELSIF v_profile_role = 'RIDER' THEN v_member_role := 'RIDER';
  ELSE RETURN jsonb_build_object('success', false, 'status', 'INELIGIBLE_ACCOUNT_ROLE');
  END IF;

  SELECT id, group_code, group_name INTO v_target
  FROM public.whatsapp_group_links WHERE lower(group_code) = v_clean_code AND status = 'ACTIVE' LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'status', 'GROUP_NOT_FOUND'); END IF;

  PERFORM pg_advisory_xact_lock(hashtext('wg_member:' || v_uid::text));

  SELECT m.group_id, g.group_code, g.group_name, m.joined_at INTO v_current
  FROM public.whatsapp_group_memberships m
  JOIN public.whatsapp_group_links g ON g.id = m.group_id
  WHERE m.user_id = v_uid FOR UPDATE OF m;

  IF NOT FOUND THEN
    INSERT INTO public.whatsapp_group_memberships (user_id, group_id, user_role, joined_at, updated_at)
    VALUES (v_uid, v_target.id, v_member_role, now(), now());
    RETURN jsonb_build_object('success', true, 'status', 'JOINED', 'group_id', v_target.id,
      'group_code', v_target.group_code, 'group_name', v_target.group_name, 'user_role', v_member_role);
  END IF;

  IF v_current.group_id = v_target.id THEN
    RETURN jsonb_build_object('success', true, 'status', 'ALREADY_MEMBER', 'group_id', v_target.id,
      'group_code', v_target.group_code, 'group_name', v_target.group_name, 'user_role', v_member_role);
  END IF;

  RETURN jsonb_build_object(
    'success', false, 'status', 'SWITCH_CONFIRMATION_REQUIRED',
    'current_group_id', v_current.group_id, 'current_group_code', v_current.group_code,
    'current_group_name', v_current.group_name, 'target_group_id', v_target.id,
    'target_group_code', v_target.group_code, 'target_group_name', v_target.group_name
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.confirm_whatsapp_group_switch(p_target_group_code text, p_confirm boolean) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_clean_code text := lower(trim(coalesce(p_target_group_code, '')));
  v_profile_role text; v_profile_status text; v_audit_log text[]; v_member_role text;
  v_target record; v_previous_group_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'status', 'AUTHENTICATION_REQUIRED'); END IF;
  IF p_confirm IS NOT TRUE THEN RETURN jsonb_build_object('success', true, 'status', 'KEPT_CURRENT_GROUP'); END IF;
  IF v_clean_code = '' THEN RETURN jsonb_build_object('success', false, 'status', 'MISSING_GROUP_CODE'); END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), rank_audit_log
  INTO v_profile_role, v_profile_status, v_audit_log FROM public.profiles WHERE id = v_uid;

  IF v_profile_role IS NULL OR v_profile_status IN ('BANNED', 'SUSPENDED') OR 'ACCOUNT_SUSPENDED' = ANY(coalesce(v_audit_log, '{}'::text[])) THEN
    RETURN jsonb_build_object('success', false, 'status', 'ACCOUNT_RESTRICTED');
  END IF;
  IF v_profile_role IN ('CAPTAIN', 'DRIVER') THEN v_member_role := 'CAPTAIN';
  ELSIF v_profile_role = 'RIDER' THEN v_member_role := 'RIDER';
  ELSE RETURN jsonb_build_object('success', false, 'status', 'INELIGIBLE_ACCOUNT_ROLE');
  END IF;

  SELECT id, group_code, group_name INTO v_target
  FROM public.whatsapp_group_links WHERE lower(group_code) = v_clean_code AND status = 'ACTIVE' LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'status', 'GROUP_NOT_FOUND'); END IF;

  PERFORM pg_advisory_xact_lock(hashtext('wg_member:' || v_uid::text));

  SELECT group_id INTO v_previous_group_id FROM public.whatsapp_group_memberships WHERE user_id = v_uid FOR UPDATE;

  INSERT INTO public.whatsapp_group_memberships (user_id, group_id, user_role, joined_at, updated_at)
  VALUES (v_uid, v_target.id, v_member_role, now(), now())
  ON CONFLICT (user_id) DO UPDATE
  SET group_id = EXCLUDED.group_id, user_role = EXCLUDED.user_role, joined_at = now(), updated_at = now();

  RETURN jsonb_build_object(
    'success', true, 'status', 'SWITCHED_GROUP', 'previous_group_id', v_previous_group_id,
    'group_id', v_target.id, 'group_code', v_target.group_code, 'group_name', v_target.group_name,
    'user_role', v_member_role
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.leave_whatsapp_group() RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $$
DECLARE v_uid uuid := auth.uid(); v_removed_group_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'status', 'AUTHENTICATION_REQUIRED'); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('wg_member:' || v_uid::text));
  DELETE FROM public.whatsapp_group_memberships WHERE user_id = v_uid RETURNING group_id INTO v_removed_group_id;
  IF v_removed_group_id IS NULL THEN RETURN jsonb_build_object('success', true, 'status', 'NO_ACTIVE_MEMBERSHIP'); END IF;
  RETURN jsonb_build_object('success', true, 'status', 'LEFT_GROUP', 'removed_group_id', v_removed_group_id);
END;
$$;

REVOKE ALL ON FUNCTION public.join_whatsapp_group_by_code(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.confirm_whatsapp_group_switch(text, boolean) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.leave_whatsapp_group() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.join_whatsapp_group_by_code(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_whatsapp_group_switch(text, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.leave_whatsapp_group() TO authenticated, service_role;

COMMIT;
