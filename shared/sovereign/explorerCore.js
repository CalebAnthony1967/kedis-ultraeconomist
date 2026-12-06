/**
 * ============================================================================
 * KEDIS Data Explorer — Pure-ESM Sovereign Query Core
 * ============================================================================
 * Queries `national_indicators`, `county_indicators`, `counties`, `subcounties`,
 * `wards`, `domains`, `subdomains`, and `mtef_sector_crosswalk` directly.
 * Zero dependency on the empty legacy `public.indicators` table.
 * ============================================================================
 */

import { NATIONAL_INDICATOR_COLS, COUNTY_INDICATOR_COLS } from './retriever.js';
import {
  expandWideAndLongObservations,
  hydrateIndicatorRow,
  normalizeGranularityToEntityLevel,
  parseNumericValue,
} from './normalizer.js';

function sanitizeToken(raw = '') {
  return String(raw || '').replace(/[^a-zA-Z0-9\s_/-]/g, '').trim();
}

export function normalizeExplorerRow(rawRow = {}, yearStart = null, yearEnd = null) {
  const row = hydrateIndicatorRow(rawRow);
  const expanded = expandWideAndLongObservations([row], {
    timeScope: {
      mode: yearStart || yearEnd ? 'range' : 'auto',
      start: yearStart || null,
      end: yearEnd || null,
    },
  });

  const byYear = new Map();
  for (const pt of expanded) {
    if (!pt.year) continue;
    const val = pt.numericValue ?? parseNumericValue(pt.value);
    if (val === null) continue;
    if (!byYear.has(pt.year)) {
      byYear.set(pt.year, val);
    }
  }

  const values = Array.from(byYear.entries())
    .sort((a, b) => a[0] - b[0])
    .map(([yr, val]) => ({ year: yr, value: val }));

  if ((yearStart || yearEnd) && values.length === 0) {
    return null;
  }

  const years = values.map((v) => v.year);
  const actualPoints = values.filter((v) => v.year < 2025);
  const latestPoint =
    actualPoints.length > 0
      ? actualPoints[actualPoints.length - 1]
      : values.length > 0
      ? values[values.length - 1]
      : null;

  const fallbackYear =
    row.latest_actual_year ||
    row.latest_target_year ||
    row.baseline_year ||
    row.year ||
    null;
  const fallbackVal = parseNumericValue(
    row.latest_actual_value ?? row.latest_target_value ?? row.baseline_value ?? row.value
  );

  const resolvedYear = latestPoint?.year ?? (fallbackYear ? Number(fallbackYear) : null);
  const resolvedValue = latestPoint?.value ?? fallbackVal;
  const domainName = row.domain || row.canonical_sector || row.mtef_sector || 'General';
  const subdomainName = row.sub_domain || row.mtef_sub_sector || '';

  return {
    ...row,
    id: row.id || row.indicator_code || row.indicator_id || row.name,
    indicator_id: row.indicator_code || row.indicator_id || row.id,
    indicator_code: row.indicator_code || row.indicator_id || null,
    domain_id: row.domain_id || domainName,
    domain_name: row.domain_name || domainName,
    subdomain_id: row.subdomain_id || row.sub_domain_code || subdomainName || null,
    subdomain_name: row.subdomain_name || subdomainName,
    year: resolvedYear,
    value: resolvedValue,
    years,
    values,
    year_range:
      years.length > 1
        ? `${years[0]} – ${years[years.length - 1]}`
        : resolvedYear
        ? String(resolvedYear)
        : '',
  };
}

export function getEntityLevelCounts(input = []) {
  if (input && !Array.isArray(input) && typeof input === 'object') {
    const nat = Number(input.National || 0);
    const cty = Number(input.County || 0);
    const sub = Number(input['Sub-County'] || 0);
    const ward = Number(input.Ward || 0);
    return {
      all: input.all !== undefined ? Number(input.all) : nat + cty + sub + ward,
      National: nat,
      County: cty,
      'Sub-County': sub,
      Ward: ward,
    };
  }

  const results = Array.isArray(input) ? input : [];
  const counts = {
    all: results.length,
    National: 0,
    County: 0,
    'Sub-County': 0,
    Ward: 0,
  };
  for (const item of results) {
    const level = normalizeGranularityToEntityLevel(item?.entity_level || item?.granularity_tier, 'National');
    if (counts[level] !== undefined) {
      counts[level]++;
    }
  }
  return counts;
}

function matchesIdOrNameFilter(row, selectedList = [], idFields = [], nameFields = []) {
  if (!Array.isArray(selectedList) || selectedList.length === 0) return true;
  const lowerSet = new Set(selectedList.map((v) => String(v).trim().toLowerCase()).filter(Boolean));
  for (const f of [...idFields, ...nameFields]) {
    const val = row?.[f];
    if (val != null && lowerSet.has(String(val).trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

export async function searchExplorerCore(
  supabase,
  {
    query = '',
    domainIds = [],
    subdomainIds = [],
    pillars = [],
    countyCodes = [],
    sourceMcdas = [],
    yearStart = null,
    yearEnd = null,
    entityLevels = [],
    sortBy = 'relevance',
    sortOrder = 'desc',
    limit = 20,
    offset = 0,
  } = {}
) {
  if (!supabase || typeof supabase.from !== 'function') {
    return { data: [], totalCount: 0, levelCounts: getEntityLevelCounts([]) };
  }

  const cleanQuery = sanitizeToken(query);
  const terms = cleanQuery
    .toLowerCase()
    .split(/\s+/)
    .filter((t) => t.length >= 2)
    .slice(0, 6);

  // Resolve any UUID domainIds / subdomainIds via reference tables if present
  let resolvedDomainNames = [...(domainIds || [])];
  let resolvedSubdomainKeys = [...(subdomainIds || [])];
  if ((domainIds?.length > 0 || subdomainIds?.length > 0)) {
    try {
      const [domRes, subRes] = await Promise.all([
        domainIds?.length > 0 ? supabase.from('domains').select('id, code, name').limit(100) : Promise.resolve({ data: [] }),
        subdomainIds?.length > 0 ? supabase.from('subdomains').select('id, code, name').limit(300) : Promise.resolve({ data: [] }),
      ]);
      for (const d of domRes?.data || []) {
        if (domainIds.includes(d.id) || domainIds.includes(d.code)) {
          if (d.name) resolvedDomainNames.push(d.name);
        }
      }
      for (const s of subRes?.data || []) {
        if (subdomainIds.includes(s.id) || subdomainIds.includes(s.code)) {
          if (s.code) resolvedSubdomainKeys.push(s.code);
          if (s.name) resolvedSubdomainKeys.push(s.name);
        }
      }
    } catch {
      // Optional reference lookup fallback
    }
  }

  const hasCountyFilter = Array.isArray(countyCodes) && countyCodes.length > 0;
  const fetchNational = !hasCountyFilter;
  const fetchCounty = true;

  const buildTableQuery = (tableName, cols, searchCols) => {
    let q = supabase.from(tableName).select(cols).not('is_hidden', 'is', true);

    if (tableName === 'county_indicators' && hasCountyFilter) {
      const clauses = [];
      for (const c of countyCodes) {
        const safe = sanitizeToken(c);
        if (!safe) continue;
        clauses.push(`county_code.eq.${safe}`);
        clauses.push(`county_name_canonical.ilike.%${safe}%`);
      }
      if (clauses.length > 0) q = q.or(clauses.join(','));
    }

    if (Array.isArray(pillars) && pillars.length > 0) {
      q = q.in('pillar', pillars);
    }

    if (terms.length > 0) {
      const searchOr = terms.flatMap((t) => searchCols.map((col) => `${col}.ilike.%${t}%`)).join(',');
      q = q.or(searchOr);
    }

    return q.limit(tableName === 'national_indicators' ? 1000 : 1500);
  };

  const [natRes, ctyRes] = await Promise.all([
    fetchNational
      ? buildTableQuery('national_indicators', NATIONAL_INDICATOR_COLS, [
          'name',
          'canonical_sector',
          'mtef_sector',
          'mtef_sub_sector',
          'domain',
          'sub_domain',
          'pillar',
          'outcome',
          'indicator_code',
        ])
      : Promise.resolve({ data: [], error: null }),
    fetchCounty
      ? buildTableQuery('county_indicators', COUNTY_INDICATOR_COLS, [
          'name',
          'canonical_sector',
          'mtef_sector',
          'mtef_sub_sector',
          'domain',
          'sub_domain',
          'pillar',
          'outcome',
          'output_name',
          'county_name_canonical',
          'indicator_code',
        ])
      : Promise.resolve({ data: [], error: null }),
  ]);

  const rawRows = [
    ...(!natRes?.error && Array.isArray(natRes?.data) ? natRes.data : []),
    ...(!ctyRes?.error && Array.isArray(ctyRes?.data) ? ctyRes.data : []),
  ];

  const normalized = [];
  for (const r of rawRows) {
    const item = normalizeExplorerRow(r, yearStart, yearEnd);
    if (!item) continue;
    if (
      !matchesIdOrNameFilter(
        item,
        resolvedDomainNames,
        ['domain_id', 'domain'],
        ['domain_name', 'canonical_sector', 'mtef_sector', 'sector']
      )
    ) {
      continue;
    }
    if (
      !matchesIdOrNameFilter(
        item,
        resolvedSubdomainKeys,
        ['subdomain_id', 'sub_domain_code'],
        ['subdomain_name', 'sub_domain', 'mtef_sub_sector', 'sub_sector']
      )
    ) {
      continue;
    }
    if (Array.isArray(sourceMcdas) && sourceMcdas.length > 0) {
      const srcSet = new Set(sourceMcdas.map((s) => String(s).trim().toLowerCase()));
      if (!srcSet.has(String(item.source_mcda || '').trim().toLowerCase())) continue;
    }
    if (Array.isArray(pillars) && pillars.length > 0) {
      const pilSet = new Set(pillars.map((p) => String(p).trim().toLowerCase()));
      if (!pilSet.has(String(item.pillar || '').trim().toLowerCase())) continue;
    }
    normalized.push(item);
  }

  const levelCounts = getEntityLevelCounts(normalized);

  const activeLevelSet =
    Array.isArray(entityLevels) && entityLevels.length > 0
      ? new Set(entityLevels.map((lvl) => normalizeGranularityToEntityLevel(lvl, lvl).toLowerCase()))
      : null;

  const filtered = activeLevelSet
    ? normalized.filter((item) => activeLevelSet.has(String(item.entity_level || 'National').toLowerCase()))
    : normalized;

  const dir = String(sortOrder || 'desc').toLowerCase() === 'asc' ? 1 : -1;
  filtered.sort((a, b) => {
    if (sortBy === 'name') {
      return dir * String(a.name || '').localeCompare(String(b.name || ''));
    }
    if (sortBy === 'year') {
      return dir * ((Number(a.year) || 0) - (Number(b.year) || 0));
    }
    if (sortBy === 'source') {
      return dir * String(a.source_mcda || '').localeCompare(String(b.source_mcda || ''));
    }
    // Relevance: prioritize exact query match, then observation richness, then latest year
    if (terms.length > 0) {
      const aName = String(a.name || '').toLowerCase();
      const bName = String(b.name || '').toLowerCase();
      const aScore = terms.reduce((s, t) => s + (aName.includes(t) ? 2 : 0), 0);
      const bScore = terms.reduce((s, t) => s + (bName.includes(t) ? 2 : 0), 0);
      if (bScore !== aScore) return bScore - aScore;
    }
    const yDiff = (Number(b.year) || 0) - (Number(a.year) || 0);
    if (yDiff !== 0) return yDiff;
    return String(a.name || '').localeCompare(String(b.name || ''));
  });

  const totalCount = filtered.length;
  const pageSlice = filtered.slice(offset, offset + limit).map((row) => ({
    ...row,
    total_count: totalCount,
  }));

  return {
    data: pageSlice,
    totalCount,
    levelCounts,
  };
}

export async function getIndicatorSeriesCore(supabase, indicatorId, countyCode = null) {
  if (!supabase || typeof supabase.from !== 'function' || !indicatorId) return [];
  const safeId = sanitizeToken(indicatorId);
  if (!safeId) return [];

  const cols = countyCode ? COUNTY_INDICATOR_COLS : NATIONAL_INDICATOR_COLS;
  const querySingleTable = async (tableName, selectCols, applyCounty) => {
    let q = supabase
      .from(tableName)
      .select(selectCols)
      .or(`id.eq.${safeId},indicator_code.eq.${safeId},name.eq.${safeId}`)
      .not('is_hidden', 'is', true);
    if (applyCounty && countyCode) {
      q = q.eq('county_code', countyCode);
    }
    const { data, error } = await q.limit(50);
    return !error && Array.isArray(data) ? data : [];
  };

  let rows = [];
  if (countyCode) {
    rows = await querySingleTable('county_indicators', COUNTY_INDICATOR_COLS, true);
  } else {
    const [natRows, ctyRows] = await Promise.all([
      querySingleTable('national_indicators', NATIONAL_INDICATOR_COLS, false),
      querySingleTable('county_indicators', COUNTY_INDICATOR_COLS, false),
    ]);
    rows = [...natRows, ...ctyRows];
  }

  if (rows.length === 0) {
    // Secondary fallback: try name equality without strict UUID id eq (in case id eq fails on UUID column when safeId isn't UUID)
    const tables = countyCode ? [['county_indicators', COUNTY_INDICATOR_COLS]] : [['national_indicators', NATIONAL_INDICATOR_COLS], ['county_indicators', COUNTY_INDICATOR_COLS]];
    for (const [tbl, tblCols] of tables) {
      const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(safeId);
      let q = supabase.from(tbl).select(tblCols).not('is_hidden', 'is', true);
      q = isUuid ? q.eq('id', safeId) : q.or(`indicator_code.eq.${safeId},name.eq.${safeId}`);
      if (tbl === 'county_indicators' && countyCode) q = q.eq('county_code', countyCode);
      const { data, error } = await q.limit(30);
      if (!error && Array.isArray(data) && data.length > 0) {
        rows.push(...data);
      }
    }
  }

  const expanded = expandWideAndLongObservations(rows, { timeScope: { mode: 'auto' } });
  return expanded
    .map((pt) => ({
      ...pt,
      value: pt.numericValue ?? pt.value,
    }))
    .filter((pt) => pt.year && pt.value !== null && pt.value !== undefined)
    .sort((a, b) => a.year - b.year);
}

export async function getDomainTreeCore(supabase) {
  if (!supabase || typeof supabase.from !== 'function') return [];

  const [natRes, ctyRes, domRes, subRes] = await Promise.all([
    supabase.from('national_indicators').select('domain, sub_domain, sub_domain_code, canonical_sector, mtef_sector, mtef_sub_sector').not('is_hidden', 'is', true).limit(1000),
    supabase.from('county_indicators').select('domain, sub_domain, sub_domain_code, canonical_sector, mtef_sector, mtef_sub_sector').not('is_hidden', 'is', true).limit(1500),
    supabase.from('domains').select('id, code, name').limit(100),
    supabase.from('subdomains').select('id, domain_id, code, name').limit(300),
  ]);

  const rows = [
    ...(!natRes?.error && Array.isArray(natRes?.data) ? natRes.data : []),
    ...(!ctyRes?.error && Array.isArray(ctyRes?.data) ? ctyRes.data : []),
  ];

  const countsByKey = new Map();
  for (const r of rows) {
    const dom = r.domain || r.canonical_sector || r.mtef_sector || 'General';
    const sub = r.sub_domain || r.mtef_sub_sector || 'General';
    const subCode = r.sub_domain_code || sub;
    const key = `${dom}||${sub}`;
    if (!countsByKey.has(key)) {
      countsByKey.set(key, {
        domain_id: dom,
        domain_code: dom,
        domain_name: dom,
        subdomain_id: subCode,
        subdomain_code: subCode,
        subdomain_name: sub,
        indicator_count: 0,
      });
    }
    countsByKey.get(key).indicator_count++;
  }

  if (countsByKey.size > 0) {
    return Array.from(countsByKey.values()).sort(
      (a, b) => a.domain_name.localeCompare(b.domain_name) || a.subdomain_name.localeCompare(b.subdomain_name)
    );
  }

  const domMap = new Map((domRes?.data || []).map((d) => [d.id, d]));
  return (subRes?.data || []).map((s) => {
    const d = domMap.get(s.domain_id) || {};
    return {
      domain_id: d.id || s.domain_id,
      domain_code: d.code || d.name || '',
      domain_name: d.name || 'General',
      subdomain_id: s.id,
      subdomain_code: s.code || s.name,
      subdomain_name: s.name,
      indicator_count: 0,
    };
  });
}

export async function getCountiesWithCountsCore(supabase) {
  if (!supabase || typeof supabase.from !== 'function') return [];
  const [countiesRes, ctyRes] = await Promise.all([
    supabase.from('counties').select('id, code, name').order('code', { ascending: true }).limit(60),
    supabase.from('county_indicators').select('county_code, county_name_canonical').not('is_hidden', 'is', true).limit(2000),
  ]);

  const countByCode = new Map();
  const countByName = new Map();
  for (const r of !ctyRes?.error && Array.isArray(ctyRes?.data) ? ctyRes.data : []) {
    if (r.county_code) countByCode.set(r.county_code, (countByCode.get(r.county_code) || 0) + 1);
    if (r.county_name_canonical) {
      const k = r.county_name_canonical.toLowerCase();
      countByName.set(k, (countByName.get(k) || 0) + 1);
    }
  }

  if (!countiesRes?.error && Array.isArray(countiesRes?.data) && countiesRes.data.length > 0) {
    return countiesRes.data.map((c) => ({
      id: c.id,
      code: c.code,
      name: c.name,
      count: countByCode.get(c.code) || countByName.get(String(c.name || '').toLowerCase()) || 0,
    }));
  }

  const fallback = new Map();
  for (const r of !ctyRes?.error && Array.isArray(ctyRes?.data) ? ctyRes.data : []) {
    const code = r.county_code || r.county_name_canonical;
    if (!code) continue;
    if (!fallback.has(code)) {
      fallback.set(code, { code: r.county_code || code, name: r.county_name_canonical || code, count: 0 });
    }
    fallback.get(code).count++;
  }
  return Array.from(fallback.values()).sort((a, b) => String(a.name).localeCompare(String(b.name)));
}

export async function getSubcountiesForCountyCore(supabase, countyCode) {
  if (!supabase || typeof supabase.from !== 'function' || !countyCode) return [];
  const { data, error } = await supabase
    .from('subcounties')
    .select('id, code, name, county_code')
    .eq('county_code', countyCode)
    .order('name', { ascending: true })
    .limit(100);
  if (!error && Array.isArray(data) && data.length > 0) return data;

  const { data: ctyRows } = await supabase
    .from('county_indicators')
    .select('subcounty_code, subcounty_name')
    .eq('county_code', countyCode)
    .not('subcounty_name', 'is', null)
    .limit(500);
  const map = new Map();
  for (const r of ctyRows || []) {
    const key = r.subcounty_code || r.subcounty_name;
    if (key && !map.has(key)) {
      map.set(key, { code: r.subcounty_code || key, name: r.subcounty_name || key, county_code: countyCode });
    }
  }
  return Array.from(map.values());
}

export async function getWardsForSubcountyCore(supabase, subcountyCode) {
  if (!supabase || typeof supabase.from !== 'function' || !subcountyCode) return [];
  const { data, error } = await supabase
    .from('wards')
    .select('id, code, name, subcounty_code')
    .eq('subcounty_code', subcountyCode)
    .order('name', { ascending: true })
    .limit(100);
  if (!error && Array.isArray(data) && data.length > 0) return data;

  const { data: ctyRows } = await supabase
    .from('county_indicators')
    .select('ward_code, ward_name')
    .eq('subcounty_code', subcountyCode)
    .not('ward_name', 'is', null)
    .limit(500);
  const map = new Map();
  for (const r of ctyRows || []) {
    const key = r.ward_code || r.ward_name;
    if (key && !map.has(key)) {
      map.set(key, { code: r.ward_code || key, name: r.ward_name || key, subcounty_code: subcountyCode });
    }
  }
  return Array.from(map.values());
}

export async function getDomainOptionsCore(supabase) {
  if (!supabase || typeof supabase.from !== 'function') return [];
  const [natRes, ctyRes] = await Promise.all([
    supabase.from('national_indicators').select('domain, canonical_sector, mtef_sector').not('is_hidden', 'is', true).limit(1000),
    supabase.from('county_indicators').select('domain, canonical_sector, mtef_sector').not('is_hidden', 'is', true).limit(1500),
  ]);
  const counts = new Map();
  for (const r of [...(natRes?.data || []), ...(ctyRes?.data || [])]) {
    const name = r.domain || r.canonical_sector || r.mtef_sector;
    if (!name) continue;
    counts.set(name, (counts.get(name) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([name, count]) => ({ id: name, name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

export async function getYearOptionsCore(supabase) {
  if (!supabase || typeof supabase.from !== 'function') return [];
  const [natRes, ctyRes] = await Promise.all([
    supabase.from('national_indicators').select('min_year, max_actual_year, latest_actual_year, latest_target_year, baseline_year').not('is_hidden', 'is', true).limit(600),
    supabase.from('county_indicators').select('latest_actual_year, latest_target_year, baseline_year').not('is_hidden', 'is', true).limit(1000),
  ]);
  const counts = new Map();
  for (const r of [...(natRes?.data || []), ...(ctyRes?.data || [])]) {
    const yrs = [r.min_year, r.max_actual_year, r.latest_actual_year, r.latest_target_year, r.baseline_year].filter(Boolean);
    for (const y of new Set(yrs)) {
      const num = Number(y);
      if (Number.isInteger(num) && num >= 1960 && num <= 2030) {
        counts.set(num, (counts.get(num) || 0) + 1);
      }
    }
  }
  return Array.from(counts.entries())
    .map(([year, count]) => ({ year, count }))
    .sort((a, b) => b.year - a.year);
}

export async function getSourceOptionsCore(supabase) {
  if (!supabase || typeof supabase.from !== 'function') return [];
  const [natRes, ctyRes] = await Promise.all([
    supabase.from('national_indicators').select('data_source, metadata').not('is_hidden', 'is', true).limit(600),
    supabase.from('county_indicators').select('data_source, raw_row_json').not('is_hidden', 'is', true).limit(1000),
  ]);
  const counts = new Map();
  for (const r of [...(natRes?.data || []), ...(ctyRes?.data || [])]) {
    const hydrated = hydrateIndicatorRow(r);
    const src = hydrated.source_mcda;
    if (!src) continue;
    counts.set(src, (counts.get(src) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([source_mcda, count]) => ({ source_mcda, count }))
    .sort((a, b) => b.count - a.count || a.source_mcda.localeCompare(b.source_mcda));
}

export async function getPillarOptionsCore(supabase) {
  if (!supabase || typeof supabase.from !== 'function') return [];
  const [natRes, ctyRes] = await Promise.all([
    supabase.from('national_indicators').select('pillar').not('is_hidden', 'is', true).limit(1000),
    supabase.from('county_indicators').select('pillar').not('is_hidden', 'is', true).limit(1500),
  ]);
  const counts = new Map();
  for (const r of [...(natRes?.data || []), ...(ctyRes?.data || [])]) {
    if (!r.pillar) continue;
    counts.set(r.pillar, (counts.get(r.pillar) || 0) + 1);
  }
  return Array.from(counts.entries())
    .map(([pillar, count]) => ({ pillar, count }))
    .sort((a, b) => b.count - a.count || a.pillar.localeCompare(b.pillar));
}

export async function getIndicatorsForSubdomainCore(
  supabase,
  { subdomainId, entityLevel = null, countyCode = null, limit = 50, offset = 0 } = {}
) {
  const res = await searchExplorerCore(supabase, {
    subdomainIds: subdomainId ? [subdomainId] : [],
    entityLevels: entityLevel ? [entityLevel] : [],
    countyCodes: countyCode ? [countyCode] : [],
    limit,
    offset,
  });
  return res.data;
}

export async function searchByEmbeddingCore(supabase, embedding, threshold = 0.7, limit = 20) {
  if (!supabase || typeof supabase.rpc !== 'function') return [];
  try {
    const { data, error } = await supabase.rpc('search_indicators_scoped', {
      p_metric_query: null,
      p_query_embedding: Array.isArray(embedding) ? `[${embedding.join(',')}]` : embedding,
      p_dataset_scope: 'all',
      p_county: null,
      p_strict_entity_level: null,
      p_indicator_id: null,
      p_year_from: 1960,
      p_year_to: 2030,
      p_limit: limit,
    });
    if (!error && Array.isArray(data)) {
      return data
        .filter((r) => (r.vector_similarity ?? 1) >= threshold)
        .map((r) => normalizeExplorerRow(r))
        .filter(Boolean);
    }
  } catch {
    // Non-fatal fallback
  }
  return [];
}
