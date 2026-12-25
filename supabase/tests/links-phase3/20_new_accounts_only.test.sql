-- Run after 10_phase3.test.sql and 20261222093000_links_invites_new_accounts_only.sql.
DO $$ BEGIN
  IF has_function_privilege('authenticated', 'public.links_claim_invite(text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL: a signed-in account can still claim a link directly';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.links_claim_pending_attribution()', 'EXECUTE') THEN
    RAISE EXCEPTION 'FAIL: sign-up attribution cannot be claimed';
  END IF;
  RAISE NOTICE 'OK: only sign-up attribution can create an invitation';
END $$;
