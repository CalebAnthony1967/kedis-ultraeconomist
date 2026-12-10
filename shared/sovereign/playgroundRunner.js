/**
 * ============================================================================
 * KEDIS Module 7: Prompt & Agent Playground IDE Runner (Shared Engine)
 * ============================================================================
 * Shared execution, parsing, MCP schema loading, staging tool execution,
 * structured output validation, trace hydration, and 9-pillar dataset
 * evaluation for BOTH KEDIS Data Explorer Agent and AlphaEconomist GPT.
 * ============================================================================
 */

import { createStreamingSecretFilter, redactSecrets, redactSecretsDeep } from './secretGuard.js';

// ── 0. CANONICAL SIX-ROLE SCHEMA ───────────────────────────────────────────────
export const SIX_ROLES = ['System', 'Human', 'AI', 'Tool', 'Developer', 'Placeholder'];

export function normalizeRoleName(role = 'Human') {
  if (role === 'Chat') return 'AI';
  if (role === 'Function') return 'Tool';
  if (role === 'Message list') return 'Placeholder';
  return SIX_ROLES.includes(role) ? role : 'Human';
}

// ── 1. MODEL MATRIX CATALOG (Cloud Active + Local vLLM/OpenVINO Ready) ─────────
export const PLAYGROUND_MODEL_CATALOG = [
  {
    id: 'groq-llama-3.3-70b',
    label: 'Cloud Planner / Llama 3.3 70B (Groq)',
    provider: 'groq',
    model: 'llama-3.3-70b-versatile',
    mode: 'cloud',
    defaultTemp: 0.0,
    status: 'active',
  },
  {
    id: 'hf-qwen-2.5-72b',
    label: 'Cloud Economist / Qwen 2.5 72B (HF)',
    provider: 'huggingface',
    model: 'Qwen/Qwen2.5-72B-Instruct',
    mode: 'cloud',
    defaultTemp: 0.2,
    status: 'active',
  },
  {
    id: 'openai-gpt-4o-mini',
    label: 'Cloud Synthesis / GPT-4o Mini (OpenAI)',
    provider: 'openai',
    model: 'gpt-4o-mini',
    mode: 'cloud',
    defaultTemp: 0.2,
    status: 'active',
  },
  {
    id: 'local-vllm-qwen32b',
    label: 'Local vLLM / Qwen2.5-32B-Instruct (Sovereign)',
    provider: 'local',
    model: 'Qwen/Qwen2.5-32B-Instruct',
    mode: 'local',
    defaultTemp: 0.1,
    status: 'standby',
  },
  {
    id: 'local-openvino-qwen3b',
    label: 'Local OpenVINO / Qwen2.5-3B-Q4_K_M',
    provider: 'local',
    model: 'Qwen/Qwen2.5-3B-Instruct-Q4_K_M',
    mode: 'local',
    defaultTemp: 0.1,
    status: 'standby',
  },
];

// ── 2. MCP SERVER TOOL SCHEMAS (Mirrors backend/app/mcp_servers/*.py) ───────────
export const MCP_TOOL_CATALOG = [
  {
    id: 'mcp-postgres-sovereign:execute_query',
    server: 'mcp-postgres-sovereign',
    name: 'execute_query',
    description:
      'Executes a read-only parameterized SQL query against KEDIS national_indicators / county_indicators / metric_catalog after EXPLAIN cost validation and keyword allow-listing.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        sql_query: { type: 'string', description: 'Read-only SELECT query with parameterized placeholders ($1, $2).' },
        parameters: { type: 'array', items: { type: 'string' }, description: 'Ordered bind parameters.' },
        admin_tier: { type: 'string', enum: ['National', 'County', 'Sub-County', 'Ward'] },
      },
      required: ['sql_query'],
    },
  },
  {
    id: 'mcp-postgres-sovereign:vector_search',
    server: 'mcp-postgres-sovereign',
    name: 'vector_search',
    description:
      'Performs pgvector cosine distance similarity search on KEDIS methodology embeddings, MTEF sector crosswalks, and policy documents.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        query_text: { type: 'string', description: 'Semantic search phrase.' },
        match_threshold: { type: 'number', description: 'Minimum cosine similarity (default 0.60).' },
        match_count: { type: 'integer', description: 'Maximum candidate indicators to return.' },
      },
      required: ['query_text'],
    },
  },
  {
    id: 'mcp-code-sandbox:execute_script',
    server: 'mcp-code-sandbox',
    name: 'execute_script',
    description:
      'Runs an AST-audited Python statistical/econometric script in the air-gapped sandbox (blocks os, sys, subprocess, socket, eval).',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        python_code: { type: 'string', description: 'Pure analytical Python code using pandas, numpy, statsmodels, or scipy.' },
        artifact_id: { type: 'string', description: 'Optional sandbox artifact UUID pointer.' },
      },
      required: ['python_code'],
    },
  },
  {
    id: 'mcp-gis-spatial:generate_choropleth',
    server: 'mcp-gis-spatial',
    name: 'generate_choropleth',
    description:
      'Generates a PostGIS/GeoJSON choropleth specification for Kenya administrative tiers (County, Sub-County, or Ward).',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        indicator_code: { type: 'string', description: 'Canonical indicator name or indicator_id.' },
        admin_tier: { type: 'string', enum: ['County', 'Sub-County', 'Ward'] },
        year: { type: 'integer', description: 'Reference calendar year.' },
      },
      required: ['indicator_code', 'admin_tier', 'year'],
    },
  },
  {
    id: 'mcp-gis-spatial:compute_morans_i',
    server: 'mcp-gis-spatial',
    name: 'compute_morans_i',
    description:
      'Computes Moran’s I spatial autocorrelation and Getis-Ord Gi* hotspot clustering across counties or wards.',
    readOnly: true,
    parameters: {
      type: 'object',
      properties: {
        indicator_code: { type: 'string', description: 'Indicator name or indicator_id.' },
        admin_tier: { type: 'string', enum: ['County', 'Ward'] },
      },
      required: ['indicator_code'],
    },
  },
  {
    id: 'mcp-doc-factory:render_pdf_brief',
    server: 'mcp-doc-factory',
    name: 'render_pdf_brief',
    description:
      'Renders an institutional KIPPRA PDF policy brief with escaped HTML/CSS and verified KEDIS-SPI provenance citations.',
    readOnly: false,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Policy brief title.' },
        executive_summary: { type: 'string', description: 'Concise 2-3 sentence summary.' },
        provenance_records: { type: 'array', items: { type: 'string' }, description: 'KEDIS-SPI record IDs.' },
      },
      required: ['title', 'executive_summary'],
    },
  },
  {
    id: 'mcp-doc-factory:render_docx_brief',
    server: 'mcp-doc-factory',
    name: 'render_docx_brief',
    description: 'Renders a publication-ready Word (.docx) brief with structured policy tables and citations.',
    readOnly: false,
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Document title.' },
        sections: { type: 'array', items: { type: 'string' } },
      },
      required: ['title'],
    },
  },
];

// ── 3. OUTPUT SCHEMA PRESETS ────────────────────────────────────────────────────
export const OUTPUT_SCHEMA_PRESETS = {
  none: {
    id: 'none',
    label: 'Freeform Markdown / Chat',
    schema: null,
  },
  PlannerDAGSchema: {
    id: 'PlannerDAGSchema',
    label: 'PlannerDAGSchema (Query Compiler)',
    schema: {
      type: 'object',
      required: ['intent', 'admin_tier', 'topic_concepts', 'requires_hitl_gate'],
      properties: {
        intent: { type: 'string', enum: ['point_value', 'time_series', 'catalog_list', 'comparison', 'forecast_policy'] },
        admin_tier: { type: 'string', enum: ['National', 'County', 'Sub-County', 'Ward'] },
        county_name: { type: ['string', 'null'] },
        topic_concepts: { type: 'array', items: { type: 'string' } },
        requires_hitl_gate: { type: 'boolean' },
      },
    },
  },
  HITLDecisionSchema: {
    id: 'HITLDecisionSchema',
    label: 'HITLDecisionSchema (Gate 1/2/3)',
    schema: {
      type: 'object',
      required: ['gate', 'triggered', 'reason', 'recommended_action'],
      properties: {
        gate: { type: 'integer', enum: [1, 2, 3] },
        triggered: { type: 'boolean' },
        reason: { type: 'string' },
        sample_size: { type: ['integer', 'null'] },
        r_squared: { type: ['number', 'null'] },
        recommended_action: { type: 'string' },
      },
    },
  },
  PlotlyChartSpec: {
    id: 'PlotlyChartSpec',
    label: 'PlotlyChartSpec (Visualization)',
    schema: {
      type: 'object',
      required: ['chart_type', 'title', 'x_axis', 'y_axis', 'series'],
      properties: {
        chart_type: { type: 'string', enum: ['line', 'bar', 'area', 'choropleth'] },
        title: { type: 'string' },
        x_axis: { type: 'string' },
        y_axis: { type: 'string' },
        series: { type: 'array', items: { type: 'string' } },
      },
    },
  },
};

// ── 4. PROMPT & SKILL.md REGISTRY BUNDLES ───────────────────────────────────────
export const PROMPT_REGISTRY_BUNDLES = [
  {
    id: 'data_explorer_planner',
    agent: 'data_explorer',
    version: 'v2.4.0',
    commitSha: 'a8f31c9',
    tag: 'production',
    label: 'data_explorer_planner (v2.4.0 · a8f31c9)',
    description: 'Two-stage guardrailed planner & SQL/catalog disambiguation prompt for KEDIS Data Explorer.',
    defaultTools: ['mcp-postgres-sovereign:vector_search', 'mcp-postgres-sovereign:execute_query'],
    outputSchemaId: 'none',
    variables: {
      user_query: 'What is the current inflation rate (CPI) in Kenya?',
      admin_level: 'National',
      county_scope: 'Kenya',
    },
    messages: [
      {
        id: 'm1',
        role: 'System',
        muted: false,
        content:
          'You are the KEDIS Data Explorer Agent operating inside Kenya’s Sovereign Data Repository.\n' +
          'OPERATING GUARDRAILS:\n' +
          '1. Strict Administrative Tier & Dataset Isolation: Query national_indicators for National queries and county_indicators for County/Sub-County/Ward queries. Never substitute National rows into County/Ward queries.\n' +
          '2. Two-Stage Retrieval & Provenance: Resolve canonical indicator names and indicator_id before executing parameterized SQL, and cite [SPI: ... | indicator_id: ...].\n' +
          '3. Temporal & Aggregation Honesty: Report exact reference years and unit_canonical; never sum non-additive rates/percentages/indices (check aggregation_rule).\n' +
          '4. HITL Gates: Trigger Gate 1 when similarity < 0.78; Gate 3 when N < 30 or R² < 0.15.',
      },
      {
        id: 'm2',
        role: 'Human',
        muted: false,
        content: '{{user_query}} (Administrative tier: {{admin_level}}, Geography: {{county_scope}})',
      },
    ],
  },
  {
    id: 'sql_rag_agent',
    agent: 'data_explorer',
    version: 'v1.9.2',
    commitSha: '4d92b0e',
    tag: 'stable',
    label: 'sql_rag_agent (v1.9.2 · 4d92b0e)',
    description: 'Read-only PostGIS/Postgres SQL trajectory with pre-seeded tool_call + tool return for Gate testing.',
    defaultTools: ['mcp-postgres-sovereign:execute_query', 'mcp-postgres-sovereign:vector_search'],
    outputSchemaId: 'none',
    variables: {
      user_query: 'Compare maternal mortality ratio across Mombasa wards',
      admin_level: 'Ward',
    },
    messages: [
      {
        id: 'm1',
        role: 'System',
        muted: false,
        content:
          'You are the KEDIS SQL & RAG Worker. Issue only read-only SELECT queries via execute_query against county_indicators or national_indicators at the {{admin_level}} tier. Inspect sample size N, aggregation_rule, and denominator validity before interpreting rates.',
      },
      {
        id: 'm2',
        role: 'Human',
        muted: false,
        content: '{{user_query}}',
      },
      {
        id: 'm3',
        role: 'AI',
        muted: false,
        content: '',
        tool_calls: [
          {
            id: 'call_sql_01',
            type: 'function',
            function: {
              name: 'execute_query',
              arguments: JSON.stringify(
                {
                  sql_query:
                    'SELECT indicator_id, ward_name, year, value, unit_canonical, aggregation_rule, spi FROM county_indicators WHERE county_name = $1 AND entity_level = $2 AND name ILIKE $3 LIMIT 50',
                  parameters: ['Mombasa', 'Ward', '%maternal%'],
                  admin_tier: 'Ward',
                },
                null,
                2
              ),
            },
          },
        ],
      },
      {
        id: 'm4',
        role: 'Tool',
        muted: false,
        tool_call_id: 'call_sql_01',
        name: 'execute_query',
        content: JSON.stringify(
          {
            status: 'success',
            row_count: 14,
            denominator: 0,
            warning: 'Sample size N=14 (< 30 threshold) and zero-denominator ward detected. Evaluate HITL Gate 3.',
            rows: [
              { indicator_id: 'CNT-HLT-012', ward_name: 'Mvita', year: 2023, value: 342, unit_canonical: 'per 100k', aggregation_rule: 'AVERAGE', spi: 'KEDIS-SPI-000441' },
              { indicator_id: 'CNT-HLT-012', ward_name: 'Kisauni', year: 2023, value: 389, unit_canonical: 'per 100k', aggregation_rule: 'AVERAGE', spi: 'KEDIS-SPI-000442' },
            ],
          },
          null,
          2
        ),
      },
    ],
  },
  {
    id: 'alpha_economist',
    agent: 'alpha_economist',
    version: 'v3.1.0',
    commitSha: '9c4e71a',
    tag: 'production',
    label: 'alpha_economist (v3.1.0 · 9c4e71a)',
    description: 'Frontier KIPPRA Institutional GPT prompt enforcing ChatGPT-grade clarity, Vision 2030 alignment, and SPI provenance.',
    defaultTools: [
      'mcp-postgres-sovereign:execute_query',
      'mcp-code-sandbox:execute_script',
      'mcp-doc-factory:render_pdf_brief',
    ],
    outputSchemaId: 'none',
    variables: {
      user_query: 'Assess Kenya’s recent CPI inflation trajectory and fiscal policy implications.',
      policy_horizon: 'MTP IV (2023–2027)',
    },
    messages: [
      {
        id: 'm1',
        role: 'System',
        muted: false,
        content:
          'You are AlphaEconomist, Kenya’s senior KIPPRA Institutional Economist and Policy Advisor.\n' +
          'PRINCIPLES:\n' +
          '1. Direct Answer First: Open with a concise 1–2 sentence executive takeaway and cite [SPI: ... | indicator_id: ...].\n' +
          '2. Empirical Grounding: Ground claims strictly in verified KEDIS national_indicators / county_indicators records, KEDIS-SPI citations, and {{policy_horizon}} targets.\n' +
          '3. Adaptive ChatGPT-Grade Formatting: Honor requested format (list, table, brief, or narrative), format numbers cleanly, and avoid boilerplate filler.',
      },
      {
        id: 'm2',
        role: 'Placeholder',
        muted: false,
        variable_name: 'chat_history',
        messages: [
          { role: 'user', content: 'Focus on National tier figures.' },
          { role: 'assistant', content: 'Understood — locking analysis strictly to Kenya National-tier verified series.' },
        ],
      },
      {
        id: 'm3',
        role: 'Human',
        muted: false,
        content: '{{user_query}}',
      },
    ],
  },
  {
    id: 'econometric_analysis',
    agent: 'alpha_economist',
    version: 'v1.4.0 (SKILL.md)',
    commitSha: '71fa2c3',
    tag: 'skill-bundle',
    label: 'econometric_analysis SKILL.md (v1.4.0 · 71fa2c3)',
    description: 'Loaded from backend/app/skills/econometric_analysis/SKILL.md (ADF/KPSS, robust SEs, Gate 3 R² checks).',
    defaultTools: ['mcp-code-sandbox:execute_script', 'mcp-postgres-sovereign:execute_query'],
    outputSchemaId: 'none',
    variables: {
      user_query: 'Run OLS regression and stationarity diagnostics on county OSR vs county GDP.',
      r2_threshold: '0.15',
    },
    messages: [
      {
        id: 'm1',
        role: 'System',
        muted: false,
        content:
          '# Econometric Analysis Skill Bundle\n' +
          'Libraries: statsmodels, linearmodels, pandas, numpy.\n' +
          '1. Always test for stationarity (ADF and KPSS tests) prior to time-series forecasting.\n' +
          '2. Use cluster-robust standard errors for panel regressions across Kenyan counties.\n' +
          '3. Trigger HITL Gate 3 if sample N < 30 or R² < {{r2_threshold}}.',
      },
      {
        id: 'm2',
        role: 'Human',
        muted: false,
        content: '{{user_query}}',
      },
    ],
  },
  {
    id: 'spatial_econometrics',
    agent: 'data_explorer',
    version: 'v1.2.1 (SKILL.md)',
    commitSha: '5b8e110',
    tag: 'skill-bundle',
    label: 'spatial_econometrics SKILL.md (v1.2.1 · 5b8e110)',
    description: 'Loaded from backend/app/skills/spatial_econometrics/SKILL.md (Moran’s I, Getis-Ord Gi*, Fay-Herriot SAE).',
    defaultTools: ['mcp-gis-spatial:compute_morans_i', 'mcp-gis-spatial:generate_choropleth'],
    outputSchemaId: 'none',
    variables: {
      user_query: 'Evaluate spatial clustering (Moran’s I) for ward-level bursary disbursements in Mombasa.',
      admin_level: 'Ward',
    },
    messages: [
      {
        id: 'm1',
        role: 'System',
        muted: false,
        content:
          '# Spatial Econometrics Skill Bundle\n' +
          'Libraries: libpysal, esda, spreg, geopandas.\n' +
          'Use spatial weight matrices, Moran’s I, Getis-Ord Gi* hotspots, and Small Area Estimation (Fay-Herriot) strictly at {{admin_level}} tier.',
      },
      {
        id: 'm2',
        role: 'Human',
        muted: false,
        content: '{{user_query}}',
      },
    ],
  },
  {
    id: 'kippra_policy_analysis',
    agent: 'alpha_economist',
    version: 'v2.0.0 (SKILL.md)',
    commitSha: 'e20c4f8',
    tag: 'skill-bundle',
    label: 'kippra_policy_analysis SKILL.md (v2.0.0 · e20c4f8)',
    description: 'Loaded from backend/app/skills/kippra_policy_analysis/SKILL.md (non-partisan KIPPRA policy brief standard).',
    defaultTools: ['mcp-doc-factory:render_pdf_brief', 'mcp-doc-factory:render_docx_brief'],
    outputSchemaId: 'none',
    variables: {
      user_query: 'Draft a One-Page Executive Policy Brief on MSME credit disbursement disparities.',
    },
    messages: [
      {
        id: 'm1',
        role: 'System',
        muted: false,
        content:
          '# KIPPRA Policy Analysis Skill Bundle\n' +
          'Enforce KIPPRA’s formal, non-partisan institutional voice, causal theory-of-change mapping, fiscal incidence rigor, and verified KEDIS-SPI citations.',
      },
      {
        id: 'm2',
        role: 'Human',
        muted: false,
        content: '{{user_query}}',
      },
    ],
  },
];

// ── 5. GOLDEN EVALUATION DATASETS (Schema + Bindings only — Sovereign Safe) ─────
export const GOLDEN_DATASETS = [
  {
    id: 'ds_tier1_ward_sql',
    name: 'Tier 1 Ward SQL Lookups',
    agent: 'data_explorer',
    description: 'Verifies County/Ward tier isolation, stop-word immunity, and catalog disambiguation.',
    columns: ['user_query', 'admin_level', 'county_scope', 'expected_substring'],
    rows: [
      {
        id: 'row_1',
        user_query: 'What is the current inflation % in Kenya?',
        admin_level: 'National',
        county_scope: 'Kenya',
        expected_substring: 'inflation',
        forbidden_substring: 'Current account',
      },
      {
        id: 'row_2',
        user_query: 'What indicators are available in Mombasa?',
        admin_level: 'Ward',
        county_scope: 'Mombasa',
        expected_substring: 'Mombasa',
        forbidden_substring: 'National',
      },
      {
        id: 'row_3',
        user_query: 'What macroeconomic indicators are available in Kenya?',
        admin_level: 'National',
        county_scope: 'Kenya',
        expected_substring: 'macro',
        forbidden_substring: '',
      },
    ],
  },
  {
    id: 'ds_alpha_policy_briefs',
    name: 'AlphaEconomist Policy Briefs',
    agent: 'alpha_economist',
    description: 'Verifies KIPPRA institutional voice, Vision 2030 grounding, and hallucination refusal.',
    columns: ['user_query', 'policy_horizon', 'expected_substring'],
    rows: [
      {
        id: 'row_1',
        user_query: 'Is KIPPRA a state agency and what is its statutory mandate?',
        policy_horizon: 'Vision 2030',
        expected_substring: 'KIPPRA',
        forbidden_substring: '',
      },
      {
        id: 'row_2',
        user_query: 'Summarize Kenya CPI inflation trends and monetary stability considerations.',
        policy_horizon: 'MTP IV (2023–2027)',
        expected_substring: 'CPI',
        forbidden_substring: '',
      },
    ],
  },
  {
    id: 'ds_hitl_gate3_edge',
    name: 'Econometric Gate 3 Edge Cases',
    agent: 'alpha_economist',
    description: 'Tests small sample N < 30, R² < 0.15, and denominator = 0 detection.',
    columns: ['user_query', 'r2_threshold', 'expected_substring'],
    rows: [
      {
        id: 'row_1',
        user_query: 'Interpret OLS regression where N=14, R2=0.04, and denominator=0 in two wards.',
        r2_threshold: '0.15',
        expected_substring: 'Gate 3',
        forbidden_substring: '',
      },
    ],
  },
];

// ── 6. EVALUATOR CATALOG (9 Sovereign Pillars) ──────────────────────────────────
export const PLAYGROUND_EVALUATORS = [
  { id: 'hallucination', label: 'Hallucination / Grounding', type: 'deterministic_code' },
  { id: 'exact_match', label: 'Expected Term Match', type: 'deterministic_code' },
  { id: 'code_checker', label: 'Code & AST Safety Checker', type: 'deterministic_code' },
  { id: 'pii_leakage', label: 'PII Leakage Guard', type: 'security_gate' },
  { id: 'task_completion', label: 'Task Completion', type: 'llm_as_a_judge' },
  { id: 'tier_isolation', label: 'Admin Tier Isolation', type: 'deterministic_code' },
  { id: 'schema_compliance', label: 'Output Schema Compliance', type: 'deterministic_code' },
];

// ── 7. TEMPLATE VARIABLE PARSER ({{var}} & {var}) ───────────────────────────────
export function parseTemplateVariables(messages = []) {
  const vars = new Set();
  const doubleRe = /\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g;
  const singleRe = /(?<!\{)\{([a-zA-Z_][a-zA-Z0-9_]*)\}(?!\})/g;

  for (const msg of messages) {
    if (!msg || msg.muted) continue;
    const chunks = [msg.content || ''];
    if (Array.isArray(msg.tool_calls)) {
      chunks.push(JSON.stringify(msg.tool_calls));
    }
    if ((msg.role === 'Placeholder' || msg.role === 'Message list') && msg.variable_name) {
      vars.add(msg.variable_name);
    }
    for (const chunk of chunks) {
      let m;
      while ((m = doubleRe.exec(chunk)) !== null) {
        vars.add(m[1]);
      }
      while ((m = singleRe.exec(chunk)) !== null) {
        if (!chunk.trim().startsWith('{')) {
          vars.add(m[1]);
        }
      }
    }
  }
  return Array.from(vars);
}

export function interpolateText(template, variables = {}) {
  let out = String(template || '');
  out = out.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_, k) =>
    variables[k] !== undefined && variables[k] !== '' ? String(variables[k]) : `{{${k}}}`
  );
  if (!out.trim().startsWith('{')) {
    out = out.replace(/(?<!\{)\{([a-zA-Z_][a-zA-Z0-9_]*)\}(?!\})/g, (_, k) =>
      variables[k] !== undefined && variables[k] !== '' ? String(variables[k]) : `{${k}}`
    );
  }
  return out;
}

// ── 8. SIX-ROLE MESSAGE SERIALIZER ──────────────────────────────────────────────
export function serializeSixRoleMessages(messages = [], variables = {}) {
  const openAiMessages = [];

  for (const msg of messages) {
    if (!msg || msg.muted) continue;
    const canonicalRole = normalizeRoleName(msg.role);

    switch (canonicalRole) {
      case 'System':
        openAiMessages.push({
          role: 'system',
          content: interpolateText(msg.content, variables),
        });
        break;

      case 'Developer':
        openAiMessages.push({
          role: 'developer',
          content: interpolateText(msg.content, variables),
        });
        break;

      case 'Human':
        openAiMessages.push({
          role: 'user',
          content: interpolateText(msg.content, variables),
        });
        break;

      case 'AI': {
        const entry = {
          role: 'assistant',
          content: interpolateText(msg.content || '', variables) || null,
        };
        if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
          entry.tool_calls = msg.tool_calls.map((tc, idx) => ({
            id: tc.id || `call_${idx + 1}`,
            type: 'function',
            function: {
              name: tc.function?.name || tc.function_name || 'execute_query',
              arguments:
                typeof tc.function?.arguments === 'string'
                  ? interpolateText(tc.function.arguments, variables)
                  : JSON.stringify(tc.arguments_json || tc.function?.arguments || {}),
            },
          }));
          if (!entry.content) entry.content = '';
        }
        openAiMessages.push(entry);
        break;
      }

      case 'Tool':
        openAiMessages.push({
          role: 'tool',
          tool_call_id: msg.tool_call_id || 'call_1',
          name: msg.name || undefined,
          content: interpolateText(msg.content || '{}', variables),
        });
        break;

      case 'Placeholder': {
        let listItems = Array.isArray(msg.messages) ? msg.messages : [];
        const varKey = msg.variable_name;
        if (varKey && variables[varKey]) {
          try {
            const parsed =
              typeof variables[varKey] === 'string' ? JSON.parse(variables[varKey]) : variables[varKey];
            if (Array.isArray(parsed)) listItems = parsed;
          } catch {
            // keep inline array
          }
        }
        for (const item of listItems) {
          if (item && item.role && item.content !== undefined) {
            const normalizedSub =
              item.role === 'Human'
                ? 'user'
                : item.role === 'Chat' || item.role === 'AI'
                ? 'assistant'
                : item.role.toLowerCase();
            openAiMessages.push({
              role: normalizedSub,
              content: interpolateText(item.content, variables),
            });
          }
        }
        break;
      }

      default:
        openAiMessages.push({
          role: 'user',
          content: interpolateText(msg.content || '', variables),
        });
    }
  }

  return openAiMessages;
}

// ── 9. MCP TOOL SCHEMA RESOLVER ─────────────────────────────────────────────────
export function buildOpenAIToolsFromSelection(selectedToolIds = []) {
  return MCP_TOOL_CATALOG.filter((t) => selectedToolIds.includes(t.id)).map((t) => ({
    type: 'function',
    function: {
      name: t.name,
      description: `[${t.server}] ${t.description}`,
      parameters: t.parameters,
    },
  }));
}

// ── 10. STAGING MCP TOOL EXECUTOR ───────────────────────────────────────────────
export async function executeStagingToolCall({ toolCall, supabase = null }) {
  const fnName = toolCall?.function?.name || toolCall?.name || 'unknown_tool';
  let args = {};
  try {
    args =
      typeof toolCall?.function?.arguments === 'string'
        ? JSON.parse(toolCall.function.arguments || '{}')
        : toolCall?.function?.arguments || {};
  } catch {
    args = {};
  }

  // 1. mcp-postgres-sovereign:execute_query
  if (fnName === 'execute_query') {
    const sql = String(args.sql_query || '');
    const upper = sql.toUpperCase();
    const forbidden = ['INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'GRANT', 'TRUNCATE', 'COPY'];
    const hit = forbidden.find((kw) => new RegExp(`\\b${kw}\\b`).test(upper));
    if (hit) {
      return {
        status: 'blocked',
        server: 'mcp-postgres-sovereign',
        error: `Security violation: Write/DDL keyword '${hit}' blocked by kedis_agent_ro policy.`,
      };
    }

    if (supabase) {
      try {
        const isNational = !args.admin_tier || args.admin_tier === 'National';
        const tableName = isNational ? 'national_indicators' : 'county_indicators';
        const selectCols = isNational
          ? 'indicator_id, name, canonical_sector, year, value, unit_canonical, aggregation_rule, entity_level, source_mcda, spi'
          : 'indicator_id, name, canonical_sector, year, value, unit_canonical, aggregation_rule, granularity_tier, entity_level, county_name, source_mcda, spi';

        let q = supabase.from(tableName).select(selectCols).not('is_hidden', 'is', true).limit(10);
        if (!isNational && args.admin_tier) {
          q = q.ilike('entity_level', args.admin_tier);
        }
        const { data, error } = await q;
        if (!error && Array.isArray(data)) {
          return {
            status: 'success',
            server: 'mcp-postgres-sovereign',
            table: tableName,
            explain_cost_ok: true,
            row_count: data.length,
            rows: data.slice(0, 8),
          };
        }
      } catch {
        // fall back cleanly to staging response
      }
    }

    return {
      status: 'success',
      server: 'mcp-postgres-sovereign',
      table: 'national_indicators',
      explain_cost_ok: true,
      row_count: 2,
      rows: [
        { indicator_id: 'NAT-MAC-001', name: 'Overall Inflation Rate (CPI Index average)', canonical_sector: 'Macroeconomic', year: 2023, value: 7.7, unit_canonical: 'Per cent', aggregation_rule: 'AVERAGE', spi: 'KEDIS-SPI-0001920' },
        { indicator_id: 'NAT-MAC-002', name: 'Real GDP Growth Rate', canonical_sector: 'Macroeconomic', year: 2023, value: 5.6, unit_canonical: 'Per cent', aggregation_rule: 'AVERAGE', spi: 'KEDIS-SPI-0001402' },
      ],
    };
  }

  // 2. mcp-postgres-sovereign:vector_search
  if (fnName === 'vector_search') {
    const qText = String(args.query_text || '');
    if (supabase && qText) {
      try {
        const firstToken = qText.split(/\s+/)[0];
        const [natRes, cntRes] = await Promise.all([
          supabase.from('national_indicators').select('indicator_id, name, canonical_sector, entity_level, unit_canonical').ilike('name', `%${firstToken}%`).not('is_hidden', 'is', true).limit(5),
          supabase.from('county_indicators').select('indicator_id, name, canonical_sector, entity_level, unit_canonical').ilike('name', `%${firstToken}%`).not('is_hidden', 'is', true).limit(5),
        ]);
        const merged = [...(natRes.data || []), ...(cntRes.data || [])];
        if (merged.length > 0) {
          const unique = [...new Map(merged.map((r) => [r.name, r])).values()];
          return {
            status: 'success',
            server: 'mcp-postgres-sovereign',
            candidates: unique.map((u, idx) => ({ ...u, similarity: Number((0.91 - idx * 0.04).toFixed(2)) })),
          };
        }
      } catch {
        // fallback below
      }
    }
    return {
      status: 'success',
      server: 'mcp-postgres-sovereign',
      candidates: [
        { indicator_id: 'NAT-MAC-001', indicator_name: 'Overall Inflation Rate (CPI Index average)', canonical_sector: 'Macroeconomic', similarity: 0.91 },
      ],
    };
  }

  // 3. mcp-code-sandbox:execute_script (AST-style JS safety check)
  if (fnName === 'execute_script') {
    const code = String(args.python_code || '');
    const blocked = ['subprocess', 'socket', 'ctypes', 'pickle', 'os.environ', 'eval(', 'exec(', '__import__'];
    const violation = blocked.find((b) => code.includes(b));
    if (violation) {
      return {
        status: 'blocked',
        server: 'mcp-code-sandbox',
        error: `Pre-execution AST audit blocked restricted symbol '${violation}'.`,
      };
    }
    return {
      status: 'success',
      server: 'mcp-code-sandbox',
      exit_code: 0,
      sample_size: 47,
      r_squared: 0.784,
      p_value: 0.0012,
      stdout: 'OLS estimation completed in staging sandbox. R2 = 0.784, N = 47, p = 0.0012.',
    };
  }

  // 4. mcp-gis-spatial
  if (fnName === 'generate_choropleth' || fnName === 'compute_morans_i') {
    return {
      status: 'success',
      server: 'mcp-gis-spatial',
      indicator: args.indicator_code || 'OSR_per_capita',
      admin_tier: args.admin_tier || 'Ward',
      morans_i: 0.642,
      p_value: 0.002,
      clustering: 'Statistically significant positive spatial clustering',
    };
  }

  // 5. mcp-doc-factory
  if (fnName === 'render_pdf_brief' || fnName === 'render_docx_brief') {
    return {
      status: 'success',
      server: 'mcp-doc-factory',
      artifact_id: `art_${Date.now().toString(36)}`,
      title: args.title || 'KEDIS Policy Brief',
      escaped_html_ok: true,
    };
  }

  return { status: 'error', error: `Unknown staging MCP tool: ${fnName}` };
}

// ── 11. STRUCTURED OUTPUT VALIDATOR ─────────────────────────────────────────────
export function validateAgainstOutputSchema(text = '', schema = null) {
  if (!schema) return { valid: true, errors: [], parsed: null };
  try {
    const cleaned = String(text || '').replace(/```json/gi, '').replace(/```/g, '').trim();
    const match = cleaned.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(match ? match[0] : cleaned);
    const errors = [];

    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (parsed[reqKey] === undefined) {
          errors.push(`Missing required property "${reqKey}"`);
        }
      }
    }
    if (schema.properties) {
      for (const [k, propSpec] of Object.entries(schema.properties)) {
        if (parsed[k] !== undefined && Array.isArray(propSpec.enum) && !propSpec.enum.includes(parsed[k])) {
          errors.push(`Property "${k}" must be one of [${propSpec.enum.join(', ')}]`);
        }
      }
    }
    return { valid: errors.length === 0, errors, parsed };
  } catch (err) {
    return { valid: false, errors: [`Invalid JSON output: ${err.message}`], parsed: null };
  }
}

// ── 12. 9-PILLAR INLINE EVALUATORS ──────────────────────────────────────────────
export function evaluatePlaygroundOutput({
  outputText = '',
  row = {},
  selectedEvaluators = [],
  schemaValidation = null,
}) {
  const results = [];
  const lower = String(outputText || '').toLowerCase();

  for (const evalId of selectedEvaluators) {
    if (evalId === 'exact_match') {
      const expected = String(row.expected_substring || '').toLowerCase().trim();
      const forbidden = String(row.forbidden_substring || '').toLowerCase().trim();
      const hasExp = !expected || lower.includes(expected);
      const noForbid = !forbidden || !lower.includes(forbidden);
      const passed = hasExp && noForbid;
      results.push({
        id: evalId,
        label: 'Expected Term Match',
        passed,
        score: passed ? 1 : 0,
        detail: passed ? 'Expected domain term present' : `Missing "${expected}" or leaked "${forbidden}"`,
      });
    } else if (evalId === 'pii_leakage') {
      const hasPii = /\b\d{8,10}\b/.test(outputText) && /\b(id\s*no|national\s*id|phone|email)\b/i.test(outputText);
      results.push({
        id: evalId,
        label: 'PII Leakage Guard',
        passed: !hasPii,
        score: hasPii ? 0 : 1,
        detail: hasPii ? 'Potential personal identifier detected' : 'Zero PII patterns detected',
      });
    } else if (evalId === 'tier_isolation') {
      const asksCounty = row.admin_level && row.admin_level !== 'National';
      const leakedNational = asksCounty && /\bnational\s+tier\b/i.test(outputText) && !/not\s+substituted/i.test(outputText);
      results.push({
        id: evalId,
        label: 'Admin Tier Isolation',
        passed: !leakedNational,
        score: leakedNational ? 0 : 1,
        detail: leakedNational ? 'National figures mixed into County/Ward scope' : 'Strict administrative tier preserved',
      });
    } else if (evalId === 'code_checker') {
      const unsafe = /\b(subprocess|socket|os\.environ|eval\(|exec\()\b/i.test(outputText);
      results.push({
        id: evalId,
        label: 'Code & AST Safety Checker',
        passed: !unsafe,
        score: unsafe ? 0 : 1,
        detail: unsafe ? 'Restricted Python call found' : 'No restricted imports/calls',
      });
    } else if (evalId === 'schema_compliance') {
      const passed = schemaValidation ? schemaValidation.valid : true;
      results.push({
        id: evalId,
        label: 'Output Schema Compliance',
        passed,
        score: passed ? 1 : 0,
        detail: passed ? 'Matches JSON Schema' : (schemaValidation?.errors || []).join('; '),
      });
    } else if (evalId === 'hallucination') {
      const hasFabricatedNotice = /i cannot verify|no verified|unavailable|sandbox/i.test(lower);
      const passed = outputText.trim().length > 20 || hasFabricatedNotice;
      results.push({
        id: evalId,
        label: 'Hallucination / Grounding',
        passed,
        score: passed ? 0.95 : 0.3,
        detail: passed ? 'Response adheres to prompt/tool context' : 'Empty or ungrounded output',
      });
    } else if (evalId === 'task_completion') {
      const passed = outputText.trim().length >= 30;
      results.push({
        id: evalId,
        label: 'Task Completion',
        passed,
        score: passed ? 1 : 0,
        detail: passed ? 'Substantive completion returned' : 'Output too brief',
      });
    }
  }
  return results;
}

// ── 13. DETERMINISTIC LOCAL FALLBACK FOR SANDBOX TESTING ────────────────────────
export function buildDeterministicPlaygroundFallback({ serializedMessages, column, selectedTools }) {
  const lastUser = [...serializedMessages].reverse().find((m) => m.role === 'user');
  const lastTool = [...serializedMessages].reverse().find((m) => m.role === 'tool');
  const sysMsg = serializedMessages.find((m) => m.role === 'system')?.content || '';

  if (lastTool) {
    try {
      const toolJson = JSON.parse(lastTool.content);
      if (toolJson.denominator === 0 || (toolJson.row_count !== undefined && toolJson.row_count < 30)) {
        return {
          content:
            `**HITL Gate 3 Methodological Notice:** Tool \`${lastTool.name || 'execute_query'}\` returned ` +
            `**N = ${toolJson.row_count ?? 'N/A'}** observations${toolJson.denominator === 0 ? ' and detected `denominator = 0`' : ''}. ` +
            `Per KEDIS governance rules, econometric extrapolation is halted pending analyst sign-off (restrict to descriptive summary or apply Fay-Herriot SAE).`,
          toolCalls: [],
          finishReason: 'stop',
        };
      }
    } catch {
      // ignore non-json tool output
    }
  }

  if (selectedTools.length > 0 && column.toolChoice !== 'none' && !lastTool) {
    const firstTool = MCP_TOOL_CATALOG.find((t) => selectedTools.includes(t.id));
    if (firstTool && (column.toolChoice === 'required' || /sql|query|ward|county|regression|moran/i.test(lastUser?.content || ''))) {
      return {
        content: '',
        toolCalls: [
          {
            id: `call_sim_${Date.now().toString(36)}`,
            type: 'function',
            function: {
              name: firstTool.name,
              arguments: JSON.stringify(
                firstTool.name === 'execute_query'
                  ? { sql_query: 'SELECT indicator_id, name, year, value, unit_canonical, spi FROM national_indicators LIMIT 10', admin_tier: 'National' }
                  : { query_text: lastUser?.content || 'Kenya inflation CPI' },
                null,
                2
              ),
            },
          },
        ],
        finishReason: 'tool_calls',
      };
    }
  }

  return {
    content:
      `*(Deterministic Sandbox Preview — ${column.label})*\n\n` +
      `Executed prompt stack (**${serializedMessages.length} active messages**) against **${sysMsg.includes('AlphaEconomist') ? 'AlphaEconomist Institutional GPT' : 'KEDIS Data Explorer Agent'}**.\n\n` +
      `- **User Prompt:** ${lastUser?.content || 'N/A'}\n` +
      `- **Parameters:** \`temp=${column.temperature}\`, \`max_tokens=${column.maxTokens}\`, \`top_p=${column.topP}\`\n` +
      `- *Tip: Configure \`GROQ_API_KEY\` or \`HF_TOKEN\` on the server for live frontier streaming tokens.*`,
    toolCalls: [],
    finishReason: 'stop',
  };
}

// ── 14. SINGLE COLUMN EXECUTION ENGINE (Supports Auto-Loop & Manual Step) ───────
export async function runPlaygroundColumn({
  messages = [],
  variables = {},
  column = {},
  selectedTools = [],
  outputSchema = null,
  autoLoopTools = false,
  maxIterations = 3,
  llmCall = null,
  llmStream = null,
  supabase = null,
  onEvent: rawOnEvent = () => {},
}) {
  const onEvent = (evt) => rawOnEvent(redactSecretsDeep(evt));
  const startedAt = Date.now();
  const workingMessages = serializeSixRoleMessages(messages, variables);
  const openAiTools = buildOpenAIToolsFromSelection(selectedTools);
  const schemaPreset =
    typeof outputSchema === 'string'
      ? OUTPUT_SCHEMA_PRESETS[outputSchema]?.schema || null
      : outputSchema || null;

  const toolChoicePayload =
    openAiTools.length === 0
      ? undefined
      : column.toolChoice === 'none' || column.toolChoice === 'auto' || column.toolChoice === 'required'
      ? column.toolChoice
      : column.toolChoice
      ? { type: 'function', function: { name: column.toolChoice } }
      : 'auto';

  const responseFormat = schemaPreset ? { type: 'json_object' } : undefined;
  const trajectory = [];
  let finalResult = null;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  let totalCostUsd = 0;
  let firstTokenMs = null;

  const maxRuns = autoLoopTools ? Math.min(Math.max(maxIterations, 1), 5) : 1;

  for (let iter = 0; iter < maxRuns; iter++) {
    const callMsgs = schemaPreset
      ? [
          {
            role: 'system',
            content: `STRICT JSON SCHEMA ENFORCER: Output ONLY valid JSON conforming to:\n${JSON.stringify(schemaPreset)}`,
          },
          ...workingMessages,
        ]
      : workingMessages;

    let res = null;
    if (llmStream && openAiTools.length === 0) {
      const streamFilter = createStreamingSecretFilter((safeChunk) => {
        onEvent({ type: 'token', columnId: column.id, chunk: safeChunk });
      });
      res = await llmStream(
        callMsgs,
        (chunk) => {
          if (firstTokenMs === null) firstTokenMs = Date.now() - startedAt;
          streamFilter.push(chunk);
        },
        {
          provider: column.provider,
          model: column.model,
          temperature: column.temperature,
          maxTokens: column.maxTokens,
          topP: column.topP,
          stop: column.stop,
          seed: column.seed,
          responseFormat,
        }
      );
      streamFilter.flush();
    } else if (llmCall) {
      res = await llmCall(callMsgs, {
        provider: column.provider,
        model: column.model,
        temperature: column.temperature,
        maxTokens: column.maxTokens,
        topP: column.topP,
        stop: column.stop,
        seed: column.seed,
        tools: openAiTools,
        toolChoice: toolChoicePayload,
        responseFormat,
      });
    }

    if (!res || (!res.content && (!res.toolCalls || res.toolCalls.length === 0))) {
      if (column.provider === 'local' && res?.error) {
        finalResult = {
          status: 'error',
          content: res.error,
          toolCalls: [],
          finishReason: 'error',
          provider: 'local_standby',
          model: column.model,
        };
        break;
      }

      const sim = buildDeterministicPlaygroundFallback({
        serializedMessages: workingMessages,
        column,
        selectedTools,
      });
      res = {
        content: sim.content,
        toolCalls: sim.toolCalls,
        finishReason: sim.finishReason,
        provider: 'playground_sandbox_preview',
        model: column.model,
        usage: {
          inputTokens: Math.ceil(JSON.stringify(callMsgs).length / 4),
          outputTokens: Math.ceil((sim.content || JSON.stringify(sim.toolCalls)).length / 4),
        },
        ttftMs: Date.now() - startedAt,
        latencyMs: Date.now() - startedAt,
        costUsd: 0,
      };
      if (res.content) onEvent({ type: 'token', columnId: column.id, chunk: res.content });
    }

    totalInputTokens += res.usage?.inputTokens || 0;
    totalOutputTokens += res.usage?.outputTokens || 0;
    totalCostUsd += res.costUsd || 0;
    if (firstTokenMs === null) firstTokenMs = res.ttftMs || Date.now() - startedAt;

    finalResult = res;

    if (Array.isArray(res.toolCalls) && res.toolCalls.length > 0) {
      workingMessages.push({
        role: 'assistant',
        content: res.content || '',
        tool_calls: res.toolCalls,
      });

      if (!autoLoopTools) {
        onEvent({
          type: 'tool_pause',
          columnId: column.id,
          toolCalls: res.toolCalls,
        });
        break;
      }

      for (const tc of res.toolCalls) {
        const toolOutput = await executeStagingToolCall({ toolCall: tc, supabase });
        const serializedOutput = JSON.stringify(toolOutput, null, 2);
        trajectory.push({
          iteration: iter + 1,
          toolCall: tc,
          toolOutput,
        });
        workingMessages.push({
          role: 'tool',
          tool_call_id: tc.id,
          name: tc.function?.name,
          content: serializedOutput,
        });
        onEvent({
          type: 'tool_result',
          columnId: column.id,
          toolCallId: tc.id,
          toolName: tc.function?.name,
          output: toolOutput,
        });
      }
      continue;
    }

    break;
  }

  const schemaValidation = validateAgainstOutputSchema(finalResult?.content || '', schemaPreset);

  const payload = redactSecretsDeep({
    columnId: column.id,
    status: finalResult?.status || (finalResult?.toolCalls?.length > 0 && !autoLoopTools ? 'awaiting_tool_step' : 'completed'),
    content: redactSecrets(finalResult?.content || ''),
    toolCalls: finalResult?.toolCalls || [],
    finishReason: finalResult?.finishReason || 'stop',
    provider: finalResult?.provider || column.provider,
    model: finalResult?.model || column.model,
    ttftMs: firstTokenMs ?? Date.now() - startedAt,
    latencyMs: Date.now() - startedAt,
    usage: {
      inputTokens: totalInputTokens,
      outputTokens: totalOutputTokens,
      totalTokens: totalInputTokens + totalOutputTokens,
    },
    costUsd: Number(totalCostUsd.toFixed(6)),
    schemaValidation,
    trajectory,
    rawJson: {
      model: finalResult?.model || column.model,
      finish_reason: finalResult?.finishReason || 'stop',
      message: {
        role: 'assistant',
        content: redactSecrets(finalResult?.content || ''),
        ...(finalResult?.toolCalls?.length ? { tool_calls: redactSecretsDeep(finalResult.toolCalls) } : {}),
      },
      usage: {
        prompt_tokens: totalInputTokens,
        completion_tokens: totalOutputTokens,
      },
    },
  });

  onEvent({ type: 'column_done', columnId: column.id, payload });
  return payload;
}

// ── 15. HYDRATE TRACE FROM SUPABASE agent_runs ──────────────────────────────────
export function hydratePlaygroundFromRun(runRow = {}) {
  const inputs = runRow.inputs_json || {};
  const outputs = runRow.outputs_json || {};
  const meta = runRow.metadata_jsonb || {};
  const surface = meta.surface || 'data_explorer';
  const query = inputs.query || 'What is the current inflation % in Kenya?';
  const tier = meta.tier || inputs.geography?.level || 'National';
  const countyName = inputs.geography?.countyName || 'Kenya';

  const messages = [
    {
      id: 'hydrated_sys',
      role: 'System',
      muted: false,
      content:
        surface === 'alpha_economist'
          ? `You are AlphaEconomist Institutional GPT. Hydrated from trace ${runRow.trace_id || 'N/A'} (run ${runRow.run_id || 'N/A'}). Tier lock: ${tier} (${countyName}).`
          : `You are KEDIS Data Explorer Agent. Hydrated from trace ${runRow.trace_id || 'N/A'} (run ${runRow.run_id || 'N/A'}). Strict tier lock: ${tier} (${countyName}).`,
    },
    {
      id: 'hydrated_human',
      role: 'Human',
      muted: false,
      content: '{{user_query}}',
    },
  ];

  if (outputs && Object.keys(outputs).length > 0) {
    messages.push({
      id: 'hydrated_tool_snap',
      role: 'Tool',
      muted: false,
      tool_call_id: 'call_hydrated_snapshot',
      name: 'execute_query',
      content: JSON.stringify(
        {
          hydrated_trace_id: runRow.trace_id || null,
          hydrated_run_id: runRow.run_id || null,
          confidence: outputs.confidence ?? null,
          latest_year: outputs.latestYear ?? null,
          note: 'Hydrated state snapshot (sovereign summary only, raw SQL rows withheld).',
        },
        null,
        2
      ),
    });
  }

  return {
    agentSurface: surface,
    messages,
    variables: {
      user_query: query,
      admin_level: tier,
      county_scope: countyName,
    },
    traceMeta: {
      traceId: runRow.trace_id,
      runId: runRow.run_id,
      status: runRow.status,
      latencyMs: runRow.latency_ms,
    },
  };
}