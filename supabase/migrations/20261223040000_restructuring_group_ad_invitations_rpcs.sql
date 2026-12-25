-- Migration #24: 20261223040000_restructuring_group_ad_invitations_rpcs.sql
-- V2.50 (Bridge B, Part 2): Send, Individual Accept/Reject, Cancel, & Zero-PII Inbox/Active-Ads RPCs
-- Rules: Cross-Group Same-District Only, Individual Captain Accept/Reject ONLY, Anti-Spam (20/day, 7d expiry, no re-invite after reject),
--        Zero Phones (Name + C- Serial ONLY), Zero Third Layer, Zero Touch to My Records or Corporate Wallet.
-- LAW (99): 100% ADDITIVE / ZERO DROP / ZERO TRIGGER ON ride_requests / FLAG OFF.
BEGIN;

-- 1. Send Cross-Group Same-District Captain Ad Invitation (fans out individual PENDING invites per eligible target member)
CREATE OR REPLACE FUNCTION public.send_captain_group_ad_invitation(
  p_ad_id uuid, p_ad_source text, p_target_group_anchor_id uuid
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_district_id integer;
  v_src text := upper(trim(coalesce(p_ad_source, ''))); v_sender_anchor uuid;
  v_daily_sent integer := 0; v_target_members integer := 0; v_sent_count integer := 0;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF p_ad_id IS NULL OR p_target_group_anchor_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'missing_invitation_parameters'); END IF;
  IF v_src NOT IN ('CAPTAIN_SELF_AD', 'CAPTAIN_MARKETER_CAMPAIGN') THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_ad_source'); END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id INTO v_role, v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_district_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_required', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;

  SELECT coalesce(m.parent_captain_id, m.captain_id) INTO v_sender_anchor FROM public.captain_group_memberships m
  WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL LIMIT 1;
  IF v_sender_anchor IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'sender_group_consent_required'); END IF;

  IF NOT public.is_captain_group_ad_eligible(p_ad_id, v_src, v_district_id) THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_ad_not_eligible_in_district', 'ad_id', p_ad_id, 'ad_source', v_src);
  END IF;
  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id = p_target_group_anchor_id) OR (ub.blocker_id = p_target_group_anchor_id AND ub.blocked_id = v_caller)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_block_active');
  END IF;

  SELECT count(DISTINCT (ad_id, target_group_anchor_id, date_trunc('minute', created_at)))::int INTO v_daily_sent
  FROM public.captain_group_ad_invitations WHERE sender_captain_id = v_caller AND created_at >= (now() - INTERVAL '24 hours');
  IF v_daily_sent >= 20 THEN RETURN jsonb_build_object('success', false, 'error', 'daily_ad_invitation_cap_reached', 'daily_cap', 20); END IF;

  SELECT count(DISTINCT m.captain_id)::int INTO v_target_members
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
    AND (m.captain_id = p_target_group_anchor_id OR m.parent_captain_id = p_target_group_anchor_id)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND p.district_id = v_district_id
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = p_target_group_anchor_id AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id = p_target_group_anchor_id));
  IF v_target_members < 2 THEN
    RETURN jsonb_build_object('success', false, 'error', 'target_group_requires_two_same_district_members', 'same_district_members_count', v_target_members, 'wallet_scope', 'HOME_DISTRICT_ONLY');
  END IF;

  INSERT INTO public.captain_group_ad_invitations (ad_id, ad_source, sender_captain_id, sender_group_anchor_id, target_group_anchor_id, recipient_captain_id, district_id, status, expires_at)
  SELECT DISTINCT p_ad_id, v_src, v_caller, v_sender_anchor, p_target_group_anchor_id, m.captain_id, v_district_id, 'PENDING', (now() + INTERVAL '7 days')
  FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL
    AND (m.captain_id = p_target_group_anchor_id OR m.parent_captain_id = p_target_group_anchor_id)
    AND m.captain_id <> v_caller AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND p.district_id = v_district_id
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id IN (v_caller, p_target_group_anchor_id) AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id IN (v_caller, p_target_group_anchor_id)))
    AND NOT EXISTS (SELECT 1 FROM public.captain_group_ad_participations gp WHERE gp.captain_id = m.captain_id AND gp.campaign_id = p_ad_id AND gp.group_anchor_captain_id = p_target_group_anchor_id AND gp.status = 'OPTED_IN')
    AND NOT EXISTS (SELECT 1 FROM public.captain_group_ad_invitations prev WHERE prev.ad_id = p_ad_id AND prev.target_group_anchor_id = p_target_group_anchor_id AND prev.recipient_captain_id = m.captain_id AND prev.status = 'REJECTED')
  ON CONFLICT (ad_id, target_group_anchor_id, recipient_captain_id) WHERE status = 'PENDING' DO NOTHING;
  GET DIAGNOSTICS v_sent_count = ROW_COUNT;

  IF v_sent_count = 0 THEN RETURN jsonb_build_object('success', false, 'error', 'no_eligible_recipients_available', 'sent_count', 0); END IF;
  RETURN jsonb_build_object('success', true, 'ad_id', p_ad_id, 'ad_source', v_src, 'target_group_anchor_id', p_target_group_anchor_id,
    'district_id', v_district_id, 'sent_count', v_sent_count, 'expires_in_days', 7, 'creates_third_layer', false, 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.send_captain_group_ad_invitation(uuid, text, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.send_captain_group_ad_invitation(uuid, text, uuid) TO authenticated, service_role;

-- 2. Individual Captain Accept/Reject RPC (STRICTLY recipient_captain_id = auth.uid() ONLY; Advisory Lock on 1:1 Capacity)
CREATE OR REPLACE FUNCTION public.respond_captain_group_ad_invitation(p_invitation_id uuid, p_accept boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_district_id integer;
  v_inv RECORD; v_is_member boolean := false; v_members_cnt integer := 0; v_used integer := 0;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF p_invitation_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'invitation_id_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id INTO v_role, v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;

  SELECT * INTO v_inv FROM public.captain_group_ad_invitations WHERE id = p_invitation_id AND recipient_captain_id = v_caller FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'invitation_not_found_or_not_recipient'); END IF;
  IF v_inv.status <> 'PENDING' THEN RETURN jsonb_build_object('success', false, 'error', 'invitation_already_processed', 'status', v_inv.status); END IF;
  IF v_inv.expires_at <= now() THEN
    UPDATE public.captain_group_ad_invitations SET status = 'EXPIRED', responded_at = now() WHERE id = v_inv.id;
    RETURN jsonb_build_object('success', false, 'error', 'invitation_expired', 'status', 'EXPIRED', 'penalty_applied', 0);
  END IF;

  IF NOT coalesce(p_accept, false) THEN
    UPDATE public.captain_group_ad_invitations SET status = 'REJECTED', responded_at = now() WHERE id = v_inv.id;
    RETURN jsonb_build_object('success', true, 'invitation_id', v_inv.id, 'ad_id', v_inv.ad_id, 'status', 'REJECTED', 'blocks_rider_phones', false, 'individual_decision_only', true, 'penalty_applied', 0);
  END IF;

  IF v_district_id IS NULL OR v_district_id <> v_inv.district_id THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_mismatch', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;
  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id IN (v_inv.sender_captain_id, v_inv.target_group_anchor_id)) OR (ub.blocker_id IN (v_inv.sender_captain_id, v_inv.target_group_anchor_id) AND ub.blocked_id = v_caller)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_block_active');
  END IF;
  SELECT EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_inv.target_group_anchor_id OR m.parent_captain_id = v_inv.target_group_anchor_id)) INTO v_is_member;
  IF NOT v_is_member THEN RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member'); END IF;
  IF NOT public.is_captain_group_ad_eligible(v_inv.ad_id, v_inv.ad_source, v_district_id) THEN RETURN jsonb_build_object('success', false, 'error', 'captain_ad_not_eligible_in_district'); END IF;

  PERFORM pg_advisory_xact_lock(hashtext('grp_wallet:' || v_inv.target_group_anchor_id::text || ':' || v_district_id::text));

  SELECT count(DISTINCT m.captain_id)::int INTO v_members_cnt FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_inv.target_group_anchor_id OR m.parent_captain_id = v_inv.target_group_anchor_id)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND p.district_id = v_district_id
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id IN (v_caller, v_inv.target_group_anchor_id) AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id IN (v_caller, v_inv.target_group_anchor_id)));
  IF v_members_cnt < 2 THEN RETURN jsonb_build_object('success', false, 'error', 'group_wallet_requires_two_same_district_members', 'wallet_capacity', 0); END IF;

  SELECT count(DISTINCT part.campaign_id)::int INTO v_used FROM public.captain_group_ad_participations part JOIN public.profiles pp ON pp.id = part.captain_id
  WHERE part.group_anchor_captain_id = v_inv.target_group_anchor_id AND part.district_id = v_district_id AND part.status = 'OPTED_IN' AND part.campaign_id <> v_inv.ad_id
    AND upper(coalesce(pp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND public.is_captain_group_ad_eligible(part.campaign_id, part.ad_source, v_district_id);
  IF v_used >= v_members_cnt THEN RETURN jsonb_build_object('success', false, 'error', 'group_wallet_capacity_reached', 'used', v_used, 'wallet_capacity', v_members_cnt, 'penalty_applied', 0); END IF;

  INSERT INTO public.captain_group_ad_participations (captain_id, campaign_id, group_anchor_captain_id, district_id, ad_source, status, updated_at)
  VALUES (v_caller, v_inv.ad_id, v_inv.target_group_anchor_id, v_district_id, v_inv.ad_source, 'OPTED_IN', now())
  ON CONFLICT (captain_id, campaign_id, group_anchor_captain_id) DO UPDATE SET district_id = EXCLUDED.district_id, ad_source = EXCLUDED.ad_source, status = 'OPTED_IN', updated_at = now();
  UPDATE public.captain_group_ad_invitations SET status = 'ACCEPTED', responded_at = now() WHERE id = v_inv.id;

  RETURN jsonb_build_object('success', true, 'invitation_id', v_inv.id, 'ad_id', v_inv.ad_id, 'ad_source', v_inv.ad_source,
    'group_anchor_captain_id', v_inv.target_group_anchor_id, 'district_id', v_district_id, 'status', 'ACCEPTED',
    'used', v_used + 1, 'wallet_capacity', v_members_cnt, 'individual_decision_only', true, 'deducts_corporate_wallet', false, 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.respond_captain_group_ad_invitation(uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.respond_captain_group_ad_invitation(uuid, boolean) TO authenticated, service_role;

-- 3. Sender Cancel Pending Ad Invitation (Zero Penalty)
CREATE OR REPLACE FUNCTION public.cancel_captain_group_ad_invitation(p_invitation_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_caller uuid := auth.uid(); v_status text; v_id uuid;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')) INTO v_status FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  UPDATE public.captain_group_ad_invitations SET status = 'CANCELLED', responded_at = now()
  WHERE id = p_invitation_id AND sender_captain_id = v_caller AND status = 'PENDING' RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'invitation_not_found'); END IF;
  RETURN jsonb_build_object('success', true, 'invitation_id', v_id, 'status', 'CANCELLED', 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.cancel_captain_group_ad_invitation(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_captain_group_ad_invitation(uuid) TO authenticated, service_role;

-- 4. Zero-PII Inbox (Incoming/Outgoing Pending Invitations) + Active Group Wallet Ads Reader (Name + C- Serial ONLY)
CREATE OR REPLACE FUNCTION public.get_captain_group_ad_inbox_and_active_ads(p_group_anchor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_status text; v_district_id integer; v_anchor uuid; v_is_member boolean := false;
  v_incoming jsonb := '[]'::jsonb; v_outgoing jsonb := '[]'::jsonb; v_active_ads jsonb := '[]'::jsonb;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(status::text, 'ACTIVE')), district_id INTO v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'invitation_id', i.id, 'ad_id', i.ad_id, 'ad_source', i.ad_source, 'sender_captain_id', i.sender_captain_id,
    'sender_name', sp.full_name, 'sender_serial', sp.serial_id, 'target_group_anchor_id', i.target_group_anchor_id,
    'district_id', i.district_id, 'expires_at', i.expires_at, 'created_at', i.created_at
  ) ORDER BY i.created_at DESC), '[]'::jsonb) INTO v_incoming
  FROM public.captain_group_ad_invitations i JOIN public.profiles sp ON sp.id = i.sender_captain_id
  WHERE i.recipient_captain_id = v_caller AND i.status = 'PENDING' AND i.expires_at > now()
    AND upper(coalesce(sp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id = i.sender_captain_id) OR (ub.blocker_id = i.sender_captain_id AND ub.blocked_id = v_caller));

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'invitation_id', i.id, 'ad_id', i.ad_id, 'ad_source', i.ad_source, 'recipient_captain_id', i.recipient_captain_id,
    'recipient_name', rp.full_name, 'recipient_serial', rp.serial_id, 'target_group_anchor_id', i.target_group_anchor_id,
    'district_id', i.district_id, 'status', i.status, 'expires_at', i.expires_at, 'created_at', i.created_at
  ) ORDER BY i.created_at DESC), '[]'::jsonb) INTO v_outgoing
  FROM public.captain_group_ad_invitations i JOIN public.profiles rp ON rp.id = i.recipient_captain_id
  WHERE i.sender_captain_id = v_caller AND i.status = 'PENDING' AND i.expires_at > now();

  v_anchor := coalesce(p_group_anchor_id, v_caller);
  SELECT EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)) INTO v_is_member;
  IF v_is_member AND v_district_id IS NOT NULL THEN
    SELECT coalesce(jsonb_agg(jsonb_build_object('ad_id', t.campaign_id, 'ad_source', t.ad_source, 'participants_count', t.participants_count, 'caller_opted_in', t.caller_opted_in, 'last_updated_at', t.last_updated_at) ORDER BY t.last_updated_at DESC), '[]'::jsonb)
    INTO v_active_ads FROM (
      SELECT part.campaign_id, max(part.ad_source) AS ad_source, count(DISTINCT part.captain_id)::int AS participants_count,
             bool_or(part.captain_id = v_caller) AS caller_opted_in, max(part.updated_at) AS last_updated_at
      FROM public.captain_group_ad_participations part JOIN public.profiles pp ON pp.id = part.captain_id
      WHERE part.group_anchor_captain_id = v_anchor AND part.district_id = v_district_id AND part.status = 'OPTED_IN'
        AND upper(coalesce(pp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
        AND public.is_captain_group_ad_eligible(part.campaign_id, part.ad_source, v_district_id)
      GROUP BY part.campaign_id
    ) t;
  END IF;

  RETURN jsonb_build_object('success', true, 'group_anchor_captain_id', v_anchor, 'incoming_invitations', v_incoming, 'outgoing_invitations', v_outgoing, 'active_group_ads', v_active_ads, 'contains_pii', false);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_group_ad_inbox_and_active_ads(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_group_ad_inbox_and_active_ads(uuid) TO authenticated, service_role;

COMMIT;
