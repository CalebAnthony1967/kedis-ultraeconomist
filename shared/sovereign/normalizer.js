/**
 * ============================================================================
 * KEDIS Sovereign Agent — Stage 3: Deduplication, Series_JSON/Wide & Scale Normalizer
 * ============================================================================
 * Eliminates:
 *   1. Missing observations stored in `series_json` ("1960".."2030" / "2013".."2030"),
 *      unpacked `metadata` / `raw_row_json`, legacy wide columns ("1960".."2030"),
 *      summary columns (`latest_actual_*`, `latest_target_*`, `baseline_*`), or long (year, value).
 *   2. Blending historical actuals (< 2025) with projections/targets (>= 2025).
 *   3. Exact duplicate rows across ingestion batches (preferring authoritative sources).
 *   4. Decimal-ratio vs percentage scale corruption (e.g. 0.052 vs 5.2 Per cent).
 * ============================================================================
 */

import { AUTHORITY_WEIGHTS } from './constants.js';

export const NATIONAL_WIDE_YEAR_COLUMNS = Array.from({ length: 71 }, (_, i) => String(1960 + i));
export const WIDE_YEAR_COLUMNS = Array.from({ length: 18 }, (_, i) => String(2013 + i));
export const PROJECTION_START_YEAR = 2025;

const NON_ADDITIVE_RULES = new Set(['avg', 'average', 'weighted_avg', 'none', 'ratio', 'index', 'rate', 'median']);

export function normalizeGranularityToEntityLevel(rawLevel, fallback = 'National') {
  const lower = String(rawLevel || '').trim().toLowerCase();
  if (!lower) return fallback;
  if (lower === 'countywide' || lower === 'county') return 'County';
  if (lower === 'sub-county' || lower === 'subcounty' || lower === 'sub county') return 'Sub-County';
  if (lower === 'ward') return 'Ward';
  if (lower === 'national' || lower === 'country' || lower === 'kenya') return 'National';
  return fallback;
}

function computeIsAdditive(aggregationRule = '', unitCanonical = '') {
  const rule = String(aggregationRule || '').trim().toLowerCase();
  const unit = String(unitCanonical || '').trim().toLowerCase();
  if (NON_ADDITIVE_RULES.has(rule)) return false;
  if (unit.includes('%') || unit.includes('per cent') || unit.includes('percent') || unit.includes('ratio') || unit.includes('index')) {
    return false;
  }
  return true;
}

function getSourceAuthority(sourceName = '', isVerified = false) {
  const lower = String(sourceName || '').toLowerCase();
  let weight = isVerified ? 2 : 0;
  for (const [key, score] of Object.entries(AUTHORITY_WEIGHTS)) {
    if (lower.includes(key)) {
      weight = Math.max(weight, score + (isVerified ? 2 : 0));
    }
  }
  return weight;
}

function normalizeIndicatorTitle(name = '') {
  return String(name)
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/\(\s+/g, '(')
    .replace(/\s+\)/g, ')')
    .replace(/\s*\(/g, ' (')
    .trim();
}

export function parseNumericValue(rawVal) {
  if (rawVal === null || rawVal === undefined || rawVal === '' || typeof rawVal === 'boolean') {
    return null;
  }
  const str = String(rawVal).replace(/,/g, '').replace(/%/g, '').trim();
  if (!str || /^(n\/?a|na|null|none|nan|-|—|\.+)$/i.test(str)) {
    return null;
  }
  const numericVal = Number(str);
  return Number.isFinite(numericVal) ? numericVal : null;
}

function safeParseJsonObject(raw) {
  if (!raw) return null;
  if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
  if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
    } catch {
      return null;
    }
  }
  return null;
}

export function parseSeriesJsonMap(rawSeriesJson, strictYearKeys = false) {
  const obj = safeParseJsonObject(rawSeriesJson);
  if (!obj) return [];

  const entries = [];
  for (const [k, v] of Object.entries(obj)) {
    const keyStr = String(k).trim();
    if (strictYearKeys && !/^(19[6-9]\d|20[0-3]\d)$/.test(keyStr)) {
      continue;
    }
    const yr = strictYearKeys ? Number(keyStr) : Number(keyStr.replace(/[^0-9]/g, ''));
    if (!Number.isInteger(yr) || yr < 1900 || yr > 2100) continue;
    if (strictYearKeys && (yr < 1960 || yr > 2030)) continue;
    const num =
      typeof v === 'object' && v !== null
        ? parseNumericValue(v.value ?? v.val ?? v.actual ?? v.target)
        : parseNumericValue(v);
    if (num !== null) {
      entries.push({ year: yr, value: num });
    }
  }
  return entries.sort((a, b) => a.year - b.year);
}

export function hydrateIndicatorRow(row = {}) {
  if (!row || typeof row !== 'object') return row;
  const meta = safeParseJsonObject(row.metadata) || {};
  const rawJson = safeParseJsonObject(row.raw_row_json) || {};

  const hasSubnationalGeo = Boolean(
    row.county_code ||
      row.county_name ||
      row.county_name_canonical ||
      row.county_name_raw ||
      row.subcounty_name ||
      row.ward_name
  );
  const resolvedLevel = row.entity_level
    ? normalizeGranularityToEntityLevel(row.entity_level, hasSubnationalGeo ? 'County' : 'National')
    : row.granularity_tier
    ? normalizeGranularityToEntityLevel(row.granularity_tier, hasSubnationalGeo ? 'County' : 'National')
    : hasSubnationalGeo
    ? 'County'
    : 'National';

  const countyName =
    row.county_name ||
    row.county_name_canonical ||
    row.county_name_raw ||
    meta.county_name ||
    rawJson.County ||
    rawJson.county_name ||
    null;

  const sector =
    row.sector ||
    row.canonical_sector ||
    row.mtef_sector ||
    row.domain ||
    meta.canonical_sector ||
    meta.mtef_sector ||
    rawJson['MTEF Sector'] ||
    'General';

  const subSector =
    row.sub_sector ||
    row.mtef_sub_sector ||
    row.sub_domain ||
    meta.mtef_sub_sector ||
    meta.sub_domain ||
    rawJson['MTEF Sub Sector'] ||
    null;

  const unitCanonical =
    row.unit_canonical ||
    row.unit_raw ||
    row.unit ||
    meta.unit_canonical ||
    meta.Unit ||
    rawJson.Unit ||
    '';

  const unitRaw = row.unit_raw || row.unit || unitCanonical || '';

  const sourceMcda =
    row.source_mcda ||
    row.data_source ||
    meta.data_source ||
    meta['Data Source'] ||
    meta.source ||
    rawJson['Data Source'] ||
    rawJson.data_source ||
    (resolvedLevel === 'National' ? 'KNBS' : 'County Government');

  return {
    ...row,
    metadata: Object.keys(meta).length > 0 ? meta : row.metadata,
    raw_row_json: Object.keys(rawJson).length > 0 ? rawJson : row.raw_row_json,
    indicator_id: row.indicator_id || row.indicator_code || row.id || null,
    indicator_code: row.indicator_code || row.indicator_id || null,
    entity_level: resolvedLevel,
    granularity_tier: row.granularity_tier || (resolvedLevel === 'County' ? 'Countywide' : resolvedLevel),
    county_name: countyName,
    sector,
    canonical_sector: row.canonical_sector || row.sector || row.mtef_sector || null,
    sub_sector: subSector,
    pillar: row.pillar || meta.Pillar || rawJson.Pillar || 'Economic',
    outcome: row.outcome || meta.Outcome || rawJson.Outcome || null,
    unit: row.unit || unitCanonical,
    unit_raw: unitRaw,
    unit_canonical: unitCanonical,
    source_mcda: sourceMcda,
    data_source: row.data_source || sourceMcda,
    indicator_description:
      row.indicator_description ||
      row.outcome ||
      row.output_name ||
      meta.outcome ||
      meta.Outcome ||
      rawJson.Outcome ||
      null,
  };
}

export function expandWideAndLongObservations(records = [], plan = {}) {
  if (!Array.isArray(records) || records.length === 0) return [];

  const yearStart = plan?.timeScope?.start ? Number(plan.timeScope.start) : null;
  const yearEnd = plan?.timeScope?.end ? Number(plan.timeScope.end) : null;
  const expanded = [];

  for (const rawRow of records) {
    const row = hydrateIndicatorRow(rawRow);
    const baseYear = row?.year ? Number(row.year) : null;
    const baseVal = parseNumericValue(row?.value);
    const seenYearsForRow = new Set();

    // 1. Long (year, value) observation
    if (baseYear && Number.isFinite(baseYear) && baseVal !== null) {
      const inRange = (!yearStart || baseYear >= yearStart) && (!yearEnd || baseYear <= yearEnd);
      if (inRange) {
        seenYearsForRow.add(baseYear);
        expanded.push({
          ...row,
          year: baseYear,
          value: baseVal,
          series_type: baseYear >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual',
          source_format: 'long',
        });
      }
    }

    // 2. JSON series map (`series_json` across 1960–2030 National or 2013–2030 County)
    const seriesEntries = parseSeriesJsonMap(row?.series_json, false);
    for (const pt of seriesEntries) {
      if (seenYearsForRow.has(pt.year)) continue;
      if ((yearStart && pt.year < yearStart) || (yearEnd && pt.year > yearEnd)) continue;
      seenYearsForRow.add(pt.year);
      expanded.push({
        ...row,
        year: pt.year,
        value: pt.value,
        series_type: pt.year >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual',
        source_format: 'series_json',
      });
    }

    // 3. Unpacked `metadata` year keys (when National ingestion stored year values in metadata)
    const metadataSeries = parseSeriesJsonMap(row?.metadata, true);
    for (const pt of metadataSeries) {
      if (seenYearsForRow.has(pt.year)) continue;
      if ((yearStart && pt.year < yearStart) || (yearEnd && pt.year > yearEnd)) continue;
      seenYearsForRow.add(pt.year);
      expanded.push({
        ...row,
        year: pt.year,
        value: pt.value,
        series_type: pt.year >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual',
        source_format: 'metadata_series',
      });
    }

    // 4. Unpacked `raw_row_json` year keys
    const rawRowSeries = parseSeriesJsonMap(row?.raw_row_json, true);
    for (const pt of rawRowSeries) {
      if (seenYearsForRow.has(pt.year)) continue;
      if ((yearStart && pt.year < yearStart) || (yearEnd && pt.year > yearEnd)) continue;
      seenYearsForRow.add(pt.year);
      expanded.push({
        ...row,
        year: pt.year,
        value: pt.value,
        series_type: pt.year >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual',
        source_format: 'raw_row_series',
      });
    }

    // 5. Legacy / test wide year columns ("1960".."2030")
    for (const col of NATIONAL_WIDE_YEAR_COLUMNS) {
      const yr = Number(col);
      if (seenYearsForRow.has(yr)) continue;
      if ((yearStart && yr < yearStart) || (yearEnd && yr > yearEnd)) continue;
      const wideVal = parseNumericValue(row?.[col]);
      if (wideVal !== null) {
        seenYearsForRow.add(yr);
        expanded.push({
          ...row,
          year: yr,
          value: wideVal,
          series_type: yr >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual',
          source_format: 'wide',
        });
      }
    }

    // 6. Fallback summary values (latest_actual_*, latest_target_*, baseline_*)
    const actualYr = row?.latest_actual_year ? Number(row.latest_actual_year) : null;
    const actualVal = parseNumericValue(row?.latest_actual_value);
    if (
      actualYr &&
      actualVal !== null &&
      !seenYearsForRow.has(actualYr) &&
      (!yearStart || actualYr >= yearStart) &&
      (!yearEnd || actualYr <= yearEnd)
    ) {
      seenYearsForRow.add(actualYr);
      expanded.push({
        ...row,
        year: actualYr,
        value: actualVal,
        series_type: actualYr >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual',
        source_format: 'summary_actual',
      });
    }

    const targetYr = row?.latest_target_year ? Number(row.latest_target_year) : null;
    const targetVal = parseNumericValue(row?.latest_target_value);
    if (
      targetYr &&
      targetVal !== null &&
      !seenYearsForRow.has(targetYr) &&
      (!yearStart || targetYr >= yearStart) &&
      (!yearEnd || targetYr <= yearEnd)
    ) {
      seenYearsForRow.add(targetYr);
      expanded.push({
        ...row,
        year: targetYr,
        value: targetVal,
        series_type: 'projection_or_target',
        source_format: 'summary_target',
      });
    }

    const baseLineYr = row?.baseline_year ? Number(row.baseline_year) : null;
    const baseLineVal = parseNumericValue(row?.baseline_value);
    if (
      baseLineYr &&
      baseLineVal !== null &&
      !seenYearsForRow.has(baseLineYr) &&
      (!yearStart || baseLineYr >= yearStart) &&
      (!yearEnd || baseLineYr <= yearEnd)
    ) {
      seenYearsForRow.add(baseLineYr);
      expanded.push({
        ...row,
        year: baseLineYr,
        value: baseLineVal,
        series_type: baseLineYr >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual',
        source_format: 'summary_baseline',
      });
    }

    if (seenYearsForRow.size === 0 && baseYear) {
      const inRange = (!yearStart || baseYear >= yearStart) && (!yearEnd || baseYear <= yearEnd);
      if (inRange) {
        expanded.push({
          ...row,
          year: baseYear,
          series_type: baseYear >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual',
          source_format: 'long',
        });
      }
    }
  }

  return expanded;
}

export function normalizeAndDeduplicate(records = [], plan = {}) {
  if (!Array.isArray(records) || records.length === 0) {
    return {
      cleanRecords: [],
      removedDuplicates: 0,
      scaleAnomaliesRemoved: 0,
      latestYear: null,
      earliestYear: null,
    };
  }

  const expanded = expandWideAndLongObservations(records, plan);
  const parsed = expanded.map((r) => {
    const numericVal = parseNumericValue(r.value);
    const yr = r.year ? Number(r.year) : null;
    const unitCanonical = r.unit_canonical || r.unit_raw || r.unit || '';
    const aggRule = r.aggregation_rule || null;
    return {
      ...r,
      numericValue: numericVal,
      year: yr,
      unit: r.unit || unitCanonical,
      unit_canonical: unitCanonical,
      aggregation_rule: aggRule,
      is_additive: computeIsAdditive(aggRule, unitCanonical),
      series_type: r.series_type || (yr && yr >= PROJECTION_START_YEAR ? 'projection_or_target' : 'actual'),
      canonicalKey: normalizeIndicatorTitle(r.name),
      authority: getSourceAuthority(r.source_mcda || r.data_source, r.is_verified),
    };
  });

  const bucketMap = new Map();
  for (const row of parsed) {
    const geoKey = `${row.entity_level || 'National'}||${row.granularity_tier || ''}||${row.county_code || row.county_name || 'KE'}||${row.subcounty_name || ''}||${row.ward_name || ''}`;
    const bucketKey = `${row.canonicalKey}||${row.year || 'NA'}||${geoKey}`;
    if (!bucketMap.has(bucketKey)) {
      bucketMap.set(bucketKey, []);
    }
    bucketMap.get(bucketKey).push(row);
  }

  let removedDuplicates = 0;
  let scaleAnomaliesRemoved = 0;
  const deduped = [];

  for (const [, group] of bucketMap.entries()) {
    if (group.length === 1) {
      deduped.push(group[0]);
      continue;
    }

    const numericValues = group.map((g) => g.numericValue).filter((v) => v !== null);
    let filteredGroup = group;

    if (numericValues.length >= 2) {
      const hasPercentUnit = group.some((g) => /per\s*cent|%/i.test(String(g.unit_canonical || g.unit || '')));
      if (hasPercentUnit) {
        const hasScalePair = numericValues.some((small) =>
          small > 0 && small < 1 && numericValues.some((large) => Math.abs(small * 100 - large) < 0.05)
        );
        if (hasScalePair) {
          const kept = group.filter(
            (g) => g.numericValue === null || !(g.numericValue > 0 && g.numericValue < 1 && numericValues.some((large) => Math.abs(g.numericValue * 100 - large) < 0.05))
          );
          if (kept.length > 0) {
            scaleAnomaliesRemoved += group.length - kept.length;
            filteredGroup = kept;
          }
        }
      }
    }

    filteredGroup.sort((a, b) => {
      if (b.authority !== a.authority) return b.authority - a.authority;
      if (a.source_format !== b.source_format) {
        const rank = {
          long: 0,
          series_json: 1,
          wide: 2,
          metadata_series: 3,
          raw_row_series: 4,
          summary_actual: 5,
          summary_target: 6,
          summary_baseline: 7,
        };
        return (rank[a.source_format] ?? 8) - (rank[b.source_format] ?? 8);
      }
      if (Boolean(b.spi) !== Boolean(a.spi)) return b.spi ? 1 : -1;
      if ((b.numericValue !== null) !== (a.numericValue !== null)) return b.numericValue !== null ? 1 : -1;
      return 0;
    });

    deduped.push(filteredGroup[0]);
    removedDuplicates += filteredGroup.length - 1;
  }

  const isLatestMode = plan.timeScope?.mode === 'latest' || (plan.intent === 'point_value' && !plan.timeScope?.start);
  deduped.sort((a, b) => {
    const yA = a.year || 0;
    const yB = b.year || 0;
    return isLatestMode ? yB - yA : yA - yB;
  });

  const validYears = deduped.map((r) => r.year).filter(Boolean);
  const latestYear = validYears.length > 0 ? Math.max(...validYears) : null;
  const earliestYear = validYears.length > 0 ? Math.min(...validYears) : null;

  return {
    cleanRecords: deduped,
    removedDuplicates,
    scaleAnomaliesRemoved,
    latestYear,
    earliestYear,
  };
}