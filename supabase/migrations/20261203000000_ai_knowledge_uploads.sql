-- Audit table for Admin PDF Knowledge Base uploads forwarded to Radar RAG System
CREATE TABLE IF NOT EXISTS public.ai_knowledge_uploads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  filename text NOT NULL,
  sector text NOT NULL DEFAULT 'auto',
  pages_parsed integer NOT NULL DEFAULT 0,
  chunks_indexed integer NOT NULL DEFAULT 0,
  uploaded_by uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
