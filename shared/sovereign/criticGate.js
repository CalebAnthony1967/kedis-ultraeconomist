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
    return (
      NON_ADDITIVE_RULES.has(rule) ||
      /%|per\s*cent|percent|\b(rate|ratio|index|score|share|per\s*1[,.]?000|per\s*100[,.]?000)\b/i.test(unit)
    );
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

export function auditResponseText(answerText = '', cleanRecords = [], analytics = {}, _plan = {}, policyChunks = []) {
  const allowedNumbers = new Set();
  const allowedSpis = new Set();

  for (const chunk of policyChunks || []) {
    if (chunk?.publication_year) allowedNumbers.add(String(chunk.publication_year));
    const chunkNums = String(chunk?.chunk_text || '').match(/\b\d+(?:,\d{3})*(?:\.\d+)?\b/g) || [];
    for (const cn of chunkNums) {
      registerAllowedNum(allowedNumbers, cn.replace(/,/g, ''));
    }
  }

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

  if (analytics?.trendDiagnostics) {
    const td = analytics.trendDiagnostics;
    for (const val of [td.analyzedSeriesCount, td.expandingCount, td.contractingCount, td.stableCount]) {
      registerAllowedNum(allowedNumbers, val);
    }
    for (const sd of td.seriesDiagnostics || []) {
      for (const val of [
        sd.startYear,
        sd.endYear,
        sd.n,
        sd.netDelta,
        sd.pctChange,
        sd.cagr,
        sd.peakYear,
        sd.peakValue,
        sd.troughYear,
        sd.troughValue,
        sd.inflectionYear,
        sd.inflectionDelta,
        sd.firstHalfSlope,
        sd.secondHalfSlope,
        sd.cvPct,
      ]) {
        registerAllowedNum(allowedNumbers, val);
      }
    }
  }

  if (analytics?.causalDrivers) {
    for (const p of analytics.causalDrivers.pairs || []) {
      for (const val of [
        p.n,
        p.overlappingGeosCount,
        p.pearsonR,
        p.rSquared,
        p.slopeBeta1,
        p.seBeta1,
        p.tStatBeta1,
        p.elasticityAtMeans,
        p.lagLeadR,
        p.lagLeadN,
      ]) {
        registerAllowedNum(allowedNumbers, val);
      }
    }
    allowedNumbers.add('30');
  }

  for (const nc of analytics?.nowcasts || []) {
    for (const val of [
      nc.latestActualYear,
      nc.latestActualValue,
      nc.targetYear,
      nc.nowcastValue,
      nc.lowerBound,
      nc.upperBound,
      nc.rmse,
      nc.annualDrift,
      nc.nActuals,
    ]) {
      registerAllowedNum(allowedNumbers, val);
    }
  }

  for (const sc of analytics?.scenarios || []) {
    for (const val of [
      sc.baseYear,
      sc.baseValue,
      sc.horizonStartYear,
      sc.horizonEndYear,
      sc.horizonYears,
      sc.assumedHistAnnualPct,
      sc.shockMagnitudePct,
      sc.downsideDragPct,
      sc.elasticityApplied,
    ]) {
      registerAllowedNum(allowedNumbers, val);
    }
    for (const pt of sc.trajectory || []) {
      for (const val of [pt.year, pt.baseline, pt.moderateUpside, pt.ambitiousUpside, pt.downsideDrag]) {
        registerAllowedNum(allowedNumbers, val);
      }
    }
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
    if (n >= 1960 && n <= 2045 && Number.isInteger(n)) continue;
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

/**
 * Pre-output Semantic Alignment Critic:
 * Verifies entity alignment, topic relevance, allowed computation discipline,
 * and aggregation-rule integrity before presenting answers to the user.
 */
export function verifySemanticAlignment({
  query = '',
  plan = {},
  cleanRecords = [],
  analytics = {},
  policyChunks = [],
  retrievalMode = 'observations',
} = {}) {
  const issues = [];
  const routeTaken = plan?.routeTaken || 'EMPIRICAL_SQL';
  if (['CONVERSATIONAL_OR_IDENTITY', 'ECONOMIC_THEORY', 'OUT_OF_SCOPE_WEB'].includes(routeTaken)) {
    return { passed: true, issues: [], correctionAction: null, clarificationPrompt: null };
  }

  // 1. Check for unintended Policy substitution during pure EMPIRICAL_SQL
  if (
    routeTaken === 'EMPIRICAL_SQL' &&
    retrievalMode === 'no_match' &&
    Array.isArray(policyChunks) &&
    policyChunks.length > 0 &&
    cleanRecords.length === 0
  ) {
    issues.push('policy_substitution_on_empty_empirical');
  }

  // 2. Check Geography Alignment
  const targetCounties = Array.isArray(plan?.geography?.counties)
    ? plan.geography.counties.map((c) => String(c.name || '').toLowerCase()).filter(Boolean)
    : [];
  if (retrievalMode === 'observations' && cleanRecords.length > 0 && targetCounties.length > 0) {
    const matchedCounty = cleanRecords.some((r) => {
      const rc = String(r.county_name || r.county_name_canonical || '').toLowerCase();
      return rc && targetCounties.some((tc) => rc.includes(tc) || tc.includes(rc));
    });
    if (!matchedCounty) {
      issues.push(`entity_mismatch: expected ${targetCounties.join(', ')}`);
    }
  }

  // 3. Check Topic Concept Alignment
  const lockedNames = Array.isArray(plan?.lockedIndicatorNames)
    ? plan.lockedIndicatorNames.map((n) => String(n).toLowerCase()).filter(Boolean)
    : [];
  const concepts = Array.isArray(plan?.topicConcepts)
    ? plan.topicConcepts.map((c) => String(c).toLowerCase()).filter((c) => c.length >= 3)
    : [];
  if (retrievalMode === 'observations' && cleanRecords.length > 0 && (concepts.length > 0 || lockedNames.length > 0)) {
    const matchesLocked =
      lockedNames.length > 0 &&
      cleanRecords.some((r) => lockedNames.includes(String(r.name || '').toLowerCase()));
    if (!matchesLocked && concepts.length > 0) {
      const recordText = cleanRecords
        .slice(0, 12)
        .map((r) => [r.name, r.canonical_sector, r.sector, r.domain, r.sub_domain, r.outcome].filter(Boolean).join(' '))
        .join(' ')
        .toLowerCase();
      const expanded = Array.isArray(plan?.expandedTerms)
        ? plan.expandedTerms.map((t) => String(t).toLowerCase()).filter((t) => t.length >= 3)
        : concepts;
      const anyTopicMatch = [...concepts, ...expanded].some((term) => recordText.includes(term));
      if (!anyTopicMatch) {
        issues.push(`topic_drift: no overlap with [${concepts.slice(0, 4).join(', ')}]`);
      }
    }
  }

  // 4. Check Computation Discipline (no unrequested OLS)
  const allowed = Array.isArray(plan?.allowedComputations) ? plan.allowedComputations : null;
  if (
    analytics?.econometric &&
    allowed &&
    !allowed.includes('ols_regression') &&
    !allowed.includes('correlation') &&
    !allowed.includes('causal_drivers') &&
    !allowed.includes('nowcasting') &&
    !allowed.includes('scenario_simulation')
  ) {
    issues.push('unrequested_econometric_computation');
  }

  // 5. Check Aggregation-Rule Safety on Cross-Entity Summation
  const hasNonAdditive = cleanRecords.some((r) => {
    const rule = String(r.aggregation_rule || '').trim().toLowerCase();
    const unit = String(r.unit_canonical || r.unit || '').trim().toLowerCase();
    return (
      NON_ADDITIVE_RULES.has(rule) ||
      /%|per\s*cent|percent|\b(rate|ratio|index|score|share|per\s*1[,.]?000|per\s*100[,.]?000)\b/i.test(unit)
    );
  });
  if (analytics?.spatial?.totalSumAcrossUnits !== null && analytics?.spatial?.totalSumAcrossUnits !== undefined) {
    if (hasNonAdditive) {
      issues.push('non_additive_sum_violation');
    }
  }
  if (plan?.asksSummation && hasNonAdditive) {
    issues.push('non_additive_sum_requested');
  }

  if (issues.length === 0) {
    return { passed: true, issues: [], correctionAction: null, clarificationPrompt: null };
  }

  const needsClarify = issues.some((i) => i.startsWith('topic_drift'));
  return {
    passed: false,
    issues,
    correctionAction: needsClarify ? 'clarify' : 'sanitize_or_replan',
    clarificationPrompt: needsClarify
      ? `I retrieved data that may not directly match "${query}". Which specific KEDIS indicator would you like me to focus on?`
      : null,
  };
}