-- Migration #14: 20261222010000_restructuring_two_layer_groups_and_blue_join.sql
-- V2.42: Strictly 2-Layer Captain Advertising Groups (WHITE + GREEN, Unbounded Size)
-- & Blue Join Request/Approval by ANY Active Group Member (ZERO Founder Authority).
-- LAW (99): 100% ADDITIVE / ZERO DROP / ZERO TOUCH TO TRIPS, RADAR, ?wg=, CO-RIDE, WALLET.
BEGIN;

-- 1. Blue Join Requests Table (Solo/Unlinked Captain -> Any Active Group Member Approves)
CREATE TABLE IF NOT EXISTS public.captain_group_join_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requester_captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_member_captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  group_anchor_captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  reviewed_by_captain_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  consent_record_id uuid REFERENCES public.captain_legal_consent_records(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  CONSTRAINT chk_blue_join_no_self CHECK (requester_captain_id <> target_member_captain_id AND requester_captain_id <> group_anchor_captain_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_captain_blue_join_one_pending ON public.captain_group_join_requests (requester_captain_id, group_anchor_captain_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_captain_blue_join_anchor_pending ON public.captain_group_join_requests (group_anchor_captain_id, created_at DESC) WHERE status = 'PENDING';
ALTER TABLE public.captain_group_join_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.captain_group_join_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.captain_group_join_requests TO authenticated; GRANT ALL ON public.captain_group_join_requests TO service_role;

DROP POLICY IF EXISTS captain_blue_join_requests_visible ON public.captain_group_join_requests;
CREATE POLICY captain_blue_join_requests_visible ON public.captain_group_join_requests FOR SELECT TO authenticated USING (
  requester_captain_id = auth.uid() OR target_member_captain_id = auth.uid() OR group_anchor_captain_id = auth.uid()
  OR EXISTS (
    SELECT 1 FROM public.captain_group_memberships m
    WHERE m.captain_id = auth.uid() AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
      AND m.parent_captain_id = captain_group_join_requests.group_anchor_captain_id
  )
);

-- 2. Upgrade Group List Reader to Strictly 2 Direct Layers (WHITE = Upward Parent, GREEN = Direct Invitees, Unbounded)
CREATE OR REPLACE FUNCTION public.get_my_captain_advertising_group()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_caller_status text; v_my_parent uuid; v_active boolean;
  v_members jsonb; v_white jsonb; v_green jsonb;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_caller_status FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_caller_status IN ('BANNED', 'SUSPENDED') THEN
    RETURN jsonb_build_object('success', false, 'consent_required', true, 'max_layers', 2, 'member_cap', NULL, 'members', '[]'::jsonb, 'error', 'account_restricted');
  END IF;
  SELECT m.parent_captain_id, true INTO v_my_parent, v_active FROM public.captain_group_memberships m
  WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL LIMIT 1;
  IF NOT coalesce(v_active, false) THEN
    RETURN jsonb_build_object('success', true, 'consent_required', true, 'max_layers', 2, 'member_cap', NULL, 'white_layer', '[]'::jsonb, 'green_layer', '[]'::jsonb, 'members', '[]'::jsonb);
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'captain_id', m.captain_id, 'display_name', p.full_name, 'serial_id', p.serial_id,
    'layer_type', 'WHITE', 'relative_layer', 1, 'joined_at', m.joined_at
  )), '[]'::jsonb) INTO v_white
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE v_my_parent IS NOT NULL AND m.captain_id = v_my_parent AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id = v_caller));

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'captain_id', m.captain_id, 'display_name', p.full_name, 'serial_id', p.serial_id,
    'layer_type', 'GREEN', 'relative_layer', 2, 'joined_at', m.joined_at
  ) ORDER BY m.joined_at DESC), '[]'::jsonb) INTO v_green
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.parent_captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id = v_caller));

  SELECT coalesce(jsonb_agg(item), '[]'::jsonb) INTO v_members FROM (
    SELECT jsonb_build_object('captain_id', p.id, 'display_name', p.full_name, 'serial_id', p.serial_id, 'layer_type', 'SELF', 'relative_layer', 1, 'joined_at', m.joined_at) AS item
    FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id WHERE m.captain_id = v_caller AND m.status = 'ACTIVE'
    UNION ALL SELECT * FROM jsonb_array_elements(v_white) UNION ALL SELECT * FROM jsonb_array_elements(v_green)
  ) t;

  RETURN jsonb_build_object('success', true, 'consent_required', false, 'max_layers', 2, 'member_cap', NULL, 'white_layer', v_white, 'green_layer', v_green, 'members', v_members);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_my_captain_advertising_group() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_captain_advertising_group() TO authenticated, service_role;

-- 3. Blue Join Request RPC (Solo or Unlinked Captain Requests Joining an Active Group)
CREATE OR REPLACE FUNCTION public.request_captain_blue_group_join(p_target_member_ref text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_clean text := trim(coalesce(p_target_member_ref, ''));
  v_target_id uuid; v_target_status text; v_target_parent uuid; v_anchor_id uuid; v_anchor_status text;
  v_has_cycle boolean := false; v_req_id uuid;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')) INTO v_role, v_status FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'profile_not_found'); END IF;
  IF v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_clean = '' THEN RETURN jsonb_build_object('success', false, 'error', 'missing_target_member_ref'); END IF;

  SELECT id, upper(coalesce(status::text, 'ACTIVE')) INTO v_target_id, v_target_status FROM public.profiles
  WHERE ((serial_id IS NOT NULL AND lower(serial_id) = lower(v_clean)) OR id::text = v_clean)
    AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER') LIMIT 1;
  IF v_target_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'target_member_not_found'); END IF;
  IF v_target_id = v_caller THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_join_self'); END IF;
  IF v_target_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'target_member_restricted'); END IF;

  SELECT m.parent_captain_id INTO v_target_parent FROM public.captain_group_memberships m
  WHERE m.captain_id = v_target_id AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'target_member_not_in_active_group'); END IF;

  v_anchor_id := coalesce(v_target_parent, v_target_id);
  IF v_anchor_id = v_caller THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_join_self'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_anchor_status FROM public.profiles WHERE id = v_anchor_id;
  IF v_anchor_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'group_anchor_restricted'); END IF;

  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id IN (v_target_id, v_anchor_id)) OR (ub.blocker_id IN (v_target_id, v_anchor_id) AND ub.blocked_id = v_caller)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_block_active');
  END IF;
  IF EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.parent_captain_id = v_anchor_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'already_member_of_group');
  END IF;

  WITH RECURSIVE anc(cid, visited, depth) AS (
    SELECT v_anchor_id, ARRAY[v_anchor_id], 1
    UNION ALL SELECT m.parent_captain_id, a.visited || m.parent_captain_id, a.depth + 1
    FROM anc a JOIN public.captain_group_memberships m ON m.captain_id = a.cid AND m.status = 'ACTIVE'
    WHERE m.parent_captain_id IS NOT NULL AND NOT (m.parent_captain_id = ANY(a.visited)) AND a.depth < 256
  ) SELECT EXISTS (SELECT 1 FROM anc WHERE cid = v_caller) INTO v_has_cycle;
  IF v_has_cycle THEN RETURN jsonb_build_object('success', false, 'error', 'captain_group_cycle_blocked'); END IF;

  INSERT INTO public.captain_group_join_requests (requester_captain_id, target_member_captain_id, group_anchor_captain_id, status)
  VALUES (v_caller, v_target_id, v_anchor_id, 'PENDING')
  ON CONFLICT (requester_captain_id, group_anchor_captain_id) WHERE status = 'PENDING'
  DO UPDATE SET target_member_captain_id = EXCLUDED.target_member_captain_id
  RETURNING id INTO v_req_id;
  RETURN jsonb_build_object('success', true, 'request_id', v_req_id, 'status', 'PENDING', 'group_anchor_captain_id', v_anchor_id, 'requires_founder', false);
END; $fn$;
REVOKE ALL ON FUNCTION public.request_captain_blue_group_join(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_captain_blue_group_join(text) TO authenticated, service_role;

-- 4. Blue Join Review RPC: ANY Active Group Member Approves/Rejects (ZERO Founder Lock + Full V2.40 Safety Guards)
CREATE OR REPLACE FUNCTION public.review_captain_blue_group_join(p_request_id uuid, p_approve boolean, p_consent_version text DEFAULT 'V1.0')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_reviewer uuid := auth.uid(); v_rev_role text; v_rev_status text; v_rev_serial text;
  v_req RECORD; v_req_status text; v_req_serial text; v_anchor_status text;
  v_is_member boolean := false; v_has_cycle boolean := false; v_deed_id text; v_consent_id uuid;
BEGIN
  IF v_reviewer IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), coalesce(serial_id, left(id::text, 8))
  INTO v_rev_role, v_rev_status, v_rev_serial FROM public.profiles WHERE id = v_reviewer;
  IF NOT FOUND OR v_rev_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_rev_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;

  SELECT * INTO v_req FROM public.captain_group_join_requests WHERE id = p_request_id AND status = 'PENDING' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'join_request_not_found'); END IF;
  IF v_req.requester_captain_id = v_reviewer THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_review_own_request'); END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.captain_group_memberships m
    WHERE m.captain_id = v_reviewer AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
      AND (m.captain_id = v_req.group_anchor_captain_id OR m.parent_captain_id = v_req.group_anchor_captain_id)
  ) INTO v_is_member;
  IF NOT v_is_member THEN RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member'); END IF;

  IF NOT coalesce(p_approve, false) THEN
    UPDATE public.captain_group_join_requests SET status = 'REJECTED', reviewed_by_captain_id = v_reviewer, reviewed_at = now() WHERE id = v_req.id;
    RETURN jsonb_build_object('success', true, 'request_id', v_req.id, 'status', 'REJECTED', 'reviewed_by_serial', v_rev_serial, 'penalty_applied', 0);
  END IF;

  SELECT upper(coalesce(status::text, 'ACTIVE')), coalesce(serial_id, left(id::text, 8)) INTO v_req_status, v_req_serial FROM public.profiles WHERE id = v_req.requester_captain_id;
  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_anchor_status FROM public.profiles WHERE id = v_req.group_anchor_captain_id;
  IF v_req_status IN ('BANNED', 'SUSPENDED') OR v_anchor_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;

  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_req.requester_captain_id AND ub.blocked_id IN (v_reviewer, v_req.group_anchor_captain_id)) OR (ub.blocker_id IN (v_reviewer, v_req.group_anchor_captain_id) AND ub.blocked_id = v_req.requester_captain_id)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_block_active');
  END IF;

  WITH RECURSIVE anc(cid, visited, depth) AS (
    SELECT v_req.group_anchor_captain_id, ARRAY[v_req.group_anchor_captain_id], 1
    UNION ALL SELECT m.parent_captain_id, a.visited || m.parent_captain_id, a.depth + 1
    FROM anc a JOIN public.captain_group_memberships m ON m.captain_id = a.cid AND m.status = 'ACTIVE'
    WHERE m.parent_captain_id IS NOT NULL AND NOT (m.parent_captain_id = ANY(a.visited)) AND a.depth < 256
  ) SELECT EXISTS (SELECT 1 FROM anc WHERE cid = v_req.requester_captain_id) INTO v_has_cycle;
  IF v_has_cycle THEN RETURN jsonb_build_object('success', false, 'error', 'captain_group_cycle_blocked'); END IF;

  v_deed_id := 'DEC-C2C-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  INSERT INTO public.captain_legal_consent_records (deed_id, captain_id, captain_serial_id, consent_type, consent_version, parent_captain_id, declaration_text_ar, declaration_text_en)
  VALUES (
    v_deed_id, v_req.requester_captain_id, v_req_serial, 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED',
    coalesce(nullif(trim(p_consent_version), ''), 'V1.0'), v_req.group_anchor_captain_id,
    'تم قبول طلب الانضمام الأزرق باختيار الكابتن وبموافقة العضو النشط (' || v_rev_serial || ') ضمن بنية الطبقتين (البيضاء والخضراء) بلا كشف للهاتف الشخصي وبحرية الانسحاب الكاملة في أي وقت دون عقوبة.',
    'Blue group join request accepted voluntarily with active member (' || v_rev_serial || ') approval under the 2-layer (White/Green) structure with zero personal phone exposure and zero-penalty freedom to leave anytime.'
  ) RETURNING id INTO v_consent_id;

  UPDATE public.captain_group_memberships SET status = 'SWITCHED', left_at = now() WHERE captain_id = v_req.requester_captain_id AND status IN ('PENDING_CONSENT', 'ACTIVE');
  INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, grandparent_captain_id, status, consent_record_id)
  VALUES (v_req.requester_captain_id, v_req.group_anchor_captain_id, NULL, 'ACTIVE', v_consent_id);
  UPDATE public.captain_group_join_requests SET status = 'APPROVED', reviewed_by_captain_id = v_reviewer, consent_record_id = v_consent_id, reviewed_at = now() WHERE id = v_req.id;

  RETURN jsonb_build_object('success', true, 'request_id', v_req.id, 'status', 'APPROVED', 'deed_id', v_deed_id, 'reviewed_by_serial', v_rev_serial, 'group_anchor_captain_id', v_req.group_anchor_captain_id, 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.review_captain_blue_group_join(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_captain_blue_group_join(uuid, boolean, text) TO authenticated, service_role;

COMMIT;
-- INSTANT ROLLBACK: Re-apply get_my_captain_advertising_group from 20261221040000 and DROP TABLE captain_group_join_requests.
