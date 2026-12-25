-- Only new accounts count as invited. An invite now reaches an account solely through the
-- pending attribution the server stores at sign-up; links_claim_pending_attribution() still
-- calls links_claim_invite() as its owner.

REVOKE EXECUTE ON FUNCTION public.links_claim_invite(text) FROM authenticated;
