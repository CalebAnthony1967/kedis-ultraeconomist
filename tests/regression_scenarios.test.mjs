import test from 'node:test';
import assert from 'node:assert/strict';

import { extractDeterministicPlan } from '../shared/sovereign/queryCompiler.js';
import { isSummableByRule, computeSpatialAnalytics, computeAnalyticsSummary } from '../shared/sovereign/mathEngine.js';
import { runSovereignAgent } from '../shared/sovereign/engine.js';
import { classifyTurnTransition, getActiveNode } from '../shared/agent/conversationState.js';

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
