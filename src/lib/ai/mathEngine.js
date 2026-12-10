/**
 * ============================================================================
 * AlphaEconomist Math & Statistical Computation Engine (/src/lib/ai/mathEngine.js)
 * ============================================================================
 * Unified adapter delegating to KEDIS Sovereign Stage 3 & Stage 4 engines
 * (`normalizer.js` + `mathEngine.js`) so historical actuals (< 2025) never
 * blend with projections/targets (>= 2025), and unit/aggregation rules stay
 * strictly enforced.
 * ============================================================================
 */

import { normalizeAndDeduplicate } from '../../../shared/sovereign/normalizer.js';
import { computeAnalyticsSummary } from '../../../shared/sovereign/mathEngine.js';

export function computeDataStatistics(records = [], plan = {}) {
  if (!Array.isArray(records) || records.length === 0) return null;

  const { cleanRecords } = normalizeAndDeduplicate(records, plan);
  if (cleanRecords.length === 0) return null;

  const summaryBlock = computeAnalyticsSummary(cleanRecords, plan);
  const summaries = (summaryBlock.seriesSummaries || []).map((s) => ({
    indicator: s.indicator,
    indicatorId: s.indicatorId || null,
    geography: s.geography,
    entityLevel: s.entityLevel || 'National',
    unit: s.unit || '',
    aggregationRule: s.aggregationRule || null,
    summable: s.summable !== false,
    seriesBasis: s.seriesBasis || 'actual',
    latestYear: s.latestYear,
    latestValue: s.latestValue,
    earliestYear: s.earliestYear,
    earliestValue: s.earliestValue,
    pctChange: s.totalPctChange,
    cagr: s.cagr,
    average: s.average,
    median: s.median,
    min: s.min,
    max: s.max,
    volatility: s.volatility,
    dataPointsCount: s.dataPoints,
    projectionLatestYear: s.projectionLatestYear || null,
    projectionLatestValue: s.projectionLatestValue ?? null,
    spi: Array.isArray(s.spis) && s.spis.length > 0 ? s.spis[0] : null,
    spis: s.spis || [],
    source: s.source || 'Kenya National Bureau of Statistics (KNBS)',
  }));

  if (summaries.length === 0) return null;

  return {
    summaries,
    spatial: summaryBlock.spatial || null,
    econometric: summaryBlock.econometric || null,
    totalRecordsEvaluated: cleanRecords.length,
  };
}

export function formatStatisticsMarkdown(stats) {
  if (!stats || !Array.isArray(stats.summaries) || stats.summaries.length === 0) return '';

  let md = `\n### Verified Statistical Computation (Ground Truth — Historical Actuals < 2025):\n`;
  md += `| Indicator | Geography (Tier) | Latest Actual | Earliest Actual | % Change | CAGR | Provenance / SPI |\n`;
  md += `| :--- | :--- | :--- | :--- | :--- | :--- | :--- |\n`;

  for (const s of stats.summaries) {
    const unitSuffix = s.unit ? ` ${s.unit}` : '';
    const latestStr =
      s.latestValue !== null && s.latestValue !== undefined
        ? `${Number(s.latestValue).toLocaleString()}${unitSuffix} (${s.latestYear || 'N/A'})`
        : 'N/A';
    const earliestStr =
      s.earliestYear && s.earliestYear !== s.latestYear && s.earliestValue !== null && s.earliestValue !== undefined
        ? `${Number(s.earliestValue).toLocaleString()} (${s.earliestYear})`
        : '—';
    const changeStr = s.pctChange !== null && s.pctChange !== undefined ? `${s.pctChange > 0 ? '+' : ''}${s.pctChange}%` : 'N/A';
    const cagrStr = s.cagr !== null && s.cagr !== undefined ? `${s.cagr}%` : 'N/A';
    const geoWithTier = s.entityLevel && s.entityLevel !== 'National' ? `${s.geography} (${s.entityLevel})` : s.geography;
    const provenance = s.spi
      ? `${s.source} [SPI: ${s.spi}${s.indicatorId ? ` | indicator_id: ${s.indicatorId}` : ''}]`
      : s.source;

    md += `| ${s.indicator} | ${geoWithTier} | ${latestStr} | ${earliestStr} | ${changeStr} | ${cagrStr} | ${provenance} |\n`;
  }

  return md;
}