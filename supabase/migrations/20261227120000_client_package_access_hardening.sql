-- =====================================================================
-- Closes access the client's package left open (Supabase grants new tables and functions to every
-- role by default). Row security already refuses these writes; this removes the permission too.
-- =====================================================================

BEGIN;

REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
  public.ad_credibility_ratings, public.vehicles, public.vehicle_captain_assignments, public.captain_ad_fingerprints,
  public.vehicle_ad_fingerprints, public.ad_listing_credibility_scores, public.captain_activity_period_counters,
  public.ad_campaign_scopes, public.ad_audit_events
  FROM anon, authenticated;

-- Trigger functions are run by their triggers only.
DO $do$
DECLARE
  f regprocedure;
BEGIN
  FOR f IN SELECT p.oid::regprocedure FROM pg_proc p
            WHERE p.pronamespace = 'public'::regnamespace AND p.prorettype = 'trigger'::regtype
              AND p.proname IN ('fn_cleanup_ref_fav_on_block', 'fn_credit_verified_unique_favorite', 'fn_log_favorite_captain_events',
                'fn_sync_temporal_snapshot_from_favorite', 'fn_sync_temporal_snapshot_from_rating', 'fn_sync_temporal_snapshot_from_trip',
                'fn_tag_referral_favorite_source', 'fn_verify_fav_ref_on_trip_exec', 'guard_captain_peer_invitation_cycle',
                'prevent_captain_legal_consent_mutation', 'prevent_ad_audit_events_mutation', 'sync_ad_campaigns_dual_columns',
                'trg_increment_captain_activity_counter')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %s FROM PUBLIC, anon, authenticated', f);
  END LOOP;
END;
$do$;

COMMIT;
