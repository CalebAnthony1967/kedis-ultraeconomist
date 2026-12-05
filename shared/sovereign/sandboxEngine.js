/**
 * ============================================================================
 * KEDIS Sovereign Agent — Analytical Sandbox Engine
 * ============================================================================
 * Intelligently detects dataset structure (Cross-sectional, Long year/value,
 * `series_json`, or Wide Time-Series Panels with year columns like 1960..2030)
 * and runs deterministic:
 *   - Descriptive Statistics & Data Completeness
 *   - Pearson Correlation Matrix
 *   - Multiple OLS Regression (cross-sectional) OR Longitudinal Trend OLS (panel)
 *   - Spatial Metrics (County/Ward aggregation, Gini, CV, Hotspots, Moran's I)
 *   - Ranked Document Chunk Retrieval
 * ============================================================================
 */

function toNumeric(val) {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (val === null || val === undefined) return null;
  const cleaned = String(val).replace(/[%,\s]/g, '').replace(/^(KES|USD|KSh)/i, '').trim();
  if (!cleaned || !/^[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : null;
}

function isYearColumn(col) {
  return /^(19\d{2}|20[0-3]\d)$/.test(String(col || '').trim());
}

function isIdentifierOrMetaColumn(col) {
  return /^(id|indicator_id|year|yr|code|county_code|lat|lon|lng|latitude|longitude|sdg|link.*sdg|goal|target|serial|s\/n|sno|no\.?|aggregation_rule|granularity_tier|unit_canonical|canonical_sector)$/i.test(
    String(col || '').trim()
  );
}

function isSummableMetric(rule, unit = '') {
  const r = String(rule || '').trim().toUpperCase();
  if (r === 'SUM') return true;
  if (r === 'AVERAGE' || r === 'WEIGHTED_AVG' || r === 'NONE') return false;
  return !/\b(%|per\s*cent|percent|rate|ratio|index|score|share)\b/i.test(String(unit || ''));
}

function roundClean(num, decimals = 2) {
  if (num === null || num === undefined || !Number.isFinite(num)) return null;
  if (Math.abs(num) > 0 && Math.abs(num) < 0.01) return Number(num.toFixed(4));
  return Number(num.toFixed(decimals));
}

function normalCdfApprox(z) {
  const absZ = Math.abs(z);
  const t = 1 / (1 + 0.2316419 * absZ);
  const d = 0.39894228 * Math.exp((-absZ * absZ) / 2);
  const prob =
    d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return absZ > 6 ? 0 : 2 * prob;
}

function solveLinearSystem(A, b) {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivotRow][col])) pivotRow = r;
    }
    if (Math.abs(M[pivotRow][col]) < 1e-10) return null;
    [M[col], M[pivotRow]] = [M[pivotRow], M[col]];

    const div = M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = M[r][col];
      for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return M.map((row) => row[n]);
}

function invertMatrix(M) {
  const n = M.length;
  const aug = M.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(aug[r][col]) > Math.abs(aug[pivot][col])) pivot = r;
    }
    if (Math.abs(aug[pivot][col]) < 1e-10) return null;
    [aug[col], aug[pivot]] = [aug[pivot], aug[col]];
    const div = aug[col][col];
    for (let j = 0; j < 2 * n; j++) aug[col][j] /= div;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const factor = aug[r][col];
      for (let j = 0; j < 2 * n; j++) aug[r][j] -= factor * aug[col][j];
    }
  }
  return aug.map((row) => row.slice(n));
}

function runSimpleLinearOLS(points = []) {
  const n = points.length;
  if (n < 4) return null;
  const mx = points.reduce((s, p) => s + p.x, 0) / n;
  const my = points.reduce((s, p) => s + p.y, 0) / n;
  let sxx = 0;
  let sxy = 0;
  let syy = 0;
  for (const p of points) {
    const dx = p.x - mx;
    const dy = p.y - my;
    sxx += dx * dx;
    sxy += dx * dy;
    syy += dy * dy;
  }
  if (sxx < 1e-10) return null;
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let sse = 0;
  for (const p of points) {
    sse += Math.pow(p.y - (intercept + slope * p.x), 2);
  }
  const df = n - 2;
  const sigma2 = sse / Math.max(df, 1);
  const seSlope = Math.sqrt(sigma2 / sxx);
  const tStat = seSlope > 1e-10 ? slope / seSlope : 0;
  const pValue = normalCdfApprox(tStat);
  const r2 = syy > 1e-10 ? Math.max(0, 1 - sse / syy) : 0;

  return {
    n,
    slope: roundClean(slope, 4),
    intercept: roundClean(intercept, 2),
    seSlope: roundClean(seSlope, 4),
    tStat: roundClean(tStat, 2),
    pValue: roundClean(pValue, 4),
    r2: roundClean(r2, 4),
    rmse: roundClean(Math.sqrt(sigma2), 2),
  };
}

function analyzeWideTimeSeriesPanel(rows = [], columns = [], yearCols = [], query = '') {
  const labelCol =
    columns.find((c) => /^(indicator|indicator_name|series|series\s*name|name|variable|metric|description|title)$/i.test(c.trim())) ||
    columns.find((c) => !isYearColumn(c) && !isIdentifierOrMetaColumn(c)) ||
    columns[0];

  const categoryCol = columns.find((c) => c !== labelCol && /^(sector|pillar|domain|source|category|canonical_sector|link.*sdg|sdg|unit|unit_canonical)$/i.test(c.trim()));

  const sortedYears = [...yearCols].sort((a, b) => Number(a) - Number(b));
  const minYear = Number(sortedYears[0]);
  const maxYear = Number(sortedYears[sortedYears.length - 1]);

  let totalCells = rows.length * sortedYears.length;
  let nonEmptyCells = 0;

  const seriesSummaries = [];
  const trendRegressions = [];
  const qLower = String(query || '').toLowerCase();

  for (const row of rows) {
    const label = String(row[labelCol] || '').trim();
    if (!label) continue;

    const pts = [];
    for (const yCol of sortedYears) {
      const val = toNumeric(row[yCol]);
      if (val !== null) {
        nonEmptyCells++;
        pts.push({ x: Number(yCol), y: val });
      }
    }

    if (pts.length === 0) continue;
    const first = pts[0];
    const last = pts[pts.length - 1];
    const vals = pts.map((p) => p.y);
    const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const absChange = last.y - first.y;
    const pctChange = Math.abs(first.y) > 1e-9 ? ((last.y - first.y) / Math.abs(first.y)) * 100 : null;

    const queryMatch = qLower
      .split(/\s+/)
      .filter((w) => w.length >= 3 && !['the', 'and', 'for', 'ols', 'regression', 'analysis', 'dataset', 'uploaded', 'file', 'run'].includes(w))
      .some((w) => label.toLowerCase().includes(w));

    const item = {
      indicator: label,
      category: categoryCol ? String(row[categoryCol] || '') : '',
      observations: pts.length,
      startYear: first.x,
      startValue: roundClean(first.y, 2),
      latestYear: last.x,
      latestValue: roundClean(last.y, 2),
      mean: roundClean(mean, 2),
      min: roundClean(min, 2),
      max: roundClean(max, 2),
      pctChange: roundClean(pctChange, 2),
      absChange: roundClean(absChange, 2),
      queryMatch,
      pts,
    };
    seriesSummaries.push(item);

    if (pts.length >= 5) {
      const ols = runSimpleLinearOLS(pts);
      if (ols) {
        trendRegressions.push({
          indicator: label,
          ...ols,
          startYear: first.x,
          latestYear: last.x,
          queryMatch,
        });
      }
    }
  }

  seriesSummaries.sort((a, b) => Number(b.queryMatch) - Number(a.queryMatch) || b.observations - a.observations);
  trendRegressions.sort((a, b) => Number(b.queryMatch) - Number(a.queryMatch) || b.r2 - a.r2 || b.n - a.n);

  const completenessPct = totalCells > 0 ? roundClean((nonEmptyCells / totalCells) * 100, 1) : 0;

  return {
    isWideTimeSeries: true,
    labelColumn: labelCol,
    categoryColumn: categoryCol || null,
    yearRange: `${minYear}–${maxYear}`,
    yearCount: sortedYears.length,
    seriesCount: seriesSummaries.length,
    completenessPct,
    topSeries: seriesSummaries.slice(0, 10).map(({ pts: _p, ...rest }) => rest),
    trendRegressions: trendRegressions.slice(0, 8),
  };
}

export function computeDescriptiveStats(rows = [], numericColumns = []) {
  const cleanCols = numericColumns.filter((c) => !isIdentifierOrMetaColumn(c)).slice(0, 10);
  const stats = [];
  for (const col of cleanCols) {
    const vals = rows.map((r) => toNumeric(r[col])).filter((v) => v !== null);
    if (vals.length === 0) continue;
    const sorted = [...vals].sort((a, b) => a - b);
    const n = sorted.length;
    const sum = sorted.reduce((a, b) => a + b, 0);
    const mean = sum / n;
    const median = n % 2 === 1 ? sorted[(n - 1) / 2] : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
    const variance = n > 1 ? sorted.reduce((acc, v) => acc + Math.pow(v - mean, 2), 0) / (n - 1) : 0;
    const stdDev = Math.sqrt(variance);
    const q1 = sorted[Math.floor((n - 1) * 0.25)];
    const q3 = sorted[Math.floor((n - 1) * 0.75)];
    stats.push({
      column: col,
      count: n,
      missing: rows.length - n,
      mean: roundClean(mean, 2),
      median: roundClean(median, 2),
      stdDev: roundClean(stdDev, 2),
      min: roundClean(sorted[0], 2),
      max: roundClean(sorted[n - 1], 2),
      iqr: roundClean(q3 - q1, 2),
    });
  }
  return stats;
}

export function computeCorrelationMatrix(rows = [], numericColumns = []) {
  const cols = numericColumns.filter((c) => !isIdentifierOrMetaColumn(c)).slice(0, 6);
  if (cols.length < 2) return [];
  const pairs = [];

  for (let i = 0; i < cols.length; i++) {
    for (let j = i + 1; j < cols.length; j++) {
      const xs = [];
      const ys = [];
      for (const row of rows) {
        const x = toNumeric(row[cols[i]]);
        const y = toNumeric(row[cols[j]]);
        if (x !== null && y !== null) {
          xs.push(x);
          ys.push(y);
        }
      }
      if (xs.length < 3) continue;
      const mx = xs.reduce((a, b) => a + b, 0) / xs.length;
      const my = ys.reduce((a, b) => a + b, 0) / ys.length;
      let num = 0;
      let dx = 0;
      let dy = 0;
      for (let k = 0; k < xs.length; k++) {
        const vx = xs[k] - mx;
        const vy = ys[k] - my;
        num += vx * vy;
        dx += vx * vx;
        dy += vy * vy;
      }
      const denom = Math.sqrt(dx * dy);
      if (denom > 1e-10) {
        const r = num / denom;
        pairs.push({
          colA: cols[i],
          colB: cols[j],
          r: roundClean(r, 4),
          n: xs.length,
        });
      }
    }
  }
  return pairs.sort((a, b) => Math.abs(b.r) - Math.abs(a.r));
}

export function computeOLSRegression(rows = [], numericColumns = [], query = '') {
  const nonMetaCols = numericColumns.filter((c) => !isIdentifierOrMetaColumn(c) && !isYearColumn(c));
  if (nonMetaCols.length < 2) return null;

  const qLower = query.toLowerCase();
  let yCol = nonMetaCols.find(
    (c) =>
      qLower.includes(c.toLowerCase()) &&
      new RegExp(`(predict|impact on|effect on|affect|explain|dependent|target).*${c.toLowerCase()}`, 'i').test(qLower)
  );
  if (!yCol) yCol = nonMetaCols[nonMetaCols.length - 1];
  const xCols = nonMetaCols.filter((c) => c !== yCol).slice(0, 4);
  if (xCols.length === 0) return null;

  const validRows = [];
  for (const r of rows) {
    const y = toNumeric(r[yCol]);
    const xs = xCols.map((c) => toNumeric(r[c]));
    if (y !== null && xs.every((v) => v !== null)) {
      validRows.push({ y, x: [1, ...xs] });
    }
  }

  const n = validRows.length;
  const k = xCols.length + 1;
  if (n <= k + 1) return null;

  const XtX = Array.from({ length: k }, () => Array(k).fill(0));
  const Xty = Array(k).fill(0);
  for (const row of validRows) {
    for (let i = 0; i < k; i++) {
      Xty[i] += row.x[i] * row.y;
      for (let j = 0; j < k; j++) {
        XtX[i][j] += row.x[i] * row.x[j];
      }
    }
  }

  const beta = solveLinearSystem(XtX, Xty);
  const invXtX = invertMatrix(XtX);
  if (!beta || !invXtX) return null;

  const yMean = validRows.reduce((s, r) => s + r.y, 0) / n;
  let sse = 0;
  let sst = 0;
  for (const row of validRows) {
    const yHat = row.x.reduce((s, xVal, idx) => s + xVal * beta[idx], 0);
    sse += Math.pow(row.y - yHat, 2);
    sst += Math.pow(row.y - yMean, 2);
  }

  const dfResid = n - k;
  const sigma2 = sse / Math.max(dfResid, 1);
  const r2 = sst > 1e-10 ? 1 - sse / sst : 0;
  const adjR2 = 1 - ((1 - r2) * (n - 1)) / Math.max(dfResid, 1);

  const terms = ['Intercept', ...xCols].map((name, idx) => {
    const se = Math.sqrt(Math.max(0, sigma2 * invXtX[idx][idx]));
    const tStat = se > 1e-10 ? beta[idx] / se : 0;
    const pValue = normalCdfApprox(tStat);
    return {
      term: name,
      estimate: roundClean(beta[idx], 4),
      stdError: roundClean(se, 4),
      tStat: roundClean(tStat, 2),
      pValue: roundClean(pValue, 4),
    };
  });

  return {
    dependentVar: yCol,
    predictors: xCols,
    observations: n,
    r2: roundClean(r2, 4),
    adjR2: roundClean(adjR2, 4),
    rmse: roundClean(Math.sqrt(sigma2), 2),
    coefficients: terms,
  };
}

export function computeSpatialMetrics(rows = [], columns = [], numericColumns = []) {
  const geoCol = columns.find((c) => /^(county|county_name|region|ward|ward_name|subcounty|district|location|geography)$/i.test(c.trim()));
  const latCol = columns.find((c) => /^(lat|latitude|y_coord)$/i.test(c.trim()));
  const lonCol = columns.find((c) => /^(lon|lng|longitude|x_coord)$/i.test(c.trim()));
  const nonMetaNumeric = numericColumns.filter((c) => !isIdentifierOrMetaColumn(c));
  const metricCol = nonMetaNumeric[nonMetaNumeric.length - 1] || nonMetaNumeric[0];

  if (!geoCol && !(latCol && lonCol)) return null;
  if (!metricCol) return null;

  const hasCountywide = rows.some((r) => String(r?.granularity_tier || '').toLowerCase() === 'countywide');
  const hasSubTier = rows.some((r) => ['ward', 'sub-county', 'subcounty'].includes(String(r?.granularity_tier || '').toLowerCase()));
  const filteredRows = hasCountywide && hasSubTier
    ? rows.filter((r) => String(r?.granularity_tier || '').toLowerCase() === 'countywide')
    : rows;

  const sampleRow = filteredRows[0] || rows[0] || {};
  const unitLabel = sampleRow.unit_canonical || sampleRow.unit || '';
  const summable = isSummableMetric(sampleRow.aggregation_rule, unitLabel);

  const summary = {
    geoColumn: geoCol || null,
    metricColumn: metricCol,
    summable,
    hasCoordinates: Boolean(latCol && lonCol),
    regions: [],
    gini: null,
    coefficientOfVariation: null,
    hotspots: [],
    moransI: null,
  };

  if (geoCol) {
    const grouped = new Map();
    for (const r of filteredRows) {
      const geoName = String(r[geoCol] || '').trim();
      const val = toNumeric(r[metricCol]);
      if (!geoName || val === null) continue;
      if (!grouped.has(geoName)) grouped.set(geoName, []);
      grouped.get(geoName).push(val);
    }

    const regionEntries = Array.from(grouped.entries()).map(([region, vals]) => {
      const mean = vals.reduce((a, b) => a + b, 0) / vals.length;
      const sum = vals.reduce((a, b) => a + b, 0);
      return {
        region,
        count: vals.length,
        mean: roundClean(mean, 2),
        sum: summable ? roundClean(sum, 2) : null,
      };
    });

    if (regionEntries.length >= 2) {
      regionEntries.sort((a, b) => b.mean - a.mean);
      const vals = regionEntries.map((r) => r.mean);
      const meanAll = vals.reduce((a, b) => a + b, 0) / vals.length;
      const stdAll = Math.sqrt(vals.reduce((s, v) => s + Math.pow(v - meanAll, 2), 0) / vals.length);

      summary.coefficientOfVariation = meanAll !== 0 ? roundClean((stdAll / Math.abs(meanAll)) * 100, 2) : null;

      const positiveVals = vals.filter((v) => v >= 0).sort((a, b) => a - b);
      if (positiveVals.length >= 2) {
        const total = positiveVals.reduce((a, b) => a + b, 0);
        if (total > 0) {
          let weighted = 0;
          positiveVals.forEach((v, i) => {
            weighted += (2 * (i + 1) - positiveVals.length - 1) * v;
          });
          summary.gini = roundClean(weighted / (positiveVals.length * total), 4);
        }
      }

      summary.hotspots = regionEntries
        .map((r) => ({ ...r, zScore: stdAll > 0 ? roundClean((r.mean - meanAll) / stdAll, 2) : 0 }))
        .filter((r) => Math.abs(r.zScore) >= 1.25);

      summary.regions = regionEntries.slice(0, 15);
    }
  }

  if (latCol && lonCol) {
    const pts = filteredRows
      .map((r) => ({
        lat: toNumeric(r[latCol]),
        lon: toNumeric(r[lonCol]),
        val: toNumeric(r[metricCol]),
      }))
      .filter((p) => p.lat !== null && p.lon !== null && p.val !== null)
      .slice(0, 120);

    if (pts.length >= 5) {
      const mean = pts.reduce((s, p) => s + p.val, 0) / pts.length;
      let num = 0;
      let wSum = 0;
      let denom = 0;
      for (let i = 0; i < pts.length; i++) {
        denom += Math.pow(pts[i].val - mean, 2);
        for (let j = 0; j < pts.length; j++) {
          if (i === j) continue;
          const dist = Math.hypot(pts[i].lat - pts[j].lat, pts[i].lon - pts[j].lon);
          if (dist < 1e-6) continue;
          const w = 1 / dist;
          wSum += w;
          num += w * (pts[i].val - mean) * (pts[j].val - mean);
        }
      }
      if (wSum > 0 && denom > 1e-10) {
        summary.moransI = roundClean((pts.length / wSum) * (num / denom), 4);
      }
    }
  }

  return summary;
}

export function retrieveDocumentChunks(text = '', query = '', maxChunks = 6) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];

  const rawParagraphs = clean.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let current = '';

  for (const para of rawParagraphs) {
    if ((current + '\n\n' + para).length > 1000 && current) {
      chunks.push(current.trim());
      current = para;
    } else {
      current = current ? `${current}\n\n${para}` : para;
    }
  }
  if (current.trim()) chunks.push(current.trim());

  const terms = String(query || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3);

  const scored = chunks.map((chunk, idx) => {
    const lower = chunk.toLowerCase();
    let score = 0;
    for (const t of terms) {
      if (lower.includes(t)) score += 1;
    }
    return { index: idx + 1, text: chunk, score };
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  return scored.slice(0, maxChunks);
}

function expandSeriesJsonRows(rows = [], columns = []) {
  const hasSeriesJson = rows.some((r) => r && r.series_json);
  if (!hasSeriesJson) return { expandedRows: rows, derivedYearCols: [] };

  const yearSet = new Set();
  const expandedRows = rows.map((r) => {
    let sj = r?.series_json;
    if (typeof sj === 'string') {
      try {
        sj = JSON.parse(sj);
      } catch {
        sj = null;
      }
    }
    if (!sj || typeof sj !== 'object') return r;
    const next = { ...r };
    for (const [yrKey, yrVal] of Object.entries(sj)) {
      const yrStr = String(yrKey).replace(/[^0-9]/g, '');
      if (!isYearColumn(yrStr)) continue;
      const num = typeof yrVal === 'object' && yrVal !== null ? toNumeric(yrVal.value ?? yrVal.val) : toNumeric(yrVal);
      if (num !== null) {
        next[yrStr] = num;
        yearSet.add(yrStr);
      }
    }
    return next;
  });

  const derivedYearCols = [...yearSet].sort((a, b) => Number(a) - Number(b));
  return { expandedRows, derivedYearCols };
}

export function analyzeSandboxFiles(sandboxFiles = [], query = '') {
  if (!Array.isArray(sandboxFiles) || sandboxFiles.length === 0) return null;

  const fileReports = [];
  for (const file of sandboxFiles) {
    const tables = Array.isArray(file.tables) ? file.tables : [];
    const primaryTable = tables[0] || null;
    const rawRows = primaryTable?.rows || [];
    const rawColumns = primaryTable?.columns || (rawRows[0] ? Object.keys(rawRows[0]) : []);

    const { expandedRows: rows, derivedYearCols } = expandSeriesJsonRows(rawRows, rawColumns);
    const columns = [...new Set([...rawColumns, ...derivedYearCols])];
    const numericColumns =
      file.numericColumns ||
      columns.filter((col) => rows.slice(0, 50).some((r) => toNumeric(r[col]) !== null));

    const yearColumns = columns.filter(isYearColumn);
    const isWideTimeSeries = yearColumns.length >= 4;

    if (isWideTimeSeries && rows.length > 0) {
      const widePanel = analyzeWideTimeSeriesPanel(rows, columns, yearColumns, query);
      const excerpts = file.text ? retrieveDocumentChunks(file.text, query, 4) : [];
      fileReports.push({
        id: file.id,
        name: file.name,
        type: file.type,
        rowCount: rows.length || file.rowCount || 0,
        columns,
        numericColumns,
        isWideTimeSeries: true,
        widePanel,
        stats: [],
        correlations: [],
        regression: null,
        spatial: null,
        excerpts,
        sampleRows: rows.slice(0, 10),
      });
      continue;
    }

    const stats = rows.length > 0 ? computeDescriptiveStats(rows, numericColumns) : [];
    const correlations = rows.length > 0 ? computeCorrelationMatrix(rows, numericColumns) : [];
    const regression = rows.length > 0 ? computeOLSRegression(rows, numericColumns, query) : null;
    const spatial = rows.length > 0 ? computeSpatialMetrics(rows, columns, numericColumns) : null;
    const excerpts = file.text ? retrieveDocumentChunks(file.text, query, 5) : [];

    fileReports.push({
      id: file.id,
      name: file.name,
      type: file.type,
      rowCount: rows.length || file.rowCount || 0,
      columns,
      numericColumns,
      isWideTimeSeries: false,
      widePanel: null,
      stats,
      correlations,
      regression,
      spatial,
      excerpts,
      sampleRows: rows.slice(0, 10),
    });
  }

  return {
    fileCount: fileReports.length,
    files: fileReports,
  };
}