/**
 * ============================================================================
 * KEDIS Alpha Economist Agent — Stage 2: Progressive Grounded Retriever & Repository Cascade
 * Architecture: Progressive Multi-Stage Retrieval (Database + KIPPRA Repo Only)
 * ============================================================================
 * Enforces:
 *   1. Direct Schema Querying against `public.national_indicators` & `public.county_indicators`.
 *   2. Progressive multi-stage retrieval cascade (exact -> MTEF crosswalk -> trigram similarity -> KIPPRA repo chunks).
 *   3. Strict zero open-web search invariant.
 * ============================================================================
 */

import { CONCEPT_SYNONYMS, RELEVANCE_THRESHOLD, STOP_AND_QUALIFIER_WORDS } from './constants.js';
import { DATA_EXPLORER_SYSTEM_PROMPT } from './systemPrompts.js';
import {
  hydrateIndicatorRow,
  normalizeGranularityToEntityLevel,
  parseSeriesJsonMap,
} from './normalizer.js';
import { isComparableByUnit } from './mathEngine.js';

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

function buildCountyNamePatterns(rawName = '') {
  const clean = String(rawName || '').trim();
  if (!clean) return [];
  const patterns = new Set();
  const spaced = clean
    .replace(/[/'_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/[^a-zA-Z0-9\s]/g, '')
    .trim();
  if (spaced) patterns.add(spaced);
  if (/[/'_-]/.test(clean)) {
    const wildcard = clean
      .replace(/[/'_-]+/g, '%')
      .replace(/[^a-zA-Z0-9%\s]/g, '')
      .replace(/\s+/g, '%')
      .trim();
    if (wildcard) patterns.add(wildcard);
  }
  const stripped = sanitizeOrToken(clean);
  if (stripped && stripped !== spaced) patterns.add(stripped);
  return Array.from(patterns);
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
    if (safeCode) clauses.push(`county_code.eq.${safeCode}`);
    for (const pat of buildCountyNamePatterns(c?.name || '')) {
      clauses.push(`county_name_canonical.ilike.%${pat}%`);
      clauses.push(`county_name_raw.ilike.%${pat}%`);
    }
  }
  return clauses.length > 0 ? q.or(Array.from(new Set(clauses)).join(',')) : q;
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

function computeDiceSimilarity(a = '', b = '') {
  const s1 = String(a || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const s2 = String(b || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!s1 || !s2) return 0;
  if (s1 === s2) return 1;
  if (s1.length < 3 || s2.length < 3) return 0;
  const bigrams1 = new Map();
  for (let i = 0; i < s1.length - 1; i += 1) {
    const bg = s1.slice(i, i + 2);
    bigrams1.set(bg, (bigrams1.get(bg) || 0) + 1);
  }
  let matches = 0;
  for (let i = 0; i < s2.length - 1; i += 1) {
    const bg = s2.slice(i, i + 2);
    const count = bigrams1.get(bg) || 0;
    if (count > 0) {
      matches += 1;
      bigrams1.set(bg, count - 1);
    }
  }
  return (2 * matches) / (s1.length + s2.length - 2);
}

const SUBJECT_QUALIFIER_NOUNS = new Set([
  'coverage', 'level', 'levels', 'amount', 'status', 'index', 'share', 'proportion',
  'ratio', 'score', 'count', 'volume', 'real', 'nominal', 'annual', 'monthly', 'overall',
  'general', 'total', 'average', 'mean', 'median',
]);

function stemConceptRoot(word = '') {
  const w = String(word || '').toLowerCase().trim();
  if (w.length < 6) return w;
  return w.replace(/(?:ization|isation|ation|ment|ness|ities|ity|ing|ers|ies|ed|es|s)$/, '');
}

function matchesConceptText(term, nameLower, sectorLower, pillarLower, descLower) {
  const t = String(term || '').toLowerCase().trim();
  if (!t) return { matched: false, weight: 0 };
  const escaped = t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRegex = new RegExp(`\\b${escaped}`, 'i');
  if (wordRegex.test(nameLower)) return { matched: true, weight: 1.0 };
  if (sectorLower.includes(t) || pillarLower.includes(t)) return { matched: true, weight: 0.9 };
  if (descLower.includes(t)) return { matched: true, weight: 0.78 };

  const root = stemConceptRoot(t);
  if (root && root.length >= 5 && root !== t) {
    const rootEscaped = root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rootRegex = new RegExp(`\\b${rootEscaped}`, 'i');
    if (rootRegex.test(nameLower)) return { matched: true, weight: 0.96 };
    if (sectorLower.includes(root) || descLower.includes(root)) return { matched: true, weight: 0.8 };
  }
  return { matched: false, weight: 0 };
}

/**
 * Score how well an indicator name/sector/pillar/description matches compiled topic concepts
 * (also blends pgvector similarity, exact SPI/ID boosts, quoted-phrase matching,
 *  and Subject Integrity checks). Returns [0..1].
 */
export function scoreIndicatorRelevance(candidate, plan) {
  const nameLower = String(candidate.name || candidate.indicator_name || '').toLowerCase();
  const codeLower = String(candidate.indicator_code || candidate.indicator_id || '').toLowerCase();
  const spiLower = String(candidate.spi || '').toLowerCase();

  if (
    plan.indicatorId &&
    (codeLower === String(plan.indicatorId).toLowerCase() ||
      spiLower === String(plan.indicatorId).toLowerCase() ||
      String(candidate.id || '').toLowerCase() === String(plan.indicatorId).toLowerCase())
  ) {
    return 1.0;
  }

  if (
    Array.isArray(plan.lockedIndicatorNames) &&
    plan.lockedIndicatorNames.some((n) => String(n || '').toLowerCase() === nameLower)
  ) {
    return 1.0;
  }

  if (Array.isArray(plan.quotedPhrases) && plan.quotedPhrases.length > 0) {
    for (const qp of plan.quotedPhrases) {
      const qLower = String(qp || '').trim().toLowerCase();
      if (!qLower) continue;
      if (nameLower === qLower) return 1.0;
      if (nameLower.includes(qLower)) return 0.98;
    }
  }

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
  const trigramSimRpc = Number(candidate.trigram_score || 0);

  if (concepts.length === 0) {
    return Math.min(1, Math.max(vecSim, rpcRel, trigramSimRpc));
  }

  let conceptHits = 0;
  let exactPhraseBonus = 0;
  const substantiveConcepts = concepts.filter((c) => !SUBJECT_QUALIFIER_NOUNS.has(c.toLowerCase()));
  const checkConcepts = substantiveConcepts.length > 0 ? substantiveConcepts : concepts;
  let substantiveCoveredCount = 0;

  const sectorTokensLower = new Set(
    (plan.candidateSectors || [])
      .concat(plan.sectorFilter ? [plan.sectorFilter] : [])
      .map((s) => String(s || '').toLowerCase().trim())
      .filter(Boolean)
  );
  const candidateMatchesPlannedSector =
    sectorTokensLower.size > 0 &&
    Array.from(sectorTokensLower).some(
      (sec) => sec.length >= 4 && (sectorLower.includes(sec) || sec.includes(String(candidate.canonical_sector || candidate.sector || '').toLowerCase()))
    );

  for (const concept of concepts) {
    const hit = matchesConceptText(concept, nameLower, sectorLower, pillarLower, descLower);
    if (hit.matched) {
      conceptHits += hit.weight;
      if (checkConcepts.includes(concept)) substantiveCoveredCount += 1;
    } else if (checkConcepts.includes(concept) && expanded.length > 0) {
      // Substantive concept can be satisfied by an explicit domain/crosswalk synonym match (e.g. inflation -> cpi)
      const hasSynonymSupport = expanded.some(
        (term) =>
          term !== concept &&
          term.length >= 3 &&
          matchesConceptText(term, nameLower, sectorLower, pillarLower, descLower).matched
      );
      if (hasSynonymSupport && (checkConcepts.length === 1 || candidate._stageSource === 'crosswalk_sector_catalog')) {
        substantiveCoveredCount += 1;
      }
    }
  }

  let synonymHits = 0;
  for (const term of expanded) {
    if (term.length < 3) continue;
    const hit = matchesConceptText(term, nameLower, sectorLower, pillarLower, descLower);
    if (hit.matched) synonymHits += 1;
  }

  const joinedConcepts = concepts.join(' ');
  const diceSim = computeDiceSimilarity(joinedConcepts, nameLower);
  if (joinedConcepts.length >= 4 && (nameLower.includes(joinedConcepts) || sectorLower.includes(joinedConcepts))) {
    exactPhraseBonus = 0.25;
  } else if (diceSim >= 0.72) {
    exactPhraseBonus = 0.2;
  }

  const primaryCoverage = conceptHits / concepts.length;
  const substantiveCoverage = substantiveCoveredCount / checkConcepts.length;
  const synonymCoverage = synonymHits > 0 ? Math.min(0.88, 0.62 + synonymHits * 0.12) : 0;
  const sectorBoost = candidateMatchesPlannedSector && (synonymHits > 0 || vecSim >= 0.65 || candidate._stageSource === 'crosswalk_sector_catalog') ? 0.68 : 0;
  const diceTieBreaker = primaryCoverage > 0 || synonymHits > 0 ? diceSim * 0.08 : diceSim >= 0.72 ? diceSim * 0.9 : 0;

  let lexicalScore = Math.min(
    1,
    Number((Math.max(primaryCoverage * 0.9, synonymCoverage, sectorBoost) + exactPhraseBonus + diceTieBreaker).toFixed(3))
  );

  // Subject Integrity Gate: if multiple substantive domain concepts were asked (non-bivariate, non-broad)
  // and majority of core nouns are absent — or a distinctive unindexed domain noun (>=8 chars, e.g. "cryptocurrency")
  // has not even a 6-char prefix match AND no strong pgvector similarity — cap below RELEVANCE_THRESHOLD.
  const KNOWN_SYNONYM_WORDS = new Set(
    Object.entries(CONCEPT_SYNONYMS).flatMap(([k, vals]) => [k, ...vals.map((v) => v.toLowerCase())])
  );
  const crosswalkBridgedTerms = new Set(
    (plan.crosswalkVerifiedTerms || []).map((t) => String(t || '').toLowerCase()).filter(Boolean)
  );
  const fullTextLower = `${nameLower} ${sectorLower} ${pillarLower} ${descLower}`;
  const isCrosswalkBridged = Boolean(
    candidate._stageSource === 'crosswalk_sector_catalog' &&
    candidateMatchesPlannedSector &&
    (synonymHits > 0 || crosswalkBridgedTerms.size > 0)
  );
  const missingForeignAnchor =
    !plan.isBivariate &&
    !plan.isBroadDomainQuery &&
    !isCrosswalkBridged &&
    vecSim < 0.72 &&
    checkConcepts.length >= 2 &&
    checkConcepts.some((c) => {
      const lc = c.toLowerCase();
      if (lc.length < 8 || KNOWN_SYNONYM_WORDS.has(lc) || crosswalkBridgedTerms.has(lc)) return false;
      const hit = matchesConceptText(lc, nameLower, sectorLower, pillarLower, descLower);
      if (hit.matched) return false;
      const prefix6 = lc.slice(0, 6);
      return !fullTextLower.includes(prefix6);
    });

  const failsSubjectIntegrity =
    !plan.isBivariate &&
    !plan.isBroadDomainQuery &&
    vecSim < 0.72 &&
    checkConcepts.length >= 2 &&
    (substantiveCoverage < 0.5 || missingForeignAnchor);

  if (failsSubjectIntegrity) {
    lexicalScore = Math.min(lexicalScore, 0.45);
  }

  const bestSemanticSignal = Math.max(vecSim, rpcRel, trigramSimRpc >= 0.35 ? Math.min(0.88, 0.52 + trigramSimRpc * 0.5) : 0);
  const semanticThreshold = substantiveCoverage === 0 && !plan.isBroadDomainQuery && !candidateMatchesPlannedSector ? 0.72 : 0.55;
  const semanticBoost = bestSemanticSignal >= semanticThreshold ? Math.max(bestSemanticSignal * 0.94, bestSemanticSignal >= 0.72 ? 0.68 : 0) : 0;

  const finalScore = Math.min(1, Number(Math.max(lexicalScore, semanticBoost).toFixed(3)));
  return failsSubjectIntegrity ? Math.min(finalScore, 0.45) : finalScore;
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

async function runProgressiveRpc(supabase, {
  metricQuery,
  concepts,
  sector,
  queryEmbedding,
  datasetScope,
  countyName,
  strictEntityLevel,
  indicatorId,
  yearFrom,
  yearTo,
  preferLongitudinal = false,
  limit = 120,
}) {
  if (typeof supabase.rpc !== 'function') return [];
  const embStr = Array.isArray(queryEmbedding) ? `[${queryEmbedding.join(',')}]` : null;

  if (preferLongitudinal && !indicatorId) {
    try {
      const { data: panelRows, error: panelErr } = await supabase.rpc('search_sector_analytical_panel', {
        p_metric_query: metricQuery || null,
        p_concepts: Array.isArray(concepts) && concepts.length > 0 ? concepts : null,
        p_sector: sector || null,
        p_query_embedding: embStr,
        p_dataset_scope: datasetScope,
        p_county: countyName,
        p_strict_entity_level: strictEntityLevel,
        p_year_from: yearFrom,
        p_year_to: yearTo,
        p_prefer_longitudinal: true,
        p_limit: Math.max(limit, 160),
      });
      if (!panelErr && Array.isArray(panelRows) && panelRows.length > 0) {
        return panelRows;
      }
    } catch {
      // Migration 014 RPC optional — fall through cleanly to search_indicators_progressive
    }
  }

  try {
    const { data: progRows, error: progErr } = await supabase.rpc('search_indicators_progressive', {
      p_metric_query: metricQuery || null,
      p_concepts: Array.isArray(concepts) && concepts.length > 0 ? concepts : null,
      p_sector: sector || null,
      p_query_embedding: embStr,
      p_dataset_scope: datasetScope,
      p_county: countyName,
      p_strict_entity_level: strictEntityLevel,
      p_indicator_id: indicatorId || null,
      p_year_from: yearFrom,
      p_year_to: yearTo,
      p_limit: limit,
    });
    if (!progErr && Array.isArray(progRows) && progRows.length > 0) {
      return progRows;
    }
  } catch {
    // Progressive RPC optional — fall back to search_indicators_scoped below
  }

  try {
    const { data: rpcRows, error: rpcErr } = await supabase.rpc('search_indicators_scoped', {
      p_metric_query: metricQuery || null,
      p_query_embedding: embStr,
      p_dataset_scope: datasetScope,
      p_county: countyName,
      p_strict_entity_level: strictEntityLevel,
      p_indicator_id: indicatorId || null,
      p_year_from: yearFrom,
      p_year_to: yearTo,
      p_limit: limit,
    });
    if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0) {
      return rpcRows;
    }
  } catch {
    // Optional RPC fallback below
  }
  return [];
}

function scoreCandidateSet(candidatesMap, plan) {
  const lockedNameSet = new Set(
    (plan.lockedIndicatorNames || []).map((n) => String(n || '').toLowerCase()).filter(Boolean)
  );
  const bivariateConcepts = plan.isBivariate
    ? (plan.topicConcepts || []).filter((c) => !STOP_AND_QUALIFIER_WORDS.has(c) && !SUBJECT_QUALIFIER_NOUNS.has(c))
    : [];

  let scored = Array.from(candidatesMap.values())
    .map((cand) => {
      if (bivariateConcepts.length >= 2) {
        let bestConcept = null;
        let bestScore = 0;
        for (const bc of bivariateConcepts) {
          const singleScore = scoreIndicatorRelevance(cand, {
            ...plan,
            isBivariate: false,
            topicConcepts: [bc],
            expandedTerms: [bc],
          });
          if (singleScore > bestScore) {
            bestScore = singleScore;
            bestConcept = bc;
          }
        }
        return {
          ...cand,
          relevance: bestScore,
          _matchedBivariateConcept: bestConcept,
        };
      }
      return {
        ...cand,
        relevance: scoreIndicatorRelevance(cand, plan),
      };
    })
    .filter(
      (c) =>
        c.relevance >= RELEVANCE_THRESHOLD ||
        (plan.indicatorId && (c.indicator_id === plan.indicatorId || c.indicator_code === plan.indicatorId)) ||
        lockedNameSet.has(String(c.name || '').toLowerCase())
    )
    .sort((a, b) => b.relevance - a.relevance);

  if (lockedNameSet.size > 0) {
    const exactLocked = scored.filter((c) => lockedNameSet.has(String(c.name || '').toLowerCase()));
    if (exactLocked.length > 0) {
      scored = exactLocked;
    }
  }
  return scored;
}

/**
 * Progressive Multi-Stage Discovery:
 *   Stage 1: Exact / Locked / Quoted / `search_indicators_progressive` + Scoped Lexical
 *   Stage 2: `mtef_sector_crosswalk` + `metric_catalog` + MTEF Sector Widening
 *   Stage 3: Semantic Vector (`pgvector`) & Trigram Similarity Widening
 */
async function discoverCandidateIndicators(supabase, plan, targetLevel, uiFilters = {}, queryEmbedding = null) {
  const terms = (plan.expandedTerms || [])
    .map((t) => sanitizeOrToken(t))
    .filter((t) => t.length >= 2 && !STOP_AND_QUALIFIER_WORDS.has(t.toLowerCase()))
    .slice(0, 10);

  if (terms.length === 0 && !plan.indicatorId && !(plan.lockedIndicatorNames?.length > 0) && !plan.sectorFilter && !(plan.candidateSectors?.length > 0)) {
    return {
      candidates: [],
      scopedRows: [],
      retrievalMeta: { stagesExecuted: ['stage1_lexical'], matchedStage: null, availableSectors: [] },
    };
  }

  const strictEntityLevel = plan.geography?.strictEntityLevel || null;
  const datasetScope = plan.geography?.datasetScope || (targetLevel === 'National' ? 'national' : 'county');
  const countyName = plan.geography?.countyName && plan.geography.countyName !== 'Kenya' ? plan.geography.countyName : null;
  const defaultYearFrom = datasetScope === 'national' ? 1960 : 2013;
  const yearFrom = plan.timeScope?.start || defaultYearFrom;
  const yearTo = plan.timeScope?.end || 2030;
  const fetchNational = datasetScope === 'national' || datasetScope === 'all';
  const fetchCounty = datasetScope === 'county' || datasetScope === 'all';
  const sourceFilterSet =
    uiFilters?.sourceMcdas?.length > 0
      ? new Set(uiFilters.sourceMcdas.map((s) => String(s).toLowerCase()))
      : null;

  const candidatesMap = new Map();
  let scopedRows = [];
  const stagesExecuted = [];
  let matchedStage = null;

  const mergeRows = (rows, stageTag) => {
    for (const rawRow of rows || []) {
      const row = hydrateIndicatorRow(rawRow);
      if (!matchesTargetTier(row, targetLevel, strictEntityLevel, datasetScope)) continue;
      if (sourceFilterSet && !sourceFilterSet.has(String(row.source_mcda || '').toLowerCase())) continue;
      scopedRows.push(row);
      const existing = candidatesMap.get(row.name);
      const shouldUpgradeStage =
        stageTag === 'crosswalk_sector_catalog' ||
        stageTag === 'semantic_vector_trigram';
      if (!existing || shouldUpgradeStage || Number(row.vector_similarity || 0) > Number(existing.vector_similarity || 0)) {
        candidatesMap.set(row.name, {
          ...row,
          entity_level: row.entity_level || targetLevel,
          vector_similarity: Number(row.vector_similarity || existing?.vector_similarity || 0),
          trigram_score: Number(row.trigram_score || existing?.trigram_score || 0),
          relevance_score: Number(row.relevance_score || existing?.relevance_score || 0),
          _stageSource: shouldUpgradeStage ? stageTag : (existing?._stageSource || stageTag),
        });
      }
    }
  };

  const queryScopedTable = async (tableName, cols, searchFields, allowUnfilteredFallback = false, customTerms = null, customSectors = null) => {
    const activeTerms = customTerms ?? terms;
    const buildBase = (withFilter) => {
      let q = supabase.from(tableName).select(cols).not('is_hidden', 'is', true);

      if (tableName === 'county_indicators') {
        q = applyStrictTierFilter(q, strictEntityLevel);
        q = applyCountyGeographyFilter(q, plan.geography?.counties, plan.geography?.countyCode, countyName);
      }

      if (withFilter) {
        if (Array.isArray(plan.lockedIndicatorNames) && plan.lockedIndicatorNames.length > 0 && !customSectors) {
          q = q.in('name', plan.lockedIndicatorNames);
        } else if (plan.indicatorId && !customSectors) {
          q = q.or(`indicator_code.eq.${sanitizeOrToken(plan.indicatorId)},id.eq.${sanitizeOrToken(plan.indicatorId)}`);
        } else if (Array.isArray(customSectors) && customSectors.length > 0) {
          const secClauses = customSectors
            .map((s) => sanitizeOrToken(s))
            .filter((s) => s.length >= 3)
            .flatMap((s) => [
              `canonical_sector.ilike.%${s}%`,
              `mtef_sector.ilike.%${s}%`,
              `domain.ilike.%${s}%`,
            ]);
          if (secClauses.length > 0) q = q.or(secClauses.join(','));
        } else if (activeTerms.length > 0) {
          const searchOr = activeTerms
            .flatMap((t) => searchFields.map((field) => `${field}.ilike.%${t}%`))
            .join(',');
          q = q.or(searchOr);
        }
      }
      return q;
    };

    const { data, error } = await buildBase(true).limit(600);
    if (!error && Array.isArray(data) && data.length > 0) {
      return data;
    }
    if (!error && allowUnfilteredFallback) {
      const { data: fallbackData, error: fbErr } = await buildBase(false).limit(400);
      if (!fbErr && Array.isArray(fallbackData)) {
        return fallbackData;
      }
    }
    return [];
  };

  // ── STAGE 1: Exact, Locked, Quoted & Progressive/Analytical Panel RPC ───────────────────
  stagesExecuted.push('stage1_exact_lexical');
  const preferLongitudinalPanel =
    Boolean(plan.analyticalDepth && plan.analyticalDepth !== 'lookup') ||
    plan.isBroadDomainQuery ||
    plan.analysisType === 'econometric';
  const stage1RpcRows = await runProgressiveRpc(supabase, {
    metricQuery: plan.topicConcepts.join(' ') || plan.normalizedQuery || null,
    concepts: plan.topicConcepts,
    sector: plan.sectorFilter || plan.candidateSectors?.[0] || null,
    queryEmbedding,
    datasetScope,
    countyName,
    strictEntityLevel,
    indicatorId: plan.indicatorId || null,
    yearFrom,
    yearTo,
    preferLongitudinal: preferLongitudinalPanel,
    limit: preferLongitudinalPanel ? 160 : 120,
  });
  if (stage1RpcRows.length > 0) {
    mergeRows(stage1RpcRows, 'exact_lexical');
  }

  if (candidatesMap.size === 0) {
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
    mergeRows(combinedRows, 'exact_lexical');
  }

  let scored = scoreCandidateSet(candidatesMap, plan);
  if (scored.length > 0) matchedStage = 'stage1_exact_lexical';

  // ── STAGE 2: MTEF Crosswalk, Sector & Metric Catalog Widening ───────────────────────────
  if (scored.length === 0 && typeof supabase.from === 'function') {
    stagesExecuted.push('stage2_crosswalk_metric_catalog');
    const resolvedSectors = new Set(
      [plan.sectorFilter, ...(plan.candidateSectors || [])].filter(Boolean)
    );
    const catalogTerms = new Set();
    const crosswalkVerifiedTerms = new Set();

    try {
      const { data: cwRows } = await supabase
        .from('mtef_sector_crosswalk')
        .select('canonical_sector, mtef_sector, mtef_sub_sector, english_aliases')
        .limit(200);
      if (Array.isArray(cwRows)) {
        for (const row of cwRows) {
          const aliases = Array.isArray(row.english_aliases)
            ? row.english_aliases
            : typeof row.english_aliases === 'string'
            ? row.english_aliases.split(/[,;|]/).map((s) => s.trim())
            : [];
          const searchable = [row.canonical_sector, row.mtef_sector, row.mtef_sub_sector, ...aliases]
            .filter(Boolean)
            .join(' ')
            .toLowerCase();
          const matchedTerms = terms.filter((t) => t.length >= 3 && searchable.includes(t.toLowerCase()));
          if (matchedTerms.length > 0) {
            matchedTerms.forEach((mt) => crosswalkVerifiedTerms.add(mt.toLowerCase()));
            if (row.canonical_sector) resolvedSectors.add(row.canonical_sector);
            if (row.mtef_sector) resolvedSectors.add(row.mtef_sector);
            for (const a of aliases) {
              if (a && a.length >= 3) catalogTerms.add(String(a).toLowerCase());
            }
          }
        }
      }
    } catch {
      // Optional mtef_sector_crosswalk lookup
    }

    try {
      if (terms.length > 0) {
        const mcOr = terms
          .slice(0, 5)
          .flatMap((t) => [`name.ilike.%${t}%`, `domain.ilike.%${t}%`, `subdomain.ilike.%${t}%`, `methodology_text.ilike.%${t}%`])
          .join(',');
        const { data: mcRows } = await supabase
          .from('metric_catalog')
          .select('id, code, name, domain, subdomain, canonical_indicator_id')
          .or(mcOr)
          .limit(30);
        if (Array.isArray(mcRows)) {
          for (const mc of mcRows) {
            if (mc.domain) resolvedSectors.add(mc.domain);
            if (mc.name) catalogTerms.add(String(mc.name).toLowerCase());
            const mcSearchable = [mc.name, mc.domain, mc.subdomain].filter(Boolean).join(' ').toLowerCase();
            terms.forEach((t) => {
              if (t.length >= 3 && mcSearchable.includes(t.toLowerCase())) {
                crosswalkVerifiedTerms.add(t.toLowerCase());
              }
            });
          }
        }
      }
    } catch {
      // Optional metric_catalog lookup
    }

    const sectorList = Array.from(resolvedSectors).slice(0, 6);
    if (sectorList.length > 0 || catalogTerms.size > 0) {
      const [natSecRows, ctySecRows] = await Promise.all([
        fetchNational && sectorList.length > 0
          ? queryScopedTable('national_indicators', NATIONAL_INDICATOR_COLS, ['canonical_sector', 'mtef_sector', 'domain'], false, null, sectorList)
          : Promise.resolve([]),
        fetchCounty && sectorList.length > 0
          ? queryScopedTable('county_indicators', COUNTY_INDICATOR_COLS, ['canonical_sector', 'mtef_sector', 'domain'], false, null, sectorList)
          : Promise.resolve([]),
      ]);
      mergeRows([...natSecRows, ...ctySecRows], 'crosswalk_sector_catalog');

      const widenedPlan = {
        ...plan,
        expandedTerms: Array.from(new Set([...(plan.expandedTerms || []), ...Array.from(catalogTerms)])),
        candidateSectors: sectorList,
        crosswalkVerifiedTerms: Array.from(crosswalkVerifiedTerms),
      };
      scored = scoreCandidateSet(candidatesMap, widenedPlan);
      if (scored.length > 0) matchedStage = 'stage2_crosswalk_metric_catalog';
    }
  }

  // ── STAGE 3: Semantic Vector (pgvector) & Trigram Similarity Widening ───────────────────
  if (scored.length === 0) {
    stagesExecuted.push('stage3_semantic_vector_trigram');
    if (queryEmbedding && typeof supabase.rpc === 'function') {
      const vecRows = await runProgressiveRpc(supabase, {
        metricQuery: null,
        concepts: null,
        sector: null,
        queryEmbedding,
        datasetScope,
        countyName,
        strictEntityLevel,
        indicatorId: null,
        yearFrom,
        yearTo,
        limit: 60,
      });
      if (vecRows.length > 0) {
        mergeRows(vecRows, 'semantic_vector');
      }
    }

    // If still empty in candidatesMap (or no RPC), run trigram/Dice similarity on scoped rows
    if (candidatesMap.size === 0) {
      const [natAll, ctyAll] = await Promise.all([
        fetchNational ? queryScopedTable('national_indicators', NATIONAL_INDICATOR_COLS, ['name'], true, []) : Promise.resolve([]),
        fetchCounty ? queryScopedTable('county_indicators', COUNTY_INDICATOR_COLS, ['name'], true, []) : Promise.resolve([]),
      ]);
      mergeRows([...natAll, ...ctyAll], 'trigram_similarity');
    }

    // Compute trigram/Dice score enrichment on candidates lacking RPC trigram_score
    const queryConceptText = (plan.topicConcepts || []).join(' ');
    if (queryConceptText.length >= 4) {
      for (const cand of candidatesMap.values()) {
        if (!cand.trigram_score) {
          const diceName = computeDiceSimilarity(queryConceptText, cand.name || '');
          const diceSector = computeDiceSimilarity(
            queryConceptText,
            [cand.canonical_sector, cand.mtef_sector, cand.domain].filter(Boolean).join(' ')
          );
          cand.trigram_score = Number(Math.max(diceName, diceSector * 0.9).toFixed(3));
        }
      }
    }

    scored = scoreCandidateSet(candidatesMap, plan);
    if (scored.length > 0) matchedStage = 'stage3_semantic_vector_trigram';
  }

  const availableSectors = Array.from(
    new Set(
      scopedRows
        .map((r) => r.canonical_sector || r.sector || r.mtef_sector)
        .filter((s) => s && String(s).toLowerCase() !== 'general')
    )
  ).slice(0, 10);

  return {
    candidates: scored,
    scopedRows,
    retrievalMeta: {
      stagesExecuted,
      matchedStage,
      availableSectors,
    },
  };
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
      retrievalMeta: {
        stagesExecuted: ['stage1_catalog_discovery'],
        matchedStage: 'stage1_catalog_discovery',
        availableSectors: Array.from(new Set(catalog.items.map((c) => c.canonical_sector || c.sector).filter(Boolean))),
      },
      explorerGuardrail: explorerPrompt,
    };
  }

  const targetLevel = plan.geography?.level || 'National';
  const strictEntityLevel = plan.geography?.strictEntityLevel || null;
  const datasetScope = plan.geography?.datasetScope || (targetLevel === 'National' ? 'national' : 'county');

  emitStep({
    stage: 'catalog_resolution',
    label: `Running progressive retrieval (${datasetScope} scope${
      strictEntityLevel ? `, strict=${strictEntityLevel}` : ', multi-tier'
    }, concepts: ${plan.topicConcepts.join(', ') || 'sector-wide'})...`,
    status: 'active',
  });

  let queryEmbedding = null;
  if (typeof embedQuery === 'function') {
    const embText = plan.topicConcepts?.length ? plan.topicConcepts.join(' ') : plan.normalizedQuery || plan.rawQuery;
    queryEmbedding = await embedQuery(embText).catch(() => null);
  }

  const { candidates, scopedRows, retrievalMeta } = await discoverCandidateIndicators(
    supabase,
    plan,
    targetLevel,
    uiFilters,
    queryEmbedding
  );

  if (candidates.length === 0 && datasetScope === 'county' && plan.geography?.countyName && plan.intent !== 'artifact_generation') {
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
                }"** in KEDIS.`,
          options,
        },
        policyChunks: [],
        retrievalMeta: {
          ...retrievalMeta,
          nationalProxyCount: nationalCandidates.length,
        },
        explorerGuardrail: explorerPrompt,
      };
    }
  }

  if (candidates.length === 0) {
    emitStep({
      stage: 'catalog_resolution',
      label: 'Stages 1–3 yielded zero verified KEDIS indicator rows; cascading to Stage 4 (KIPPRA Repository)...',
      status: 'active',
    });

    let policyChunks = [];
    let policyCitations = [];
    try {
      const repoRes = await retrieveKippraPolicyEvidence({
        supabase,
        plan: { ...plan, _stage4LocalOnly: plan.routeTaken === 'EMPIRICAL_SQL' },
        embedQuery,
        emitStep,
        explorerPrompt,
      }).catch(() => ({ chunks: [], citations: [] }));
      const rawChunks = repoRes?.chunks || [];
      const concepts = (plan.topicConcepts || []).map((c) => String(c || '').toLowerCase()).filter(Boolean);
      const longDistinctiveAnchors = concepts.filter((c) => c.length >= 8);
      policyChunks = rawChunks.filter((c) => {
        if (longDistinctiveAnchors.length === 0) return true;
        const hay = `${c.title || ''} ${c.section_heading || ''} ${c.chunk_text || ''}`.toLowerCase();
        return longDistinctiveAnchors.some((anchor) => hay.includes(anchor.slice(0, 6)));
      });
      policyCitations = policyChunks.length > 0 ? (repoRes?.citations || []).slice(0, policyChunks.length) : [];
    } catch {
      // Non-fatal
    }

    const stagesWithRepo = [...(retrievalMeta?.stagesExecuted || []), 'stage4_kippra_repository'];
    if (policyChunks.length > 0) {
      emitStep({
        stage: 'catalog_resolution',
        label: `Stage 4 cascade found ${policyChunks.length} KIPPRA repository document(s).`,
        status: 'completed',
      });
      return {
        mode: 'policy_rag',
        catalogItems: [],
        observations: [],
        candidateIndicators: [],
        clarification: null,
        policyChunks,
        policyCitations,
        retrievalMeta: {
          ...retrievalMeta,
          stagesExecuted: stagesWithRepo,
          matchedStage: 'stage4_kippra_repository',
          missingScopeSummary: `No verified ${targetLevel}-tier numeric indicator series matched "${plan.topicConcepts.join(', ') || plan.normalizedQuery}" in ${plan.geography?.countyName || 'Kenya'}.`,
        },
        explorerGuardrail: explorerPrompt,
      };
    }

    emitStep({
      stage: 'catalog_resolution',
      label: 'No canonical indicators or KIPPRA repository chunks matched the query.',
      status: 'completed',
    });

    return {
      mode: 'no_match',
      catalogItems: [],
      observations: [],
      candidateIndicators: [],
      clarification: null,
      policyChunks: [],
      retrievalMeta: {
        ...retrievalMeta,
        stagesExecuted: stagesWithRepo,
        matchedStage: null,
        missingScopeSummary: `No verified ${targetLevel}-tier indicator rows matched "${plan.topicConcepts.join(', ') || plan.normalizedQuery}" in ${plan.geography?.countyName || 'Kenya'}.`,
      },
      explorerGuardrail: explorerPrompt,
    };
  }

  const topScore = candidates[0].relevance;
  const secondScore = candidates.length > 1 ? candidates[1].relevance : 0;
  const scoreGap = topScore - secondScore;

  // Post-retrieval disambiguation pause when user query is short/underspecified lookup and multiple distinct indicators tie closely
  const isAnalyticalMode = Boolean(plan.analyticalDepth && plan.analyticalDepth !== 'lookup');
  const isAmbiguousTie =
    candidates.length >= 2 &&
    !isAnalyticalMode &&
    !plan.isBroadDomainQuery &&
    !plan.isBivariate &&
    plan.intent !== 'catalog_list' &&
    plan.intent !== 'active_set_analysis' &&
    plan.intent !== 'artifact_generation' &&
    plan.intent !== 'comparison' &&
    plan.mode !== 'CROSS_ENTITY_COMPARE' &&
    !plan.indicatorId &&
    !(plan.lockedIndicatorNames?.length > 0) &&
    !(plan.quotedPhrases?.length > 0) &&
    !plan.skipClarification &&
    !uiFilters?.skipClarification &&
    (plan.topicConcepts || []).length <= 2 &&
    topScore < 0.97 &&
    scoreGap <= 0.04 &&
    candidates[0].name !== candidates[1].name;

  if (isAmbiguousTie) {
    const closeCandidates = candidates
      .filter((c) => topScore - c.relevance <= 0.04 && c.relevance >= Math.max(RELEVANCE_THRESHOLD, topScore - 0.05))
      .slice(0, 4);
    emitStep({
      stage: 'catalog_resolution',
      label: `Found ${closeCandidates.length} closely matching indicators for "${plan.topicConcepts.join(' ')}"; requesting clarification.`,
      status: 'completed',
    });

    return {
      mode: 'clarification',
      catalogItems: [],
      observations: [],
      candidateIndicators: closeCandidates,
      clarification: {
        reason: 'ambiguous_indicator',
        message:
          plan.language === 'sw'
            ? `Nimepata viashiria ${closeCandidates.length} vinavyolingana kwa karibu. Ungependa kuchambua kipi kati ya hivi?`
            : `I found **${closeCandidates.length} distinct indicators** matching **"${
                plan.topicConcepts.join(' ') || plan.normalizedQuery
              }"**. Which specific indicator would you like me to retrieve?`,
        options: closeCandidates.map((c, idx) => ({
          id: `ambig_${idx}_${c.indicator_id || c.indicator_code || idx}`,
          label: `${c.name}${c.unit_canonical || c.unit ? ` (${c.unit_canonical || c.unit})` : ''}`,
          indicatorId: c.indicator_id || c.indicator_code || null,
          indicatorName: c.name,
          rewrittenQuery: `${plan.normalizedQuery} [Clarified indicator: ${c.name}]`,
        })),
      },
      policyChunks: [],
      explorerGuardrail: explorerPrompt,
    };
  }

  let approvedCandidates = [];
  if (
    (plan.intent === 'active_set_analysis' || plan.intent === 'artifact_generation') &&
    Array.isArray(plan.lockedIndicatorNames) &&
    plan.lockedIndicatorNames.length > 0
  ) {
    const maxLocked = Math.max(25, plan.lockedIndicatorNames.length);
    approvedCandidates = candidates.slice(0, maxLocked);
  } else if (plan.isBivariate) {
    // Select balanced top candidates per distinct bivariate variable bucket
    const byConcept = new Map();
    for (const c of candidates) {
      const key = c._matchedBivariateConcept || c.name;
      if (!byConcept.has(key)) byConcept.set(key, []);
      if (byConcept.get(key).length < 2) byConcept.get(key).push(c);
    }
    const paired = [];
    for (const bucket of byConcept.values()) {
      paired.push(bucket[0]);
    }
    if (paired.length < 2) {
      approvedCandidates = candidates.slice(0, 4);
    } else {
      approvedCandidates = paired.slice(0, 4);
    }
  } else {
    const wantsRichPanel = Boolean(plan.isBroadDomainQuery || (plan.analyticalDepth && plan.analyticalDepth !== 'lookup'));
    const maxIndicators = wantsRichPanel
      ? 12
      : plan.intent === 'comparison' || plan.analysisType === 'spatial' || plan.analysisType === 'econometric'
      ? 6
      : 3;
    const marginCutoff =
      !wantsRichPanel && plan.intent !== 'comparison' && topScore >= 0.85 && scoreGap >= 0.10
        ? 0.08
        : wantsRichPanel
        ? 0.28
        : 0.12;

    approvedCandidates = candidates
      .filter((c) => c.relevance >= Math.max(RELEVANCE_THRESHOLD, topScore - marginCutoff))
      .slice(0, maxIndicators);

    if (!plan.isBivariate && (plan.intent === 'comparison' || plan.analysisType === 'spatial') && approvedCandidates.length > 1) {
      const anchorUnit = approvedCandidates[0].unit_canonical || approvedCandidates[0].unit || '';
      if (anchorUnit) {
        const sameUnit = approvedCandidates.filter((c) =>
          isComparableByUnit(c.unit_canonical || c.unit || '', anchorUnit)
        );
        if (sameUnit.length > 0) {
          approvedCandidates = sameUnit;
        }
      }
    }
  }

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
  const needsLargeLimit =
    (plan.lockedIndicatorNames?.length || 0) > 0 ||
    plan.intent === 'active_set_analysis' ||
    plan.intent === 'artifact_generation' ||
    Boolean(plan.analyticalDepth && plan.analyticalDepth !== 'lookup') ||
    plan.isBivariate ||
    plan.intent === 'comparison';
  const rowLimit = plan.requestedLimit
    ? Math.min(Math.max(plan.requestedLimit * 20, 800), 1500)
    : needsLargeLimit
    ? 800
    : 500;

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
    retrievalMeta,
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

  if (typeof supabase.rpc === 'function') {
    try {
      let queryEmbedding = null;
      if (typeof embedQuery === 'function') {
        queryEmbedding = await embedQuery(query).catch(() => null);
      }
      const { data, error } = await supabase.rpc('search_kippra_guidelines_scoped', {
        p_query: query,
        p_target_doc_type: documentType || null,
        p_query_embedding: Array.isArray(queryEmbedding) ? `[${queryEmbedding.join(',')}]` : null,
        p_limit: limit,
      });
      if (!error && Array.isArray(data) && data.length > 0) {
        return data.map((row) => ({
          id: row.chunk_id || row.id,
          document_id: row.document_id,
          title: row.title || 'KIPPRA Institutional Guideline',
          document_type: row.document_type || 'Policy Guideline',
          section_heading: row.section_heading || 'Standard',
          page_number: row.page_number || 1,
          chunk_text: row.chunk_text || '',
          source_url: row.handle_uri || 'https://repository.kippra.or.ke/',
        }));
      }
    } catch {
      // Fallback below
    }
  }

  if (typeof supabase.from === 'function') {
    try {
      const normalizedDocType = sanitizeOrToken(String(documentType || '').replace(/_/g, ' '));
      const rawDocType = sanitizeOrToken(documentType || '');
      const runDocsLookup = async (scoped) => {
        let docQuery = supabase
          .from('kippra_repo_documents')
          .select('id, title, document_type, handle_uri, publication_year')
          .limit(limit);
        if (scoped && (normalizedDocType || rawDocType)) {
          const clauses = [];
          if (rawDocType) clauses.push(`document_type.ilike.%${rawDocType}%`);
          if (normalizedDocType && normalizedDocType !== rawDocType) {
            clauses.push(`document_type.ilike.%${normalizedDocType}%`);
          }
          docQuery = docQuery.or(clauses.join(','));
        } else {
          docQuery = docQuery.or(
            'document_type.ilike.%guideline%,document_type.ilike.%template%,document_type.ilike.%style%,document_type.ilike.%standard%'
          );
        }
        return docQuery;
      };

      let { data: docs, error: docsErr } = await runDocsLookup(Boolean(normalizedDocType || rawDocType));
      if ((!docsErr && (!Array.isArray(docs) || docs.length === 0)) && (normalizedDocType || rawDocType)) {
        ({ data: docs, error: docsErr } = await runDocsLookup(false));
      }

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

  if (!isLiveSupabase && typeof supabase.from === 'function') {
    try {
      let q = supabase
        .from('kippra_guidelines')
        .select('id, title, document_type, section_heading, chunk_text, source_url')
        .limit(limit);
      if (documentType) {
        q = q.ilike('document_type', `%${sanitizeOrToken(String(documentType).replace(/_/g, ' '))}%`);
      }
      let { data, error } = await q;
      if (documentType && (!error && (!Array.isArray(data) || data.length === 0))) {
        ({ data, error } = await supabase
          .from('kippra_guidelines')
          .select('id, title, document_type, section_heading, chunk_text, source_url')
          .limit(limit));
      }
      if (!error && Array.isArray(data)) {
        return data;
      }
    } catch {
      // Non-fatal fallback
    }
  }
  return [];
}

function isGuidelineOrTemplateChunk(item) {
  if (!item) return false;
  const role = item.doc_role || item.metadata_jsonb?.doc_role;
  if (role === 'generation_guideline') return true;
  const docType = String(item.document_type || item.doc_type || '').toLowerCase();
  if (docType.includes('guideline') || docType.includes('template') || docType.includes('style guide')) return true;
  const title = String(item.title || '').toLowerCase();
  if (/\b(template|formatting\s*standard|style\s*guide|editorial\s*guidelines?|handbook|writing\s*guidelines?)\b/i.test(title)) return true;
  const heading = String(item.section_heading || '').toLowerCase();
  if (/\b(formatting\s*standard|template\s*structure|layout\s*guidelines?|font\s*and\s*margins)\b/i.test(heading)) return true;
  const text = String(item.chunk_text || '');
  if (/KIPPRA INSTITUTIONAL FORMATTING|POLICY BRIEF TEMPLATE|Standard Layout|Word Budget.*Word Limit/i.test(text)) return true;
  return false;
}

/**
 * Tier 1 (`kippra_repo_chunks` / `search_kippra_policy_evidence_scoped` with server-side embedding) +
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
  const queryText = String(plan?.kippraRepoQuery || plan?.rewrittenQuery || plan?.normalizedQuery || plan?.rawQuery || '').trim();
  const pmf = plan?.policyMetadataFilters || {};
  const lexicalTerms = Array.isArray(pmf.lexicalTerms) ? pmf.lexicalTerms : [];
  const documentTypes = Array.isArray(pmf.documentTypes) ? pmf.documentTypes : [];
  const currentOnly = typeof pmf.currentOnly === 'boolean' ? pmf.currentOnly : true;
  const sectorFilter = plan?.sectorFilter || pmf.sector || null;
  const yearMin = plan?.timeScope?.start ? Number(plan.timeScope.start) : null;
  const rawGeoLevel = String(plan?.geography?.level || '').toLowerCase();
  const jurisdictionTier =
    rawGeoLevel === 'national'
      ? 'national'
      : ['county', 'sub-county', 'subcounty', 'ward'].includes(rawGeoLevel)
      ? 'county'
      : null;
  const countyCode = plan?.geography?.countyCode || null;

  const chunks = [];
  let topScore = 0;
  let usedLiveFallback = false;

  emitStep({
    stage: 'policy_rag',
    label: 'Searching KIPPRA Public Policy Repository (hybrid vector + BM25 + statutory/metadata ranking)...',
    status: 'active',
  });

  const pushUniqueChunk = (item) => {
    if (!item || isGuidelineOrTemplateChunk(item)) return;
    if (currentOnly && item.is_current === false) return;
    if (yearMin && item.publication_year && Number(item.publication_year) < yearMin) return;
    if (
      documentTypes.length > 0 &&
      item.document_type &&
      !documentTypes.some((dt) => String(item.document_type).toLowerCase().includes(dt.toLowerCase()))
    ) {
      return;
    }
    const dedupKey = `${item.id || ''}::${item.title || ''}::${item.page_number || 1}`;
    if (chunks.some((c) => `${c.id || ''}::${c.title || ''}::${c.page_number || 1}` === dedupKey)) return;
    topScore = Math.max(topScore, Number(item.score || 0));
    chunks.push(item);
  };

  if (supabase && queryText) {
    let queryEmbedding = null;
    if (typeof embedQuery === 'function') {
      queryEmbedding = await embedQuery(queryText).catch(() => null);
    }

    if (typeof supabase.rpc === 'function') {
      let hybridWorked = false;
      try {
        const { data: hybridRows, error: hybridErr } = await supabase.rpc('search_kippra_policy_evidence_hybrid', {
          p_query: queryText,
          p_lexical_terms: lexicalTerms.length > 0 ? lexicalTerms : null,
          p_query_embedding: Array.isArray(queryEmbedding) ? `[${queryEmbedding.join(',')}]` : null,
          p_document_types: documentTypes.length > 0 ? documentTypes : null,
          p_sector: sectorFilter,
          p_jurisdiction_tier: jurisdictionTier,
          p_county_code: countyCode,
          p_year_min: yearMin,
          p_current_only: currentOnly,
          p_limit: 8,
        });
        if (!hybridErr && Array.isArray(hybridRows)) {
          hybridWorked = true;
          for (const r of hybridRows) {
            const score = Number(r.hybrid_score || r.rrf_score || r.vector_score || r.lexical_score || 0.8);
            pushUniqueChunk({
              id: r.chunk_id || r.id,
              title: r.title || 'KIPPRA Publication',
              publication_year: r.publication_year || null,
              document_type: r.document_type || null,
              sector: r.sector || null,
              authority_tier: r.authority_tier || 2,
              is_current: r.is_current !== false,
              statutes_and_programmes: r.statutes_and_programmes || [],
              page_number: r.page_number || 1,
              section_heading: r.section_heading || 'Policy Excerpt',
              handle_uri: r.handle_uri || r.document_url || 'https://repository.kippra.or.ke/',
              chunk_text: r.chunk_text || '',
              score,
              source_tier: 'local_kippra_repo',
            });
          }
        }
      } catch {
        // Fall through to scoped RPC if hybrid RPC is unavailable
      }

      if (!hybridWorked && chunks.length === 0) {
        try {
          const { data: rpcRows, error: rpcErr } = await supabase.rpc('search_kippra_policy_evidence_scoped', {
            p_query: queryText,
            p_query_embedding: Array.isArray(queryEmbedding) ? `[${queryEmbedding.join(',')}]` : null,
            p_jurisdiction_tier: jurisdictionTier,
            p_county_code: countyCode,
            p_sector: sectorFilter,
            p_year_min: yearMin,
            p_limit: 8,
          });
          if (!rpcErr && Array.isArray(rpcRows) && rpcRows.length > 0) {
            for (const r of rpcRows) {
              const score = Number(r.rrf_score || r.vector_score || 0.78);
              pushUniqueChunk({
                id: r.chunk_id || r.id,
                title: r.title || 'KIPPRA Publication',
                publication_year: r.publication_year || null,
                document_type: r.document_type || null,
                sector: r.sector || null,
                authority_tier: r.authority_tier || 2,
                is_current: r.is_current !== false,
                page_number: r.page_number || 1,
                section_heading: r.section_heading || 'Policy Excerpt',
                handle_uri: r.handle_uri || r.document_url || 'https://repository.kippra.or.ke/',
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
    }

    if (chunks.length === 0 && typeof supabase.from === 'function') {
      try {
        let keywords = [
          ...lexicalTerms.map((t) => sanitizeOrToken(t.toLowerCase())).filter((w) => w && w.length >= 3),
          ...queryText
            .toLowerCase()
            .split(/\s+/)
            .map((w) => sanitizeOrToken(w))
            .filter(
              (w) =>
                w.length >= 4 &&
                !STOP_AND_QUALIFIER_WORDS.has(w) &&
                ![
                  'search',
                  'find',
                  'fetch',
                  'lookup',
                  'list',
                  'browse',
                  'kippra',
                  'policy',
                  'brief',
                  'briefs',
                  'paper',
                  'papers',
                  'report',
                  'reports',
                  'repository',
                  'about',
                  'regarding',
                  'template',
                  'guideline',
                  'guidelines',
                  'standard',
                  'standards',
                  'format',
                  'style',
                  'draft',
                  'write',
                  'generate',
                ].includes(w)
            ),
        ];
        keywords = Array.from(new Set(keywords)).filter(Boolean);
        if (keywords.length === 0) {
          keywords = queryText
            .toLowerCase()
            .split(/\s+/)
            .map((w) => sanitizeOrToken(w))
            .filter(
              (w) =>
                w.length >= 4 &&
                ![
                  'search',
                  'find',
                  'fetch',
                  'kippra',
                  'repository',
                  'template',
                  'guideline',
                  'guidelines',
                ].includes(w)
            );
        }
        keywords = keywords.slice(0, 6);
        if (keywords.length > 0) {
          const { data: rawChunks, error: chunkErr } = await supabase
            .from('kippra_repo_chunks')
            .select('id, document_id, page_number, section_heading, chunk_text, title, publication_year, document_type, document_url, handle_uri, doc_role, sector, authority_tier, is_current, statutes_and_programmes')
            .or(keywords.map((k) => `chunk_text.ilike.%${k}%`).join(','))
            .limit(16);
          if (!chunkErr && Array.isArray(rawChunks) && rawChunks.length > 0) {
            const docIds = [...new Set(rawChunks.map((c) => c.document_id).filter(Boolean))];
            const docMap = new Map();
            const excludedDocIds = new Set();
            if (docIds.length > 0) {
              const { data: docs } = await supabase
                .from('kippra_repo_documents')
                .select('id, title, publication_year, handle_uri, collection_name, metadata_jsonb, doc_role, document_type, sector, authority_tier, is_current, statutes_and_programmes')
                .in('id', docIds);
              for (const d of docs || []) {
                const isGuideline =
                  d.doc_role === 'generation_guideline' ||
                  d.metadata_jsonb?.doc_role === 'generation_guideline' ||
                  d.collection_name === 'KIPPRA Institutional Guidelines' ||
                  isGuidelineOrTemplateChunk(d);
                if (isGuideline) {
                  excludedDocIds.add(d.id);
                } else {
                  docMap.set(d.id, d);
                }
              }
            }
            const candidateChunks = [];
            for (const c of rawChunks) {
              if (excludedDocIds.has(c.document_id)) continue;
              if (isGuidelineOrTemplateChunk(c)) continue;
              const doc = docMap.get(c.document_id) || {
                title: c.title || 'KIPPRA Publication',
                publication_year: c.publication_year || null,
                document_type: c.document_type || null,
                sector: c.sector || null,
                authority_tier: c.authority_tier ?? 2,
                is_current: c.is_current !== false,
                statutes_and_programmes: c.statutes_and_programmes || [],
                handle_uri: c.handle_uri || c.document_url || c.source_url || 'https://repository.kippra.or.ke/',
              };
              if (isGuidelineOrTemplateChunk(doc)) continue;
              if (currentOnly && (doc.is_current === false || c.is_current === false)) continue;
              const resolvedYear = doc.publication_year ?? c.publication_year ?? null;
              if (yearMin && resolvedYear && Number(resolvedYear) < yearMin) continue;
              const resolvedDocType = doc.document_type || c.document_type || null;
              if (
                documentTypes.length > 0 &&
                resolvedDocType &&
                !documentTypes.some((dt) => String(resolvedDocType).toLowerCase().includes(dt.toLowerCase()))
              ) {
                continue;
              }
              const resolvedHandle =
                c.handle_uri ||
                doc.handle_uri ||
                c.document_url ||
                (c.handle ? `https://repository.kippra.or.ke/handle/${c.handle}` : null) ||
                c.source_url ||
                'https://repository.kippra.or.ke/';

              // Hybrid local ranking: lexical title/statute hits + authority tier + recency + sector match
              const haystack = `${doc.title || ''} ${c.section_heading || ''} ${(doc.statutes_and_programmes || []).join(' ')} ${c.chunk_text || ''}`.toLowerCase();
              const lexHits = keywords.filter((kw) => haystack.includes(kw.toLowerCase())).length;
              const titleHits = [...lexicalTerms, ...keywords].filter((kw) =>
                String(doc.title || '').toLowerCase().includes(String(kw).toLowerCase())
              ).length;
              const authTier = Number(doc.authority_tier ?? c.authority_tier ?? 2);
              const authBoost = authTier === 1 ? 0.14 : authTier === 2 ? 0.08 : 0.02;
              const yearBoost = resolvedYear ? Math.max(0, Math.min(0.10, (Number(resolvedYear) - 2018) * 0.012)) : 0.02;
              const sectorBoost =
                sectorFilter && String(doc.sector || c.sector || '').toLowerCase().includes(sectorFilter.toLowerCase())
                  ? 0.08
                  : 0;
              const rankedScore = Number(Math.min(0.99, 0.52 + lexHits * 0.06 + titleHits * 0.09 + authBoost + yearBoost + sectorBoost).toFixed(3));

              candidateChunks.push({
                id: c.id,
                title: doc.title || 'KIPPRA Publication',
                publication_year: resolvedYear,
                document_type: resolvedDocType,
                sector: doc.sector || c.sector || null,
                authority_tier: authTier,
                is_current: doc.is_current !== false,
                statutes_and_programmes: doc.statutes_and_programmes || c.statutes_and_programmes || [],
                page_number: c.page_number || 1,
                section_heading: c.section_heading || 'Policy Excerpt',
                handle_uri: resolvedHandle,
                chunk_text: c.chunk_text || '',
                score: rankedScore,
                source_tier: 'local_kippra_repo',
              });
            }
            candidateChunks.sort((a, b) => (b.score || 0) - (a.score || 0) || (b.publication_year || 0) - (a.publication_year || 0));
            for (const item of candidateChunks.slice(0, 8)) {
              pushUniqueChunk(item);
            }
          }
        }
      } catch {
        // Gracefully fall through to KIPPRA repository API fallback
      }
    }
  }

  const dspaceKeywords = (
    Array.isArray(plan?.topicConcepts) && plan.topicConcepts.length > 0
      ? plan.topicConcepts.join(' ')
      : queryText
          .replace(/\b(search|find|fetch|lookup|list|kippra|policy\s+briefs?|working\s+papers?|discussion\s+papers?|public\s+policy\s+repository|on|for|about|regarding)\b/gi, ' ')
          .replace(/\s+/g, ' ')
          .trim()
  ) || queryText;

  const wantsLatest = /\b(latest|recent|new|2025|2026|repository|brief|paper|search)\b/i.test(queryText);
  const allowLiveDspace = !plan?._stage4LocalOnly && (typeof liveFetcher === 'function' || typeof fetch === 'function');
  if (allowLiveDspace && (chunks.length === 0 || topScore < 0.72 || wantsLatest)) {
    try {
      let payload = null;
      if (typeof liveFetcher === 'function') {
        const targetUrl = new URL('https://repository.kippra.or.ke/server/api/discover/search/objects');
        targetUrl.searchParams.set('query', dspaceKeywords.slice(0, 200));
        targetUrl.searchParams.set('size', '4');
        payload = await liveFetcher(targetUrl.toString());
      } else if (typeof fetch === 'function') {
        const isBrowser = typeof window !== 'undefined';
        const requestUrl = isBrowser
          ? `/api/agent/kippraSearch?query=${encodeURIComponent(dspaceKeywords.slice(0, 200))}&size=4`
          : (() => {
              const u = new URL('https://repository.kippra.or.ke/server/api/discover/search/objects');
              u.searchParams.set('query', dspaceKeywords.slice(0, 200));
              u.searchParams.set('size', '4');
              return u.toString();
            })();

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 7500);
        try {
          const resp = await fetch(requestUrl, {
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