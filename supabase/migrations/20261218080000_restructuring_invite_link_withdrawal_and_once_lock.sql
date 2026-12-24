-- =============================================================================
-- Migration: 20261218080000_restructuring_invite_link_withdrawal_and_once_lock.sql
-- Safe Gradual Cutover (Strangler Bridge) for Captain -> Rider Invite Link:
--   1. Additive zero-PII column invite_withdrawals_count on captain_temporal_part_snapshots
--   2. remove_captain_referral(): soft-archive + delete rider_favorite_captains & captain_favorite_riders + zero-PII count
--   3. claim_captain_referral(): CAPTAIN/DRIVER preserved (Order 2/2), RIDER once-only lock (Order 5/2), rider_favorite_captains only
--   4. get_captain_temporal_report(): includes zero-PII inviteWithdrawalsCount
--   * Preserves get_captain_referred_riders() 10-day active window untouched (Order 6/2).
-- LAW (99): ZERO DROP TABLE / ZERO DROP COLUMN.
-- INSTANT ROLLBACK: re-apply 20261207130000 functions & 20261218050000 RPC (see docs/CRITICAL_HUMAN_ENGINEER_NOTICE.md).
-- =============================================================================

BEGIN;

-- 1. Additive zero-PII withdrawal counter on temporal snapshots (if table exists)
DO $$
BEGIN
  IF to_regclass('public.captain_temporal_part_snapshots') IS NOT NULL THEN
    ALTER TABLE public.captain_temporal_part_snapshots
      ADD COLUMN IF NOT EXISTS invite_withdrawals_count integer NOT NULL DEFAULT 0
      CHECK (invite_withdrawals_count >= 0);
  END IF;
END $$;

-- 2. Atomic Rider Withdrawal: removes favorites on both sides + logs anonymous weekly count
CREATE OR REPLACE FUNCTION public.remove_captain_referral()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_referral_id uuid;
  v_captain_id uuid;
  v_captain_name text;
  v_month text := to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM');
  v_part smallint := CASE
    WHEN extract(day FROM now() AT TIME ZONE 'UTC') <= 7  THEN 1::smallint
    WHEN extract(day FROM now() AT TIME ZONE 'UTC') <= 14 THEN 2::smallint
    WHEN extract(day FROM now() AT TIME ZONE 'UTC') <= 21 THEN 3::smallint
    ELSE 4::smallint
  END;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;

  SELECT r.id, r.captain_id, p.full_name INTO v_referral_id, v_captain_id, v_captain_name
  FROM public.captain_rider_referrals r
  JOIN public.profiles p ON p.id = r.captain_id
  WHERE r.rider_id = v_user_id AND r.unlinked_at IS NULL
  FOR UPDATE OF r;

  IF v_referral_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'no_active_referral');
  END IF;

  UPDATE public.captain_rider_referrals
  SET unlinked_at = now(), unlinked_by = v_user_id, unlink_reason = 'self_unlink'
  WHERE id = v_referral_id;

  -- Automatically remove captain from rider favorites (rider stays free to re-add via green heart).
  DELETE FROM public.rider_favorite_captains WHERE rider_id = v_user_id AND captain_id = v_captain_id;

  -- Remove rider from captain favorite records (zero captain dominance).
  DELETE FROM public.captain_favorite_riders WHERE captain_id = v_captain_id AND rider_id = v_user_id;

  -- Increment anonymous aggregate counter in captain weekly/temporal report (zero names, zero phones).
  IF to_regclass('public.captain_temporal_part_snapshots') IS NOT NULL THEN
    INSERT INTO public.captain_temporal_part_snapshots (captain_id, month_key, part_number, invite_withdrawals_count, updated_at)
    VALUES (v_captain_id, v_month, v_part, 1, now())
    ON CONFLICT (captain_id, month_key, part_number) DO UPDATE
      SET invite_withdrawals_count = captain_temporal_part_snapshots.invite_withdrawals_count + 1, updated_at = now();
  END IF;

  RETURN jsonb_build_object(
    'success', true, 'removed_captain_id', v_captain_id, 'removed_captain_name', v_captain_name,
    'favorites_kept', false, 'favorite_removed', true
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.remove_captain_referral() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.remove_captain_referral() TO authenticated, service_role;

-- 3. Invite Link Claim: one-time network-wide lock for RIDERs; CAPTAIN/DRIVER path preserved (Order 2/2)
CREATE OR REPLACE FUNCTION public.claim_captain_referral(p_captain_ref text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public', 'pg_temp' AS $function$
DECLARE
  v_caller_id uuid := auth.uid();
  v_caller_role text;
  v_caller_status text;
  v_captain RECORD;
  v_existing_captain_id uuid;
  v_existing_captain_name text;
  v_existing_captain_serial text;
  v_has_prior_rider_link boolean := false;
  v_clean_ref text := trim(coalesce(p_captain_ref, ''));
  v_is_rider boolean;
BEGIN
  IF v_caller_id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'authentication_required'); END IF;

  SELECT upper(coalesce(role::text, '')), upper(coalesce(status::text, 'ACTIVE'))
  INTO v_caller_role, v_caller_status FROM public.profiles WHERE id = v_caller_id;

  IF NOT FOUND THEN RETURN jsonb_build_object('success', false, 'error', 'profile_not_found'); END IF;
  IF v_caller_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'account_restricted'); END IF;
  IF v_caller_role NOT IN ('RIDER', 'CAPTAIN', 'DRIVER') THEN RETURN jsonb_build_object('success', false, 'error', 'role_not_eligible'); END IF;
  v_is_rider := v_caller_role = 'RIDER';
  IF v_clean_ref = '' THEN RETURN jsonb_build_object('success', false, 'error', 'missing_referral_ref'); END IF;

  SELECT id, full_name, serial_id, upper(coalesce(status::text, 'ACTIVE')) AS captain_status INTO v_captain
  FROM public.profiles
  WHERE ((serial_id IS NOT NULL AND lower(serial_id) = lower(v_clean_ref)) OR id::text = v_clean_ref)
    AND upper(coalesce(role::text, '')) IN ('CAPTAIN', 'DRIVER')
  LIMIT 1;

  IF v_captain.id IS NULL THEN RETURN jsonb_build_object('success', false, 'error', 'captain_not_found'); END IF;
  IF v_captain.captain_status IN ('BANNED', 'SUSPENDED') THEN RETURN jsonb_build_object('success', false, 'error', 'captain_account_restricted'); END IF;
  IF v_captain.id = v_caller_id THEN RETURN jsonb_build_object('success', false, 'error', 'cannot_refer_self'); END IF;

  IF EXISTS (
    SELECT 1 FROM public.user_blocks ub
    WHERE (ub.blocker_id = v_caller_id AND ub.blocked_id = v_captain.id)
       OR (ub.blocker_id = v_captain.id AND ub.blocked_id = v_caller_id)
  ) THEN
    RETURN jsonb_build_object('success', false, 'error', 'user_block_active');
  END IF;

  SELECT r.captain_id, p.full_name, p.serial_id
  INTO v_existing_captain_id, v_existing_captain_name, v_existing_captain_serial
  FROM public.captain_rider_referrals r
  JOIN public.profiles p ON p.id = r.captain_id
  WHERE r.rider_id = v_caller_id AND r.unlinked_at IS NULL;

  IF v_existing_captain_id IS NOT NULL THEN
    IF v_existing_captain_id = v_captain.id THEN
      RETURN jsonb_build_object(
        'success', true, 'status', 'already_linked_to_this_captain', 'referred_role', v_caller_role,
        'captain_id', v_captain.id, 'captain_name', v_captain.full_name, 'captain_serial', v_captain.serial_id
      );
    END IF;
    RETURN jsonb_build_object(
      'success', false, 'error', 'already_linked_to_other_captain',
      'existing_captain_id', v_existing_captain_id, 'existing_captain_name', v_existing_captain_name,
      'existing_captain_serial', v_existing_captain_serial
    );
  END IF;

  -- Order 5/2: Riders who already joined via an invite link cannot re-link via any invite link again.
  IF v_is_rider THEN
    SELECT EXISTS (SELECT 1 FROM public.captain_rider_referrals r WHERE r.rider_id = v_caller_id)
    INTO v_has_prior_rider_link;
    IF v_has_prior_rider_link THEN
      RETURN jsonb_build_object('success', false, 'error', 'invite_link_already_used');
    END IF;
  END IF;

  INSERT INTO public.captain_rider_referrals (captain_id, rider_id, created_at)
  VALUES (v_captain.id, v_caller_id, now());

  -- Seed ONLY rider operational favorites (no forced insert into captain_favorite_riders).
  IF v_is_rider THEN
    INSERT INTO public.rider_favorite_captains (rider_id, captain_id, created_at)
    VALUES (v_caller_id, v_captain.id, now()) ON CONFLICT (rider_id, captain_id) DO NOTHING;

    IF EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'rider_favorite_captains' AND column_name = 'source'
    ) THEN
      UPDATE public.rider_favorite_captains SET source = 'REFERRAL_LINK'
      WHERE rider_id = v_caller_id AND captain_id = v_captain.id AND source = 'MANUAL';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'success', true, 'status', 'newly_linked', 'referred_role', v_caller_role,
    'captain_id', v_captain.id, 'captain_name', v_captain.full_name, 'captain_serial', v_captain.serial_id
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_captain_referral(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_captain_referral(text) TO authenticated, service_role;

-- 4. Update Temporal Report RPC to expose anonymous inviteWithdrawalsCount (zero PII)
CREATE OR REPLACE FUNCTION public.get_captain_temporal_report(p_captain_id uuid, p_month_key text DEFAULT NULL)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp AS $fn$
DECLARE
  v_month text := coalesce(nullif(trim(p_month_key), ''), to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'));
  v_parts jsonb;
  v_history jsonb;
BEGIN
  IF p_captain_id IS NULL OR v_month !~ '^\d{4}-(0[1-9]|1[0-2])$' THEN
    RAISE EXCEPTION 'invalid_temporal_report_arguments';
  END IF;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'partNumber', s.part_number, 'executedTripsCount', s.executed_trips_count,
    'favoritesAddedCount', s.favorites_added_count, 'favoritesRemovedCount', s.favorites_removed_count,
    'inviteWithdrawalsCount', coalesce(s.invite_withdrawals_count, 0),
    'captainPositiveCount', s.captain_positive_count, 'captainNegativeCount', s.captain_negative_count,
    'vehiclePositiveCount', s.vehicle_positive_count, 'vehicleNegativeCount', s.vehicle_negative_count
  ) ORDER BY s.part_number), '[]'::jsonb)
  INTO v_parts FROM public.captain_temporal_part_snapshots s
  WHERE s.captain_id = p_captain_id AND s.month_key = v_month;

  SELECT coalesce(jsonb_agg(row_obj ORDER BY month_key DESC), '[]'::jsonb) INTO v_history FROM (
    SELECT s.month_key, jsonb_build_object(
      'monthKey', s.month_key, 'executedTripsCount', sum(s.executed_trips_count),
      'favoritesNetDelta', sum(s.favorites_added_count) - sum(s.favorites_removed_count),
      'inviteWithdrawalsCount', sum(coalesce(s.invite_withdrawals_count, 0)),
      'captainPositiveCount', sum(s.captain_positive_count), 'captainNegativeCount', sum(s.captain_negative_count),
      'vehicleNegativeCount', sum(s.vehicle_negative_count)
    ) AS row_obj
    FROM public.captain_temporal_part_snapshots s WHERE s.captain_id = p_captain_id
    GROUP BY s.month_key ORDER BY s.month_key DESC LIMIT 6
  ) h;

  RETURN jsonb_build_object('monthKey', v_month, 'parts', v_parts, 'historicalMonths', v_history);
END;
$fn$;

REVOKE ALL ON FUNCTION public.get_captain_temporal_report(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_captain_temporal_report(uuid, text) TO service_role;

COMMIT;
