-- Migration #10: 20261221020000_restructuring_captain_peer_linking_and_groups.sql
-- V2.37: Captain Peer Linking, Sliding 3-Layer Groups (A->B->C), Legal Consent Registry, & Phone-Leak Cut.
-- LAW (99): 100% ADDITIVE / ZERO DROP / ZERO TOUCH TO TRIPS, ?wg=, CO-RIDE, WALLET.
BEGIN;
-- 1. Separated Immutable Birth Record for Captain-to-Captain Invitations
CREATE TABLE IF NOT EXISTS public.captain_peer_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inviter_captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  invitee_captain_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  qualification_stage text NOT NULL DEFAULT 'REGISTERED' CHECK (qualification_stage IN ('REGISTERED', 'ACTIVE', 'BRONZE_QUALIFIED')),
  stage1_activated_at timestamptz,
  stage2_bronze_qualified_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_captain_peer_no_self CHECK (inviter_captain_id <> invitee_captain_id)
);
CREATE INDEX IF NOT EXISTS idx_captain_peer_invitations_inviter ON public.captain_peer_invitations (inviter_captain_id, created_at DESC);
ALTER TABLE public.captain_peer_invitations ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public.captain_peer_invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.captain_peer_invitations TO authenticated; GRANT ALL ON public.captain_peer_invitations TO service_role;
DROP POLICY IF EXISTS captain_peer_invitations_own_read ON public.captain_peer_invitations;
CREATE POLICY captain_peer_invitations_own_read ON public.captain_peer_invitations FOR SELECT TO authenticated USING (inviter_captain_id = auth.uid() OR invitee_captain_id = auth.uid());

CREATE OR REPLACE FUNCTION public.guard_captain_peer_invitation_cycle()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_up1 uuid; v_up2 uuid; v_up3 uuid;
BEGIN
  SELECT inviter_captain_id INTO v_up1 FROM public.captain_peer_invitations WHERE invitee_captain_id = NEW.inviter_captain_id;
  IF v_up1 = NEW.invitee_captain_id THEN RAISE EXCEPTION 'captain_peer_cycle_blocked'; END IF;
  IF v_up1 IS NOT NULL THEN
    SELECT inviter_captain_id INTO v_up2 FROM public.captain_peer_invitations WHERE invitee_captain_id = v_up1;
    IF v_up2 = NEW.invitee_captain_id THEN RAISE EXCEPTION 'captain_peer_cycle_blocked'; END IF;
    IF v_up2 IS NOT NULL THEN
      SELECT inviter_captain_id INTO v_up3 FROM public.captain_peer_invitations WHERE invitee_captain_id = v_up2;
      IF v_up3 = NEW.invitee_captain_id THEN RAISE EXCEPTION 'captain_peer_cycle_blocked'; END IF;
    END IF;
  END IF;
  RETURN NEW;
END; $fn$;
DROP TRIGGER IF EXISTS trg_guard_captain_peer_cycle ON public.captain_peer_invitations;
CREATE TRIGGER trg_guard_captain_peer_cycle BEFORE INSERT ON public.captain_peer_invitations FOR EACH ROW EXECUTE FUNCTION public.guard_captain_peer_invitation_cycle();
-- 2. Append-Only Legal Consent Registry for "My Records" (Jordan Law 24/2023)
CREATE TABLE IF NOT EXISTS public.captain_legal_consent_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  deed_id text NOT NULL UNIQUE,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  captain_serial_id text NOT NULL,
  consent_type text NOT NULL CHECK (consent_type IN ('CAPTAIN_GROUP_JOIN_CONSENT_GRANTED', 'CAPTAIN_GROUP_LEFT_OR_SWITCHED')),
  consent_version text NOT NULL DEFAULT 'V1.0',
  parent_captain_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  declaration_text_ar text NOT NULL,
  declaration_text_en text NOT NULL,
  verification_method text NOT NULL DEFAULT 'EXPLICIT_IN_APP_CONSENT',
  recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_captain_legal_consent_captain ON public.captain_legal_consent_records (captain_id, recorded_at DESC);
ALTER TABLE public.captain_legal_consent_records ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public.captain_legal_consent_records FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.captain_legal_consent_records TO authenticated; GRANT ALL ON public.captain_legal_consent_records TO service_role;
DROP POLICY IF EXISTS captain_legal_consent_own_read ON public.captain_legal_consent_records; CREATE POLICY captain_legal_consent_own_read ON public.captain_legal_consent_records FOR SELECT TO authenticated USING (captain_id = auth.uid());

CREATE OR REPLACE FUNCTION public.prevent_captain_legal_consent_mutation()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
BEGIN RAISE EXCEPTION 'captain_legal_consent_records_are_immutable'; END; $fn$;
DROP TRIGGER IF EXISTS trg_immutable_captain_legal_consent ON public.captain_legal_consent_records;
CREATE TRIGGER trg_immutable_captain_legal_consent BEFORE UPDATE OR DELETE ON public.captain_legal_consent_records FOR EACH ROW EXECUTE FUNCTION public.prevent_captain_legal_consent_mutation();
-- 3. Sliding 3-Layer Captain Advertising Groups (Zero Spread Restriction, O(1) Reads)
CREATE TABLE IF NOT EXISTS public.captain_group_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  parent_captain_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  grandparent_captain_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'PENDING_CONSENT' CHECK (status IN ('PENDING_CONSENT', 'ACTIVE', 'LEFT', 'SWITCHED')),
  consent_record_id uuid REFERENCES public.captain_legal_consent_records(id) ON DELETE RESTRICT,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz,
  CONSTRAINT chk_captain_group_no_self CHECK (parent_captain_id IS DISTINCT FROM captain_id AND grandparent_captain_id IS DISTINCT FROM captain_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_captain_group_one_live ON public.captain_group_memberships (captain_id) WHERE status IN ('PENDING_CONSENT', 'ACTIVE');
CREATE INDEX IF NOT EXISTS idx_captain_group_parent_active ON public.captain_group_memberships (parent_captain_id) WHERE status = 'ACTIVE';
CREATE INDEX IF NOT EXISTS idx_captain_group_grandparent_active ON public.captain_group_memberships (grandparent_captain_id) WHERE status = 'ACTIVE';
ALTER TABLE public.captain_group_memberships ENABLE ROW LEVEL SECURITY; REVOKE ALL ON public.captain_group_memberships FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.captain_group_memberships TO authenticated; GRANT ALL ON public.captain_group_memberships TO service_role;
DROP POLICY IF EXISTS captain_group_memberships_own_read ON public.captain_group_memberships; CREATE POLICY captain_group_memberships_own_read ON public.captain_group_memberships FOR SELECT TO authenticated USING (captain_id = auth.uid());
-- 4. Root-Cause Cleanup: Soft-migrate any legacy captain rows out of captain_rider_referrals (ZERO DELETE)
DO $$ BEGIN
  IF to_regclass('public.captain_rider_referrals') IS NOT NULL THEN
    INSERT INTO public.captain_peer_invitations (inviter_captain_id, invitee_captain_id, created_at)
    SELECT r.captain_id, r.rider_id, r.created_at FROM public.captain_rider_referrals r
    JOIN public.profiles p ON p.id = r.rider_id
    WHERE upper(coalesce(p.role::text, '')) IN ('CAPTAIN', 'DRIVER') AND r.captain_id <> r.rider_id
    ON CONFLICT (invitee_captain_id) DO NOTHING;
    UPDATE public.captain_rider_referrals r
    SET unlinked_at = coalesce(r.unlinked_at, now()), unlink_reason = 'migrated_to_captain_peer_invitations'
    FROM public.profiles p WHERE p.id = r.rider_id AND upper(coalesce(p.role::text, '')) IN ('CAPTAIN', 'DRIVER') AND r.unlinked_at IS NULL;
  END IF;
END $$;
-- 5. Root-Cause Separation in claim_captain_referral: RIDER flow 100% preserved; CAPTAIN routed to peer table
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
  SELECT id, full_name, serial_id, upper(coalesce(status::text, 'ACTIVE')) AS captain_status INTO v_captain
  FROM public.profiles WHERE ((serial_id IS NOT NULL AND lower(serial_id) = lower(v_clean_ref)) OR id::text = v_clean_ref)
    AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER') LIMIT 1;
  IF v_captain.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'captain_not_found'); END IF;
  IF v_captain.captain_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_account_restricted'); END IF;
  IF v_captain.id = v_caller_id THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_refer_self'); END IF;
  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller_id AND ub.blocked_id = v_captain.id) OR (ub.blocker_id = v_captain.id AND ub.blocked_id = v_caller_id)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_block_active');
  END IF;
  IF v_caller_role IN ('CAPTAIN', 'DRIVER') THEN
    IF EXISTS (SELECT 1 FROM public.captain_peer_invitations WHERE invitee_captain_id = v_caller_id) THEN
      RETURN jsonb_build_object('success', false, 'error', 'invite_link_already_used', 'referred_role', v_caller_role);
    END IF;
    BEGIN INSERT INTO public.captain_peer_invitations (inviter_captain_id, invitee_captain_id) VALUES (v_captain.id, v_caller_id);
    EXCEPTION WHEN OTHERS THEN RETURN jsonb_build_object('success', false, 'error', 'captain_peer_cycle_blocked', 'referred_role', v_caller_role); END;
    INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, status) VALUES (v_caller_id, v_captain.id, 'PENDING_CONSENT') ON CONFLICT DO NOTHING;
    RETURN jsonb_build_object('success', true, 'status', 'pending_group_consent', 'referred_role', v_caller_role,
      'captain_id', v_captain.id, 'captain_name', public.mask_display_name(v_captain.full_name), 'captain_serial', v_captain.serial_id);
  END IF;
  SELECT r.captain_id, p.full_name, p.serial_id INTO v_existing_id, v_existing_name, v_existing_serial
  FROM public.captain_rider_referrals r JOIN public.profiles p ON p.id = r.captain_id WHERE r.rider_id = v_caller_id AND r.unlinked_at IS NULL;
  IF v_existing_id IS NOT NULL THEN
    IF v_existing_id = v_captain.id THEN
      RETURN jsonb_build_object('success', true, 'status', 'already_linked_to_this_captain', 'referred_role', v_caller_role,
        'captain_id', v_captain.id, 'captain_name', v_captain.full_name, 'captain_serial', v_captain.serial_id);
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'already_linked_to_other_captain',
      'existing_captain_id', v_existing_id, 'existing_captain_name', v_existing_name, 'existing_captain_serial', v_existing_serial);
  END IF;
  IF EXISTS (SELECT 1 FROM public.captain_rider_referrals r WHERE r.rider_id = v_caller_id) THEN RETURN jsonb_build_object('success', false, 'error', 'invite_link_already_used'); END IF;
  INSERT INTO public.captain_rider_referrals (captain_id, rider_id, created_at) VALUES (v_captain.id, v_caller_id, now());
  INSERT INTO public.rider_favorite_captains (rider_id, captain_id, created_at) VALUES (v_caller_id, v_captain.id, now()) ON CONFLICT (rider_id, captain_id) DO NOTHING;
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'rider_favorite_captains' AND column_name = 'source') THEN
    UPDATE public.rider_favorite_captains SET source = 'REFERRAL_LINK' WHERE rider_id = v_caller_id AND captain_id = v_captain.id AND source = 'MANUAL';
  END IF;
  RETURN jsonb_build_object('success', true, 'status', 'newly_linked', 'referred_role', v_caller_role,
    'captain_id', v_captain.id, 'captain_name', v_captain.full_name, 'captain_serial', v_captain.serial_id);
END; $fn$;
REVOKE ALL ON FUNCTION public.claim_captain_referral(text) FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION public.claim_captain_referral(text) TO authenticated, service_role;
-- 6. Root-Cause Phone-Leak Amputation (ZERO impact on live trips, 72h ledger, or riders!)
CREATE OR REPLACE FUNCTION public.get_rider_linked_captain()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE v_role text; v_result jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RETURN jsonb_build_object('is_linked', false); END IF;
  SELECT upper(coalesce(role::text, '')) INTO v_role FROM public.profiles WHERE id = auth.uid();
  IF v_role <> 'RIDER' THEN RETURN jsonb_build_object('is_linked', false); END IF;
  SELECT jsonb_build_object('is_linked', true, 'captain_id', p.id, 'captain_name', p.full_name, 'captain_phone', p.phone,
    'captain_serial', p.serial_id, 'linked_at', r.created_at, 'rating', p.rating, 'rating_count', p.rating_count)
  INTO v_result FROM public.captain_rider_referrals r JOIN public.profiles p ON p.id = r.captain_id
  WHERE r.rider_id = auth.uid() AND r.unlinked_at IS NULL;
  RETURN coalesce(v_result, jsonb_build_object('is_linked', false));
END; $fn$;

CREATE OR REPLACE FUNCTION public.get_captain_referred_riders()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE v_riders jsonb;
BEGIN
  IF auth.uid() IS NULL THEN RETURN '[]'::jsonb; END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'rider_id', r.rider_id, 'rider_name', public.mask_display_name(p.full_name), 'rider_serial', p.serial_id,
    'referred_role', 'RIDER', 'linked_at', r.created_at, 'last_interacted_at', r.last_interacted_at,
    'is_active', (coalesce(r.last_interacted_at, r.created_at) >= (now() - INTERVAL '10 days')),
    'days_inactive', greatest(0, floor(extract(epoch from (now() - coalesce(r.last_interacted_at, r.created_at))) / 86400))::int,
    'rating', p.rating, 'rating_count', p.rating_count) ORDER BY r.created_at DESC), '[]'::jsonb)
  INTO v_riders FROM public.captain_rider_referrals r JOIN public.profiles p ON p.id = r.rider_id
  WHERE r.captain_id = auth.uid() AND r.unlinked_at IS NULL AND upper(coalesce(p.role::text, 'RIDER')) = 'RIDER';
  RETURN v_riders;
END; $fn$;

CREATE OR REPLACE FUNCTION public.get_safe_counterpart_profiles(p_user_ids uuid[])
RETURNS TABLE(id uuid, full_name text, rating numeric, rating_count integer, tier text, serial_id text, country_id integer, governorate_id integer, district_id integer, role text, phone text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $fn$
DECLARE v_caller uuid := auth.uid(); v_caller_admin boolean := public.is_admin(); v_caller_role text;
BEGIN
  IF v_caller IS NULL THEN RAISE EXCEPTION 'authentication_required'; END IF;
  IF p_user_ids IS NULL OR coalesce(array_length(p_user_ids, 1), 0) = 0 THEN RETURN; END IF;
  SELECT upper(coalesce(pr.role::text, '')) INTO v_caller_role FROM public.profiles pr WHERE pr.id = v_caller;
  RETURN QUERY SELECT p.id, p.full_name, p.rating, p.rating_count, p.tier::text, p.serial_id, p.country_id, p.governorate_id, p.district_id, p.role::text,
    CASE WHEN v_caller_admin OR p.id = v_caller
      OR EXISTS (SELECT 1 FROM public.ride_requests rr WHERE rr.accepted_captain_id IS NOT NULL AND ((rr.rider_id = v_caller AND rr.accepted_captain_id = p.id) OR (rr.accepted_captain_id = v_caller AND rr.rider_id = p.id)) AND upper(coalesce(rr.status::text, '')) IN ('ACCEPTED','ARRIVED','TRIP_ACTIVE','ACTIVE','STARTED','IN_PROGRESS','COMPLETED'))
      OR EXISTS (SELECT 1 FROM public.trips_72h_ledger tl WHERE (tl.rider_id = v_caller AND tl.captain_id = p.id) OR (tl.captain_id = v_caller AND tl.rider_id = p.id))
      OR EXISTS (SELECT 1 FROM public.rider_favorite_captains rfc WHERE rfc.rider_id = v_caller AND rfc.captain_id = p.id)
      OR (v_caller_role = 'RIDER' AND EXISTS (SELECT 1 FROM public.captain_rider_referrals crr WHERE crr.rider_id = v_caller AND crr.captain_id = p.id AND crr.unlinked_at IS NULL))
      THEN p.phone ELSE NULL::text END AS phone
  FROM public.profiles p WHERE p.id = ANY(p_user_ids) LIMIT 100;
END; $fn$;
-- 7. One-Sided Immediate Legal Consent + Sliding 3-Layer Group Join/Switch (1-Hop Grandparent Sync, O(1) Cycle Guard)
CREATE OR REPLACE FUNCTION public.accept_captain_group_invitation(p_parent_captain_ref text DEFAULT NULL, p_consent_version text DEFAULT 'V1.0')
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_caller uuid := auth.uid(); v_role text; v_serial text; v_parent_id uuid; v_grandparent_id uuid; v_clean text := trim(coalesce(p_parent_captain_ref, '')); v_deed_id text; v_consent_id uuid;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), coalesce(serial_id, left(id::text, 8)) INTO v_role, v_serial FROM public.profiles WHERE id = v_caller;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_clean <> '' THEN
    SELECT id INTO v_parent_id FROM public.profiles WHERE ((serial_id IS NOT NULL AND lower(serial_id) = lower(v_clean)) OR id::text = v_clean) AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER') LIMIT 1;
    IF v_parent_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'parent_captain_not_found'); END IF;
  ELSE SELECT parent_captain_id INTO v_parent_id FROM public.captain_group_memberships WHERE captain_id = v_caller AND status = 'PENDING_CONSENT' LIMIT 1; END IF;
  IF v_parent_id = v_caller THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_join_self'); END IF;
  IF v_parent_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_parent_id AND m.status = 'ACTIVE' AND (m.parent_captain_id = v_caller OR m.grandparent_captain_id = v_caller)) THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_group_cycle_blocked');
  END IF;
  IF v_parent_id IS NOT NULL THEN SELECT parent_captain_id INTO v_grandparent_id FROM public.captain_group_memberships WHERE captain_id = v_parent_id AND status = 'ACTIVE' LIMIT 1; END IF;
  v_deed_id := 'DEC-C2C-' || to_char(now() AT TIME ZONE 'UTC', 'YYYYMMDD') || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 6));
  INSERT INTO public.captain_legal_consent_records (deed_id, captain_id, captain_serial_id, consent_type, consent_version, parent_captain_id, declaration_text_ar, declaration_text_en)
  VALUES (v_deed_id, v_caller, v_serial, 'CAPTAIN_GROUP_JOIN_CONSENT_GRANTED', coalesce(nullif(trim(p_consent_version), ''), 'V1.0'), v_parent_id,
    'أوافق باختياري الكامل على الانضمام إلى مجموعة الكباتن الإعلانية في شبكة بينكم، وأعلم أن اسمي سيظهر في قائمة المجموعة الإعلانية وستظهر لي قائمة المجموعة في المقابل (دون كشف رقم هاتفي الشخصي)، مع احتفاظي بحقي الكامل في الانسحاب أو الانتقال لأي مجموعة أخرى في أي وقت دون أي عقوبة أو خصم.',
    'I voluntarily consent to join a Bynkcom Captain Advertising Group, acknowledging that my name and atomic ID will appear on the group list and I will view the group list in return (without exposing my personal phone number), while retaining full freedom to switch or leave anytime with zero penalty.')
  RETURNING id INTO v_consent_id;
  UPDATE public.captain_group_memberships SET status = 'SWITCHED', left_at = now() WHERE captain_id = v_caller AND status IN ('PENDING_CONSENT', 'ACTIVE');
  INSERT INTO public.captain_group_memberships (captain_id, parent_captain_id, grandparent_captain_id, status, consent_record_id) VALUES (v_caller, v_parent_id, v_grandparent_id, 'ACTIVE', v_consent_id);
  UPDATE public.captain_group_memberships SET grandparent_captain_id = v_parent_id WHERE parent_captain_id = v_caller AND status = 'ACTIVE';
  RETURN jsonb_build_object('success', true, 'status', 'ACTIVE', 'deed_id', v_deed_id, 'consent_record_id', v_consent_id, 'parent_captain_id', v_parent_id, 'grandparent_captain_id', v_grandparent_id);
END; $fn$;
REVOKE ALL ON FUNCTION public.accept_captain_group_invitation(text, text) FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION public.accept_captain_group_invitation(text, text) TO authenticated, service_role;
-- 8. Sliding 3-Layer Group List Reader (Consent-Gated, Name + Atomic ID ONLY, ZERO Phone Numbers)
CREATE OR REPLACE FUNCTION public.get_my_captain_advertising_group()
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_caller uuid := auth.uid(); v_active boolean; v_members jsonb;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT EXISTS (SELECT 1 FROM public.captain_group_memberships WHERE captain_id = v_caller AND status = 'ACTIVE' AND consent_record_id IS NOT NULL) INTO v_active;
  IF NOT v_active THEN RETURN jsonb_build_object('success', true, 'consent_required', true, 'members', '[]'::jsonb); END IF;
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'captain_id', m.captain_id, 'display_name', p.full_name, 'serial_id', p.serial_id,
    'relative_layer', CASE WHEN m.captain_id = v_caller THEN 1 WHEN m.parent_captain_id = v_caller THEN 2 ELSE 3 END,
    'joined_at', m.joined_at) ORDER BY CASE WHEN m.captain_id = v_caller THEN 1 WHEN m.parent_captain_id = v_caller THEN 2 ELSE 3 END, m.joined_at DESC), '[]'::jsonb)
  INTO v_members FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_caller OR m.parent_captain_id = v_caller OR m.grandparent_captain_id = v_caller);
  RETURN jsonb_build_object('success', true, 'consent_required', false, 'max_layers', 3, 'members', v_members);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_my_captain_advertising_group() FROM PUBLIC, anon; GRANT EXECUTE ON FUNCTION public.get_my_captain_advertising_group() TO authenticated, service_role;
COMMIT;
-- INSTANT ROLLBACK: Re-apply claim_captain_referral from 20261218080000 and read RPCs from 20261207130000; new tables stay harmlessly isolated.
