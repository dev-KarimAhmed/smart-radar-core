-- Migration #12: 20261221040000_restructuring_captain_group_blocks_and_recursive_cycle_guard.sql
-- V2.40: Hardening Captain-to-Captain Linking & Advertising Groups:
--   1) Ban/Suspension (BANNED/SUSPENDED) + bidirectional public.user_blocks guards in
--      accept_captain_group_invitation() and get_my_captain_advertising_group().
--   2) Full recursive cycle guard (4+, 5+, N hops with visited-path termination) in
--      guard_captain_peer_invitation_cycle() and accept_captain_group_invitation().
-- Scope: Captain-to-Captain Linking ONLY (FLAG OFF, zero live Driver UI touch)
-- LAW (99): 100% ADDITIVE / ZERO DROP / ZERO TOUCH TO PHASE 1 OR MIGRATIONS #10 & #11
-- INSTANT ROLLBACK:
--   Re-apply guard_captain_peer_invitation_cycle(), accept_captain_group_invitation(),
--   and get_my_captain_advertising_group() from Migration #10 (20261221020000).

BEGIN;

-- 1. Recursive Cycle Guard for Captain Peer Birth Invitations (blocks 2..N-hop cycles)
CREATE OR REPLACE FUNCTION public.guard_captain_peer_invitation_cycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_cycle boolean := false;
BEGIN
  IF NEW.inviter_captain_id = NEW.invitee_captain_id THEN
    RAISE EXCEPTION 'captain_peer_cycle_blocked';
  END IF;

  WITH RECURSIVE up_chain(node_id, visited, depth) AS (
    SELECT NEW.inviter_captain_id, ARRAY[NEW.inviter_captain_id], 1
    UNION ALL
    SELECT cpi.inviter_captain_id, uc.visited || cpi.inviter_captain_id, uc.depth + 1
    FROM up_chain uc
    JOIN public.captain_peer_invitations cpi
      ON cpi.invitee_captain_id = uc.node_id
    WHERE uc.depth < 256
      AND uc.node_id <> NEW.invitee_captain_id
      AND NOT (cpi.inviter_captain_id = ANY(uc.visited))
  )
  SELECT EXISTS (
    SELECT 1 FROM up_chain WHERE node_id = NEW.invitee_captain_id
  ) INTO v_cycle;

  IF v_cycle THEN RAISE EXCEPTION 'captain_peer_cycle_blocked'; END IF;
  RETURN NEW;
END;
$fn$;

-- 2. Hardened Captain Group Consent Join/Switch:
--    Checks caller & parent BANNED/SUSPENDED, bidirectional user_blocks, and full N-hop recursive cycle guard
CREATE OR REPLACE FUNCTION public.accept_captain_group_invitation(
  p_parent_captain_ref text DEFAULT NULL, p_consent_version text DEFAULT 'V1.0'
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_role text;
  v_caller_status text;
  v_serial text;
  v_parent_id uuid;
  v_parent_status text;
  v_grandparent_id uuid;
  v_clean text := trim(coalesce(p_parent_captain_ref, ''));
  v_cycle boolean := false;
  v_deed_id text;
  v_consent_id uuid;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), coalesce(serial_id, left(id::text, 8))
  INTO v_role, v_caller_status, v_serial
  FROM public.profiles
  WHERE id = v_caller;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found');
  END IF;
  IF v_caller_status IN ('BANNED', 'SUSPENDED') THEN
    RETURN jsonb_build_object('success', false, 'error', 'account_restricted');
  END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_role_required');
  END IF;

  IF v_clean <> '' THEN
    SELECT id, upper(coalesce(status::text, 'ACTIVE'))
    INTO v_parent_id, v_parent_status
    FROM public.profiles
    WHERE ((serial_id IS NOT NULL AND lower(serial_id) = lower(v_clean)) OR id::text = v_clean)
      AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER')
    LIMIT 1;
    IF v_parent_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'parent_captain_not_found');
    END IF;
  ELSE
    SELECT parent_captain_id INTO v_parent_id
    FROM public.captain_group_memberships
    WHERE captain_id = v_caller AND status = 'PENDING_CONSENT'
    LIMIT 1;
    IF v_parent_id IS NOT NULL THEN
      SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_parent_status
      FROM public.profiles
      WHERE id = v_parent_id AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER');
      IF NOT FOUND THEN
        RETURN jsonb_build_object('success', false, 'error', 'parent_captain_not_found');
      END IF;
    END IF;
  END IF;

  IF v_parent_id IS NOT NULL THEN
    IF v_parent_id = v_caller THEN
      RETURN jsonb_build_object('success', false, 'error', 'cannot_join_self');
    END IF;
    IF v_parent_status IN ('BANNED', 'SUSPENDED') THEN
      RETURN jsonb_build_object('success', false, 'error', 'captain_account_restricted');
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.user_blocks ub
      WHERE (ub.blocker_id = v_caller AND ub.blocked_id = v_parent_id)
         OR (ub.blocker_id = v_parent_id AND ub.blocked_id = v_caller)
    ) THEN
      RETURN jsonb_build_object('success', false, 'error', 'user_block_active');
    END IF;

    WITH RECURSIVE up_chain(node_id, visited, depth) AS (
      SELECT v_parent_id, ARRAY[v_parent_id], 1
      UNION ALL
      SELECT m.parent_captain_id, uc.visited || m.parent_captain_id, uc.depth + 1
      FROM up_chain uc
      JOIN public.captain_group_memberships m
        ON m.captain_id = uc.node_id AND m.status = 'ACTIVE'
      WHERE uc.depth < 256
        AND m.parent_captain_id IS NOT NULL
        AND uc.node_id <> v_caller
        AND NOT (m.parent_captain_id = ANY(uc.visited))
    )
    SELECT EXISTS (SELECT 1 FROM up_chain WHERE node_id = v_caller) INTO v_cycle;

    IF v_cycle THEN
      RETURN jsonb_build_object('success', false, 'error', 'captain_group_cycle_blocked');
    END IF;

    SELECT parent_captain_id INTO v_grandparent_id
    FROM public.captain_group_memberships
    WHERE captain_id = v_parent_id AND status = 'ACTIVE'
    LIMIT 1;
  END IF;

  v_deed_id := 'DEC-C2C-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  INSERT INTO public.captain_legal_consent_records (
    deed_id, captain_id, captain_serial_id, consent_type, consent_version,
    parent_captain_id, declaration_text_ar, declaration_text_en
  ) VALUES (
    v_deed_id, v_caller, v_serial, 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED',
    coalesce(nullif(trim(p_consent_version), ''), 'V1.0'), v_parent_id,
    'أوافق باختياري الكامل على الانضمام إلى مجموعة الكباتن الإعلانية في شبكة بينكم، وأعلم أن اسمي سيظهر في قائمة المجموعة الإعلانية وستظهر لي قائمة المجموعة في المقابل (دون كشف رقم هاتفي الشخصي)، مع احتفاظي بحقي الكامل في الانسحاب أو الانتقال لأي مجموعة أخرى في أي وقت دون أي عقوبة أو خصم.',
    'I voluntarily consent to join a Bynkcom Captain Advertising Group, acknowledging that my name and atomic ID will appear on the group list and I will view the group list in return (without exposing my personal phone number), while retaining full freedom to switch or leave anytime with zero penalty.'
  )
  RETURNING id INTO v_consent_id;

  UPDATE public.captain_group_memberships
  SET status = 'SWITCHED', left_at = now()
  WHERE captain_id = v_caller AND status IN ('PENDING_CONSENT', 'ACTIVE');

  INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, grandparent_captain_id, status, consent_record_id)
  VALUES (v_caller, v_parent_id, v_grandparent_id, 'ACTIVE', v_consent_id);

  UPDATE public.captain_group_memberships
  SET grandparent_captain_id = v_parent_id
  WHERE parent_captain_id = v_caller AND status = 'ACTIVE';

  RETURN jsonb_build_object(
    'success', true, 'status', 'ACTIVE', 'deed_id', v_deed_id,
    'consent_record_id', v_consent_id, 'parent_captain_id', v_parent_id, 'grandparent_captain_id', v_grandparent_id
  );
END;
$fn$;
REVOKE ALL ON FUNCTION public.accept_captain_group_invitation(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_captain_group_invitation(text, text) TO authenticated, service_role;

-- 3. Hardened Sliding 3-Layer Group List Reader:
--    Blocks BANNED/SUSPENDED caller and excludes BANNED/SUSPENDED or mutually blocked captains (ZERO phones)
CREATE OR REPLACE FUNCTION public.get_my_captain_advertising_group()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_caller_status text;
  v_active boolean;
  v_members jsonb;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required', 'consent_required', true, 'members', '[]'::jsonb);
  END IF;

  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_caller_status
  FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'profile_not_found', 'consent_required', true, 'members', '[]'::jsonb);
  END IF;
  IF v_caller_status IN ('BANNED', 'SUSPENDED') THEN
    RETURN jsonb_build_object('success', false, 'error', 'account_restricted', 'consent_required', true, 'members', '[]'::jsonb);
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.captain_group_memberships
    WHERE captain_id = v_caller AND status = 'ACTIVE' AND consent_record_id IS NOT NULL
  ) INTO v_active;
  IF NOT v_active THEN
    RETURN jsonb_build_object('success', true, 'consent_required', true, 'members', '[]'::jsonb);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'captain_id', m.captain_id, 'display_name', p.full_name, 'serial_id', p.serial_id,
    'relative_layer', CASE WHEN m.captain_id = v_caller THEN 1 WHEN m.parent_captain_id = v_caller THEN 2 ELSE 3 END,
    'joined_at', m.joined_at
  ) ORDER BY CASE WHEN m.captain_id = v_caller THEN 1 WHEN m.parent_captain_id = v_caller THEN 2 ELSE 3 END, m.joined_at DESC), '[]'::jsonb)
  INTO v_members
  FROM public.captain_group_memberships m
  JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE'
    AND m.consent_record_id IS NOT NULL
    AND (m.captain_id = v_caller OR m.parent_captain_id = v_caller OR m.grandparent_captain_id = v_caller)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND NOT EXISTS (
      SELECT 1 FROM public.user_blocks ub
      WHERE (ub.blocker_id = v_caller AND ub.blocked_id = m.captain_id)
         OR (ub.blocker_id = m.captain_id AND ub.blocked_id = v_caller)
    );

  RETURN jsonb_build_object('success', true, 'consent_required', false, 'max_layers', 3, 'members', v_members);
END;
$fn$;
REVOKE ALL ON FUNCTION public.get_my_captain_advertising_group() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_captain_advertising_group() TO authenticated, service_role;

COMMIT;
