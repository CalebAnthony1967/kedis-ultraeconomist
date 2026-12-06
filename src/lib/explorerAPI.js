/**
 * ============================================================================
 * KEDIS Data Explorer – API Functions (Sovereign National & County Tables)
 * ============================================================================
 * Delegates directly to shared/sovereign/explorerCore.js backed by
 * `national_indicators`, `county_indicators`, `counties`, `subcounties`,
 * `wards`, `domains`, `subdomains`, and `mtef_sector_crosswalk`.
 * ============================================================================
 */

import { supabase } from './supabaseClient';
import {
  searchExplorerCore,
  getDomainTreeCore,
  getCountiesWithCountsCore,
  getSubcountiesForCountyCore,
  getWardsForSubcountyCore,
  getIndicatorSeriesCore,
  getDomainOptionsCore,
  getYearOptionsCore,
  getSourceOptionsCore,
  getPillarOptionsCore,
  getIndicatorsForSubdomainCore,
  searchByEmbeddingCore,
  getEntityLevelCounts,
} from '../../shared/sovereign/explorerCore.js';

export { getEntityLevelCounts };

export async function searchExplorer(params = {}) {
  return searchExplorerCore(supabase, params);
}

export async function getDomainTree() {
  return getDomainTreeCore(supabase);
}

export async function getCountiesWithCounts() {
  return getCountiesWithCountsCore(supabase);
}

export async function getSubcountiesForCounty(countyCode) {
  return getSubcountiesForCountyCore(supabase, countyCode);
}

export async function getWardsForSubcounty(subcountyCode) {
  return getWardsForSubcountyCore(supabase, subcountyCode);
}

export async function getIndicatorSeries(indicatorId, countyCode = null) {
  return getIndicatorSeriesCore(supabase, indicatorId, countyCode);
}

export async function getDomainOptions() {
  return getDomainOptionsCore(supabase);
}

export async function getYearOptions() {
  return getYearOptionsCore(supabase);
}

export async function getSourceOptions() {
  return getSourceOptionsCore(supabase);
}

export async function getPillarOptions() {
  return getPillarOptionsCore(supabase);
}

export async function getIndicatorsForSubdomain(params = {}) {
  return getIndicatorsForSubdomainCore(supabase, params);
}

export async function searchByEmbedding(embedding, threshold = 0.7, limit = 20) {
  return searchByEmbeddingCore(supabase, embedding, threshold, limit);
}

export async function getAllFilterOptions() {
  const [domains, years, sources, pillars, counties] = await Promise.all([
    getDomainOptions(),
    getYearOptions(),
    getSourceOptions(),
    getPillarOptions(),
    getCountiesWithCounts(),
  ]);

  return {
    domains,
    years,
    sources,
    pillars,
    counties,
  };
}
