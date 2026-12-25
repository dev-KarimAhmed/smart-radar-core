-- Migration #25: 20261223050000_restructuring_blue_join_expiry_hardening.sql
-- V2.51: 7-Day Automatic Expiry (EXPIRED) on Pending Blue Join Requests (Captain-to-Captain Linking ONLY).
-- Prevents stale forgotten Blue Join requests from being approved weeks later and auto-signing "My Records".
-- LAW (99): 100% ADDITIVE / ZERO DROP TABLE OR COLUMN / ZERO TOUCH TO PHASE 1, WALLET 5/10/20/25/50+48h, TRIPS, UI, CSS.
BEGIN;

-- 1. Add 7-day expiry column & extend status CHECK to include 'EXPIRED' (ZERO DROP TABLE/COLUMN)
ALTER TABLE public.captain_group_join_requests
  ADD COLUMN IF NOT EXISTS expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '7 days');

DO $$
DECLARE v_con text;
BEGIN
  FOR v_con IN
    SELECT c.conname FROM pg_constraint c
    WHERE c.conrelid = 'public.captain_group_join_requests'::regclass
      AND c.contype = 'c'
      AND pg_get_constraintdef(c.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE public.captain_group_join_requests DROP CONSTRAINT %I', v_con);
  END LOOP;
  ALTER TABLE public.captain_group_join_requests
    ADD CONSTRAINT chk_captain_blue_join_status
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED'));
END $$;

CREATE INDEX IF NOT EXISTS idx_captain_blue_join_pending_expiry
  ON public.captain_group_join_requests (status, expires_at) WHERE status = 'PENDING';

-- 2. Upgrade Blue Join Request v2 (sets 7-day expiry & auto-expires stale pending rows before upsert)
CREATE OR REPLACE FUNCTION public.request_captain_blue_group_join_v2(p_target_member_ref text, p_target_layer text DEFAULT 'GREEN')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_caller_dist integer;
  v_clean text := trim(coalesce(p_target_member_ref, '')); v_layer text := upper(trim(coalesce(p_target_layer, 'GREEN')));
  v_target_id uuid; v_target_status text; v_target_parent uuid; v_anchor_id uuid; v_anchor_status text; v_anchor_dist integer;
  v_has_cycle boolean := false; v_req_id uuid; v_same_dist boolean := false; v_exp timestamptz := now() + INTERVAL '7 days';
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

  UPDATE public.captain_group_join_requests SET status = 'EXPIRED', reviewed_at = now()
  WHERE requester_captain_id = v_caller AND group_anchor_captain_id = v_anchor_id AND status = 'PENDING' AND expires_at <= now();

  INSERT INTO public.captain_group_join_requests (requester_captain_id, target_member_captain_id, group_anchor_captain_id, status, expires_at)
  VALUES (v_caller, v_target_id, v_anchor_id, 'PENDING', v_exp)
  ON CONFLICT (requester_captain_id, group_anchor_captain_id) WHERE status = 'PENDING'
  DO UPDATE SET target_member_captain_id = EXCLUDED.target_member_captain_id, expires_at = EXCLUDED.expires_at RETURNING id INTO v_req_id;

  v_same_dist := (v_caller_dist IS NOT NULL AND v_anchor_dist IS NOT NULL AND v_caller_dist = v_anchor_dist);
  RETURN jsonb_build_object('success', true, 'request_id', v_req_id, 'status', 'PENDING', 'target_layer', v_layer, 'group_anchor_captain_id', v_anchor_id, 'same_district', v_same_dist, 'district_mismatch_warning', (NOT v_same_dist), 'requester_district_id', v_caller_dist, 'anchor_district_id', v_anchor_dist, 'expires_at', v_exp, 'expires_in_days', 7, 'requires_founder', false, 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.request_captain_blue_group_join_v2(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.request_captain_blue_group_join_v2(text, text) TO authenticated, service_role;

-- 3. Upgrade Blue Join Review (rejects & marks EXPIRED if past 7-day window; zero auto-sign on stale requests)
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
  IF v_req.expires_at <= now() THEN
    UPDATE public.captain_group_join_requests SET status = 'EXPIRED', reviewed_at = now() WHERE id = v_req.id;
    RETURN jsonb_build_object('success', false, 'error', 'join_request_expired', 'status', 'EXPIRED', 'penalty_applied', 0);
  END IF;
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

-- 4. Upgrade Zero-PII Pending Request Reader (excludes expired requests > 7d & returns expires_at)
CREATE OR REPLACE FUNCTION public.get_captain_blue_group_join_requests()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_caller uuid := auth.uid(); v_status text; v_incoming jsonb; v_outgoing jsonb;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_status FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', r.id, 'requester_captain_id', r.requester_captain_id, 'requester_name', rp.full_name, 'requester_serial', rp.serial_id, 'group_anchor_captain_id', r.group_anchor_captain_id, 'same_district', (rp.district_id IS NOT NULL AND ap.district_id IS NOT NULL AND rp.district_id = ap.district_id), 'expires_at', r.expires_at, 'created_at', r.created_at) ORDER BY r.created_at DESC), '[]'::jsonb)
  INTO v_incoming FROM public.captain_group_join_requests r JOIN public.profiles rp ON rp.id = r.requester_captain_id JOIN public.profiles ap ON ap.id = r.group_anchor_captain_id
  WHERE r.status = 'PENDING' AND r.expires_at > now() AND r.requester_captain_id <> v_caller AND upper(coalesce(rp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = r.group_anchor_captain_id OR m.parent_captain_id = r.group_anchor_captain_id))
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id IN (r.requester_captain_id, r.group_anchor_captain_id)) OR (ub.blocker_id IN (r.requester_captain_id, r.group_anchor_captain_id) AND ub.blocked_id = v_caller));

  SELECT coalesce(jsonb_agg(jsonb_build_object('request_id', r.id, 'group_anchor_captain_id', r.group_anchor_captain_id, 'anchor_name', ap.full_name, 'anchor_serial', ap.serial_id, 'same_district', (rp.district_id IS NOT NULL AND ap.district_id IS NOT NULL AND rp.district_id = ap.district_id), 'status', r.status, 'expires_at', r.expires_at, 'created_at', r.created_at) ORDER BY r.created_at DESC), '[]'::jsonb)
  INTO v_outgoing FROM public.captain_group_join_requests r JOIN public.profiles rp ON rp.id = r.requester_captain_id JOIN public.profiles ap ON ap.id = r.group_anchor_captain_id
  WHERE r.requester_captain_id = v_caller AND r.status = 'PENDING' AND r.expires_at > now()
    AND upper(coalesce(ap.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id = r.group_anchor_captain_id) OR (ub.blocker_id = r.group_anchor_captain_id AND ub.blocked_id = v_caller));

  RETURN jsonb_build_object('success', true, 'incoming_requests', v_incoming, 'outgoing_requests', v_outgoing, 'contains_pii', false);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_blue_group_join_requests() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_blue_group_join_requests() TO authenticated, service_role;

COMMIT;
