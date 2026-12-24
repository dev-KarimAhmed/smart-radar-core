-- Migration #11: 20261221030000_restructuring_captain_group_leave_rpc.sql
-- V2.38: Dedicated Captain Advertising Group Leave RPC (status = 'LEFT')
-- Scope: Captain-to-Captain Linking ONLY (FLAG OFF, zero live Driver UI touch)
-- LAW (99): 100% ADDITIVE / ZERO DROP / ZERO TOUCH TO PHASE 1 OR MIGRATION #10 (243/250 LINES)
-- INSTANT ROLLBACK:
--   BEGIN;
--   DROP FUNCTION IF EXISTS public.leave_captain_advertising_group(text);
--   COMMIT;

BEGIN;

CREATE OR REPLACE FUNCTION public.leave_captain_advertising_group(
  p_consent_version text DEFAULT 'V1.0'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_role text;
  v_status text;
  v_serial text;
  v_prev_parent_id uuid;
  v_has_live boolean := false;
  v_deed_id text;
  v_consent_id uuid;
  v_detached_children integer := 0;
  v_cleared_grandchildren integer := 0;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), coalesce(serial_id, left(id::text, 8))
  INTO v_role, v_status, v_serial
  FROM public.profiles
  WHERE id = v_caller;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
  IF v_status IN ('BANNED', 'SUSPENDED') THEN
    RETURN jsonb_build_object('success', false, 'error', 'account_restricted');
  END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_role_required');
  END IF;

  SELECT true, m.parent_captain_id
  INTO v_has_live, v_prev_parent_id
  FROM public.captain_group_memberships m
  WHERE m.captain_id = v_caller
    AND m.status IN ('PENDING_CONSENT', 'ACTIVE')
  ORDER BY m.joined_at DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT coalesce(v_has_live, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'no_active_group_membership');
  END IF;

  v_deed_id := 'DEC-C2C-LEAVE-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));

  INSERT INTO public.captain_legal_consent_records (
    deed_id, captain_id, captain_serial_id, consent_type, consent_version,
    parent_captain_id, declaration_text_ar, declaration_text_en
  ) VALUES (
    v_deed_id, v_caller, v_serial, 'CAPTAIN_GROUP_LEFT_OR_SWITCHED',
    coalesce(nullif(trim(p_consent_version), ''), 'V1.0'), v_prev_parent_id,
    'أؤكد انسحابي الكامل بإرادتي الحرة من مجموعة الكباتن الإعلانية في شبكة بينكم بلا أي عقوبة أو خصم، مع إزالة ظهوري من قائمة المجموعة وفك ارتباط الأعضاء المباشرين عني تلقائياً وبقاء سجل الدعوة الأولي محفوظاً لمرة واحدة.',
    'I confirm my voluntary full withdrawal from the Bynkcom Captain Advertising Group with zero penalty, removing my visibility from the group list and cleanly detaching direct members while keeping the one-time birth invitation record intact.'
  )
  RETURNING id INTO v_consent_id;

  UPDATE public.captain_group_memberships
  SET status = 'LEFT', left_at = now()
  WHERE captain_id = v_caller
    AND status IN ('PENDING_CONSENT', 'ACTIVE');

  -- Clean O(1) detachment so direct children become independent Layer 1 roots and cannot be silently pulled later
  UPDATE public.captain_group_memberships
  SET parent_captain_id = NULL, grandparent_captain_id = NULL
  WHERE parent_captain_id = v_caller
    AND status = 'ACTIVE';
  GET DIAGNOSTICS v_detached_children = ROW_COUNT;

  UPDATE public.captain_group_memberships
  SET grandparent_captain_id = NULL
  WHERE grandparent_captain_id = v_caller
    AND status = 'ACTIVE';
  GET DIAGNOSTICS v_cleared_grandchildren = ROW_COUNT;

  -- public.captain_peer_invitations remains 100% untouched (one-time birth lock preserved).
  RETURN jsonb_build_object(
    'success', true,
    'status', 'LEFT',
    'deed_id', v_deed_id,
    'consent_record_id', v_consent_id,
    'penalty_applied', 0,
    'detached_children_count', v_detached_children,
    'cleared_grandchildren_count', v_cleared_grandchildren
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.leave_captain_advertising_group(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.leave_captain_advertising_group(text) TO authenticated, service_role;

COMMIT;
