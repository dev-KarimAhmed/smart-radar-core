-- Migration #13: 20261221050000_restructuring_captain_peer_qualification_rpc.sql
-- V2.41: Monotonic Two-Stage Qualification Sync RPC for Captain-to-Captain Invitations
--        (REGISTERED -> ACTIVE -> BRONZE_QUALIFIED)
-- Scope: Captain-to-Captain Linking ONLY (FLAG OFF, ZERO triggers on ride_requests, 0% inviter rank impact)
-- LAW (99): 100% ADDITIVE / ZERO DROP / ZERO TOUCH TO PHASE 1 (#1..#8) OR MIGRATIONS #10..#12
-- INSTANT ROLLBACK:
--   DROP FUNCTION IF EXISTS public.sync_captain_peer_qualification_stage(uuid);

BEGIN;

CREATE OR REPLACE FUNCTION public.sync_captain_peer_qualification_stage(
  p_invitee_captain_id uuid DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_caller uuid := auth.uid();
  v_target_id uuid;
  v_inv public.captain_peer_invitations%ROWTYPE;
  v_role text;
  v_status text;
  v_verif_status text;
  v_is_verified boolean := false;
  v_verified_riders int := 0;
  v_executed_trips int := 0;
  v_pos_ratings int := 0;
  v_total_ratings int := 0;
  v_bayesian numeric(6,4) := 0.8000;
  v_credibility_ok boolean := true;
  v_stage1 boolean := false;
  v_stage2 boolean := false;
  v_next_stage text;
  v_stage1_at timestamptz;
  v_stage2_at timestamptz;
  v_upgraded boolean := false;
BEGIN
  -- 1. Strict caller authorization (self-only for authenticated; explicit target for service_role/admin)
  IF v_caller IS NOT NULL THEN
    v_target_id := coalesce(p_invitee_captain_id, v_caller);
    IF v_target_id <> v_caller AND NOT public.is_admin() THEN
      RETURN jsonb_build_object('success', false, 'error', 'unauthorized_captain_target');
    END IF;
  ELSE
    v_target_id := p_invitee_captain_id;
    IF v_target_id IS NULL THEN
      RETURN jsonb_build_object('success', false, 'error', 'invitee_captain_id_required');
    END IF;
  END IF;

  -- 2. Locate separated one-time birth invitation record
  SELECT * INTO v_inv
  FROM public.captain_peer_invitations
  WHERE invitee_captain_id = v_target_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_peer_invitation_not_found');
  END IF;

  -- 3. Verify captain profile status & verification (no promotion while BANNED/SUSPENDED)
  SELECT upper(coalesce(p.role::text, '')), upper(coalesce(p.status::text, 'ACTIVE')),
         upper(coalesce(cp.verification_status::text, 'PENDING'))
  INTO v_role, v_status, v_verif_status
  FROM public.profiles p
  LEFT JOIN public.captain_profiles cp ON cp.id = p.id
  WHERE p.id = v_target_id;

  IF NOT FOUND OR v_role NOT IN ('CAPTAIN', 'DRIVER') THEN
    RETURN jsonb_build_object('success', false, 'error', 'captain_profile_not_found');
  END IF;

  IF v_status IN ('BANNED', 'SUSPENDED') THEN
    RETURN jsonb_build_object(
      'success', true,
      'invitee_captain_id', v_target_id,
      'previous_stage', v_inv.qualification_stage,
      'qualification_stage', v_inv.qualification_stage,
      'upgraded', false,
      'account_restricted', true,
      'affects_inviter_rank', false,
      'penalty_applied', 0
    );
  END IF;

  v_is_verified := v_verif_status IN ('VERIFIED', 'APPROVED');

  -- 4. Count unique verified real riders (>= 1 real trip proof, immune to 72h purge via permanent ratings/reviews + live window)
  SELECT count(DISTINCT r.rider_id)::int
  INTO v_verified_riders
  FROM public.captain_rider_referrals r
  JOIN public.profiles rp ON rp.id = r.rider_id
  WHERE r.captain_id = v_target_id
    AND r.unlinked_at IS NULL
    AND upper(coalesce(rp.role::text, 'RIDER')) NOT IN ('CAPTAIN', 'DRIVER', 'ADMIN', 'SUPER_ADMIN')
    AND upper(coalesce(rp.status::text, 'ACTIVE')) NOT IN ('BANNED', 'SUSPENDED')
    AND (
      coalesce(rp.rating_count, 0) > 0
      OR EXISTS (SELECT 1 FROM public.ad_credibility_ratings acr WHERE acr.reviewer_id = r.rider_id)
      OR EXISTS (SELECT 1 FROM public.reviews rv WHERE rv.reviewer_id = r.rider_id OR rv.reviewee_id = r.rider_id)
      OR EXISTS (
        SELECT 1 FROM public.ride_requests rr
        WHERE rr.rider_id = r.rider_id
          AND upper(coalesce(rr.status::text, '')) IN ('STARTED', 'TRIP_ACTIVE', 'IN_PROGRESS', 'COMPLETED', 'FINISHED', 'DONE')
      )
    );

  -- 5. Permanent executed real trips from Phase-1 counter (Migration #4, immune to 72h purge)
  SELECT coalesce(sum(c.executed_trips_count), 0)::int
  INTO v_executed_trips
  FROM public.captain_activity_period_counters c
  WHERE c.captain_id = v_target_id;

  -- 6. Permanent Bayesian ad credibility from Phase-1 fingerprint (Migration #1, shield when total < 5)
  SELECT coalesce(f.positive_count, 0), coalesce(f.total_count, 0)
  INTO v_pos_ratings, v_total_ratings
  FROM public.captain_ad_fingerprints f
  WHERE f.captain_id = v_target_id;

  v_pos_ratings := coalesce(v_pos_ratings, 0);
  v_total_ratings := coalesce(v_total_ratings, 0);
  v_bayesian := round(((v_pos_ratings + 2.4) / (v_total_ratings + 3.0))::numeric, 4);
  v_credibility_ok := (v_total_ratings < 5 OR v_bayesian >= 0.65);

  -- 7. Monotonic Two-Stage Evaluation (exact parity with rank-v2-captain-peer-linking.ts:150-164)
  --    Stage 1 (ACTIVE): verified + >= 1 verified real rider
  --    Stage 2 (BRONZE_QUALIFIED): Stage 1 + >= 5 verified real riders + >= 1 executed real trip + Bayesian >= 0.65
  v_stage1 := v_is_verified AND v_verified_riders >= 1;
  v_stage2 := v_stage1 AND v_verified_riders >= 5 AND v_executed_trips >= 1 AND v_credibility_ok;

  v_next_stage := v_inv.qualification_stage;
  v_stage1_at := v_inv.stage1_activated_at;
  v_stage2_at := v_inv.stage2_bronze_qualified_at;

  IF v_stage2 AND v_inv.qualification_stage <> 'BRONZE_QUALIFIED' THEN
    v_next_stage := 'BRONZE_QUALIFIED';
    v_stage1_at := coalesce(v_stage1_at, now());
    v_stage2_at := coalesce(v_stage2_at, now());
    v_upgraded := true;
  ELSIF v_stage1 AND v_inv.qualification_stage = 'REGISTERED' THEN
    v_next_stage := 'ACTIVE';
    v_stage1_at := coalesce(v_stage1_at, now());
    v_upgraded := true;
  END IF;

  IF v_upgraded THEN
    UPDATE public.captain_peer_invitations
    SET qualification_stage = v_next_stage,
        stage1_activated_at = v_stage1_at,
        stage2_bronze_qualified_at = v_stage2_at
    WHERE id = v_inv.id;
  END IF;

  RETURN jsonb_build_object(
    'success', true,
    'invitee_captain_id', v_target_id,
    'previous_stage', v_inv.qualification_stage,
    'qualification_stage', v_next_stage,
    'upgraded', v_upgraded,
    'is_verified', v_is_verified,
    'verified_real_riders_count', v_verified_riders,
    'executed_trips_count', v_executed_trips,
    'bayesian_credibility', v_bayesian,
    'affects_inviter_rank', false,
    'penalty_applied', 0
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.sync_captain_peer_qualification_stage(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_captain_peer_qualification_stage(uuid) TO authenticated, service_role;

COMMIT;
