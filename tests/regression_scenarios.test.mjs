import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { extractDeterministicPlan, compileQueryPlan } from '../shared/sovereign/queryCompiler.js';
import { isSummableByRule, computeSpatialAnalytics, computeAnalyticsSummary } from '../shared/sovereign/mathEngine.js';
import { runSovereignAgent } from '../shared/sovereign/engine.js';
import { retrieveKippraPolicyEvidence } from '../shared/sovereign/retriever.js';
import { classifyTurnTransition, getActiveNode } from '../shared/agent/conversationState.js';
import { validatePolicyBriefCompleteness, parseStructuredPolicyBrief } from '../shared/sovereign/policyBriefBuilder.js';
import { exportArtifact, exportToPDF, buildWordDocumentBlob, cleanTextForPdf } from '../src/lib/export/reportExporter.js';

function createRichMockSupabase(tables = {}) {
  class QueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.limitCount = null;
      this.sortKey = null;
      this.sortAsc = true;
    }

    select() { return this; }
    eq(col, val) { this.filters.push((row) => row[col] === val); return this; }
    in(col, vals) {
      const set = new Set(Array.isArray(vals) ? vals : []);
      this.filters.push((row) => set.has(row[col]));
      return this;
    }
    is(col, val) {
      this.filters.push((row) => (val === null ? row[col] == null : row[col] === val));
      return this;
    }
    not(col, op, val) {
      if (op === 'is' && val === true) this.filters.push((row) => row[col] !== true);
      else if (op === 'is' && val === null) this.filters.push((row) => row[col] != null);
      return this;
    }
    ilike(col, pattern) {
      const regex = new RegExp(
        '^' + String(pattern || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$',
        'i'
      );
      this.filters.push((row) => regex.test(String(row[col] || '')));
      return this;
    }
    or(expr) {
      const clauses = String(expr || '').split(',').map((s) => s.trim()).filter(Boolean);
      this.filters.push((row) =>
        clauses.some((clause) => {
          const ilikeMatch = clause.match(/^([^.]+)\.ilike\.(.+)$/i);
          if (ilikeMatch) {
            const [, col, pat] = ilikeMatch;
            const regex = new RegExp(
              '^' + String(pat || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*') + '$',
              'i'
            );
            return regex.test(String(row[col] || ''));
          }
          const eqMatch = clause.match(/^([^.]+)\.eq\.(.+)$/i);
          if (eqMatch) {
            const [, col, v] = eqMatch;
            return String(row[col] || '') === v;
          }
          return false;
        })
      );
      return this;
    }
    order(col, opts = {}) {
      this.sortKey = col;
      this.sortAsc = opts.ascending !== false;
      return this;
    }
    limit(n) { this.limitCount = n; return this; }
    insert() { return this; }
    single() {
      const rows = this._exec();
      return Promise.resolve({ data: rows[0] || null, error: null });
    }
    _exec() {
      let rows = [...(tables[this.tableName] || [])];
      for (const fn of this.filters) rows = rows.filter(fn);
      if (this.sortKey) {
        const key = this.sortKey;
        const dir = this.sortAsc ? 1 : -1;
        rows.sort((a, b) => (a[key] > b[key] ? dir : a[key] < b[key] ? -dir : 0));
      }
      if (this.limitCount !== null) rows = rows.slice(0, this.limitCount);
      return rows;
    }
    then(resolve, reject) {
      return Promise.resolve({ data: this._exec(), error: null }).then(resolve, reject);
    }
  }

  return {
    from(tableName) { return new QueryBuilder(tableName); },
    async rpc() { return { data: null, error: { message: 'rpc disabled in unit test' } }; },
  };
}

function buildRegressionTables() {
  const nakuruRows = [];
  for (let i = 1; i <= 25; i++) {
    nakuruRows.push({
      id: `nak-c-${i}`,
      spi: `KEDIS-NAK-C-${i}`,
      indicator_code: `NAK_C_${i}`,
      name: i <= 5 ? `Nakuru Maternal Health Indicator ${i}` : `Nakuru County Indicator ${i}`,
      county_code: '032',
      county_name_canonical: 'Nakuru',
      county_name_raw: 'Nakuru',
      granularity_tier: 'Countywide',
      canonical_sector: i <= 5 ? 'Health' : 'Agriculture',
      unit_canonical: 'Per cent',
      aggregation_rule: 'AVERAGE',
      series_json: { '2022': 50 + i, '2023': 52 + i },
      latest_actual_year: 2023,
      latest_actual_value: 52 + i,
      data_source: 'Nakuru CIDP',
      is_verified: true,
      is_hidden: false,
    });
  }
  for (let i = 1; i <= 33; i++) {
    nakuruRows.push({
      id: `nak-w-${i}`,
      spi: `KEDIS-NAK-W-${i}`,
      indicator_code: `NAK_W_${i}`,
      name: i <= 4 ? `Nakuru Ward Health Immunization Rate ${i}` : `Nakuru Ward Indicator ${i}`,
      county_code: '032',
      county_name_canonical: 'Nakuru',
      county_name_raw: 'Nakuru',
      ward_name: `Ward ${i}`,
      granularity_tier: 'Ward',
      canonical_sector: i <= 4 ? 'Health' : 'Infrastructure',
      unit_canonical: 'Per cent',
      aggregation_rule: 'AVERAGE',
      series_json: { '2022': 40 + i, '2023': 41 + i },
      latest_actual_year: 2023,
      latest_actual_value: 41 + i,
      data_source: 'Nakuru CIDP',
      is_verified: true,
      is_hidden: false,
    });
  }

  return {
    counties: [
      { id: 'c-001', code: '001', name: 'Mombasa' },
      { id: 'c-006', code: '006', name: 'Taita/Taveta' },
      { id: 'c-010', code: '010', name: 'Marsabit' },
      { id: 'c-032', code: '032', name: 'Nakuru' },
      { id: 'c-042', code: '042', name: 'Kisumu' },
      { id: 'c-047', code: '047', name: 'Nairobi' },
    ],
    mtef_sector_crosswalk: [
      {
        canonical_sector: 'Education & Training',
        mtef_sector: 'Education',
        mtef_sub_sector: 'Early Childhood Education',
        english_aliases: ['ecde', 'enrolment', 'technical courses'],
      },
      {
        canonical_sector: 'Health',
        mtef_sector: 'Health',
        mtef_sub_sector: 'Preventive Care',
        english_aliases: ['immunization', 'vaccinated'],
      },
    ],
    national_indicators: [
      {
        id: 'nat-gdp',
        spi: 'KEDIS-NAT-GDP',
        indicator_code: 'NAT_REAL_GDP_GROWTH',
        name: 'Real GDP Growth Rate',
        canonical_sector: 'Macroeconomic',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '1979': 3.8, '1990': 4.2, '2010': 8.4, '2020': -0.3, '2021': 7.6, '2022': 4.8, '2028': 6.1, '2030': 7.0 },
        latest_actual_year: 2022,
        latest_actual_value: 4.8,
        latest_target_year: 2030,
        latest_target_value: 7.0,
        data_source: 'KNBS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'nat-cpi-headline',
        spi: 'KEDIS-NAT-CPI-ALL',
        indicator_code: 'NAT_HEADLINE_CPI',
        name: 'Annual Headline Consumer Price Index (CPI) Inflation Rate',
        canonical_sector: 'Macroeconomic',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 7.7, '2023': 7.7, '2024': 4.5 },
        latest_actual_year: 2024,
        latest_actual_value: 4.5,
        data_source: 'KNBS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'nat-cpi-food',
        spi: 'KEDIS-NAT-CPI-FOOD',
        indicator_code: 'NAT_FOOD_CPI',
        name: 'Annual Food Consumer Price Index (CPI) Inflation Rate',
        canonical_sector: 'Macroeconomic',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 13.8, '2023': 10.2, '2024': 5.8 },
        latest_actual_year: 2024,
        latest_actual_value: 5.8,
        data_source: 'KNBS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'nat-cpi-core',
        spi: 'KEDIS-NAT-CPI-CORE',
        indicator_code: 'NAT_CORE_CPI',
        name: 'Annual Core Consumer Price Index (CPI) Inflation Rate',
        canonical_sector: 'Macroeconomic',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 3.5, '2023': 4.1, '2024': 3.4 },
        latest_actual_year: 2024,
        latest_actual_value: 3.4,
        data_source: 'KNBS',
        is_verified: true,
        is_hidden: false,
      },
    ],
    county_indicators: [
      {
        id: 'tt-edu-1',
        spi: 'KEDIS-CNTY-00000401',
        indicator_code: 'TT_ECDE_NER',
        name: 'Net Enrolment Rate (NER) in ECDE',
        county_code: '006',
        county_name_canonical: 'Taita/Taveta',
        county_name_raw: 'Taita Taveta',
        granularity_tier: 'Countywide',
        canonical_sector: 'Education & Training',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2018': 62.1, '2020': 65.4, '2022': 71.0, '2024': 74.5, '2030': 90.0 },
        latest_actual_year: 2024,
        latest_actual_value: 74.5,
        latest_target_year: 2030,
        latest_target_value: 90.0,
        data_source: 'Taita/Taveta CIDP',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'tt-edu-2',
        spi: 'KEDIS-CNTY-00000402',
        indicator_code: 'TT_ECDE_CLASSROOMS',
        name: 'Number of modern ECDE classrooms constructed and equipped',
        county_code: '006',
        county_name_canonical: 'Taita/Taveta',
        county_name_raw: 'Taita Taveta',
        granularity_tier: 'Countywide',
        canonical_sector: 'Education & Training',
        unit_canonical: 'Number',
        aggregation_rule: 'SUM',
        series_json: { '2019': 12, '2021': 24, '2023': 38 },
        latest_actual_year: 2023,
        latest_actual_value: 38,
        data_source: 'Taita/Taveta CIDP',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'tt-edu-3',
        spi: 'KEDIS-CNTY-00000403',
        indicator_code: 'TT_TVET_ENROLMENT',
        name: 'Total number of youth enrolled in technical courses',
        county_code: '006',
        county_name_canonical: 'Taita/Taveta',
        county_name_raw: 'Taita Taveta',
        granularity_tier: 'Countywide',
        canonical_sector: 'Education & Training',
        unit_canonical: 'Number',
        aggregation_rule: 'SUM',
        series_json: { '2020': 1400, '2022': 2100, '2024': 2850 },
        latest_actual_year: 2024,
        latest_actual_value: 2850,
        data_source: 'Taita/Taveta CIDP',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'imm-msa-pct',
        spi: 'KEDIS-IMM-MSA-PCT',
        indicator_code: 'IMM_PCT_001',
        name: 'Full Immunization Coverage Rate (%)',
        county_code: '001',
        county_name_canonical: 'Mombasa',
        county_name_raw: 'Mombasa',
        granularity_tier: 'Countywide',
        canonical_sector: 'Health',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 79.4, '2023': 82.1 },
        latest_actual_year: 2023,
        latest_actual_value: 82.1,
        data_source: 'MOH KHIS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'imm-ksm-pct',
        spi: 'KEDIS-IMM-KSM-PCT',
        indicator_code: 'IMM_PCT_042',
        name: 'Full Immunization Coverage Rate (%)',
        county_code: '042',
        county_name_canonical: 'Kisumu',
        county_name_raw: 'Kisumu',
        granularity_tier: 'Countywide',
        canonical_sector: 'Health',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 85.0, '2023': 87.3 },
        latest_actual_year: 2023,
        latest_actual_value: 87.3,
        data_source: 'MOH KHIS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'imm-ksm-count',
        spi: 'KEDIS-IMM-KSM-NUM',
        indicator_code: 'IMM_NUM_042',
        name: 'Number of fully immunized children',
        county_code: '042',
        county_name_canonical: 'Kisumu',
        county_name_raw: 'Kisumu',
        granularity_tier: 'Countywide',
        canonical_sector: 'Health',
        unit_canonical: 'Number',
        aggregation_rule: 'SUM',
        series_json: { '2022': 28500, '2023': 30120 },
        latest_actual_year: 2023,
        latest_actual_value: 30120,
        data_source: 'MOH KHIS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'mrs-osr',
        spi: 'KEDIS-MRS-OSR',
        indicator_code: 'MRS_OSR_010',
        name: 'Own Source Revenue (OSR)',
        county_code: '010',
        county_name_canonical: 'Marsabit',
        county_name_raw: 'Marsabit',
        granularity_tier: 'Countywide',
        canonical_sector: 'Public Finance',
        unit_canonical: 'KES',
        aggregation_rule: 'SUM',
        series_json: { '2022': 125000000, '2023': 142000000 },
        latest_actual_year: 2023,
        latest_actual_value: 142000000,
        data_source: 'OCOB',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'pov-001',
        spi: 'KEDIS-POV-001',
        indicator_code: 'POV_001',
        name: 'Poverty Incidence Rate',
        county_code: '001',
        county_name_canonical: 'Mombasa',
        granularity_tier: 'Countywide',
        canonical_sector: 'Social Protection',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 27.0 },
        latest_actual_year: 2022,
        latest_actual_value: 27.0,
        data_source: 'KNBS KCHS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'pov-032',
        spi: 'KEDIS-POV-032',
        indicator_code: 'POV_032',
        name: 'Poverty Incidence Rate',
        county_code: '032',
        county_name_canonical: 'Nakuru',
        granularity_tier: 'Countywide',
        canonical_sector: 'Social Protection',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 38.2 },
        latest_actual_year: 2022,
        latest_actual_value: 38.2,
        data_source: 'KNBS KCHS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'pov-042',
        spi: 'KEDIS-POV-042',
        indicator_code: 'POV_042',
        name: 'Poverty Incidence Rate',
        county_code: '042',
        county_name_canonical: 'Kisumu',
        granularity_tier: 'Countywide',
        canonical_sector: 'Social Protection',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 39.0 },
        latest_actual_year: 2022,
        latest_actual_value: 39.0,
        data_source: 'KNBS KCHS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'pov-047',
        spi: 'KEDIS-POV-047',
        indicator_code: 'POV_047',
        name: 'Poverty Incidence Rate',
        county_code: '047',
        county_name_canonical: 'Nairobi',
        granularity_tier: 'Countywide',
        canonical_sector: 'Social Protection',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 16.5 },
        latest_actual_year: 2022,
        latest_actual_value: 16.5,
        data_source: 'KNBS KCHS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'unemp-001',
        spi: 'KEDIS-UNEMP-001',
        indicator_code: 'UNEMP_001',
        name: 'Youth Unemployment Rate',
        county_code: '001',
        county_name_canonical: 'Mombasa',
        granularity_tier: 'Countywide',
        canonical_sector: 'Labour & Employment',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 14.2 },
        latest_actual_year: 2022,
        latest_actual_value: 14.2,
        data_source: 'KNBS KCHS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'unemp-032',
        spi: 'KEDIS-UNEMP-032',
        indicator_code: 'UNEMP_032',
        name: 'Youth Unemployment Rate',
        county_code: '032',
        county_name_canonical: 'Nakuru',
        granularity_tier: 'Countywide',
        canonical_sector: 'Labour & Employment',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 17.8 },
        latest_actual_year: 2022,
        latest_actual_value: 17.8,
        data_source: 'KNBS KCHS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'unemp-042',
        spi: 'KEDIS-UNEMP-042',
        indicator_code: 'UNEMP_042',
        name: 'Youth Unemployment Rate',
        county_code: '042',
        county_name_canonical: 'Kisumu',
        granularity_tier: 'Countywide',
        canonical_sector: 'Labour & Employment',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 19.1 },
        latest_actual_year: 2022,
        latest_actual_value: 19.1,
        data_source: 'KNBS KCHS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'unemp-047',
        spi: 'KEDIS-UNEMP-047',
        indicator_code: 'UNEMP_047',
        name: 'Youth Unemployment Rate',
        county_code: '047',
        county_name_canonical: 'Nairobi',
        granularity_tier: 'Countywide',
        canonical_sector: 'Labour & Employment',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2022': 11.2 },
        latest_actual_year: 2022,
        latest_actual_value: 11.2,
        data_source: 'KNBS KCHS',
        is_verified: true,
        is_hidden: false,
      },
      ...nakuruRows,
    ],
    kippra_repo_chunks: [
      {
        id: 'kp-fiscal-1',
        document_id: 'KIPPRA-PB-2025-04',
        title: 'Fiscal Sustainability and Public Debt Consolidation in Kenya',
        publication_year: 2025,
        page_number: 12,
        handle: '123456789/4501',
        chunk_text: 'Achieving fiscal sustainability requires aligning expenditure ceilings with own-source revenue mobilization and growth-enhancing capital outlays.',
        source_url: 'https://repository.kippra.or.ke/handle/123456789/4501',
      },
    ],
  };
}

test('Group 1: Taita/Taveta Education -> active-set statistical analysis -> methodology explain -> quoted trend', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  const turn1 = await runSovereignAgent({
    query: 'What are the Education indicators in Taita Taveta County?',
    threadId: 'thr-grp1',
    supabase,
  });
  assert.equal(turn1.status, 'success');
  assert.equal(turn1.workingMemory.county_name, 'Taita/Taveta');
  assert.equal(turn1.data.length, 3);
  assert.equal(turn1.workingMemory.active_indicator_names.length, 3);

  const turn2 = await runSovereignAgent({
    query: 'Do statistical analysis on the indicators fetched above',
    threadId: 'thr-grp1',
    workingMemory: turn1.workingMemory,
    conversationGraph: turn1.conversationGraph,
    supabase,
  });
  assert.equal(turn2.status, 'success');
  assert.equal(turn2.plan.intent, 'active_set_analysis');
  assert.ok(turn2.analytics.length >= 2);
  assert.match(turn2.answer, /Net Enrolment Rate \(NER\) in ECDE/i);
  assert.match(turn2.answer, /ECDE classrooms/i);

  const turn3 = await runSovereignAgent({
    query: 'How do you analyze that data?',
    threadId: 'thr-grp1',
    workingMemory: turn2.workingMemory,
    conversationGraph: turn2.conversationGraph,
    supabase,
  });
  assert.equal(turn3.status, 'success');
  assert.equal(turn3.plan.intent, 'methodology_explain');
  assert.equal(turn3.routeTaken, 'ECONOMIC_THEORY');
  assert.match(turn3.answer, /Net Enrolment Rate \(NER\) in ECDE/i);

  const turn4 = await runSovereignAgent({
    query: 'Show trend for "Net Enrolment Rate (NER) in ECDE" in Taita/Taveta',
    threadId: 'thr-grp1',
    workingMemory: turn3.workingMemory,
    conversationGraph: turn3.conversationGraph,
    supabase,
  });
  assert.equal(turn4.status, 'success');
  assert.ok(turn4.data.every((r) => /Net Enrolment Rate/i.test(r.name)));
});

test('Group 2: Ambiguity pause & structured clarification resume without looping', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  const paused = await runSovereignAgent({
    query: 'Show CPI trend in Kenya',
    threadId: 'thr-grp2',
    supabase,
  });
  assert.equal(paused.status, 'needs_clarification');
  assert.ok(paused.clarification?.options?.length >= 2);
  assert.ok(paused.conversationGraph.pendingClarification);

  const chosen = paused.clarification.options[0];
  const resumed = await runSovereignAgent({
    query: chosen.rewrittenQuery,
    threadId: 'thr-grp2',
    workingMemory: paused.workingMemory,
    conversationGraph: paused.conversationGraph,
    clarificationReply: chosen,
    supabase,
  });
  assert.equal(resumed.status, 'success');
  assert.equal(resumed.conversationGraph.pendingClarification, null);
  assert.ok(resumed.data.length > 0);
});

test('Group 3: Nakuru 60 multi-tier catalog, Health refine, NO_MATCH isolation & branch recall', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  const cat60 = await runSovereignAgent({
    query: 'Show all 60 indicators in Nakuru',
    threadId: 'thr-grp3',
    supabase,
  });
  assert.equal(cat60.status, 'success');
  assert.equal(cat60.data.length, 60);
  assert.match(cat60.answer, /27 County/i);
  assert.match(cat60.answer, /33 Ward/i);
  assert.doesNotMatch(cat60.answer, /No County-tier records were found/i);

  const healthFilter = await runSovereignAgent({
    query: 'Filter to Health',
    threadId: 'thr-grp3',
    workingMemory: cat60.workingMemory,
    conversationGraph: cat60.conversationGraph,
    supabase,
  });
  assert.equal(healthFilter.status, 'success');
  assert.equal(healthFilter.data.length, 9);
  assert.match(healthFilter.answer, /5 County/i);

  const badTurn = await runSovereignAgent({
    query: 'ZZZ_NonExistent_999',
    threadId: 'thr-grp3',
    workingMemory: healthFilter.workingMemory,
    conversationGraph: healthFilter.conversationGraph,
    supabase,
  });
  assert.equal(badTurn.status, 'no_match');
  assert.equal(badTurn.workingMemory.county_name, 'Nakuru');
  assert.equal(getActiveNode(badTurn.conversationGraph)?.countyName, 'Nakuru');

  const transitionRecall = classifyTurnTransition(
    badTurn.conversationGraph,
    'Go back to the Nakuru indicators we looked at earlier'
  );
  assert.equal(transitionRecall.transitionType, 'RECALL_BRANCH');
  assert.equal(transitionRecall.recalledNode?.countyName, 'Nakuru');
});

test('Group 4: Topic switch isolation, OLS regression, 2030 target baseline preservation & Hybrid', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  const gdpRes = await runSovereignAgent({
    query: 'Switch topic: What is the national Real GDP growth rate from 1979 to 2022?',
    threadId: 'thr-grp4',
    workingMemory: { county_name: 'Nakuru', entity_level: 'County', dataset_scope: 'county' },
    supabase,
  });
  assert.equal(gdpRes.status, 'success');
  assert.equal(gdpRes.transitionType, 'BRANCH_NEW_TOPIC');
  assert.equal(gdpRes.workingMemory.county_name, 'Kenya');
  assert.ok(gdpRes.data.some((r) => r.year === 1979));
  assert.ok(gdpRes.data.some((r) => r.year === 2022));

  const olsRes = await runSovereignAgent({
    query: 'Run OLS regression',
    threadId: 'thr-grp4',
    workingMemory: gdpRes.workingMemory,
    conversationGraph: gdpRes.conversationGraph,
    supabase,
  });
  assert.equal(olsRes.status, 'success');
  assert.equal(olsRes.econometric_analytics?.mode, 'time_trend_ols');

  const targetRes = await runSovereignAgent({
    query: 'Compare with 2030 targets',
    threadId: 'thr-grp4',
    workingMemory: olsRes.workingMemory,
    conversationGraph: olsRes.conversationGraph,
    supabase,
  });
  assert.equal(targetRes.status, 'success');
  assert.ok(targetRes.data.some((r) => r.year === 2030 && r.series_type === 'projection_or_target'));
  assert.ok(targetRes.data.some((r) => r.year < 2025 && r.series_type === 'actual'));

  const hybridRes = await runSovereignAgent({
    query: 'Show historical trend + policy interventions',
    threadId: 'thr-grp4',
    workingMemory: targetRes.workingMemory,
    conversationGraph: targetRes.conversationGraph,
    supabase,
  });
  assert.equal(hybridRes.routeTaken, 'HYBRID_SYNTHESIS');
});

test('Group 5: Pure KIPPRA policy brief search routes to POLICY_RAG without SQL hijack', async (t) => {
  const supabase = createRichMockSupabase(buildRegressionTables());
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.hostname, 'repository.kippra.or.ke');
    assert.doesNotMatch(parsed.searchParams.get('query') || '', /\bsearch\b/i);
    return { ok: true, json: async () => ({ _embedded: { searchResult: { _embedded: { objects: [] } } } }) };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const plan = await extractDeterministicPlan('Search KIPPRA policy briefs on fiscal sustainability');
  assert.equal(plan.routeTaken, 'POLICY_RAG');

  const res = await runSovereignAgent({
    query: 'Search KIPPRA policy briefs on fiscal sustainability',
    supabase,
  });
  assert.equal(res.status, 'success');
  assert.equal(res.routeTaken, 'POLICY_RAG');
  assert.match(res.answer, /Fiscal Sustainability/i);
});

test('Group 6: Immunization coverage unit purity and non-additive % summation refusal', async () => {
  assert.equal(isSummableByRule('AVERAGE', 'Per cent', 'Full Immunization Coverage Rate (%)'), false);
  assert.equal(isSummableByRule('SUM', '%', 'Poverty Rate'), false);
  assert.equal(isSummableByRule('SUM', 'Number', 'Number of modern ECDE classrooms'), true);

  const supabase = createRichMockSupabase(buildRegressionTables());
  const compareRes = await runSovereignAgent({
    query: 'Compare immunization coverage in Mombasa vs Kisumu',
    supabase,
  });
  assert.equal(compareRes.status, 'success');
  assert.ok(compareRes.data.every((r) => r.unit === 'Per cent'));
  assert.ok(compareRes.spatial_analytics?.meanAcrossUnits < 100);

  const sumRefusal = await runSovereignAgent({
    query: 'Calculate total sum of immunization coverage across Kisumu and Mombasa',
    supabase,
  });
  assert.equal(sumRefusal.status, 'success');
  assert.match(sumRefusal.answer, /cannot be (?:summed|performed)|non-additive|not additive/i);

  const mixedCluster = computeSpatialAnalytics([
    { name: 'Coverage (%)', county_name: 'Mombasa', year: 2023, numericValue: 82.1, unit: 'Per cent', aggregation_rule: 'AVERAGE' },
    { name: 'Coverage (%)', county_name: 'Kisumu', year: 2023, numericValue: 87.3, unit: 'Per cent', aggregation_rule: 'AVERAGE' },
    { name: 'Children Immunized', county_name: 'Kisumu', year: 2023, numericValue: 30120, unit: 'Number', aggregation_rule: 'SUM' },
  ]);
  assert.equal(mixedCluster.unitCount, 2);
  assert.equal(mixedCluster.excludedIncompatibleCount, 1);
  assert.ok(mixedCluster.meanAcrossUnits < 100);
});

test('Group 7: Paired bivariate correlation runs cross-sectional bivariate_ols or refuses insufficient overlap', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  const corrRes = await runSovereignAgent({
    query: 'Run a correlation between poverty and unemployment',
    supabase,
  });
  assert.equal(corrRes.status, 'success');
  assert.equal(corrRes.econometric_analytics?.mode, 'bivariate_ols');
  assert.equal(corrRes.econometric_analytics?.n, 4);
  assert.ok(corrRes.econometric_analytics?.pearsonR !== null);

  // Sparse table with only 2 overlapping geos must NOT compute a fake Y~Year regression
  const tablesSparse = buildRegressionTables();
  tablesSparse.county_indicators = tablesSparse.county_indicators.filter(
    (r) => !/^(pov|unemp)-0(32|42)/.test(r.id)
  );
  const sparseRes = await runSovereignAgent({
    query: 'Run a correlation between poverty and unemployment',
    supabase: createRichMockSupabase(tablesSparse),
  });
  assert.equal(sparseRes.status, 'success');
  assert.equal(sparseRes.econometric_analytics, null);
  assert.match(sparseRes.answer, /insufficient paired observations|overlap/i);

  const noFakeYYear = computeAnalyticsSummary(
    [
      { name: 'Poverty Incidence Rate', indicator_id: 'POV', county_name: 'Mombasa', year: 2020, numericValue: 27, unit: 'Per cent' },
      { name: 'Poverty Incidence Rate', indicator_id: 'POV', county_name: 'Nairobi', year: 2021, numericValue: 16, unit: 'Per cent' },
      { name: 'Poverty Incidence Rate', indicator_id: 'POV', county_name: 'Kisumu', year: 2022, numericValue: 39, unit: 'Per cent' },
    ],
    {
      rawQuery: 'correlation between poverty and unemployment',
      plan: { intent: 'econometric_regression', isBivariate: true, allowedComputations: ['descriptive', 'ols_regression', 'correlation'] },
    }
  );
  assert.equal(noFakeYYear.econometric, null);
});

test('Group 8: Subject Integrity Gate blocks unrelated Own Source Revenue for cryptocurrency mining', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  const res = await runSovereignAgent({
    query: 'What is the cryptocurrency mining revenue in Marsabit?',
    supabase,
  });
  assert.equal(res.status, 'no_match');
  assert.equal(res.data.length, 0);
  assert.doesNotMatch(res.answer, /142,000,000|Own Source Revenue/i);
});

test('Group 9: Policy Brief decoupling, 9-section enforcement, anti-leakage, WinAnsi PDF & DOCX export', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  // 1A. Multi-indicator thread -> Generate Policy Brief
  const turn1 = await runSovereignAgent({
    query: 'What are the Education indicators in Taita Taveta County?',
    threadId: 'thr-brief-edu',
    supabase,
  });
  assert.equal(turn1.status, 'success');
  assert.equal(turn1.data.length, 3);
  const turn1Excerpt = turn1.answer.slice(0, 80);

  const promptBrief = await runSovereignAgent({
    query: 'Generate a Policy Brief for the above',
    threadId: 'thr-brief-edu',
    workingMemory: { ...turn1.workingMemory, lastRecords: turn1.data },
    conversationGraph: turn1.conversationGraph,
    supabase,
  });
  assert.equal(promptBrief.status, 'needs_clarification');
  assert.equal(promptBrief.clarification?.reason, 'missing_brief_topic');
  const briefOpt = promptBrief.clarification.options[0];
  const briefRes = await runSovereignAgent({
    query: briefOpt.rewrittenQuery,
    threadId: 'thr-brief-edu',
    workingMemory: { ...promptBrief.workingMemory, lastRecords: turn1.data },
    conversationGraph: promptBrief.conversationGraph,
    clarificationReply: briefOpt,
    supabase,
  });

  assert.equal(briefRes.status, 'success');
  assert.equal(briefRes.plan?.intent, 'artifact_generation');
  assert.ok(briefRes.artifactRequest);
  assert.equal(briefRes.artifactRequest.docType, 'policy_brief');

  // Anti-Echoing Decoupling Check: Must NOT echo Turn 1 answer verbatim
  const escapedExcerpt = turn1Excerpt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  assert.doesNotMatch(briefRes.answer, new RegExp(escapedExcerpt, 'i'));
  assert.doesNotMatch(briefRes.artifactRequest.sourceContent, new RegExp(escapedExcerpt, 'i'));

  // 9-Section Completeness Enforcer
  const validation = validatePolicyBriefCompleteness(briefRes.answer);
  assert.equal(validation.valid, true, `Missing sections: ${validation.missingSections.join(', ')}`);
  assert.equal(validation.missingSections.length, 0);

  // Title Rule: Strictly <= 12 words
  const titleMatch = briefRes.answer.match(/^#\s+([^\n]+)/m);
  assert.ok(titleMatch);
  const titleWords = titleMatch[1].trim().split(/\s+/);
  assert.ok(titleWords.length <= 12, `Title "${titleMatch[1]}" has ${titleWords.length} words (max 12)`);
  assert.ok((briefRes.artifactRequest.title || '').split(/\s+/).length <= 12);

  // Anti-Template-Leakage Filter
  assert.doesNotMatch(briefRes.answer, /\[TITLE OF THE POLICY BRIEF\]/i);
  assert.doesNotMatch(briefRes.answer, /\[X\]\s*per\s*cent/i);
  assert.doesNotMatch(briefRes.answer, /\[Name of Dataset/i);
  assert.doesNotMatch(briefRes.answer, /\[XX\/YYYY-YYYY\]/i);
  assert.doesNotMatch(briefRes.answer, /\[INSERT RELEVANT PHOTOGRAPH/i);
  assert.doesNotMatch(briefRes.answer, /\*\((?:Maximum|Guideline)/i);

  // 1B. Single-indicator thread -> Must NOT invent 'Secondary Indicator'
  const singleTurn = await runSovereignAgent({
    query: 'What is the unemployment rate in Mombasa?',
    threadId: 'thr-brief-single',
    supabase,
  });
  assert.equal(singleTurn.status, 'success');
  assert.equal(singleTurn.data.length, 1);

  const promptSingle = await runSovereignAgent({
    query: 'Generate a Policy Brief for the above',
    threadId: 'thr-brief-single',
    workingMemory: { ...singleTurn.workingMemory, lastRecords: singleTurn.data },
    conversationGraph: singleTurn.conversationGraph,
    supabase,
  });
  assert.equal(promptSingle.status, 'needs_clarification');
  assert.equal(promptSingle.clarification?.reason, 'missing_brief_topic');
  const singleOpt = promptSingle.clarification.options[0];
  const singleBrief = await runSovereignAgent({
    query: singleOpt.rewrittenQuery,
    threadId: 'thr-brief-single',
    workingMemory: { ...promptSingle.workingMemory, lastRecords: singleTurn.data },
    conversationGraph: promptSingle.conversationGraph,
    clarificationReply: singleOpt,
    supabase,
  });
  assert.equal(singleBrief.status, 'success');
  assert.doesNotMatch(singleBrief.answer, /Secondary Indicator/i);
  assert.equal(validatePolicyBriefCompleteness(singleBrief.answer).valid, true);

  // 1C. Fresh standalone topic brief with empty thread
  const freshBrief = await runSovereignAgent({
    query: 'Generate a Policy Brief on poverty in Mombasa',
    threadId: 'thr-brief-fresh',
    supabase,
  });
  assert.equal(freshBrief.status, 'success');
  assert.equal(freshBrief.plan?.intent, 'artifact_generation');
  assert.ok(freshBrief.data.length >= 1);
  assert.equal(validatePolicyBriefCompleteness(freshBrief.answer).valid, true);

  // 2. WinAnsi PDF sanitization & UTF-16BE garbling prevention
  const dirtyText =
    '**Headline** with *emphasis*, narrow\u202Fspace 8\u202Fbags/acre, \u22480.8%, \u2013 dash, \u2019quote, &amp; \\_escaped\\_';
  const cleaned = cleanTextForPdf(dirtyText);
  assert.equal(cleaned, "Headline with emphasis, narrow space 8 bags/acre, ~0.8%, - dash, 'quote, & _escaped_");
  assert.equal(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/.test(cleaned), false);

  // 3. PDF & Word Export with embedded KIPPRA Logo & Institution Branding
  const pdfRes = await exportToPDF({
    title: briefRes.artifactRequest.title,
    content: briefRes.answer,
    rows: briefRes.data,
    citations: briefRes.citations,
    onePage: true,
    docType: 'policy_brief',
  });
  assert.ok(pdfRes.fileName.endsWith('.pdf'));
  const pdfBuffer = Buffer.from(pdfRes.doc.output('arraybuffer'));
  assert.ok(pdfBuffer.byteLength > 10000, 'PDF should contain rendered 2-column layout and embedded KIPPRA logo');
  assert.doesNotMatch(pdfBuffer.toString('latin1'), /\u202F/);

  const docxBlob = await buildWordDocumentBlob({
    title: briefRes.artifactRequest.title,
    content: briefRes.answer,
    rows: briefRes.data,
    citations: briefRes.citations,
    onePage: true,
    docType: 'policy_brief',
  });
  assert.ok(docxBlob.size > 50000, 'Word document should embed the official KIPPRA PNG logo');

  // 4. Live-LLM Policy Brief markdown WITHOUT `>` blockquotes & WITH generic fallback title
  const liveLlmBriefMd = [
    '# THE KENYA INSTITUTE FOR PUBLIC POLICY RESEARCH AND ANALYSIS',
    '## Policy Brief No. PB/2026/12',
    '*Thinking Policy Together*',
    '',
    '# SCALING YOUTH DIGITAL SKILLS IN MOMBASA',
    '',
    '**By KEDIS AlphaEconomist Research Team**',
    '*Content subject to approval. | Date: December 2026*',
    '',
    '### POLICY MESSAGE:',
    '- **Core Policy Issue:** Youth underemployment in Mombasa hampers inclusive coastal transformation.',
    '- **Key Empirical Finding 1:** Digital trainees increased from 1 (2017) to 300 (2024) [KEDIS-CNTY-00000087].',
    '- **Headline Policy Recommendation:** Expand sub-county innovation hubs with Ministry of ICT.',
    '',
    '## 1. Introduction',
    '### (i) The Problem / Policy Issue',
    'Coastal urban youth face persistent skills mismatches across formal and digital value chains.',
    '',
    '## Why address youth digital skills in Mombasa?',
    'Expanding digital readiness accelerates county revenue mobilization and Vision 2030 targets.',
    '',
    '## 2. Key Findings',
    '### Sub-County Hub Uptake',
    'Ward-level enrollment rose steadily toward the 600 trainee target by 2027.',
    '',
    '### The analysis:',
    'Researchers analyzed longitudinal CIDP III administrative series covering Mvita and Changamwe sub-counties.',
    '',
    '## Conclusion / Policy Recommendations & Implications',
    '- Establish county digital innovation centers in every sub-county.',
    '',
    '## References',
    '- Mombasa County Government (2024). CIDP III Implementation Review.',
  ].join('\n');

  const parsedLive = parseStructuredPolicyBrief(liveLlmBriefMd, 'KEDIS One-Page Executive Policy Brief');
  assert.equal(parsedLive.title, 'SCALING YOUTH DIGITAL SKILLS IN MOMBASA');
  assert.equal(parsedLive.policyMessageBullets.length, 3);
  assert.match(parsedLive.introSection, /Coastal urban youth face persistent skills mismatches/);
  assert.match(parsedLive.whyBody, /Accelerates county revenue|Vision 2030/i);
  assert.match(parsedLive.keyFindingsSection, /600 trainee target/);
  assert.match(parsedLive.theAnalysisText, /longitudinal CIDP III/);
  assert.match(parsedLive.recommendationsSection, /innovation centers/);
  assert.match(parsedLive.referencesSection, /CIDP III Implementation Review/);

  const livePdfRes = await exportArtifact({
    format: 'pdf',
    title: 'KEDIS One-Page Executive Policy Brief',
    content: liveLlmBriefMd,
    onePage: true,
    docType: 'policy_brief',
  });
  assert.ok(livePdfRes.fileName.startsWith('scaling-youth-digital-skills-in-mombasa-policy-brief-'));
  const livePdfBuf = Buffer.from(livePdfRes.doc.output('arraybuffer'));
  assert.ok(livePdfBuf.byteLength > 10000);
  assert.doesNotMatch(livePdfBuf.toString('latin1'), /### POLICY MESSAGE/);

  const liveDocxBlob = await buildWordDocumentBlob({
    title: 'KEDIS One-Page Executive Policy Brief',
    content: liveLlmBriefMd,
    onePage: true,
    docType: 'policy_brief',
  });
  assert.ok(liveDocxBlob.size > 50000);
});

test('Group 10: Intelligent typo detection, garbled query clarification & clean resume without hallucination', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  // 1. Misspelled indicator + misspelled county -> pauses for confirmation
  const typoTurn = await runSovereignAgent({
    query: 'What is the unemploment rate in Mombsa?',
    threadId: 'thr-grp10-typo',
    supabase,
  });
  assert.equal(typoTurn.status, 'needs_clarification');
  assert.equal(typoTurn.clarification?.reason, 'spelling_typo');
  assert.ok(typoTurn.clarification?.options?.length >= 1);
  assert.match(typoTurn.clarification.options[0].rewrittenQuery, /unemployment.*Mombasa/i);

  // Confirming the suggested option executes cleanly against Mombasa unemployment series
  const confirmOpt = typoTurn.clarification.options[0];
  const resumedTypo = await runSovereignAgent({
    query: confirmOpt.rewrittenQuery,
    threadId: 'thr-grp10-typo',
    workingMemory: typoTurn.workingMemory,
    conversationGraph: typoTurn.conversationGraph,
    clarificationReply: confirmOpt,
    supabase,
  });
  assert.equal(resumedTypo.status, 'success');
  assert.equal(resumedTypo.conversationGraph.pendingClarification, null);
  assert.ok(resumedTypo.data.some((r) => /Mombasa/i.test(r.geography || r.county_name || '')));

  // 2. Garbled gibberish prompt -> pauses gracefully instead of hallucinating or out-of-scope
  const garbledTurn = await runSovereignAgent({
    query: 'zxqvwk trpl bcdfg',
    threadId: 'thr-grp10-garbled',
    supabase,
  });
  assert.equal(garbledTurn.status, 'needs_clarification');
  assert.equal(garbledTurn.clarification?.reason, 'unclear_or_garbled_query');
  assert.ok(garbledTurn.clarification?.options?.length >= 2);
});

test('Group 11: Two-pane Policy Brief timestamp attribution, zero raw table dumps, contextual export gating & KEDIS branding', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());
  const turn1 = await runSovereignAgent({
    query: 'What are the Education indicators in Taita Taveta County?',
    threadId: 'thr-grp11-brief',
    supabase,
  });
  assert.equal(turn1.status, 'success');

  const promptBrief = await runSovereignAgent({
    query: 'Generate a Policy Brief for the above',
    threadId: 'thr-grp11-brief',
    workingMemory: turn1.workingMemory,
    conversationGraph: turn1.conversationGraph,
    supabase,
  });
  assert.equal(promptBrief.status, 'needs_clarification');
  assert.equal(promptBrief.clarification?.reason, 'missing_brief_topic');
  const briefOpt = promptBrief.clarification.options[0];
  const briefRes = await runSovereignAgent({
    query: briefOpt.rewrittenQuery,
    threadId: 'thr-grp11-brief',
    workingMemory: promptBrief.workingMemory,
    conversationGraph: promptBrief.conversationGraph,
    clarificationReply: briefOpt,
    supabase,
  });
  assert.equal(briefRes.status, 'success');
  assert.match(briefRes.answer, /Generated by KEDIS Alpha Economist Agent/i);
  assert.match(briefRes.answer, /Date\s*&\s*Time:\s*\d{2}\s+[A-Za-z]{3}\s+\d{4},\s+\d{2}:\d{2}:\d{2}/i);
  assert.match(briefRes.answer, /\*Figure 1:/i);

  // Zero sprawling markdown tables inside the generated Policy Brief prose
  const tableLines = briefRes.answer.split('\n').filter((line) => /^\s*\|.+\|\s*$/.test(line));
  assert.equal(tableLines.length, 0, 'Policy Brief prose must use narrative + inline visual chart, not raw tables');

  const pdfRes = await exportToPDF({
    title: briefRes.artifactRequest.title,
    content: briefRes.answer,
    rows: briefRes.data,
    citations: briefRes.citations,
    onePage: true,
    docType: 'policy_brief',
    generatedAt: briefRes.artifactRequest.generatedAt,
  });
  assert.ok(pdfRes.doc.getNumberOfPages() >= 1);
  const pdfLatin = Buffer.from(pdfRes.doc.output('arraybuffer')).toString('latin1');
  assert.doesNotMatch(pdfLatin, /KEDIS Sovereign/i);

  // Verify contextual export button gating in CopilotMessage & AIChatPanel (no unconditional Generate Policy Brief)
  const copilotMsgSrc = readFileSync('src/components/staff/CopilotMessage.jsx', 'utf8');
  const aiChatSrc = readFileSync('src/pages/staff/DataExplorer/components/AIChatPanel.jsx', 'utf8');
  assert.doesNotMatch(copilotMsgSrc, /Generate Policy Brief/);
  assert.doesNotMatch(aiChatSrc, /Generate Policy Brief/);
  assert.match(copilotMsgSrc, /Policy Brief PDF/);
  assert.match(aiChatSrc, /Policy Brief PDF/);

  // Verify zero user-facing Sovereign labels in index.html & i18n translations
  const htmlSrc = readFileSync('index.html', 'utf8');
  const i18nSrc = readFileSync('src/lib/i18n.jsx', 'utf8');
  assert.doesNotMatch(htmlSrc, /sovereign/i);
  assert.doesNotMatch(i18nSrc, /sovereign/i);
});

test('Group 12: LLM-first semantic query planning separates intent from DB concepts and strips analytical meta-prose', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  let llmInvoked = false;
  const mockLlmCall = async (messages) => {
    llmInvoked = true;
    assert.match(messages[0].content, /metric_concepts/i);
    return {
      content: JSON.stringify({
        intent: 'STAT_ANALYSIS',
        ambiguity: { is_ambiguous: false, reason: 'none', clarification_question: '', options: [] },
        geography: { tier: 'county', location_names: ['Mombasa'] },
        temporal: { years: [], start_year: null, end_year: null },
        asks_catalog: false,
        asks_trend: true,
        asks_comparison: false,
        asks_forecast: false,
        asks_summation: false,
        candidate_sectors: ['Labour & Employment'],
        kedis_db_params: {
          metric_concepts: ['youth unemployment'],
          domain_keywords: ['employment', 'labour'],
        },
        kippra_repo_params: { search_terms: ['youth unemployment mombasa'] },
        artifact_request: null,
      }),
    };
  };

  const compiled = await compileQueryPlan({
    query: 'Could you perform a comprehensive evaluation and give me deep insights on youth unemployment patterns in Mombasa?',
    llmCall: mockLlmCall,
  });
  assert.equal(llmInvoked, true);
  assert.ok(compiled.topicConcepts.includes('youth unemployment'));
  assert.equal(compiled.topicConcepts.some((t) => /\b(insights|perform|evaluation|comprehensive|patterns|deep)\b/i.test(t)), false);
  assert.ok(compiled.candidateSectors.includes('Labour & Employment'));
  assert.equal(compiled.geography.countyName, 'Mombasa');
  assert.equal(compiled.intent, 'time_series');

  // Even end-to-end without llmCall, meta-prose like "insights" must never act as literal filter and block Mombasa unemployment
  const deterministicEndToEnd = await runSovereignAgent({
    query: 'Give me deep insights and evaluate youth unemployment patterns in Mombasa',
    supabase,
  });
  assert.equal(deterministicEndToEnd.status, 'success');
  assert.ok(deterministicEndToEnd.data.some((r) => /Unemployment/i.test(r.name)));
});

test('Group 13: Four-stage progressive retrieval uses RPC, MTEF crosswalk/catalog widening, trigram similarity, and KIPPRA literature fallback', async () => {
  const tables = {
    ...buildRegressionTables(),
    metric_catalog: [
      {
        indicator_id: 'IND-ECDE-001',
        name: 'Net Enrolment Rate (NER) in ECDE',
        canonical_sector: 'Education & Training',
        entity_level: 'County',
        data_source: 'Taita Taveta CIDP',
        sample_spi: 'KEDIS-EDU-001',
      },
    ],
    kippra_repo_chunks: [
      {
        id: 'chunk-blue-01',
        title: 'Blue Economy & Maritime Governance in Coastal Kenya',
        publication_year: 2024,
        document_type: 'Policy Brief',
        document_url: 'https://repository.kippra.or.ke/handle/123456789/999',
        chunk_text: 'Integrated port logistics and artisanal fisheries governance strengthen coastal resilience in Lamu and Mombasa.',
      },
    ],
  };

  let progressiveRpcCalled = false;
  const baseMock = createRichMockSupabase(tables);
  const progressiveSupabase = {
    from: (name) => baseMock.from(name),
    async rpc(fnName, args) {
      if (fnName === 'search_indicators_progressive') {
        progressiveRpcCalled = true;
        if ((args?.p_terms || []).some((t) => /unemployment/i.test(t))) {
          return {
            data: tables.county_indicators
              .filter((r) => /Unemployment/i.test(r.name) && r.county_name_canonical === 'Mombasa')
              .map((r) => ({ ...r, retrieval_stage: 1, match_score: 0.95 })),
            error: null,
          };
        }
        return { data: [], error: null };
      }
      return baseMock.rpc(fnName, args);
    },
  };

  // Stage 1 RPC hit
  const rpcRes = await runSovereignAgent({
    query: 'What is the unemployment rate in Mombasa?',
    supabase: progressiveSupabase,
  });
  assert.equal(progressiveRpcCalled, true);
  assert.equal(rpcRes.status, 'success');
  assert.ok(rpcRes.data.some((r) => /Unemployment/i.test(r.name)));

  // Stage 2 MTEF crosswalk + metric_catalog widening on phrasing without literal acronym "ECDE"
  let stage2Res = await runSovereignAgent({
    query: 'Analyze early childhood schooling outcomes in Taita/Taveta',
    supabase: progressiveSupabase,
  });
  if (stage2Res.status === 'needs_clarification') {
    const ecdeOpt = stage2Res.clarification?.options?.find((o) => /ECDE/i.test(o.label || o.indicatorName || ''));
    assert.ok(ecdeOpt, 'Expected Stage 2 crosswalk widening to surface ECDE indicator option(s)');
    stage2Res = await runSovereignAgent({
      query: ecdeOpt.rewrittenQuery,
      workingMemory: stage2Res.workingMemory,
      conversationGraph: stage2Res.conversationGraph,
      clarificationReply: ecdeOpt,
      supabase: progressiveSupabase,
    });
  }
  assert.equal(stage2Res.status, 'success');
  assert.ok(stage2Res.data.some((r) => /ECDE/i.test(r.name)));

  // Stage 4 KIPPRA Repository fallback with transparent KEDIS available sectors reporting when numeric domain is absent
  const stage4Res = await runSovereignAgent({
    query: 'What does KIPPRA research say about maritime governance and fisheries resilience in Mombasa?',
    supabase: progressiveSupabase,
  });
  assert.equal(stage4Res.status, 'success');
  assert.match(stage4Res.answer, /Blue Economy|Maritime Governance/i);
});

test('Group 14: Confirmed custom Policy Brief title runs fresh DB retrieval even with empty workingMemory.lastRecords', async () => {
  const supabase = createRichMockSupabase(buildRegressionTables());

  const turn1 = await runSovereignAgent({
    query: 'What indicators are available in Mombasa?',
    threadId: 'thr-custom-brief-fresh',
    supabase,
  });
  assert.equal(turn1.status, 'success');

  // User triggers Policy Brief prompt
  const promptTurn = await runSovereignAgent({
    query: 'Generate a Policy Brief',
    threadId: 'thr-custom-brief-fresh',
    workingMemory: { ...turn1.workingMemory, lastRecords: [] },
    conversationGraph: turn1.conversationGraph,
    supabase,
  });
  assert.equal(promptTurn.status, 'needs_clarification');
  assert.equal(promptTurn.clarification?.reason, 'missing_brief_topic');

  // User types a LONG custom title mentioning a county (without clicking an option chip, and with empty lastRecords!)
  const customTitle = 'Policy Pathways for Strengthening Youth Unemployment Resilience in Mombasa County';
  const briefRes = await runSovereignAgent({
    query: customTitle,
    threadId: 'thr-custom-brief-fresh',
    workingMemory: { ...promptTurn.workingMemory, lastRecords: [] },
    conversationGraph: promptTurn.conversationGraph,
    supabase,
  });

  assert.equal(briefRes.status, 'success');
  assert.equal(briefRes.plan?.intent, 'artifact_generation');
  assert.ok(briefRes.data.length >= 1, 'Expected fresh DB retrieval to load Youth Unemployment rows for Mombasa');
  assert.ok(briefRes.data.some((r) => /Youth Unemployment/i.test(r.name)));
  assert.equal(validatePolicyBriefCompleteness(briefRes.answer).valid, true);
  assert.doesNotMatch(briefRes.answer, /Targeted Socio-Economic Indicator|verified baseline|KEDIS-EMP-001/i);
});

test('Group 15: Policy Brief with zero KEDIS numeric matches builds clean 9-section brief from KIPPRA repo with zero placeholders', async () => {
  const tables = {
    ...buildRegressionTables(),
    kippra_repo_chunks: [
      {
        id: 'chunk-blue-lamu',
        title: 'Blue Economy & Maritime Security Brief',
        publication_year: 2024,
        document_type: 'Policy Brief',
        document_url: 'https://repository.kippra.or.ke/handle/123456789/777',
        chunk_text: 'Enhancing artisanal landing-site cold chains lowers post-harvest fish losses along coastal counties.',
      },
    ],
  };
  const supabase = createRichMockSupabase(tables);

  const promptTurn = await runSovereignAgent({
    query: 'Generate a Policy Brief for the above',
    threadId: 'thr-sparse-brief',
    supabase,
  });
  assert.equal(promptTurn.status, 'needs_clarification');
  assert.equal(promptTurn.clarification?.reason, 'missing_brief_topic');

  const sparseRes = await runSovereignAgent({
    query: 'Maritime Fisheries Cold Chain Governance',
    threadId: 'thr-sparse-brief',
    workingMemory: promptTurn.workingMemory,
    conversationGraph: promptTurn.conversationGraph,
    supabase,
  });

  assert.equal(sparseRes.status, 'success');
  assert.equal(validatePolicyBriefCompleteness(sparseRes.answer).valid, true);
  assert.doesNotMatch(sparseRes.answer, /Targeted Socio-Economic Indicator|verified baseline|KEDIS-EMP-001/i);
  assert.match(sparseRes.answer, /Zero quantitative indicator rows|0 verified empirical rows/i);
  assert.match(sparseRes.answer, /Blue Economy|cold chains/i);
});

test('Group 16: Broad sector insights ("Give me insights about ICT sector") run trend, causal, nowcast & rich narrative synthesis without fallback lookup table', async () => {
  const ictTables = {
    ...buildRegressionTables(),
    national_indicators: [
      ...buildRegressionTables().national_indicators,
      {
        id: 'nat-ict-lit',
        spi: 'KEDIS-NAT-ICT-01',
        indicator_code: 'NAT_ICT_LITERACY',
        name: '% of people aged 15+ who have undergone ICT literacy training',
        canonical_sector: 'Energy, Infrastructure & ICT',
        mtef_sector: 'Energy, Infrastructure and ICT',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2019': 24, '2020': 29, '2021': 34, '2022': 38, '2023': 42 },
        latest_actual_year: 2023,
        latest_actual_value: 42,
        data_source: 'KNBS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'nat-ict-net',
        spi: 'KEDIS-NAT-ICT-02',
        indicator_code: 'NAT_BROADBAND_ACCESS',
        name: 'Household Internet and Broadband Penetration Rate',
        canonical_sector: 'Energy, Infrastructure & ICT',
        mtef_sector: 'Energy, Infrastructure and ICT',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2019': 18, '2020': 23, '2021': 29, '2022': 33, '2023': 39 },
        latest_actual_year: 2023,
        latest_actual_value: 39,
        data_source: 'CAK / KNBS',
        is_verified: true,
        is_hidden: false,
      },
    ],
    kippra_repo_chunks: [
      {
        id: 'chunk-ict-1',
        title: 'Digital Economy & Skills Transformation in Kenya',
        publication_year: 2024,
        document_type: 'Working Paper',
        document_url: 'https://repository.kippra.or.ke/handle/123456789/901',
        chunk_text: 'Expanding youth ICT literacy training accelerates digital service uptake and formal MSME e-commerce adoption when paired with last-mile broadband affordability.',
      },
    ],
  };

  let analyticalPanelRpcCalled = false;
  const baseMock = createRichMockSupabase(ictTables);
  const ictSupabase = {
    from: (name) => baseMock.from(name),
    async rpc(fnName, args) {
      if (fnName === 'search_sector_analytical_panel') {
        analyticalPanelRpcCalled = true;
        return {
          data: ictTables.national_indicators.filter((r) => /ICT|Broadband/i.test(r.name)),
          error: null,
        };
      }
      return baseMock.rpc(fnName, args);
    },
  };

  // 16A: Deterministic analytical narrative fallback (no external LLM) must NOT dump a raw lookup header
  const offlineInsights = await runSovereignAgent({
    query: 'Give me insights about ICT sector',
    supabase: ictSupabase,
  });

  assert.equal(analyticalPanelRpcCalled, true);
  assert.equal(offlineInsights.status, 'success');
  assert.equal(offlineInsights.plan?.analyticalDepth, 'insights');
  assert.equal(offlineInsights.plan?.routeTaken, 'HYBRID_SYNTHESIS');
  assert.ok(offlineInsights.trend_diagnostics?.analyzedSeriesCount >= 2);
  assert.ok(offlineInsights.causal_drivers?.pairCount >= 1);
  assert.ok(offlineInsights.nowcasts?.length >= 1);
  assert.match(offlineInsights.answer, /### Executive Insights/);
  assert.match(offlineInsights.answer, /### Observed Trends & Structural Patterns/);
  assert.match(offlineInsights.answer, /### Econometric & Causal Driver Associations/);
  assert.match(offlineInsights.answer, /### Current-Year Model Nowcast/);
  assert.doesNotMatch(offlineInsights.answer, /Here are \d+ verified National indicators/i);
  assert.ok(offlineInsights.chart && Array.isArray(offlineInsights.chart.data));

  // 16B: LLM-synthesized narrative citing derived trend, correlation, and nowcast figures passes Critic Gate cleanly
  const mockLlmCall = async (messages) => {
    const sys = messages?.[0]?.content || '';
    if (/Epistemic Semantic Planner/i.test(sys)) {
      return {
        content: JSON.stringify({
          intent: 'HYBRID_SYNTHESIS',
          transition_type: 'NEW_ROOT',
          rewritten_query: 'Analyze ICT sector indicators, trends, drivers, and policy insights in Kenya',
          dataset_scope: 'national',
          analysis_type: 'descriptive',
          analytical_depth: 'insights',
          analytical_goals: ['trend_diagnostics', 'cross_series_correlation', 'causal_drivers', 'nowcasting'],
          is_broad_domain: true,
          scenario_params: { shock_pct: null, horizon_years: null, target_concept: null },
          allowed_computations: ['descriptive', 'yoy_cagr', 'trend_diagnostics', 'cross_series_correlation', 'causal_drivers', 'nowcasting'],
          asks_catalog: false,
          asks_trend: true,
          asks_comparison: false,
          asks_forecast: false,
          asks_summation: false,
          candidate_sectors: ['Energy, Infrastructure & ICT'],
          ambiguity: { is_ambiguous: false, reason: null, clarification_question: null, options: [] },
          use_kedis_db: true,
          kedis_db_params: { metric_concepts: ['ict'], county: null, strict_entity_level: null, requires_multi_county_comparison: false, indicator_id: null },
          use_kippra_repo: true,
          kippra_repo_query: 'ict digital economy infrastructure literacy',
          use_verified_web: false,
          requires_out_of_scope_guidance: false,
        }),
        provider: 'mock_llm',
      };
    }

    const latestNc = offlineInsights.nowcasts[0];
    const topPair = offlineInsights.causal_drivers.pairs[0];
    return {
      content:
        `### Executive Insights\n` +
        `Kenya's ICT sector shows sustained expansion: ICT literacy training reached **42%** in 2023 (up from **24%** in 2019) [SPI: KEDIS-NAT-ICT-01 | indicator_id: NAT_ICT_LITERACY | Kenya (National)], moving closely with household broadband penetration at **39%** in 2023 [SPI: KEDIS-NAT-ICT-02 | indicator_id: NAT_BROADBAND_ACCESS | Kenya (National)].\n\n` +
        `### Econometric & Causal Context\n` +
        `Bivariate correlation across 2019–2023 indicates a strong positive association (**r = ${topPair.pearsonR}**, **R² = ${topPair.rSquared}**; n=${topPair.n}, non-causal). KIPPRA literature highlights that pairing youth skills training with broadband affordability drives MSME adoption [KIPPRA-PPR: Digital Economy & Skills Transformation in Kenya (2024)].\n\n` +
        `### Model Nowcast\n` +
        `A damped-trend **Model Nowcast** projects ${latestNc.indicator} to **${latestNc.nowcastValue}%** in ${latestNc.targetYear} (RMSE ${latestNc.rmse}).`,
      provider: 'mock_llm',
    };
  };

  const llmInsights = await runSovereignAgent({
    query: 'Give me insights about ICT sector',
    supabase: ictSupabase,
    llmCall: mockLlmCall,
  });

  assert.equal(llmInsights.status, 'success');
  assert.equal(llmInsights.provider, 'mock_llm');
  assert.doesNotMatch(llmInsights.answer, /Narrative response was withheld/i);
  assert.match(llmInsights.answer, /Model Nowcast/);
  assert.match(llmInsights.answer, /KIPPRA-PPR/);
});

test('Group 17: Scenario Simulation computes bounded Baseline/Upside/Downside horizon paths and scenario chart', async () => {
  const simTables = {
    ...buildRegressionTables(),
    national_indicators: [
      ...buildRegressionTables().national_indicators,
      {
        id: 'nat-ict-lit',
        spi: 'KEDIS-NAT-ICT-01',
        indicator_code: 'NAT_ICT_LITERACY',
        name: '% of people aged 15+ who have undergone ICT literacy training',
        canonical_sector: 'Energy, Infrastructure & ICT',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2019': 24, '2020': 29, '2021': 34, '2022': 38, '2023': 42 },
        latest_actual_year: 2023,
        latest_actual_value: 42,
        data_source: 'KNBS',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'nat-ict-net',
        spi: 'KEDIS-NAT-ICT-02',
        indicator_code: 'NAT_BROADBAND_ACCESS',
        name: 'Household Internet and Broadband Penetration Rate',
        canonical_sector: 'Energy, Infrastructure & ICT',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2019': 18, '2020': 23, '2021': 29, '2022': 33, '2023': 39 },
        latest_actual_year: 2023,
        latest_actual_value: 39,
        data_source: 'CAK / KNBS',
        is_verified: true,
        is_hidden: false,
      },
    ],
  };

  const simSupabase = createRichMockSupabase(simTables);
  const simRes = await runSovereignAgent({
    query: 'What could happen if ICT training increases by 20% over the next 3 years?',
    supabase: simSupabase,
  });

  assert.equal(simRes.status, 'success');
  assert.equal(simRes.plan?.analyticalDepth, 'scenario_simulation');
  assert.ok(Array.isArray(simRes.scenarios) && simRes.scenarios.length >= 1);
  const firstScen = simRes.scenarios[0];
  assert.equal(firstScen.horizonYears, 3);
  assert.equal(firstScen.shockMagnitudePct, 20);
  assert.equal(firstScen.trajectory.length, 3);
  for (const pt of firstScen.trajectory) {
    assert.ok(pt.ambitiousUpside >= pt.baseline && pt.baseline >= pt.downsideDrag);
    assert.ok(pt.ambitiousUpside <= 100 && pt.downsideDrag >= 0);
  }
  assert.match(simRes.answer, /### Scenario Simulation/);
  assert.ok(simRes.chart?.series?.some((s) => /Upside/i.test(s)));
});

test('Group 18: Dynamic Plan-Reason-Act-Observe Managed Agent executes multi-step tools on open-ended policy trade-offs and blocks guidelines in Q&A', async () => {
  const tradeOffTables = {
    ...buildRegressionTables(),
    national_indicators: [
      ...buildRegressionTables().national_indicators,
      {
        id: 'nat-fiscal-def',
        spi: 'KEDIS-NAT-FISCAL-01',
        indicator_code: 'NAT_FISCAL_DEFICIT',
        name: 'National Fiscal Deficit (% of GDP)',
        canonical_sector: 'Public Administration & International Relations',
        mtef_sector: 'Public Administration & International Relations',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2019': 7.4, '2020': 8.2, '2021': 7.9, '2022': 6.2, '2023': 5.6 },
        latest_actual_year: 2023,
        latest_actual_value: 5.6,
        data_source: 'National Treasury',
        is_verified: true,
        is_hidden: false,
      },
      {
        id: 'nat-youth-emp',
        spi: 'KEDIS-NAT-YOUTH-01',
        indicator_code: 'NAT_YOUTH_UNEMP',
        name: 'Youth Unemployment Rate (Aged 18-34)',
        canonical_sector: 'Social Protection, Culture & Recreation',
        mtef_sector: 'Social Protection, Culture & Recreation',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2019': 13.8, '2020': 16.5, '2021': 15.1, '2022': 14.2, '2023': 13.4 },
        latest_actual_year: 2023,
        latest_actual_value: 13.4,
        data_source: 'KNBS',
        is_verified: true,
        is_hidden: false,
      },
    ],
    kippra_repo_documents: [
      {
        id: 'doc-fiscal-youth',
        title: 'Fiscal Consolidation and Youth Employment Linkages in Kenya',
        publication_year: 2024,
        document_type: 'Policy Brief',
        sector: 'General Economic & Commercial Affairs',
        authority_tier: 1,
        is_current: true,
        handle_uri: 'https://repository.kippra.or.ke/handle/123456789/1101',
      },
      {
        id: 'doc-template-poison',
        title: 'KIPPRA Institutional Policy Brief Writing Guidelines',
        publication_year: 2024,
        document_type: 'Template',
        doc_role: 'generation_guideline',
        collection_name: 'KIPPRA Institutional Guidelines',
      },
    ],
    kippra_repo_chunks: [
      {
        id: 'chunk-fiscal-1',
        document_id: 'doc-fiscal-youth',
        title: 'Fiscal Consolidation and Youth Employment Linkages in Kenya',
        publication_year: 2024,
        document_type: 'Policy Brief',
        sector: 'General Economic & Commercial Affairs',
        authority_tier: 1,
        is_current: true,
        section_heading: 'Fiscal Trade-Offs & MSME Hiring',
        handle_uri: 'https://repository.kippra.or.ke/handle/123456789/1101',
        chunk_text: 'Protecting capital-forming TVET skills budgets and MSME credit guarantees during fiscal consolidation prevents sharp youth hiring contractions while raising medium-term tax compliance.',
      },
      {
        id: 'chunk-template-poison',
        document_id: 'doc-template-poison',
        title: 'KIPPRA Institutional Policy Brief Writing Guidelines',
        doc_role: 'generation_guideline',
        chunk_text: '# THE KENYA INSTITUTE FOR PUBLIC POLICY RESEARCH AND ANALYSIS POLICY BRIEF No. [TITLE OF THE POLICY BRIEF] youth fiscal consolidation template',
      },
    ],
  };

  const supabase = createRichMockSupabase(tradeOffTables);
  const basePlan = extractDeterministicPlan('How can Kenya balance fiscal consolidation with youth employment?', []);
  assert.equal(basePlan.requiresManagedAgentLoop, true);
  assert.ok(Array.isArray(basePlan.decomposedSubquestions) && basePlan.decomposedSubquestions.length >= 2);
  assert.notEqual(basePlan.routeTaken, 'OUT_OF_SCOPE_WEB');

  let agentTurn = 0;
  let observedBlockedGuidelineResult = null;
  let guidelinesExposedInTools = false;

  const mockAgentLlm = async (messages, opts = {}) => {
    const sys = messages?.[0]?.content || '';
    if (/Epistemic Semantic Planner/i.test(sys)) {
      return {
        content: JSON.stringify({
          intent: 'HYBRID_SYNTHESIS',
          transition_type: 'NEW_ROOT',
          rewritten_query: 'Analyze Kenya fiscal consolidation trade-offs and youth employment policy options',
          dataset_scope: 'national',
          analysis_type: 'descriptive',
          analytical_depth: 'insights',
          audience_register: 'policymaker',
          requires_managed_agent_loop: true,
          decomposed_subquestions: [
            'What do verified KEDIS indicators show on fiscal deficit and youth unemployment?',
            'What fiscal consolidation trade-offs and MSME/TVET mechanisms does KIPPRA identify?',
          ],
          policy_metadata_filters: {
            lexical_terms: ['fiscal consolidation', 'youth employment', 'MSME'],
            document_types: ['Policy Brief', 'Discussion Paper'],
            current_only: true,
          },
          analytical_goals: ['trend_diagnostics', 'causal_drivers'],
          is_broad_domain: true,
          allowed_computations: ['descriptive', 'yoy_cagr', 'trend_diagnostics', 'causal_drivers'],
          use_kedis_db: true,
          kedis_db_params: { metric_concepts: ['fiscal', 'youth'], county: null },
          use_kippra_repo: true,
          kippra_repo_query: 'fiscal consolidation youth employment',
          use_verified_web: false,
          requires_out_of_scope_guidance: false,
        }),
        provider: 'mock_llm',
      };
    }

    if (Array.isArray(opts.tools) && opts.tools.some((t) => t?.function?.name === 'get_kippra_guidelines')) {
      guidelinesExposedInTools = true;
    }

    const lastToolMsg = [...messages].reverse().find((m) => m.role === 'tool' && m.name === 'get_kippra_guidelines');
    if (lastToolMsg) {
      observedBlockedGuidelineResult = JSON.parse(lastToolMsg.content);
    }

    agentTurn++;
    if (agentTurn === 1) {
      return {
        content: '',
        toolCalls: [
          {
            id: 'tc_bad_guide',
            function: { name: 'get_kippra_guidelines', arguments: JSON.stringify({ document_type: 'policy_brief' }) },
          },
          {
            id: 'tc_ind_1',
            function: { name: 'search_indicators', arguments: JSON.stringify({ query: 'fiscal youth', is_broad_domain: true }) },
          },
        ],
      };
    }
    if (agentTurn === 2) {
      return {
        content: '',
        toolCalls: [
          {
            id: 'tc_pol_1',
            function: { name: 'search_policy_docs', arguments: JSON.stringify({ query: 'fiscal consolidation youth employment', current_only: true }) },
          },
          {
            id: 'tc_comp_1',
            function: { name: 'compute', arguments: JSON.stringify({ metric: 'trend_diagnostics' }) },
          },
        ],
      };
    }

    return {
      content:
        `### Direct Takeaway\n` +
        `Balancing fiscal consolidation with youth employment in Kenya requires preserving capital-forming skills and MSME credit budgets while narrowing non-priority recurrent deficits.\n\n` +
        `### Empirical & KIPPRA Evidence\n` +
        `- National fiscal deficit narrowed from **7.4%** (2019) to **5.6%** of GDP (2023) [SPI: KEDIS-NAT-FISCAL-01 | indicator_id: NAT_FISCAL_DEFICIT | Kenya (National)].\n` +
        `- Youth unemployment rate stood at **13.4%** in 2023 [SPI: KEDIS-NAT-YOUTH-01 | indicator_id: NAT_YOUTH_UNEMP | Kenya (National)].\n` +
        `- KIPPRA policy analysis shows protecting TVET budgets and MSME credit guarantees during consolidation sustains youth hiring and medium-term tax compliance [KIPPRA-PPR: Fiscal Consolidation and Youth Employment Linkages in Kenya (2024)].\n\n` +
        `### Key Bottlenecks, Trade-Offs & Policy Options\n` +
        `- **Short-Term Deficit vs. Hiring Capacity:** Blunt spending cuts reduce aggregate demand; re-prioritizing recurrent outlays protects labour-intensive development votes.\n\n` +
        `### Provenance & Evidence Gaps\n` +
        `- Grounded in verified KEDIS national series (2019–2023) and KIPPRA repository literature; county-level quarterly youth labour data is not currently indexed in KEDIS.`,
      provider: 'mock_llm',
    };
  };

  const agentRes = await runSovereignAgent({
    query: 'How can Kenya balance fiscal consolidation with youth employment?',
    supabase,
    llmCall: mockAgentLlm,
  });

  assert.equal(agentRes.status, 'success');
  assert.equal(agentRes.provider, 'managed_agent_loop');
  assert.equal(guidelinesExposedInTools, false);
  assert.equal(observedBlockedGuidelineResult?.status, 'blocked');
  assert.ok(agentRes.data.length >= 2);
  assert.ok(agentRes.policyChunks.length >= 1);
  assert.ok(agentRes.policyChunks.every((c) => c.doc_role !== 'generation_guideline'));
  assert.doesNotMatch(agentRes.answer, /TITLE OF THE POLICY BRIEF|THE KENYA INSTITUTE FOR PUBLIC POLICY RESEARCH AND ANALYSIS/i);
  assert.doesNotMatch(agentRes.answer, /Narrative response was withheld/i);
  assert.match(agentRes.answer, /### Direct Takeaway/);
  assert.match(agentRes.answer, /### Key Bottlenecks, Trade-Offs & Policy Options/);
});

test('Group 19: Hybrid KIPPRA Policy RAG applies metadata filters, fixes General geography tier, excludes superseded & template chunks', async () => {
  let capturedHybridRpcArgs = null;
  const hybridSupabase = {
    async rpc(fnName, args) {
      if (fnName === 'search_kippra_policy_evidence_hybrid') {
        capturedHybridRpcArgs = args;
        return {
          data: [
            {
              chunk_id: 'hc-1',
              document_id: 'doc-pfm-2024',
              title: 'Implementing the Public Finance Management Act 2012 at County Level',
              publication_year: 2024,
              document_type: 'Discussion Paper',
              sector: 'Public Administration & International Relations',
              authority_tier: 1,
              is_current: true,
              page_number: 4,
              section_heading: 'Statutory Compliance',
              handle_uri: 'https://repository.kippra.or.ke/handle/123456789/2201',
              chunk_text: 'County compliance with the Public Finance Management Act 2012 strengthens own-source revenue predictability and audit readiness.',
              rrf_score: 0.94,
            },
            {
              chunk_id: 'hc-bad-template',
              document_id: 'doc-template',
              title: 'Policy Brief Editorial Template',
              doc_role: 'generation_guideline',
              publication_year: 2024,
              chunk_text: '# THE KENYA INSTITUTE FOR PUBLIC POLICY RESEARCH AND ANALYSIS [TITLE OF THE POLICY BRIEF] Public Finance Management Act 2012',
              rrf_score: 0.99,
            },
          ],
          error: null,
        };
      }
      return { data: null, error: { message: 'not found' } };
    },
  };

  const pfmPlan = extractDeterministicPlan('Search KIPPRA Discussion Paper on Public Finance Management Act 2012', []);
  assert.ok(pfmPlan.policyMetadataFilters?.documentTypes?.includes('Discussion Paper'));
  assert.ok(pfmPlan.policyMetadataFilters?.lexicalTerms?.some((t) => /Public Finance Management Act 2012/i.test(t)));

  const hybridRes = await retrieveKippraPolicyEvidence({
    supabase: hybridSupabase,
    plan: { ...pfmPlan, geography: { level: 'General' } },
    liveFetcher: async () => null,
  });

  assert.ok(capturedHybridRpcArgs, 'Expected search_kippra_policy_evidence_hybrid RPC call');
  assert.equal(capturedHybridRpcArgs.p_jurisdiction_tier, null);
  assert.equal(capturedHybridRpcArgs.p_current_only, true);
  assert.ok(Array.isArray(capturedHybridRpcArgs.p_document_types) && capturedHybridRpcArgs.p_document_types.includes('Discussion Paper'));
  assert.ok(Array.isArray(capturedHybridRpcArgs.p_lexical_terms) && capturedHybridRpcArgs.p_lexical_terms.some((t) => /Public Finance Management Act 2012/i.test(t)));
  assert.equal(hybridRes.chunks.length, 1);
  assert.equal(hybridRes.chunks[0].title, 'Implementing the Public Finance Management Act 2012 at County Level');

  // Table fallback ranking & superseded exclusion check
  const fallbackTables = {
    kippra_repo_documents: [
      {
        id: 'doc-old-superseded',
        title: 'Draft Public Finance Brief (Superseded)',
        publication_year: 2016,
        document_type: 'Working Paper',
        authority_tier: 3,
        is_current: false,
      },
      {
        id: 'doc-current-auth',
        title: 'Fiscal Devolution under the Public Finance Management Act 2012',
        publication_year: 2024,
        document_type: 'Discussion Paper',
        authority_tier: 1,
        is_current: true,
        handle_uri: 'https://repository.kippra.or.ke/handle/123456789/2202',
      },
      {
        id: 'doc-template-role',
        title: 'KIPPRA Institutional Guidelines',
        doc_role: 'generation_guideline',
        collection_name: 'KIPPRA Institutional Guidelines',
      },
    ],
    kippra_repo_chunks: [
      {
        id: 'c-superseded',
        document_id: 'doc-old-superseded',
        title: 'Draft Public Finance Brief (Superseded)',
        publication_year: 2016,
        is_current: false,
        chunk_text: 'Outdated analysis of Public Finance Management Act 2012 fiscal ceilings.',
      },
      {
        id: 'c-template',
        document_id: 'doc-template-role',
        doc_role: 'generation_guideline',
        chunk_text: 'Public Finance Management Act 2012 POLICY BRIEF No. [TITLE OF THE POLICY BRIEF]',
      },
      {
        id: 'c-current',
        document_id: 'doc-current-auth',
        title: 'Fiscal Devolution under the Public Finance Management Act 2012',
        publication_year: 2024,
        document_type: 'Discussion Paper',
        authority_tier: 1,
        is_current: true,
        chunk_text: 'Updated assessment of Public Finance Management Act 2012 county budgeting rules and timely Exchequer disbursements.',
      },
    ],
  };
  const fallbackSupabase = createRichMockSupabase(fallbackTables);
  const fallbackRes = await retrieveKippraPolicyEvidence({
    supabase: fallbackSupabase,
    plan: pfmPlan,
    liveFetcher: async () => null,
  });

  assert.equal(fallbackRes.chunks.length, 1);
  assert.equal(fallbackRes.chunks[0].id, 'c-current');
});

test('Group 20: Audience Register adaptation, 429 quota exhaustion silent failover & pure live-web abstention parity', async () => {
  // 20A: Audience Register detection
  const citizenPlan = extractDeterministicPlan('Explain inflation in plain language for ordinary citizens', []);
  assert.equal(citizenPlan.audienceRegister, 'citizen');

  const researcherPlan = extractDeterministicPlan('Run econometric OLS regression and p-value analysis on inflation and GDP', []);
  assert.equal(researcherPlan.audienceRegister, 'researcher');

  // 20B: Simulated 429 Quota Exhaustion on open-ended policy query fails over silently to structured 4-part KIPPRA+KEDIS synthesis
  const dpiTables = {
    ...buildRegressionTables(),
    national_indicators: [
      ...buildRegressionTables().national_indicators,
      {
        id: 'nat-dpi-1',
        spi: 'KEDIS-NAT-DPI-01',
        indicator_code: 'NAT_DIG_GOV_ACCESS',
        name: 'Digital Public Infrastructure & E-Citizen Service Uptake Rate',
        canonical_sector: 'Energy, Infrastructure & ICT',
        unit_canonical: 'Per cent',
        aggregation_rule: 'AVERAGE',
        series_json: { '2020': 31, '2021': 42, '2022': 53, '2023': 64 },
        latest_actual_year: 2023,
        latest_actual_value: 64,
        data_source: 'ICT Authority / KNBS',
        is_verified: true,
        is_hidden: false,
      },
    ],
    kippra_repo_chunks: [
      {
        id: 'chunk-dpi-1',
        document_id: 'doc-dpi-1',
        title: 'Digital Public Infrastructure & Inclusive Governance in Kenya',
        publication_year: 2024,
        document_type: 'Policy Brief',
        authority_tier: 1,
        is_current: true,
        section_heading: 'Inclusion & Privacy Trade-Offs',
        handle_uri: 'https://repository.kippra.or.ke/handle/123456789/3101',
        chunk_text: 'Interoperable digital ID and payment rails reduce service delivery friction while requiring offline fallback channels and data protection safeguards for rural households.',
      },
    ],
  };

  const quotaFailLlm = async () => {
    throw new Error('429 RESOURCE_EXHAUSTED: Quota exceeded for quota metric');
  };

  const dpiRes = await runSovereignAgent({
    query: 'What policy trade-offs exist in digital public infrastructure?',
    supabase: createRichMockSupabase(dpiTables),
    llmCall: quotaFailLlm,
  });

  assert.equal(dpiRes.status, 'success');
  assert.doesNotMatch(dpiRes.answer, /429|RESOURCE_EXHAUSTED|Quota exceeded|rate limit/i);
  assert.doesNotMatch(dpiRes.answer, /TITLE OF THE POLICY BRIEF|POLICY BRIEF No\./i);
  assert.match(dpiRes.answer, /### Executive Insights|### Direct Takeaway/);
  assert.match(dpiRes.answer, /### Key Bottlenecks, Trade-Offs & Policy Options/);
  assert.match(dpiRes.answer, /### Provenance & Evidence Gaps/);
  assert.match(dpiRes.answer, /KIPPRA-PPR/);

  // 20C: Live external web query still declines politely with clickable official portals
  const webRes = await runSovereignAgent({
    query: "What is today's USD to KES live forex exchange rate on Google?",
    supabase: createRichMockSupabase(dpiTables),
  });
  assert.equal(webRes.requiresOutOfScopeGuidance, true);
  assert.match(webRes.answer, /repository\.kippra\.or\.ke/);
  assert.match(webRes.answer, /knbs\.or\.ke/);
  assert.match(webRes.answer, /centralbank\.go\.ke/);
});





