-- =============================================================================================
-- قطاع الروابط والانتشار الإعلاني — المرحلة الثالثة: أساس الروابط والدعوات والحلقات
-- Links sector, phase 3: invite links, direct invitations, structural groups, audience summary.
--
-- What this adds (additive only, nothing existing is changed):
--   * links_invite_links         رابط دعوة برمز عشوائي لا يُخمَّن، لكل كابتن ولكل نوع دعوة
--   * links_pending_attributions مصدر الدعوة محفوظ على الخادم من التسجيل حتى أول جلسة
--   * links_direct_invitations   من دعا من، ونوع الحساب المدعو، مع سجل تاريخي عند فك الارتباط
--   * links_structural_groups    حلقة واحدة لكل كابتن يدعو كباتن
--   * links_group_memberships    عضوية الكباتن المدعوين في حلقة الداعي
--   * links_audit_events         سجل تدقيق لكل تغيير
--
-- Business rules enforced here (from the links spec):
--   * An invitation never creates operational favorites and never adds anyone to an audience.
--   * The inviter gets no authority over the invitee and never sees their phone.
--   * A captain's audience = riders who favorited that captain (read from the existing
--     rider_favorite_captains table; nothing is copied).
--   * One active source per account; unlinking archives the row, it is never deleted.
--
-- Safety:
--   * Every RPC refuses to run unless app_flags.links_sector_v1 is enabled, except for admins.
--     The flag is inserted DISABLED, so current users see no change after this migration.
--   * Tables are reachable only through the RPCs below (no direct grants to anon/authenticated).
--   * Does not touch captain_rider_referrals, pending_referrals, favorites, ?wg= tables or trips.
--
-- Values the spec leaves open are NOT invented here: link expiry stays NULL (no expiry) and
-- multiple-source policy is "one active source" until the leadership sets it.
-- =============================================================================================

INSERT INTO public.app_flags (flag, enabled, note)
VALUES ('links_sector_v1', false, 'Links sector phase 3 (invite links, groups). Off until Karim approves.')
ON CONFLICT (flag) DO NOTHING;

-- ---------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.links_invite_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  token text NOT NULL UNIQUE,
  invite_kind text NOT NULL CHECK (invite_kind IN ('RIDER', 'CAPTAIN')),
  status text NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'REVOKED')),
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  expires_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS links_invite_links_one_active_per_kind
  ON public.links_invite_links (owner_id, invite_kind) WHERE status = 'ACTIVE';

CREATE TABLE IF NOT EXISTS public.links_pending_attributions (
  user_id uuid PRIMARY KEY,
  token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  last_attempt_at timestamptz
);

CREATE TABLE IF NOT EXISTS public.links_direct_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  inviter_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  invitee_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  invite_link_id uuid REFERENCES public.links_invite_links(id) ON DELETE SET NULL,
  invitee_role text NOT NULL CHECK (invitee_role IN ('RIDER', 'CAPTAIN')),
  link_created_at timestamptz,
  activated_at timestamptz NOT NULL DEFAULT now(),
  unlinked_at timestamptz,
  unlink_reason text,
  CHECK (inviter_id <> invitee_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS links_direct_invitations_one_active_source
  ON public.links_direct_invitations (invitee_id) WHERE unlinked_at IS NULL;
CREATE INDEX IF NOT EXISTS links_direct_invitations_inviter
  ON public.links_direct_invitations (inviter_id) WHERE unlinked_at IS NULL;

CREATE TABLE IF NOT EXISTS public.links_structural_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  founder_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.links_group_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id uuid NOT NULL REFERENCES public.links_structural_groups(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  via_invitation_id uuid REFERENCES public.links_direct_invitations(id) ON DELETE SET NULL,
  joined_at timestamptz NOT NULL DEFAULT now(),
  left_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS links_group_memberships_one_active
  ON public.links_group_memberships (group_id, member_id) WHERE left_at IS NULL;

CREATE TABLE IF NOT EXISTS public.links_audit_events (
  id bigserial PRIMARY KEY,
  actor_id uuid,
  event_type text NOT NULL,
  subject_id uuid,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.links_invite_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links_pending_attributions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links_direct_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links_structural_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links_group_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links_audit_events ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.links_invite_links, public.links_pending_attributions,
  public.links_direct_invitations, public.links_structural_groups,
  public.links_group_memberships, public.links_audit_events FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.links_invite_links, public.links_pending_attributions,
  public.links_direct_invitations, public.links_structural_groups,
  public.links_group_memberships, public.links_audit_events TO service_role;
GRANT USAGE, SELECT ON SEQUENCE public.links_audit_events_id_seq TO service_role;

-- ---------------------------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.links_sector_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT coalesce((SELECT enabled FROM public.app_flags WHERE flag = 'links_sector_v1'), false)
      OR coalesce(public.is_admin(), false);
$$;

CREATE OR REPLACE FUNCTION public.links_normalize_role(p_role text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE upper(coalesce(p_role, ''))
    WHEN 'RIDER' THEN 'RIDER'
    WHEN 'CAPTAIN' THEN 'CAPTAIN'
    WHEN 'DRIVER' THEN 'CAPTAIN'
    ELSE NULL END;
$$;

-- ---------------------------------------------------------------------------------------------
-- Captain: get (or create) my invite link for a kind
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.links_get_or_create_invite_link(p_kind text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_kind text := upper(coalesce(p_kind, ''));
  v_role text;
  v_status text;
  v_link public.links_invite_links%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  IF v_kind NOT IN ('RIDER', 'CAPTAIN') THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_kind'); END IF;

  SELECT public.links_normalize_role(role::text), upper(coalesce(status::text, 'ACTIVE'))
    INTO v_role, v_status FROM public.profiles WHERE id = v_uid;
  IF v_role IS DISTINCT FROM 'CAPTAIN' THEN RETURN jsonb_build_object('success', false, 'error', 'captains_only'); END IF;
  IF v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;

  SELECT * INTO v_link FROM public.links_invite_links
   WHERE owner_id = v_uid AND invite_kind = v_kind AND status = 'ACTIVE';

  IF NOT FOUND THEN
    INSERT INTO public.links_invite_links (owner_id, token, invite_kind)
    VALUES (v_uid, replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), v_kind)
    ON CONFLICT DO NOTHING
    RETURNING * INTO v_link;
    IF v_link.id IS NULL THEN
      SELECT * INTO v_link FROM public.links_invite_links
       WHERE owner_id = v_uid AND invite_kind = v_kind AND status = 'ACTIVE';
    ELSE
      INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
      VALUES (v_uid, 'INVITE_LINK_CREATED', v_link.id, jsonb_build_object('kind', v_kind));
    END IF;
  END IF;

  RETURN jsonb_build_object('success', true, 'link_id', v_link.id, 'token', v_link.token,
    'kind', v_link.invite_kind, 'created_at', v_link.created_at);
END;
$$;

-- Captain: revoke my link (a new one is issued next time)
CREATE OR REPLACE FUNCTION public.links_revoke_invite_link(p_kind text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;

  UPDATE public.links_invite_links SET status = 'REVOKED', revoked_at = now()
   WHERE owner_id = v_uid AND invite_kind = upper(coalesce(p_kind, '')) AND status = 'ACTIVE'
  RETURNING id INTO v_id;

  IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'no_active_link'); END IF;
  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id) VALUES (v_uid, 'INVITE_LINK_REVOKED', v_id);
  RETURN jsonb_build_object('success', true, 'link_id', v_id);
END;
$$;

-- Anyone (also logged out): is this token valid, and for which account type? No personal data.
CREATE OR REPLACE FUNCTION public.links_resolve_invite(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_kind text;
BEGIN
  IF NOT coalesce((SELECT enabled FROM public.app_flags WHERE flag = 'links_sector_v1'), false) THEN
    RETURN jsonb_build_object('valid', false, 'error', 'sector_disabled');
  END IF;
  SELECT l.invite_kind INTO v_kind
    FROM public.links_invite_links l
    JOIN public.profiles p ON p.id = l.owner_id
   WHERE l.token = trim(coalesce(p_token, ''))
     AND l.status = 'ACTIVE'
     AND (l.expires_at IS NULL OR l.expires_at > now())
     AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED');
  IF v_kind IS NULL THEN RETURN jsonb_build_object('valid', false); END IF;
  RETURN jsonb_build_object('valid', true, 'kind', v_kind);
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- Claim: called by the invited account itself after it has a session
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.links_claim_invite(p_token text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_role text;
  v_status text;
  v_link public.links_invite_links%ROWTYPE;
  v_existing public.links_direct_invitations%ROWTYPE;
  v_invitation_id uuid;
  v_group_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;

  SELECT public.links_normalize_role(role::text), upper(coalesce(status::text, 'ACTIVE'))
    INTO v_role, v_status FROM public.profiles WHERE id = v_uid;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'profile_not_found'); END IF;
  IF v_role IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'role_not_eligible'); END IF;
  IF v_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;

  SELECT * INTO v_link FROM public.links_invite_links
   WHERE token = trim(coalesce(p_token, '')) AND status = 'ACTIVE'
     AND (expires_at IS NULL OR expires_at > now());
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_or_revoked_link'); END IF;
  IF v_link.owner_id = v_uid THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_invite_self'); END IF;
  IF v_link.invite_kind <> v_role THEN
    RETURN jsonb_build_object('success', false, 'error', 'link_kind_mismatch', 'kind', v_link.invite_kind);
  END IF;
  IF EXISTS (SELECT 1 FROM public.profiles WHERE id = v_link.owner_id
              AND upper(coalesce(status::text, 'ACTIVE')) IN ('BANNED', 'SUSPENDED')) THEN
    RETURN jsonb_build_object('success', false, 'error', 'inviter_restricted');
  END IF;

  SELECT * INTO v_existing FROM public.links_direct_invitations
   WHERE invitee_id = v_uid AND unlinked_at IS NULL;
  IF FOUND THEN
    IF v_existing.inviter_id = v_link.owner_id THEN
      RETURN jsonb_build_object('success', true, 'status', 'already_linked', 'invitation_id', v_existing.id);
    END IF;
    RETURN jsonb_build_object('success', false, 'error', 'already_linked_to_other_inviter');
  END IF;

  INSERT INTO public.links_direct_invitations (inviter_id, invitee_id, invite_link_id, invitee_role, link_created_at)
  VALUES (v_link.owner_id, v_uid, v_link.id, v_role, v_link.created_at)
  RETURNING id INTO v_invitation_id;

  -- A captain invited by a captain joins the inviter's structural group. Riders do not:
  -- their link to the captain's audience comes only from favoriting, never from the invite.
  IF v_role = 'CAPTAIN' THEN
    INSERT INTO public.links_structural_groups (founder_id) VALUES (v_link.owner_id)
    ON CONFLICT (founder_id) DO NOTHING;
    SELECT id INTO v_group_id FROM public.links_structural_groups WHERE founder_id = v_link.owner_id;
    INSERT INTO public.links_group_memberships (group_id, member_id, via_invitation_id)
    VALUES (v_group_id, v_uid, v_invitation_id)
    ON CONFLICT DO NOTHING;
  END IF;

  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
  VALUES (v_uid, 'INVITATION_CLAIMED', v_invitation_id,
          jsonb_build_object('inviter_id', v_link.owner_id, 'role', v_role, 'group_id', v_group_id));

  RETURN jsonb_build_object('success', true, 'status', 'newly_linked', 'invitation_id', v_invitation_id,
    'invitee_role', v_role, 'joined_group', v_group_id IS NOT NULL);
END;
$$;

-- Server stores the token at sign-up (service_role); the account claims it on its first session.
CREATE OR REPLACE FUNCTION public.links_claim_pending_attribution()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_token text;
  v_result jsonb;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  SELECT token INTO v_token FROM public.links_pending_attributions WHERE user_id = v_uid FOR UPDATE;
  IF v_token IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'no_pending_attribution'); END IF;

  v_result := public.links_claim_invite(v_token);

  IF coalesce((v_result->>'success')::boolean, false)
     OR (v_result->>'error') NOT IN ('profile_not_found', 'sector_disabled') THEN
    DELETE FROM public.links_pending_attributions WHERE user_id = v_uid;
  ELSE
    UPDATE public.links_pending_attributions SET attempts = attempts + 1, last_attempt_at = now()
     WHERE user_id = v_uid;
  END IF;
  RETURN v_result;
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- Captain: my network summary. Counts and masked names only, never phones.
-- ---------------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.links_get_my_network()
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;

  RETURN jsonb_build_object(
    'success', true,
    'invited_riders', (SELECT count(*) FROM public.links_direct_invitations
                        WHERE inviter_id = v_uid AND invitee_role = 'RIDER' AND unlinked_at IS NULL),
    'invited_captains', (SELECT count(*) FROM public.links_direct_invitations
                          WHERE inviter_id = v_uid AND invitee_role = 'CAPTAIN' AND unlinked_at IS NULL),
    'audience_size', (SELECT count(*) FROM public.rider_favorite_captains WHERE captain_id = v_uid),
    'group_members', coalesce((
      SELECT jsonb_agg(jsonb_build_object(
               'name', public.mask_display_name(p.full_name),
               'serial_id', p.serial_id,
               'joined_at', m.joined_at) ORDER BY m.joined_at)
        FROM public.links_structural_groups g
        JOIN public.links_group_memberships m ON m.group_id = g.id AND m.left_at IS NULL
        JOIN public.profiles p ON p.id = m.member_id
       WHERE g.founder_id = v_uid), '[]'::jsonb),
    'invited_by', (SELECT jsonb_build_object('name', public.mask_display_name(p.full_name), 'serial_id', p.serial_id)
                     FROM public.links_direct_invitations i JOIN public.profiles p ON p.id = i.inviter_id
                    WHERE i.invitee_id = v_uid AND i.unlinked_at IS NULL)
  );
END;
$$;

-- Admin: archive an invitation (never deletes; favorites and trips are untouched)
CREATE OR REPLACE FUNCTION public.links_admin_unlink_invitation(p_invitee_id uuid, p_reason text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inv public.links_direct_invitations%ROWTYPE;
BEGIN
  IF NOT (current_user IN ('service_role', 'postgres', 'supabase_admin') OR coalesce(public.is_admin(), false)) THEN
    RAISE EXCEPTION 'admin_only' USING ERRCODE = '42501';
  END IF;

  UPDATE public.links_direct_invitations
     SET unlinked_at = now(), unlink_reason = nullif(trim(coalesce(p_reason, '')), '')
   WHERE invitee_id = p_invitee_id AND unlinked_at IS NULL
  RETURNING * INTO v_inv;
  IF v_inv.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'no_active_invitation'); END IF;

  UPDATE public.links_group_memberships SET left_at = now()
   WHERE via_invitation_id = v_inv.id AND left_at IS NULL;

  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id, payload)
  VALUES (auth.uid(), 'INVITATION_UNLINKED', v_inv.id, jsonb_build_object('reason', v_inv.unlink_reason));
  RETURN jsonb_build_object('success', true, 'invitation_id', v_inv.id);
END;
$$;

-- ---------------------------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------------------------
REVOKE ALL ON FUNCTION public.links_sector_enabled() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.links_get_or_create_invite_link(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.links_revoke_invite_link(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.links_resolve_invite(text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.links_claim_invite(text) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.links_claim_pending_attribution() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.links_get_my_network() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.links_admin_unlink_invitation(uuid, text) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.links_sector_enabled() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.links_get_or_create_invite_link(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.links_revoke_invite_link(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.links_resolve_invite(text) TO anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.links_claim_invite(text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.links_claim_pending_attribution() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.links_get_my_network() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.links_admin_unlink_invitation(uuid, text) TO service_role;
