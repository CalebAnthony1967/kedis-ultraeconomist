/**
 ============================================================================
 * KEDIS Sovereign Agent — Formalized Tool Suite (/shared/agent/tools.js)
 ============================================================================
 * Defines OpenAI-compatible tool schemas and execution handlers wrapping
 * scoped vector/hybrid indicator retrieval, long+wide normalization,
 * deterministic descriptive/spatial/econometric math engines, KIPPRA
 * Repository RAG (https://repository.kippra.or.ke/), KIPPRA institutional
 * guidelines/templates, and multi-turn working memory.
 * Open-web search is strictly disabled.
 ============================================================================
 */

import {
  retrieveGroundedEvidence,
  retrieveKippraPolicyEvidence,
  retrieveKippraGuidelines,
  loadSovereignReferenceData,
} from '../sovereign/retriever.js';
import { resolveCountyFromReference } from '../sovereign/queryCompiler.js';
import { normalizeAndDeduplicate, hydrateIndicatorRow } from '../sovereign/normalizer.js';
import {
  computeAnalyticsSummary,
  computeSpatialAnalytics,
  computeEconometricOLS,
  runBivariateOLS,
  buildChartSpec,
} from '../sovereign/mathEngine.js';
import { analyzeSandboxFiles } from '../sovereign/sandboxEngine.js';

const NON_ADDITIVE_RULES = new Set(['avg', 'average', 'weighted_avg', 'none', 'ratio', 'index', 'rate', 'median']);

const OFFICIAL_PORTAL_GUIDANCE = [
  {
    name: 'KIPPRA Public Policy Repository',
    url: 'https://repository.kippra.or.ke/',
    purpose: 'KIPPRA policy briefs, working papers, discussion papers, and Kenya Economic Reports.',
  },
  {
    name: 'KNBS Data Portals',
    url: 'https://www.knbs.or.ke/data-portals/',
    purpose: 'Official Kenya National Bureau of Statistics economic surveys, CPI/inflation releases, and statistical abstracts.',
  },
  {
    name: 'Central Bank of Kenya (CBK)',
    url: 'https://www.centralbank.go.ke/',
    purpose: 'Official Monetary Policy Committee (MPC) announcements, Central Bank Rate (CBR), and FX/Treasury bill releases.',
  },
];

export const AGENT_TOOL_SCHEMAS = [
  {
    type: 'function',
    function: {
      name: 'search_indicators',
      description: 'Search for candidate KEDIS statistical indicators matching concept query, admin level, county, and sector.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Search concept or metric name (e.g., inflation, GDP, maize yield)' },
          level: { type: 'string', enum: ['National', 'County', 'Sub-County', 'Ward'], description: 'Administrative tier (optional)' },
          county: { type: 'string', description: 'County name or code if applicable' },
          sector: { type: 'string', description: 'Economic sector (e.g., Agriculture, Macroeconomic, Transport & Roads)' },
          is_broad_domain: { type: 'boolean', description: 'Set true when exploring a broad sector or policy domain across multiple indicators' },
          strict_tier: { type: 'boolean', description: 'Set true ONLY if user explicitly restricts to a single admin tier' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_series',
      description: 'Fetch verified observation time-series (1960–2030 National and 2013–2030 County) and pre-computed descriptive/spatial/econometric analytics.',
      parameters: {
        type: 'object',
        properties: {
          indicator_names: { type: 'array', items: { type: 'string' }, description: 'Exact indicator names' },
          county: { type: 'string', description: 'County name' },
          level: { type: 'string', description: 'Admin tier (optional)' },
          start_year: { type: 'integer', description: 'Start year' },
          end_year: { type: 'integer', description: 'End year' },
          strict_tier: { type: 'boolean', description: 'Set true ONLY if user explicitly demands a single tier' },
          analysis_type: { type: 'string', enum: ['summary', 'descriptive', 'spatial', 'econometric'] },
        },
        required: ['indicator_names'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_catalog',
      description: 'Explore available indicators and datasets in the KEDIS repository for a specific county, tier, or sector.',
      parameters: {
        type: 'object',
        properties: {
          county: { type: 'string', description: 'County name' },
          level: { type: 'string', description: 'Admin tier' },
          sector: { type: 'string', description: 'Sector filter' },
          strict_tier: { type: 'boolean', description: 'Set true ONLY if restricting to one tier' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'compute',
      description: 'Execute deterministic quantitative operations (growth rates, CAGR, trend diagnostics, causal drivers, OLS regression, spatial dispersion, nowcast, scenario simulation, descriptive summary) on dataset series or active multi-turn working memory.',
      parameters: {
        type: 'object',
        properties: {
          operation: {
            type: 'string',
            enum: ['growth', 'cagr', 'correlation', 'ols', 'spatial', 'summary', 'trend_diagnostics', 'causal_drivers', 'nowcast', 'scenario_simulation'],
            description: 'Analytical operation',
          },
          series_data: { type: 'array', items: { type: 'object' }, description: 'Array of observations or {x, y} pairs (optional if operating on active session series)' },
          shock_pct: { type: 'number', description: 'Optional policy/economic percentage shock for scenario_simulation (e.g., 15 or -10)' },
          horizon_years: { type: 'integer', description: 'Optional simulation horizon in years (1 to 10) for scenario_simulation' },
        },
        required: ['operation'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_policy_docs',
      description: 'Search the KIPPRA Public Policy Repository (https://repository.kippra.or.ke/ — MTP IV, Vision 2030, BETA, Acts, policy briefs, working papers) using hybrid vector + statutory/lexical + metadata ranking.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Policy topic, question, or theme' },
          lexical_terms: { type: 'array', items: { type: 'string' }, description: 'Exact statutes, Acts, Vision 2030/MTP IV/BETA, programmes, or policy terms' },
          document_types: { type: 'array', items: { type: 'string' }, description: 'Optional filter: Policy Brief, Working Paper, Discussion Paper, Kenya Economic Report' },
          sector: { type: 'string', description: 'Optional sector filter' },
          current_only: { type: 'boolean', description: 'Prefer active/current policy literature (default true)' },
          year_min: { type: 'integer', description: 'Minimum publication year' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'get_kippra_guidelines',
      description: 'Retrieve KIPPRA institutional formatting style guides, report templates, policy guidelines, and quality standards before drafting briefs, working papers, or formal reports.',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Formatting, structure, citation, or quality topic (e.g., policy brief format, executive summary, table style)' },
          document_type: {
            type: 'string',
            enum: ['Style Guide', 'Report Template', 'Policy Guideline', 'Quality Standard'],
            description: 'Optional guideline category filter',
          },
          limit: { type: 'integer', description: 'Max guideline sections to retrieve (default 8)' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'analyze_uploaded_file',
      description: 'Analyze user-uploaded files (Word, PDF, Excel, CSV, TXT) in the analytical sandbox.',
      parameters: {
        type: 'object',
        properties: {
          file_name: { type: 'string', description: 'Name of the uploaded file' },
          file_content: { type: 'string', description: 'Text content or CSV rows of the file' },
        },
        required: ['file_name', 'file_content'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'make_chart',
      description: 'Generate an interactive chart specification (line, bar, scatter, pie) for UI rendering.',
      parameters: {
        type: 'object',
        properties: {
          chart_type: { type: 'string', enum: ['line', 'bar', 'scatter', 'pie', 'composed'], description: 'Chart type' },
          title: { type: 'string', description: 'Chart title' },
          series_data: { type: 'array', items: { type: 'object' }, description: 'Series data points (optional if using active session series)' },
        },
        required: ['chart_type', 'title'],
      },
    },
  },
];

function resolveToolGeography(args = {}, referenceData = null) {
  const hasCounty = Boolean(args.county && String(args.county).trim().toLowerCase() !== 'kenya');
  const resolvedCounty = hasCounty ? resolveCountyFromReference(args.county, referenceData) : null;
  const level = args.level || (hasCounty ? 'County' : 'National');
  const datasetScope =
    hasCounty || (args.level && args.level !== 'National')
      ? 'county'
      : args.level === 'National'
      ? 'national'
      : 'all';
  const strictEntityLevel = args.strict_tier && args.level ? args.level : null;
  return {
    level,
    datasetScope,
    strictEntityLevel,
    countyCode: resolvedCounty?.code || null,
    countyName: resolvedCounty?.name || (hasCounty ? String(args.county).trim() : null),
    counties: hasCounty
      ? [
          resolvedCounty || {
            name: String(args.county).trim(),
            code: null,
          },
        ]
      : [],
    strict: true,
  };
}

function normalizeComputeRecords(data = []) {
  const raw = Array.isArray(data) ? data : [];
  if (raw.length === 0) return [];
  const looksLikeIndicators = raw.some(
    (r) =>
      r?.name !== undefined ||
      r?.['2020'] !== undefined ||
      r?.entity_level !== undefined ||
      r?.granularity_tier !== undefined ||
      r?.series_json !== undefined ||
      r?.metadata !== undefined ||
      r?.raw_row_json !== undefined ||
      r?.latest_actual_value !== undefined
  );
  if (looksLikeIndicators) {
    return normalizeAndDeduplicate(raw.map((r) => hydrateIndicatorRow({ name: r.name || 'Series', ...r })), {
      timeScope: { mode: 'auto' },
    }).cleanRecords;
  }
  return raw
    .map((r) => {
      const hydrated = hydrateIndicatorRow(r);
      const numericValue = r?.numericValue !== undefined ? Number(r.numericValue) : Number(r?.value);
      return {
        ...hydrated,
        name: hydrated?.name || r?.indicator || 'Series',
        year: r?.year ? Number(r.year) : null,
        numericValue: Number.isFinite(numericValue) ? numericValue : null,
        entity_level: hydrated?.entity_level || (hydrated?.county_name ? 'County' : 'National'),
        county_name: hydrated?.county_name || null,
        subcounty_name: r?.subcounty_name || null,
        ward_name: r?.ward_name || null,
        unit: hydrated?.unit || '',
        unit_canonical: hydrated?.unit_canonical || hydrated?.unit || '',
        aggregation_rule: hydrated?.aggregation_rule || null,
        spi: hydrated?.spi || null,
        source_mcda: hydrated?.source_mcda || 'KEDIS',
      };
    })
    .filter((r) => r.numericValue !== null);
}

function resolveFallbackSeriesFromContext(sessionMemory = {}) {
  if (Array.isArray(sessionMemory?.activeSeries) && sessionMemory.activeSeries.length > 0) {
    return sessionMemory.activeSeries;
  }
  if (Array.isArray(sessionMemory?.lastRecords) && sessionMemory.lastRecords.length > 0) {
    return sessionMemory.lastRecords;
  }
  return [];
}

export async function executeAgentTool(
  toolName,
  args = {},
  { supabase, uiFilters = {}, embedQuery = null, sessionMemory = {}, referenceData = null, allowedComputations = null } = {}
) {
  try {
    const resolvedRef =
      referenceData ||
      (supabase && ['search_indicators', 'get_series', 'list_catalog'].includes(toolName)
        ? await loadSovereignReferenceData(supabase).catch(() => null)
        : null);

    if (toolName === 'search_indicators') {
      const geo = resolveToolGeography(args, resolvedRef);
      const tokens = String(args.query || '')
        .toLowerCase()
        .split(/\s+/)
        .filter((t) => t.length >= 2);
      const plan = {
        rawQuery: args.query,
        normalizedQuery: args.query,
        topicConcepts: tokens.length > 0 ? tokens : [args.query],
        expandedTerms: tokens.length > 0 ? [args.query, ...tokens] : [args.query],
        geography: geo,
        sectorFilter: args.sector || null,
        isBroadDomainQuery: Boolean(args.is_broad_domain || (args.sector && tokens.length <= 2)),
        timeScope: { mode: 'auto', start: null, end: null },
      };
      const evidence = await retrieveGroundedEvidence({
        supabase,
        plan,
        uiFilters,
        embedQuery,
        emitStep: () => {},
      });
      if (Array.isArray(evidence.observations) && evidence.observations.length > 0 && sessionMemory) {
        const norm = normalizeAndDeduplicate(evidence.observations, plan);
        if (norm.cleanRecords.length > 0) {
          sessionMemory.activeSeries = [...(sessionMemory.activeSeries || []), ...norm.cleanRecords].slice(-120);
        }
      }
      return {
        status: 'success',
        candidates: evidence.candidateIndicators || [],
        observations_count: evidence.observations?.length || 0,
        observations_preview: (evidence.observations || []).slice(0, 12).map((r) => ({
          name: r.name,
          year: r.year || r.latest_actual_year,
          value: r.numericValue ?? r.value ?? r.latest_actual_value,
          unit: r.unit_canonical || r.unit || '',
          county: r.county_name || 'Kenya (National)',
          spi: r.spi || null,
          indicator_id: r.indicator_id || null,
        })),
        mode: evidence.mode,
      };
    }

    if (toolName === 'get_series') {
      const geo = resolveToolGeography(args, resolvedRef);
      const names = Array.isArray(args.indicator_names) ? args.indicator_names : [];
      const plan = {
        rawQuery: names.join(', ') || 'series fetch',
        normalizedQuery: names.join(', ') || 'series fetch',
        topicConcepts: names,
        expandedTerms: names,
        analysisType: args.analysis_type || 'summary',
        allowedComputations:
          allowedComputations ||
          (args.analysis_type === 'econometric'
            ? ['descriptive', 'yoy_cagr', 'ols_regression', 'correlation']
            : args.analysis_type === 'spatial'
              ? ['descriptive', 'yoy_cagr', 'cross_entity_ranking', 'spatial']
              : ['descriptive', 'yoy_cagr']),
        geography: geo,
        timeScope: {
          mode: args.start_year || args.end_year ? 'range' : 'auto',
          start: args.start_year || null,
          end: args.end_year || null,
        },
      };
      const evidence = await retrieveGroundedEvidence({
        supabase,
        plan,
        uiFilters,
        embedQuery,
        emitStep: () => {},
      });
      const norm = normalizeAndDeduplicate(evidence.observations || [], plan);
      const analytics = computeAnalyticsSummary(norm.cleanRecords, plan);
      const citations = norm.cleanRecords
        .filter((r) => r.spi || r.indicator_id)
        .slice(0, 20)
        .map((r) => `[SPI: ${r.spi || 'N/A'} | indicator_id: ${r.indicator_id || 'N/A'} | ${r.county_name || r.entity_level || 'National'}]`);

      if (sessionMemory && Array.isArray(sessionMemory.activeSeries)) {
        sessionMemory.activeSeries = norm.cleanRecords.slice(0, 120);
        sessionMemory.lastCitations = [...new Set(citations)];
      }

      return {
        status: 'success',
        direct_qa_ready: true,
        observations: norm.cleanRecords.slice(0, 60),
        analytics,
        citations: [...new Set(citations)],
        mode: evidence.mode,
      };
    }

    if (toolName === 'list_catalog') {
      const geo = resolveToolGeography(args, resolvedRef);
      const evidence = await retrieveGroundedEvidence({
        supabase,
        plan: {
          geography: geo,
          sectorFilter: args.sector || null,
          topicConcepts: [],
          intent: 'catalog_list',
        },
        uiFilters,
        emitStep: () => {},
      });
      return {
        status: 'success',
        catalog_items: (evidence.catalogItems || []).slice(0, 40),
        tier_breakdown: evidence.tierBreakdown || {},
      };
    }

    if (toolName === 'compute') {
      const op = String(args.operation || 'summary').toLowerCase();
      if (
        Array.isArray(allowedComputations) &&
        (op === 'ols' || op === 'correlation') &&
        !allowedComputations.includes('ols_regression') &&
        !allowedComputations.includes('correlation')
      ) {
        return {
          status: 'blocked',
          error: `Computation '${op}' is not authorized by the current query plan (allowedComputations=${JSON.stringify(allowedComputations)}). Use descriptive summary or growth/cagr instead.`,
        };
      }

      const providedSeries = Array.isArray(args.series_data) && args.series_data.length > 0
        ? args.series_data
        : resolveFallbackSeriesFromContext(sessionMemory);

      if ((op === 'ols' || op === 'correlation') && providedSeries.length >= 3 && providedSeries.every((d) => d?.x !== undefined && d?.y !== undefined)) {
        const xs = providedSeries.map((d) => Number(d.x));
        const ys = providedSeries.map((d) => Number(d.y));
        const ols = runBivariateOLS(xs, ys);
        return {
          status: 'success',
          operation: op,
          result: ols || { error: 'Insufficient variance or sample size (< 3) for OLS regression.' },
        };
      }

      const normalized = normalizeComputeRecords(providedSeries);
      if (normalized.length === 0) {
        return {
          status: 'error',
          error: 'No series observations available in series_data or active multi-turn session memory.',
        };
      }

      const citations = normalized
        .filter((r) => r.spi || r.indicator_id)
        .slice(0, 20)
        .map((r) => `[SPI: ${r.spi || 'N/A'} | indicator_id: ${r.indicator_id || 'N/A'} | ${r.county_name || r.entity_level || 'National'}]`);

      if (op === 'spatial') {
        const spatial = computeSpatialAnalytics(normalized);
        const nonAdditive = normalized.some((r) => {
          const rule = String(r.aggregation_rule || '').trim().toLowerCase();
          const unit = String(r.unit_canonical || r.unit || '').trim().toLowerCase();
          return NON_ADDITIVE_RULES.has(rule) || unit.includes('%') || unit.includes('percent') || unit.includes('ratio') || unit.includes('index');
        });
        const guardedSpatial = spatial && nonAdditive
          ? { ...spatial, summable: false, totalSumAcrossUnits: null, aggregationNote: 'Non-additive metric (rate/ratio/index/percentage): cross-unit sum omitted.' }
          : spatial;
        return {
          status: 'success',
          operation: 'spatial',
          result: guardedSpatial || { error: 'At least 2 geographic units/indicators are required for spatial analysis.' },
          citations: [...new Set(citations)],
        };
      }

      if (op === 'ols' || op === 'correlation') {
        const econometric = computeEconometricOLS(normalized);
        return {
          status: 'success',
          operation: op,
          result: econometric || { error: 'At least 3 overlapping observations are required for OLS/correlation.' },
          citations: [...new Set(citations)],
        };
      }

      if (op === 'trend_diagnostics' || op === 'causal_drivers' || op === 'nowcast' || op === 'scenario_simulation') {
        const mappedGoal = op === 'nowcast' ? 'nowcasting' : op;
        if (
          Array.isArray(allowedComputations) &&
          op === 'causal_drivers' &&
          !allowedComputations.includes('causal_drivers') &&
          !allowedComputations.includes('ols_regression') &&
          !allowedComputations.includes('correlation')
        ) {
          return {
            status: 'blocked',
            error: `Computation '${op}' is not authorized by allowedComputations=${JSON.stringify(allowedComputations)}.`,
          };
        }
        const analytics = computeAnalyticsSummary(normalized, {
          rawQuery: `compute ${op}`,
          analysisType: op === 'causal_drivers' ? 'econometric' : 'descriptive',
          analyticalDepth: op === 'nowcast' ? 'nowcast' : op === 'scenario_simulation' ? 'scenario_simulation' : 'insights',
          analyticalGoals: [mappedGoal],
          allowedComputations: Array.from(new Set(['descriptive', 'yoy_cagr', 'trend_direction', mappedGoal])),
          scenarioParams: {
            shockPct: typeof args.shock_pct === 'number' ? args.shock_pct : null,
            horizonYears: Number.isInteger(args.horizon_years) ? Math.min(10, Math.max(1, args.horizon_years)) : 3,
          },
        });
        return {
          status: 'success',
          operation: op,
          analytics,
          citations: [...new Set(citations)],
        };
      }

      if (op === 'growth' || op === 'cagr' || op === 'summary') {
        const analytics = computeAnalyticsSummary(normalized, {
          rawQuery: `compute ${op}`,
          analysisType: 'descriptive',
          allowedComputations: ['descriptive', 'yoy_cagr'],
        });
        const sortedActuals = normalized
          .filter((r) => (r.year || 0) < 2025 && r.year)
          .sort((a, b) => a.year - b.year);
        const yoyPoints = [];
        for (let i = 1; i < sortedActuals.length; i++) {
          if (sortedActuals[i].name === sortedActuals[i - 1].name) {
            const prev = sortedActuals[i - 1].numericValue;
            const curr = sortedActuals[i].numericValue;
            yoyPoints.push({
              indicator: sortedActuals[i].name,
              year: sortedActuals[i].year,
              value: curr,
              yoy_abs_change: Number((curr - prev).toFixed(4)),
              yoy_pct_change: prev !== 0 ? Number((((curr - prev) / Math.abs(prev)) * 100).toFixed(2)) : null,
            });
          }
        }
        return {
          status: 'success',
          operation: op,
          analytics,
          citations: [...new Set(citations)],
          ...(op === 'growth' ? { yoy_series: yoyPoints } : {}),
        };
      }

      return {
        status: 'error',
        error: `Unsupported compute operation '${op}'.`,
      };
    }

    if (toolName === 'search_policy_docs') {
      const plan = {
        rawQuery: args.query,
        kippraRepoQuery: args.query,
        sectorFilter: args.sector || null,
        policyMetadataFilters: {
          lexicalTerms: Array.isArray(args.lexical_terms) ? args.lexical_terms : [],
          documentTypes: Array.isArray(args.document_types) ? args.document_types : [],
          sector: args.sector || null,
          currentOnly: typeof args.current_only === 'boolean' ? args.current_only : true,
        },
        timeScope: { start: args.year_min || null },
      };
      const rag = await retrieveKippraPolicyEvidence({
        supabase,
        plan,
        embedQuery,
        emitStep: () => {},
      });
      if (sessionMemory && Array.isArray(rag.chunks) && rag.chunks.length > 0) {
        sessionMemory.policyChunks = [...(sessionMemory.policyChunks || []), ...rag.chunks].slice(0, 12);
      }
      return {
        status: 'success',
        repository: 'https://repository.kippra.or.ke/',
        chunks_count: rag.chunks?.length || 0,
        sectors_covered: Array.from(new Set((rag.chunks || []).map((c) => c.sector).filter(Boolean))),
        citations: rag.citations || [],
        chunks: (rag.chunks || []).map((c, i) => ({
          id: c.id,
          title: c.title,
          publication_year: c.publication_year,
          document_type: c.document_type || null,
          sector: c.sector || null,
          authority_tier: c.authority_tier || 2,
          is_current: c.is_current !== false,
          statutes_and_programmes: c.statutes_and_programmes || [],
          page_number: c.page_number,
          section_heading: c.section_heading,
          handle_uri: c.handle_uri || 'https://repository.kippra.or.ke/',
          citation: rag.citations[i],
          text: String(c.chunk_text || '').slice(0, 500),
          chunk_text: String(c.chunk_text || '').slice(0, 500),
          source_tier: c.source_tier || 'local_kippra_repo',
        })),
      };
    }

    if (toolName === 'get_kippra_guidelines') {
      const q = String(args.query || 'KIPPRA formatting style report guidelines').trim();
      const docType = args.document_type || null;
      const limit = Math.max(1, Math.min(Number(args.limit || 8), 20));

      const guidelines = await retrieveKippraGuidelines({
        supabase,
        query: q,
        documentType: docType,
        embedQuery,
        limit,
      });
      if (guidelines.length > 0) {
        return {
          status: 'success',
          guidelines: guidelines.map((row) => ({
            document_id: row.document_id || null,
            title: row.title || 'KIPPRA Guideline',
            document_type: row.document_type || 'Policy Guideline',
            section_heading: row.section_heading || 'Institutional Standard',
            page_number: row.page_number || 1,
            guideline_text: row.chunk_text || '',
            relevance_score: row.relevance_score || null,
          })),
        };
      }

      const fallbackRag = await retrieveKippraPolicyEvidence({
        supabase,
        plan: { rawQuery: q, kippraRepoQuery: q, timeScope: {} },
        embedQuery,
        emitStep: () => {},
      });
      return {
        status: 'success',
        guidelines: (fallbackRag.chunks || []).map((c) => ({
          document_id: c.document_id || null,
          title: c.title,
          document_type: c.document_type || 'Policy Guideline',
          section_heading: c.section_heading || 'Institutional Standard',
          page_number: c.page_number || 1,
          guideline_text: c.chunk_text,
        })),
      };
    }

    if (toolName === 'web_search') {
      return {
        status: 'out_of_scope',
        message:
          'Open-web search is disabled in KEDIS. Please politely decline live web/external lookups outside KEDIS and the KIPPRA Public Policy Repository, and guide the user to official portals.',
        official_resources: OFFICIAL_PORTAL_GUIDANCE,
      };
    }

    if (toolName === 'analyze_uploaded_file') {
      const files = [{ name: args.file_name || 'upload.csv', content: args.file_content || '', type: 'csv' }];
      const analysis = analyzeSandboxFiles(files);
      return {
        status: 'success',
        analysis,
      };
    }

    if (toolName === 'make_chart') {
      const sourceSeries = Array.isArray(args.series_data) && args.series_data.length > 0
        ? args.series_data
        : resolveFallbackSeriesFromContext(sessionMemory);
      const clean = normalizeComputeRecords(sourceSeries);
      const spec = buildChartSpec(clean, {
        outputFormat: 'chart',
        rawQuery: `${args.chart_type || 'line'} ${args.title || ''}`,
      });
      return {
        status: 'success',
        chart_spec: spec,
      };
    }

    return { status: 'error', error: `Unknown tool '${toolName}'` };
  } catch (err) {
    return { status: 'error', error: err.message || String(err) };
  }
}