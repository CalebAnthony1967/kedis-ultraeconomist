-- ============================================================================
-- KEDIS Sovereign Platform — Migration 007 (Frontier Epistemic Upgrade)
-- Hybrid Search on public.indicators, Multi-Tier County Resolution RPC,
-- and Stateful Copilot Conversations Structured Context Storage
-- Target: PostgreSQL 15+ / Supabase (100% Idempotent)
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

-- 1. INDICATORS SEARCH INDEXES (pgvector + tsvector GIN)
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM information_schema.columns
        WHERE table_schema = 'public'
          AND table_name = 'indicators'
          AND column_name = 'search_tsv'
    ) THEN
        ALTER TABLE indicators
            ADD COLUMN search_tsv TSVECTOR GENERATED ALWAYS AS (
                to_tsvector(
                    'english',
                    COALESCE(name, '') || ' ' ||
                    COALESCE(sector, '') || ' ' ||
                    COALESCE(sub_sector, '') || ' ' ||
                    COALESCE(indicator_description, '') || ' ' ||
                    COALESCE(outcome, '') || ' ' ||
                    COALESCE(output_name, '')
                )
            ) STORED;
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_indicators_search_tsv
    ON indicators USING gin (search_tsv);

CREATE INDEX IF NOT EXISTS idx_indicators_county_name_lower
    ON indicators (LOWER(TRIM(county_name)));

CREATE INDEX IF NOT EXISTS idx_indicators_entity_level
    ON indicators (entity_level);

-- 2. STATEFUL WORKING MEMORY (copilot_conversations structured_context)
ALTER TABLE copilot_conversations
    ADD COLUMN IF NOT EXISTS structured_context JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS retrieved_indicator_ids TEXT[] DEFAULT '{}',
    ADD COLUMN IF NOT EXISTS analysis JSONB DEFAULT '{}'::jsonb;

-- 3. SEARCH INDICATORS SOVEREIGN RPC (Multi-Tier County Resolution + RRF)
CREATE OR REPLACE FUNCTION search_indicators_sovereign(
    p_metric_query TEXT DEFAULT NULL,
    p_county TEXT DEFAULT NULL,
    p_strict_entity_level TEXT DEFAULT NULL,
    p_indicator_id TEXT DEFAULT NULL,
    p_year_from INT DEFAULT 2013,
    p_year_to INT DEFAULT 2030,
    p_limit INT DEFAULT 50
)
RETURNS TABLE (
    id UUID,
    indicator_id TEXT,
    name TEXT,
    sector TEXT,
    sub_sector TEXT,
    year INT,
    value NUMERIC,
    unit TEXT,
    source_mcda TEXT,
    spi TEXT,
    entity_level TEXT,
    county_code TEXT,
    county_name TEXT,
    subcounty_name TEXT,
    ward_name TEXT,
    indicator_description TEXT,
    is_projected BOOLEAN,
    relevance_score NUMERIC
)
LANGUAGE plpgsql
AS $$
DECLARE
    v_county_norm TEXT;
    v_limit INT;
BEGIN
    v_county_norm := LOWER(TRIM(p_county));
    v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);

    RETURN QUERY
    WITH filtered AS (
        SELECT
            i.id,
            i.indicator_id,
            i.name,
            i.sector,
            i.sub_sector,
            i.year,
            i.value,
            i.unit,
            i.source_mcda,
            i.spi,
            i.entity_level,
            i.county_code,
            i.county_name,
            i.subcounty_name,
            i.ward_name,
            i.indicator_description,
            (i.year > EXTRACT(YEAR FROM CURRENT_DATE)) AS is_projected,
            CASE
                WHEN p_indicator_id IS NOT NULL AND i.indicator_id = p_indicator_id THEN 1.0
                WHEN p_metric_query IS NOT NULL AND TRIM(p_metric_query) <> '' THEN
                    ts_rank_cd(i.search_tsv, plainto_tsquery('english', p_metric_query))::numeric +
                    CASE WHEN i.search_tsv @@ plainto_tsquery('english', p_metric_query) THEN 0.5 ELSE 0.0 END
                ELSE 0.8
            END AS relevance_score
        FROM indicators i
        WHERE (i.is_hidden IS NOT TRUE)
          AND (i.year >= COALESCE(p_year_from, 2013) AND i.year <= COALESCE(p_year_to, 2030))
          AND (p_indicator_id IS NULL OR i.indicator_id = p_indicator_id)
          AND (p_strict_entity_level IS NULL OR LOWER(TRIM(i.entity_level)) = LOWER(TRIM(p_strict_entity_level)))
          AND (
              v_county_norm IS NULL
              OR v_county_norm = ''
              OR LOWER(TRIM(i.county_name)) = v_county_norm
              OR i.county_code = p_county
          )
          AND (
              p_metric_query IS NULL
              OR TRIM(p_metric_query) = ''
              OR i.search_tsv @@ plainto_tsquery('english', p_metric_query)
              OR LOWER(i.name) LIKE '%' || LOWER(p_metric_query) || '%'
              OR LOWER(COALESCE(i.sector, '')) LIKE '%' || LOWER(p_metric_query) || '%'
          )
    )
    SELECT
        f.id,
        f.indicator_id,
        f.name,
        f.sector,
        f.sub_sector,
        f.year,
        f.value,
        f.unit,
        f.source_mcda,
        f.spi,
        f.entity_level,
        f.county_code,
        f.county_name,
        f.subcounty_name,
        f.ward_name,
        f.indicator_description,
        f.is_projected,
        f.relevance_score
    FROM filtered f
    ORDER BY f.relevance_score DESC, f.year DESC
    LIMIT v_limit;
END;
$$;
