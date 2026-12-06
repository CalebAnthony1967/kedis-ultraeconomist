import test from 'node:test';
import assert from 'node:assert/strict';

import { runSovereignAgent } from '../shared/sovereign/engine.js';
import { computeSpatialAnalytics, computeAnalyticsSummary } from '../shared/sovereign/mathEngine.js';
import { buildDeterministicBrief } from '../shared/sovereign/synthesizer.js';
import { computeGovernanceActionHash } from '../shared/sovereign/criticGate.js';
import { redactSecrets } from '../shared/sovereign/secretGuard.js';
import { retrieveKippraGuidelines } from '../shared/sovereign/retriever.js';
import resumeHandler from '../api/agent/resume.js';

function createMockSupabase(tables = {}) {
  class QueryBuilder {
    constructor(tableName) {
      this.tableName = tableName;
      this.filters = [];
      this.limitCount = null;
      this.sortKey = null;
      this.sortAsc = true;
      this.pendingInsert = null;
    }

    select() {
      return this;
    }

    eq(col, val) {
      this.filters.push((row) => row[col] === val);
      return this;
    }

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
      if (op === 'is' && val === true) {
        this.filters.push((row) => row[col] !== true);
      } else if (op === 'is' && val === null) {
        this.filters.push((row) => row[col] != null);
      }
      return this;
    }

    ilike(col, pattern) {
      const needle = String(pattern || '').replace(/%/g, '').toLowerCase();
      this.filters.push((row) => String(row[col] || '').toLowerCase().includes(needle));
      return this;
    }

    or(expr) {
      const clauses = String(expr || '').split(',').map((s) => s.trim()).filter(Boolean);
      this.filters.push((row) =>
        clauses.some((clause) => {
          const ilikeMatch = clause.match(/^([^.]+)\.ilike\.(.+)$/i);
          if (ilikeMatch) {
            const [, col, pat] = ilikeMatch;
            const needle = pat.replace(/%/g, '').toLowerCase();
            return String(row[col] || '').toLowerCase().includes(needle);
          }
          const isMatch = clause.match(/^([^.]+)\.is\.(.+)$/i);
          if (isMatch) {
            const [, col, v] = isMatch;
            return v === 'null' ? row[col] == null : String(row[col]) === v;
          }
          const eqMatch = clause.match(/^([^.]+)\.eq\.(.+)$/i);
          if (eqMatch) {
            const [, col, v] = eqMatch;
            return String(row[col]) === v;
          }
          return false;
        })
      );
      return this;
    }

    gte(col, val) {
      this.filters.push((row) => Number(row[col]) >= Number(val));
      return this;
    }

    lte(col, val) {
      this.filters.push((row) => Number(row[col]) <= Number(val));
      return this;
    }

    order(col, opts = {}) {
      this.sortKey = col;
      this.sortAsc = opts.ascending !== false;
      return this;
    }

    limit(n) {
      this.limitCount = n;
      return this;
    }

    insert(payload) {
      this.pendingInsert = payload;
      return this;
    }

    upsert(payload) {
      this.pendingInsert = payload;
      return this;
    }

    single() {
      const rows = this._exec();
      if (this.pendingInsert) {
        return Promise.resolve({
          data: {
            thread_id: 'thr-mock-1',
            run_id: 'run-mock-1',
            ...(Array.isArray(this.pendingInsert) ? this.pendingInsert[0] : this.pendingInsert),
          },
          error: null,
        });
      }
      return Promise.resolve({ data: rows[0] || null, error: null });
    }

    _exec() {
      let baseRows = tables[this.tableName];
      if (!baseRows && this.tableName === 'national_indicators' && Array.isArray(tables.indicators)) {
        baseRows = tables.indicators.filter((r) => String(r.entity_level || '').toLowerCase() === 'national');
      } else if (!baseRows && this.tableName === 'county_indicators' && Array.isArray(tables.indicators)) {
        baseRows = tables.indicators.filter((r) => String(r.entity_level || '').toLowerCase() !== 'national');
      }
      let rows = [...(baseRows || [])];
      for (const fn of this.filters) {
        rows = rows.filter(fn);
      }
      if (this.sortKey) {
        const key = this.sortKey;
        const dir = this.sortAsc ? 1 : -1;
        rows.sort((a, b) => (a[key] > b[key] ? dir : a[key] < b[key] ? -dir : 0));
      }
      if (this.limitCount !== null) {
        rows = rows.slice(0, this.limitCount);
      }
      return rows;
    }

    then(resolve, reject) {
      if (this.pendingInsert) {
        return Promise.resolve({ data: this.pendingInsert, error: null }).then(resolve, reject);
      }
      return Promise.resolve({ data: this._exec(), error: null }).then(resolve, reject);
    }
  }

  return {
    from(tableName) {
      return new QueryBuilder(tableName);
    },
    async rpc() {
      // Force fallback to structured table queries in tests
      return { data: null, error: { message: 'rpc disabled in unit test' } };
    },
  };
}

const SAMPLE_TABLES = {
  indicators: [
    {
      id: 'ind-cpi-2024',
      indicator_id: 'KE_NAT_CPI_INFLATION',
      name: 'Annual Headline CPI Inflation Rate',
      pillar: 'Economic',
      sector: 'Macroeconomic',
      canonical_sector: 'Macroeconomic',
      year: 2024,
      value: 4.5,
      unit: 'Per cent',
      unit_canonical: 'Per cent',
      aggregation_rule: 'AVERAGE',
      source_mcda: 'KNBS',
      spi: 'KEDIS-SPI-NAT-CPI',
      is_verified: true,
      is_hidden: false,
      entity_level: 'National',
      granularity_tier: 'national',
      county_code: null,
      county_name: null,
      '2022': 7.7,
      '2023': 7.7,
    },
    {
      id: 'ind-mombasa-ward-sb',
      indicator_id: 'KE_MOMBASA_SKILLED_BIRTH',
      name: 'Proportion of births attended by skilled health personnel',
      pillar: 'Social',
      sector: 'Health',
      canonical_sector: 'Health',
      year: 2023,
      value: 84.5,
      unit: 'Per cent',
      unit_canonical: 'Per cent',
      aggregation_rule: 'WEIGHTED_AVG',
      source_mcda: 'Mombasa County APR',
      spi: 'KEDIS-SPI-001-SB',
      is_verified: true,
      is_hidden: false,
      entity_level: 'Ward',
      granularity_tier: 'ward',
      county_code: '001',
      county_name: 'Mombasa',
      subcounty_name: 'Mvita',
      ward_name: 'Tononoka',
      '2022': 81.2,
      '2024': 86.0,
    },
  ],
  kippra_guidelines: [
    {
      id: 'g-1',
      title: 'KIPPRA Policy Brief Editorial Standard',
      section_heading: 'Structure',
      chunk_text:
        'KIPPRA Policy Briefs must contain: 1) Executive Summary, 2) Empirical Evidence with SPI citations, 3) Policy Implications aligned with Vision 2030 and MTP IV, and 4) Actionable Policy Recommendations.',
      source_url: 'https://repository.kippra.or.ke/',
    },
  ],
  kippra_repo_chunks: [
    {
      id: 'chunk-1',
      document_id: 'KIPPRA-PB-2024-09',
      title: 'Inflation Dynamics and Monetary Transmission in Kenya',
      publication_year: 2024,
      page_number: 7,
      handle: '123456789/2409',
      chunk_text:
        'Food and energy supply shocks dominated Kenya headline inflation between 2022 and 2024, requiring coordinated fiscal-monetary stabilization.',
      source_url: 'https://repository.kippra.or.ke/handle/123456789/2409',
    },
  ],
};

test('Golden Scenario 1: National vs County isolation + strict zero-web abstention with portal guidanceLinks', async (t) => {
  const supabase = createMockSupabase(SAMPLE_TABLES);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const parsed = new URL(String(url));
    assert.equal(parsed.hostname, 'repository.kippra.or.ke');
    return { ok: true, json: async () => ({ _embedded: { searchResult: { _embedded: { objects: [] } } } }) };
  };
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  // Missing indicator in Turkana -> must abstain with zero National substitution and provide official portal links
  const turkanaOut = await runSovereignAgent({
    query: 'What is the geothermal megawatt output in Turkana?',
    surface: 'alpha_economist',
    supabase,
  });

  assert.equal(turkanaOut.status, 'no_match');
  assert.equal(turkanaOut.useVerifiedWeb, false);
  assert.equal(turkanaOut.requiresOutOfScopeGuidance, true);
  assert.equal(turkanaOut.data.length, 0);
  assert.ok(Array.isArray(turkanaOut.guidanceLinks) && turkanaOut.guidanceLinks.length >= 3);
  const urls = turkanaOut.guidanceLinks.map((g) => g.url);
  assert.ok(urls.includes('https://repository.kippra.or.ke/'));
  assert.ok(urls.includes('https://www.knbs.or.ke/data-portals/'));
  assert.ok(urls.includes('https://www.centralbank.go.ke/'));

  // Mombasa Ward/Sub-County query resolves without forcing County tier
  const mombasaOut = await runSovereignAgent({
    query: 'What is the skilled birth attendance in Mombasa?',
    surface: 'data_explorer',
    supabase,
  });
  assert.equal(mombasaOut.status, 'success');
  assert.ok(mombasaOut.data.length > 0);
  assert.ok(mombasaOut.data.every((r) => r.county_name === 'Mombasa'));

  // National query for skilled births must NOT pull Mombasa sub-national rows
  const natBlocked = await runSovereignAgent({
    query: 'What is skilled birth attendance in Kenya nationally?',
    surface: 'data_explorer',
    supabase,
  });
  assert.equal(natBlocked.status, 'no_match');
  assert.equal(natBlocked.data.length, 0);
});

test('Golden Scenario 2: Multi-turn working memory continuity preserves threadId, county scope, and citations', async () => {
  const supabase = createMockSupabase(SAMPLE_TABLES);

  const turn1 = await runSovereignAgent({
    query: 'What is the skilled birth attendance in Mombasa?',
    surface: 'data_explorer',
    threadId: 'thr-golden-2',
    supabase,
  });

  assert.equal(turn1.threadId, 'thr-golden-2');
  assert.equal(turn1.workingMemory.county_name, 'Mombasa');
  assert.ok(turn1.workingMemory.active_indicator_ids.includes('KE_MOMBASA_SKILLED_BIRTH'));

  const turn2 = await runSovereignAgent({
    query: 'Compare 2023 vs 2024 there',
    surface: 'alpha_economist',
    threadId: 'thr-golden-2',
    workingMemory: turn1.workingMemory,
    history: [
      { role: 'user', content: 'What is the skilled birth attendance in Mombasa?' },
      { role: 'assistant', content: turn1.answer },
    ],
    supabase,
  });

  assert.equal(turn2.threadId, 'thr-golden-2');
  assert.equal(turn2.status, 'success');
  assert.equal(turn2.workingMemory.county_name, 'Mombasa');
  assert.ok(turn2.data.every((r) => r.county_name === 'Mombasa'));
});

test('Golden Scenario 3: Aggregation Guard blocks summation across non-additive percentages, rates, and indices', () => {
  const nonAdditiveCountyRows = [
    {
      name: 'Poverty Rate',
      indicator_id: 'IND_POV',
      entity_level: 'County',
      county_code: '001',
      county_name: 'Mombasa',
      year: 2024,
      numericValue: 27.5,
      unit: 'Per cent',
      aggregation_rule: 'AVERAGE',
      spi: 'KEDIS-SPI-POV-001',
    },
    {
      name: 'Poverty Rate',
      indicator_id: 'IND_POV',
      entity_level: 'County',
      county_code: '047',
      county_name: 'Nairobi',
      year: 2024,
      numericValue: 16.5,
      unit: 'Per cent',
      aggregation_rule: 'AVERAGE',
      spi: 'KEDIS-SPI-POV-047',
    },
    {
      name: 'Poverty Rate',
      indicator_id: 'IND_POV',
      entity_level: 'County',
      county_code: '042',
      county_name: 'Kisumu',
      year: 2024,
      numericValue: 34.0,
      unit: 'Per cent',
      aggregation_rule: 'AVERAGE',
      spi: 'KEDIS-SPI-POV-042',
    },
  ];

  const spatial = computeSpatialAnalytics(nonAdditiveCountyRows);
  assert.equal(spatial.unitCount, 3);
  assert.equal(spatial.summableAcrossUnits, false);
  assert.equal(spatial.totalSumAcrossUnits, null);
  assert.equal(spatial.meanAcrossUnits, 26);

  // Additive SUM indicator MUST remain summable
  const additiveRows = nonAdditiveCountyRows.map((r) => ({
    ...r,
    name: 'County Road Length',
    unit: 'km',
    aggregation_rule: 'SUM',
  }));
  const additiveSpatial = computeSpatialAnalytics(additiveRows);
  assert.equal(additiveSpatial.summableAcrossUnits, true);
  assert.equal(additiveSpatial.totalSumAcrossUnits, 78);
});

test('Golden Scenario 4: Direct Q&A answers concisely with [SPI: ... | indicator_id: ...] citations and no raw table dump', async () => {
  const cpiRows = [
    {
      id: 'ind-cpi-2024',
      indicator_id: 'KE_NAT_CPI_INFLATION',
      name: 'Annual Headline CPI Inflation Rate',
      entity_level: 'National',
      year: 2024,
      numericValue: 4.5,
      unit: 'Per cent',
      source_mcda: 'KNBS',
      spi: 'KEDIS-SPI-NAT-CPI',
      is_verified: true,
    },
    {
      id: 'ind-cpi-2024',
      indicator_id: 'KE_NAT_CPI_INFLATION',
      name: 'Annual Headline CPI Inflation Rate',
      entity_level: 'National',
      year: 2023,
      numericValue: 7.7,
      unit: 'Per cent',
      source_mcda: 'KNBS',
      spi: 'KEDIS-SPI-NAT-CPI',
      is_verified: true,
    },
  ];

  const analytics = computeAnalyticsSummary(cpiRows, { rawQuery: 'What is headline inflation in Kenya in 2024?' });
  const directAnswer = buildDeterministicBrief({
    plan: {
      outputFormat: 'auto',
      intent: 'fact',
      geography: { level: 'National', countyName: 'Kenya' },
    },
    cleanRecords: cpiRows,
    analytics,
    audit: { confidence: 0.96, geographyIntegrity: true },
  });

  assert.match(directAnswer, /\[SPI:\s*KEDIS-SPI-NAT-CPI\s*\|\s*indicator_id:\s*KE_NAT_CPI_INFLATION/i);
  assert.doesNotMatch(directAnswer, /\|\s*Indicator\s*\|/i);
  assert.match(directAnswer, /4\.5/);
});

test('Golden Scenario 5: KIPPRA Guideline injection activates for policy brief / working paper requests', async () => {
  const supabase = createMockSupabase(SAMPLE_TABLES);
  const guidelines = await retrieveKippraGuidelines({ supabase, query: 'Draft KIPPRA policy brief on inflation' });
  assert.equal(guidelines.length, 1);
  assert.match(guidelines[0].chunk_text, /Executive Summary/i);

  let capturedSystemPrompt = '';
  const briefRes = await runSovereignAgent({
    query: 'Draft a one-page KIPPRA policy brief on headline CPI inflation in Kenya',
    surface: 'alpha_economist',
    supabase,
    llmCall: async (messages) => {
      capturedSystemPrompt = messages.find((m) => m.role === 'system')?.content || '';
      return {
        provider: 'mock-llm',
        content:
          '## Executive Summary\nKenya headline inflation eased to 4.5% in 2024 [SPI: KEDIS-SPI-NAT-CPI | indicator_id: KE_NAT_CPI_INFLATION | National].\n\n' +
          '## Empirical Evidence\nKNBS series confirms disinflation from 7.7% (2023) to 4.5% (2024).\n\n' +
          '## Policy Implications\nSupports MTP IV macroeconomic stability.\n\n' +
          '## Actionable Recommendations\n1. Maintain prudent CBK liquidity anchors.',
      };
    },
  });

  assert.equal(briefRes.status, 'success');
  assert.match(briefRes.answer, /Executive Summary/i);
  assert.match(briefRes.answer, /Policy Implications/i);
  assert.match(briefRes.answer, /Actionable Recommendations/i);
  // Ensure KIPPRA guidelines or KIPPRA institutional constitution was supplied
  assert.ok(capturedSystemPrompt.length > 0);
});

test('Golden Scenario 6: HITL Gate 2 SHA-256 tamper rejection (HTTP 403), secret redaction, and handoff continuity', async () => {
  process.env.SUPABASE_URL = 'https://example.supabase.co';
  process.env.SUPABASE_ANON_KEY = 'anon-test-key';

  const sql = 'SELECT * FROM county_indicators WHERE entity_level = $1';
  const params = { county: 'Mombasa', tier: 'Ward' };
  const validHash = await computeGovernanceActionHash({
    operation: 'ward_microdata_export',
    sql,
    rows: 12,
    params,
  });

  function makeMockRes() {
    const resObj = {
      statusCode: 200,
      headers: {},
      body: null,
      setHeader(k, v) {
        this.headers[k] = v;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      json(payload) {
        this.body = payload;
        return this;
      },
      end() {
        return this;
      },
    };
    return resObj;
  }

  // 1. Tampered rowCount (mutated from 12 to 99) -> MUST reject with HTTP 403
  const tamperedRes = makeMockRes();
  await resumeHandler(
    {
      method: 'POST',
      headers: {},
      body: {
        decision: 'approve',
        threadId: 'thr-gate2',
        actionHash: validHash,
        operationType: 'ward_microdata_export',
        sqlQuery: sql,
        rowCount: 99,
        parameters: params,
        originalQuery: 'Export Mombasa ward data',
      },
    },
    tamperedRes
  );
  assert.equal(tamperedRes.statusCode, 403);
  assert.match(tamperedRes.body.error, /actionHash mismatch/i);

  // 2. Valid hash with reject decision -> cleanly returns 200 cancelled and scrubs any secret
  const validRejectRes = makeMockRes();
  await resumeHandler(
    {
      method: 'POST',
      headers: {},
      body: {
        decision: 'reject',
        threadId: 'thr-gate2',
        actionHash: validHash,
        operationType: 'ward_microdata_export',
        sqlQuery: sql,
        rowCount: 12,
        parameters: params,
        workingMemory: {
          county_name: 'Mombasa',
          leakedToken: 'gsk_1234567890abcdefghijklmnop',
        },
      },
    },
    validRejectRes
  );
  assert.equal(validRejectRes.statusCode, 200);
  assert.equal(validRejectRes.body.status, 'cancelled');
  assert.equal(validRejectRes.body.useVerifiedWeb, false);
  assert.doesNotMatch(JSON.stringify(validRejectRes.body), /gsk_1234567890/);
  assert.match(redactSecrets('Key sk-or-v1-abcdefghijklmnopqrstuvwxyz123456'), /\[REDACTED/);

  // 3. Cross-surface handoff contract verification
  const supabase = createMockSupabase(SAMPLE_TABLES);
  const explorerRes = await runSovereignAgent({
    query: 'What is the skilled birth attendance in Mombasa?',
    surface: 'data_explorer',
    threadId: 'thr-handoff-6',
    activeArtifacts: ['Mombasa Skilled Birth Chart'],
    supabase,
  });
  assert.equal(explorerRes.handoffAction.targetSurface, 'alpha_economist');
  assert.equal(explorerRes.threadId, 'thr-handoff-6');
  assert.ok(explorerRes.activeArtifacts.includes('Mombasa Skilled Birth Chart'));
  assert.ok(explorerRes.citations.length > 0);
});
