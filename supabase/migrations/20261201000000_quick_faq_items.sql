-- Quick FAQ items managed by Admin and displayed in the Rider/User Quick-FAQ Widget
CREATE TABLE IF NOT EXISTS public.quick_faq_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('rider', 'captain')),
  scope text NOT NULL CHECK (scope IN ('general', 'role_specific')),
  question_ar text NOT NULL,
  answer_ar text NOT NULL,
  question_en text NOT NULL DEFAULT '',
  answer_en text NOT NULL DEFAULT '',
  sort_order integer NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_quick_faq_role_scope_active
  ON public.quick_faq_items (role, scope, is_active, sort_order);

ALTER TABLE public.quick_faq_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Public can read active quick_faq_items" ON public.quick_faq_items;
CREATE POLICY "Public can read active quick_faq_items"
  ON public.quick_faq_items
  FOR SELECT
  USING (is_active = true);
