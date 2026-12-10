-- ============================================================================
-- KEDIS Alpha Economist Agent — Migration 014
-- Analytical Longitudinal Panel & Dynamic MTEF Crosswalk Discovery
-- ============================================================================
-- Non-destructive, idempotent migration:
--   1. Safely adds column-guarded GIN trigram & composite lookup indexes on
--      `mtef_sector_crosswalk`, `national_indicators`, and `county_indicators`.
--   2. Adds `public.kedis_expand_crosswalk_terms` (schema-agnostic JSONB helper)
--      so sector/concept expansion never fails if crosswalk column names evolve.
--   3. Adds `public.search_sector_analytical_panel` RPC (keeping existing
--      `search_indicators_scoped` and `search_indicators_progressive` 100%
--      intact) to expand MTEF crosswalk aliases in SQL and prioritize
--      multi-year longitudinal depth (`observation_count >= 3`) for
--      sector insights, trend diagnostics, econometric/causal inference,
--      nowcasting, and scenario simulation.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "vector";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- 1. Column-Guarded Crosswalk & Sector Composite Indexes (Non-destructive)
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'mtef_sector_crosswalk' AND column_name = 'mtef_sub_sector'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_mtef_crosswalk_sub_sector_trgm
            ON public.mtef_sector_crosswalk USING gin (mtef_sub_sector gin_trgm_ops);
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'mtef_sector_crosswalk' AND column_name = 'english_aliases'
    ) THEN
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public'
              AND table_name = 'mtef_sector_crosswalk'
              AND column_name = 'english_aliases'
              AND data_type = 'ARRAY'
        ) THEN
            CREATE INDEX IF NOT EXISTS idx_mtef_crosswalk_english_aliases_gin
                ON public.mtef_sector_crosswalk USING gin (english_aliases);
        ELSE
            CREATE INDEX IF NOT EXISTS idx_mtef_crosswalk_english_aliases_trgm
                ON public.mtef_sector_crosswalk USING gin ((english_aliases::TEXT) gin_trgm_ops);
        END IF;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'national_indicators' AND column_name = 'canonical_sector'
    ) AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'national_indicators' AND column_name = 'is_hidden'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_national_indicators_sector_visible
            ON public.national_indicators (LOWER(canonical_sector), is_verified)
            WHERE COALESCE(is_hidden, FALSE) = FALSE;
    END IF;

    IF EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'county_indicators' AND column_name = 'canonical_sector'
    ) AND EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'county_indicators' AND column_name = 'is_hidden'
    ) THEN
        CREATE INDEX IF NOT EXISTS idx_county_indicators_sector_visible
            ON public.county_indicators (LOWER(canonical_sector), county_code, is_verified)
            WHERE COALESCE(is_hidden, FALSE) = FALSE;
    END IF;
END
$$;

-- 2. Schema-Agnostic MTEF Crosswalk Term Expander
CREATE OR REPLACE FUNCTION public.kedis_expand_crosswalk_terms(
    p_sector TEXT DEFAULT NULL,
    p_concepts TEXT[] DEFAULT NULL
)
RETURNS TEXT[]
LANGUAGE plpgsql
STABLE
AS $$
DECLARE
    v_terms TEXT[] := ARRAY[]::TEXT[];
    v_rec RECORD;
    v_blob TEXT;
    v_seed TEXT;
    v_matched BOOLEAN;
    v_tok TEXT;
BEGIN
    IF p_sector IS NOT NULL AND LENGTH(TRIM(p_sector)) >= 2 THEN
        v_terms := array_append(v_terms, LOWER(TRIM(p_sector)));
    END IF;

    IF p_concepts IS NOT NULL THEN
        FOREACH v_tok IN ARRAY p_concepts LOOP
            IF v_tok IS NOT NULL AND LENGTH(TRIM(v_tok)) >= 2 THEN
                v_terms := array_append(v_terms, LOWER(TRIM(v_tok)));
            END IF;
        END LOOP;
    END IF;

    IF to_regclass('public.mtef_sector_crosswalk') IS NULL THEN
        RETURN ARRAY(SELECT DISTINCT t FROM unnest(v_terms) AS t WHERE LENGTH(t) >= 2 LIMIT 24);
    END IF;

    FOR v_rec IN EXECUTE 'SELECT to_jsonb(cw) AS j FROM public.mtef_sector_crosswalk cw LIMIT 300' LOOP
        v_blob := LOWER(COALESCE(v_rec.j::TEXT, ''));
        v_matched := FALSE;

        IF p_sector IS NOT NULL AND LENGTH(TRIM(p_sector)) >= 3 THEN
            IF v_blob LIKE '%' || LOWER(TRIM(p_sector)) || '%' THEN
                v_matched := TRUE;
            END IF;
        END IF;

        IF NOT v_matched AND p_concepts IS NOT NULL THEN
            FOREACH v_seed IN ARRAY p_concepts LOOP
                IF v_seed IS NOT NULL AND LENGTH(TRIM(v_seed)) >= 3 AND v_blob LIKE '%' || LOWER(TRIM(v_seed)) || '%' THEN
                    v_matched := TRUE;
                    EXIT;
                END IF;
            END LOOP;
        END IF;

        IF v_matched THEN
            FOR v_tok IN
                SELECT DISTINCT LOWER(TRIM(m))
                FROM regexp_split_to_table(
                    REGEXP_REPLACE(
                        COALESCE(v_rec.j->>'canonical_sector', '') || ' ' ||
                        COALESCE(v_rec.j->>'mtef_sector', '') || ' ' ||
                        COALESCE(v_rec.j->>'mtef_sub_sector', '') || ' ' ||
                        COALESCE(v_rec.j->>'sub_sector', '') || ' ' ||
                        COALESCE(v_rec.j->>'english_aliases', '') || ' ' ||
                        COALESCE(v_rec.j->>'aliases', ''),
                        '[\[\]"{},]+',
                        ' ',
                        'g'
                    ),
                    '\s+'
                ) AS m
                WHERE LENGTH(TRIM(m)) >= 3
            LOOP
                v_terms := array_append(v_terms, v_tok);
            END LOOP;
        END IF;
    END LOOP;

    RETURN ARRAY(
        SELECT DISTINCT t
        FROM unnest(v_terms) AS t
        WHERE LENGTH(t) >= 2
        LIMIT 28
    );
END;
$$;

-- 3. Analytical Longitudinal Panel & Crosswalk Discovery RPC
CREATE OR REPLACE FUNCTION public.search_sector_analytical_panel(
    p_metric_query TEXT DEFAULT NULL,
    p_concepts TEXT[] DEFAULT NULL,
    p_sector TEXT DEFAULT NULL,
    p_query_embedding public.vector DEFAULT NULL,
    p_dataset_scope TEXT DEFAULT 'all',
    p_county TEXT DEFAULT NULL,
    p_strict_entity_level TEXT DEFAULT NULL,
    p_year_from INT DEFAULT 1960,
    p_year_to INT DEFAULT 2030,
    p_prefer_longitudinal BOOLEAN DEFAULT TRUE,
    p_limit INT DEFAULT 160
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
    longitudinal_score DOUBLE PRECISION,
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
    v_crosswalk_terms TEXT[];
    v_limit INT;
    v_year_from INT;
    v_year_to INT;
    v_prefer_long BOOLEAN;
BEGIN
    v_scope := LOWER(COALESCE(NULLIF(TRIM(p_dataset_scope), ''), 'all'));
    v_county_norm := public.kedis_norm_geo(p_county);
    v_strict_level := LOWER(NULLIF(TRIM(public.kedis_norm_entity_level(p_strict_entity_level, '')), ''));
    v_query_norm := NULLIF(TRIM(COALESCE(p_metric_query, '')), '');
    v_sector_norm := NULLIF(LOWER(TRIM(COALESCE(p_sector, ''))), '');
    v_prefer_long := COALESCE(p_prefer_longitudinal, TRUE);
    v_limit := LEAST(GREATEST(COALESCE(p_limit, 160), 1), 350);
    v_year_from := COALESCE(p_year_from, 1960);
    v_year_to := COALESCE(p_year_to, 2030);

    SELECT ARRAY(
        SELECT DISTINCT LOWER(TRIM(c))
        FROM unnest(COALESCE(p_concepts, ARRAY[]::TEXT[])) AS c
        WHERE TRIM(c) <> '' AND LENGTH(TRIM(c)) >= 2
        LIMIT 12
    ) INTO v_concepts;

    v_crosswalk_terms := public.kedis_expand_crosswalk_terms(v_sector_norm, v_concepts);

    RETURN QUERY
    WITH catalog_boost AS (
        SELECT
            mc.indicator_code,
            mc.name AS catalog_name,
            CASE
                WHEN p_query_embedding IS NOT NULL AND mc.methodology_embedding IS NOT NULL
                    THEN GREATEST(0.0::DOUBLE PRECISION, 1.0::DOUBLE PRECISION - (mc.methodology_embedding <=> p_query_embedding))
                ELSE 0.0::DOUBLE PRECISION
            END AS mc_vec_sim
        FROM public.metric_catalog mc
        WHERE COALESCE(mc.is_active, TRUE) = TRUE
    ),
    unified AS (
        -- National Indicators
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
                        WHEN v_crosswalk_terms IS NOT NULL AND COALESCE(array_length(v_crosswalk_terms, 1), 0) > 0 THEN
                            COALESCE((
                                SELECT LEAST(1.0::DOUBLE PRECISION, COUNT(*)::DOUBLE PRECISION / GREATEST(LEAST(array_length(v_concepts, 1), 4), 1)::DOUBLE PRECISION)
                                FROM unnest(v_crosswalk_terms) AS c
                                WHERE (
                                    LOWER(COALESCE(ni.name, '')) LIKE '%' || c || '%'
                                    OR LOWER(COALESCE(ni.canonical_sector, '') || ' ' || COALESCE(ni.mtef_sector, '') || ' ' || COALESCE(ni.mtef_sub_sector, '')) LIKE '%' || c || '%'
                                    OR LOWER(COALESCE(ni.domain, '') || ' ' || COALESCE(ni.sub_domain, '') || ' ' || COALESCE(ni.outcome, '')) LIKE '%' || c || '%'
                                )
                            ), 0.0::DOUBLE PRECISION) * 0.68::DOUBLE PRECISION
                        ELSE 0.0::DOUBLE PRECISION
                    END
                    + CASE
                        WHEN v_query_norm IS NOT NULL AND ni.search_tsv @@ websearch_to_tsquery('english', v_query_norm) THEN 0.30::DOUBLE PRECISION
                        WHEN v_query_norm IS NOT NULL THEN COALESCE(ts_rank_cd(ni.search_tsv, plainto_tsquery('english', v_query_norm))::DOUBLE PRECISION, 0.0::DOUBLE PRECISION)
                        ELSE 0.35::DOUBLE PRECISION
                      END
                    + CASE
                        WHEN v_sector_norm IS NOT NULL AND LOWER(
                            COALESCE(ni.canonical_sector, '') || ' ' ||
                            COALESCE(ni.mtef_sector, '') || ' ' ||
                            COALESCE(ni.domain, '') || ' ' ||
                            COALESCE(ni.pillar, '')
                        ) LIKE '%' || v_sector_norm || '%' THEN 0.40::DOUBLE PRECISION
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
            END AS trgm_sim,
            CASE
                WHEN NOT v_prefer_long THEN 0.0::DOUBLE PRECISION
                WHEN COALESCE(ys.observation_count, 0) >= 5 THEN 0.16::DOUBLE PRECISION
                WHEN COALESCE(ys.observation_count, 0) >= 3 THEN 0.10::DOUBLE PRECISION
                WHEN COALESCE(ys.observation_count, 0) >= 2 THEN 0.04::DOUBLE PRECISION
                ELSE 0.0::DOUBLE PRECISION
            END AS long_score
        FROM public.national_indicators ni
        CROSS JOIN LATERAL public.kedis_extract_year_stats(
            ni.series_json, ni.metadata, ni.raw_row_json,
            ni.min_year, ni.max_actual_year, ni.latest_actual_year, ni.latest_target_year, ni.baseline_year, ni.observation_count
        ) ys
        WHERE COALESCE(ni.is_hidden, FALSE) = FALSE
          AND v_scope IN ('national', 'all')
          AND v_county_norm = ''
          AND (v_strict_level IS NULL OR v_strict_level = 'national')
          AND (
              ys.max_year IS NULL
              OR (COALESCE(ys.min_year, ys.max_year) <= v_year_to AND ys.max_year >= v_year_from)
          )

        UNION ALL

        -- County / Sub-County / Ward Indicators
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
                        WHEN v_crosswalk_terms IS NOT NULL AND COALESCE(array_length(v_crosswalk_terms, 1), 0) > 0 THEN
                            COALESCE((
                                SELECT LEAST(1.0::DOUBLE PRECISION, COUNT(*)::DOUBLE PRECISION / GREATEST(LEAST(array_length(v_concepts, 1), 4), 1)::DOUBLE PRECISION)
                                FROM unnest(v_crosswalk_terms) AS c
                                WHERE (
                                    LOWER(COALESCE(ci.name, '')) LIKE '%' || c || '%'
                                    OR LOWER(COALESCE(ci.canonical_sector, '') || ' ' || COALESCE(ci.mtef_sector, '') || ' ' || COALESCE(ci.mtef_sub_sector, '')) LIKE '%' || c || '%'
                                    OR LOWER(COALESCE(ci.domain, '') || ' ' || COALESCE(ci.sub_domain, '') || ' ' || COALESCE(ci.outcome, '') || ' ' || COALESCE(ci.output_name, '')) LIKE '%' || c || '%'
                                )
                            ), 0.0::DOUBLE PRECISION) * 0.68::DOUBLE PRECISION
                        ELSE 0.0::DOUBLE PRECISION
                    END
                    + CASE
                        WHEN v_query_norm IS NOT NULL AND ci.search_tsv @@ websearch_to_tsquery('english', v_query_norm) THEN 0.30::DOUBLE PRECISION
                        WHEN v_query_norm IS NOT NULL THEN COALESCE(ts_rank_cd(ci.search_tsv, plainto_tsquery('english', v_query_norm))::DOUBLE PRECISION, 0.0::DOUBLE PRECISION)
                        ELSE 0.35::DOUBLE PRECISION
                      END
                    + CASE
                        WHEN v_sector_norm IS NOT NULL AND LOWER(
                            COALESCE(ci.canonical_sector, '') || ' ' ||
                            COALESCE(ci.mtef_sector, '') || ' ' ||
                            COALESCE(ci.domain, '') || ' ' ||
                            COALESCE(ci.pillar, '')
                        ) LIKE '%' || v_sector_norm || '%' THEN 0.40::DOUBLE PRECISION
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
            END AS trgm_sim,
            CASE
                WHEN NOT v_prefer_long THEN 0.0::DOUBLE PRECISION
                WHEN COALESCE(ys.observation_count, 0) >= 5 THEN 0.16::DOUBLE PRECISION
                WHEN COALESCE(ys.observation_count, 0) >= 3 THEN 0.10::DOUBLE PRECISION
                WHEN COALESCE(ys.observation_count, 0) >= 2 THEN 0.04::DOUBLE PRECISION
                ELSE 0.0::DOUBLE PRECISION
            END AS long_score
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
        u.long_score AS longitudinal_score,
        (
            GREATEST(
                CASE
                    WHEN p_query_embedding IS NOT NULL AND u.vec_sim > 0
                        THEN (0.50 * u.vec_sim + 0.35 * u.lex_sim + 0.15 * u.trgm_sim)
                    ELSE (0.72 * u.lex_sim + 0.28 * u.trgm_sim)
                END,
                u.vec_sim * 0.88,
                u.lex_sim
            ) + u.long_score
        ) AS relevance_score
    FROM unified u
    WHERE (
        (v_query_norm IS NULL AND (v_concepts IS NULL OR COALESCE(array_length(v_concepts, 1), 0) = 0) AND v_sector_norm IS NULL)
        OR u.lex_sim >= 0.08
        OR u.trgm_sim >= 0.16
        OR (p_query_embedding IS NOT NULL AND u.vec_sim >= 0.40)
    )
    ORDER BY relevance_score DESC, COALESCE(u.observation_count, 0) DESC, u.is_verified DESC, COALESCE(u.year, 0) DESC
    LIMIT v_limit;
END;
$$;

GRANT EXECUTE ON FUNCTION public.kedis_expand_crosswalk_terms(TEXT, TEXT[])
    TO anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.search_sector_analytical_panel(
    TEXT, TEXT[], TEXT, public.vector, TEXT, TEXT, TEXT, INT, INT, BOOLEAN, INT
) TO anon, authenticated, service_role;

DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kedis_agent_ro') THEN
        GRANT EXECUTE ON FUNCTION public.kedis_expand_crosswalk_terms(TEXT, TEXT[]) TO kedis_agent_ro;
        GRANT EXECUTE ON FUNCTION public.search_sector_analytical_panel(
            TEXT, TEXT[], TEXT, public.vector, TEXT, TEXT, TEXT, INT, INT, BOOLEAN, INT
        ) TO kedis_agent_ro;
    END IF;
END
$$;
