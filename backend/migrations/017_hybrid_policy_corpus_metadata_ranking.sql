-- ============================================================================
-- KEDIS Alpha Economist Managed Agent — Migration 017
-- Metadata-Ranked Hybrid KIPPRA Policy Corpus & Curated Authority Search
-- ============================================================================
-- Non-destructive, idempotent SQL migration:
--   1. Adds curated currency & statutory metadata columns on
--      `kippra_repo_documents` (`is_current`, `authority_tier`,
--      `statutes_and_programmes`) without altering existing empirical tables.
--   2. Adds column-guarded trigram/GIN indexes for exact Act/title/programme
--      matching alongside pgvector semantic search.
--   3. Adds `public.search_kippra_policy_evidence_hybrid` RPC uniting vector
--      similarity, BM25 full-text, exact lexical/title/statute matching,
--      sector/tier/document-type filtering, authority/recency weighting, and
--      unconditional exclusion of `generation_guideline` template documents.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "vector";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

ALTER TABLE public.kippra_repo_documents
    ADD COLUMN IF NOT EXISTS is_current BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS authority_tier SMALLINT NOT NULL DEFAULT 2,
    ADD COLUMN IF NOT EXISTS statutes_and_programmes TEXT[] NOT NULL DEFAULT '{}';

-- Column-guarded authority tier backfill (non-destructive)
DO $$
BEGIN
    UPDATE public.kippra_repo_documents
    SET authority_tier = CASE
        WHEN document_type ILIKE '%economic report%'
          OR document_type ILIKE '%vision 2030%'
          OR document_type ILIKE '%mtp%'
          OR document_type ILIKE '%framework%'
          OR document_type ILIKE '%act%'
          OR title ILIKE '%Kenya Economic Report%' THEN 1
        WHEN document_type ILIKE '%policy brief%'
          OR document_type ILIKE '%discussion paper%' THEN 2
        ELSE 3
    END
    WHERE authority_tier = 2;

    UPDATE public.kippra_repo_documents
    SET is_current = FALSE
    WHERE (title ~* '\m(draft|superseded|obsolete|archived|working\s+draft)\M' OR status = 'archived')
      AND is_current = TRUE;
END $$;

-- Column-guarded trigram & metadata indexes
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'kippra_repo_documents' AND column_name = 'title'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_title_trgm
            ON public.kippra_repo_documents USING gin (title gin_trgm_ops);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'kippra_repo_documents' AND column_name = 'statutes_and_programmes'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_statutes_gin
            ON public.kippra_repo_documents USING gin (statutes_and_programmes);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'kippra_repo_documents' AND column_name = 'subjects'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_subjects_gin
            ON public.kippra_repo_documents USING gin (subjects);
    END IF;

    CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_curated_rank
        ON public.kippra_repo_documents (doc_role, is_current, authority_tier, publication_year DESC);
END $$;

CREATE OR REPLACE FUNCTION public.search_kippra_policy_evidence_hybrid(
    p_query TEXT,
    p_lexical_terms TEXT[] DEFAULT NULL,
    p_query_embedding VECTOR(384) DEFAULT NULL,
    p_document_types TEXT[] DEFAULT NULL,
    p_sector TEXT DEFAULT NULL,
    p_jurisdiction_tier TEXT DEFAULT NULL,
    p_county_code TEXT DEFAULT NULL,
    p_year_min INT DEFAULT NULL,
    p_current_only BOOLEAN DEFAULT TRUE,
    p_limit INT DEFAULT 10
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
    authority_tier SMALLINT,
    is_current BOOLEAN,
    subjects TEXT[],
    statutes_and_programmes TEXT[],
    section_heading TEXT,
    page_number INT,
    chunk_text TEXT,
    vector_score FLOAT,
    bm25_score FLOAT,
    lexical_score FLOAT,
    rrf_score FLOAT
)
LANGUAGE sql
STABLE
AS $$
    WITH params AS (
        SELECT
            TRIM(COALESCE(p_query, '')) AS q,
            ARRAY(
                SELECT LOWER(TRIM(t))
                FROM unnest(COALESCE(p_lexical_terms, ARRAY[]::TEXT[])) AS t
                WHERE LENGTH(TRIM(t)) >= 2
            ) AS lex_terms,
            ARRAY(
                SELECT LOWER(TRIM(dt))
                FROM unnest(COALESCE(p_document_types, ARRAY[]::TEXT[])) AS dt
                WHERE LENGTH(TRIM(dt)) >= 2
            ) AS doc_types,
            EXTRACT(YEAR FROM NOW())::INT AS curr_year
    ),
    filtered_chunks AS (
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
            COALESCE(d.authority_tier, 2) AS authority_tier,
            COALESCE(d.is_current, TRUE) AS is_current,
            COALESCE(d.subjects, ARRAY[]::TEXT[]) AS subjects,
            COALESCE(d.statutes_and_programmes, ARRAY[]::TEXT[]) AS statutes_and_programmes,
            c.section_heading,
            c.page_number,
            c.chunk_text,
            CASE
                WHEN p_query_embedding IS NOT NULL AND c.embedding IS NOT NULL
                    THEN GREATEST(0.0, 1.0 - (c.embedding <=> p_query_embedding))::FLOAT
                ELSE 0.0::FLOAT
            END AS v_score,
            CASE
                WHEN params.q <> ''
                    THEN ts_rank_cd(c.search_tsv, websearch_to_tsquery('english', params.q))::FLOAT
                ELSE 0.0::FLOAT
            END AS b_score,
            (
                CASE WHEN params.q <> '' THEN GREATEST(
                    similarity(LOWER(COALESCE(d.title, '')), LOWER(params.q)),
                    CASE WHEN d.title ILIKE '%' || params.q || '%' THEN 0.85 ELSE 0.0 END,
                    CASE WHEN c.chunk_text ILIKE '%' || params.q || '%' THEN 0.65 ELSE 0.0 END
                ) ELSE 0.0 END
                + COALESCE((
                    SELECT LEAST(0.60, COUNT(*)::FLOAT * 0.16)
                    FROM unnest(params.lex_terms) AS lt
                    WHERE LOWER(COALESCE(d.title, '')) LIKE '%' || lt || '%'
                       OR LOWER(COALESCE(c.chunk_text, '')) LIKE '%' || lt || '%'
                       OR EXISTS (SELECT 1 FROM unnest(COALESCE(d.statutes_and_programmes, ARRAY[]::TEXT[])) st WHERE LOWER(st) LIKE '%' || lt || '%')
                       OR EXISTS (SELECT 1 FROM unnest(COALESCE(d.subjects, ARRAY[]::TEXT[])) sb WHERE LOWER(sb) LIKE '%' || lt || '%')
                ), 0.0)
            )::FLOAT AS lex_score,
            (
                CASE WHEN COALESCE(d.is_current, TRUE) THEN 0.030 ELSE -0.040 END
                + CASE COALESCE(d.authority_tier, 2) WHEN 1 THEN 0.035 WHEN 2 THEN 0.020 ELSE 0.005 END
                + CASE
                    WHEN d.publication_year IS NOT NULL AND d.publication_year >= (params.curr_year - 2) THEN 0.030
                    WHEN d.publication_year IS NOT NULL AND d.publication_year >= (params.curr_year - 5) THEN 0.015
                    ELSE 0.0
                  END
                + CASE WHEN p_county_code IS NOT NULL AND d.county_code = p_county_code THEN 0.040 ELSE 0.0 END
                + CASE WHEN p_sector IS NOT NULL AND d.sector ILIKE '%' || p_sector || '%' THEN 0.030 ELSE 0.0 END
                + CASE WHEN p_jurisdiction_tier IS NOT NULL AND d.jurisdiction_tier = p_jurisdiction_tier THEN 0.015 ELSE 0.0 END
                + CASE
                    WHEN array_length(params.doc_types, 1) > 0
                     AND EXISTS (SELECT 1 FROM unnest(params.doc_types) dt WHERE LOWER(COALESCE(d.document_type, '')) LIKE '%' || dt || '%')
                    THEN 0.025 ELSE 0.0
                  END
            )::FLOAT AS meta_boost
        FROM public.kippra_repo_chunks c
        INNER JOIN public.kippra_repo_documents d ON d.id = c.document_id
        CROSS JOIN params
        WHERE d.status = 'indexed'
          AND COALESCE(
                NULLIF(d.doc_role, ''),
                NULLIF(d.metadata_jsonb->>'doc_role', ''),
                CASE
                    WHEN d.collection_name = 'KIPPRA Institutional Guidelines' THEN 'generation_guideline'
                    ELSE 'factual_rag_evidence'
                END
              ) = 'factual_rag_evidence'
          AND d.title !~* '\m(template|formatting\s+standard|style\s+guide|editorial\s+guidelines?)\M'
          AND (NOT COALESCE(p_current_only, TRUE) OR COALESCE(d.is_current, TRUE) = TRUE)
          AND (p_year_min IS NULL OR d.publication_year >= p_year_min)
          AND (
              p_county_code IS NULL
              OR d.county_code = p_county_code
              OR d.jurisdiction_tier IN ('national', 'institutional')
          )
          AND (
              params.q = ''
              OR c.search_tsv @@ websearch_to_tsquery('english', params.q)
              OR c.chunk_text ILIKE '%' || params.q || '%'
              OR d.title ILIKE '%' || params.q || '%'
              OR EXISTS (
                  SELECT 1 FROM unnest(params.lex_terms) AS lt
                  WHERE LOWER(COALESCE(d.title, '')) LIKE '%' || lt || '%'
                     OR LOWER(COALESCE(c.chunk_text, '')) LIKE '%' || lt || '%'
                     OR EXISTS (SELECT 1 FROM unnest(COALESCE(d.statutes_and_programmes, ARRAY[]::TEXT[])) st WHERE LOWER(st) LIKE '%' || lt || '%')
              )
              OR (p_query_embedding IS NOT NULL AND c.embedding IS NOT NULL)
          )
    ),
    ranked AS (
        SELECT
            fc.*,
            ROW_NUMBER() OVER (ORDER BY (fc.v_score + fc.meta_boost) DESC, fc.b_score DESC) AS v_rank,
            ROW_NUMBER() OVER (ORDER BY (fc.b_score + fc.meta_boost) DESC, fc.v_score DESC) AS b_rank,
            ROW_NUMBER() OVER (ORDER BY (fc.lex_score + fc.meta_boost) DESC, fc.b_score DESC) AS lex_rank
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
        r.authority_tier,
        r.is_current,
        r.subjects,
        r.statutes_and_programmes,
        r.section_heading,
        r.page_number,
        r.chunk_text,
        r.v_score AS vector_score,
        r.b_score AS bm25_score,
        r.lex_score AS lexical_score,
        ((1.0 / (60.0 + r.v_rank)) + (1.0 / (60.0 + r.b_rank)) + (1.0 / (60.0 + r.lex_rank)) + r.meta_boost)::FLOAT AS rrf_score
    FROM ranked r
    ORDER BY rrf_score DESC, lexical_score DESC, v_score DESC, b_score DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 10), 1), 30);
$$;
