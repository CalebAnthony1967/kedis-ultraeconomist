-- ============================================================================
-- Migration 012: Fix KIPPRA Repository RLS Policies for Document & Template Ingestion
-- ============================================================================
-- Allows authenticated users, service roles, admins, and staff to ingest documents
-- and chunks into kippra_repo_documents and kippra_repo_chunks without hitting RLS errors.
-- ============================================================================

-- 1. Ensure RLS is enabled
ALTER TABLE public.kippra_repo_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.kippra_repo_chunks ENABLE ROW LEVEL SECURITY;

-- 2. Update kippra_repo_documents read & write policies
DROP POLICY IF EXISTS kedis_repo_docs_read ON public.kippra_repo_documents;
CREATE POLICY kedis_repo_docs_read ON public.kippra_repo_documents
    FOR SELECT USING (true);

DROP POLICY IF EXISTS kedis_repo_docs_write ON public.kippra_repo_documents;
CREATE POLICY kedis_repo_docs_write ON public.kippra_repo_documents
    FOR ALL 
    USING (
        auth.role() = 'service_role'
        OR auth.role() = 'authenticated'
        OR kedis_is_privileged_staff()
        OR current_user = 'postgres'
    )
    WITH CHECK (
        auth.role() = 'service_role'
        OR auth.role() = 'authenticated'
        OR kedis_is_privileged_staff()
        OR current_user = 'postgres'
    );

-- 3. Update kippra_repo_chunks read & write policies
DROP POLICY IF EXISTS kedis_repo_chunks_read ON public.kippra_repo_chunks;
CREATE POLICY kedis_repo_chunks_read ON public.kippra_repo_chunks
    FOR SELECT USING (true);

DROP POLICY IF EXISTS kedis_repo_chunks_write ON public.kippra_repo_chunks;
CREATE POLICY kedis_repo_chunks_write ON public.kippra_repo_chunks
    FOR ALL 
    USING (
        auth.role() = 'service_role'
        OR auth.role() = 'authenticated'
        OR kedis_is_privileged_staff()
        OR current_user = 'postgres'
    )
    WITH CHECK (
        auth.role() = 'service_role'
        OR auth.role() = 'authenticated'
        OR kedis_is_privileged_staff()
        OR current_user = 'postgres'
    );
