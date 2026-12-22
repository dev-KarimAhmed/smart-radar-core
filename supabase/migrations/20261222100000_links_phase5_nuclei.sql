-- Links sector: rank policies and advertising nuclei (الأنوية الإعلانية). Additive only.
--
-- No number is invented here. Every limit starts NULL (not decided) and each operation that
-- needs it is refused until an admin sets it. Only "PLATINUM and DIAMOND may found a nucleus"
-- is seeded, because the spec states it. Behind the links_sector_v1 flag.
-- The publish and participation quotas are stored only; nothing consumes them yet.

CREATE TABLE IF NOT EXISTS public.links_rank_policies (
  tier text PRIMARY KEY CHECK (tier IN ('BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'DIAMOND')),
  can_found_nucleus boolean NOT NULL DEFAULT false,
  can_join_nucleus boolean,
  nucleus_min_members integer CHECK (nucleus_min_members > 0),
  nucleus_max_members integer CHECK (nucleus_max_members > 0),
  publish_quota integer CHECK (publish_quota >= 0),
  participation_quota integer CHECK (participation_quota >= 0),
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid,
  CHECK (nucleus_min_members IS NULL OR nucleus_max_members IS NULL
         OR nucleus_min_members <= nucleus_max_members)
);
INSERT INTO public.links_rank_policies (tier, can_found_nucleus) VALUES
  ('BRONZE', false), ('SILVER', false), ('GOLD', false), ('PLATINUM', true), ('DIAMOND', true)
ON CONFLICT (tier) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.links_nuclei (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  founder_id uuid NOT NULL UNIQUE REFERENCES public.profiles(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(name) BETWEEN 3 AND 60),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ACTIVE')),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.links_nucleus_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  nucleus_id uuid NOT NULL REFERENCES public.links_nuclei(id) ON DELETE CASCADE,
  captain_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED', 'ACTIVE', 'REJECTED', 'LEFT')),
  requested_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  ended_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS links_nucleus_memberships_one_open
  ON public.links_nucleus_memberships (nucleus_id, captain_id) WHERE status IN ('REQUESTED', 'ACTIVE');

ALTER TABLE public.links_rank_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links_nuclei ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.links_nucleus_memberships ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.links_rank_policies, public.links_nuclei, public.links_nucleus_memberships
  FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.links_rank_policies, public.links_nuclei, public.links_nucleus_memberships
  TO service_role;

-- The rank policy of an unrestricted captain; all NULL for anyone else.
CREATE OR REPLACE FUNCTION public.links_captain_policy(p_user uuid)
RETURNS public.links_rank_policies
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
  SELECT rp.* FROM public.profiles p
  JOIN public.links_rank_policies rp ON rp.tier = upper(p.tier::text)
  WHERE p.id = p_user
    AND public.links_normalize_role(p.role::text) = 'CAPTAIN'
    AND upper(coalesce(p.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED');
$$;

-- A nucleus is ACTIVE only while it has the minimum number of members its founder's rank requires.
CREATE OR REPLACE FUNCTION public.links_refresh_nucleus_status(p_nucleus uuid)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_min integer;
  v_members integer;
  v_status text;
BEGIN
  SELECT (public.links_captain_policy(founder_id)).nucleus_min_members INTO v_min
    FROM public.links_nuclei WHERE id = p_nucleus;
  SELECT count(*) INTO v_members FROM public.links_nucleus_memberships
   WHERE nucleus_id = p_nucleus AND status = 'ACTIVE';
  v_status := CASE WHEN v_min IS NOT NULL AND v_members >= v_min THEN 'ACTIVE' ELSE 'PENDING' END;
  UPDATE public.links_nuclei SET status = v_status WHERE id = p_nucleus;
  RETURN v_status;
END;
$$;

CREATE OR REPLACE FUNCTION public.links_found_nucleus(p_name text)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_name text := trim(coalesce(p_name, ''));
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  IF NOT coalesce((public.links_captain_policy(v_uid)).can_found_nucleus, false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'rank_not_eligible');
  END IF;
  IF char_length(v_name) NOT BETWEEN 3 AND 60 THEN
    RETURN jsonb_build_object('success', false, 'error', 'invalid_name');
  END IF;

  INSERT INTO public.links_nuclei (founder_id, name) VALUES (v_uid, v_name)
  ON CONFLICT (founder_id) DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'already_founded'); END IF;

  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id)
  VALUES (v_uid, 'NUCLEUS_FOUNDED', v_id);
  RETURN jsonb_build_object('success', true, 'nucleus_id', v_id, 'status', 'PENDING');
END;
$$;

CREATE OR REPLACE FUNCTION public.links_request_join_nucleus(p_nucleus_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_policy public.links_rank_policies;
  v_founder uuid;
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  v_policy := public.links_captain_policy(v_uid);
  IF v_policy.tier IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'rank_not_eligible'); END IF;
  IF v_policy.can_join_nucleus IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'policy_not_configured'); END IF;
  IF NOT v_policy.can_join_nucleus THEN RETURN jsonb_build_object('success', false, 'error', 'rank_not_eligible'); END IF;

  SELECT founder_id INTO v_founder FROM public.links_nuclei WHERE id = p_nucleus_id;
  IF v_founder IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'nucleus_not_found'); END IF;
  IF v_founder = v_uid THEN RETURN jsonb_build_object('success', false, 'error', 'founder_is_member'); END IF;

  INSERT INTO public.links_nucleus_memberships (nucleus_id, captain_id) VALUES (p_nucleus_id, v_uid)
  ON CONFLICT DO NOTHING RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'already_requested'); END IF;

  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id)
  VALUES (v_uid, 'NUCLEUS_JOIN_REQUESTED', v_id);
  RETURN jsonb_build_object('success', true, 'membership_id', v_id);
END;
$$;

CREATE OR REPLACE FUNCTION public.links_decide_nucleus_request(p_membership_id uuid, p_approve boolean)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_request public.links_nucleus_memberships%ROWTYPE;
  v_policy public.links_rank_policies;
  v_status text;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  IF p_approve IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'invalid_decision'); END IF;

  -- Locking the nucleus row serialises approvals, so the member limit cannot be overrun.
  PERFORM 1 FROM public.links_nuclei n
    JOIN public.links_nucleus_memberships m ON m.nucleus_id = n.id
   WHERE m.id = p_membership_id AND n.founder_id = v_uid
   FOR UPDATE OF n;
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'request_not_found'); END IF;
  SELECT * INTO v_request FROM public.links_nucleus_memberships WHERE id = p_membership_id;
  IF v_request.status <> 'REQUESTED' THEN RETURN jsonb_build_object('success', false, 'error', 'already_decided'); END IF;

  IF p_approve THEN
    v_policy := public.links_captain_policy(v_uid);
    IF NOT coalesce(v_policy.can_found_nucleus, false) THEN
      RETURN jsonb_build_object('success', false, 'error', 'founder_not_eligible');
    END IF;
    IF NOT coalesce((public.links_captain_policy(v_request.captain_id)).can_join_nucleus, false) THEN
      RETURN jsonb_build_object('success', false, 'error', 'rank_not_eligible');
    END IF;
    IF v_policy.nucleus_max_members IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'policy_not_configured');
    END IF;
    IF (SELECT count(*) FROM public.links_nucleus_memberships
         WHERE nucleus_id = v_request.nucleus_id AND status = 'ACTIVE') >= v_policy.nucleus_max_members THEN
      RETURN jsonb_build_object('success', false, 'error', 'nucleus_full');
    END IF;
  END IF;

  UPDATE public.links_nucleus_memberships
     SET status = CASE WHEN p_approve THEN 'ACTIVE' ELSE 'REJECTED' END, decided_at = now()
   WHERE id = p_membership_id;
  v_status := public.links_refresh_nucleus_status(v_request.nucleus_id);

  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id)
  VALUES (v_uid, CASE WHEN p_approve THEN 'NUCLEUS_JOIN_APPROVED' ELSE 'NUCLEUS_JOIN_REJECTED' END, p_membership_id);
  RETURN jsonb_build_object('success', true, 'nucleus_status', v_status);
END;
$$;

-- A member decides alone to leave (or withdraw a request); the founder has no say.
CREATE OR REPLACE FUNCTION public.links_leave_nucleus(p_nucleus_id uuid)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_id uuid;
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  UPDATE public.links_nucleus_memberships SET status = 'LEFT', ended_at = now()
   WHERE nucleus_id = p_nucleus_id AND captain_id = v_uid AND status IN ('REQUESTED', 'ACTIVE')
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'not_a_member'); END IF;
  PERFORM public.links_refresh_nucleus_status(p_nucleus_id);
  INSERT INTO public.links_audit_events (actor_id, event_type, subject_id)
  VALUES (v_uid, 'NUCLEUS_LEFT', v_id);
  RETURN jsonb_build_object('success', true);
END;
$$;

-- Masked names and serial ids only, never phones.
CREATE OR REPLACE FUNCTION public.links_get_my_nuclei()
RETURNS jsonb
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;
  IF NOT public.links_sector_enabled() THEN RETURN jsonb_build_object('success', false, 'error', 'sector_disabled'); END IF;
  RETURN jsonb_build_object(
    'success', true,
    'founded', (
      SELECT jsonb_build_object('id', n.id, 'name', n.name, 'status', n.status,
        'members', coalesce((
          SELECT jsonb_agg(jsonb_build_object('membership_id', m.id, 'status', m.status,
                   'name', public.mask_display_name(p.full_name), 'serial_id', p.serial_id)
                 ORDER BY m.requested_at)
          FROM public.links_nucleus_memberships m JOIN public.profiles p ON p.id = m.captain_id
          WHERE m.nucleus_id = n.id AND m.status IN ('REQUESTED', 'ACTIVE')), '[]'::jsonb))
      FROM public.links_nuclei n WHERE n.founder_id = v_uid),
    'memberships', coalesce((
      SELECT jsonb_agg(jsonb_build_object('nucleus_id', n.id, 'name', n.name, 'status', m.status)
             ORDER BY m.requested_at)
      FROM public.links_nucleus_memberships m JOIN public.links_nuclei n ON n.id = m.nucleus_id
      WHERE m.captain_id = v_uid AND m.status IN ('REQUESTED', 'ACTIVE')), '[]'::jsonb));
END;
$$;

CREATE OR REPLACE FUNCTION public.links_admin_set_rank_policy(
  p_tier text, p_can_join boolean, p_min_members integer, p_max_members integer,
  p_publish_quota integer, p_participation_quota integer)
RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
AS $$
BEGIN
  IF NOT coalesce(public.is_admin(), false) THEN
    RETURN jsonb_build_object('success', false, 'error', 'admin_only');
  END IF;
  UPDATE public.links_rank_policies
     SET can_join_nucleus = p_can_join, nucleus_min_members = p_min_members,
         nucleus_max_members = p_max_members, publish_quota = p_publish_quota,
         participation_quota = p_participation_quota, updated_at = now(), updated_by = auth.uid()
   WHERE tier = upper(coalesce(p_tier, ''));
  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'unknown_tier'); END IF;
  PERFORM public.links_refresh_nucleus_status(id) FROM public.links_nuclei;
  INSERT INTO public.links_audit_events (actor_id, event_type, payload)
  VALUES (auth.uid(), 'RANK_POLICY_CHANGED', jsonb_build_object('tier', upper(p_tier),
    'can_join', p_can_join, 'min', p_min_members, 'max', p_max_members,
    'publish', p_publish_quota, 'participation', p_participation_quota));
  RETURN jsonb_build_object('success', true);
END;
$$;

REVOKE ALL ON FUNCTION public.links_captain_policy(uuid), public.links_refresh_nucleus_status(uuid)
  FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.links_found_nucleus(text), public.links_request_join_nucleus(uuid),
  public.links_decide_nucleus_request(uuid, boolean), public.links_leave_nucleus(uuid),
  public.links_get_my_nuclei(),
  public.links_admin_set_rank_policy(text, boolean, integer, integer, integer, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.links_found_nucleus(text), public.links_request_join_nucleus(uuid),
  public.links_decide_nucleus_request(uuid, boolean), public.links_leave_nucleus(uuid),
  public.links_get_my_nuclei(),
  public.links_admin_set_rank_policy(text, boolean, integer, integer, integer, integer)
  TO authenticated, service_role;
