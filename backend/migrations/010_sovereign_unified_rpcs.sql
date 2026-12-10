-- ============================================================================
-- KEDIS Sovereign Platform — Migration 010 (Unified Live-Schema Sovereign RPCs)
-- ============================================================================
-- Reconciles `get_county_catalog_summary`, `search_metric_catalog_hybrid`, and
-- `search_indicators_scoped` away from the empty legacy `public.indicators` table
-- onto the populated empirical tables:
--   * `public.national_indicators` (1960–2030, National tier)
--   * `public.county_indicators` (2013–2030, Countywide->County / Sub-County / Ward)
-- Features:
--   1. Punctuation-safe county normalization (`Taita/Taveta` <-> `Taita Taveta`,
--      `Elgeyo/Marakwet`, `Murang'a`, `Tharaka-Nithi`, `county` suffix stripping).
--   2. Safe JSONB year unpacking across `series_json`, `metadata`, and `raw_row_json`.
--   3. Strict National vs. Sub-National isolation (County queries never leak National).
--   4. Multi-tier normalization (`Countywide` -> `'County'`).
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "vector";

-- Helper: Normalize geographic strings by stripping trailing "county" and all punctuation/whitespace
CREATE OR REPLACE FUNCTION public.kedis_norm_geo(p_text TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT REGEXP_REPLACE(
        LOWER(REGEXP_REPLACE(COALESCE(TRIM(p_text), ''), '\s+county$', '', 'i')),
        '[^a-z0-9]+',
        '',
        'g'
    );
$$;

-- Helper: Normalize granularity_tier ('Countywide' -> 'County')
CREATE OR REPLACE FUNCTION public.kedis_norm_entity_level(p_tier TEXT, p_default TEXT DEFAULT 'County')
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE LOWER(REGEXP_REPLACE(COALESCE(TRIM(p_tier), ''), '[\s_-]+', '', 'g'))
        WHEN 'national' THEN 'National'
        WHEN 'countywide' THEN 'County'
        WHEN 'county' THEN 'County'
        WHEN 'subcounty' THEN 'Sub-County'
        WHEN 'ward' THEN 'Ward'
        ELSE COALESCE(NULLIF(TRIM(p_tier), ''), p_default)
    END;
$$;

-- Helper: Extract min_year, max_year, and observation_count safely across unpacked & JSON columns
CREATE OR REPLACE FUNCTION public.kedis_extract_year_stats(
    p_series JSONB,
    p_metadata JSONB,
    p_raw JSONB,
    p_min_year INT,
    p_max_actual INT,
    p_latest_actual INT,
    p_latest_target INT,
    p_baseline INT,
    p_obs_count INT
)
RETURNS TABLE (
    min_year INT,
    max_year INT,
    observation_count INT
)
LANGUAGE sql
STABLE
AS $$
    WITH json_years AS (
        SELECT k::INT AS yr
        FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p_series) = 'object' THEN p_series ELSE '{}'::jsonb END) AS k
        WHERE k ~ '^(19[6-9][0-9]|20[0-3][0-9])$'
        UNION
        SELECT k::INT AS yr
        FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p_metadata) = 'object' THEN p_metadata ELSE '{}'::jsonb END) AS k
        WHERE k ~ '^(19[6-9][0-9]|20[0-3][0-9])$'
        UNION
        SELECT k::INT AS yr
        FROM jsonb_object_keys(CASE WHEN jsonb_typeof(p_raw) = 'object' THEN p_raw ELSE '{}'::jsonb END) AS k
        WHERE k ~ '^(19[6-9][0-9]|20[0-3][0-9])$'
    ),
    scalar_years AS (
        SELECT y AS yr
        FROM unnest(ARRAY[p_min_year, p_max_actual, p_latest_actual, p_latest_target, p_baseline]) AS y
        WHERE y IS NOT NULL AND y BETWEEN 1960 AND 2039
    ),
    all_years AS (
        SELECT yr FROM json_years
        UNION
        SELECT yr FROM scalar_years
    )
    SELECT
        (SELECT MIN(yr) FROM all_years)::INT AS min_year,
        (SELECT MAX(yr) FROM all_years)::INT AS max_year,
        GREATEST(
            COALESCE(p_obs_count, 0),
            COALESCE((SELECT COUNT(*)::INT FROM json_years), 0),
            CASE WHEN EXISTS (SELECT 1 FROM all_years) THEN 1 ELSE 0 END
        )::INT AS observation_count;
$$;

-- Drop legacy functions before recreating with clean unified signatures
DROP FUNCTION IF EXISTS public.get_county_catalog_summary(TEXT, TEXT, TEXT, INT) CASCADE;
DROP FUNCTION IF EXISTS public.search_metric_catalog_hybrid(TEXT, TEXT, TEXT, INT) CASCADE;
DROP FUNCTION IF EXISTS public.search_indicators_scoped(TEXT, public.vector, TEXT, TEXT, TEXT, TEXT, INT, INT, INT) CASCADE;

-- 1. Strict Catalog Listing RPC across national_indicators & county_indicators
CREATE OR REPLACE FUNCTION public.get_county_catalog_summary(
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
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_level_norm TEXT;
    v_county_code_norm TEXT;
    v_county_name_norm TEXT;
    v_limit INT;
    v_want_national BOOLEAN;
BEGIN
    v_level_norm := LOWER(REGEXP_REPLACE(COALESCE(NULLIF(TRIM(p_entity_level), ''), ''), '[\s_-]+', '', 'g'));
    v_county_code_norm := NULLIF(TRIM(COALESCE(p_county_code, '')), '');
    v_county_name_norm := NULLIF(public.kedis_norm_geo(p_county_name), '');
    v_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 250);
    v_want_national := (v_level_norm = 'national' AND v_county_code_norm IS NULL AND v_county_name_norm IS NULL);

    IF v_want_national THEN
        RETURN QUERY
        SELECT
            ni.name::TEXT AS indicator_name,
            'National'::TEXT AS entity_level,
            NULL::TEXT AS county_code,
            'Kenya'::TEXT AS county_name,
            COALESCE(NULLIF(TRIM(ni.canonical_sector), ''), NULLIF(TRIM(ni.mtef_sector), ''), 'General')::TEXT AS sector,
            COALESCE(NULLIF(TRIM(ni.pillar), ''), 'Economic')::TEXT AS pillar,
            COALESCE(NULLIF(TRIM(ni.unit_canonical), ''), NULLIF(TRIM(ni.unit_raw), ''), '')::TEXT AS unit,
            COALESCE(MAX(NULLIF(TRIM(ni.data_source), '')), MAX(NULLIF(TRIM(ni.department), '')), 'KNBS')::TEXT AS source_mcda,
            MIN(ys.min_year)::INT AS min_year,
            MAX(ys.max_year)::INT AS max_year,
            GREATEST(SUM(ys.observation_count)::BIGINT, COUNT(*)::BIGINT) AS observation_count
        FROM public.national_indicators ni
        CROSS JOIN LATERAL public.kedis_extract_year_stats(
            ni.series_json,
            ni.metadata,
            ni.raw_row_json,
            ni.min_year,
            ni.max_actual_year,
            ni.latest_actual_year,
            ni.latest_target_year,
            ni.baseline_year,
            ni.observation_count
        ) ys
        WHERE COALESCE(ni.is_hidden, FALSE) = FALSE
        GROUP BY
            ni.name,
            COALESCE(NULLIF(TRIM(ni.canonical_sector), ''), NULLIF(TRIM(ni.mtef_sector), ''), 'General'),
            COALESCE(NULLIF(TRIM(ni.pillar), ''), 'Economic'),
            COALESCE(NULLIF(TRIM(ni.unit_canonical), ''), NULLIF(TRIM(ni.unit_raw), ''), '')
        ORDER BY sector ASC, indicator_name ASC
        LIMIT v_limit;
    ELSE
        RETURN QUERY
        SELECT
            ci.name::TEXT AS indicator_name,
            public.kedis_norm_entity_level(ci.granularity_tier, 'County')::TEXT AS entity_level,
            MIN(ci.county_code)::TEXT AS county_code,
            MIN(COALESCE(NULLIF(TRIM(ci.county_name_canonical), ''), NULLIF(TRIM(ci.county_name_raw), '')))::TEXT AS county_name,
            COALESCE(NULLIF(TRIM(ci.canonical_sector), ''), NULLIF(TRIM(ci.mtef_sector), ''), 'General')::TEXT AS sector,
            COALESCE(NULLIF(TRIM(ci.pillar), ''), 'Economic')::TEXT AS pillar,
            COALESCE(NULLIF(TRIM(ci.unit_canonical), ''), NULLIF(TRIM(ci.unit_raw), ''), '')::TEXT AS unit,
            COALESCE(MAX(NULLIF(TRIM(ci.data_source), '')), 'County Government')::TEXT AS source_mcda,
            MIN(ys.min_year)::INT AS min_year,
            MAX(ys.max_year)::INT AS max_year,
            GREATEST(SUM(ys.observation_count)::BIGINT, COUNT(*)::BIGINT) AS observation_count
        FROM public.county_indicators ci
        CROSS JOIN LATERAL public.kedis_extract_year_stats(
            ci.series_json,
            NULL::jsonb,
            ci.raw_row_json,
            NULL::int,
            ci.latest_actual_year,
            ci.latest_actual_year,
            ci.latest_target_year,
            ci.baseline_year,
            ci.observation_count
        ) ys
        WHERE COALESCE(ci.is_hidden, FALSE) = FALSE
          AND (
              v_level_norm = ''
              OR (v_level_norm IN ('county', 'countywide') AND LOWER(ci.granularity_tier) IN ('countywide', 'county'))
              OR (v_level_norm = 'subcounty' AND LOWER(REGEXP_REPLACE(ci.granularity_tier, '[\s_-]+', '', 'g')) = 'subcounty')
              OR (v_level_norm = 'ward' AND LOWER(ci.granularity_tier) = 'ward')
          )
          AND (
              (v_county_code_norm IS NOT NULL AND ci.county_code = v_county_code_norm)
              OR (
                  v_county_code_norm IS NULL
                  AND v_county_name_norm IS NOT NULL
                  AND (
                      public.kedis_norm_geo(ci.county_name_canonical) = v_county_name_norm
                      OR public.kedis_norm_geo(ci.county_name_raw) = v_county_name_norm
                      OR public.kedis_norm_geo(ci.county_name_canonical) LIKE '%' || v_county_name_norm || '%'
                  )
              )
              OR (v_county_code_norm IS NULL AND v_county_name_norm IS NULL)
          )
        GROUP BY
            ci.name,
            public.kedis_norm_entity_level(ci.granularity_tier, 'County'),
            COALESCE(NULLIF(TRIM(ci.canonical_sector), ''), NULLIF(TRIM(ci.mtef_sector), ''), 'General'),
            COALESCE(NULLIF(TRIM(ci.pillar), ''), 'Economic'),
            COALESCE(NULLIF(TRIM(ci.unit_canonical), ''), NULLIF(TRIM(ci.unit_raw), ''), '')
        ORDER BY sector ASC, indicator_name ASC
        LIMIT v_limit;
    END IF;
END;
$$;

-- 2. Stage-1 Guardrailed Hybrid Catalog Discovery RPC across national_indicators & county_indicators
CREATE OR REPLACE FUNCTION public.search_metric_catalog_hybrid(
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
    WITH all_candidates AS (
        SELECT
            ni.name::TEXT AS indicator_name,
            'National'::TEXT AS entity_level,
            NULL::TEXT AS county_code,
            'Kenya'::TEXT AS county_name,
            COALESCE(NULLIF(TRIM(ni.canonical_sector), ''), NULLIF(TRIM(ni.mtef_sector), ''), 'General')::TEXT AS sector,
            COALESCE(NULLIF(TRIM(ni.pillar), ''), 'Economic')::TEXT AS pillar,
            COALESCE(NULLIF(TRIM(ni.unit_canonical), ''), NULLIF(TRIM(ni.unit_raw), ''), '')::TEXT AS unit,
            COALESCE(NULLIF(TRIM(ni.data_source), ''), 'KNBS')::TEXT AS source_mcda,
            ys.min_year,
            ys.max_year,
            ys.observation_count::BIGINT AS observation_count,
            CASE
                WHEN p_query IS NULL OR TRIM(p_query) = '' THEN 1.0
                WHEN LOWER(ni.name) = LOWER(TRIM(p_query)) THEN 1.0
                WHEN ni.name ILIKE '%' || TRIM(p_query) || '%' THEN 0.90
                ELSE GREATEST(
                    ts_rank_cd(ni.search_tsv, websearch_to_tsquery('english', TRIM(p_query))),
                    0.0
                )::FLOAT
            END AS relevance
        FROM public.national_indicators ni
        CROSS JOIN LATERAL public.kedis_extract_year_stats(
            ni.series_json, ni.metadata, ni.raw_row_json,
            ni.min_year, ni.max_actual_year, ni.latest_actual_year, ni.latest_target_year, ni.baseline_year, ni.observation_count
        ) ys
        WHERE COALESCE(ni.is_hidden, FALSE) = FALSE
          AND NULLIF(TRIM(COALESCE(p_county_code, '')), '') IS NULL
          AND (p_entity_level IS NULL OR LOWER(TRIM(p_entity_level)) = 'national')
          AND (
              p_query IS NULL OR TRIM(p_query) = ''
              OR ni.name ILIKE '%' || TRIM(p_query) || '%'
              OR COALESCE(ni.canonical_sector, '') ILIKE '%' || TRIM(p_query) || '%'
              OR ni.search_tsv @@ websearch_to_tsquery('english', TRIM(p_query))
          )

        UNION ALL

        SELECT
            ci.name::TEXT AS indicator_name,
            public.kedis_norm_entity_level(ci.granularity_tier, 'County')::TEXT AS entity_level,
            ci.county_code::TEXT,
            COALESCE(NULLIF(TRIM(ci.county_name_canonical), ''), NULLIF(TRIM(ci.county_name_raw), ''))::TEXT AS county_name,
            COALESCE(NULLIF(TRIM(ci.canonical_sector), ''), NULLIF(TRIM(ci.mtef_sector), ''), 'General')::TEXT AS sector,
            COALESCE(NULLIF(TRIM(ci.pillar), ''), 'Economic')::TEXT AS pillar,
            COALESCE(NULLIF(TRIM(ci.unit_canonical), ''), NULLIF(TRIM(ci.unit_raw), ''), '')::TEXT AS unit,
            COALESCE(NULLIF(TRIM(ci.data_source), ''), 'County Government')::TEXT AS source_mcda,
            ys.min_year,
            ys.max_year,
            ys.observation_count::BIGINT AS observation_count,
            CASE
                WHEN p_query IS NULL OR TRIM(p_query) = '' THEN 1.0
                WHEN LOWER(ci.name) = LOWER(TRIM(p_query)) THEN 1.0
                WHEN ci.name ILIKE '%' || TRIM(p_query) || '%' THEN 0.90
                ELSE GREATEST(
                    ts_rank_cd(ci.search_tsv, websearch_to_tsquery('english', TRIM(p_query))),
                    0.0
                )::FLOAT
            END AS relevance
        FROM public.county_indicators ci
        CROSS JOIN LATERAL public.kedis_extract_year_stats(
            ci.series_json, NULL::jsonb, ci.raw_row_json,
            NULL::int, ci.latest_actual_year, ci.latest_actual_year, ci.latest_target_year, ci.baseline_year, ci.observation_count
        ) ys
        WHERE COALESCE(ci.is_hidden, FALSE) = FALSE
          AND (p_entity_level IS NULL OR LOWER(public.kedis_norm_entity_level(ci.granularity_tier, 'County')) = LOWER(public.kedis_norm_entity_level(p_entity_level, 'County')))
          AND (NULLIF(TRIM(COALESCE(p_county_code, '')), '') IS NULL OR ci.county_code = TRIM(p_county_code))
          AND (
              p_query IS NULL OR TRIM(p_query) = ''
              OR ci.name ILIKE '%' || TRIM(p_query) || '%'
              OR COALESCE(ci.canonical_sector, '') ILIKE '%' || TRIM(p_query) || '%'
              OR ci.search_tsv @@ websearch_to_tsquery('english', TRIM(p_query))
          )
    )
    SELECT
        indicator_name,
        entity_level,
        MIN(county_code) AS county_code,
        MIN(county_name) AS county_name,
        sector,
        pillar,
        unit,
        MAX(source_mcda) AS source_mcda,
        MIN(min_year)::INT AS min_year,
        MAX(max_year)::INT AS max_year,
        SUM(observation_count)::BIGINT AS observation_count,
        MAX(relevance)::FLOAT AS relevance
    FROM all_candidates
    GROUP BY indicator_name, entity_level, sector, pillar, unit
    ORDER BY relevance DESC, observation_count DESC
    LIMIT LEAST(GREATEST(COALESCE(p_limit, 25), 1), 100);
$$;

-- 3. Unified Scoped Vector + Hybrid Retrieval RPC across national_indicators & county_indicators
CREATE OR REPLACE FUNCTION public.search_indicators_scoped(
    p_metric_query TEXT DEFAULT NULL,
    p_query_embedding public.vector DEFAULT NULL,
    p_dataset_scope TEXT DEFAULT 'all',          -- 'county' | 'national' | 'all'
    p_county TEXT DEFAULT NULL,
    p_strict_entity_level TEXT DEFAULT NULL,     -- NULL unless user explicitly demands one tier
    p_indicator_id TEXT DEFAULT NULL,
    p_year_from INT DEFAULT 1960,
    p_year_to INT DEFAULT 2030,
    p_limit INT DEFAULT 120
)
RETURNS TABLE (
    id UUID,
    indicator_id TEXT,
    indicator_code TEXT,
    spi TEXT,
    name TEXT,
    pillar TEXT,
    sector TEXT,
    canonical_sector TEXT,
    mtef_sector TEXT,
    mtef_sub_sector TEXT,
    sub_sector TEXT,
    department TEXT,
    domain TEXT,
    sub_domain TEXT,
    unit TEXT,
    unit_raw TEXT,
    unit_canonical TEXT,
    aggregation_rule TEXT,
    source_mcda TEXT,
    data_source TEXT,
    link_to_sdg TEXT,
    is_verified BOOLEAN,
    fair_score INT,
    entity_level TEXT,
    granularity_tier TEXT,
    data_breakdown TEXT,
    county_code TEXT,
    county_name TEXT,
    county_name_canonical TEXT,
    county_name_raw TEXT,
    subcounty_code TEXT,
    subcounty_name TEXT,
    ward_code TEXT,
    ward_name TEXT,
    outcome TEXT,
    output_name TEXT,
    baseline_year INT,
    baseline_value NUMERIC,
    min_year INT,
    max_actual_year INT,
    latest_actual_year INT,
    latest_actual_value NUMERIC,
    latest_target_year INT,
    latest_target_value NUMERIC,
    observation_count INT,
    series_json JSONB,
    raw_row_json JSONB,
    metadata JSONB,
    year INT,
    value NUMERIC,
    vector_similarity DOUBLE PRECISION,
    lexical_score DOUBLE PRECISION,
    relevance_score DOUBLE PRECISION
)
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_scope TEXT;
    v_county_norm TEXT;
    v_strict_level TEXT;
    v_query_norm TEXT;
    v_limit INT;
    v_year_from INT;
    v_year_to INT;
BEGIN
    v_scope := LOWER(COALESCE(NULLIF(TRIM(p_dataset_scope), ''), 'all'));
    v_county_norm := public.kedis_norm_geo(p_county);
    v_strict_level := LOWER(NULLIF(TRIM(public.kedis_norm_entity_level(p_strict_entity_level, '')), ''));
    v_query_norm := NULLIF(TRIM(COALESCE(p_metric_query, '')), '');
    v_limit := LEAST(GREATEST(COALESCE(p_limit, 120), 1), 300);
    v_year_from := COALESCE(p_year_from, 1960);
    v_year_to := COALESCE(p_year_to, 2030);

    RETURN QUERY
    WITH unified AS (
        -- National Indicators Branch
        SELECT
            ni.id,
            ni.indicator_code::TEXT AS indicator_id,
            ni.indicator_code::TEXT,
            ni.spi::TEXT,
            ni.name::TEXT,
            ni.pillar::TEXT,
            COALESCE(NULLIF(TRIM(ni.canonical_sector), ''), NULLIF(TRIM(ni.mtef_sector), ''), 'General')::TEXT AS sector,
            ni.canonical_sector::TEXT,
            ni.mtef_sector::TEXT,
            ni.mtef_sub_sector::TEXT,
            ni.mtef_sub_sector::TEXT AS sub_sector,
            ni.department::TEXT,
            ni.domain::TEXT,
            ni.sub_domain::TEXT,
            COALESCE(NULLIF(TRIM(ni.unit_canonical), ''), NULLIF(TRIM(ni.unit_raw), ''), '')::TEXT AS unit,
            ni.unit_raw::TEXT,
            ni.unit_canonical::TEXT,
            ni.aggregation_rule::TEXT,
            COALESCE(NULLIF(TRIM(ni.data_source), ''), NULLIF(TRIM(ni.department), ''), 'KNBS')::TEXT AS source_mcda,
            ni.data_source::TEXT,
            ni.link_to_sdg::TEXT,
            ni.is_verified,
            ni.fair_score,
            'National'::TEXT AS entity_level,
            'National'::TEXT AS granularity_tier,
            ni.data_breakdown::TEXT,
            NULL::TEXT AS county_code,
            'Kenya'::TEXT AS county_name,
            'Kenya'::TEXT AS county_name_canonical,
            'Kenya'::TEXT AS county_name_raw,
            NULL::TEXT AS subcounty_code,
            NULL::TEXT AS subcounty_name,
            NULL::TEXT AS ward_code,
            NULL::TEXT AS ward_name,
            ni.outcome::TEXT,
            NULL::TEXT AS output_name,
            ni.baseline_year,
            ni.baseline_value,
            ys.min_year,
            ni.max_actual_year,
            ni.latest_actual_year,
            ni.latest_actual_value,
            ni.latest_target_year,
            ni.latest_target_value,
            ys.observation_count,
            ni.series_json,
            ni.raw_row_json,
            ni.metadata,
            COALESCE(ni.latest_actual_year, ni.latest_target_year, ni.baseline_year, ys.max_year) AS year,
            COALESCE(ni.latest_actual_value, ni.latest_target_value, ni.baseline_value) AS value,
            CASE
                WHEN p_query_embedding IS NOT NULL AND ni.embedding IS NOT NULL
                    THEN GREATEST(0.0::DOUBLE PRECISION, 1.0::DOUBLE PRECISION - (ni.embedding <=> p_query_embedding))
                ELSE 0.0::DOUBLE PRECISION
            END AS vec_sim,
            CASE
                WHEN v_query_norm IS NOT NULL THEN
                    LEAST(
                        1.0::DOUBLE PRECISION,
                        COALESCE(ts_rank_cd(ni.search_tsv, websearch_to_tsquery('english', v_query_norm))::DOUBLE PRECISION, 0.0::DOUBLE PRECISION)
                        + CASE WHEN ni.search_tsv @@ websearch_to_tsquery('english', v_query_norm) THEN 0.45 ELSE 0.0 END
                        + CASE WHEN LOWER(ni.name) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.45 ELSE 0.0 END
                        + CASE WHEN LOWER(COALESCE(ni.canonical_sector, '') || ' ' || COALESCE(ni.mtef_sector, '')) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.25 ELSE 0.0 END
                        + CASE WHEN LOWER(COALESCE(ni.outcome, '') || ' ' || COALESCE(ni.domain, '')) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.15 ELSE 0.0 END
                    )
                ELSE 0.75::DOUBLE PRECISION
            END AS lex_sim
        FROM public.national_indicators ni
        CROSS JOIN LATERAL public.kedis_extract_year_stats(
            ni.series_json, ni.metadata, ni.raw_row_json,
            ni.min_year, ni.max_actual_year, ni.latest_actual_year, ni.latest_target_year, ni.baseline_year, ni.observation_count
        ) ys
        WHERE COALESCE(ni.is_hidden, FALSE) = FALSE
          AND v_scope IN ('national', 'all')
          AND v_county_norm = ''
          AND (v_strict_level IS NULL OR v_strict_level = 'national')
          AND (p_indicator_id IS NULL OR ni.indicator_code = p_indicator_id OR ni.spi = p_indicator_id OR ni.id::TEXT = p_indicator_id)
          AND (
              ys.max_year IS NULL
              OR (COALESCE(ys.min_year, ys.max_year) <= v_year_to AND ys.max_year >= v_year_from)
          )

        UNION ALL

        -- County Indicators Branch (Multi-tier: Countywide->County, Sub-County, Ward)
        SELECT
            ci.id,
            ci.indicator_code::TEXT AS indicator_id,
            ci.indicator_code::TEXT,
            ci.spi::TEXT,
            ci.name::TEXT,
            ci.pillar::TEXT,
            COALESCE(NULLIF(TRIM(ci.canonical_sector), ''), NULLIF(TRIM(ci.mtef_sector), ''), 'General')::TEXT AS sector,
            ci.canonical_sector::TEXT,
            ci.mtef_sector::TEXT,
            ci.mtef_sub_sector::TEXT,
            ci.mtef_sub_sector::TEXT AS sub_sector,
            NULL::TEXT AS department,
            ci.domain::TEXT,
            ci.sub_domain::TEXT,
            COALESCE(NULLIF(TRIM(ci.unit_canonical), ''), NULLIF(TRIM(ci.unit_raw), ''), '')::TEXT AS unit,
            ci.unit_raw::TEXT,
            ci.unit_canonical::TEXT,
            ci.aggregation_rule::TEXT,
            COALESCE(NULLIF(TRIM(ci.data_source), ''), 'County Government')::TEXT AS source_mcda,
            ci.data_source::TEXT,
            ci.link_to_sdg::TEXT,
            ci.is_verified,
            ci.fair_score,
            public.kedis_norm_entity_level(ci.granularity_tier, 'County')::TEXT AS entity_level,
            ci.granularity_tier::TEXT,
            NULL::TEXT AS data_breakdown,
            ci.county_code::TEXT,
            COALESCE(NULLIF(TRIM(ci.county_name_canonical), ''), NULLIF(TRIM(ci.county_name_raw), ''))::TEXT AS county_name,
            ci.county_name_canonical::TEXT,
            ci.county_name_raw::TEXT,
            ci.subcounty_code::TEXT,
            ci.subcounty_name::TEXT,
            ci.ward_code::TEXT,
            ci.ward_name::TEXT,
            ci.outcome::TEXT,
            ci.output_name::TEXT,
            ci.baseline_year,
            ci.baseline_value,
            ys.min_year,
            ci.latest_actual_year AS max_actual_year,
            ci.latest_actual_year,
            ci.latest_actual_value,
            ci.latest_target_year,
            ci.latest_target_value,
            ys.observation_count,
            ci.series_json,
            ci.raw_row_json,
            NULL::jsonb AS metadata,
            COALESCE(ci.latest_actual_year, ci.latest_target_year, ci.baseline_year, ys.max_year) AS year,
            COALESCE(ci.latest_actual_value, ci.latest_target_value, ci.baseline_value) AS value,
            CASE
                WHEN p_query_embedding IS NOT NULL AND ci.embedding IS NOT NULL
                    THEN GREATEST(0.0::DOUBLE PRECISION, 1.0::DOUBLE PRECISION - (ci.embedding <=> p_query_embedding))
                ELSE 0.0::DOUBLE PRECISION
            END AS vec_sim,
            CASE
                WHEN v_query_norm IS NOT NULL THEN
                    LEAST(
                        1.0::DOUBLE PRECISION,
                        COALESCE(ts_rank_cd(ci.search_tsv, websearch_to_tsquery('english', v_query_norm))::DOUBLE PRECISION, 0.0::DOUBLE PRECISION)
                        + CASE WHEN ci.search_tsv @@ websearch_to_tsquery('english', v_query_norm) THEN 0.45 ELSE 0.0 END
                        + CASE WHEN LOWER(ci.name) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.45 ELSE 0.0 END
                        + CASE WHEN LOWER(COALESCE(ci.canonical_sector, '') || ' ' || COALESCE(ci.mtef_sector, '')) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.25 ELSE 0.0 END
                        + CASE WHEN LOWER(COALESCE(ci.outcome, '') || ' ' || COALESCE(ci.output_name, '')) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.15 ELSE 0.0 END
                    )
                ELSE 0.75::DOUBLE PRECISION
            END AS lex_sim
        FROM public.county_indicators ci
        CROSS JOIN LATERAL public.kedis_extract_year_stats(
            ci.series_json, NULL::jsonb, ci.raw_row_json,
            NULL::int, ci.latest_actual_year, ci.latest_actual_year, ci.latest_target_year, ci.baseline_year, ci.observation_count
        ) ys
        WHERE COALESCE(ci.is_hidden, FALSE) = FALSE
          AND v_scope IN ('county', 'all')
          AND (
              v_strict_level IS NULL
              OR LOWER(public.kedis_norm_entity_level(ci.granularity_tier, 'County')) = v_strict_level
          )
          AND (
              v_county_norm = ''
              OR public.kedis_norm_geo(ci.county_name_canonical) = v_county_norm
              OR public.kedis_norm_geo(ci.county_name_raw) = v_county_norm
              OR LOWER(TRIM(COALESCE(ci.county_code, ''))) = LOWER(TRIM(COALESCE(p_county, '')))
              OR public.kedis_norm_geo(ci.county_name_canonical) LIKE '%' || v_county_norm || '%'
          )
          AND (p_indicator_id IS NULL OR ci.indicator_code = p_indicator_id OR ci.spi = p_indicator_id OR ci.id::TEXT = p_indicator_id)
          AND (
              ys.max_year IS NULL
              OR (COALESCE(ys.min_year, ys.max_year) <= v_year_to AND ys.max_year >= v_year_from)
          )
    )
    SELECT
        u.id,
        u.indicator_id,
        u.indicator_code,
        u.spi,
        u.name,
        u.pillar,
        u.sector,
        u.canonical_sector,
        u.mtef_sector,
        u.mtef_sub_sector,
        u.sub_sector,
        u.department,
        u.domain,
        u.sub_domain,
        u.unit,
        u.unit_raw,
        u.unit_canonical,
        u.aggregation_rule,
        u.source_mcda,
        u.data_source,
        u.link_to_sdg,
        u.is_verified,
        u.fair_score,
        u.entity_level,
        u.granularity_tier,
        u.data_breakdown,
        u.county_code,
        u.county_name,
        u.county_name_canonical,
        u.county_name_raw,
        u.subcounty_code,
        u.subcounty_name,
        u.ward_code,
        u.ward_name,
        u.outcome,
        u.output_name,
        u.baseline_year,
        u.baseline_value,
        u.min_year,
        u.max_actual_year,
        u.latest_actual_year,
        u.latest_actual_value,
        u.latest_target_year,
        u.latest_target_value,
        u.observation_count,
        u.series_json,
        u.raw_row_json,
        u.metadata,
        u.year,
        u.value,
        u.vec_sim AS vector_similarity,
        u.lex_sim AS lexical_score,
        CASE
            WHEN p_query_embedding IS NOT NULL AND u.vec_sim > 0 AND v_query_norm IS NOT NULL
                THEN (0.60 * u.vec_sim + 0.40 * u.lex_sim)
            WHEN p_query_embedding IS NOT NULL AND u.vec_sim > 0
                THEN u.vec_sim
            ELSE u.lex_sim
        END AS relevance_score
    FROM unified u
    WHERE (
        v_query_norm IS NULL
        OR p_indicator_id IS NOT NULL
        OR u.lex_sim > 0.05
        OR (p_query_embedding IS NOT NULL AND u.vec_sim >= 0.45)
    )
    ORDER BY relevance_score DESC, u.is_verified DESC, COALESCE(u.year, 0) DESC
    LIMIT v_limit;
END;
$$;

-- Helpful GIN & normalized geography indexes for fast semantic & scoped queries
CREATE INDEX IF NOT EXISTS idx_national_indicators_search_tsv
    ON public.national_indicators USING gin (search_tsv);
CREATE INDEX IF NOT EXISTS idx_county_indicators_search_tsv
    ON public.county_indicators USING gin (search_tsv);
CREATE INDEX IF NOT EXISTS idx_county_indicators_county_code_tier
    ON public.county_indicators (county_code, granularity_tier);
CREATE INDEX IF NOT EXISTS idx_county_indicators_norm_geo
    ON public.county_indicators (public.kedis_norm_geo(county_name_canonical));
