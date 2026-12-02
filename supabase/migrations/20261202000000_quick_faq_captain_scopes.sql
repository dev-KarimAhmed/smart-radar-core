-- Expand quick_faq_items.scope to support Captain's 4 sections alongside Rider's 2 sections
ALTER TABLE public.quick_faq_items
  DROP CONSTRAINT IF EXISTS quick_faq_items_scope_check;

ALTER TABLE public.quick_faq_items
  ADD CONSTRAINT quick_faq_items_scope_check
  CHECK (scope IN ('general', 'role_specific', 'referral', 'advertiser', 'captain_user'));
