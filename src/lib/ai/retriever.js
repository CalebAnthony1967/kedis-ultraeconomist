/**
 * ============================================================================
 * Data Retriever — Guardrailed Wrapper over Shared Sovereign Retriever
 * ============================================================================
 */

import { supabase } from '@/lib/supabaseClient';
import {
  retrieveGroundedEvidence,
  loadSovereignReferenceData,
  NATIONAL_INDICATOR_COLS,
  COUNTY_INDICATOR_COLS,
} from '../../../shared/sovereign/retriever.js';
import { extractDeterministicPlan } from '../../../shared/sovereign/queryCompiler.js';
import {
  expandWideAndLongObservations,
  hydrateIndicatorRow,
  normalizeGranularityToEntityLevel,
} from '../../../shared/sovereign/normalizer.js';

export async function retrieveData(query, context = {}, limitOrOptions = 20) {
  const limit =
    typeof limitOrOptions === 'number'
      ? limitOrOptions
      : Number(limitOrOptions?.limit) || 20;

  const referenceData = await loadSovereignReferenceData(supabase);
  const plan = extractDeterministicPlan(query, [], context, 'en', [], referenceData);
  plan.requestedLimit = limit;

  const evidence = await retrieveGroundedEvidence({
    supabase,
    plan,
    uiFilters: context,
  });

  const rows =
    Array.isArray(evidence.observations) && evidence.observations.length > 0
      ? evidence.observations
      : evidence.catalogItems || [];

  return rows.slice(0, limit);
}

export async function getIndicatorsForCounty(countyCode, strictTier = null) {
  if (!countyCode) return [];

  let q = supabase
    .from('county_indicators')
    .select(COUNTY_INDICATOR_COLS)
    .eq('county_code', countyCode)
    .not('is_hidden', 'is', true);

  if (strictTier) {
    const normTier = normalizeGranularityToEntityLevel(strictTier, strictTier);
    if (normTier === 'County') {
      q = q.or('granularity_tier.ilike.Countywide,granularity_tier.ilike.County');
    } else {
      q = q.ilike('granularity_tier', normTier);
    }
  }

  const { data, error } = await q.order('latest_actual_year', { ascending: false }).limit(200);

  if (error) {
    console.error('Error fetching county indicators:', error);
    return [];
  }
  return (data || []).map((row) => hydrateIndicatorRow(row));
}

export async function getDistinctIndicators(geography) {
  const referenceData = await loadSovereignReferenceData(supabase);
  const geoName = geography?.name || '';
  const hasCounty = Boolean(geography?.code || (geoName && geoName.toLowerCase() !== 'kenya'));
  const queryText = hasCounty
    ? `what indicators are available in ${geoName || geography.code}`
    : 'what national indicators are available';

  const plan = extractDeterministicPlan(queryText, [], {}, 'en', [], referenceData);
  if (hasCounty) {
    plan.geography.countyCode = geography?.code || plan.geography.countyCode;
    plan.geography.countyName = geoName || plan.geography.countyName;
    plan.geography.level = 'County';
    plan.geography.datasetScope = 'county';
    plan.geography.strictEntityLevel = null;
  }

  const evidence = await retrieveGroundedEvidence({ supabase, plan });
  return evidence.catalogItems || [];
}

export async function getIndicatorTimeSeries(indicatorId, countyCode = null) {
  if (!indicatorId) return [];

  const safeId = String(indicatorId).replace(/[^a-zA-Z0-9_-]/g, '').trim();
  if (!safeId) return [];

  const table = countyCode ? 'county_indicators' : 'national_indicators';
  const cols = countyCode ? COUNTY_INDICATOR_COLS : NATIONAL_INDICATOR_COLS;

  let q = supabase
    .from(table)
    .select(cols)
    .or(`indicator_code.eq.${safeId},id.eq.${safeId}`)
    .not('is_hidden', 'is', true);

  if (countyCode) {
    q = q.eq('county_code', countyCode);
  }

  const { data, error } = await q.limit(120);
  if (error || !Array.isArray(data)) return [];

  const expanded = expandWideAndLongObservations(data, { timeScope: { mode: 'auto' } });
  return expanded
    .filter((r) => r.year && r.value !== null && r.value !== undefined)
    .sort((a, b) => a.year - b.year);
}

export async function getRelatedIndicators(sector, limit = 10, countyCode = null) {
  if (!sector) return [];

  const safeSector = String(sector).replace(/[^a-zA-Z0-9\s_-]/g, '').trim();
  if (!safeSector) return [];

  const table = countyCode ? 'county_indicators' : 'national_indicators';
  const cols = countyCode ? COUNTY_INDICATOR_COLS : NATIONAL_INDICATOR_COLS;

  let q = supabase
    .from(table)
    .select(cols)
    .or(`canonical_sector.ilike.%${safeSector}%,mtef_sector.ilike.%${safeSector}%,mtef_sub_sector.ilike.%${safeSector}%,domain.ilike.%${safeSector}%,sub_domain.ilike.%${safeSector}%`)
    .not('is_hidden', 'is', true)
    .limit(limit);

  if (countyCode) {
    q = q.eq('county_code', countyCode);
  }

  const { data, error } = await q;
  if (error) return [];
  return (data || []).map((row) => hydrateIndicatorRow(row));
}

export default {
  retrieveData,
  getIndicatorsForCounty,
  getDistinctIndicators,
  getIndicatorTimeSeries,
  getRelatedIndicators,
};