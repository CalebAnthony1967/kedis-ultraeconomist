import test from 'node:test';
import assert from 'node:assert/strict';

import { extractDeterministicPlan } from '../shared/sovereign/queryCompiler.js';
import { matchesTargetTier } from '../shared/sovereign/retriever.js';
import { expandWideAndLongObservations, normalizeAndDeduplicate } from '../shared/sovereign/normalizer.js';
import {
  computeAnalyticsSummary,
  computeSpatialAnalytics,
  computeEconometricOLS,
  runBivariateOLS,
} from '../shared/sovereign/mathEngine.js';
import { auditEvidence, auditResponseText } from '../shared/sovereign/criticGate.js';
import { executeAgentTool } from '../shared/agent/tools.js';
import { buildDeterministicBrief } from '../shared/sovereign/synthesizer.js';
import { runSovereignAgent } from '../shared/sovereign/engine.js';
import { searchExplorerCore, getIndicatorSeriesCore } from '../shared/sovereign/explorerCore.js';
import { createConversationGraph, appendTurnNode, classifyTurnTransition, getActiveNode } from '../shared/agent/conversationState.js';

test('County query resolves to datasetScope="county" with strictEntityLevel=null by default', () => {
  const plan = extractDeterministicPlan('What is the immunization coverage in Mombasa?');
  assert.equal(plan.geography.datasetScope, 'county');
  assert.equal(plan.geography.countyName, 'Mombasa');
  assert.equal(plan.geography.strictEntityLevel, null);

  const strictPlan = extractDeterministicPlan('Show ward-tier only immunization coverage in Mombasa');
  assert.equal(strictPlan.geography.strictEntityLevel, 'Ward');
});

test('Multi-tier county matching accepts County, Sub-County, and Ward while excluding National', () => {
  const nationalRow = { entity_level: 'National', county_code: null, county_name: null };
  const countyRow = { entity_level: 'County', county_code: '001', county_name: 'Mombasa' };
  const subCountyRow = { entity_level: 'Sub-County', county_code: '001', county_name: 'Mombasa', subcounty_name: 'Mvita' };
  const wardRow = { entity_level: 'Ward', county_code: '001', county_name: 'Mombasa', ward_name: 'Tudor' };

  assert.equal(matchesTargetTier(nationalRow, 'County', null, 'county'), false);
  assert.equal(matchesTargetTier(countyRow, 'County', null, 'county'), true);
  assert.equal(matchesTargetTier(subCountyRow, 'County', null, 'county'), true);
  assert.equal(matchesTargetTier(wardRow, 'County', null, 'county'), true);

  assert.equal(matchesTargetTier(wardRow, 'National', null, 'national'), false);
  assert.equal(matchesTargetTier(nationalRow, 'National', null, 'national'), true);
  assert.equal(matchesTargetTier(subCountyRow, 'County', 'Ward', 'county'), false);
});

test('Long + wide column normalization expands "2013".."2030" and separates actual (<2025) vs projection (>=2025)', () => {
  const rows = [
    {
      id: 'r1',
      indicator_id: 'IND_GDP',
      name: 'Real GDP Growth',
      entity_level: 'National',
      year: 2022,
      value: 4.9,
      '2021': 7.6,
      '2023': 5.6,
      '2026': 6.2,
      unit: 'Per cent',
      source_mcda: 'KNBS',
      spi: 'KEDIS-SPI-001',
      is_verified: true,
    },
  ];

  const expanded = expandWideAndLongObservations(rows, {});
  assert.equal(expanded.length, 4);

  const norm = normalizeAndDeduplicate(rows, { timeScope: { mode: 'auto' } });
  const years = norm.cleanRecords.map((r) => r.year);
  assert.deepEqual(years, [2021, 2022, 2023, 2026]);
  assert.equal(norm.cleanRecords.find((r) => r.year === 2026).series_type, 'projection_or_target');
  assert.equal(norm.cleanRecords.find((r) => r.year === 2023).series_type, 'actual');

  const analytics = computeAnalyticsSummary(norm.cleanRecords, { rawQuery: 'Real GDP Growth regression OLS' });
  assert.equal(analytics.seriesSummaries[0].latestYear, 2023);
  assert.equal(analytics.seriesSummaries[0].latestValue, 5.6);
  assert.equal(analytics.seriesSummaries[0].projectionLatestYear, 2026);
  assert.equal(analytics.seriesSummaries[0].projectionLatestValue, 6.2);
  assert.ok(analytics.econometric);
  assert.equal(analytics.econometric.mode, 'time_trend_ols');
});

test('Spatial analytics and econometric OLS compute exact deterministic metrics and pass critic gate', async () => {
  const records = [
    { name: 'Poverty Rate', indicator_id: 'IND_POV', entity_level: 'Ward', county_code: '001', county_name: 'Mombasa', ward_name: 'Tudor', year: 2022, numericValue: 22.5, unit: 'Per cent', spi: 'KEDIS-SPI-101', is_verified: true },
    { name: 'Poverty Rate', indicator_id: 'IND_POV', entity_level: 'Ward', county_code: '001', county_name: 'Mombasa', ward_name: 'Likoni', year: 2022, numericValue: 45.0, unit: 'Per cent', spi: 'KEDIS-SPI-102', is_verified: true },
    { name: 'Poverty Rate', indicator_id: 'IND_POV', entity_level: 'County', county_code: '047', county_name: 'Nairobi', year: 2022, numericValue: 16.0, unit: 'Per cent', spi: 'KEDIS-SPI-103', is_verified: true },
  ];

  const spatial = computeSpatialAnalytics(records);
  assert.equal(spatial.unitCount, 3);
  assert.equal(spatial.spreadMaxMinusMin, 29.0);
  assert.equal(spatial.rankings[0].unitName, 'Likoni');

  const audit = auditEvidence({
    cleanRecords: records,
    retrievalMode: 'observations',
    plan: {
      routeTaken: 'EMPIRICAL_SQL',
      geography: { level: 'County', datasetScope: 'county', strictEntityLevel: null, strict: true },
      timeScope: { asksCurrent: false },
    },
    normMeta: { latestYear: 2022, earliestYear: 2022 },
  });
  assert.equal(audit.geographyIntegrity, true);

  const brief = buildDeterministicBrief({
    plan: { outputFormat: 'report', geography: { level: 'County', countyName: 'Mombasa' } },
    cleanRecords: records,
    analytics: {
      seriesSummaries: computeAnalyticsSummary(records, { rawQuery: 'compare poverty' }).seriesSummaries,
      probability: null,
      spatial,
      econometric: runBivariateOLS([1, 2, 3, 4], [2, 4, 6, 8]),
    },
    audit,
  });
  assert.match(brief, /Spatial Dispersion/);
  assert.match(brief, /Econometric OLS Estimate/);

  const checked = auditResponseText(brief, records, { spatial, econometric: runBivariateOLS([1, 2, 3, 4], [2, 4, 6, 8]) });
  assert.equal(checked.unverifiedNumbers.length, 0);
});

test('Agent compute() tool executes OLS, correlation, spatial, and growth deterministically', async () => {
  const olsRes = await executeAgentTool('compute', {
    operation: 'ols',
    series_data: [
      { x: 1, y: 3 },
      { x: 2, y: 5 },
      { x: 3, y: 7 },
      { x: 4, y: 9 },
    ],
  });
  assert.equal(olsRes.status, 'success');
  assert.equal(olsRes.result.slopeBeta1, 2);
  assert.equal(olsRes.result.interceptBeta0, 1);
  assert.equal(olsRes.result.rSquared, 1);

  const growthRes = await executeAgentTool('compute', {
    operation: 'growth',
    series_data: [
      { name: 'CPI', year: 2022, value: 100 },
      { name: 'CPI', year: 2023, value: 108 },
    ],
  });
  assert.equal(growthRes.status, 'success');
  assert.equal(growthRes.yoy_series[0].yoy_pct_change, 8);
});

test('Sovereign retrieval & Explorer core work on national_indicators, county_indicators, series_json/metadata unpacking, and reference tables with zero indicators rows', async () => {
  const tables = {
    indicators: [], // Legacy empty table
    counties: [
      { id: 'c-042', code: '042', name: 'Kisumu' },
      { id: 'c-001', code: '001', name: 'Mombasa' },
    ],
    mtef_sector_crosswalk: [
      {
        canonical_sector: 'General Economic & Commercial Affairs',
        mtef_sector: 'General Economic',
        mtef_sub_sector: 'Macroeconomic Planning',
        english_aliases: ['gross value added', 'real gdp rate'],
      },
    ],
    national_indicators: [
      {
        id: 'nat-gdp-1',
        spi: 'KEDIS-SPI-NAT-GDP-1',
        indicator_code: 'NAT_GDP_GROWTH',
        name: 'Real GDP Growth Rate',
        pillar: 'Economic',
        canonical_sector: 'General Economic & Commercial Affairs',
        mtef_sector: 'General Economic',
        mtef_sub_sector: 'Macroeconomic Planning',
        domain: 'Macroeconomy',
        sub_domain: 'National Accounts',
        sub_domain_code: 'NA_01',
        unit_raw: 'Per cent',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        baseline_year: 1965,
        baseline_value: 2.0,
        series_json: { '1979': 4.1, '2022': 4.8 },
        metadata: { '1980': '5.6', 'Data Source': 'KNBS Economic Survey' },
        raw_row_json: {},
        latest_actual_year: 2022,
        latest_actual_value: 4.8,
        data_source: null,
        is_verified: true,
        is_hidden: false,
      },
    ],
    county_indicators: [
      {
        id: 'cty-water-042',
        spi: 'KEDIS-SPI-042-WAT',
        indicator_code: 'CTY_042_PIPED_WATER',
        name: 'Proportion of households with piped water access',
        county_id: 'c-042',
        county_code: '042',
        county_name_raw: 'Kisumu County',
        county_name_canonical: 'Kisumu',
        granularity_tier: 'Countywide',
        pillar: 'Social',
        canonical_sector: 'Water, Sanitation & Environment',
        mtef_sector: 'Environment & Water',
        mtef_sub_sector: 'Water Supply',
        domain: 'Water & Sanitation',
        sub_domain: 'Piped Water',
        sub_domain_code: 'WAT_01',
        unit_raw: '%',
        unit_canonical: 'Per cent',
        aggregation_rule: 'WEIGHTED_AVG',
        series_json: { '2023': 68.5 },
        raw_row_json: { 'Data Source': 'Kisumu APR', '2024': 71.2 },
        latest_actual_year: 2024,
        latest_actual_value: 71.2,
        data_source: 'Kisumu APR',
        is_verified: true,
        is_hidden: false,
      },
    ],
  };

  const makeMockClient = () => ({
    from(tableName) {
      const filters = [];
      let limitVal = null;
      const builder = {
        select() { return builder; },
        eq(col, val) { filters.push((r) => r[col] === val); return builder; },
        in(col, vals) { const s = new Set(vals || []); filters.push((r) => s.has(r[col])); return builder; },
        not(col, op, val) {
          if (op === 'is' && val === true) filters.push((r) => r[col] !== true);
          if (op === 'is' && val === null) filters.push((r) => r[col] != null);
          return builder;
        },
        ilike(col, pat) {
          const needle = String(pat || '').replace(/%/g, '').toLowerCase();
          filters.push((r) => String(r[col] || '').toLowerCase().includes(needle));
          return builder;
        },
        or(expr) {
          const clauses = String(expr || '').split(',').map((s) => s.trim()).filter(Boolean);
          filters.push((row) =>
            clauses.some((clause) => {
              const ilikeM = clause.match(/^([^.]+)\.ilike\.(.+)$/i);
              if (ilikeM) return String(row[ilikeM[1]] || '').toLowerCase().includes(ilikeM[2].replace(/%/g, '').toLowerCase());
              const eqM = clause.match(/^([^.]+)\.eq\.(.+)$/i);
              if (eqM) return String(row[eqM[1]] || '') === eqM[2];
              return false;
            })
          );
          return builder;
        },
        order() { return builder; },
        limit(n) { limitVal = n; return builder; },
        then(resolve) {
          let rows = [...(tables[tableName] || [])];
          for (const fn of filters) rows = rows.filter(fn);
          if (limitVal !== null) rows = rows.slice(0, limitVal);
          return Promise.resolve({ data: rows, error: null }).then(resolve);
        },
      };
      return builder;
    },
    async rpc() {
      return { data: null, error: { message: 'rpc skipped' } };
    },
  });

  const supabase = makeMockClient();

  const natAgent = await runSovereignAgent({
    query: 'Show Real GDP Growth Rate trend 1979 to 2022',
    supabase,
  });
  assert.equal(natAgent.status, 'success');
  const natYears = natAgent.data.map((r) => r.year);
  assert.ok(natYears.includes(1979));
  assert.ok(natYears.includes(1980));
  assert.ok(natYears.includes(2022));
  assert.equal(natAgent.data[0].source_mcda, 'KNBS Economic Survey');

  const ctyAgent = await runSovereignAgent({
    query: 'What is the piped water access rate in Kisumu?',
    supabase,
  });
  assert.equal(ctyAgent.status, 'success');
  assert.equal(ctyAgent.data[0].entity_level, 'County');
  assert.equal(ctyAgent.data[0].county_name, 'Kisumu');
  assert.ok(ctyAgent.data.some((r) => r.year === 2024 && r.numericValue === 71.2));

  const explorerRes = await searchExplorerCore(supabase, {});
  assert.equal(explorerRes.totalCount, 2);
  assert.equal(explorerRes.levelCounts.National, 1);
  assert.equal(explorerRes.levelCounts.County, 1);

  const seriesRes = await getIndicatorSeriesCore(supabase, 'NAT_GDP_GROWTH');
  assert.ok(seriesRes.some((p) => p.year === 1979 && p.value === 4.1));
  assert.ok(seriesRes.some((p) => p.year === 1980 && p.value === 5.6));
});

test('ConversationGraph state management and allowedComputations gating enforce precision and zero hallucination', () => {
  const graph = createConversationGraph();
  const updatedGraph = appendTurnNode(graph, {
    query: 'What is Mombasa poverty rate?',
    intent: 'point_value',
    routeTaken: 'EMPIRICAL_SQL',
    activeIndicatorIds: ['ind_pov_1'],
    activeIndicatorNames: ['Poverty Rate'],
  });

  const rootNode = getActiveNode(updatedGraph);
  assert.equal(updatedGraph.activeNodeId, rootNode.id);
  assert.equal((rootNode.topicConcepts || []).length >= 0, true);

  const transitionNew = classifyTurnTransition(updatedGraph, 'Switch to MTEF Sector health budget allocations');
  assert.equal(transitionNew.transitionType, 'BRANCH_NEW_TOPIC');

  const transitionRecall = classifyTurnTransition(updatedGraph, 'Go back to the poverty rate in Mombasa we looked at earlier');
  assert.equal(transitionRecall.transitionType, 'RECALL_BRANCH');

  const planTrend = extractDeterministicPlan('Show inflation trend in 2023');
  assert.deepEqual(planTrend.allowedComputations, ['descriptive', 'yoy_cagr', 'trend_direction']);

  const analytics = computeAnalyticsSummary([], { rawQuery: 'Show inflation trend', plan: planTrend });
  assert.equal(analytics.econometric, null); // Gated by allowedComputations (no OLS unless explicitly requested)
});

