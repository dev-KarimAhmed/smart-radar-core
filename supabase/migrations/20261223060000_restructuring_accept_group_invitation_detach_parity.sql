-- Migration #26: 20261223060000_restructuring_accept_group_invitation_detach_parity.sql
-- V2.52 (Fix 6.1 ONLY): Align accept_captain_group_invitation() with 2-Layer Parity & Clean O(1) Child Detachment.
-- Matches leave_captain_advertising_group() (#11) & review_captain_blue_group_join() (#22/#25):
--   - Detaches direct children cleanly (parent_captain_id = NULL, grandparent_captain_id = NULL) on switch.
--   - Stops populating legacy 3rd-layer grandparent_captain_id (always NULL in 2-layer White/Green architecture).
-- LAW (99): 100% ADDITIVE / ZERO DROP TABLE OR COLUMN / ZERO TOUCH TO PHASE 1, WALLET 5/10/20/25/50+48h, TRIPS, UI, CSS.
BEGIN;

CREATE OR REPLACE FUNCTION public.accept_captain_group_invitation(
  p_parent_captain_ref text DEFAULT NULL,
  p_consent_version text DEFAULT 'V1.0'
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_role text;
  v_caller_status text;
  v_serial text;
  v_parent_id uuid;
  v_parent_status text;
  v_clean text := trim(coalesce(p_parent_captain_ref, ''));
  v_cycle boolean := false;
  v_deed_id text;
  v_consent_id uuid;
  v_detached integer := 0;
  v_was_member boolean;
BEGIN
  IF v_caller IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), coalesce(serial_id, left(id::text, 8))
  INTO v_role, v_caller_status, v_serial
  FROM public.profiles WHERE id = v_caller;

  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'profile_not_found'); END IF;
  IF v_caller_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;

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
    IF v_parent_id = v_caller THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_join_self'); END IF;
    IF v_parent_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_account_restricted'); END IF;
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
  END IF;

  v_deed_id := 'DEC-C2C-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  INSERT INTO public.captain_legal_consent_records (
    deed_id, captain_id, captain_serial_id, consent_type, consent_version,
    parent_captain_id, declaration_text_ar, declaration_text_en
  ) VALUES (
    v_deed_id, v_caller, v_serial, 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED',
    coalesce(nullif(trim(p_consent_version), ''), 'V1.0'), v_parent_id,
    'أوافق باختياري الكامل على الانضمام إلى مجموعة الكباتن الإعلانية في شبكة بينكم ضمن بنية الطبقتين (البيضاء والخضراء)، وأعلم أن اسمي ورقمي الذري سيظهران في قائمة المجموعة دون كشف رقم هاتفي الشخصي، مع احتفاظي بحقي الكامل في الانسحاب أو الانتقال لأي مجموعة أخرى في أي وقت دون أي عقوبة أو خصم.',
    'I voluntarily consent to join a Bynkcom Captain Advertising Group under the 2-layer (White/Green) structure, acknowledging that my name and atomic ID will appear on the group list without exposing my personal phone number, while retaining full freedom to switch or leave anytime with zero penalty.'
  )
  RETURNING id INTO v_consent_id;

  SELECT EXISTS (SELECT 1 FROM public.captain_group_memberships
                  WHERE captain_id = v_caller AND status = 'ACTIVE') INTO v_was_member;

  -- Close prior active/pending membership and detach direct children cleanly (O(1), matching leave & Blue Join)
  UPDATE public.captain_group_memberships
  SET status = 'SWITCHED', left_at = now()
  WHERE captain_id = v_caller AND status IN ('PENDING_CONSENT', 'ACTIVE');

  -- A first consent is not a switch: captains who accepted this captain's invitation earlier stay in the group.
  UPDATE public.captain_group_memberships
  SET parent_captain_id = NULL, grandparent_captain_id = NULL
  WHERE parent_captain_id = v_caller AND status = 'ACTIVE' AND v_was_member;
  GET DIAGNOSTICS v_detached = ROW_COUNT;

  UPDATE public.captain_group_memberships
  SET grandparent_captain_id = NULL
  WHERE grandparent_captain_id = v_caller AND status = 'ACTIVE';

  -- Insert strictly 2-layer active membership (grandparent_captain_id = NULL)
  INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, grandparent_captain_id, status, consent_record_id)
  VALUES (v_caller, v_parent_id, NULL, 'ACTIVE', v_consent_id);

  RETURN jsonb_build_object(
    'success', true,
    'status', 'ACTIVE',
    'deed_id', v_deed_id,
    'consent_record_id', v_consent_id,
    'parent_captain_id', v_parent_id,
    'grandparent_captain_id', NULL,
    'detached_children_count', v_detached,
    'max_layers', 2,
    'penalty_applied', 0
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.accept_captain_group_invitation(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.accept_captain_group_invitation(text, text) TO authenticated, service_role;

COMMIT;
