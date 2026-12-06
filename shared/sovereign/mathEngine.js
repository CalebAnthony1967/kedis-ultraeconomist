/**
 * ============================================================================
 * KEDIS Sovereign Agent — Stage 4: Deterministic Math, Spatial & Econometric Engine
 * ============================================================================
 * Computes all descriptive statistics, spatial dispersion & rankings, OLS
 * regressions, CAGRs, and chart specifications deterministically in code so
 * the LLM never invents arithmetic. Separates actuals (< 2025) from
 * projections/targets (>= 2025) and enforces `aggregation_rule` / `unit_canonical`
 * + `granularity_tier` guards.
 * ============================================================================
 */

function roundNum(val, decimals = 4) {
  if (val === null || val === undefined || !Number.isFinite(Number(val))) return null;
  return Number(Number(val).toFixed(decimals));
}

function median(sortedVals = []) {
  const n = sortedVals.length;
  if (n === 0) return null;
  const mid = Math.floor(n / 2);
  return n % 2 === 1 ? sortedVals[mid] : (sortedVals[mid - 1] + sortedVals[mid]) / 2;
}

function quantile(sortedVals = [], q = 0.5) {
  const n = sortedVals.length;
  if (n === 0) return null;
  if (n === 1) return sortedVals[0];
  const pos = (n - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sortedVals[lo];
  const frac = pos - lo;
  return sortedVals[lo] * (1 - frac) + sortedVals[hi] * frac;
}

const NON_ADDITIVE_RULES = new Set(['AVG', 'AVERAGE', 'WEIGHTED_AVG', 'NONE', 'RATIO', 'INDEX', 'RATE', 'MEDIAN']);

export function isSummableByRule(rule, unit = '', indicatorName = '') {
  const normRule = String(rule || '').trim().toUpperCase();
  const u = String(unit || '').toLowerCase();
  const nm = String(indicatorName || '').toLowerCase();
  if (NON_ADDITIVE_RULES.has(normRule)) return false;
  if (/(%|per\s*cent|percent|\b(rate|ratio|index|score|share|proportion|per\s*1[,.]?000|per\s*100[,.]?000|per\s*capita)\b)/i.test(u)) {
    return false;
  }
  if (!normRule && /\b(rate|coverage|prevalence|mortality|ratio|index|enrolment\s*rate|attendance\s*rate)\b/i.test(nm)) {
    return false;
  }
  if (normRule === 'SUM') return true;
  if (/\b(number|count|ksh|kes|usd|people|persons|households?|students?|pupils?|classrooms?|tonnes?|tons?|ha|hectares?|km)\b/i.test(u)) {
    return true;
  }
  return Boolean(!normRule && u);
}

export function isComparableByUnit(unitA = '', unitB = '') {
  const a = String(unitA || '').trim().toLowerCase();
  const b = String(unitB || '').trim().toLowerCase();
  if (!a || !b) return true;
  if (a === b) return true;
  const pctA = /%|per\s*cent|percent/.test(a);
  const pctB = /%|per\s*cent|percent/.test(b);
  if (pctA && pctB) return true;
  if (pctA !== pctB) return false;
  return a.replace(/[^a-z0-9]/g, '') === b.replace(/[^a-z0-9]/g, '');
}

function filterDominantGranularityTier(rows = []) {
  const byIndicator = new Map();
  for (const r of rows) {
    const key = r?.name || '__default__';
    if (!byIndicator.has(key)) byIndicator.set(key, []);
    byIndicator.get(key).push(r);
  }
  const filtered = [];
  for (const indRows of byIndicator.values()) {
    const hasCountywide = indRows.some((r) => String(r?.granularity_tier || '').toLowerCase() === 'countywide');
    const hasSubTier = indRows.some((r) => ['ward', 'sub-county', 'subcounty'].includes(String(r?.granularity_tier || '').toLowerCase()));
    if (hasCountywide && hasSubTier) {
      filtered.push(...indRows.filter((r) => String(r?.granularity_tier || '').toLowerCase() === 'countywide'));
    } else {
      filtered.push(...indRows);
    }
  }
  return filtered;
}

export function runBivariateOLS(xs = [], ys = []) {
  const n = xs.length;
  if (n < 3 || ys.length !== n) return null;

  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  let sxx = 0;
  let syy = 0;
  let sxy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    sxx += dx * dx;
    syy += dy * dy;
    sxy += dx * dy;
  }

  if (sxx === 0) return null;

  const beta1 = sxy / sxx;
  const beta0 = meanY - beta1 * meanX;

  let rss = 0;
  for (let i = 0; i < n; i++) {
    const resid = ys[i] - (beta0 + beta1 * xs[i]);
    rss += resid * resid;
  }

  const dof = n - 2;
  const s2 = dof > 0 ? rss / dof : 0;
  const seBeta1 = s2 >= 0 ? Math.sqrt(s2 / sxx) : 0;
  const tStatBeta1 = seBeta1 > 0 ? beta1 / seBeta1 : null;
  const rSquared = syy > 0 ? Math.max(0, Math.min(1, 1 - rss / syy)) : 1;
  const pearsonR = sxx > 0 && syy > 0 ? sxy / Math.sqrt(sxx * syy) : 0;

  const caveats = ['OLS reflects linear statistical association only and does NOT establish causality.'];
  if (n < 30) {
    caveats.push(`Small sample size (n=${n} < 30); interpret standard errors and t-statistics cautiously.`);
  }

  return {
    n,
    interceptBeta0: roundNum(beta0, 4),
    slopeBeta1: roundNum(beta1, 4),
    seBeta1: roundNum(seBeta1, 4),
    tStatBeta1: roundNum(tStatBeta1, 3),
    rSquared: roundNum(rSquared, 4),
    pearsonR: roundNum(pearsonR, 4),
    caveat: caveats.join(' '),
  };
}

export function computeSpatialAnalytics(cleanRecords = [], { nationalBenchmark = null } = {}) {
  const valid = filterDominantGranularityTier(
    cleanRecords.filter((r) => r.numericValue !== null && r.numericValue !== undefined)
  );
  if (valid.length === 0) return null;

  const byUnit = new Map();
  for (const row of valid) {
    const unitName =
      row.ward_name ||
      row.subcounty_name ||
      row.county_name ||
      (row.entity_level === 'National' ? 'Kenya (National)' : row.entity_level || 'Kenya');
    const unitKey = `${row.canonicalKey || row.name}||${row.entity_level || 'National'}||${row.granularity_tier || ''}||${row.county_code || row.county_name || ''}||${row.subcounty_name || ''}||${row.ward_name || ''}`;
    if (!byUnit.has(unitKey)) byUnit.set(unitKey, []);
    byUnit.get(unitKey).push({ ...row, _unitName: unitName });
  }

  const entries = [];
  for (const [, rows] of byUnit.entries()) {
    const actuals = rows.filter((r) => (r.year || 0) < 2025);
    const pool = actuals.length > 0 ? actuals : rows;
    pool.sort((a, b) => (a.year || 0) - (b.year || 0));
    const latest = pool[pool.length - 1];
    const val = latest.numericValue;
    const diffNat = nationalBenchmark !== null ? val - nationalBenchmark : null;

    entries.push({
      unitName: latest._unitName,
      entityLevel: latest.entity_level || 'National',
      granularityTier: latest.granularity_tier || null,
      countyName: latest.county_name || null,
      subcountyName: latest.subcounty_name || null,
      wardName: latest.ward_name || null,
      indicator: latest.name,
      indicatorId: latest.indicator_id || null,
      spi: latest.spi || null,
      latestYear: latest.year,
      latestValue: roundNum(val, 4),
      unit: latest.unit_canonical || latest.unit || '',
      aggregationRule: latest.aggregation_rule || null,
      diffFromNational: roundNum(diffNat, 4),
    });
  }

  if (entries.length < 2) return null;

  // Group entries into unit-compatible clusters so % rates are NEVER averaged or ranked alongside raw headcounts
  const groups = [];
  for (const entry of entries) {
    let placed = false;
    for (const grp of groups) {
      if (isComparableByUnit(grp[0].unit, entry.unit)) {
        grp.push(entry);
        placed = true;
        break;
      }
    }
    if (!placed) groups.push([entry]);
  }
  groups.sort((a, b) => b.length - a.length);
  const comparableEntries = groups[0] || entries;
  const excludedIncompatibleCount = entries.length - comparableEntries.length;
  if (comparableEntries.length < 2) return null;

  comparableEntries.sort((a, b) => (b.latestValue ?? -Infinity) - (a.latestValue ?? -Infinity));
  comparableEntries.forEach((item, idx) => {
    item.rank = idx + 1;
  });

  const sortedVals = comparableEntries.map((e) => e.latestValue).filter((v) => v !== null).sort((a, b) => a - b);
  const minVal = sortedVals[0];
  const maxVal = sortedVals[sortedVals.length - 1];
  const q1 = quantile(sortedVals, 0.25);
  const q3 = quantile(sortedVals, 0.75);
  const firstEntry = comparableEntries[0];
  const summable = isSummableByRule(firstEntry.aggregationRule, firstEntry.unit, firstEntry.indicator);

  return {
    unitCount: comparableEntries.length,
    unit: firstEntry.unit || '',
    excludedIncompatibleCount,
    nationalBenchmark: roundNum(nationalBenchmark, 4),
    summableAcrossUnits: summable,
    totalSumAcrossUnits: summable ? roundNum(sortedVals.reduce((a, b) => a + b, 0), 4) : null,
    meanAcrossUnits: roundNum(sortedVals.reduce((a, b) => a + b, 0) / sortedVals.length, 4),
    spreadMaxMinusMin: roundNum(maxVal - minVal, 4),
    iqr: q1 !== null && q3 !== null ? roundNum(q3 - q1, 4) : null,
    topToBottomRatio: minVal > 0 ? roundNum(maxVal / minVal, 4) : null,
    rankings: comparableEntries,
  };
}

export function computeEconometricOLS(cleanRecords = [], plan = {}) {
  const valid = filterDominantGranularityTier(
    cleanRecords.filter((r) => r.numericValue !== null && r.numericValue !== undefined && r.year)
  );
  if (valid.length < 2) return null;

  const groups = new Map();
  for (const row of valid) {
    const geo = row.ward_name || row.subcounty_name || row.county_name || (row.entity_level === 'National' ? 'National' : row.entity_level || 'National');
    const key = `${row.indicator_id || row.canonicalKey || row.name}||${row.entity_level || 'National'}||${geo}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...row, _geo: geo });
  }

  const seriesList = Array.from(groups.values()).map((rows) => {
    const actuals = rows.filter((r) => r.year < 2025);
    const chosen = (actuals.length >= 3 ? actuals : rows).sort((a, b) => a.year - b.year);
    const byYear = new Map();
    for (const r of chosen) {
      byYear.set(r.year, r.numericValue);
    }
    return {
      meta: chosen[chosen.length - 1],
      points: Array.from(byYear.entries()).map(([year, value]) => ({ year, value })),
      byYear,
    };
  });

  // 1a. Longitudinal Bivariate OLS across two distinct series sharing >= 3 overlapping years
  if (seriesList.length >= 2) {
    let best = null;
    for (let i = 0; i < seriesList.length; i++) {
      for (let j = i + 1; j < seriesList.length; j++) {
        const sameIndicator = seriesList[i].meta.name === seriesList[j].meta.name;
        const sameGeo =
          (seriesList[i].meta.county_name || 'National') === (seriesList[j].meta.county_name || 'National') &&
          (seriesList[i].meta.entity_level || 'National') === (seriesList[j].meta.entity_level || 'National');
        if (sameIndicator && sameGeo) continue;
        const commonYears = seriesList[i].points
          .map((p) => p.year)
          .filter((y) => seriesList[j].byYear.has(y))
          .sort((a, b) => a - b);
        if (commonYears.length >= 3 && (!best || commonYears.length > best.commonYears.length)) {
          best = {
            x: seriesList[i],
            y: seriesList[j],
            commonYears,
          };
        }
      }
    }

    if (best) {
      const xs = best.commonYears.map((y) => best.x.byYear.get(y));
      const ys = best.commonYears.map((y) => best.y.byYear.get(y));
      const ols = runBivariateOLS(xs, ys);
      if (ols) {
        return {
          mode: 'bivariate_ols',
          xIndicator: best.x.meta.name,
          xScope: best.x.meta.county_name || best.x.meta.entity_level || 'National',
          yIndicator: best.y.meta.name,
          yScope: best.y.meta.county_name || best.y.meta.entity_level || 'National',
          overlappingYears: best.commonYears,
          ...ols,
        };
      }
    }
  }

  // 1b. Cross-Sectional Bivariate OLS across two distinct indicators measured over >= 3 shared counties/geos
  const byIndicator = new Map();
  for (const s of seriesList) {
    const indName = s.meta.name;
    if (!byIndicator.has(indName)) byIndicator.set(indName, new Map());
    const latestPt = s.points[s.points.length - 1];
    const geoKey = s.meta.county_code || s.meta._geo;
    if (latestPt && geoKey) {
      byIndicator.get(indName).set(geoKey, { value: latestPt.value, geoName: s.meta._geo, year: latestPt.year });
    }
  }
  const indicatorNames = Array.from(byIndicator.keys());
  if (indicatorNames.length >= 2) {
    let bestCross = null;
    for (let i = 0; i < indicatorNames.length; i++) {
      for (let j = i + 1; j < indicatorNames.length; j++) {
        const mapA = byIndicator.get(indicatorNames[i]);
        const mapB = byIndicator.get(indicatorNames[j]);
        const sharedGeos = Array.from(mapA.keys()).filter((g) => mapB.has(g));
        if (sharedGeos.length >= 3 && (!bestCross || sharedGeos.length > bestCross.sharedGeos.length)) {
          bestCross = { indX: indicatorNames[i], indY: indicatorNames[j], mapA, mapB, sharedGeos };
        }
      }
    }
    if (bestCross) {
      const xs = bestCross.sharedGeos.map((g) => bestCross.mapA.get(g).value);
      const ys = bestCross.sharedGeos.map((g) => bestCross.mapB.get(g).value);
      const ols = runBivariateOLS(xs, ys);
      if (ols) {
        return {
          mode: 'bivariate_ols',
          xIndicator: bestCross.indX,
          xScope: `${bestCross.sharedGeos.length} Counties/Entities`,
          yIndicator: bestCross.indY,
          yScope: `${bestCross.sharedGeos.length} Counties/Entities`,
          overlappingGeos: bestCross.sharedGeos,
          ...ols,
        };
      }
    }
  }

  // If user explicitly asked for bivariate correlation across 2 variables and no valid paired overlap exists, do NOT fake a univariate Y ~ Year trend
  if (plan?.isBivariate) {
    return null;
  }

  // 2. Single-series longitudinal time-trend OLS (Y ~ Year)
  for (const s of seriesList) {
    if (s.points.length >= 3) {
      const xs = s.points.map((p) => p.year);
      const ys = s.points.map((p) => p.value);
      const ols = runBivariateOLS(xs, ys);
      if (ols) {
        return {
          mode: 'time_trend_ols',
          indicator: s.meta.name,
          scope: s.meta.county_name || s.meta.entity_level || 'National',
          years: xs,
          ...ols,
        };
      }
    }
  }

  return null;
}

export function computeAnalyticsSummary(cleanRecords = [], plan = {}) {
  if (!Array.isArray(cleanRecords) || cleanRecords.length === 0) {
    return { seriesSummaries: [], primaryLatest: null, probability: null, spatial: null, econometric: null };
  }

  const valid = filterDominantGranularityTier(
    cleanRecords.filter((r) => r.numericValue !== null && r.numericValue !== undefined)
  );
  if (valid.length === 0) {
    return { seriesSummaries: [], primaryLatest: null, probability: null, spatial: null, econometric: null };
  }

  const groups = new Map();
  for (const row of valid) {
    const geo =
      row.ward_name ||
      row.subcounty_name ||
      row.county_name ||
      (row.entity_level === 'National' ? 'Kenya (National)' : row.entity_level || 'Kenya');
    const key = `${row.canonicalKey || row.name}||${row.entity_level || 'National'}||${row.granularity_tier || ''}||${geo}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push({ ...row, _geoLabel: geo });
  }

  const seriesSummaries = [];

  for (const [, rows] of groups.entries()) {
    const allSorted = [...rows].sort((a, b) => (a.year || 0) - (b.year || 0));
    const actualSorted = allSorted.filter((r) => (r.year || 0) < 2025);
    const projSorted = allSorted.filter((r) => (r.year || 0) >= 2025);

    const sorted = actualSorted.length > 0 ? actualSorted : allSorted;
    const earliest = sorted[0];
    const latest = sorted[sorted.length - 1];
    const prev = sorted.length >= 2 ? sorted[sorted.length - 2] : null;
    const vals = sorted.map((s) => s.numericValue);
    const sortedVals = [...vals].sort((a, b) => a - b);

    const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
    const med = median(sortedVals);
    const minVal = sortedVals[0];
    const maxVal = sortedVals[sortedVals.length - 1];

    let yoyDelta = null;
    let totalPctChange = null;
    let cagr = null;

    if (prev && prev.numericValue !== null && latest.numericValue !== null) {
      yoyDelta = Number((latest.numericValue - prev.numericValue).toFixed(2));
    }

    if (sorted.length > 1 && earliest.numericValue !== 0 && earliest.year && latest.year && latest.year > earliest.year) {
      const span = latest.year - earliest.year;
      totalPctChange = Number((((latest.numericValue - earliest.numericValue) / Math.abs(earliest.numericValue)) * 100).toFixed(2));
      if (earliest.numericValue > 0 && latest.numericValue > 0) {
        cagr = Number(((Math.pow(latest.numericValue / earliest.numericValue, 1 / span) - 1) * 100).toFixed(2));
      }
    }

    const sampleDenom = vals.length > 1 ? vals.length - 1 : 1;
    const variance = vals.reduce((sum, v) => sum + Math.pow(v - avg, 2), 0) / sampleDenom;
    const volatility = vals.length > 1 ? Number(Math.sqrt(variance).toFixed(2)) : null;
    const effectiveUnit = latest.unit_canonical || latest.unit || '';
    const summable = isSummableByRule(latest.aggregation_rule, effectiveUnit, latest.name);

    seriesSummaries.push({
      indicator: latest.name,
      indicatorId: latest.indicator_id || null,
      geography: latest.county_name
        ? [latest.county_name, latest.subcounty_name, latest.ward_name].filter(Boolean).join(' / ')
        : 'Kenya (National)',
      entityLevel: latest.entity_level || 'National',
      granularityTier: latest.granularity_tier || null,
      canonicalSector: latest.canonical_sector || null,
      unit: effectiveUnit,
      aggregationRule: latest.aggregation_rule || null,
      summable,
      seriesBasis: actualSorted.length > 0 ? 'actual' : 'projection_or_target',
      latestYear: latest.year,
      latestValue: latest.numericValue,
      previousYear: prev?.year || null,
      previousValue: prev?.numericValue ?? null,
      yoyDelta,
      earliestYear: earliest.year,
      earliestValue: earliest.numericValue,
      totalPctChange,
      cagr,
      average: Number(avg.toFixed(2)),
      median: med !== null ? Number(med.toFixed(2)) : null,
      min: minVal,
      max: maxVal,
      volatility,
      dataPoints: sorted.length,
      projectionCount: projSorted.length,
      projectionLatestYear: projSorted.length > 0 ? projSorted[projSorted.length - 1].year : null,
      projectionLatestValue: projSorted.length > 0 ? projSorted[projSorted.length - 1].numericValue : null,
      source: latest.source_mcda || 'KNBS',
      spis: [...new Set(sorted.map((s) => s.spi).filter(Boolean))],
    });
  }

  let probability = null;
  if (plan.intent === 'forecast_policy' && seriesSummaries.length > 0) {
    const primary = seriesSummaries[0];
    const targetMatch = String(plan.rawQuery || '').match(/(\d+(?:\.\d+)?)\s*%/);
    const targetVal = targetMatch ? parseFloat(targetMatch[1]) : null;
    if (targetVal !== null && primary.latestValue !== null) {
      const gap = targetVal - primary.latestValue;
      const slopeBoost = primary.cagr ? Math.max(-10, Math.min(20, primary.cagr)) : 0;
      const rawProb = gap <= 0 ? 88 : Math.max(12, Math.min(85, Math.round(70 - gap * 7 + slopeBoost)));
      probability = rawProb;
    }
  }

  const queryLower = String(plan.rawQuery || '').toLowerCase();
  const allowedList = Array.isArray(plan.allowedComputations) ? plan.allowedComputations : null;
  const distinctIndicators = new Set(valid.map((r) => r.name));
  const distinctGeos = new Set(
    valid.map((r) => r.ward_name || r.subcounty_name || r.county_name || (r.entity_level === 'National' ? 'Kenya' : 'Other'))
  );

  const spatialExplicit =
    plan.analysisType === 'spatial' ||
    /\b(spatial|rank|ranking|inequality|iqr|spread|disparity|across counties|across wards|compare)\b/i.test(queryLower);
  const spatialAllowedByPlan = allowedList
    ? allowedList.includes('cross_entity_ranking') || allowedList.includes('spatial')
    : true;
  const wantsSpatial =
    spatialAllowedByPlan &&
    (spatialExplicit || (seriesSummaries.length >= 2 && distinctGeos.size >= 2 && distinctIndicators.size <= 2));

  const econometricExplicit =
    plan.analysisType === 'econometric' ||
    /\b(ols|regression|econometric|correlat\w*|pearson|elasticity|r-?squared|t-?stat)\b/i.test(queryLower);
  const econometricAllowedByPlan = allowedList
    ? allowedList.includes('ols_regression') || allowedList.includes('correlation')
    : true;
  const wantsEconometric = econometricAllowedByPlan && econometricExplicit;

  const spatial = wantsSpatial ? computeSpatialAnalytics(valid) : null;
  const econometric = wantsEconometric ? computeEconometricOLS(valid, plan) : null;
  const allSummable = seriesSummaries.length > 0 && seriesSummaries.every((s) => s.summable);
  const summationAudit = {
    requested: Boolean(plan.asksSummation),
    summable: allSummable,
    nonSummableIndicators: Array.from(
      new Set(
        seriesSummaries
          .filter((s) => !s.summable)
          .map((s) => `${s.indicator} (${s.unit || s.aggregationRule || 'rate/%'})`)
      )
    ),
  };

  return {
    seriesSummaries,
    primaryLatest: seriesSummaries[0] || null,
    probability,
    spatial,
    econometric,
    summationAudit,
  };
}

export function buildChartSpec(cleanRecords = [], plan = {}) {
  const valid = filterDominantGranularityTier(
    cleanRecords.filter((r) => r.numericValue !== null && r.year)
  );
  if (valid.length < 2) return null;

  const shouldRenderChart =
    plan.outputFormat === 'chart' ||
    plan.intent === 'time_series' ||
    plan.intent === 'comparison' ||
    plan.intent === 'forecast_policy';

  if (!shouldRenderChart) return null;

  const uniqueNames = new Set(valid.map((v) => v.name));
  const seriesByLabel = new Map();

  for (const row of valid) {
    const geoLabel = [row.county_name, row.subcounty_name, row.ward_name].filter(Boolean).join(' / ');
    const label = uniqueNames.size === 1 && geoLabel ? geoLabel : row.name;
    if (!seriesByLabel.has(label)) seriesByLabel.set(label, []);
    seriesByLabel.get(label).push({ year: row.year, value: row.numericValue });
  }

  const years = [...new Set(valid.map((v) => v.year))].sort((a, b) => a - b);
  const seriesKeys = Array.from(seriesByLabel.keys()).slice(0, 6);

  if (years.length === 1 && seriesKeys.length > 1) {
    return {
      type: 'bar',
      title: `${valid[0].name} (${years[0]})`,
      xKey: 'name',
      yKey: 'value',
      unit: valid[0].unit_canonical || valid[0].unit || '',
      data: seriesKeys.map((k) => ({
        name: k,
        value: seriesByLabel.get(k)[0]?.value ?? null,
      })),
    };
  }

  const chartData = years.map((yr) => {
    const point = { year: yr };
    for (const key of seriesKeys) {
      const match = seriesByLabel.get(key).find((d) => d.year === yr);
      point[key] = match ? match.value : null;
    }
    return point;
  });

  return {
    type: plan.outputFormat === 'chart' && /bar/i.test(plan.rawQuery || '') ? 'bar' : 'line',
    title: seriesKeys.length === 1 ? seriesKeys[0] : 'Indicator Comparison',
    xKey: 'year',
    series: seriesKeys,
    unit: valid[0].unit_canonical || valid[0].unit || '',
    data: chartData,
  };
}