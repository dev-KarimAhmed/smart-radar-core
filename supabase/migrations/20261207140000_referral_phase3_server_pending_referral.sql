-- Migration: 20261207140000_referral_phase3_server_pending_referral.sql
-- Phase 3 of the referral & favorites remediation plan: the referral survives email confirmation.
-- Requires 20261207130000_referral_phase2_decouple_favorites.sql.
--
-- /api/auth/register stores the ?ref= code here with the service role right after the auth user
-- is created. The first authenticated session of that user (same tab, a new tab from the email
-- link, or another device) calls claim_pending_referral(), which runs the normal claim logic.
-- Nothing client-side can write to this table.
--
-- The ?wg= WhatsApp group system is NOT touched by this migration.

BEGIN;

CREATE TABLE IF NOT EXISTS public.pending_referrals (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  captain_ref text NOT NULL CHECK (char_length(captain_ref) BETWEEN 1 AND 64),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_attempt_at timestamptz,
  attempts integer NOT NULL DEFAULT 0
);

ALTER TABLE public.pending_referrals ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.pending_referrals FROM PUBLIC, anon, authenticated;
GRANT ALL ON public.pending_referrals TO service_role;
-- No policies on purpose: only the service role (register API) and SECURITY DEFINER functions touch it.

CREATE OR REPLACE FUNCTION public.claim_pending_referral()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
  v_ref text;
  v_result jsonb;
  v_error text;
BEGIN
  IF v_user_id IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'authentication_required');
  END IF;

  SELECT captain_ref INTO v_ref
  FROM public.pending_referrals
  WHERE user_id = v_user_id
  FOR UPDATE;

  IF v_ref IS NULL THEN
    RETURN jsonb_build_object('success', false, 'error', 'no_pending_referral');
  END IF;

  v_result := public.claim_captain_referral(v_ref);
  v_error := v_result->>'error';

  -- Keep the row only when the claim could succeed later (profile row not created yet).
  IF coalesce((v_result->>'success')::boolean, false) OR v_error IS DISTINCT FROM 'profile_not_found' THEN
    DELETE FROM public.pending_referrals WHERE user_id = v_user_id;
  ELSE
    UPDATE public.pending_referrals
    SET attempts = attempts + 1, last_attempt_at = now()
    WHERE user_id = v_user_id;
  END IF;

  RETURN v_result || jsonb_build_object('source', 'server_pending');
END;
$function$;

REVOKE ALL ON FUNCTION public.claim_pending_referral() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.claim_pending_referral() TO authenticated, service_role;

COMMIT;
