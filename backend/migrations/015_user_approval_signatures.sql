-- ============================================================================
-- KEDIS Alpha Economist Agent — Migration 015
-- Post-Generation Cryptographic Document Approvals & Signatures (EAT Time)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.document_signatures (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    thread_id TEXT,
    document_title TEXT,
    content_hash TEXT,
    user_id TEXT,
    user_name TEXT,
    user_role TEXT,
    signature_hash TEXT,
    eat_timestamp TIMESTAMPTZ DEFAULT NOW(),
    decision TEXT CHECK (decision IN ('approved', 'rejected')),
    created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_signatures_thread ON public.document_signatures (thread_id);
CREATE INDEX IF NOT EXISTS idx_document_signatures_user ON public.document_signatures (user_id);
