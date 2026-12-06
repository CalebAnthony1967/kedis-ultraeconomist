-- ============================================================================
-- KEDIS Sovereign Platform — Migration 009 (Non-Destructive Scoped Vector RPC)
-- ============================================================================
-- Zero DDL changes on public.indicators (no ALTER TABLE, no column/constraint
-- mutations). Creates a read-only STABLE helper function combining pgvector
-- cosine similarity (`embedding`), stored FTS (`search_tsv`), and trigram/text
-- matching (`search_text`, `name`, `sector`) with strict scope & multi-tier
-- county resolution.
-- ============================================================================

CREATE OR REPLACE FUNCTION public.search_indicators_scoped(
    p_metric_query TEXT DEFAULT NULL,
    p_query_embedding public.vector DEFAULT NULL,
    p_dataset_scope TEXT DEFAULT 'all',          -- 'county' | 'national' | 'all'
    p_county TEXT DEFAULT NULL,
    p_strict_entity_level TEXT DEFAULT NULL,     -- NULL unless user explicitly demands one tier
    p_indicator_id TEXT DEFAULT NULL,
    p_year_from INT DEFAULT 2013,
    p_year_to INT DEFAULT 2030,
    p_limit INT DEFAULT 60
)
RETURNS TABLE (
    id UUID,
    indicator_id TEXT,
    name TEXT,
    pillar TEXT,
    sector TEXT,
    sub_sector TEXT,
    year INT,
    value NUMERIC,
    unit TEXT,
    source_mcda TEXT,
    spi TEXT,
    is_verified BOOLEAN,
    fair_score INT,
    entity_level TEXT,
    county_code TEXT,
    county_name TEXT,
    subcounty_code TEXT,
    subcounty_name TEXT,
    ward_code TEXT,
    ward_name TEXT,
    indicator_description TEXT,
    outcome TEXT,
    output_name TEXT,
    baseline_year INT,
    baseline_value NUMERIC,
    "2013" NUMERIC,
    "2014" NUMERIC,
    "2015" NUMERIC,
    "2016" NUMERIC,
    "2017" NUMERIC,
    "2018" NUMERIC,
    "2019" NUMERIC,
    "2020" NUMERIC,
    "2021" NUMERIC,
    "2022" NUMERIC,
    "2023" NUMERIC,
    "2024" NUMERIC,
    "2025" NUMERIC,
    "2026" NUMERIC,
    "2027" NUMERIC,
    "2028" NUMERIC,
    "2029" NUMERIC,
    "2030" NUMERIC,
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
    v_county_norm := LOWER(REGEXP_REPLACE(COALESCE(TRIM(p_county), ''), '\s+county$', '', 'i'));
    v_strict_level := LOWER(NULLIF(TRIM(p_strict_entity_level), ''));
    v_query_norm := NULLIF(TRIM(COALESCE(p_metric_query, '')), '');
    v_limit := LEAST(GREATEST(COALESCE(p_limit, 60), 1), 250);
    v_year_from := COALESCE(p_year_from, 2013);
    v_year_to := COALESCE(p_year_to, 2030);

    RETURN QUERY
    WITH scoped AS (
        SELECT
            i.*,
            CASE
                WHEN p_query_embedding IS NOT NULL AND i.embedding IS NOT NULL
                    THEN GREATEST(0.0::DOUBLE PRECISION, 1.0::DOUBLE PRECISION - (i.embedding <=> p_query_embedding))
                ELSE 0.0::DOUBLE PRECISION
            END AS vec_sim,
            CASE
                WHEN v_query_norm IS NOT NULL THEN
                    LEAST(
                        1.0::DOUBLE PRECISION,
                        COALESCE(ts_rank_cd(i.search_tsv, websearch_to_tsquery('english', v_query_norm))::DOUBLE PRECISION, 0.0::DOUBLE PRECISION)
                        + CASE WHEN i.search_tsv @@ websearch_to_tsquery('english', v_query_norm) THEN 0.45 ELSE 0.0 END
                        + CASE WHEN LOWER(i.name) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.40 ELSE 0.0 END
                        + CASE WHEN LOWER(COALESCE(i.sector, '')) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.25 ELSE 0.0 END
                        + CASE WHEN LOWER(COALESCE(i.search_text, '')) LIKE '%' || LOWER(v_query_norm) || '%' THEN 0.15 ELSE 0.0 END
                    )
                ELSE 0.75::DOUBLE PRECISION
            END AS lex_sim
        FROM public.indicators i
        WHERE (i.is_hidden IS NOT TRUE)
          AND (p_indicator_id IS NULL OR i.indicator_id = p_indicator_id)
          AND (
              v_strict_level IS NULL
              OR LOWER(TRIM(COALESCE(i.entity_level, 'National'))) = v_strict_level
          )
          AND (
              v_scope = 'all'
              OR (
                  v_scope = 'national'
                  AND LOWER(TRIM(COALESCE(NULLIF(i.entity_level, ''), 'National'))) = 'national'
                  AND NULLIF(TRIM(COALESCE(i.county_code, '')), '') IS NULL
                  AND NULLIF(TRIM(COALESCE(i.county_name, '')), '') IS NULL
              )
              OR (
                  v_scope = 'county'
                  AND (
                      LOWER(TRIM(COALESCE(i.entity_level, ''))) IN ('county', 'sub-county', 'ward')
                      OR NULLIF(TRIM(COALESCE(i.county_code, '')), '') IS NOT NULL
                      OR NULLIF(TRIM(COALESCE(i.county_name, '')), '') IS NOT NULL
                  )
              )
          )
          AND (
              v_county_norm = ''
              OR LOWER(REGEXP_REPLACE(COALESCE(TRIM(i.county_name), ''), '\s+county$', '', 'i')) = v_county_norm
              OR LOWER(TRIM(COALESCE(i.county_code, ''))) = v_county_norm
              OR LOWER(COALESCE(i.county_name, '')) LIKE '%' || v_county_norm || '%'
          )
          AND (
              (i.year BETWEEN v_year_from AND v_year_to)
              OR (v_year_from <= 2013 AND v_year_to >= 2013 AND i."2013" IS NOT NULL)
              OR (v_year_from <= 2014 AND v_year_to >= 2014 AND i."2014" IS NOT NULL)
              OR (v_year_from <= 2015 AND v_year_to >= 2015 AND i."2015" IS NOT NULL)
              OR (v_year_from <= 2016 AND v_year_to >= 2016 AND i."2016" IS NOT NULL)
              OR (v_year_from <= 2017 AND v_year_to >= 2017 AND i."2017" IS NOT NULL)
              OR (v_year_from <= 2018 AND v_year_to >= 2018 AND i."2018" IS NOT NULL)
              OR (v_year_from <= 2019 AND v_year_to >= 2019 AND i."2019" IS NOT NULL)
              OR (v_year_from <= 2020 AND v_year_to >= 2020 AND i."2020" IS NOT NULL)
              OR (v_year_from <= 2021 AND v_year_to >= 2021 AND i."2021" IS NOT NULL)
              OR (v_year_from <= 2022 AND v_year_to >= 2022 AND i."2022" IS NOT NULL)
              OR (v_year_from <= 2023 AND v_year_to >= 2023 AND i."2023" IS NOT NULL)
              OR (v_year_from <= 2024 AND v_year_to >= 2024 AND i."2024" IS NOT NULL)
              OR (v_year_from <= 2025 AND v_year_to >= 2025 AND i."2025" IS NOT NULL)
              OR (v_year_from <= 2026 AND v_year_to >= 2026 AND i."2026" IS NOT NULL)
              OR (v_year_from <= 2027 AND v_year_to >= 2027 AND i."2027" IS NOT NULL)
              OR (v_year_from <= 2028 AND v_year_to >= 2028 AND i."2028" IS NOT NULL)
              OR (v_year_from <= 2029 AND v_year_to >= 2029 AND i."2029" IS NOT NULL)
              OR (v_year_from <= 2030 AND v_year_to >= 2030 AND i."2030" IS NOT NULL)
          )
    )
    SELECT
        s.id,
        s.indicator_id,
        s.name,
        s.pillar::TEXT,
        s.sector,
        s.sub_sector,
        s.year,
        s.value,
        s.unit,
        s.source_mcda,
        s.spi,
        s.is_verified,
        s.fair_score,
        s.entity_level,
        s.county_code,
        s.county_name,
        s.subcounty_code,
        s.subcounty_name,
        s.ward_code,
        s.ward_name,
        s.indicator_description,
        s.outcome,
        s.output_name,
        s.baseline_year,
        s.baseline_value,
        s."2013", s."2014", s."2015", s."2016", s."2017", s."2018",
        s."2019", s."2020", s."2021", s."2022", s."2023", s."2024",
        s."2025", s."2026", s."2027", s."2028", s."2029", s."2030",
        s.vec_sim AS vector_similarity,
        s.lex_sim AS lexical_score,
        CASE
            WHEN p_query_embedding IS NOT NULL AND s.embedding IS NOT NULL AND v_query_norm IS NOT NULL
                THEN (0.60 * s.vec_sim + 0.40 * s.lex_sim)
            WHEN p_query_embedding IS NOT NULL AND s.embedding IS NOT NULL
                THEN s.vec_sim
            ELSE s.lex_sim
        END AS relevance_score
    FROM scoped s
    WHERE (
        v_query_norm IS NULL
        OR p_indicator_id IS NOT NULL
        OR s.lex_sim > 0.05
        OR (p_query_embedding IS NOT NULL AND s.vec_sim >= 0.45)
    )
    ORDER BY relevance_score DESC, s.is_verified DESC, s.year DESC
    LIMIT v_limit;
END;
$$;
