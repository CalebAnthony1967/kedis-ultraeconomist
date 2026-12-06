/**
 * ============================================================================
 * Query Classifier – Unified adapter delegating to shared Sovereign Query Compiler
 * ============================================================================
 */

import { COUNTY_MAP as SOVEREIGN_COUNTY_MAP } from '../../../shared/sovereign/constants.js';
import { extractDeterministicPlan } from '../../../shared/sovereign/queryCompiler.js';

export const COUNTY_MAP = SOVEREIGN_COUNTY_MAP;

export async function classifyQuery(
  query,
  history = [],
  uiFilters = {},
  preferredLang = 'en',
  sandboxFiles = [],
  referenceData = null
) {
  const plan = extractDeterministicPlan(query, history, uiFilters, preferredLang, sandboxFiles, referenceData);
  const geo = plan.geography || {};

  const resolvedEntityLevels = geo.strictEntityLevel
    ? [geo.strictEntityLevel]
    : geo.datasetScope === 'county'
    ? ['County', 'Sub-County', 'Ward']
    : geo.level && geo.level !== 'General'
    ? [geo.level]
    : ['National', 'County'];

  const isGreeting = plan.intent === 'off_topic_or_greeting';
  const isOutOfScope = Boolean(plan.requiresOutOfScopeGuidance || plan.intent === 'out_of_scope_web');
  const hasStrongSignal = plan.topicConcepts.length > 0 || (geo.counties || []).length > 0 || Boolean(plan.sectorFilter);

  return {
    ...plan,
    intent: plan.intent,
    entities: {
      indicators: plan.topicConcepts,
      counties: (geo.counties || []).map((c) => c.name),
      years: plan.timeScope?.years || [],
      pillars: plan.sectorFilter ? [plan.sectorFilter] : [],
    },
    geography: (geo.level || 'national').toLowerCase(),
    geography_detail: geo,
    geography_code: geo.countyCode || null,
    geography_name: geo.countyName || null,
    countyCodes: (geo.counties || []).map((c) => c.code).filter(Boolean),
    entityLevel: resolvedEntityLevels,
    time_range: {
      start: plan.timeScope?.start || null,
      end: plan.timeScope?.end || null,
      years: plan.timeScope?.years || [],
    },
    yearStart: plan.timeScope?.start || null,
    yearEnd: plan.timeScope?.end || null,
    output_format: plan.outputFormat,
    useVerifiedWeb: false,
    requiresOutOfScopeGuidance: isOutOfScope,
    guidanceLinks: plan.guidanceLinks || [],
    confidence: isGreeting ? 0.95 : isOutOfScope ? 0.90 : hasStrongSignal ? 0.92 : 0.78,
    searchTerm: plan.topicConcepts.join(' '),
    search_terms: plan.expandedTerms,
  };
}

export default { classifyQuery, COUNTY_MAP };