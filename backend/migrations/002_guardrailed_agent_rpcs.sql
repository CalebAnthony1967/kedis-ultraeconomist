-- ============================================================================
-- KEDIS Sovereign Agent & Guardrailed Retrieval — Phase 2 Migration
-- Target: PostgreSQL + pgvector (Supabase SQL Editor)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. Ensure Sovereign Telemetry & Catalog Tables Exist (Idempotent)
CREATE TABLE IF NOT EXISTS metric_catalog (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    indicator_code VARCHAR(100) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    domain VARCHAR(100) NOT NULL DEFAULT 'General',
    subdomain VARCHAR(100),
    unit VARCHAR(50) NOT NULL DEFAULT 'Number',
    valid_aggregation VARCHAR(50) NOT NULL DEFAULT 'AVERAGE',
    source_agency VARCHAR(150) NOT NULL DEFAULT 'KNBS',
    temporal_coverage VARCHAR(50) DEFAULT '2013-2024',
    methodology_text TEXT,
    methodology_embedding VECTOR(384),
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_threads (
    thread_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    surface VARCHAR(50) NOT NULL CHECK (surface IN ('data_explorer', 'alpha_economist')),
    user_id UUID,
    department VARCHAR(100),
    metadata_jsonb JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS agent_runs (
    run_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    thread_id UUID REFERENCES agent_threads(thread_id) ON DELETE CASCADE,
    trace_id UUID NOT NULL,
    depth INT NOT NULL DEFAULT 0,
    run_type VARCHAR(50) NOT NULL CHECK (run_type IN ('chain', 'llm', 'tool', 'retriever', 'middleware')),
    status VARCHAR(30) NOT NULL CHECK (status IN ('success', 'error', 'interrupted', 'cancelled', 'pending')),
    ttft_ms INT DEFAULT 0,
    latency_ms INT DEFAULT 0,
    input_tokens INT DEFAULT 0,
    output_tokens INT DEFAULT 0,
    compute_cost NUMERIC(10, 6) DEFAULT 0.000000,
    inputs_json JSONB DEFAULT '{}'::jsonb,
    outputs_json JSONB DEFAULT '{}'::jsonb,
    error_payload TEXT,
    metadata_jsonb JSONB DEFAULT '{}'::jsonb,
    user_feedback VARCHAR(20) CHECK (user_feedback IN ('thumbs_up', 'thumbs_down', 'neutral')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS evaluator_scores (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    run_id UUID REFERENCES agent_runs(run_id) ON DELETE CASCADE,
    trace_id UUID NOT NULL,
    pillar_name VARCHAR(100) NOT NULL,
    score NUMERIC(5, 4) NOT NULL,
    evaluator_type VARCHAR(50) NOT NULL CHECK (evaluator_type IN ('deterministic_code', 'llm_as_a_judge', 'security_gate')),
    passed BOOLEAN NOT NULL,
    details_json JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Enable RLS & Staff-Safe Policies
ALTER TABLE agent_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluator_scores ENABLE ROW LEVEL SECURITY;
ALTER TABLE metric_catalog ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'agent_threads' AND policyname = 'staff_read_write_threads') THEN
        CREATE POLICY staff_read_write_threads ON agent_threads FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'agent_runs' AND policyname = 'staff_read_write_runs') THEN
        CREATE POLICY staff_read_write_runs ON agent_runs FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'evaluator_scores' AND policyname = 'staff_read_write_evals') THEN
        CREATE POLICY staff_read_write_evals ON evaluator_scores FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'metric_catalog' AND policyname = 'public_read_metric_catalog') THEN
        CREATE POLICY public_read_metric_catalog ON metric_catalog FOR SELECT USING (true);
    END IF;
END
$$;

-- 2. Stage-1 Guardrailed Catalog Discovery RPC
-- Searches distinct canonical indicator definitions strictly scoped by entity_level & county
CREATE OR REPLACE FUNCTION search_metric_catalog_hybrid(
    p_query TEXT,
    p_entity_level TEXT DEFAULT NULL,
    p_county_code TEXT DEFAULT NULL,
    p_limit INT DEFAULT 25
)
RETURNS TABLE (
    indicator_name TEXT,
    entity_level TEXT,
    county_code TEXT,
    county_name TEXT,
    sector TEXT,
    pillar TEXT,
    unit TEXT,
    source_mcda TEXT,
    min_year INT,
    max_year INT,
    observation_count BIGINT,
    relevance FLOAT
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        i.name::TEXT AS indicator_name,
        COALESCE(i.entity_level, 'National')::TEXT AS entity_level,
        i.county_code::TEXT,
        i.county_name::TEXT,
        COALESCE(i.sector, 'General')::TEXT AS sector,
        COALESCE(i.pillar, 'Economic')::TEXT AS pillar,
        COALESCE(i.unit, '')::TEXT AS unit,
        COALESCE(MAX(i.source_mcda), 'KNBS')::TEXT AS source_mcda,
        MIN(i.year)::INT AS min_year,
        MAX(i.year)::INT AS max_year,
        COUNT(*)::BIGINT AS observation_count,
        CASE
            WHEN p_query IS NULL OR TRIM(p_query) = '' THEN 1.0
            WHEN LOWER(i.name) = LOWER(TRIM(p_query)) THEN 1.0
            WHEN i.name ILIKE '%' || TRIM(p_query) || '%' THEN 0.90
            ELSE GREATEST(
                ts_rank_cd(to_tsvector('english', COALESCE(i.name, '') || ' ' || COALESCE(i.sector, '')), plainto_tsquery('english', p_query)),
                0.0
            )::FLOAT
        END AS relevance
    FROM indicators i
    WHERE COALESCE(i.is_hidden, FALSE) = FALSE
      AND (p_entity_level IS NULL OR LOWER(COALESCE(i.entity_level, 'National')) = LOWER(p_entity_level))
      AND (p_county_code IS NULL OR i.county_code = p_county_code)
      AND (
          p_query IS NULL
          OR TRIM(p_query) = ''
          OR i.name ILIKE '%' || TRIM(p_query) || '%'
          OR to_tsvector('english', COALESCE(i.name, '') || ' ' || COALESCE(i.sector, '')) @@ plainto_tsquery('english', p_query)
      )
    GROUP BY i.name, i.entity_level, i.county_code, i.county_name, i.sector, i.pillar, i.unit
    ORDER BY relevance DESC, observation_count DESC
    LIMIT LEAST(GREATEST(p_limit, 1), 100);
$$;

-- 3. Strict County / Tier Catalog Listing RPC (Zero National Leakage)
CREATE OR REPLACE FUNCTION get_county_catalog_summary(
    p_county_code TEXT DEFAULT NULL,
    p_county_name TEXT DEFAULT NULL,
    p_entity_level TEXT DEFAULT 'County',
    p_limit INT DEFAULT 100
)
RETURNS TABLE (
    indicator_name TEXT,
    entity_level TEXT,
    county_code TEXT,
    county_name TEXT,
    sector TEXT,
    pillar TEXT,
    unit TEXT,
    source_mcda TEXT,
    min_year INT,
    max_year INT,
    observation_count BIGINT
)
LANGUAGE sql
STABLE
AS $$
    SELECT
        i.name::TEXT AS indicator_name,
        COALESCE(i.entity_level, 'National')::TEXT AS entity_level,
        i.county_code::TEXT,
        i.county_name::TEXT,
        COALESCE(i.sector, 'General')::TEXT AS sector,
        COALESCE(i.pillar, 'Economic')::TEXT AS pillar,
        COALESCE(i.unit, '')::TEXT AS unit,
        COALESCE(MAX(i.source_mcda), 'County Government')::TEXT AS source_mcda,
        MIN(i.year)::INT AS min_year,
        MAX(i.year)::INT AS max_year,
        COUNT(*)::BIGINT AS observation_count
    FROM indicators i
    WHERE COALESCE(i.is_hidden, FALSE) = FALSE
      AND (p_entity_level IS NULL OR LOWER(COALESCE(i.entity_level, 'National')) = LOWER(p_entity_level))
      AND (
          (p_county_code IS NOT NULL AND i.county_code = p_county_code)
          OR (p_county_code IS NULL AND p_county_name IS NOT NULL AND i.county_name ILIKE '%' || p_county_name || '%')
      )
    GROUP BY i.name, i.entity_level, i.county_code, i.county_name, i.sector, i.pillar, i.unit
    ORDER BY sector ASC, indicator_name ASC
    LIMIT LEAST(GREATEST(p_limit, 1), 250);
$$;

-- Helpful indexes for Stage-1/Stage-2 query performance
CREATE INDEX IF NOT EXISTS idx_indicators_tier_county_year
    ON indicators (entity_level, county_code, year DESC);
CREATE INDEX IF NOT EXISTS idx_indicators_name_trgm
    ON indicators (LOWER(name));
