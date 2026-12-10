-- ============================================================================
-- KEDIS Sovereign Platform — Migration 005 (Phase 1)
-- Unified Semantic Layer, KIPPRA Public Policy Repository (DSpace 7/8),
-- LangGraph Checkpoints, Hash-Bound HITL Approvals, Least-Privilege RLS,
-- and P50/P99 Materialized Views
-- Target: PostgreSQL 15+ + pgvector (+ PostGIS when installed) / Supabase
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "vector";

DO $$
BEGIN
    CREATE EXTENSION IF NOT EXISTS "postgis";
EXCEPTION
    WHEN OTHERS THEN
        RAISE NOTICE 'PostGIS extension not preinstalled on host; spatial geometry columns skipped where unsupported.';
END
$$;

-- ============================================================================
-- 1. SEMANTIC LAYER HARDENING: metric_catalog + Weighted Aggregation Guards
-- ============================================================================
ALTER TABLE metric_catalog
    ADD COLUMN IF NOT EXISTS aggregation_formula TEXT DEFAULT 'SUM(numerator) / NULLIF(SUM(denominator), 0)',
    ADD COLUMN IF NOT EXISTS requires_small_cell_suppression BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS min_cell_threshold INT NOT NULL DEFAULT 5,
    ADD COLUMN IF NOT EXISTS entity_level_scope TEXT[] NOT NULL DEFAULT ARRAY['National', 'County', 'Sub-County', 'Ward'];

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'metric_catalog'
          AND column_name = 'search_tsv'
    ) THEN
        ALTER TABLE metric_catalog
            ADD COLUMN search_tsv TSVECTOR GENERATED ALWAYS AS (
                to_tsvector(
                    'english',
                    COALESCE(name, '') || ' ' ||
                    COALESCE(domain, '') || ' ' ||
                    COALESCE(subdomain, '') || ' ' ||
                    COALESCE(methodology_text, '')
                )
            ) STORED;
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_metric_catalog_search_tsv
    ON metric_catalog USING gin (search_tsv);

-- Prevent unweighted SUM / AVERAGE on Percentage or Rate indicators
CREATE OR REPLACE FUNCTION enforce_metric_catalog_weighted_agg()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.unit IN ('Percentage', 'Rate') AND NEW.valid_aggregation IN ('SUM', 'AVERAGE') THEN
        RAISE EXCEPTION
            'KEDIS Semantic Layer Violation: Indicator "%" with unit "%" cannot use unweighted aggregation "%". Use WEIGHTED_AVG or NONE.',
            NEW.indicator_code, NEW.unit, NEW.valid_aggregation;
    END IF;

    IF NEW.valid_aggregation = 'WEIGHTED_AVG' AND (
        COALESCE(TRIM(NEW.numerator_col), '') = '' OR
        COALESCE(TRIM(NEW.denominator_col), '') = ''
    ) THEN
        RAISE EXCEPTION
            'KEDIS Semantic Layer Violation: WEIGHTED_AVG indicator "%" requires explicit numerator_col and denominator_col.',
            NEW.indicator_code;
    END IF;

    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_metric_catalog_weighted_agg ON metric_catalog;
CREATE TRIGGER trg_metric_catalog_weighted_agg
    BEFORE INSERT OR UPDATE ON metric_catalog
    FOR EACH ROW
    EXECUTE FUNCTION enforce_metric_catalog_weighted_agg();

-- Deterministic SQL helpers for weighted ratio calculation and N < 5 small-cell privacy suppression
CREATE OR REPLACE FUNCTION kedis_compute_weighted_metric(
    p_numerator NUMERIC,
    p_denominator NUMERIC
)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE
        WHEN p_denominator IS NULL OR p_denominator = 0 THEN NULL
        ELSE ROUND(p_numerator / NULLIF(p_denominator, 0), 6)
    END;
$$;

CREATE OR REPLACE FUNCTION kedis_suppress_small_cell(
    p_sample_count BIGINT,
    p_value NUMERIC,
    p_threshold INT DEFAULT 5
)
RETURNS NUMERIC
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE
        WHEN p_sample_count IS NOT NULL AND p_sample_count < COALESCE(p_threshold, 5) THEN NULL
        ELSE p_value
    END;
$$;

-- Seed canonical Kenyan indicators with strict numerator/denominator provenance
INSERT INTO metric_catalog (
    indicator_code, name, domain, subdomain, unit, valid_aggregation,
    numerator_col, denominator_col, aggregation_formula,
    source_agency, temporal_coverage, methodology_text, entity_level_scope
) VALUES
(
    'KE_MACRO_CPI_INFLATION',
    'Overall Inflation Rate (CPI Annual Average)',
    'Macroeconomic',
    'Prices & Monetary',
    'Percentage',
    'WEIGHTED_AVG',
    'cpi_weighted_index_change',
    'cpi_basket_weight_total',
    'SUM(cpi_weighted_index_change) / NULLIF(SUM(cpi_basket_weight_total), 0)',
    'Kenya National Bureau of Statistics (KNBS)',
    '2013-2025',
    'Year-on-year percentage change in the Consumer Price Index weighted by household expenditure basket weights across urban and rural strata.',
    ARRAY['National']
),
(
    'KE_MACRO_REAL_GDP_GROWTH',
    'Real GDP Growth Rate',
    'Macroeconomic',
    'National Accounts',
    'Percentage',
    'WEIGHTED_AVG',
    'real_gdp_delta_kes_mn',
    'prior_real_gdp_kes_mn',
    'SUM(real_gdp_delta_kes_mn) / NULLIF(SUM(prior_real_gdp_kes_mn), 0) * 100',
    'Kenya National Bureau of Statistics (KNBS)',
    '2013-2025',
    'Constant-price Gross Domestic Product annual growth rate rebased to 2016 prices per SNA 2008 methodology.',
    ARRAY['National']
),
(
    'KE_COUNTY_OSR_KES',
    'County Own Source Revenue (OSR)',
    'Fiscal',
    'Devolution Finance',
    'Currency',
    'SUM',
    'osr_collected_kes',
    NULL,
    'SUM(osr_collected_kes)',
    'Controller of Budget / National Treasury',
    '2013-2025',
    'Total annual locally collected county revenue in Kenyan Shillings reported by the Office of the Controller of Budget.',
    ARRAY['County']
),
(
    'KE_EDU_WARD_COMPLETION_PCT',
    'Primary & JSS Net Completion Rate',
    'Education',
    'Basic Education Access',
    'Percentage',
    'WEIGHTED_AVG',
    'completing_pupils_count',
    'eligible_cohort_population',
    'SUM(completing_pupils_count) / NULLIF(SUM(eligible_cohort_population), 0) * 100',
    'Ministry of Education / KNBS',
    '2016-2025',
    'Cohort-weighted school completion rate enforcing numerator/denominator aggregation and small-cell suppression below N=5.',
    ARRAY['National', 'County', 'Sub-County', 'Ward']
),
(
    'KE_HEALTH_MMR_PER_100K',
    'Maternal Mortality Ratio (per 100,000 live births)',
    'Health',
    'Reproductive & Maternal Health',
    'Rate',
    'WEIGHTED_AVG',
    'maternal_deaths_weighted',
    'live_births_count',
    'SUM(maternal_deaths_weighted) / NULLIF(SUM(live_births_count), 0) * 100000',
    'KDHS / Ministry of Health',
    '2014-2024',
    'Institutional and survey-weighted maternal deaths per 100,000 live births; small-cell ward suppression strictly enforced for N < 5.',
    ARRAY['National', 'County', 'Sub-County', 'Ward']
)
ON CONFLICT (indicator_code) DO UPDATE SET
    aggregation_formula = EXCLUDED.aggregation_formula,
    numerator_col = COALESCE(metric_catalog.numerator_col, EXCLUDED.numerator_col),
    denominator_col = COALESCE(metric_catalog.denominator_col, EXCLUDED.denominator_col),
    methodology_text = EXCLUDED.methodology_text,
    updated_at = NOW();

-- ============================================================================
-- 2. KIPPRA PUBLIC POLICY REPOSITORY MIRROR (DSpace 7/8 Hybrid RAG Tables)
-- ============================================================================
CREATE TABLE IF NOT EXISTS kippra_repo_documents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    dspace_uuid VARCHAR(120) UNIQUE NOT NULL,
    handle_uri TEXT UNIQUE NOT NULL,
    title TEXT NOT NULL,
    authors TEXT[] NOT NULL DEFAULT '{}',
    publication_year INT,
    collection_name VARCHAR(255) NOT NULL DEFAULT 'KIPPRA Policy Publications',
    document_type VARCHAR(100) NOT NULL DEFAULT 'Policy Brief',
    abstract TEXT DEFAULT '',
    subjects TEXT[] NOT NULL DEFAULT '{}',
    language VARCHAR(16) NOT NULL DEFAULT 'en',
    pdf_source_url TEXT,
    minio_pdf_path TEXT,
    content_sha256 VARCHAR(64),
    last_modified_dspace TIMESTAMP WITH TIME ZONE,
    last_harvested_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    status VARCHAR(30) NOT NULL DEFAULT 'indexed' CHECK (status IN ('pending', 'indexed', 'failed', 'archived')),
    metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_year ON kippra_repo_documents(publication_year DESC);
CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_collection ON kippra_repo_documents(collection_name);
CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_status ON kippra_repo_documents(status);
CREATE INDEX IF NOT EXISTS idx_kippra_repo_docs_meta ON kippra_repo_documents USING gin (metadata_jsonb);

CREATE TABLE IF NOT EXISTS kippra_repo_chunks (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    document_id UUID NOT NULL REFERENCES kippra_repo_documents(id) ON DELETE CASCADE,
    chunk_index INT NOT NULL DEFAULT 0,
    section_heading TEXT NOT NULL DEFAULT 'Body',
    page_number INT NOT NULL DEFAULT 1,
    chunk_text TEXT NOT NULL,
    token_count INT NOT NULL DEFAULT 0,
    embedding VECTOR(384),
    search_tsv TSVECTOR GENERATED ALWAYS AS (
        to_tsvector('english', COALESCE(section_heading, '') || ' ' || COALESCE(chunk_text, ''))
    ) STORED,
    metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (document_id, chunk_index)
);

CREATE INDEX IF NOT EXISTS idx_kippra_repo_chunks_doc ON kippra_repo_chunks(document_id, chunk_index);
CREATE INDEX IF NOT EXISTS idx_kippra_repo_chunks_tsv ON kippra_repo_chunks USING gin (search_tsv);
CREATE INDEX IF NOT EXISTS idx_kippra_repo_chunks_embedding
    ON kippra_repo_chunks USING ivfflat (embedding vector_cosine_ops) WITH (lists = 100);

-- Hybrid Reciprocal Rank Fusion (pgvector cosine + BM25 tsvector) RPC
CREATE OR REPLACE FUNCTION search_kippra_repo_hybrid(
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
        FROM kippra_repo_chunks c
        INNER JOIN kippra_repo_documents d ON d.id = c.document_id
        WHERE d.status = 'indexed'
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
        (
            (CASE WHEN p_query_embedding IS NOT NULL AND r.v_score > 0 THEN 1.0 / (60.0 + r.v_rank) ELSE 0.0 END) +
            (CASE WHEN r.b_score > 0 THEN 1.0 / (60.0 + r.b_rank) ELSE 0.0 END) +
            0.001
        )::FLOAT AS rrf_score
    FROM ranked r
    ORDER BY rrf_score DESC, r.v_score DESC, r.b_score DESC
    LIMIT LEAST(GREATEST(p_limit, 1), 50);
$$;

-- ============================================================================
-- 3. AGENT THREADS, RUNS, LANGGRAPH CHECKPOINTS & HASH-BOUND HITL APPROVALS
-- ============================================================================
ALTER TABLE agent_threads
    ADD COLUMN IF NOT EXISTS rolling_summary TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS active_artifacts JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS preferred_language VARCHAR(10) NOT NULL DEFAULT 'en',
    ADD COLUMN IF NOT EXISTS ui_scope JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS staff_role VARCHAR(50) NOT NULL DEFAULT 'researcher';

ALTER TABLE agent_runs
    ADD COLUMN IF NOT EXISTS parent_run_id UUID REFERENCES agent_runs(run_id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS route_taken VARCHAR(50),
    ADD COLUMN IF NOT EXISTS groundedness_score NUMERIC(5, 4),
    ADD COLUMN IF NOT EXISTS checkpoint_id VARCHAR(120),
    ADD COLUMN IF NOT EXISTS action_hash VARCHAR(64),
    ADD COLUMN IF NOT EXISTS diagnostic_flags JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS citations_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS environment VARCHAR(30) NOT NULL DEFAULT 'production',
    ADD COLUMN IF NOT EXISTS archived_at TIMESTAMP WITH TIME ZONE;

CREATE INDEX IF NOT EXISTS idx_agent_runs_route ON agent_runs(route_taken);
CREATE INDEX IF NOT EXISTS idx_agent_runs_parent ON agent_runs(parent_run_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_created ON agent_runs(created_at DESC);

-- LangGraph PostgresSaver durable state checkpoint table
CREATE TABLE IF NOT EXISTS langgraph_checkpoints (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    thread_id UUID NOT NULL REFERENCES agent_threads(thread_id) ON DELETE CASCADE,
    checkpoint_ns VARCHAR(120) NOT NULL DEFAULT 'default',
    checkpoint_id VARCHAR(120) NOT NULL,
    parent_checkpoint_id VARCHAR(120),
    surface VARCHAR(50) NOT NULL CHECK (surface IN ('data_explorer', 'alpha_economist')),
    state_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
    metadata_jsonb JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (thread_id, checkpoint_ns, checkpoint_id)
);

CREATE INDEX IF NOT EXISTS idx_lg_checkpoints_thread ON langgraph_checkpoints(thread_id, created_at DESC);

-- Hash-bound idempotent HITL Gate 1 / Gate 2 / Gate 3 approval records
CREATE TABLE IF NOT EXISTS hitl_approvals (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    thread_id UUID NOT NULL REFERENCES agent_threads(thread_id) ON DELETE CASCADE,
    checkpoint_id VARCHAR(120) NOT NULL,
    action_hash VARCHAR(64) NOT NULL,
    gate_type VARCHAR(30) NOT NULL CHECK (gate_type IN ('gate_1_scope', 'gate_2_governance', 'gate_3_methodology')),
    decision VARCHAR(20) NOT NULL CHECK (decision IN ('pending', 'approved', 'edited', 'rejected', 'expired')),
    reviewer_user_id UUID,
    reviewer_role VARCHAR(50),
    edited_parameters JSONB DEFAULT '{}'::jsonb,
    sql_preview TEXT DEFAULT '',
    estimated_rows INT DEFAULT 0,
    rationale TEXT DEFAULT '',
    decided_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (thread_id, checkpoint_id, action_hash)
);

CREATE INDEX IF NOT EXISTS idx_hitl_approvals_decision ON hitl_approvals(decision, created_at DESC);

-- ============================================================================
-- 4. LEAST-PRIVILEGE ROLE HARDENING (kedis_agent_ro) & POSTGRESQL RLS
-- ============================================================================
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kedis_agent_ro') THEN
        CREATE ROLE kedis_agent_ro NOLOGIN;
    END IF;
EXCEPTION
    WHEN insufficient_privilege OR duplicate_object THEN
        RAISE NOTICE 'Role kedis_agent_ro creation skipped or already managed by host.';
END
$$;

DO $$
BEGIN
    ALTER ROLE kedis_agent_ro SET statement_timeout = '10s';
    ALTER ROLE kedis_agent_ro SET default_transaction_read_only = on;
EXCEPTION
    WHEN insufficient_privilege THEN
        RAISE NOTICE 'Host restricts ALTER ROLE defaults for kedis_agent_ro; session-level SET TRANSACTION READ ONLY remains enforced.';
END
$$;

-- Helper functions reading PostgreSQL GUC session vars or Supabase JWT claims cleanly
CREATE OR REPLACE FUNCTION kedis_current_staff_role()
RETURNS TEXT
LANGUAGE sql
STABLE
AS $$
    SELECT LOWER(
        COALESCE(
            NULLIF(current_setting('app.staff_role', true), ''),
            NULLIF(current_setting('request.jwt.claim.role', true), ''),
            CASE
                WHEN current_user IN ('postgres', 'service_role', 'supabase_admin') THEN 'service_role'
                WHEN current_user = 'kedis_agent_ro' THEN 'agent_readonly'
                ELSE 'anonymous'
            END
        )
    );
$$;

CREATE OR REPLACE FUNCTION kedis_current_user_id()
RETURNS UUID
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    raw_id TEXT;
BEGIN
    raw_id := COALESCE(
        NULLIF(current_setting('app.user_id', true), ''),
        NULLIF(current_setting('request.jwt.claim.sub', true), '')
    );
    IF raw_id IS NULL THEN
        RETURN NULL;
    END IF;
    RETURN raw_id::UUID;
EXCEPTION
    WHEN OTHERS THEN
        RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION kedis_is_privileged_staff()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
AS $$
    SELECT kedis_current_staff_role() IN (
        'service_role', 'admin', 'kippra_admin', 'director', 'principal_secretary', 'authenticated'
    );
$$;

-- Lock down kedis_agent_ro strictly to safe read-only analytical & repository tables
GRANT USAGE ON SCHEMA public TO kedis_agent_ro;
GRANT SELECT ON TABLE metric_catalog, kippra_repo_documents, kippra_repo_chunks TO kedis_agent_ro;

DO $$
DECLARE
    tbl TEXT;
BEGIN
    FOREACH tbl IN ARRAY ARRAY[
        'agent_threads', 'agent_runs', 'evaluator_scores',
        'langgraph_checkpoints', 'hitl_approvals',
        'evaluation_alerts', 'alert_incidents', 'integrity_annotation_queue'
    ] LOOP
        IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = tbl) THEN
            EXECUTE format('REVOKE ALL PRIVILEGES ON TABLE public.%I FROM kedis_agent_ro', tbl);
        END IF;
    END LOOP;

    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_schema = 'public' AND table_name = 'indicators') THEN
        EXECUTE 'GRANT SELECT ON TABLE public.indicators TO kedis_agent_ro';
    END IF;
EXCEPTION
    WHEN insufficient_privilege THEN
        RAISE NOTICE 'Some privilege adjustments for kedis_agent_ro were skipped due to managed host permissions.';
END
$$;

-- Enable & enforce RBAC-scoped RLS policies
ALTER TABLE kippra_repo_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE kippra_repo_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE langgraph_checkpoints ENABLE ROW LEVEL SECURITY;
ALTER TABLE hitl_approvals ENABLE ROW LEVEL SECURITY;

-- Replace permissive USING (true) placeholders from migrations 001/002
DROP POLICY IF EXISTS staff_isolation_threads ON agent_threads;
DROP POLICY IF EXISTS staff_read_write_threads ON agent_threads;
DROP POLICY IF EXISTS kedis_threads_rbac_select ON agent_threads;
CREATE POLICY kedis_threads_rbac_select ON agent_threads
    FOR SELECT USING (
        kedis_is_privileged_staff()
        OR user_id IS NULL
        OR user_id = kedis_current_user_id()
    );
DROP POLICY IF EXISTS kedis_threads_rbac_write ON agent_threads;
CREATE POLICY kedis_threads_rbac_write ON agent_threads
    FOR ALL USING (
        kedis_is_privileged_staff()
        OR user_id IS NULL
        OR user_id = kedis_current_user_id()
    ) WITH CHECK (
        kedis_is_privileged_staff()
        OR user_id IS NULL
        OR user_id = kedis_current_user_id()
    );

DROP POLICY IF EXISTS staff_isolation_runs ON agent_runs;
DROP POLICY IF EXISTS staff_read_write_runs ON agent_runs;
DROP POLICY IF EXISTS kedis_runs_rbac_access ON agent_runs;
CREATE POLICY kedis_runs_rbac_access ON agent_runs
    FOR ALL USING (
        kedis_is_privileged_staff()
        OR EXISTS (
            SELECT 1 FROM agent_threads t
            WHERE t.thread_id = agent_runs.thread_id
              AND (t.user_id IS NULL OR t.user_id = kedis_current_user_id())
        )
    ) WITH CHECK (
        kedis_is_privileged_staff()
        OR EXISTS (
            SELECT 1 FROM agent_threads t
            WHERE t.thread_id = agent_runs.thread_id
              AND (t.user_id IS NULL OR t.user_id = kedis_current_user_id())
        )
    );

DROP POLICY IF EXISTS staff_isolation_evals ON evaluator_scores;
DROP POLICY IF EXISTS staff_read_write_evals ON evaluator_scores;
DROP POLICY IF EXISTS kedis_evals_rbac_access ON evaluator_scores;
CREATE POLICY kedis_evals_rbac_access ON evaluator_scores
    FOR ALL USING (
        kedis_is_privileged_staff()
        OR EXISTS (
            SELECT 1
            FROM agent_runs r
            JOIN agent_threads t ON t.thread_id = r.thread_id
            WHERE r.run_id = evaluator_scores.run_id
              AND (t.user_id IS NULL OR t.user_id = kedis_current_user_id())
        )
    ) WITH CHECK (kedis_is_privileged_staff());

DROP POLICY IF EXISTS public_read_metric_catalog ON metric_catalog;
DROP POLICY IF EXISTS kedis_metric_catalog_read ON metric_catalog;
CREATE POLICY kedis_metric_catalog_read ON metric_catalog
    FOR SELECT USING (is_active = TRUE OR kedis_is_privileged_staff());
DROP POLICY IF EXISTS kedis_metric_catalog_write ON metric_catalog;
CREATE POLICY kedis_metric_catalog_write ON metric_catalog
    FOR ALL USING (kedis_is_privileged_staff()) WITH CHECK (kedis_is_privileged_staff());

DROP POLICY IF EXISTS kedis_repo_docs_read ON kippra_repo_documents;
CREATE POLICY kedis_repo_docs_read ON kippra_repo_documents
    FOR SELECT USING (status = 'indexed' OR kedis_is_privileged_staff());
DROP POLICY IF EXISTS kedis_repo_docs_write ON kippra_repo_documents;
CREATE POLICY kedis_repo_docs_write ON kippra_repo_documents
    FOR ALL USING (kedis_is_privileged_staff()) WITH CHECK (kedis_is_privileged_staff());

DROP POLICY IF EXISTS kedis_repo_chunks_read ON kippra_repo_chunks;
CREATE POLICY kedis_repo_chunks_read ON kippra_repo_chunks
    FOR SELECT USING (
        kedis_is_privileged_staff()
        OR EXISTS (
            SELECT 1 FROM kippra_repo_documents d
            WHERE d.id = kippra_repo_chunks.document_id AND d.status = 'indexed'
        )
    );
DROP POLICY IF EXISTS kedis_repo_chunks_write ON kippra_repo_chunks;
CREATE POLICY kedis_repo_chunks_write ON kippra_repo_chunks
    FOR ALL USING (kedis_is_privileged_staff()) WITH CHECK (kedis_is_privileged_staff());

DROP POLICY IF EXISTS kedis_checkpoints_rbac_access ON langgraph_checkpoints;
CREATE POLICY kedis_checkpoints_rbac_access ON langgraph_checkpoints
    FOR ALL USING (
        kedis_is_privileged_staff()
        OR EXISTS (
            SELECT 1 FROM agent_threads t
            WHERE t.thread_id = langgraph_checkpoints.thread_id
              AND (t.user_id IS NULL OR t.user_id = kedis_current_user_id())
        )
    ) WITH CHECK (kedis_is_privileged_staff());

DROP POLICY IF EXISTS kedis_hitl_approvals_rbac_access ON hitl_approvals;
CREATE POLICY kedis_hitl_approvals_rbac_access ON hitl_approvals
    FOR ALL USING (kedis_is_privileged_staff()) WITH CHECK (kedis_is_privileged_staff());

-- ============================================================================
-- 5. P50 / P99 TELEMETRY MATERIALIZED VIEWS (Admin Monitoring 18-Chart Suite)
-- ============================================================================
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_trace_performance_rollups_v2 AS
SELECT
    DATE_TRUNC('hour', r.created_at) AS time_bucket,
    COALESCE(t.surface, r.metadata_jsonb->>'surface', 'data_explorer') AS surface,
    COALESCE(r.route_taken, 'EMPIRICAL_SQL') AS route_taken,
    r.status,
    COALESCE(r.environment, 'production') AS environment,
    COUNT(*) AS total_traces,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY r.latency_ms)::numeric, 2) AS p50_latency_ms,
    ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY r.latency_ms)::numeric, 2) AS p99_latency_ms,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY r.ttft_ms)::numeric, 2) AS p50_ttft_ms,
    ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY r.ttft_ms)::numeric, 2) AS p99_ttft_ms,
    ROUND(AVG(COALESCE(r.groundedness_score, 0))::numeric, 4) AS avg_groundedness,
    SUM(r.compute_cost) AS total_cost,
    SUM(r.input_tokens) AS total_input_tokens,
    SUM(r.output_tokens) AS total_output_tokens
FROM agent_runs r
LEFT JOIN agent_threads t ON t.thread_id = r.thread_id
WHERE r.depth = 0
GROUP BY
    DATE_TRUNC('hour', r.created_at),
    COALESCE(t.surface, r.metadata_jsonb->>'surface', 'data_explorer'),
    COALESCE(r.route_taken, 'EMPIRICAL_SQL'),
    r.status,
    COALESCE(r.environment, 'production');

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_trace_perf_v2_uniq
    ON mv_trace_performance_rollups_v2(time_bucket, surface, route_taken, status, environment);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_llm_usage_rollups AS
SELECT
    DATE_TRUNC('hour', r.created_at) AS time_bucket,
    COALESCE(t.surface, r.metadata_jsonb->>'surface', 'alpha_economist') AS surface,
    COALESCE(r.metadata_jsonb->>'model_name', 'cloud-default') AS model_name,
    COALESCE(r.metadata_jsonb->>'provider', 'cloud') AS provider,
    COUNT(*) AS call_count,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY r.latency_ms)::numeric, 2) AS p50_latency_ms,
    ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY r.latency_ms)::numeric, 2) AS p99_latency_ms,
    SUM(r.input_tokens) AS total_input_tokens,
    SUM(r.output_tokens) AS total_output_tokens,
    SUM(r.compute_cost) AS total_cost
FROM agent_runs r
LEFT JOIN agent_threads t ON t.thread_id = r.thread_id
WHERE r.run_type = 'llm'
GROUP BY
    DATE_TRUNC('hour', r.created_at),
    COALESCE(t.surface, r.metadata_jsonb->>'surface', 'alpha_economist'),
    COALESCE(r.metadata_jsonb->>'model_name', 'cloud-default'),
    COALESCE(r.metadata_jsonb->>'provider', 'cloud');

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_llm_usage_uniq
    ON mv_llm_usage_rollups(time_bucket, surface, model_name, provider);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_evaluator_pillar_rollups AS
SELECT
    DATE_TRUNC('hour', created_at) AS time_bucket,
    pillar_name,
    evaluator_type,
    COUNT(*) AS total_evals,
    SUM(CASE WHEN passed THEN 1 ELSE 0 END) AS pass_count,
    ROUND(AVG(CASE WHEN passed THEN 1.0 ELSE 0.0 END)::numeric, 4) AS pass_rate,
    ROUND(AVG(score)::numeric, 4) AS avg_score
FROM evaluator_scores
GROUP BY DATE_TRUNC('hour', created_at), pillar_name, evaluator_type;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_evaluator_pillar_uniq
    ON mv_evaluator_pillar_rollups(time_bucket, pillar_name, evaluator_type);

CREATE OR REPLACE FUNCTION refresh_kedis_telemetry_rollups()
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    REFRESH MATERIALIZED VIEW CONCURRENTLY mv_trace_performance_rollups;
    REFRESH MATERIALIZED VIEW CONCURRENTLY mv_tool_execution_rollups;
    REFRESH MATERIALIZED VIEW CONCURRENTLY mv_trace_performance_rollups_v2;
    REFRESH MATERIALIZED VIEW CONCURRENTLY mv_llm_usage_rollups;
    REFRESH MATERIALIZED VIEW CONCURRENTLY mv_evaluator_pillar_rollups;
END;
$$;
