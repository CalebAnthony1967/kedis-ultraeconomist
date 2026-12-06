-- ============================================================================
-- Migration 011: Non-Breaking KIPPRA Multi-Corpus Document ETL & RAG Isolation
-- ============================================================================
-- Strictly additive migration on `kippra_repo_documents`.
-- NEVER alters or touches `national_indicators`, `county_indicators`, or `counties`.
-- Separates structural guidelines (`generation_guideline`) from factual policy
-- RAG (`factual_rag_evidence`: National policies, County CIDPs/ADPs, KIPPRA
-- publications) so templates never contaminate empirical policy answers.
-- ============================================================================

ALTER TABLE public.kippra_repo_documents
    ADD COLUMN IF NOT EXISTS doc_role VARCHAR(40) NOT NULL DEFAULT 'factual_rag_evidence',
    ADD COLUMN IF NOT EXISTS target_doc_type VARCHAR(80),
    ADD COLUMN IF NOT EXISTS jurisdiction_tier VARCHAR(24) NOT NULL DEFAULT 'national',
    ADD COLUMN IF NOT EXISTS county_code VARCHAR(8),
    ADD COLUMN IF NOT EXISTS county_name VARCHAR(120),
    ADD COLUMN IF NOT EXISTS sector VARCHAR(120),
    ADD COLUMN IF NOT EXISTS source_institution VARCHAR(180);

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_kippra_repo_docs_role'
    ) THEN
        ALTER TABLE public.kippra_repo_documents
            ADD CONSTRAINT chk_kippra_repo_docs_role
            CHECK (doc_role IN ('generation_guideline', 'factual_rag_evidence'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_kippra_repo_docs_tier'
    ) THEN
        ALTER TABLE public.kippra_repo_documents
            ADD CONSTRAINT chk_kippra_repo_docs_tier
            CHECK (jurisdiction_tier IN ('institutional', 'national', 'county'));
    END IF;
END $$;

-- Backfill existing institutional guidelines safely
UPDATE public.kippra_repo_documents
SET
    doc_role = 'generation_guideline',
    jurisdiction_tier = 'institutional',
    target_doc_type = COALESCE(target_doc_type, metadata_jsonb->>'target_doc_type', 'all_handbook')
WHERE collection_name = 'KIPPRA Institutional Guidelines'
   OR document_type ILIKE '%guideline%'
   OR document_type ILIKE '%template%'
   OR document_type ILIKE '%style%';

CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_role
    ON public.kippra_repo_documents(doc_role);
CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_target_type
    ON public.kippra_repo_documents(target_doc_type);
CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_tier_county
    ON public.kippra_repo_documents(jurisdiction_tier, county_code);
CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_sector
    ON public.kippra_repo_documents(sector);

-- Update existing 5-arg `search_kippra_repo_hybrid` in place so factual RAG queries
-- exclude `generation_guideline` rows automatically unless guidelines collection is requested.
CREATE OR REPLACE FUNCTION public.search_kippra_repo_hybrid(
    p_query TEXT,
    p_query_embedding VECTOR(384) DEFAULT NULL,
    p_collection TEXT DEFAULT NULL,
    p_year_min INT DEFAULT NULL,
    p_limit INT DEFAULT 8
)
RETURNS TABLE (
    chunk_id UUID,
    document_id UUID,
    dspace_uuid VARCHAR(120),
    handle_uri TEXT,
    title TEXT,
    publication_year INT,
    collection_name VARCHAR(255),
    document_type VARCHAR(100),
    section_heading TEXT,
    page_number INT,
    chunk_text TEXT,
    vector_score FLOAT,
    bm25_score FLOAT,
    rrf_score FLOAT
)
LANGUAGE sql
STABLE
AS $$
    WITH filtered_chunks AS (
        SELECT
            c.id AS chunk_id,
            c.document_id,
            d.dspace_uuid,
            d.handle_uri,
            d.title,
            d.publication_year,
            d.collection_name,
            d.document_type,
            c.section_heading,
            c.page_number,
            c.chunk_text,
            CASE
                WHEN p_query_embedding IS NOT NULL AND c.embedding IS NOT NULL
                    THEN GREATEST(0.0, 1.0 - (c.embedding <=> p_query_embedding))::FLOAT
                ELSE 0.0::FLOAT
            END AS v_score,
            CASE
                WHEN COALESCE(TRIM(p_query), '') <> ''
                    THEN ts_rank_cd(c.search_tsv, websearch_to_tsquery('english', p_query))::FLOAT
                ELSE 0.0::FLOAT
            END AS b_score
        FROM public.kippra_repo_chunks c
        INNER JOIN public.kippra_repo_documents d ON d.id = c.document_id
        WHERE d.status = 'indexed'
          AND (
              (p_collection IS NOT NULL AND p_collection ILIKE '%guideline%')
              OR COALESCE(
                    NULLIF(d.doc_role, ''),
                    NULLIF(d.metadata_jsonb->>'doc_role', ''),
                    CASE
                        WHEN d.collection_name = 'KIPPRA Institutional Guidelines' THEN 'generation_guideline'
                        ELSE 'factual_rag_evidence'
                    END
                 ) <> 'generation_guideline'
          )
          AND (p_collection IS NULL OR d.collection_name ILIKE '%' || p_collection || '%')
          AND (p_year_min IS NULL OR d.publication_year >= p_year_min)
          AND (
              COALESCE(TRIM(p_query), '') = ''
              OR c.search_tsv @@ websearch_to_tsquery('english', p_query)
              OR c.chunk_text ILIKE '%' || TRIM(p_query) || '%'
              OR d.title ILIKE '%' || TRIM(p_query) || '%'
              OR (p_query_embedding IS NOT NULL AND c.embedding IS NOT NULL)
          )
    ),
    ranked AS (
        SELECT
            fc.*,
            ROW_NUMBER() OVER (ORDER BY fc.v_score DESC, fc.b_score DESC) AS v_rank,
            ROW_NUMBER() OVER (ORDER BY fc.b_score DESC, fc.v_score DESC) AS b_rank
        FROM filtered_chunks fc
    )
    SELECT
        r.chunk_id,
        r.document_id,
        r.dspace_uuid,
        r.handle_uri,
        r.title,
        r.publication_year,
        r.collection_name,
        r.document_type,
        r.section_heading,
        r.page_number,
        r.chunk_text,
        r.v_score AS vector_score,
        r.b_score AS bm25_score,
        ((1.0 / (60.0 + r.v_rank)) + (1.0 / (60.0 + r.b_rank)))::FLOAT AS rrf_score
    FROM ranked r
    ORDER BY rrf_score DESC, v_score DESC, b_score DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 8), 1), 25);
$$;

-- Scoped Factual Policy Evidence RPC (supports jurisdiction tier, county_code, and sector boosts)
CREATE OR REPLACE FUNCTION public.search_kippra_policy_evidence_scoped(
    p_query TEXT,
    p_query_embedding VECTOR(384) DEFAULT NULL,
    p_jurisdiction_tier TEXT DEFAULT NULL,
    p_county_code TEXT DEFAULT NULL,
    p_sector TEXT DEFAULT NULL,
    p_year_min INT DEFAULT NULL,
    p_limit INT DEFAULT 8
)
RETURNS TABLE (
    chunk_id UUID,
    document_id UUID,
    dspace_uuid VARCHAR(120),
    handle_uri TEXT,
    title TEXT,
    publication_year INT,
    collection_name VARCHAR(255),
    document_type VARCHAR(100),
    jurisdiction_tier VARCHAR(24),
    county_code VARCHAR(8),
    county_name VARCHAR(120),
    sector VARCHAR(120),
    source_institution VARCHAR(180),
    section_heading TEXT,
    page_number INT,
    chunk_text TEXT,
    vector_score FLOAT,
    bm25_score FLOAT,
    rrf_score FLOAT
)
LANGUAGE sql
STABLE
AS $$
    WITH filtered_chunks AS (
        SELECT
            c.id AS chunk_id,
            c.document_id,
            d.dspace_uuid,
            d.handle_uri,
            d.title,
            d.publication_year,
            d.collection_name,
            d.document_type,
            d.jurisdiction_tier,
            d.county_code,
            d.county_name,
            d.sector,
            d.source_institution,
            c.section_heading,
            c.page_number,
            c.chunk_text,
            CASE
                WHEN p_query_embedding IS NOT NULL AND c.embedding IS NOT NULL
                    THEN GREATEST(0.0, 1.0 - (c.embedding <=> p_query_embedding))::FLOAT
                ELSE 0.0::FLOAT
            END AS v_score,
            CASE
                WHEN COALESCE(TRIM(p_query), '') <> ''
                    THEN ts_rank_cd(c.search_tsv, websearch_to_tsquery('english', p_query))::FLOAT
                ELSE 0.0::FLOAT
            END AS b_score,
            (
                CASE WHEN p_county_code IS NOT NULL AND d.county_code = p_county_code THEN 0.035 ELSE 0.0 END
                + CASE WHEN p_sector IS NOT NULL AND d.sector ILIKE '%' || p_sector || '%' THEN 0.02 ELSE 0.0 END
                + CASE WHEN p_jurisdiction_tier IS NOT NULL AND d.jurisdiction_tier = p_jurisdiction_tier THEN 0.015 ELSE 0.0 END
            )::FLOAT AS meta_boost
        FROM public.kippra_repo_chunks c
        INNER JOIN public.kippra_repo_documents d ON d.id = c.document_id
        WHERE d.status = 'indexed'
          AND COALESCE(d.doc_role, d.metadata_jsonb->>'doc_role', 'factual_rag_evidence') = 'factual_rag_evidence'
          AND (p_year_min IS NULL OR d.publication_year >= p_year_min)
          AND (
              p_county_code IS NULL
              OR d.county_code = p_county_code
              OR d.jurisdiction_tier IN ('national', 'institutional')
          )
          AND (
              COALESCE(TRIM(p_query), '') = ''
              OR c.search_tsv @@ websearch_to_tsquery('english', p_query)
              OR c.chunk_text ILIKE '%' || TRIM(p_query) || '%'
              OR d.title ILIKE '%' || TRIM(p_query) || '%'
              OR (p_query_embedding IS NOT NULL AND c.embedding IS NOT NULL)
          )
    ),
    ranked AS (
        SELECT
            fc.*,
            ROW_NUMBER() OVER (ORDER BY (fc.v_score + fc.meta_boost) DESC, fc.b_score DESC) AS v_rank,
            ROW_NUMBER() OVER (ORDER BY (fc.b_score + fc.meta_boost) DESC, fc.v_score DESC) AS b_rank
        FROM filtered_chunks fc
    )
    SELECT
        r.chunk_id,
        r.document_id,
        r.dspace_uuid,
        r.handle_uri,
        r.title,
        r.publication_year,
        r.collection_name,
        r.document_type,
        r.jurisdiction_tier,
        r.county_code,
        r.county_name,
        r.sector,
        r.source_institution,
        r.section_heading,
        r.page_number,
        r.chunk_text,
        r.v_score AS vector_score,
        r.b_score AS bm25_score,
        ((1.0 / (60.0 + r.v_rank)) + (1.0 / (60.0 + r.b_rank)) + r.meta_boost)::FLOAT AS rrf_score
    FROM ranked r
    ORDER BY rrf_score DESC, v_score DESC, b_score DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 8), 1), 25);
$$;

-- Scoped Structural Guideline RPC (retrieves `generation_guideline` chunks for a target_doc_type)
CREATE OR REPLACE FUNCTION public.search_kippra_guidelines_scoped(
    p_query TEXT,
    p_target_doc_type TEXT DEFAULT NULL,
    p_query_embedding VECTOR(384) DEFAULT NULL,
    p_limit INT DEFAULT 10
)
RETURNS TABLE (
    chunk_id UUID,
    document_id UUID,
    handle_uri TEXT,
    title TEXT,
    document_type VARCHAR(100),
    target_doc_type VARCHAR(80),
    section_heading TEXT,
    page_number INT,
    chunk_text TEXT,
    score FLOAT
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        c.id AS chunk_id,
        c.document_id,
        d.handle_uri,
        d.title,
        d.document_type,
        COALESCE(d.target_doc_type, d.metadata_jsonb->>'target_doc_type') AS target_doc_type,
        c.section_heading,
        c.page_number,
        c.chunk_text,
        (
            CASE
                WHEN p_target_doc_type IS NOT NULL
                 AND COALESCE(d.target_doc_type, d.metadata_jsonb->>'target_doc_type', '') = p_target_doc_type
                    THEN 2.0
                ELSE 0.5
            END
            + CASE
                WHEN p_query_embedding IS NOT NULL AND c.embedding IS NOT NULL
                    THEN GREATEST(0.0, 1.0 - (c.embedding <=> p_query_embedding))::FLOAT
                ELSE 0.0
              END
            + CASE
                WHEN COALESCE(TRIM(p_query), '') <> ''
                    THEN ts_rank_cd(c.search_tsv, websearch_to_tsquery('english', p_query))::FLOAT
                ELSE 0.0
              END
        )::FLOAT AS score
    FROM public.kippra_repo_chunks c
    INNER JOIN public.kippra_repo_documents d ON d.id = c.document_id
    WHERE d.status = 'indexed'
      AND COALESCE(
            NULLIF(d.doc_role, ''),
            NULLIF(d.metadata_jsonb->>'doc_role', ''),
            CASE WHEN d.collection_name = 'KIPPRA Institutional Guidelines' THEN 'generation_guideline' ELSE 'factual_rag_evidence' END
          ) = 'generation_guideline'
      AND (
          p_target_doc_type IS NULL
          OR COALESCE(d.target_doc_type, d.metadata_jsonb->>'target_doc_type', 'all_handbook') IN (p_target_doc_type, 'all_handbook')
          OR c.section_heading ILIKE '%' || REPLACE(p_target_doc_type, '_', ' ') || '%'
          OR c.chunk_text ILIKE '%' || REPLACE(p_target_doc_type, '_', ' ') || '%'
      )
    ORDER BY score DESC, c.page_number ASC, c.chunk_index ASC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 30);
$$;
