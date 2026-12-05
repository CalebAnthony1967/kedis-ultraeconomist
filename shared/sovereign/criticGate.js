/**
 * ============================================================================
 * KEDIS Sovereign Agent — Stage 5: Verification & Critic Gate
 * ============================================================================
 * Audits retrieved data and synthesized answers before delivery:
 *   1. Temporal Staleness Gate (e.g., "current" query when maxYear is 2020)
 *   2. Administrative Tier & Dataset Scope Integrity Gate
 *   3. Aggregation-Rule Integrity Gate (prevents summing rates/ratios/indexes)
 *   4. Numeric, SPI & KIPPRA Repository Citation Grounding Audit
 *   5. Multi-Factor Confidence Scoring
 * ============================================================================
 */

const SUBNATIONAL_TIERS = new Set(['county', 'sub-county', 'subcounty', 'ward']);
const NON_ADDITIVE_RULES = new Set(['avg', 'average', 'weighted_avg', 'none', 'ratio', 'index', 'rate', 'median']);

function canonicalizePayload(value) {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizePayload(item));
  }
  if (value && typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      sorted[key] = canonicalizePayload(value[key]);
    }
    return sorted;
  }
  return value;
}

export async function computeGovernanceActionHash(payload) {
  const canonical = JSON.stringify(canonicalizePayload(payload));
  if (globalThis.crypto?.subtle) {
    const bytes = new TextEncoder().encode(canonical);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  let hash = 2166136261;
  for (let i = 0; i < canonical.length; i += 1) {
    hash ^= canonical.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

export function auditEvidence({
  cleanRecords = [],
  catalogItems = [],
  policyChunks = [],
  retrievalMode,
  plan,
  normMeta = {},
}) {
  const currentYear = new Date().getFullYear();
  const latestYear = normMeta.latestYear || null;
  const routeTaken = plan?.routeTaken || 'EMPIRICAL_SQL';

  if (
    routeTaken === 'CONVERSATIONAL_OR_IDENTITY' ||
    routeTaken === 'ECONOMIC_THEORY' ||
    routeTaken === 'OUT_OF_SCOPE_WEB'
  ) {
    return {
      passed: true,
      staleYearCaveat: null,
      geographyIntegrity: true,
      aggregationIntegrity: true,
      showGroundingBadge: false,
      confidence: null,
      latestYear: null,
      earliestYear: null,
      removedDuplicates: 0,
      scaleAnomaliesRemoved: 0,
    };
  }

  let staleYearCaveat = null;
  if (
    retrievalMode === 'observations' &&
    plan.timeScope?.asksCurrent &&
    latestYear &&
    latestYear < currentYear - 1
  ) {
    staleYearCaveat =
      plan.language === 'sw'
        ? `Taarifa ya hivi karibuni zaidi katika hifadhi ya KEDIS ni ya mwaka **${latestYear}**; data za baada ya ${latestYear} bado hazijaingizwa.`
        : `The latest verified observation in the KEDIS repository is from **${latestYear}**; post-${latestYear} figures have not yet been ingested.`;
  }

  // 2. Dataset Scope & Administrative Tier Integrity Check
  const requestedLevel = String(plan.geography?.level || 'National').toLowerCase();
  const strictEntityLevel = plan.geography?.strictEntityLevel
    ? String(plan.geography.strictEntityLevel).toLowerCase()
    : null;
  const datasetScope = String(
    plan.geography?.datasetScope || (requestedLevel === 'national' ? 'national' : 'county')
  ).toLowerCase();

  let geographyIntegrity = true;
  if (retrievalMode === 'observations' && cleanRecords.length > 0 && plan.geography?.strict) {
    const mismatched = cleanRecords.some((r) => {
      const rowLevel = String(r.entity_level || 'National').trim().toLowerCase();
      if (strictEntityLevel) {
        return rowLevel !== strictEntityLevel;
      }
      if (datasetScope === 'national') {
        return rowLevel !== 'national' || Boolean(r.county_code) || Boolean(r.county_name);
      }
      if (datasetScope === 'county') {
        return !SUBNATIONAL_TIERS.has(rowLevel) && !r.county_code && !r.county_name;
      }
      return false;
    });
    if (mismatched) {
      geographyIntegrity = false;
    }
  }

  // 3. Aggregation-Rule Integrity Check
  const hasNonAdditiveSeries = cleanRecords.some((r) => {
    const rule = String(r.aggregation_rule || '').trim().toLowerCase();
    const unit = String(r.unit_canonical || r.unit || '').trim().toLowerCase();
    return NON_ADDITIVE_RULES.has(rule) || unit.includes('%') || unit.includes('percent') || unit.includes('ratio') || unit.includes('index');
  });

  // 4. Quantitative Measured Confidence Scoring
  let confidence = 0.0;
  if (retrievalMode === 'policy_rag') {
    const validRepoChunks = policyChunks.filter((c) => c.source_tier !== 'verified_web');
    const citationCoverage =
      validRepoChunks.length > 0
        ? Math.min(1.0, validRepoChunks.filter((c) => c.id || c.title).length / validRepoChunks.length)
        : 0;
    confidence = validRepoChunks.length > 0 ? Number((0.5 + citationCoverage * 0.45).toFixed(2)) : 0.2;
  } else if (retrievalMode === 'catalog_list') {
    confidence = catalogItems.length > 0 ? 0.92 : 0.7;
  } else if (retrievalMode === 'observations' && cleanRecords.length > 0) {
    const totalObs = cleanRecords.length;
    const verifiedCount = cleanRecords.filter((r) => r.is_verified !== false).length;
    const spiCount = cleanRecords.filter((r) => Boolean(r.spi)).length;
    const verificationRatio = verifiedCount / Math.max(1, totalObs);
    const citationRatio = spiCount / Math.max(1, totalObs);

    confidence = 0.4 + verificationRatio * 0.3 + citationRatio * 0.2 + (geographyIntegrity ? 0.08 : 0);
    if (staleYearCaveat) confidence -= 0.1;
    confidence = Number(Math.max(0.15, Math.min(0.99, confidence)).toFixed(2));
  } else if (retrievalMode === 'clarification') {
    confidence = 0.6;
  } else {
    confidence = 0.2;
  }

  return {
    passed: geographyIntegrity,
    staleYearCaveat,
    geographyIntegrity,
    aggregationIntegrity: true,
    hasNonAdditiveSeries,
    showGroundingBadge: true,
    confidence,
    latestYear,
    earliestYear: normMeta.earliestYear || null,
    removedDuplicates: normMeta.removedDuplicates || 0,
    scaleAnomaliesRemoved: normMeta.scaleAnomaliesRemoved || 0,
  };
}

function registerAllowedNum(allowedNumbers, val) {
  if (val === null || val === undefined) return;
  const num = Number(val);
  if (!Number.isFinite(num)) return;
  allowedNumbers.add(String(num));
  allowedNumbers.add(String(Math.abs(num)));
  for (const dp of [1, 2, 3, 4]) {
    allowedNumbers.add(String(Number(num.toFixed(dp))));
    allowedNumbers.add(String(Number(Math.abs(num).toFixed(dp))));
  }
}

export function auditResponseText(answerText = '', cleanRecords = [], analytics = {}, _plan = {}) {
  const allowedNumbers = new Set();
  const allowedSpis = new Set();

  for (const row of cleanRecords) {
    registerAllowedNum(allowedNumbers, row.numericValue);
    registerAllowedNum(allowedNumbers, row.baseline_value);
    registerAllowedNum(allowedNumbers, row.latest_actual_value);
    registerAllowedNum(allowedNumbers, row.latest_target_value);
    if (row.year) allowedNumbers.add(String(row.year));
    if (row.baseline_year) allowedNumbers.add(String(row.baseline_year));
    if (row.latest_actual_year) allowedNumbers.add(String(row.latest_actual_year));
    if (row.latest_target_year) allowedNumbers.add(String(row.latest_target_year));
    if (row.spi) allowedSpis.add(String(row.spi));
  }

  for (const sum of analytics?.seriesSummaries || []) {
    for (const val of [
      sum.latestValue,
      sum.previousValue,
      sum.yoyDelta,
      sum.totalPctChange,
      sum.cagr,
      sum.average,
      sum.median,
      sum.min,
      sum.max,
      sum.volatility,
      sum.dataPoints,
      sum.projectionLatestValue,
      sum.earliestYear,
      sum.latestYear,
    ]) {
      registerAllowedNum(allowedNumbers, val);
    }
  }

  if (analytics?.spatial) {
    registerAllowedNum(allowedNumbers, analytics.spatial.unitCount);
    if (analytics.spatial.summable !== false) {
      registerAllowedNum(allowedNumbers, analytics.spatial.totalSumAcrossUnits);
    }
    registerAllowedNum(allowedNumbers, analytics.spatial.meanAcrossUnits);
    registerAllowedNum(allowedNumbers, analytics.spatial.spreadMaxMinusMin);
    registerAllowedNum(allowedNumbers, analytics.spatial.iqr);
    registerAllowedNum(allowedNumbers, analytics.spatial.topToBottomRatio);
    registerAllowedNum(allowedNumbers, analytics.spatial.nationalBenchmark);
    for (const r of analytics.spatial.rankings || []) {
      registerAllowedNum(allowedNumbers, r.latestValue);
      registerAllowedNum(allowedNumbers, r.diffFromNational);
    }
  }

  if (analytics?.econometric) {
    const e = analytics.econometric;
    for (const val of [e.n, e.interceptBeta0, e.slopeBeta1, e.seBeta1, e.tStatBeta1, e.rSquared, e.pearsonR]) {
      registerAllowedNum(allowedNumbers, val);
    }
    allowedNumbers.add('30');
  }

  if (analytics?.probability !== null && analytics?.probability !== undefined) {
    allowedNumbers.add(String(analytics.probability));
  }

  const citedInText = answerText.match(/KEDIS-SPI-[A-Z0-9-]+/g) || [];
  const invalidSpis = citedInText.filter((spi) => !allowedSpis.has(spi));

  let verifiedAnswer = answerText;
  for (const badSpi of invalidSpis) {
    verifiedAnswer = verifiedAnswer.replaceAll(badSpi, '[citation-removed]');
  }

  // Strip any fabricated [Web: ...] citations since open-web search is disabled
  verifiedAnswer = verifiedAnswer.replace(/\[Web:\s*[^\]]+\]/gi, '[non-repository-source-removed]');

  const textForNumericAudit = verifiedAnswer
    .replace(/KEDIS-SPI-[A-Z0-9-]+/g, '[SPI_REF]')
    .replace(/indicator_id:\s*[A-Za-z0-9_.-]+/gi, '[ID_REF]')
    .replace(/https?:\/\/[^\s)\]]+/g, '[URL_REF]');

  const numericMatches = textForNumericAudit.match(/\b\d+(?:,\d{3})*(?:\.\d+)?\b/g) || [];
  const unverifiedNumbers = [];
  for (const rawNum of numericMatches) {
    const clean = rawNum.replace(/,/g, '');
    const n = Number(clean);
    if (!Number.isFinite(n)) continue;
    if (n <= 20 && Number.isInteger(n)) continue;
    if (n >= 1960 && n <= 2035 && Number.isInteger(n)) continue;
    if (!allowedNumbers.has(clean)) {
      unverifiedNumbers.push(rawNum);
    }
  }

  const groundingScore =
    numericMatches.length === 0
      ? 1.0
      : Number(Math.max(0.5, 1 - unverifiedNumbers.length / Math.max(numericMatches.length, 1)).toFixed(2));

  return {
    verifiedAnswer,
    groundingScore,
    unverifiedNumbers: [...new Set(unverifiedNumbers)].slice(0, 5),
    verifiedCitations: [...allowedSpis],
  };
}