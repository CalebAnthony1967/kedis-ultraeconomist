/**
 * ============================================================================
 * KEDIS Sovereign Agent — Stage 2: Guardrailed Scoped Vector & Hybrid Retriever
 * ============================================================================
 * Enforces:
 *   1. Direct Sovereign Schema Querying against `public.national_indicators`
 *      (1960–2030) and `public.county_indicators` (2013–2030), plus reference
 *      tables (`counties`, `mtef_sector_crosswalk`, `ward_data`).
 *   2. STRICT National vs. 47-County dataset isolation (County queries NEVER pull National rows).
 *   3. Multi-Tier County Resolution: accepts Countywide (`County`), Sub-County, and Ward rows
 *      for county queries unless `strictEntityLevel` is explicitly demanded.
 *   4. JSON series unpacking (`series_json`, `metadata`, `raw_row_json`) and summary fallback.
 *   5. KIPPRA Public Policy Repository (https://repository.kippra.or.ke/) restriction —
 *      zero open-web search.
 * ============================================================================
 */

import { RELEVANCE_THRESHOLD, STOP_AND_QUALIFIER_WORDS } from './constants.js';
import { DATA_EXPLORER_SYSTEM_PROMPT } from './systemPrompts.js';
import {
  hydrateIndicatorRow,
  normalizeGranularityToEntityLevel,
  parseSeriesJsonMap,
} from './normalizer.js';

const SUBNATIONAL_TIERS = new Set(['county', 'countywide', 'sub-county', 'subcounty', 'ward']);

export const NATIONAL_INDICATOR_COLS = [
  'id',
  'spi',
  'indicator_code',
  'name',
  'pillar',
  'canonical_sector',
  'mtef_sector',
  'mtef_sub_sector',
  'department',
  'outcome',
  'domain',
  'sub_domain',
  'sub_domain_code',
  'unit_raw',
  'unit_canonical',
  'aggregation_rule',
  'data_breakdown',
  'baseline_year',
  'baseline_value',
  'series_json',
  'raw_row_json',
  'metadata',
  'observation_count',
  'min_year',
  'max_actual_year',
  'latest_actual_year',
  'latest_actual_value',
  'latest_target_year',
  'latest_target_value',
  'data_source',
  'link_to_sdg',
  'fair_score',
  'is_verified',
  'is_hidden',
].join(', ');

export const COUNTY_INDICATOR_COLS = [
  'id',
  'spi',
  'indicator_code',
  'name',
  'county_id',
  'county_code',
  'county_name_raw',
  'county_name_canonical',
  'subcounty_code',
  'subcounty_name',
  'ward_code',
  'ward_name',
  'granularity_tier',
  'pillar',
  'canonical_sector',
  'mtef_sector',
  'mtef_sub_sector',
  'outcome',
  'output_name',
  'domain',
  'sub_domain',
  'sub_domain_code',
  'unit_raw',
  'unit_canonical',
  'aggregation_rule',
  'baseline_year',
  'baseline_value',
  'series_json',
  'raw_row_json',
  'observation_count',
  'latest_actual_year',
  'latest_actual_value',
  'latest_target_year',
  'latest_target_value',
  'data_source',
  'link_to_sdg',
  'fair_score',
  'is_verified',
  'is_hidden',
].join(', ');

const REFERENCE_CACHE = new WeakMap();
const REFERENCE_CACHE_TTL_MS = 5 * 60 * 1000;

export async function loadSovereignReferenceData(supabase) {
  const empty = { counties: [], crosswalk: [] };
  if (!supabase || typeof supabase.from !== 'function') return empty;

  const cached = REFERENCE_CACHE.get(supabase);
  if (cached && Date.now() - cached.ts < REFERENCE_CACHE_TTL_MS) {
    return cached.data;
  }

  try {
    const [countiesRes, crosswalkRes] = await Promise.all([
      supabase.from('counties').select('id, code, name').limit(100),
      supabase
        .from('mtef_sector_crosswalk')
        .select('canonical_sector, mtef_sector, mtef_sub_sector, english_aliases')
        .limit(200),
    ]);

    const data = {
      counties: !countiesRes?.error && Array.isArray(countiesRes?.data) ? countiesRes.data : [],
      crosswalk: !crosswalkRes?.error && Array.isArray(crosswalkRes?.data) ? crosswalkRes.data : [],
    };
    if (data.counties.length > 0 || data.crosswalk.length > 0) {
      REFERENCE_CACHE.set(supabase, { ts: Date.now(), data });
    }
    return data;
  } catch {
    return empty;
  }
}

function sanitizeOrToken(raw = '') {
  return String(raw || '').replace(/[^a-zA-Z0-9\s_-]/g, '').trim();
}

function applyCountyGeographyFilter(q, counties = [], countyCode = null, countyName = null) {
  const list = Array.isArray(counties) && counties.length > 0
    ? counties
    : countyCode || countyName
    ? [{ code: countyCode, name: countyName }]
    : [];

  if (list.length === 0) return q;

  const clauses = [];
  for (const c of list) {
    const safeCode = sanitizeOrToken(c?.code || '');
    const safeName = sanitizeOrToken(c?.name || '');
    if (safeCode) clauses.push(`county_code.eq.${safeCode}`);
    if (safeName) {
      clauses.push(`county_name_canonical.ilike.%${safeName}%`);
      clauses.push(`county_name_raw.ilike.%${safeName}%`);
    }
  }
  return clauses.length > 0 ? q.or(clauses.join(',')) : q;
}

function applyStrictTierFilter(q, strictEntityLevel) {
  if (!strictEntityLevel) return q;
  const normalized = normalizeGranularityToEntityLevel(strictEntityLevel, strictEntityLevel);
  if (normalized === 'County') {
    return q.or('granularity_tier.ilike.Countywide,granularity_tier.ilike.County');
  }
  return q.ilike('granularity_tier', normalized);
}

function deriveRowYearBounds(row = {}) {
  const years = [];
  if (row.min_year) years.push(Number(row.min_year));
  if (row.max_actual_year) years.push(Number(row.max_actual_year));
  if (row.latest_actual_year) years.push(Number(row.latest_actual_year));
  if (row.latest_target_year) years.push(Number(row.latest_target_year));
  if (row.baseline_year) years.push(Number(row.baseline_year));
  if (row.year) years.push(Number(row.year));

  const seriesPts = [
    ...parseSeriesJsonMap(row.series_json, false),
    ...parseSeriesJsonMap(row.metadata, true),
    ...parseSeriesJsonMap(row.raw_row_json, true),
  ];
  for (const pt of seriesPts) {
    years.push(pt.year);
  }
  const valid = years.filter((y) => Number.isInteger(y) && y >= 1900 && y <= 2100);
  return {
    minYear: valid.length > 0 ? Math.min(...valid) : null,
    maxYear: valid.length > 0 ? Math.max(...valid) : null,
    obsCount: Number(row.observation_count || (seriesPts.length > 0 ? seriesPts.length : valid.length > 0 ? 1 : 0) || 1),
  };
}

export function matchesTargetTier(
  row,
  targetLevel = 'National',
  strictEntityLevel = null,
  datasetScope = null
) {
  const rawSource = row?.entity_level || row?.granularity_tier || '';
  const hasCountyGeo = Boolean(
    row?.county_code ||
      row?.county_name ||
      row?.county_name_canonical ||
      row?.county_name_raw ||
      row?.subcounty_name ||
      row?.ward_name
  );
  const normalizedLevel = normalizeGranularityToEntityLevel(rawSource, hasCountyGeo ? 'County' : 'National').toLowerCase();

  if (strictEntityLevel) {
    const strictReq = normalizeGranularityToEntityLevel(strictEntityLevel, strictEntityLevel).toLowerCase();
    if (strictReq === 'national') {
      return normalizedLevel === 'national' && !hasCountyGeo;
    }
    return normalizedLevel === strictReq;
  }

  const scope = String(
    datasetScope || (String(targetLevel || 'National').trim().toLowerCase() === 'national' ? 'national' : 'county')
  )
    .trim()
    .toLowerCase();

  if (scope === 'all') {
    return true;
  }

  if (scope === 'national') {
    return normalizedLevel === 'national' && !hasCountyGeo;
  }

  // Sub-national ('county') scope accepts County/Countywide, Sub-County, and Ward rows while excluding National-only rows
  return SUBNATIONAL_TIERS.has(normalizedLevel) || hasCountyGeo;
}

/**
 * Score how well an indicator name/sector/pillar/description matches compiled topic concepts
 * (also blends pgvector similarity when present). Returns [0..1].
 */
export function scoreIndicatorRelevance(candidate, plan) {
  const nameLower = String(candidate.name || candidate.indicator_name || '').toLowerCase();
  const sectorLower = [
    candidate.sector,
    candidate.canonical_sector,
    candidate.mtef_sector,
    candidate.mtef_sub_sector,
    candidate.domain,
    candidate.sub_domain,
    candidate.department,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const pillarLower = String(candidate.pillar || '').toLowerCase();
  const descLower = [
    candidate.indicator_description,
    candidate.outcome,
    candidate.output_name,
    candidate.data_breakdown,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  const concepts = (plan.topicConcepts || []).filter((c) => !STOP_AND_QUALIFIER_WORDS.has(c));
  const expanded = (plan.expandedTerms || []).filter((c) => !STOP_AND_QUALIFIER_WORDS.has(c));

  const vecSim = Number(candidate.vector_similarity || 0);
  const rpcRel = Number(candidate.relevance_score || 0);

  if (concepts.length === 0) {
    return Math.min(1, Math.max(vecSim, rpcRel));
  }

  let conceptHits = 0;
  let exactPhraseBonus = 0;

  for (const concept of concepts) {
    const escaped = concept.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordRegex = new RegExp(`\\b${escaped}`, 'i');
    if (wordRegex.test(nameLower)) {
      conceptHits += 1;
    } else if (sectorLower.includes(concept) || pillarLower.includes(concept)) {
      conceptHits += 0.9;
    } else if (descLower.includes(concept)) {
      conceptHits += 0.78;
    }
  }

  let synonymHits = 0;
  for (const term of expanded) {
    if (term.length < 3) continue;
    const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const wordRegex = new RegExp(`\\b${escaped}`, 'i');
    if (wordRegex.test(nameLower) || sectorLower.includes(term.toLowerCase()) || descLower.includes(term.toLowerCase())) {
      synonymHits += 1;
    }
  }

  const joinedConcepts = concepts.join(' ');
  if (joinedConcepts.length >= 4 && (nameLower.includes(joinedConcepts) || sectorLower.includes(joinedConcepts))) {
    exactPhraseBonus = 0.25;
  }

  const primaryCoverage = conceptHits / concepts.length;
  const synonymCoverage = synonymHits > 0 ? Math.min(0.88, 0.62 + synonymHits * 0.12) : 0;

  const lexicalScore = Math.min(1, Number((Math.max(primaryCoverage * 0.9, synonymCoverage) + exactPhraseBonus).toFixed(3)));
  const semanticBoost = Math.max(vecSim, rpcRel) >= 0.55 ? Math.max(vecSim, rpcRel) * 0.92 : 0;

  return Math.min(1, Number(Math.max(lexicalScore, semanticBoost).toFixed(3)));
}

/**
 * Fetch catalog listing strictly scoped to datasetScope & geography (multi-tier aware)
 * directly from `national_indicators` and `county_indicators`.
 */
async function retrieveCatalogList(supabase, plan) {
  const geo = plan.geography || {};
  const targetLevel = geo.level || 'National';
  const strictEntityLevel = geo.strictEntityLevel || null;
  const datasetScope = geo.datasetScope || (targetLevel === 'National' ? 'national' : 'county');
  const countyCode = geo.countyCode || null;
  const countyName = geo.countyName && geo.countyName !== 'Kenya' ? geo.countyName : null;

  if (typeof supabase.rpc === 'function') {
    try {
      const { data: rpcData, error: rpcErr } = await supabase.rpc('get_county_catalog_summary', {
        p_county_code: countyCode,
        p_county_name: countyName,
        p_entity_level: strictEntityLevel || (datasetScope === 'national' ? 'National' : null),
        p_limit: 150,
      });
      if (!rpcErr && Array.isArray(rpcData) && rpcData.length > 0) {
        let items = rpcData
          .filter((r) => matchesTargetTier(r, targetLevel, strictEntityLevel, datasetScope))
          .map((r) => {
            const hydrated = hydrateIndicatorRow({ ...r, name: r.name || r.indicator_name });
            return {
              indicator_id: hydrated.indicator_id || null,
              name: hydrated.name,
              entity_level: hydrated.entity_level || targetLevel,
              granularity_tier: hydrated.granularity_tier || null,
              county_code: hydrated.county_code,
              county_name: hydrated.county_name,
              sector: hydrated.sector || 'General',
              canonical_sector: hydrated.canonical_sector || null,
              pillar: hydrated.pillar || 'Economic',
              unit: hydrated.unit || '',
              unit_canonical: hydrated.unit_canonical || hydrated.unit || '',
              aggregation_rule: hydrated.aggregation_rule || null,
              source_mcda: hydrated.source_mcda || 'County Government',
              min_year: r.min_year,
              max_year: r.max_year,
              observation_count: Number(r.observation_count || 1),
            };
          });

        if (plan.topicConcepts?.length > 0) {
          const filtered = items.filter((item) => scoreIndicatorRelevance(item, plan) >= RELEVANCE_THRESHOLD);
          if (filtered.length > 0) items = filtered;
        }

        if (items.length > 0) {
          const tierBreakdown = {};
          for (const it of items) {
            const lvl = it.entity_level || targetLevel;
            tierBreakdown[lvl] = (tierBreakdown[lvl] || 0) + 1;
          }
          return {
            items,
            tierChecked: strictEntityLevel || (datasetScope === 'county' ? 'Multi-Tier County' : targetLevel),
            tierBreakdown,
          };
        }
      }
    } catch {
      // RPC optional — fall back cleanly below
    }
  }

  const terms = (plan.expandedTerms?.length ? plan.expandedTerms : plan.topicConcepts || [])
    .map((t) => sanitizeOrToken(t))
    .filter((t) => t.length >= 3 && !STOP_AND_QUALIFIER_WORDS.has(t.toLowerCase()))
    .slice(0, 6);

  const queryTableRows = async (tableName, cols, searchFields) => {
    let q = supabase.from(tableName).select(cols).not('is_hidden', 'is', true);

    if (tableName === 'county_indicators') {
      q = applyStrictTierFilter(q, strictEntityLevel);
      q = applyCountyGeographyFilter(q, geo.counties, countyCode, countyName);
    }

    if (terms.length > 0) {
      const orClauses = terms.flatMap((t) => searchFields.map((field) => `${field}.ilike.%${t}%`));
      q = q.or(orClauses.join(','));
    }

    const { data, error } = await q.limit(800);
    if (!error && Array.isArray(data)) return data;
    return [];
  };

  const fetchNational = datasetScope === 'national' || datasetScope === 'all';
  const fetchCounty = datasetScope === 'county' || datasetScope === 'all';

  const [natRows, ctyRows] = await Promise.all([
    fetchNational
      ? queryTableRows('national_indicators', NATIONAL_INDICATOR_COLS, [
          'name',
          'canonical_sector',
          'mtef_sector',
          'mtef_sub_sector',
          'domain',
          'sub_domain',
          'pillar',
          'outcome',
        ])
      : Promise.resolve([]),
    fetchCounty
      ? queryTableRows('county_indicators', COUNTY_INDICATOR_COLS, [
          'name',
          'canonical_sector',
          'mtef_sector',
          'mtef_sub_sector',
          'domain',
          'sub_domain',
          'pillar',
          'outcome',
          'output_name',
        ])
      : Promise.resolve([]),
  ]);

  const rawRows = [...natRows, ...ctyRows];
  const tierFiltered = rawRows
    .map((r) => hydrateIndicatorRow(r))
    .filter((row) => matchesTargetTier(row, targetLevel, strictEntityLevel, datasetScope));

  const map = new Map();
  for (const row of tierFiltered) {
    const resolvedLevel = row.entity_level || targetLevel || 'National';
    const key = `${row.name}||${row.unit_canonical || row.unit || ''}||${resolvedLevel}`;
    const bounds = deriveRowYearBounds(row);

    if (!map.has(key)) {
      map.set(key, {
        indicator_id: row.indicator_id || row.indicator_code || null,
        name: row.name,
        entity_level: resolvedLevel,
        granularity_tier: row.granularity_tier || null,
        county_code: row.county_code || null,
        county_name: row.county_name || countyName || 'Kenya',
        sector: row.sector || row.canonical_sector || 'General',
        canonical_sector: row.canonical_sector || null,
        pillar: row.pillar || 'Economic',
        unit: row.unit || '',
        unit_canonical: row.unit_canonical || row.unit || '',
        aggregation_rule: row.aggregation_rule || null,
        source_mcda: row.source_mcda || 'KNBS',
        min_year: bounds.minYear,
        max_year: bounds.maxYear,
        observation_count: bounds.obsCount,
        sample_spi: row.spi || null,
      });
    } else {
      const entry = map.get(key);
      entry.observation_count += bounds.obsCount;
      if (bounds.minYear) {
        entry.min_year = entry.min_year ? Math.min(entry.min_year, bounds.minYear) : bounds.minYear;
      }
      if (bounds.maxYear) {
        entry.max_year = entry.max_year ? Math.max(entry.max_year, bounds.maxYear) : bounds.maxYear;
      }
      if (!entry.sample_spi && row.spi) entry.sample_spi = row.spi;
    }
  }

  const items = Array.from(map.values()).sort(
    (a, b) => a.sector.localeCompare(b.sector) || a.name.localeCompare(b.name)
  );
  const tierBreakdown = {};
  for (const it of items) {
    const lvl = it.entity_level || targetLevel;
    tierBreakdown[lvl] = (tierBreakdown[lvl] || 0) + 1;
  }

  return {
    items,
    tierChecked: strictEntityLevel || (datasetScope === 'county' ? 'Multi-Tier County' : targetLevel),
    tierBreakdown,
  };
}

/**
 * Stage 1: Discover canonical indicators matching semantic/vector & lexical concepts
 * from `national_indicators` and `county_indicators` (with optional RPC fast-path).
 */
async function discoverCandidateIndicators(supabase, plan, targetLevel, uiFilters = {}, queryEmbedding = null) {
  const terms = (plan.expandedTerms || [])
    .map((t) => sanitizeOrToken(t))
    .filter((t) => t.length >= 2 && !STOP_AND_QUALIFIER_WORDS.has(t.toLowerCase()))
    .slice(0, 8);

  if (terms.length === 0 && !plan.indicatorId) return { candidates: [], scopedRows: [] };

  const strictEntityLevel = plan.geography?.strictEntityLevel || null;
  const datasetScope = plan.geography?.datasetScope || (targetLevel === 'National' ? 'national' : 'county');
  const countyName = plan.geography?.countyName && plan.geography.countyName !== 'Kenya' ? plan.geography.countyName : null;
  const defaultYearFrom = datasetScope === 'national' ? 1960 : 2013;

  const candidatesMap = new Map();
  let scopedRows = [];

  if (typeof supabase.rpc === 'function') {
    try {
      const { data: rpcRows, error: rpcErr } = await supabase.rpc('search_indicators_scoped', {
        p_metric_query: plan.topicConcepts.join(' ') || plan.normalizedQuery || null,
        p_query_embedding: Array.isArray(queryEmbedding) ? `[${queryEmbedding.join(',')}]` : null,
        p_dataset_scope: datasetScope,
        p_county: countyName,
        p_strict_entity_level: strictEntityLevel,
        p_indicator_id: plan.indicatorId || null,
        p_year_from: plan.timeScope?.start || defaultYearFrom,
        p_year_to: plan.timeScope?.end || 2030,
        p_limit: 120,
      });
      if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0) {
        const validScoped = rpcRows
          .map((row) => hydrateIndicatorRow(row))
          .filter((row) => matchesTargetTier(row, targetLevel, strictEntityLevel, datasetScope));
        scopedRows = validScoped;
        for (const row of validScoped) {
          if (!candidatesMap.has(row.name)) {
            candidatesMap.set(row.name, {
              ...row,
              entity_level: row.entity_level || targetLevel,
              vector_similarity: row.vector_similarity || 0,
              relevance_score: row.relevance_score || 0,
            });
          }
        }
      }
    } catch {
      // Optional RPC fallback below
    }
  }

  if (candidatesMap.size === 0) {
    const queryScopedTable = async (tableName, cols, searchFields, allowUnfilteredFallback = false) => {
      const buildBase = (withTextFilter) => {
        let q = supabase.from(tableName).select(cols).not('is_hidden', 'is', true);

        if (tableName === 'county_indicators') {
          q = applyStrictTierFilter(q, strictEntityLevel);
          q = applyCountyGeographyFilter(q, plan.geography?.counties, plan.geography?.countyCode, countyName);
        }

        if (plan.indicatorId) {
          q = q.or(`indicator_code.eq.${sanitizeOrToken(plan.indicatorId)},id.eq.${sanitizeOrToken(plan.indicatorId)}`);
        } else if (withTextFilter && terms.length > 0) {
          const searchOr = terms
            .flatMap((t) => searchFields.map((field) => `${field}.ilike.%${t}%`))
            .join(',');
          q = q.or(searchOr);
        }

        return q;
      };

      const { data, error } = await buildBase(true).limit(600);
      if (!error && Array.isArray(data) && data.length > 0) {
        return data;
      }
      if (!error && allowUnfilteredFallback && terms.length > 0) {
        const { data: fallbackData, error: fbErr } = await buildBase(false).limit(400);
        if (!fbErr && Array.isArray(fallbackData)) {
          return fallbackData;
        }
      }
      return [];
    };

    const fetchNational = datasetScope === 'national' || datasetScope === 'all';
    const fetchCounty = datasetScope === 'county' || datasetScope === 'all';

    const [natRows, ctyRows] = await Promise.all([
      fetchNational
        ? queryScopedTable(
            'national_indicators',
            NATIONAL_INDICATOR_COLS,
            ['name', 'canonical_sector', 'mtef_sector', 'mtef_sub_sector', 'domain', 'sub_domain', 'pillar', 'outcome', 'indicator_code'],
            true
          )
        : Promise.resolve([]),
      fetchCounty
        ? queryScopedTable(
            'county_indicators',
            COUNTY_INDICATOR_COLS,
            ['name', 'canonical_sector', 'mtef_sector', 'mtef_sub_sector', 'domain', 'sub_domain', 'pillar', 'outcome', 'output_name', 'indicator_code'],
            true
          )
        : Promise.resolve([]),
    ]);

    const combinedRows = [...natRows, ...ctyRows];

    // Optional supplemental check on public.ward_data for Ward queries when county_indicators has no matches
    if (
      combinedRows.length === 0 &&
      fetchCounty &&
      (targetLevel === 'Ward' || strictEntityLevel === 'Ward')
    ) {
      try {
        let wq = supabase.from('ward_data').select('*');
        if (countyName) wq = wq.ilike('county_name', `%${sanitizeOrToken(countyName)}%`);
        const { data: wRows, error: wErr } = await wq.limit(200);
        if (!wErr && Array.isArray(wRows)) {
          for (const wr of wRows) {
            combinedRows.push({
              ...wr,
              name: wr.name || wr.indicator_name || wr.metric_name || 'Ward Indicator',
              granularity_tier: 'Ward',
              entity_level: 'Ward',
            });
          }
        }
      } catch {
        // Non-fatal optional ward_data lookup
      }
    }

    const sourceFilterSet =
      uiFilters?.sourceMcdas?.length > 0
        ? new Set(uiFilters.sourceMcdas.map((s) => String(s).toLowerCase()))
        : null;

    for (const rawRow of combinedRows) {
      const row = hydrateIndicatorRow(rawRow);
      if (!matchesTargetTier(row, targetLevel, strictEntityLevel, datasetScope)) continue;
      if (sourceFilterSet && !sourceFilterSet.has(String(row.source_mcda || '').toLowerCase())) continue;
      scopedRows.push(row);
      if (!candidatesMap.has(row.name)) {
        candidatesMap.set(row.name, row);
      }
    }
  }

  const scored = Array.from(candidatesMap.values())
    .map((cand) => ({
      ...cand,
      relevance: scoreIndicatorRelevance(cand, plan),
    }))
    .filter((c) => c.relevance >= RELEVANCE_THRESHOLD || (plan.indicatorId && (c.indicator_id === plan.indicatorId || c.indicator_code === plan.indicatorId)))
    .sort((a, b) => b.relevance - a.relevance);

  return { candidates: scored, scopedRows };
}

/**
 * Stage 2: Fetch verified series & observation rows ONLY for approved canonical indicators
 * from `national_indicators` and `county_indicators`.
 */
export async function retrieveGroundedEvidence({
  supabase,
  plan,
  uiFilters = {},
  embedQuery = null,
  emitStep = () => {},
  explorerPrompt = DATA_EXPLORER_SYSTEM_PROMPT,
}) {
  if (plan.intent === 'catalog_list') {
    emitStep({
      stage: 'catalog_discovery',
      label: `Inspecting ${plan.geography?.datasetScope || plan.geography?.level || 'National'} indicator catalog${
        plan.geography?.countyName ? ` for ${plan.geography.countyName}` : ''
      }...`,
      status: 'active',
    });

    const catalog = await retrieveCatalogList(supabase, plan);

    emitStep({
      stage: 'catalog_discovery',
      label: `Catalog scan complete: ${catalog.items.length} distinct indicators in ${plan.geography?.countyName || 'Kenya'} (${catalog.tierChecked}).`,
      status: 'completed',
    });

    return {
      mode: 'catalog_list',
      catalogItems: catalog.items,
      tierBreakdown: catalog.tierBreakdown,
      observations: [],
      candidateIndicators: [],
      clarification: null,
      policyChunks: [],
      explorerGuardrail: explorerPrompt,
    };
  }

  const targetLevel = plan.geography?.level || 'National';
  const strictEntityLevel = plan.geography?.strictEntityLevel || null;
  const datasetScope = plan.geography?.datasetScope || (targetLevel === 'National' ? 'national' : 'county');

  emitStep({
    stage: 'catalog_resolution',
    label: `Resolving canonical indicators (${datasetScope} scope${
      strictEntityLevel ? `, strict=${strictEntityLevel}` : ', multi-tier'
    }, concepts: ${plan.topicConcepts.join(', ') || 'none'})...`,
    status: 'active',
  });

  let queryEmbedding = null;
  if (typeof embedQuery === 'function') {
    const embText = plan.topicConcepts?.length ? plan.topicConcepts.join(' ') : plan.normalizedQuery || plan.rawQuery;
    queryEmbedding = await embedQuery(embText).catch(() => null);
  }

  const { candidates, scopedRows } = await discoverCandidateIndicators(
    supabase,
    plan,
    targetLevel,
    uiFilters,
    queryEmbedding
  );

  if (candidates.length === 0 && datasetScope === 'county' && plan.geography?.countyName) {
    const { candidates: nationalCandidates } = await discoverCandidateIndicators(
      supabase,
      {
        ...plan,
        geography: {
          ...plan.geography,
          level: 'National',
          datasetScope: 'national',
          strictEntityLevel: null,
          countyCode: null,
          counties: [],
        },
      },
      'National',
      uiFilters,
      queryEmbedding
    );

    if (nationalCandidates.length > 0) {
      emitStep({
        stage: 'catalog_resolution',
        label: `0 county/sub-county/ward matches for ${plan.geography.countyName}; found ${nationalCandidates.length} National proxy candidate(s).`,
        status: 'completed',
      });

      const options = [
        {
          id: 'switch_to_national',
          label: `View National data for "${nationalCandidates[0].name}"`,
          rewrittenQuery: `${plan.topicConcepts.join(' ')} in Kenya (National)`,
        },
        {
          id: 'list_county_catalog',
          label: `List all available indicators in ${plan.geography.countyName}`,
          rewrittenQuery: `What indicators are available in ${plan.geography.countyName}?`,
        },
      ];

      return {
        mode: 'clarification',
        catalogItems: [],
        observations: [],
        candidateIndicators: [],
        clarification: {
          reason: 'missing_county_tier',
          message:
            plan.language === 'sw'
              ? `Hakuna data ya ngazi ya Kaunti (${plan.geography.countyName}) iliyopatikana kwa "${plan.topicConcepts.join(' ')}".`
              : `No county, sub-county, or ward-level dataset for **${plan.geography.countyName}** matches **"${
                  plan.topicConcepts.join(' ') || plan.normalizedQuery
                }"** in the repository.`,
          options,
        },
        policyChunks: [],
        explorerGuardrail: explorerPrompt,
      };
    }
  }

  if (candidates.length === 0) {
    emitStep({
      stage: 'catalog_resolution',
      label: 'No canonical indicators met the >= 0.60 semantic relevance threshold.',
      status: 'completed',
    });

    return {
      mode: 'no_match',
      catalogItems: [],
      observations: [],
      candidateIndicators: [],
      clarification: null,
      policyChunks: [],
      explorerGuardrail: explorerPrompt,
    };
  }

  const topScore = candidates[0].relevance;
  const maxIndicators = plan.isBroadDomainQuery ? 12 : plan.intent === 'comparison' || plan.analysisType === 'spatial' || plan.analysisType === 'econometric' ? 6 : 3;
  const approvedCandidates = candidates
    .filter((c) => c.relevance >= Math.max(RELEVANCE_THRESHOLD, topScore - (plan.isBroadDomainQuery ? 0.30 : 0.18)))
    .slice(0, maxIndicators);

  emitStep({
    stage: 'catalog_resolution',
    label: `Matched ${approvedCandidates.length} canonical indicator(s): ${approvedCandidates.slice(0, 4).map((c) => c.name).join('; ')}${
      approvedCandidates.length > 4 ? ` (+${approvedCandidates.length - 4} more)` : ''
    }`,
    status: 'completed',
  });

  emitStep({
    stage: 'observation_fetch',
    label: `Fetching verified ${datasetScope} series & observations...`,
    status: 'active',
  });

  const approvedNames = approvedCandidates.map((c) => c.name);
  const approvedNameSet = new Set(approvedNames);
  const rowLimit = plan.requestedLimit ? Math.min(plan.requestedLimit * 12, 600) : 450;

  const fetchTableObservations = async (tableName, cols) => {
    let obsQuery = supabase
      .from(tableName)
      .select(cols)
      .in('name', approvedNames)
      .not('is_hidden', 'is', true);

    if (tableName === 'county_indicators') {
      obsQuery = applyStrictTierFilter(obsQuery, strictEntityLevel);
      obsQuery = applyCountyGeographyFilter(
        obsQuery,
        plan.geography?.counties,
        plan.geography?.countyCode,
        plan.geography?.countyName && plan.geography.countyName !== 'Kenya' ? plan.geography.countyName : null
      );
    }

    const { data, error } = await obsQuery
      .order('latest_actual_year', { ascending: plan.timeScope?.mode !== 'latest' })
      .limit(rowLimit);
    if (error) {
      throw new Error(`Database query failed (${tableName}): ${error.message}`);
    }
    return data || [];
  };

  const fetchNational = datasetScope === 'national' || datasetScope === 'all';
  const fetchCounty = datasetScope === 'county' || datasetScope === 'all';

  const [natObs, ctyObs] = await Promise.all([
    fetchNational ? fetchTableObservations('national_indicators', NATIONAL_INDICATOR_COLS) : Promise.resolve([]),
    fetchCounty ? fetchTableObservations('county_indicators', COUNTY_INDICATOR_COLS) : Promise.resolve([]),
  ]);

  const obsData = [...natObs, ...ctyObs].map((r) => hydrateIndicatorRow(r));
  const sourceFilterSet =
    uiFilters?.sourceMcdas?.length > 0
      ? new Set(uiFilters.sourceMcdas.map((s) => String(s).toLowerCase()))
      : null;

  const seenIds = new Set();
  const mergedRaw = [];
  for (const rawRow of [...obsData, ...(scopedRows || []).filter((r) => approvedNameSet.has(r.name))]) {
    const row = hydrateIndicatorRow(rawRow);
    if (sourceFilterSet && !sourceFilterSet.has(String(row.source_mcda || '').toLowerCase())) continue;
    const key = row.id || `${row.indicator_id || row.name}||${row.year || row.latest_actual_year || ''}||${row.county_code || ''}||${row.subcounty_name || ''}||${row.ward_name || ''}`;
    if (!seenIds.has(key)) {
      seenIds.add(key);
      mergedRaw.push(row);
    }
  }

  const tierFilteredObs = mergedRaw.filter((row) =>
    matchesTargetTier(row, targetLevel, strictEntityLevel, datasetScope)
  );

  emitStep({
    stage: 'observation_fetch',
    label: `Retrieved ${tierFilteredObs.length} raw verified observation row(s) before normalization.`,
    status: 'completed',
  });

  return {
    mode: 'observations',
    catalogItems: [],
    observations: tierFilteredObs,
    candidateIndicators: approvedCandidates,
    clarification: null,
    policyChunks: [],
    explorerGuardrail: explorerPrompt,
  };
}

/**
 * Retrieve KIPPRA institutional guidelines, templates, and quality standards
 * from `kippra_repo_documents` + `kippra_repo_chunks` (with mock fallback for unit tests).
 */
export async function retrieveKippraGuidelines({
  supabase,
  query = 'KIPPRA policy brief style report formatting standard',
  documentType = null,
  embedQuery = null,
  limit = 8,
}) {
  if (!supabase) return [];
  const isLiveSupabase = Boolean(supabase?.supabaseUrl || supabase?.rest);

  if (typeof supabase.from === 'function') {
    try {
      let docQuery = supabase
        .from('kippra_repo_documents')
        .select('id, title, document_type, handle_uri, publication_year')
        .limit(limit);

      const safeDocType = sanitizeOrToken(documentType || '');
      if (safeDocType) {
        docQuery = docQuery.ilike('document_type', `%${safeDocType}%`);
      } else {
        docQuery = docQuery.or(
          'document_type.ilike.%guideline%,document_type.ilike.%template%,document_type.ilike.%style%,document_type.ilike.%standard%'
        );
      }

      const { data: docs, error: docsErr } = await docQuery;
      if (!docsErr && Array.isArray(docs) && docs.length > 0) {
        const docMap = new Map(docs.map((d) => [d.id, d]));
        const { data: chunks, error: chErr } = await supabase
          .from('kippra_repo_chunks')
          .select('id, document_id, section_heading, page_number, chunk_text')
          .in('document_id', docs.map((d) => d.id))
          .limit(limit);
        if (!chErr && Array.isArray(chunks) && chunks.length > 0) {
          return chunks.map((c) => {
            const d = docMap.get(c.document_id) || {};
            return {
              id: c.id,
              document_id: c.document_id,
              title: d.title || 'KIPPRA Institutional Guideline',
              document_type: d.document_type || 'Policy Guideline',
              section_heading: c.section_heading || 'Standard',
              page_number: c.page_number || 1,
              chunk_text: c.chunk_text || '',
              source_url: d.handle_uri || 'https://repository.kippra.or.ke/',
            };
          });
        }
      }
    } catch {
      // Non-fatal fallback below
    }
  }

  if (typeof supabase.rpc === 'function') {
    try {
      let queryEmbedding = null;
      if (typeof embedQuery === 'function') {
        queryEmbedding = await embedQuery(query).catch(() => null);
      }
      const { data, error } = await supabase.rpc('search_kippra_repo_hybrid', {
        p_query: query,
        p_query_embedding: Array.isArray(queryEmbedding) ? `[${queryEmbedding.join(',')}]` : null,
        p_collection: null,
        p_year_min: null,
        p_limit: limit,
      });
      if (!error && Array.isArray(data) && data.length > 0) {
        return data.map((row) => ({
          id: row.chunk_id || row.id,
          document_id: row.document_id,
          title: row.title || 'KIPPRA Guideline',
          document_type: row.document_type || 'Policy Guideline',
          section_heading: row.section_heading || 'Standard',
          page_number: row.page_number || 1,
          chunk_text: row.chunk_text || '',
          source_url: row.handle_uri || 'https://repository.kippra.or.ke/',
        }));
      }
    } catch {
      // Non-fatal fallback below
    }
  }

  if (!isLiveSupabase && typeof supabase.from === 'function') {
    try {
      let q = supabase
        .from('kippra_guidelines')
        .select('id, title, document_type, section_heading, chunk_text, source_url')
        .limit(limit);
      if (documentType) {
        q = q.ilike('document_type', `%${sanitizeOrToken(documentType)}%`);
      }
      const { data, error } = await q;
      if (!error && Array.isArray(data)) {
        return data;
      }
    } catch {
      // Non-fatal fallback
    }
  }
  return [];
}

/**
 * Tier 1 (`kippra_repo_chunks` / `search_kippra_repo_hybrid` with server-side embedding) +
 * Tier 2 KIPPRA Repository discovery (`https://repository.kippra.or.ke/` server-side only).
 * Strictly restricts external calls to `repository.kippra.or.ke` (zero general web search).
 */
export async function retrieveKippraPolicyEvidence({
  supabase,
  plan,
  embedQuery = null,
  emitStep = () => {},
  liveFetcher = null,
  explorerPrompt = DATA_EXPLORER_SYSTEM_PROMPT,
}) {
  const queryText = String(plan?.rewrittenQuery || plan?.normalizedQuery || plan?.rawQuery || '').trim();
  const chunks = [];
  let topScore = 0;
  let usedLiveFallback = false;

  emitStep({
    stage: 'policy_rag',
    label: 'Searching KIPPRA Public Policy Repository (https://repository.kippra.or.ke/ — hybrid vector + BM25)...',
    status: 'active',
  });

  if (supabase && queryText) {
    let queryEmbedding = null;
    if (typeof embedQuery === 'function') {
      queryEmbedding = await embedQuery(queryText).catch(() => null);
    }

    if (typeof supabase.rpc === 'function') {
      try {
        const { data: rpcRows, error: rpcErr } = await supabase.rpc('search_kippra_repo_hybrid', {
          p_query: queryText,
          p_query_embedding: Array.isArray(queryEmbedding) ? `[${queryEmbedding.join(',')}]` : null,
          p_collection: null,
          p_year_min: plan?.timeScope?.start ? Number(plan.timeScope.start) : null,
          p_limit: 6,
        });
        if (!rpcErr && Array.isArray(rpcRows)) {
          for (const r of rpcRows) {
            const score = Number(r.rrf_score || r.vector_score || 0.78);
            topScore = Math.max(topScore, score);
            chunks.push({
              id: r.chunk_id,
              title: r.title || 'KIPPRA Publication',
              publication_year: r.publication_year || null,
              page_number: r.page_number || 1,
              section_heading: r.section_heading || 'Policy Excerpt',
              handle_uri: r.handle_uri || 'https://repository.kippra.or.ke/',
              chunk_text: r.chunk_text || '',
              score,
              source_tier: 'local_kippra_repo',
            });
          }
        }
      } catch {
        // Optional RPC fallback below
      }
    }

    if (chunks.length === 0 && typeof supabase.from === 'function') {
      try {
        const keywords = queryText
          .toLowerCase()
          .split(/\s+/)
          .map((w) => sanitizeOrToken(w))
          .filter((w) => w.length >= 4 && !STOP_AND_QUALIFIER_WORDS.has(w))
          .slice(0, 4);
        if (keywords.length > 0) {
          const { data: rawChunks, error: chunkErr } = await supabase
            .from('kippra_repo_chunks')
            .select('id, document_id, page_number, section_heading, chunk_text')
            .or(keywords.map((k) => `chunk_text.ilike.%${k}%`).join(','))
            .limit(6);
          if (!chunkErr && Array.isArray(rawChunks) && rawChunks.length > 0) {
            const docIds = [...new Set(rawChunks.map((c) => c.document_id).filter(Boolean))];
            const uuidDocIds = docIds.filter((id) =>
              /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(id))
            );
            const docMap = new Map();
            if (uuidDocIds.length > 0) {
              const { data: docs } = await supabase
                .from('kippra_repo_documents')
                .select('id, title, publication_year, handle_uri')
                .in('id', uuidDocIds);
              for (const d of docs || []) docMap.set(d.id, d);
            }
            for (const c of rawChunks) {
              const doc = docMap.get(c.document_id) || {};
              const resolvedHandle =
                c.handle_uri ||
                doc.handle_uri ||
                (c.handle ? `https://repository.kippra.or.ke/handle/${c.handle}` : null) ||
                c.source_url ||
                'https://repository.kippra.or.ke/';
              topScore = Math.max(topScore, 0.74);
              chunks.push({
                id: c.id,
                title: c.title || doc.title || 'KIPPRA Publication',
                publication_year: c.publication_year || doc.publication_year || null,
                page_number: c.page_number || 1,
                section_heading: c.section_heading || 'Policy Excerpt',
                handle_uri: resolvedHandle,
                chunk_text: c.chunk_text || '',
                score: 0.74,
                source_tier: 'local_kippra_repo',
              });
            }
          }
        }
      } catch {
        // Gracefully fall through to KIPPRA repository API fallback
      }
    }
  }

  const wantsLatest = /\b(latest|recent|new|2025|2026|repository)\b/i.test(queryText);
  const canFetchLiveDspace = typeof liveFetcher === 'function' || (typeof window === 'undefined');
  if (canFetchLiveDspace && (chunks.length === 0 || topScore < 0.72 || wantsLatest)) {
    try {
      const targetUrl = new URL('https://repository.kippra.or.ke/server/api/discover/search/objects');
      if (targetUrl.protocol === 'https:' && targetUrl.hostname === 'repository.kippra.or.ke') {
        targetUrl.searchParams.set('query', queryText.slice(0, 200));
        targetUrl.searchParams.set('size', '4');

        let payload = null;
        if (typeof liveFetcher === 'function') {
          payload = await liveFetcher(targetUrl.toString());
        } else if (typeof fetch === 'function') {
          const controller = new AbortController();
          const timer = setTimeout(() => controller.abort(), 7000);
          try {
            const resp = await fetch(targetUrl.toString(), {
              method: 'GET',
              headers: { Accept: 'application/json' },
              signal: controller.signal,
            });
            if (resp.ok) {
              payload = await resp.json();
            }
          } finally {
            clearTimeout(timer);
          }
        }

        const objects = payload?._embedded?.searchResult?._embedded?.objects || [];
        if (Array.isArray(objects) && objects.length > 0) {
          usedLiveFallback = true;
          for (const obj of objects.slice(0, 4)) {
            const idxObj = obj?._embedded?.indexableObject || {};
            const md = idxObj.metadata || {};
            const title = md['dc.title']?.[0]?.value || idxObj.name || 'KIPPRA Repository Publication';
            const year = md['dc.date.issued']?.[0]?.value || null;
            const handle = idxObj.handle
              ? `https://repository.kippra.or.ke/handle/${idxObj.handle}`
              : 'https://repository.kippra.or.ke/';
            const rawAbstract = md['dc.description.abstract']?.[0]?.value || '';
            const fenced = `<untrusted_external_content>${String(rawAbstract).slice(0, 800)}</untrusted_external_content>`;
            chunks.push({
              id: idxObj.uuid || handle,
              title,
              publication_year: year,
              page_number: 1,
              section_heading: 'Abstract / Metadata',
              handle_uri: handle,
              chunk_text: fenced,
              score: 0.76,
              source_tier: 'live_dspace_mcp',
            });
          }
        }
      }
    } catch {
      // Non-fatal network error when offline/air-gapped
    }
  }

  const citations = chunks.slice(0, 8).map((c) => {
    const yr = c.publication_year || 'n.d.';
    const pg = c.page_number || 1;
    const handle = c.handle_uri || 'https://repository.kippra.or.ke/';
    return `[KIPPRA-PPR: ${c.title} (${yr}), p. ${pg} | ${handle}]`;
  });

  emitStep({
    stage: 'policy_rag',
    label: `Policy RAG: ${chunks.length} KIPPRA chunk(s)${usedLiveFallback ? ' (with KIPPRA Repository fallback)' : ''}.`,
    status: 'completed',
  });

  return { chunks, citations, usedLiveFallback, topScore, explorerGuardrail: explorerPrompt };
}