-- Migration #23: 20261223030000_restructuring_group_ad_invitations_schema.sql
-- V2.50 (Bridge B, Part 1): Captain Group Ad Invitations Schema + Captain-Only Ad Eligibility + Hardened Participation
-- Rules: HOME_DISTRICT_ONLY, Captain Ads ONLY (blocks corporate 5/10/20/25/50 ads), Individual Captain Accept/Reject ONLY,
--        Advisory-Lock Race Protection on 1:1 Capacity, & Closed OPTED_OUT Pollution Hole.
-- LAW (99): 100% ADDITIVE / ZERO DROP TABLE OR COLUMN / ZERO TRIGGER ON ride_requests / FLAG OFF.
BEGIN;

-- 1. Additive ad_source tag on captain_group_ad_participations (supports Captain Self-Ads & Captain Marketer Ads)
ALTER TABLE public.captain_group_ad_participations
  ADD COLUMN IF NOT EXISTS ad_source text NOT NULL DEFAULT 'CAPTAIN_MARKETER_CAMPAIGN';
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_captain_group_ad_part_source' AND conrelid = 'public.captain_group_ad_participations'::regclass) THEN
    ALTER TABLE public.captain_group_ad_participations
      ADD CONSTRAINT chk_captain_group_ad_part_source CHECK (ad_source IN ('CAPTAIN_SELF_AD', 'CAPTAIN_MARKETER_CAMPAIGN'));
  END IF;
END $$;

-- 2. Captain Group Ad Invitations Table (Cross-Group Same-District Invites; Individual Recipient Accept/Reject ONLY)
CREATE TABLE IF NOT EXISTS public.captain_group_ad_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  ad_id uuid NOT NULL,
  ad_source text NOT NULL CHECK (ad_source IN ('CAPTAIN_SELF_AD', 'CAPTAIN_MARKETER_CAMPAIGN')),
  sender_captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sender_group_anchor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_group_anchor_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  recipient_captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  district_id integer NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACCEPTED', 'REJECTED', 'CANCELLED', 'EXPIRED')),
  expires_at timestamptz NOT NULL DEFAULT (now() + INTERVAL '7 days'),
  created_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  CONSTRAINT chk_group_ad_inv_no_self CHECK (sender_captain_id <> recipient_captain_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_group_ad_inv_one_pending
  ON public.captain_group_ad_invitations (ad_id, target_group_anchor_id, recipient_captain_id) WHERE status = 'PENDING';
CREATE INDEX IF NOT EXISTS idx_group_ad_inv_recipient_pending
  ON public.captain_group_ad_invitations (recipient_captain_id, status, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_group_ad_inv_sender_recent
  ON public.captain_group_ad_invitations (sender_captain_id, created_at DESC);
ALTER TABLE public.captain_group_ad_invitations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.captain_group_ad_invitations FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.captain_group_ad_invitations TO authenticated;
GRANT ALL ON public.captain_group_ad_invitations TO service_role;

DROP POLICY IF EXISTS captain_group_ad_inv_own_read ON public.captain_group_ad_invitations;
CREATE POLICY captain_group_ad_inv_own_read ON public.captain_group_ad_invitations FOR SELECT TO authenticated USING (
  (sender_captain_id = auth.uid() OR recipient_captain_id = auth.uid())
  AND EXISTS (SELECT 1 FROM public.profiles cp WHERE cp.id = auth.uid() AND upper(coalesce(cp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED'))
  AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = auth.uid() AND ub.blocked_id IN (captain_group_ad_invitations.sender_captain_id, captain_group_ad_invitations.recipient_captain_id)) OR (ub.blocker_id IN (captain_group_ad_invitations.sender_captain_id, captain_group_ad_invitations.recipient_captain_id) AND ub.blocked_id = auth.uid()))
);

-- 3. Strict Same-District Captain-Ad Eligibility Checker (service_role ONLY; rejects corporate company ads)
CREATE OR REPLACE FUNCTION public.is_captain_group_ad_eligible(p_ad_id uuid, p_ad_source text, p_district_id integer)
RETURNS boolean LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE v_src text := upper(trim(coalesce(p_ad_source, ''))); v_ok boolean := false;
BEGIN
  IF p_ad_id IS NULL OR p_district_id IS NULL THEN RETURN false; END IF;
  IF v_src = 'CAPTAIN_SELF_AD' THEN
    IF to_regclass('public.captain_ads') IS NULL THEN RETURN false; END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.captain_ads ca JOIN public.profiles op ON op.id = ca.captain_id
      WHERE ca.id = p_ad_id AND upper(coalesce(ca.status::text, '')) = 'ACTIVE'
        AND upper(coalesce(op.role::text, '')) IN ('CAPTAIN', 'DRIVER')
        AND upper(coalesce(op.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
        AND op.district_id = p_district_id
    ) INTO v_ok;
    RETURN coalesce(v_ok, false);
  ELSIF v_src = 'CAPTAIN_MARKETER_CAMPAIGN' THEN
    IF to_regclass('public.ad_campaigns') IS NULL THEN RETURN false; END IF;
    SELECT EXISTS (
      SELECT 1 FROM public.ad_campaigns c
      JOIN public.profiles op ON op.id = coalesce(NULLIF(to_jsonb(c)->>'owner_id', '')::uuid, NULLIF(to_jsonb(c)->>'advertiser_id', '')::uuid)
      WHERE c.id = p_ad_id
        AND upper(coalesce(op.role::text, '')) IN ('CAPTAIN', 'DRIVER')
        AND upper(coalesce(op.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
        AND op.district_id = p_district_id
        AND upper(coalesce(to_jsonb(c)->>'status', 'ACTIVE')) IN ('ACTIVE', 'APPROVED', 'RUNNING', 'LIVE')
        AND coalesce((to_jsonb(c)->>'is_sovereign_stopped')::boolean, false) = false
        AND (NULLIF(to_jsonb(c)->>'expires_at', '') IS NULL OR (to_jsonb(c)->>'expires_at')::timestamptz > now())
        AND (NULLIF(to_jsonb(c)->>'end_date', '') IS NULL OR NOT ((to_jsonb(c)->>'end_date') ~ '^\d{4}-\d{2}-\d{2}') OR substring(to_jsonb(c)->>'end_date' FROM 1 FOR 10)::date >= (now() AT TIME ZONE 'UTC')::date)
    ) INTO v_ok;
    RETURN coalesce(v_ok, false);
  END IF;
  RETURN false;
END; $fn$;
REVOKE ALL ON FUNCTION public.is_captain_group_ad_eligible(uuid, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.is_captain_group_ad_eligible(uuid, text, integer) TO service_role;

-- 4. Upgrade Group Wallet Summary (counts eligible captain ads only & excludes BANNED/SUSPENDED participants)
CREATE OR REPLACE FUNCTION public.get_captain_group_wallet_summary(p_group_anchor_id uuid DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_district_id integer;
  v_anchor uuid; v_is_member boolean := false; v_members_cnt integer := 0; v_active_ads integer := 0;
  v_capacity integer := 0; v_active boolean := false;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id INTO v_role, v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_district_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_required', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;

  v_anchor := coalesce(p_group_anchor_id, v_caller);
  SELECT EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)) INTO v_is_member;
  IF NOT v_is_member THEN RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member', 'group_anchor_captain_id', v_anchor); END IF;

  SELECT count(DISTINCT m.captain_id)::int INTO v_members_cnt FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND p.district_id = v_district_id
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id IN (v_caller, v_anchor) AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id IN (v_caller, v_anchor)));

  v_active := (v_members_cnt >= 2); v_capacity := CASE WHEN v_active THEN v_members_cnt ELSE 0 END;
  SELECT count(DISTINCT part.campaign_id)::int INTO v_active_ads
  FROM public.captain_group_ad_participations part JOIN public.profiles pp ON pp.id = part.captain_id
  WHERE part.group_anchor_captain_id = v_anchor AND part.district_id = v_district_id AND part.status = 'OPTED_IN'
    AND upper(coalesce(pp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND public.is_captain_group_ad_eligible(part.campaign_id, part.ad_source, v_district_id);

  RETURN jsonb_build_object('success', true, 'group_anchor_captain_id', v_anchor, 'district_id', v_district_id, 'wallet_scope', 'HOME_DISTRICT_ONLY',
    'min_members_required', 2, 'same_district_members_count', v_members_cnt, 'wallet_capacity', v_capacity, 'wallet_active', v_active,
    'active_campaigns_count', v_active_ads, 'can_add_new_campaign', (v_active AND v_active_ads < v_capacity),
    'graceful_runout_only', (v_active_ads > v_capacity), 'rank_independent', true, 'admin_quota_override', false, 'deducts_corporate_wallet', false, 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.get_captain_group_wallet_summary(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_captain_group_wallet_summary(uuid) TO authenticated, service_role;

-- 5. Hardened Participation RPC (closes OPTED_OUT pollution hole + advisory xact lock + captain-only ad eligibility)
CREATE OR REPLACE FUNCTION public.set_captain_group_wallet_ad_participation(p_group_anchor_id uuid, p_campaign_id uuid, p_opt_in boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid(); v_role text; v_status text; v_district_id integer;
  v_anchor uuid; v_is_member boolean := false; v_members_cnt integer := 0; v_used integer := 0; v_ad_source text; v_has_row boolean := false;
BEGIN
  IF v_caller IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF p_campaign_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'campaign_id_required'); END IF;
  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE')), district_id INTO v_role, v_status, v_district_id FROM public.profiles WHERE id = v_caller;
  IF NOT FOUND OR v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_role NOT IN ('CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_role_required'); END IF;
  IF v_district_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'home_district_required', 'wallet_scope', 'HOME_DISTRICT_ONLY'); END IF;

  v_anchor := coalesce(p_group_anchor_id, v_caller);
  SELECT EXISTS (SELECT 1 FROM public.captain_group_memberships m WHERE m.captain_id = v_caller AND m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)) INTO v_is_member;
  IF NOT v_is_member THEN RETURN jsonb_build_object('success', false, 'error', 'not_active_group_member', 'group_anchor_captain_id', v_anchor); END IF;
  IF EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id = v_caller AND ub.blocked_id = v_anchor) OR (ub.blocker_id = v_anchor AND ub.blocked_id = v_caller)) THEN RETURN jsonb_build_object('success', false, 'error', 'user_block_active'); END IF;

  IF public.is_captain_group_ad_eligible(p_campaign_id, 'CAPTAIN_SELF_AD', v_district_id) THEN v_ad_source := 'CAPTAIN_SELF_AD';
  ELSIF public.is_captain_group_ad_eligible(p_campaign_id, 'CAPTAIN_MARKETER_CAMPAIGN', v_district_id) THEN v_ad_source := 'CAPTAIN_MARKETER_CAMPAIGN';
  ELSE v_ad_source := NULL; END IF;

  IF NOT coalesce(p_opt_in, false) THEN
    SELECT EXISTS (SELECT 1 FROM public.captain_group_ad_participations WHERE captain_id = v_caller AND campaign_id = p_campaign_id AND group_anchor_captain_id = v_anchor) INTO v_has_row;
    IF NOT v_has_row AND v_ad_source IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'captain_ad_not_eligible_in_district', 'campaign_id', p_campaign_id, 'penalty_applied', 0); END IF;
    INSERT INTO public.captain_group_ad_participations (captain_id, campaign_id, group_anchor_captain_id, district_id, ad_source, status, updated_at)
    VALUES (v_caller, p_campaign_id, v_anchor, v_district_id, coalesce(v_ad_source, 'CAPTAIN_MARKETER_CAMPAIGN'), 'OPTED_OUT', now())
    ON CONFLICT (captain_id, campaign_id, group_anchor_captain_id) DO UPDATE SET district_id = EXCLUDED.district_id, status = 'OPTED_OUT', updated_at = now();
    RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id, 'group_anchor_captain_id', v_anchor, 'status', 'OPTED_OUT', 'blocks_rider_phones', false, 'penalty_applied', 0);
  END IF;

  IF v_ad_source IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'captain_ad_not_eligible_in_district', 'campaign_id', p_campaign_id, 'penalty_applied', 0); END IF;
  PERFORM pg_advisory_xact_lock(hashtext('grp_wallet:' || v_anchor::text || ':' || v_district_id::text));

  SELECT count(DISTINCT m.captain_id)::int INTO v_members_cnt FROM public.captain_group_memberships m JOIN public.profiles p ON p.id = m.captain_id
  WHERE m.status = 'ACTIVE' AND m.consent_record_id IS NOT NULL AND (m.captain_id = v_anchor OR m.parent_captain_id = v_anchor)
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED') AND p.district_id = v_district_id
    AND NOT EXISTS (SELECT 1 FROM public.user_blocks ub WHERE (ub.blocker_id IN (v_caller, v_anchor) AND ub.blocked_id = m.captain_id) OR (ub.blocker_id = m.captain_id AND ub.blocked_id IN (v_caller, v_anchor)));
  IF v_members_cnt < 2 THEN RETURN jsonb_build_object('success', false, 'error', 'group_wallet_requires_two_same_district_members', 'same_district_members_count', v_members_cnt, 'wallet_capacity', 0, 'graceful_runout_preserves_existing', true, 'penalty_applied', 0); END IF;

  SELECT count(DISTINCT part.campaign_id)::int INTO v_used FROM public.captain_group_ad_participations part JOIN public.profiles pp ON pp.id = part.captain_id
  WHERE part.group_anchor_captain_id = v_anchor AND part.district_id = v_district_id AND part.status = 'OPTED_IN' AND part.campaign_id <> p_campaign_id
    AND upper(coalesce(pp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND public.is_captain_group_ad_eligible(part.campaign_id, part.ad_source, v_district_id);
  IF v_used >= v_members_cnt THEN RETURN jsonb_build_object('success', false, 'error', 'group_wallet_capacity_reached', 'used', v_used, 'wallet_capacity', v_members_cnt, 'graceful_runout_preserves_existing', true, 'penalty_applied', 0); END IF;

  INSERT INTO public.captain_group_ad_participations (captain_id, campaign_id, group_anchor_captain_id, district_id, ad_source, status, updated_at)
  VALUES (v_caller, p_campaign_id, v_anchor, v_district_id, v_ad_source, 'OPTED_IN', now())
  ON CONFLICT (captain_id, campaign_id, group_anchor_captain_id) DO UPDATE SET district_id = EXCLUDED.district_id, ad_source = EXCLUDED.ad_source, status = 'OPTED_IN', updated_at = now();

  RETURN jsonb_build_object('success', true, 'campaign_id', p_campaign_id, 'ad_source', v_ad_source, 'group_anchor_captain_id', v_anchor, 'district_id', v_district_id,
    'status', 'OPTED_IN', 'used', v_used + 1, 'effective_quota', v_members_cnt, 'wallet_capacity', v_members_cnt,
    'wallet_scope', 'HOME_DISTRICT_ONLY', 'rank_independent', true, 'deducts_corporate_wallet', false, 'penalty_applied', 0);
END; $fn$;
REVOKE ALL ON FUNCTION public.set_captain_group_wallet_ad_participation(uuid, uuid, boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_captain_group_wallet_ad_participation(uuid, uuid, boolean) TO authenticated, service_role;

COMMIT;
