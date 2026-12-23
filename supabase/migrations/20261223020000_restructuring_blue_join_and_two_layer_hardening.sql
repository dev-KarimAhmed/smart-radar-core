-- Migration #22: 20261223020000_restructuring_blue_join_and_two_layer_hardening.sql
-- V2.49 (Bridge A): White/Green/Blue Captain Groups Integrity Hardening (FLAG OFF):
-- 1. Option A White-Layer consistency (direct inviter ANCHOR + same-White-group PEERS, ZERO phones, ZERO 3rd layer).
-- 2. Explicit GREEN/WHITE target layer in Blue Join + district mismatch alert; 3. Cancel & Zero-PII Pending Reader + RLS.
-- 4. Clean O(1) detachment on Blue Join switch + narrow exception handling in claim_captain_referral().
-- LAW (99): 100% ADDITIVE / ZERO DROP TABLE OR COLUMN / ZERO TOUCH TO PHASE 1, WALLET 5/10/20/25/50+48h, TRIPS, ?wg=.
BEGIN;

-- 1. Harden captain_group_join_requests RLS (exclude BANNED/SUSPENDED callers & mutual user_blocks)
DROP POLICY IF EXISTS captain_blue_join_requests_visible ON public.captain_group_join_requests;
CREATE POLICY captain_blue_join_requests_visible ON public.captain_group_join_requests FOR SELECT TO authenticated USING (
  EXISTS (SELECT 1 FROM public.profiles cp WHERE cp.id = auth.uid() AND upper(coalesce(cp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED'))
  AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = auth.uid() AND ub.blocked_id IN (captain_group_join_requests.requester_captain_id, captain_group_join_requests.group_anchor_captain_id)) OR (ub.blocker_id IN (captain_group_join_requests.requester_captain_id, captain_group_join_requests.group_anchor_captain_id) AND ub.blocked_id = auth.uid()))
  AND (requester_captain_id = auth.uid() OR target_member_captain_id = auth.uid() OR group_anchor_captain_id = auth.uid() OR EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = auth.uid() AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND m.parent_captain_id = captain_group_join_requests.group_anchor_captain_id))
);

-- 2. Upgrade 2-Layer Reader (Option A: WHITE = Direct Inviter + Same-White-Group Peers; GREEN = Direct Invitees; ZERO Phones)
CREATE OR REPLACE FUNCTION public.get_my_captain_advertising_group()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_caller_status text; v_my_parent uuid; v_active boolean;
  v_members jsonb; v_white jsonb; v_green jsonb;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_caller_status FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_caller_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'consent_required', true, 'max_layers', 2, 'member_cap', NULL, 'white_layer', '[]'::jsonb, 'green_layer', '[]'::jsonb, 'members', '[]'::jsonb, 'error', 'account_restricted'); END IF;
  SELECT m.parent_captain_id, true INTO v_my_parent, v_active FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL LIMIT 1;
  IF NOT coalesce(v_active, false) THEN RETURN jsonb_build_object('success', true, 'consent_required', true, 'max_layers', 2, 'member_cap', NULL, 'white_group_anchor_id', NULL, 'green_group_anchor_id', v_caller, 'white_layer', '[]'::jsonb, 'green_layer', '[]'::jsonb, 'members', '[]'::jsonb); END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('captain_id', m.captain_id, 'display_name', p.full_name, 'serial_id', p.serial_id, 'layer_type', 'WHITE', 'white_role', CASE WHEN m.captain_id = v_my_parent THEN 'ANCHOR' ELSE 'PEER' END, 'relative_layer', 1, 'joined_at', m.joined_at) ORDER BY CASE WHEN m.captain_id = v_my_parent THEN 0 ELSE 1 END, m.joined_at ASC), '[]'::jsonb) INTO v_white
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE v_my_parent IS NOT NULL AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND m.captain_id <> v_caller AND (m.captain_id = v_my_parent OR m.parent_captain_id = v_my_parent)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id IN (v_caller, v_my_parent) AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id IN (v_caller, v_my_parent)));

  SELECT coalesce(jsonb_agg(jsonb_build_object('captain_id', m.captain_id, 'display_name', p.full_name, 'serial_id', p.serial_id, 'layer_type', 'GREEN', 'relative_layer', 2, 'joined_at', m.joined_at) ORDER BY m.joined_at DESC), '[]'::jsonb) INTO v_green
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.parent_captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id = v_caller));

  SELECT coalesce(jsonb_agg(item), '[]'::jsonb) INTO v_members FROM (
    SELECT jsonb_build_object('captain_id', p.id, 'display_name', p.full_name, 'serial_id', p.serial_id, 'layer_type', 'SELF', 'relative_layer', 1, 'joined_at', m.joined_at) AS item
    FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id WHERE m.captain_id = v_caller AND m.status = 'ACTIVE'
    UNION ALL SELECT * FROM jsonb_array_elements(v_white) UNION ALL SELECT * FROM jsonb_array_elements(v_green)
  ) t;

  RETURN jsonb_build_object('success', true, 'consent_required', false, 'max_layers', 2, 'member_cap', NULL, 'white_group_anchor_id', v_my_parent, 'green_group_anchor_id', v_caller, 'white_layer', v_white, 'green_layer', v_green, 'members', v_members);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_my_captain_advertising_group() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_my_captain_advertising_group() TO authenticated, service_role;

-- 3. Blue Join Request v2 (Explicit GREEN/WHITE Target Layer + District Mismatch Alert; Zero Green-Group Hijacking)
CREATE OR REPLACE FUNCTION public.request_captain_blue_group_join_v2(p_target_member_ref text, p_target_layer text DEFAULT 'GREEN')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_caller_dist integer;
  v_clean text := trim(coalesce(p_target_member_ref, '')); v_layer text := upper(trim(coalesce(p_target_layer, 'GREEN')));
  v_target_id uuid; v_target_status text; v_target_parent uuid; v_anchor_id uuid; v_anchor_status text; v_anchor_dist integer;
  v_has_cycle boolean := false; v_req_id uuid; v_same_dist boolean := false;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF v_layer NOT IN ('GREEN', 'WHITE') THEN v_layer := 'GREEN'; END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id INTO v_role, v_status, v_caller_dist FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'profile_not_found'); END IF;
  IF v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_clean = '' THEN RETURN jsonb_build_object('success', false, 'error', 'missing_target_member_ref'); END IF;

  SELECT id, upper(coalesce(status::text, 'ACTIVE')) INTO v_target_id, v_target_status FROM public.profiles
  WHERE ((serial_id IS NOT NULL AND lower(serial_id) = lower(v_clean)) OR id::text = v_clean) AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER') LIMIT 1;
  IF v_target_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'target_member_not_found'); END IF;
  IF v_target_id = v_caller THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_join_self'); END IF;
  IF v_target_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'target_member_restricted'); END IF;

  SELECT m.parent_captain_id INTO v_target_parent FROM public.captain_group_memberships m WHERE m.captain_id = v_target_id AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL LIMIT 1;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'target_member_not_in_active_group'); END IF;

  v_anchor_id := CASE WHEN v_layer = 'WHITE' AND v_target_parent IS NOT NULL THEN v_target_parent ELSE v_target_id END;
  IF v_anchor_id = v_caller THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_join_self'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')), district_id INTO v_anchor_status, v_anchor_dist FROM public.profiles WHERE id = v_anchor_id;
  IF v_anchor_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'group_anchor_restricted'); END IF;
  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id IN (v_target_id, v_anchor_id)) OR (ub.blocker_id IN (v_target_id, v_anchor_id) AND ub.blocked_id = v_caller)) THEN RETURN jsonb_build_object('success', false, 'error', 'user_block_active'); END IF;
  IF EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.parent_captain_id = v_anchor_id) THEN RETURN jsonb_build_object('success', false, 'error', 'already_member_of_group'); END IF;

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
  DO UPDATE SET target_member_captain_id = EXCLUDED.target_member_captain_id RETURNING id INTO v_req_id;

  v_same_dist := (v_caller_dist IS NOT NULL AND v_anchor_dist IS NOT NULL AND v_caller_dist = v_anchor_dist);
  RETURN jsonb_build_object('success', true, 'request_id', v_req_id, 'status', 'PENDING', 'target_layer', v_layer, 'group_anchor_captain_id', v_anchor_id, 'same_district', v_same_dist, 'district_mismatch_warning', (NOT v_same_dist), 'requester_district_id', v_caller_dist, 'anchor_district_id', v_anchor_dist, 'requires_founder', false, 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.request_captain_blue_group_join_v2(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_captain_blue_group_join_v2(text, text) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.request_captain_blue_group_join(p_target_member_ref text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN RETURN public.request_captain_blue_group_join_v2(p_target_member_ref, 'GREEN'); END; $fn$;
REVOKE ALL ON FUNCTION public.request_captain_blue_group_join(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_captain_blue_group_join(text) TO authenticated, service_role;

-- 4. Upgrade Blue Join Review (Clean O(1) Detachment of Direct Children + District Match Status)
CREATE OR REPLACE FUNCTION public.review_captain_blue_group_join(p_request_id uuid, p_approve boolean, p_consent_version text DEFAULT 'V1.0')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_reviewer uuid := auth.uid(); v_rev_role text; v_rev_status text; v_rev_serial text;
  v_req RECORD; v_req_status text; v_req_serial text; v_req_dist integer; v_anchor_status text; v_anchor_dist integer;
  v_is_member boolean := false; v_has_cycle boolean := false; v_deed_id text; v_consent_id uuid; v_detached integer := 0;
BEGIN
  IF v_reviewer IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), coalesce(serial_id, left(id::text, 8)) INTO v_rev_role, v_rev_status, v_rev_serial FROM public.profiles WHERE id = v_reviewer;
  IF NOT FOUND OR v_rev_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_rev_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;

  SELECT * INTO v_req FROM public.captain_group_join_requests WHERE id = p_request_id AND status = 'PENDING' FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'join_request_not_found'); END IF;
  IF v_req.requester_captain_id = v_reviewer THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_review_own_request'); END IF;
  SELECT EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_reviewer AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_req.group_anchor_captain_id OR m.parent_captain_id = v_req.group_anchor_captain_id)) INTO v_is_member;
  IF NOT v_is_member THEN RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member'); END IF;

  IF NOT coalesce(p_approve, false) THEN
    UPDATE public.captain_group_join_requests SET status = 'REJECTED', reviewed_by_captain_id = v_reviewer, reviewed_at = now() WHERE id = v_req.id;
    RETURN jsonb_build_object('success', true, 'request_id', v_req.id, 'status', 'REJECTED', 'reviewed_by_serial', v_rev_serial, 'penalty_applied', 0);
  END IF;

  SELECT upper(coalesce(status::text, 'ACTIVE')), coalesce(serial_id, left(id::text, 8)), district_id INTO v_req_status, v_req_serial, v_req_dist FROM public.profiles WHERE id = v_req.requester_captain_id;
  SELECT upper(coalesce(status::text, 'ACTIVE')), district_id INTO v_anchor_status, v_anchor_dist FROM public.profiles WHERE id = v_req.group_anchor_captain_id;
  IF v_req_status IN ('BANNED', 'SUSPENDED') OR v_anchor_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_req.requester_captain_id AND ub.blocked_id IN (v_reviewer, v_req.group_anchor_captain_id)) OR (ub.blocker_id IN (v_reviewer, v_req.group_anchor_captain_id) AND ub.blocked_id = v_req.requester_captain_id)) THEN RETURN jsonb_build_object('success', false, 'error', 'user_block_active'); END IF;

  WITH RECURSIVE anc(cid, visited, depth) AS (
    SELECT v_req.group_anchor_captain_id, ARRAY[v_req.group_anchor_captain_id], 1
    UNION ALL SELECT m.parent_captain_id, a.visited || m.parent_captain_id, a.depth + 1
    FROM anc a JOIN public.captain_group_memberships m ON m.captain_id = a.cid AND m.status = 'ACTIVE'
    WHERE m.parent_captain_id IS NOT NULL AND NOT (m.parent_captain_id = ANY(a.visited)) AND a.depth < 256
  ) SELECT EXISTS (SELECT 1 FROM anc WHERE cid = v_req.requester_captain_id) INTO v_has_cycle;
  IF v_has_cycle THEN RETURN jsonb_build_object('success', false, 'error', 'captain_group_cycle_blocked'); END IF;

  v_deed_id := 'DEC-C2C-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  INSERT INTO public.captain_legal_consent_records (deed_id, captain_id, captain_serial_id, consent_type, consent_version, parent_captain_id, declaration_text_ar, declaration_text_en)
  VALUES (v_deed_id, v_req.requester_captain_id, v_req_serial, 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED', coalesce(nullif(trim(p_consent_version), ''), 'V1.0'), v_req.group_anchor_captain_id,
    'تم قبول طلب الانضمام الأزرق باختيار الكابتن وبموافقة العضو النشط (' || v_rev_serial || ') ضمن بنية الطبقتين (البيضاء والخضراء) بلا كشف للهاتف الشخصي وبحرية الانسحاب الكاملة في أي وقت دون عقوبة.',
    'Blue group join request accepted voluntarily with active member (' || v_rev_serial || ') approval under the 2-layer (White/Green) structure with zero personal phone exposure and zero-penalty freedom to leave anytime.')
  RETURNING id INTO v_consent_id;

  UPDATE public.captain_group_memberships SET status = 'SWITCHED', left_at = now() WHERE captain_id = v_req.requester_captain_id AND status IN ('PENDING_CONSENT', 'ACTIVE');
  UPDATE public.captain_group_memberships SET parent_captain_id = NULL, grandparent_captain_id = NULL WHERE parent_captain_id = v_req.requester_captain_id AND status = 'ACTIVE';
  GET DIAGNOSTICS v_detached = ROW_COUNT;
  UPDATE public.captain_group_memberships SET grandparent_captain_id = NULL WHERE grandparent_captain_id = v_req.requester_captain_id AND status = 'ACTIVE';
  INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, grandparent_captain_id, status, consent_record_id) VALUES (v_req.requester_captain_id, v_req.group_anchor_captain_id, NULL, 'ACTIVE', v_consent_id);
  UPDATE public.captain_group_join_requests SET status = 'APPROVED', reviewed_by_captain_id = v_reviewer, consent_record_id = v_consent_id, reviewed_at = now() WHERE id = v_req.id;
  RETURN jsonb_build_object('success', true, 'request_id', v_req.id, 'status', 'APPROVED', 'deed_id', v_deed_id, 'reviewed_by_serial', v_rev_serial, 'group_anchor_captain_id', v_req.group_anchor_captain_id, 'same_district', (v_req_dist IS NOT NULL AND v_anchor_dist IS NOT NULL AND v_req_dist = v_anchor_dist), 'detached_children_count', v_detached, 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.review_captain_blue_group_join(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.review_captain_blue_group_join(uuid, boolean, text) TO authenticated, service_role;

-- 5. Cancel Pending Blue Join Request (Zero Penalty) + Zero-PII Pending Request Reader (Name + C- Serial ONLY)
CREATE OR REPLACE FUNCTION public.cancel_captain_blue_group_join(p_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_caller uuid := auth.uid(); v_status text; v_req_id uuid;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_status FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  UPDATE public.captain_group_join_requests SET status = 'CANCELLED', reviewed_at = now() WHERE id = p_request_id AND requester_captain_id = v_caller AND status = 'PENDING' RETURNING id INTO v_req_id;
  IF v_req_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'join_request_not_found'); END IF;
  RETURN jsonb_build_object('success', true, 'request_id', v_req_id, 'status', 'CANCELLED', 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.cancel_captain_blue_group_join(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_captain_blue_group_join(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.get_captain_blue_group_join_requests()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_caller uuid := auth.uid(); v_status text; v_incoming jsonb; v_outgoing jsonb;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_status FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', r.id, 'requester_captain_id', r.requester_captain_id, 'requester_name', rp.full_name, 'requester_serial', rp.serial_id, 'group_anchor_captain_id', r.group_anchor_captain_id, 'same_district', (rp.district_id IS NOT NULL AND ap.district_id IS NOT NULL AND rp.district_id = ap.district_id), 'created_at', r.created_at) ORDER BY r.created_at DESC), '[]'::jsonb)
  INTO v_incoming FROM public.captain_group_join_requests r JOIN public.profiles rp ON rp.id = r.requester_captain_id JOIN public.profiles ap ON ap.id = r.group_anchor_captain_id
  WHERE r.status = 'PENDING' AND r.requester_captain_id <> v_caller AND upper(coalesce(rp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = r.group_anchor_captain_id OR m.parent_captain_id = r.group_anchor_captain_id))
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id IN (r.requester_captain_id, r.group_anchor_captain_id)) OR (ub.blocker_id IN (r.requester_captain_id, r.group_anchor_captain_id) AND ub.blocked_id = v_caller));
  SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', r.id, 'group_anchor_captain_id', r.group_anchor_captain_id, 'anchor_name', ap.full_name, 'anchor_serial', ap.serial_id, 'same_district', (rp.district_id IS NOT NULL AND ap.district_id IS NOT NULL AND rp.district_id = ap.district_id), 'status', r.status, 'created_at', r.created_at) ORDER BY r.created_at DESC), '[]'::jsonb)
  INTO v_outgoing FROM public.captain_group_join_requests r JOIN public.profiles rp ON rp.id = r.requester_captain_id JOIN public.profiles ap ON ap.id = r.group_anchor_captain_id
  WHERE r.requester_captain_id = v_caller AND r.status = 'PENDING';
  RETURN jsonb_build_object('success', true, 'incoming_requests', v_incoming, 'outgoing_requests', v_outgoing, 'contains_pii', false);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_blue_group_join_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_blue_group_join_requests() TO authenticated, service_role;

-- 6. Narrow Exception Handling in claim_captain_referral (RIDER flow 100% preserved)
CREATE OR REPLACE FUNCTION public.claim_captain_referral(p_captain_ref text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE
  v_caller_id uuid := auth.uid(); v_caller_role text; v_caller_status text; v_captain RECORD;
  v_existing_id uuid; v_existing_name text; v_existing_serial text; v_clean_ref text := trim(coalesce(p_captain_ref, ''));
BEGIN
  IF v_caller_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')) INTO v_caller_role, v_caller_status FROM public.profiles WHERE id = v_caller_id;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'profile_not_found'); END IF;
  IF v_caller_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_caller_role NOT IN ('RIDER', 'CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'role_not_eligible'); END IF;
  IF v_clean_ref = '' THEN RETURN jsonb_build_object('success', false, 'error', 'missing_referral_ref'); END IF;
  SELECT id, full_name, serial_id, upper(coalesce(status::text, 'ACTIVE')) AS captain_status INTO v_captain FROM public.profiles WHERE ((serial_id IS NOT NULL AND lower(serial_id) = lower(v_clean_ref)) OR id::text = v_clean_ref) AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER') LIMIT 1;
  IF v_captain.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'captain_not_found'); END IF;
  IF v_captain.captain_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_account_restricted'); END IF;
  IF v_captain.id = v_caller_id THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_refer_self'); END IF;
  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller_id AND ub.blocked_id = v_captain.id) OR (ub.blocker_id = v_captain.id AND ub.blocked_id = v_caller_id)) THEN RETURN jsonb_build_object('success', false, 'error', 'user_block_active'); END IF;
  IF v_caller_role IN ('CAPTAIN', 'DRIVER') THEN
    IF EXISTS (SELECT 1 FROM public.captain_peer_invitations WHERE invitee_captain_id = v_caller_id) THEN RETURN jsonb_build_object('success', false, 'error', 'invite_link_already_used', 'referred_role', v_caller_role); END IF;
    BEGIN INSERT INTO public.captain_peer_invitations (inviter_captain_id, invitee_captain_id) VALUES (v_captain.id, v_caller_id);
    EXCEPTION WHEN unique_violation THEN RETURN jsonb_build_object('success', false, 'error', 'invite_link_already_used', 'referred_role', v_caller_role);
      WHEN raise_exception THEN IF SQLERRM = 'captain_peer_cycle_blocked' THEN RETURN jsonb_build_object('success', false, 'error', 'captain_peer_cycle_blocked', 'referred_role', v_caller_role); END IF; RAISE; END;
    INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, status) VALUES (v_caller_id, v_captain.id, 'PENDING_CONSENT') ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('success', true, 'status', 'pending_group_consent', 'referred_role', v_caller_role, 'captain_id', v_captain.id, 'captain_name', public.mask_display_name(v_captain.full_name), 'captain_serial', v_captain.serial_id);
  END IF;
  SELECT r.captain_id, p.full_name, p.serial_id INTO v_existing_id, v_existing_name, v_existing_serial FROM public.captain_rider_referrals r JOIN public.profiles p ON p.id = r.captain_id WHERE r.rider_id = v_caller_id AND r.unlinked_at IS NULL;
  IF v_existing_id IS NOT NULL THEN
    IF v_existing_id = v_captain.id THEN RETURN jsonb_build_object('success', true, 'status', 'already_linked_to_this_captain', 'referred_role', v_caller_role, 'captain_id', v_captain.id, 'captain_name', v_captain.full_name, 'captain_serial', v_captain.serial_id); END IF;
    RETURN jsonb_build_object('success', false, 'error', 'already_linked_to_other_captain', 'existing_captain_id', v_existing_id, 'existing_captain_name', v_existing_name, 'existing_captain_serial', v_existing_serial);
  END IF;
  IF EXISTS (SELECT 1 FROM public.captain_rider_referrals r WHERE r.rider_id = v_caller_id) THEN RETURN jsonb_build_object('success', false, 'error', 'invite_link_already_used'); END IF;
  INSERT INTO public.captain_rider_referrals (captain_id, rider_id, created_at) VALUES (v_captain.id, v_caller_id, now());
  INSERT INTO public.rider_favorite_captains (rider_id, captain_id, created_at) VALUES (v_caller_id, v_captain.id, now()) ON CONFLICT (rider_id, captain_id) DO NOTHING;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'rider_favorite_captains' AND column_name = 'source') THEN
    UPDATE public.rider_favorite_captains SET source = 'REFERRAL_LINK' WHERE rider_id = v_caller_id AND captain_id = v_captain.id AND source = 'MANUAL';
  END IF;
  RETURN jsonb_build_object('success', true, 'status', 'newly_linked', 'referred_role', v_caller_role, 'captain_id', v_captain.id, 'captain_name', v_captain.full_name, 'captain_serial', v_captain.serial_id);
END; $fn$;
REVOKE ALL ON FUNCTION public.claim_captain_referral(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_captain_referral(text) TO authenticated, service_role;

COMMIT;
