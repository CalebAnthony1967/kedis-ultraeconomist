-- ============================================================================
-- KEDIS Alpha Economist Agent — Migration 013
-- Progressive Semantic, Crosswalk, Trigram (pg_trgm) & pgvector Retrieval
-- ============================================================================
-- Non-destructive, idempotent migration:
--   1. Enables pg_trgm extension alongside vector.
--   2. Adds GIN trigram indexes across national_indicators, county_indicators,
--      and metric_catalog, plus guarded indexes on mtef_sector_crosswalk.
--   3. Adds `public.search_indicators_progressive` RPC supporting clean concept
--      arrays (`p_concepts`), MTEF sector/crosswalk widening (`p_sector`),
--      pg_trgm similarity, full-text search, and 384-d pgvector cosine scoring
--      while preserving strict National vs. Sub-National tier isolation and
--      keeping existing `search_indicators_scoped` 100% intact.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "vector";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- 1. Trigram & Sector Lookup Indexes (Non-destructive, column-guarded)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'national_indicators' AND column_name = 'name'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_national_indicators_name_trgm
            ON public.national_indicators USING gin (name gin_trgm_ops);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'national_indicators' AND column_name = 'canonical_sector'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_national_indicators_sector_trgm
            ON public.national_indicators USING gin (canonical_sector gin_trgm_ops);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'county_indicators' AND column_name = 'name'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_county_indicators_name_trgm
            ON public.county_indicators USING gin (name gin_trgm_ops);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'county_indicators' AND column_name = 'canonical_sector'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_county_indicators_sector_trgm
            ON public.county_indicators USING gin (canonical_sector gin_trgm_ops);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'metric_catalog' AND column_name = 'name'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_metric_catalog_name_trgm
            ON public.metric_catalog USING gin (name gin_trgm_ops);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'metric_catalog' AND column_name = 'domain'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_metric_catalog_domain_trgm
            ON public.metric_catalog USING gin (domain gin_trgm_ops);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'mtef_sector_crosswalk' AND column_name = 'canonical_sector'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_mtef_crosswalk_canonical_sector
            ON public.mtef_sector_crosswalk (LOWER(canonical_sector));
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'mtef_sector_crosswalk' AND column_name = 'mtef_sector'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_mtef_crosswalk_mtef_sector
            ON public.mtef_sector_crosswalk (LOWER(mtef_sector));
    END IF;
END
$$;

-- 2. Progressive Concept-Array + Crosswalk + Trigram + pgvector Scoped RPC
CREATE OR REPLACE FUNCTION public.search_indicators_progressive(
    p_metric_query TEXT DEFAULT NULL,
    p_concepts TEXT[] DEFAULT NULL,
    p_sector TEXT DEFAULT NULL,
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
    trigram_score DOUBLE PRECISION,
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
    v_sector_norm TEXT;
    v_concepts TEXT[];
    v_limit INT;
    v_year_from INT;
    v_year_to INT;
BEGIN
    v_scope := LOWER(COALESCE(NULLIF(TRIM(p_dataset_scope), ''), 'all'));
    v_county_norm := public.kedis_norm_geo(p_county);
    v_strict_level := LOWER(NULLIF(TRIM(public.kedis_norm_entity_level(p_strict_entity_level, '')), ''));
    v_query_norm := NULLIF(TRIM(COALESCE(p_metric_query, '')), '');
    v_sector_norm := NULLIF(LOWER(TRIM(COALESCE(p_sector, ''))), '');
    v_limit := LEAST(GREATEST(COALESCE(p_limit, 120), 1), 300);
    v_year_from := COALESCE(p_year_from, 1960);
    v_year_to := COALESCE(p_year_to, 2030);

    -- Normalize clean concept tokens (drop empties)
    SELECT ARRAY(
        SELECT DISTINCT LOWER(TRIM(c))
        FROM unnest(COALESCE(p_concepts, ARRAY[]::TEXT[])) AS c
        WHERE TRIM(c) <> '' AND LENGTH(TRIM(c)) >= 2
        LIMIT 12
    ) INTO v_concepts;

    IF (v_concepts IS NULL OR COALESCE(array_length(v_concepts, 1), 0) = 0) AND v_query_norm IS NOT NULL THEN
        SELECT ARRAY(
            SELECT DISTINCT tok
            FROM regexp_split_to_table(LOWER(v_query_norm), '\s+') AS tok
            WHERE LENGTH(tok) >= 3
            LIMIT 10
        ) INTO v_concepts;
    END IF;

    RETURN QUERY
    WITH catalog_boost AS (
        SELECT
            mc.indicator_code,
            mc.name AS catalog_name,
            mc.domain AS catalog_domain,
            mc.subdomain AS catalog_subdomain,
            CASE
                WHEN p_query_embedding IS NOT NULL AND mc.methodology_embedding IS NOT NULL
                    THEN GREATEST(0.0::DOUBLE PRECISION, 1.0::DOUBLE PRECISION - (mc.methodology_embedding <=> p_query_embedding))
                ELSE 0.0::DOUBLE PRECISION
            END AS mc_vec_sim
        FROM public.metric_catalog mc
        WHERE COALESCE(mc.is_active, TRUE) = TRUE
    ),
    unified AS (
        -- Branch A: National Indicators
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
            GREATEST(
                CASE
                    WHEN p_query_embedding IS NOT NULL AND ni.embedding IS NOT NULL
                        THEN GREATEST(0.0::DOUBLE PRECISION, 1.0::DOUBLE PRECISION - (ni.embedding <=> p_query_embedding))
                    ELSE 0.0::DOUBLE PRECISION
                END,
                COALESCE(
                    (SELECT MAX(cb.mc_vec_sim) FROM catalog_boost cb
                     WHERE cb.indicator_code = ni.indicator_code OR LOWER(cb.catalog_name) = LOWER(ni.name)),
                    0.0::DOUBLE PRECISION
                ) * 0.90::DOUBLE PRECISION
            ) AS vec_sim,
            LEAST(
                1.0::DOUBLE PRECISION,
                (
                    CASE
                        WHEN v_concepts IS NOT NULL AND COALESCE(array_length(v_concepts, 1), 0) > 0 THEN
                            COALESCE((
                                SELECT COUNT(*)::DOUBLE PRECISION / GREATEST(array_length(v_concepts, 1), 1)::DOUBLE PRECISION
                                FROM unnest(v_concepts) AS c
                                WHERE (
                                    LOWER(COALESCE(ni.name, '')) LIKE '%' || c || '%'
                                    OR LOWER(COALESCE(ni.canonical_sector, '') || ' ' || COALESCE(ni.mtef_sector, '') || ' ' || COALESCE(ni.mtef_sub_sector, '')) LIKE '%' || c || '%'
                                    OR LOWER(COALESCE(ni.domain, '') || ' ' || COALESCE(ni.sub_domain, '') || ' ' || COALESCE(ni.outcome, '')) LIKE '%' || c || '%'
                                )
                            ), 0.0::DOUBLE PRECISION) * 0.72::DOUBLE PRECISION
                        ELSE 0.0::DOUBLE PRECISION
                    END
                    + CASE
                        WHEN v_query_norm IS NOT NULL AND ni.search_tsv @@ websearch_to_tsquery('english', v_query_norm) THEN 0.35::DOUBLE PRECISION
                        WHEN v_query_norm IS NOT NULL THEN COALESCE(ts_rank_cd(ni.search_tsv, plainto_tsquery('english', v_query_norm))::DOUBLE PRECISION, 0.0::DOUBLE PRECISION)
                        ELSE 0.50::DOUBLE PRECISION
                      END
                    + CASE
                        WHEN v_sector_norm IS NOT NULL AND LOWER(
                            COALESCE(ni.canonical_sector, '') || ' ' ||
                            COALESCE(ni.mtef_sector, '') || ' ' ||
                            COALESCE(ni.domain, '') || ' ' ||
                            COALESCE(ni.pillar, '')
                        ) LIKE '%' || v_sector_norm || '%' THEN 0.35::DOUBLE PRECISION
                        ELSE 0.0::DOUBLE PRECISION
                      END
                )
            ) AS lex_sim,
            CASE
                WHEN v_query_norm IS NOT NULL THEN
                    GREATEST(
                        similarity(LOWER(COALESCE(ni.name, '')), LOWER(v_query_norm))::DOUBLE PRECISION,
                        word_similarity(LOWER(v_query_norm), LOWER(COALESCE(ni.name, '') || ' ' || COALESCE(ni.canonical_sector, '') || ' ' || COALESCE(ni.outcome, '')))::DOUBLE PRECISION
                    )
                ELSE 0.0::DOUBLE PRECISION
            END AS trgm_sim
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

        -- Branch B: County / Sub-County / Ward Indicators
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
            GREATEST(
                CASE
                    WHEN p_query_embedding IS NOT NULL AND ci.embedding IS NOT NULL
                        THEN GREATEST(0.0::DOUBLE PRECISION, 1.0::DOUBLE PRECISION - (ci.embedding <=> p_query_embedding))
                    ELSE 0.0::DOUBLE PRECISION
                END,
                COALESCE(
                    (SELECT MAX(cb.mc_vec_sim) FROM catalog_boost cb
                     WHERE cb.indicator_code = ci.indicator_code OR LOWER(cb.catalog_name) = LOWER(ci.name)),
                    0.0::DOUBLE PRECISION
                ) * 0.90::DOUBLE PRECISION
            ) AS vec_sim,
            LEAST(
                1.0::DOUBLE PRECISION,
                (
                    CASE
                        WHEN v_concepts IS NOT NULL AND COALESCE(array_length(v_concepts, 1), 0) > 0 THEN
                            COALESCE((
                                SELECT COUNT(*)::DOUBLE PRECISION / GREATEST(array_length(v_concepts, 1), 1)::DOUBLE PRECISION
                                FROM unnest(v_concepts) AS c
                                WHERE (
                                    LOWER(COALESCE(ci.name, '')) LIKE '%' || c || '%'
                                    OR LOWER(COALESCE(ci.canonical_sector, '') || ' ' || COALESCE(ci.mtef_sector, '') || ' ' || COALESCE(ci.mtef_sub_sector, '')) LIKE '%' || c || '%'
                                    OR LOWER(COALESCE(ci.domain, '') || ' ' || COALESCE(ci.sub_domain, '') || ' ' || COALESCE(ci.outcome, '') || ' ' || COALESCE(ci.output_name, '')) LIKE '%' || c || '%'
                                )
                            ), 0.0::DOUBLE PRECISION) * 0.72::DOUBLE PRECISION
                        ELSE 0.0::DOUBLE PRECISION
                    END
                    + CASE
                        WHEN v_query_norm IS NOT NULL AND ci.search_tsv @@ websearch_to_tsquery('english', v_query_norm) THEN 0.35::DOUBLE PRECISION
                        WHEN v_query_norm IS NOT NULL THEN COALESCE(ts_rank_cd(ci.search_tsv, plainto_tsquery('english', v_query_norm))::DOUBLE PRECISION, 0.0::DOUBLE PRECISION)
                        ELSE 0.50::DOUBLE PRECISION
                      END
                    + CASE
                        WHEN v_sector_norm IS NOT NULL AND LOWER(
                            COALESCE(ci.canonical_sector, '') || ' ' ||
                            COALESCE(ci.mtef_sector, '') || ' ' ||
                            COALESCE(ci.domain, '') || ' ' ||
                            COALESCE(ci.pillar, '')
                        ) LIKE '%' || v_sector_norm || '%' THEN 0.35::DOUBLE PRECISION
                        ELSE 0.0::DOUBLE PRECISION
                      END
                )
            ) AS lex_sim,
            CASE
                WHEN v_query_norm IS NOT NULL THEN
                    GREATEST(
                        similarity(LOWER(COALESCE(ci.name, '')), LOWER(v_query_norm))::DOUBLE PRECISION,
                        word_similarity(LOWER(v_query_norm), LOWER(COALESCE(ci.name, '') || ' ' || COALESCE(ci.canonical_sector, '') || ' ' || COALESCE(ci.outcome, '')))::DOUBLE PRECISION
                    )
                ELSE 0.0::DOUBLE PRECISION
            END AS trgm_sim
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
        u.trgm_sim AS trigram_score,
        GREATEST(
            CASE
                WHEN p_query_embedding IS NOT NULL AND u.vec_sim > 0
                    THEN (0.55 * u.vec_sim + 0.30 * u.lex_sim + 0.15 * u.trgm_sim)
                ELSE (0.72 * u.lex_sim + 0.28 * u.trgm_sim)
            END,
            u.vec_sim * 0.90,
            u.lex_sim
        ) AS relevance_score
    FROM unified u
    WHERE (
        (v_query_norm IS NULL AND (v_concepts IS NULL OR COALESCE(array_length(v_concepts, 1), 0) = 0) AND v_sector_norm IS NULL)
        OR p_indicator_id IS NOT NULL
        OR u.lex_sim >= 0.08
        OR u.trgm_sim >= 0.18
        OR (p_query_embedding IS NOT NULL AND u.vec_sim >= 0.42)
    )
    ORDER BY relevance_score DESC, u.is_verified DESC, COALESCE(u.year, 0) DESC
    LIMIT v_limit;
END;
$$;

-- Safe least-privilege execute grants
GRANT EXECUTE ON FUNCTION public.search_indicators_progressive(
    TEXT, TEXT[], TEXT, public.vector, TEXT, TEXT, TEXT, TEXT, INT, INT, INT
) TO anon, authenticated, service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kedis_agent_ro') THEN
        GRANT EXECUTE ON FUNCTION public.search_indicators_progressive(
            TEXT, TEXT[], TEXT, public.vector, TEXT, TEXT, TEXT, TEXT, INT, INT, INT
        ) TO kedis_agent_ro;
    END IF;
END
$$;
