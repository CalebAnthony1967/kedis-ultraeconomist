/**
 * ============================================================================
 * KEDIS Sovereign Agent — Unified Frontier Execution Engine
 * ============================================================================
 * Shared by BOTH Data Explorer Agent (/staff/explorer) and AlphaEconomist
 * Copilot (/staff). Includes:
 *   - Working memory & multi-turn context continuity
 *   - Strict KEDIS DB + KIPPRA Repository grounding (zero general web search)
 *   - Polite out-of-scope / missing-data guidance with official resource links
 *   - Analytical Sandbox (PDF, Word, Excel, CSV, TXT stats/econometrics/spatial)
 *   - KIPPRA Institutional Guidelines & Artifact / Policy Brief generation
 *   - Timeout-protected LLM invocation with graceful deterministic fallback
 * ============================================================================
 */

import {
  screenPromptSecurity,
  compileQueryPlan,
  extractDeterministicPlan,
  extractWorkingMemory,
  ROUTE_TYPES,
  EXECUTION_MODES,
  DEFAULT_GUIDANCE_LINKS,
} from './queryCompiler.js';
import {
  normalizeConversationGraph,
  pauseForClarification,
  resolvePendingClarification,
  appendTurnNode,
  extractCountiesFromText,
  getActiveNode,
  TRANSITION_TYPES,
  NODE_STATUS,
} from '../agent/conversationState.js';
import {
  retrieveGroundedEvidence,
  retrieveKippraPolicyEvidence,
  retrieveKippraGuidelines,
  loadSovereignReferenceData,
} from './retriever.js';
import {
  EPISTEMIC_PLANNER_SYSTEM_PROMPT,
  DATA_EXPLORER_SYSTEM_PROMPT,
  ALPHAECONOMIST_SYSTEM_PROMPT,
} from './systemPrompts.js';
import { normalizeAndDeduplicate } from './normalizer.js';
import { computeAnalyticsSummary, buildChartSpec } from './mathEngine.js';
import {
  auditEvidence,
  auditResponseText,
  verifySemanticAlignment,
  computeGovernanceActionHash,
} from './criticGate.js';
import { analyzeSandboxFiles } from './sandboxEngine.js';
import { runSyncSecurityGates } from './evaluatorSuite.js';
import { createStreamingSecretFilter, redactSecrets, redactSecretsDeep } from './secretGuard.js';
import {
  buildGroundedSystemPrompt,
  buildGroundedUserPrompt,
  buildPolicyRagPrompts,
  buildPolicyRagDeterministicBrief,
  buildOutOfScopeResourceGuidance,
  buildCaveatBox,
  buildGeneralKnowledgePrompts,
  buildGeneralKnowledgeFallback,
  buildSandboxPrompts,
  buildSandboxDeterministicBrief,
  buildGreetingResponse,
  buildMethodologyResponse,
  buildCatalogResponse,
  buildNoMatchResponse,
  buildDeterministicBrief,
  buildArtifactBrief,
} from './synthesizer.js';

async function withTimeout(promise, ms, label = 'Operation') {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    clearTimeout(timer);
  }
}

function isPolicyBriefOrReportRequest(query = '', plan = {}) {
  if (plan?.intent === 'artifact_generation' || plan?.artifactRequest?.onePage) return true;
  return /\b(policy\s*brief|working\s*paper|discussion\s*paper|kippra\s*(format|template|guideline|standard|style)|formal\s*report|cabinet\s*memo)\b/i.test(
    String(query || '')
  );
}

function formatGuidelinesContext(guidelines = []) {
  if (!Array.isArray(guidelines) || guidelines.length === 0) return '';
  const blocks = guidelines.slice(0, 4).map((g, i) => {
    const title = g.title || g.section_heading || `KIPPRA Guideline ${i + 1}`;
    const body = String(g.chunk_text || g.content || '').slice(0, 700);
    return `[Guideline ${i + 1}: ${title}] ${body}`;
  });
  return `\n\nKIPPRA INSTITUTIONAL FORMATTING & QUALITY GUIDELINES (MUST FOLLOW):\n${blocks.join('\n')}`;
}

function buildHandoffAction(surface = 'alpha_economist', plan = {}) {
  if (surface === 'data_explorer') {
    return {
      sourceSurface: 'data_explorer',
      targetSurface: 'alpha_economist',
      label: 'Draft Policy Brief from Chart',
      query: `Draft a policy brief synthesizing verified findings on ${plan.topicConcepts?.join(' ') || plan.rawQuery || 'these indicators'} aligned with Vision 2030 and MTP IV.`,
    };
  }
  return {
    sourceSurface: 'alpha_economist',
    targetSurface: 'data_explorer',
    label: 'Analyze Deeper in Data Explorer',
    query: plan.rewrittenQuery || plan.rawQuery || 'Explore verified KEDIS indicators',
  };
}

async function persistTelemetry({ supabase, surface, plan, audit, latencyMs, ttftMs, status, threadId = null }) {
  if (!supabase) return null;
  try {
    const traceId = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
    let activeThreadId = threadId;

    if (!activeThreadId) {
      const { data: thrData, error: thrErr } = await supabase
        .from('agent_threads')
        .insert({
          surface: surface === 'data_explorer' ? 'data_explorer' : 'alpha_economist',
          metadata_jsonb: { geography: plan.geography?.countyName || 'Kenya', intent: plan.intent, routeTaken: plan.routeTaken },
        })
        .select('thread_id')
        .single();
      if (thrErr) return null;
      activeThreadId = thrData?.thread_id || null;
    }

    if (activeThreadId) {
      const { data: runData } = await supabase
        .from('agent_runs')
        .insert({
          thread_id: activeThreadId,
          trace_id: traceId,
          depth: 0,
          run_type: 'chain',
          status,
          ttft_ms: Math.round(ttftMs || 0),
          latency_ms: Math.round(latencyMs || 0),
          inputs_json: { query: plan.rawQuery, rewrittenQuery: plan.rewrittenQuery, routeTaken: plan.routeTaken, intent: plan.intent, geography: plan.geography },
          outputs_json: { confidence: audit?.confidence ?? null, showGroundingBadge: audit?.showGroundingBadge ?? true, latestYear: audit?.latestYear || null },
          metadata_jsonb: { surface, tier: plan.geography?.level || 'National', routeTaken: plan.routeTaken },
        })
        .select('run_id')
        .single();

      if (runData?.run_id) {
        const syncGate = runSyncSecurityGates({ input: plan.rawQuery, output: audit?.finalAnswer || '' });
        const scores = [
          {
            run_id: runData.run_id,
            trace_id: traceId,
            pillar_name: 'tier_isolation',
            score: audit?.geographyIntegrity ? 1.0 : 0.0,
            evaluator_type: 'deterministic_code',
            passed: Boolean(audit?.geographyIntegrity),
          },
          {
            run_id: runData.run_id,
            trace_id: traceId,
            pillar_name: 'pii_leakage',
            score: syncGate.piiLeakage.score,
            evaluator_type: 'security_gate',
            passed: syncGate.piiLeakage.passed,
          },
          {
            run_id: runData.run_id,
            trace_id: traceId,
            pillar_name: 'prompt_injection',
            score: syncGate.promptInjection.score,
            evaluator_type: 'security_gate',
            passed: syncGate.promptInjection.passed,
          },
        ];
        if (audit?.confidence !== null && audit?.confidence !== undefined) {
          scores.push({
            run_id: runData.run_id,
            trace_id: traceId,
            pillar_name: 'grounded_confidence',
            score: Number(audit.confidence),
            evaluator_type: 'deterministic_code',
            passed: Number(audit.confidence) >= 0.5,
          });
        }
        await supabase.from('evaluator_scores').insert(scores);
      }
    }
    return activeThreadId;
  } catch {
    return null;
  }
}

function buildSuggestedFollowUps(plan, cleanRecords = [], catalogItems = []) {
  const suggestions = [];
  const geo = plan.geography?.countyName || 'Kenya';
  const isSw = plan.language === 'sw';

  if (plan.intent === 'methodology_explain') {
    if (plan.lockedIndicatorNames?.[0]) {
      suggestions.push(`Show trend for "${plan.lockedIndicatorNames[0]}" in ${geo}`);
    }
    suggestions.push(`Generate PDF report for the above`);
    suggestions.push(`Analyze Deeper in Data Explorer`);
  } else if (plan.routeTaken === ROUTE_TYPES.POLICY_RAG) {
    suggestions.push(isSw ? `Linganisha na takwimu za KEDIS` : `Cross-check with verified KEDIS empirical indicators`);
    suggestions.push(isSw ? `Andaa Muhtasari wa Kisera (PDF)` : `Draft a 1-Page Executive Policy Brief (PDF)`);
    suggestions.push(`Analyze Deeper in Data Explorer`);
  } else if ((plan.intent === 'catalog_list' || plan.intent === 'catalog_refine') && catalogItems.length > 0) {
    suggestions.push(`Show trend for "${catalogItems[0].name}" in ${geo}`);
    if (catalogItems.length > 35) {
      suggestions.push(`Show all ${catalogItems.length} indicators in ${geo}`);
    }
    suggestions.push(`Generate PDF report for the above`);
  } else if (plan.intent === 'sandbox_analysis') {
    suggestions.push(`Run OLS regression and statistical summary on the uploaded file`);
    suggestions.push(`Generate a one-page policy brief in PDF`);
    suggestions.push(`Export sandbox results to Excel`);
  } else if (plan.intent === 'general_knowledge' || plan.routeTaken === ROUTE_TYPES.LIVE_WEB_FACT) {
    if (isSw) {
      suggestions.push(`Kiwango cha sasa cha mfumuko wa bei (CPI) nchini Kenya ni kipi?`);
      suggestions.push(`Ni viashiria gani vinapatikana katika Kaunti ya Mombasa?`);
    } else {
      suggestions.push(`What is the latest national inflation rate (CPI) in Kenya?`);
      suggestions.push(`Search KIPPRA policy briefs on fiscal sustainability`);
      suggestions.push(`What indicators are available in Mombasa?`);
    }
  } else if (cleanRecords.length > 0) {
    const first = cleanRecords[0];
    if (plan.intent === 'point_value' && first?.name) {
      suggestions.push(`Show historical trend and chart for "${first.name}"`);
    }
    suggestions.push(`Generate a one-page policy brief in PDF`);
    suggestions.push(`Export the above to Excel`);
  } else if (isSw) {
    suggestions.push(`Ni viashiria gani vinapatikana katika Kaunti ya Mombasa?`);
    suggestions.push(`Kiwango cha sasa cha mfumuko wa bei (CPI) nchini Kenya ni kipi?`);
  } else {
    suggestions.push(`What indicators are available in Mombasa?`);
    suggestions.push(`What is the latest national inflation rate (CPI) in Kenya?`);
  }

  return suggestions.slice(0, 3);
}

async function runResilientLLM({ messages, llmStream, llmCall, onEvent, onFirstToken, maxTokens = 1100, temperature = 0.25 }) {
  if (llmStream) {
    try {
      const streamFilter = createStreamingSecretFilter((safeChunk) => {
        onEvent?.({ type: 'token', chunk: safeChunk });
      });
      const streamed = await withTimeout(
        llmStream(
          messages,
          (chunk) => {
            onFirstToken?.();
            streamFilter.push(chunk);
          },
          { temperature, maxTokens }
        ),
        28000,
        'LLM Stream'
      );
      streamFilter.flush();
      if (streamed?.content) {
        return { content: redactSecrets(streamed.content), provider: streamed.provider || 'llm', error: null };
      }
    } catch (err) {
      if (!llmCall) return { content: null, provider: null, error: redactSecrets(err.message) };
    }
  }

  if (llmCall) {
    try {
      const res = await withTimeout(
        llmCall(messages, { temperature, maxTokens }),
        24000,
        'LLM Synthesis'
      );
      if (res?.content) {
        onFirstToken?.();
        return { content: redactSecrets(res.content), provider: res.provider || 'llm', error: null };
      }
      return { content: null, provider: null, error: redactSecrets(res?.error || 'Empty LLM response') };
    } catch (err) {
      return { content: null, provider: null, error: redactSecrets(err.message) };
    }
  }

  return { content: null, provider: null, error: 'No LLM provider configured' };
}

export async function runSovereignAgent({
  query,
  history = [],
  surface = 'alpha_economist',
  uiFilters = {},
  language = 'en',
  threadId = null,
  workingMemory: explicitWorkingMemory = null,
  conversationGraph: explicitConversationGraph = null,
  clarificationReply = null,
  activeArtifacts: explicitActiveArtifacts = null,
  sandboxFiles = [],
  gate2Approved = false,
  supabase,
  llmCall = null,
  llmStream = null,
  embedQuery = null,
  onEvent: rawOnEvent = () => {},
}) {
  const startedAt = Date.now();
  let firstTokenAt = null;
  const reasoningTrace = [];
  const extractedMemory = extractWorkingMemory(history);
  const incomingWm = explicitWorkingMemory && typeof explicitWorkingMemory === 'object' ? explicitWorkingMemory : {};
  let graph = normalizeConversationGraph(
    explicitConversationGraph || incomingWm.conversationGraph,
    history,
    incomingWm,
    threadId
  );

  // Resolve active clarification pause if user selected an option or replied directly
  let effectiveQuery = String(query || '').trim();
  let clarificationMeta = null;
  if (graph.pendingClarification) {
    const looksLikeNewIndependentTopic =
      !clarificationReply &&
      effectiveQuery.length > 35 &&
      extractCountiesFromText(effectiveQuery).length > 0 &&
      !/\b(yes|no|that|option|clarify|mean|first|second|third|one|instead)\b/i.test(effectiveQuery);

    if (looksLikeNewIndependentTopic) {
      graph = { ...graph, pendingClarification: null };
    } else {
      const resolved = resolvePendingClarification(graph, effectiveQuery, clarificationReply);
      graph = resolved.graph;
      if (resolved.resolvedQuery) {
        effectiveQuery = resolved.resolvedQuery;
      }
      clarificationMeta = resolved.clarificationMetadata;
    }
  }

  const workingMemory = {
    ...extractedMemory,
    ...incomingWm,
    county_name: incomingWm.county_name || incomingWm.countyName || extractedMemory.lastGeography?.countyName || null,
    entity_level: incomingWm.entity_level || incomingWm.entityLevel || extractedMemory.lastGeography?.level || null,
    dataset_scope: incomingWm.dataset_scope || incomingWm.datasetScope || extractedMemory.lastGeography?.datasetScope || null,
    active_indicator_ids: Array.isArray(incomingWm.active_indicator_ids) ? incomingWm.active_indicator_ids : [],
    active_artifacts: Array.isArray(explicitActiveArtifacts)
      ? explicitActiveArtifacts
      : Array.isArray(incomingWm.active_artifacts)
      ? incomingWm.active_artifacts
      : [],
    citations: Array.isArray(incomingWm.citations) && incomingWm.citations.length > 0
      ? incomingWm.citations
      : extractedMemory.lastCitations || [],
    lastCitations: Array.isArray(incomingWm.citations) && incomingWm.citations.length > 0
      ? incomingWm.citations
      : extractedMemory.lastCitations || [],
    lastGeography: extractedMemory.lastGeography || (
      incomingWm.county_name || incomingWm.countyName
        ? {
            level: incomingWm.entity_level || 'County',
            datasetScope: incomingWm.dataset_scope || 'county',
            countyName: incomingWm.county_name || incomingWm.countyName,
            counties: [{ name: incomingWm.county_name || incomingWm.countyName, code: null }],
            strict: true,
          }
        : null
    ),
    conversationGraph: graph,
  };
  const mergedHistory =
    workingMemory.prevPlan || workingMemory.county_name || (workingMemory.active_indicator_ids?.length > 0)
      ? [
          ...(Array.isArray(history) ? history : []),
          ...(Array.isArray(history) && history.some((m) => m?.plan || m?.classification)
            ? []
            : workingMemory.lastGeography || (workingMemory.active_indicator_ids?.length > 0)
            ? [
                {
                  role: 'assistant',
                  content: '',
                  plan: {
                    geography: workingMemory.lastGeography,
                    indicatorId:
                      workingMemory.active_indicator_ids?.length === 1
                        ? workingMemory.active_indicator_ids[0]
                        : null,
                  },
                },
              ]
            : []),
        ]
      : history;
  const onEvent = (evt) => rawOnEvent(redactSecretsDeep(evt));

  const emitStep = (rawEvt) => {
    const evt = redactSecretsDeep(rawEvt);
    const existingIdx = reasoningTrace.findIndex((s) => s.stage === evt.stage);
    if (existingIdx >= 0) {
      reasoningTrace[existingIdx] = evt;
    } else {
      reasoningTrace.push(evt);
    }
    onEvent({ type: 'step', ...evt });
  };

  // 1. Pre-Agent Security Screen
  const security = screenPromptSecurity(effectiveQuery);
  if (!security.safe) {
    const errRes = {
      status: 'blocked',
      answer: security.reason,
      plan: { intent: 'blocked', routeTaken: ROUTE_TYPES.CONVERSATIONAL, geography: { level: 'National', countyName: 'Kenya' } },
      routeTaken: ROUTE_TYPES.CONVERSATIONAL,
      traceLabel: 'Security Gate',
      showGroundingBadge: false,
      confidence: null,
      citations: [],
      data: [],
      chart: null,
      analytics: null,
      clarification: null,
      conversationGraph: graph,
      workingMemory,
      reasoningTrace: [{ stage: 'security', label: security.reason, status: 'error' }],
      provider: 'security_gate',
      suggested_questions: [],
    };
    onEvent({ type: 'done', payload: errRes });
    return errRes;
  }

  const referenceData = await loadSovereignReferenceData(supabase).catch(() => ({ counties: [], crosswalk: [] }));

  const enrichedUiFilters = {
    ...uiFilters,
    conversationGraph: graph,
    threadId,
    skipClarification: Boolean(clarificationMeta || uiFilters?.skipClarification),
  };

  // 2. Stage 1: Context-Aware Query Plan & Canonical Execution Plan (Zero open-web search)
  emitStep({ stage: 'plan', label: 'Analyzing intent, conversation graph & KEDIS/KIPPRA route...', status: 'active' });
  let rawPlan;
  try {
    rawPlan = await withTimeout(
      compileQueryPlan({
        query: effectiveQuery,
        history: mergedHistory,
        uiFilters: enrichedUiFilters,
        preferredLang: language,
        sandboxFiles,
        llmCall,
        referenceData,
      }),
      10000,
      'Query planning'
    );
  } catch {
    rawPlan = extractDeterministicPlan(effectiveQuery, mergedHistory, enrichedUiFilters, language, sandboxFiles, referenceData);
  }

  // Apply explicit clarification option constraints if user selected a specific indicator/scope
  if (clarificationMeta?.selectedOption) {
    const opt = clarificationMeta.selectedOption;
    if (opt.indicatorId) rawPlan.indicatorId = opt.indicatorId;
    if (opt.indicatorName) {
      rawPlan.lockedIndicatorNames = [opt.indicatorName];
    }
    if (opt.datasetScope) {
      rawPlan.geography = {
        ...rawPlan.geography,
        datasetScope: opt.datasetScope,
        level: opt.datasetScope === 'national' ? 'National' : rawPlan.geography?.level || 'County',
      };
    }
  }

  // Enforce zero general web search at the plan boundary
  const plan = {
    ...rawPlan,
    transitionType: clarificationMeta ? TRANSITION_TYPES.CLARIFY_RESUME : rawPlan.transitionType,
    useVerifiedWeb: false,
    plannerPolicy: EPISTEMIC_PLANNER_SYSTEM_PROMPT,
  };

  emitStep({
    stage: 'plan',
    label: `Mode=${plan.mode || plan.routeTaken} | Transition=${plan.transitionType} | tier=${plan.geography?.level} (${plan.geography?.countyName || 'All'})${
      plan.topicConcepts?.length ? ` | concepts=[${plan.topicConcepts.join(', ')}]` : ''
    }`,
    status: 'completed',
  });
  onEvent({ type: 'plan', plan });

  // Fetch KIPPRA institutional guidelines proactively when drafting a policy brief / formal report
  const needsGuidelines = isPolicyBriefOrReportRequest(effectiveQuery, plan);
  const guidelinesPromise = needsGuidelines && supabase
    ? retrieveKippraGuidelines({ supabase, query: effectiveQuery, embedQuery, limit: 4 })
    : Promise.resolve([]);

  // Route 1: CONVERSATIONAL_OR_IDENTITY (zero DB/RAG calls; no badge)
  if (plan.routeTaken === ROUTE_TYPES.CONVERSATIONAL || plan.intent === 'off_topic_or_greeting') {
    const answer = buildGreetingResponse(plan);
    const nextGraph = appendTurnNode(graph, {
      userQuery: effectiveQuery,
      rewrittenQuery: plan.rewrittenQuery,
      transitionType: plan.transitionType,
      mode: plan.mode || EXECUTION_MODES.DATA_LOOKUP,
      routeTaken: ROUTE_TYPES.CONVERSATIONAL,
      status: NODE_STATUS.COMPLETED,
      summary: answer.slice(0, 240),
    });
    const payload = {
      status: 'success',
      threadId: threadId || null,
      answer,
      plan,
      transitionType: plan.transitionType,
      conversationGraph: nextGraph,
      workingMemory: { ...workingMemory, conversationGraph: nextGraph },
      routeTaken: ROUTE_TYPES.CONVERSATIONAL,
      traceLabel: plan.traceLabel || 'Reasoning / Identity',
      showGroundingBadge: false,
      confidence: null,
      citations: [],
      data: [],
      chart: null,
      analytics: null,
      clarification: null,
      reasoningTrace,
      provider: 'assistant',
      handoffAction: buildHandoffAction(surface, plan),
      suggested_questions: buildSuggestedFollowUps(plan),
    };
    onEvent({ type: 'done', payload });
    return payload;
  }

  // Gate 2 Governance Interrupt Check for Route to PS or Ward Microdata Export
  if ((plan.wantsRouteToPs || (plan.geography?.level === 'Ward' && plan.artifactRequest)) && !gate2Approved) {
    const operationType = plan.wantsRouteToPs ? 'route_to_ps' : 'ward_microdata_export';
    const sqlPreview = plan.wantsRouteToPs ? 'DISSEMINATION:ROUTE_TO_PS' : 'SELECT * FROM county_indicators WHERE granularity_tier = $1';
    const parameters = { query: plan.rewrittenQuery || plan.rawQuery, tier: plan.geography?.level || 'National' };
    const actionHash = await computeGovernanceActionHash({
      operation: operationType,
      sql: sqlPreview,
      rows: workingMemory.lastRecords?.length || 0,
      params: parameters,
    });
    const pendingApproval = {
      gate: 2,
      gateType: 'gate_2_governance',
      operationType,
      sqlQuery: sqlPreview,
      rowCount: workingMemory.lastRecords?.length || 0,
      parameters,
      actionHash,
      actions: ['Approve', 'Edit Parameters', 'Reject'],
      prompt: `Governance Gate 2: Confirm '${operationType}' before execution (hash ${actionHash.slice(0, 12)}...).`,
    };
    const interruptedPayload = {
      status: 'interrupted',
      threadId,
      answer: pendingApproval.prompt,
      plan,
      routeTaken: plan.routeTaken,
      traceLabel: plan.traceLabel,
      showGroundingBadge: false,
      confidence: null,
      citations: [],
      data: [],
      chart: null,
      analytics: null,
      clarification: null,
      pendingApproval,
      actionHash,
      reasoningTrace,
      provider: 'hitl_gate_2',
      suggested_questions: [],
    };
    onEvent({ type: 'interrupt', pendingApproval });
    onEvent({ type: 'done', payload: interruptedPayload });
    return interruptedPayload;
  }

  // Branch B: Multi-Format Artifact Generation ("generate pdf for the above", "one-page brief", etc.)
  if (plan.intent === 'artifact_generation') {
    const guidelines = await guidelinesPromise;
    emitStep({
      stage: 'artifact',
      label: `Preparing ${String(plan.artifactRequest?.format || 'pdf').toUpperCase()} export package${
        guidelines.length > 0 ? ` with ${guidelines.length} KIPPRA guideline(s)` : ''
      }...`,
      status: 'completed',
    });

    let answer = buildArtifactBrief({ plan, workingMemory });
    if (plan.artifactRequest?.onePage && workingMemory.lastAssistantContent && (llmStream || llmCall)) {
      const guidelinesContext = formatGuidelinesContext(guidelines);
      const llmRes = await runResilientLLM({
        messages: [
          {
            role: 'system',
            content:
              ALPHAECONOMIST_SYSTEM_PROMPT +
              '\n\nCondense the provided evidence and analysis into a crisp One-Page Executive Policy Brief following KIPPRA institutional standards: Executive Summary, Key Empirical Findings (preserve exact numbers, indicator_ids, and KEDIS-SPI citations), and 3 Actionable Policy Recommendations.' +
              guidelinesContext,
          },
          {
            role: 'user',
            content: `Request: "${query}"\n\nPrior Context:\n${workingMemory.lastAssistantContent.slice(0, 4000)}`,
          },
        ],
        llmStream,
        llmCall,
        onEvent,
        onFirstToken: () => {
          if (!firstTokenAt) firstTokenAt = Date.now();
        },
        maxTokens: 900,
      });
      if (llmRes.content) {
        answer = llmRes.content;
      }
    }

    const artifactRequest = {
      ...plan.artifactRequest,
      title: plan.artifactRequest?.onePage ? 'KEDIS Executive Policy Brief' : `KEDIS ${String(plan.artifactRequest?.format || 'pdf').toUpperCase()} Export`,
      sourceContent: plan.artifactRequest?.onePage ? answer : workingMemory.lastAssistantContent || answer,
      rows: workingMemory.lastRecords || [],
      citations: workingMemory.lastCitations || [],
    };

    const artGraph = appendTurnNode(graph, {
      userQuery: effectiveQuery,
      rewrittenQuery: plan.rewrittenQuery,
      transitionType: plan.transitionType,
      mode: plan.mode,
      routeTaken: plan.routeTaken,
      status: NODE_STATUS.COMPLETED,
      artifactRefs: [artifactRequest.title],
      summary: answer.slice(0, 240),
    });

    const payload = {
      status: 'success',
      answer,
      plan,
      transitionType: plan.transitionType,
      conversationGraph: artGraph,
      workingMemory: { ...workingMemory, conversationGraph: artGraph },
      routeTaken: plan.routeTaken,
      traceLabel: plan.traceLabel,
      showGroundingBadge: true,
      confidence: 0.95,
      citations: workingMemory.lastCitations || [],
      data: workingMemory.lastRecords || [],
      chart: null,
      analytics: null,
      clarification: null,
      artifactRequest,
      reasoningTrace,
      provider: 'artifact_generator',
      handoffAction: buildHandoffAction(surface, plan),
      suggested_questions: [],
    };
    onEvent({ type: 'done', payload });
    return payload;
  }

  // Branch C: Analytical Sandbox (Uploaded Word, PDF, Excel, CSV, TXT)
  if (plan.intent === 'sandbox_analysis') {
    emitStep({
      stage: 'sandbox',
      label: `Running deterministic ${plan.sandboxMode === 'econometric_spatial' ? 'statistical, econometric & spatial' : 'document & tabular'} engine on ${sandboxFiles.length} file(s)...`,
      status: 'active',
    });

    const sandboxAnalysis = analyzeSandboxFiles(sandboxFiles, query);
    emitStep({
      stage: 'sandbox',
      label: `Sandbox analysis complete (${sandboxAnalysis.files.map((f) => f.name).join(', ')}).`,
      status: 'completed',
    });

    let answer = buildSandboxDeterministicBrief({ query, plan, sandboxAnalysis });
    let provider = 'sandbox_engine';

    if (llmStream || llmCall) {
      const { systemPrompt, userPrompt } = buildSandboxPrompts({ query, plan, sandboxAnalysis, history });
      const llmRes = await runResilientLLM({
        messages: [
          { role: 'system', content: `${ALPHAECONOMIST_SYSTEM_PROMPT}\n\n${systemPrompt}` },
          { role: 'user', content: userPrompt },
        ],
        llmStream,
        llmCall,
        onEvent,
        onFirstToken: () => {
          if (!firstTokenAt) firstTokenAt = Date.now();
        },
        maxTokens: 1200,
      });
      if (llmRes.content) {
        answer = llmRes.content;
        provider = llmRes.provider || 'sandbox_llm';
      }
    }

    const sampleRows = sandboxAnalysis.files?.[0]?.sampleRows || [];
    const payload = {
      status: 'success',
      answer,
      plan,
      routeTaken: ROUTE_TYPES.EMPIRICAL_SQL,
      traceLabel: 'Sandbox Quantitative Engine',
      showGroundingBadge: true,
      confidence: 0.92,
      citations: [],
      sandbox_files: sandboxAnalysis.files.map((f) => f.name),
      data: sampleRows,
      sandboxAnalysis,
      chart: null,
      analytics: null,
      clarification: null,
      artifactRequest: plan.artifactRequest
        ? {
            ...plan.artifactRequest,
            title: `Sandbox Analysis — ${sandboxAnalysis.files?.[0]?.name || 'Report'}`,
            sourceContent: answer,
            rows: sampleRows,
            citations: [],
          }
        : null,
      reasoningTrace,
      provider,
      handoffAction: buildHandoffAction(surface, plan),
      suggested_questions: buildSuggestedFollowUps(plan),
    };
    onEvent({ type: 'done', payload });
    return payload;
  }

  // Pre-Retrieval Clarification Pause (Clarification-First Guardrail)
  if (plan.mode === EXECUTION_MODES.CLARIFY || plan.ambiguity?.isAmbiguous) {
    const clarificationPayload = {
      reason: plan.ambiguity?.reason || 'ambiguous_intent',
      message:
        plan.ambiguity?.clarificationQuestion ||
        'Could you clarify which indicator, county, or comparison scope you would like me to analyze?',
      options: Array.isArray(plan.ambiguity?.options) ? plan.ambiguity.options : [],
    };
    const pausedGraph = pauseForClarification(graph, {
      originalQuery: effectiveQuery,
      clarificationPrompt: clarificationPayload.message,
      options: clarificationPayload.options,
      reason: clarificationPayload.reason,
      parentNodeId: graph.activeNodeId,
      partialPlan: plan,
    });
    const payload = {
      status: 'needs_clarification',
      threadId: threadId || null,
      answer: clarificationPayload.message,
      plan,
      transitionType: TRANSITION_TYPES.CLARIFY_INTENT,
      routeTaken: plan.routeTaken,
      traceLabel: 'Clarification Pause',
      showGroundingBadge: false,
      useVerifiedWeb: false,
      confidence: 0.6,
      citations: [],
      conversationGraph: pausedGraph,
      workingMemory: { ...workingMemory, conversationGraph: pausedGraph },
      activeArtifacts: workingMemory.active_artifacts || [],
      data: [],
      chart: null,
      analytics: null,
      clarification: clarificationPayload,
      reasoningTrace,
      provider: 'clarification_gate',
      suggested_questions: clarificationPayload.options.map((o) => o.rewrittenQuery || o.label).filter(Boolean),
    };
    emitStep({
      stage: 'clarify',
      label: `Clarification pause (${clarificationPayload.reason}): awaiting user confirmation before querying.`,
      status: 'completed',
    });
    onEvent({ type: 'clarify', clarification: clarificationPayload });
    onEvent({ type: 'done', payload });
    return payload;
  }

  // Route 1b: Methodology Explanation (zero SQL ILIKE on "you", preserves active indicator/county branch)
  if (plan.intent === 'methodology_explain') {
    const activeNode = getActiveNode(graph);
    const answer = buildMethodologyResponse({ plan, workingMemory, activeNode });
    const methGraph = appendTurnNode(graph, {
      userQuery: effectiveQuery,
      rewrittenQuery: plan.rewrittenQuery,
      transitionType: plan.transitionType,
      mode: plan.mode || EXECUTION_MODES.STAT_ANALYSIS,
      routeTaken: plan.routeTaken,
      intent: 'methodology_explain',
      status: NODE_STATUS.COMPLETED,
      datasetScope: activeNode?.datasetScope || plan.geography?.datasetScope || null,
      countyNames: activeNode?.countyNames || (plan.geography?.counties || []).map((c) => c.name).filter(Boolean),
      countyName: activeNode?.countyName || plan.geography?.countyName || null,
      sector: activeNode?.sector || plan.sectorFilter || null,
      indicatorIds: activeNode?.indicatorIds || workingMemory.active_indicator_ids || [],
      indicatorNames: activeNode?.indicatorNames || workingMemory.active_indicator_names || [],
      years: activeNode?.years || workingMemory.active_years || [],
      summary: answer.slice(0, 240),
    });
    const payload = {
      status: 'success',
      threadId: threadId || null,
      answer,
      plan,
      transitionType: plan.transitionType,
      conversationGraph: methGraph,
      workingMemory: { ...workingMemory, conversationGraph: methGraph },
      activeArtifacts: workingMemory.active_artifacts || [],
      routeTaken: plan.routeTaken,
      traceLabel: plan.traceLabel || 'Methodology & Statistical Grounding',
      showGroundingBadge: Boolean(activeNode?.indicatorNames?.length || workingMemory.lastRecords?.length),
      confidence: activeNode?.indicatorNames?.length ? 0.95 : null,
      useVerifiedWeb: false,
      citations: workingMemory.lastCitations || [],
      data: [],
      chart: null,
      analytics: null,
      clarification: null,
      reasoningTrace,
      provider: 'methodology_engine',
      handoffAction: buildHandoffAction(surface, plan),
      suggested_questions: buildSuggestedFollowUps(plan),
    };
    onEvent({ type: 'done', payload });
    return payload;
  }

  // Route 2: ECONOMIC_THEORY / Institutional KB / Out-of-Scope Web Requests (Zero DB & Zero Web Search)
  const isTheoryOrGeneral =
    plan.routeTaken === ROUTE_TYPES.THEORY ||
    plan.routeTaken === ROUTE_TYPES.LIVE_WEB_FACT ||
    plan.routeTaken === ROUTE_TYPES.GENERAL_KNOWLEDGE ||
    plan.intent === 'general_knowledge';

  if (isTheoryOrGeneral) {
    emitStep({
      stage: 'knowledge',
      label: 'Checking KIPPRA institutional reference & boundary rules (general web search disabled)...',
      status: 'in_progress',
    });

    const { kbMatches, systemPrompt, userPrompt } = buildGeneralKnowledgePrompts({
      query,
      plan,
      history,
    });

    const demandsLiveWeb =
      plan.routeTaken === ROUTE_TYPES.LIVE_WEB_FACT ||
      /\b(latest|current|today|live|stock|exchange\s*rate|forex|cbr\s*today|news|weather|web\s*search|google)\b/i.test(query);

    let answer = demandsLiveWeb && kbMatches.length === 0
      ? buildOutOfScopeResourceGuidance({ query, plan })
      : buildGeneralKnowledgeFallback({ query, plan, kbMatches });
    let provider = kbMatches.length > 0 ? 'institutional_kb' : 'out_of_scope_guidance';

    emitStep({
      stage: 'knowledge',
      label: kbMatches.length > 0
        ? `Grounded with ${kbMatches.length} verified KIPPRA/institutional reference(s).`
        : 'Out-of-scope / non-indexed query: polite decline + official portal guidance prepared.',
      status: 'completed',
    });

    if ((kbMatches.length > 0 || !demandsLiveWeb) && (llmStream || llmCall)) {
      const llmRes = await runResilientLLM({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        llmStream,
        llmCall,
        onEvent,
        onFirstToken: () => {
          if (!firstTokenAt) firstTokenAt = Date.now();
        },
        maxTokens: 900,
        temperature: 0.3,
      });
      if (llmRes.content) {
        answer = llmRes.content;
        provider = llmRes.provider || 'llm_general';
      }
    }

    const requiresOutOfScope = provider === 'out_of_scope_guidance';
    const gkGraph = appendTurnNode(graph, {
      userQuery: effectiveQuery,
      rewrittenQuery: plan.rewrittenQuery,
      transitionType: plan.transitionType,
      mode: plan.mode,
      routeTaken: plan.routeTaken || ROUTE_TYPES.GENERAL_KNOWLEDGE,
      status: NODE_STATUS.COMPLETED,
      summary: answer.slice(0, 240),
    });
    const payload = {
      status: 'success',
      threadId: threadId || null,
      answer,
      plan,
      transitionType: plan.transitionType,
      conversationGraph: gkGraph,
      routeTaken: plan.routeTaken || ROUTE_TYPES.GENERAL_KNOWLEDGE,
      traceLabel: plan.traceLabel || 'Institutional KB & Policy Guidance',
      showGroundingBadge: kbMatches.length > 0,
      confidence: kbMatches.length > 0 ? 0.95 : null,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: requiresOutOfScope,
      guidanceLinks: requiresOutOfScope ? DEFAULT_GUIDANCE_LINKS : [],
      citations: [],
      workingMemory: { ...workingMemory, conversationGraph: gkGraph },
      activeArtifacts: workingMemory.active_artifacts || [],
      data: [],
      chart: null,
      analytics: null,
      clarification: null,
      reasoningTrace,
      provider,
      handoffAction: buildHandoffAction(surface, plan),
      suggested_questions: buildSuggestedFollowUps(plan),
    };
    onEvent({ type: 'done', payload });
    return payload;
  }

  // Route 3: POLICY_RAG (KIPPRA Public Policy Repository ONLY — https://repository.kippra.or.ke/)
  if (plan.routeTaken === ROUTE_TYPES.POLICY_RAG) {
    const [rag, guidelines] = await Promise.all([
      retrieveKippraPolicyEvidence({
        supabase,
        plan,
        embedQuery,
        emitStep,
        explorerPrompt: DATA_EXPLORER_SYSTEM_PROMPT,
      }),
      guidelinesPromise,
    ]);
    const audit = auditEvidence({ policyChunks: rag.chunks, retrievalMode: 'policy_rag', plan });

    let answer = buildPolicyRagDeterministicBrief({ query, plan, policyChunks: rag.chunks, citations: rag.citations });
    let provider = rag.usedLiveFallback ? 'kippra_repository_index' : 'kippra_policy_rag';

    if (rag.chunks.length > 0 && (llmStream || llmCall)) {
      const { systemPrompt, userPrompt } = buildPolicyRagPrompts({
        query,
        plan,
        policyChunks: rag.chunks,
        citations: rag.citations,
        history,
      });
      const guidelinesContext = formatGuidelinesContext(guidelines);
      const llmRes = await runResilientLLM({
        messages: [
          { role: 'system', content: systemPrompt + guidelinesContext },
          { role: 'user', content: userPrompt },
        ],
        llmStream,
        llmCall,
        onEvent,
        onFirstToken: () => {
          if (!firstTokenAt) firstTokenAt = Date.now();
        },
        maxTokens: 1000,
        temperature: 0.25,
      });
      if (llmRes.content) {
        answer = llmRes.content;
        provider = llmRes.provider || provider;
      }
    }

    const newThreadId = await persistTelemetry({
      supabase,
      surface,
      plan,
      audit: { ...audit, finalAnswer: answer },
      latencyMs: Date.now() - startedAt,
      ttftMs: firstTokenAt ? firstTokenAt - startedAt : Date.now() - startedAt,
      status: rag.chunks.length > 0 ? 'success' : 'no_match',
      threadId,
    });

    const ragGraph = appendTurnNode(graph, {
      userQuery: effectiveQuery,
      rewrittenQuery: plan.rewrittenQuery,
      transitionType: plan.transitionType,
      mode: plan.mode || EXECUTION_MODES.POLICY_EVIDENCE,
      routeTaken: ROUTE_TYPES.POLICY_RAG,
      status: rag.chunks.length > 0 ? NODE_STATUS.COMPLETED : NODE_STATUS.NO_MATCH,
      summary: answer.slice(0, 240),
    });

    const payload = {
      status: rag.chunks.length > 0 ? 'success' : 'no_match',
      threadId: newThreadId || threadId || null,
      answer,
      plan,
      transitionType: plan.transitionType,
      conversationGraph: ragGraph,
      routeTaken: ROUTE_TYPES.POLICY_RAG,
      traceLabel: plan.traceLabel || 'KIPPRA Policy RAG',
      showGroundingBadge: true,
      useVerifiedWeb: false,
      confidence: audit.confidence,
      citations: rag.citations,
      policyChunks: rag.chunks,
      workingMemory: { ...workingMemory, conversationGraph: ragGraph },
      activeArtifacts: workingMemory.active_artifacts || [],
      data: [],
      chart: null,
      analytics: null,
      clarification: null,
      reasoningTrace,
      provider,
      handoffAction: buildHandoffAction(surface, plan),
      suggested_questions: buildSuggestedFollowUps(plan),
    };
    onEvent({ type: 'done', payload });
    return payload;
  }

  // 3. Stage 2: Guardrailed Empirical Retrieval (+ Parallel KIPPRA Policy RAG when HYBRID_SYNTHESIS)
  const retrievalPlan =
    plan.intent === 'catalog_refine'
      ? { ...plan, intent: 'catalog_list' }
      : plan;

  const isHybrid = plan.routeTaken === ROUTE_TYPES.HYBRID;
  const [evidence, hybridRag, guidelines] = await Promise.all([
    retrieveGroundedEvidence({
      supabase,
      plan: retrievalPlan,
      uiFilters: enrichedUiFilters,
      embedQuery,
      emitStep,
      explorerPrompt: DATA_EXPLORER_SYSTEM_PROMPT,
    }),
    isHybrid
      ? retrieveKippraPolicyEvidence({
          supabase,
          plan,
          embedQuery,
          emitStep,
          explorerPrompt: DATA_EXPLORER_SYSTEM_PROMPT,
        })
      : Promise.resolve({ chunks: [], citations: [], usedLiveFallback: false }),
    guidelinesPromise,
  ]);

  // Clarification Gate (HITL Gate 1 / Post-Retrieval Disambiguation)
  if (evidence.mode === 'clarification') {
    const audit = auditEvidence({ retrievalMode: 'clarification', plan });
    const pausedGraph = pauseForClarification(graph, {
      originalQuery: effectiveQuery,
      clarificationPrompt: evidence.clarification.message,
      options: evidence.clarification.options,
      reason: evidence.clarification.reason || 'post_retrieval_disambiguation',
      candidateIndicators: evidence.candidateIndicators || [],
      parentNodeId: graph.activeNodeId,
      partialPlan: plan,
    });
    const payload = {
      status: 'needs_clarification',
      threadId: threadId || null,
      answer: evidence.clarification.message,
      plan,
      transitionType: TRANSITION_TYPES.CLARIFY_INTENT,
      routeTaken: plan.routeTaken,
      traceLabel: plan.traceLabel,
      showGroundingBadge: true,
      useVerifiedWeb: false,
      confidence: audit.confidence,
      citations: [],
      conversationGraph: pausedGraph,
      workingMemory: { ...workingMemory, conversationGraph: pausedGraph },
      activeArtifacts: workingMemory.active_artifacts || [],
      data: [],
      chart: null,
      analytics: null,
      clarification: evidence.clarification,
      reasoningTrace,
      provider: 'guardrail_gate',
      suggested_questions: evidence.clarification.options.map((o) => o.rewrittenQuery || o.label),
    };
    await persistTelemetry({
      supabase,
      surface,
      plan,
      audit,
      latencyMs: Date.now() - startedAt,
      ttftMs: Date.now() - startedAt,
      status: 'interrupted',
      threadId,
    });
    onEvent({ type: 'clarify', clarification: evidence.clarification });
    onEvent({ type: 'done', payload });
    return payload;
  }

  // Catalog Listing & Refinement
  if (evidence.mode === 'catalog_list') {
    const allItems = evidence.catalogItems || [];
    const availableSectors = [...new Set(allItems.map((i) => i.canonical_sector || i.sector).filter(Boolean))].sort();
    const filteredItems = plan.sectorFilter
      ? allItems.filter((i) => String(i.canonical_sector || i.sector || '').toLowerCase().includes(plan.sectorFilter.toLowerCase()))
      : allItems;

    const filteredTierBreakdown = {};
    const filteredYearsSet = new Set();
    for (const item of filteredItems) {
      const lvl = item.entity_level || plan.geography?.level || 'National';
      filteredTierBreakdown[lvl] = (filteredTierBreakdown[lvl] || 0) + 1;
      if (item.min_year) filteredYearsSet.add(Number(item.min_year));
      if (item.max_year) filteredYearsSet.add(Number(item.max_year));
    }

    const audit = auditEvidence({
      catalogItems: filteredItems,
      retrievalMode: 'catalog_list',
      plan,
    });
    const answer = buildCatalogResponse({
      plan,
      catalogItems: filteredItems,
      tierBreakdown: filteredTierBreakdown,
      availableSectors,
    });

    const catCountyNames = Array.from(
      new Set([
        ...(plan.geography?.counties || []).map((c) => c.name).filter(Boolean),
        ...filteredItems.map((i) => i.county_name).filter((n) => n && n !== 'Kenya'),
      ])
    );
    const catIndicatorIds = filteredItems.map((i) => i.indicator_id).filter(Boolean).slice(0, 60);
    const catIndicatorNames = filteredItems.map((i) => i.name).filter(Boolean).slice(0, 60);
    const catCitations = [...new Set(filteredItems.map((c) => c.sample_spi).filter(Boolean))].slice(0, 12);
    const catYears = Array.from(filteredYearsSet).filter((y) => y >= 1960 && y <= 2035).sort((a, b) => a - b);

    const catGraph = appendTurnNode(graph, {
      userQuery: effectiveQuery,
      rewrittenQuery: plan.rewrittenQuery,
      transitionType: plan.transitionType,
      mode: plan.mode || EXECUTION_MODES.DATA_LOOKUP,
      routeTaken: plan.routeTaken,
      intent: plan.intent,
      status: filteredItems.length === 0 ? NODE_STATUS.NO_MATCH : NODE_STATUS.COMPLETED,
      datasetScope: plan.geography?.datasetScope || null,
      countyNames: catCountyNames,
      countyName: catCountyNames[0] || plan.geography?.countyName || null,
      sector: plan.sectorFilter || availableSectors[0] || null,
      indicatorIds: catIndicatorIds,
      indicatorNames: catIndicatorNames,
      years: catYears,
      tierBreakdown: filteredTierBreakdown,
      summary: answer.slice(0, 320),
    });

    const catalogWorkingMemory =
      filteredItems.length === 0
        ? { ...workingMemory, conversationGraph: catGraph }
        : {
            county_name: plan.geography?.countyName || catCountyNames[0] || workingMemory.county_name || null,
            entity_level: plan.geography?.level || workingMemory.entity_level || null,
            dataset_scope: plan.geography?.datasetScope || workingMemory.dataset_scope || null,
            active_indicator_ids: catIndicatorIds,
            active_indicator_names: catIndicatorNames,
            active_years: catYears,
            active_artifacts: workingMemory.active_artifacts || [],
            citations: catCitations,
            conversationGraph: catGraph,
          };

    const payload = {
      status: filteredItems.length === 0 ? 'no_match' : 'success',
      threadId: threadId || null,
      answer,
      plan,
      transitionType: plan.transitionType,
      conversationGraph: catGraph,
      routeTaken: plan.routeTaken,
      traceLabel: plan.traceLabel,
      showGroundingBadge: true,
      useVerifiedWeb: false,
      confidence: audit.confidence,
      citations: catCitations,
      workingMemory: catalogWorkingMemory,
      activeArtifacts: catalogWorkingMemory.active_artifacts || [],
      data: filteredItems,
      chart: null,
      analytics: null,
      clarification: null,
      reasoningTrace,
      provider: 'catalog_engine',
      handoffAction: buildHandoffAction(surface, plan),
      suggested_questions: buildSuggestedFollowUps(plan, [], filteredItems),
    };
    await persistTelemetry({
      supabase,
      surface,
      plan,
      audit,
      latencyMs: Date.now() - startedAt,
      ttftMs: Date.now() - startedAt,
      status: payload.status,
      threadId,
    });
    onEvent({ type: 'done', payload });
    return payload;
  }

  // Strict Zero-Hallucination Abstention: NEVER silently substitute Policy PDFs for missing Empirical rows
  if (evidence.mode === 'no_match' || evidence.observations.length === 0) {
    emitStep({
      stage: 'empirical_abstention',
      label: 'Zero verified KEDIS empirical rows matched; abstaining transparently without policy substitution.',
      status: 'completed',
    });

    const audit = auditEvidence({ retrievalMode: 'no_match', plan });
    let answer = buildNoMatchResponse(plan);
    if (isHybrid && hybridRag.chunks.length > 0) {
      answer += `\n\n### Related KIPPRA Policy Literature Only (Zero KEDIS Empirical Rows Matched)\n${buildPolicyRagDeterministicBrief({
        query: effectiveQuery,
        plan,
        policyChunks: hybridRag.chunks,
        citations: hybridRag.citations,
      })}`;
    }

    const noMatchGraph = appendTurnNode(graph, {
      userQuery: effectiveQuery,
      rewrittenQuery: plan.rewrittenQuery,
      transitionType: plan.transitionType,
      mode: plan.mode,
      routeTaken: plan.routeTaken,
      status: NODE_STATUS.NO_MATCH,
      datasetScope: plan.geography?.datasetScope || null,
      countyNames: (plan.geography?.counties || []).map((c) => c.name).filter(Boolean),
      sector: plan.sectorFilter || null,
      summary: answer.slice(0, 240),
    });

    const noMatchWorkingMemory = {
      ...workingMemory,
      conversationGraph: noMatchGraph,
    };

    const payload = {
      status: 'no_match',
      threadId: threadId || null,
      answer,
      plan,
      transitionType: plan.transitionType,
      routeTaken: plan.routeTaken,
      traceLabel: plan.traceLabel,
      showGroundingBadge: true,
      confidence: audit.confidence,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: true,
      guidanceLinks: DEFAULT_GUIDANCE_LINKS,
      citations: isHybrid ? hybridRag.citations || [] : [],
      policyChunks: isHybrid ? hybridRag.chunks || [] : [],
      data: [],
      conversationGraph: noMatchGraph,
      workingMemory: noMatchWorkingMemory,
      activeArtifacts: workingMemory.active_artifacts || [],
      chart: null,
      analytics: null,
      clarification: null,
      reasoningTrace,
      provider: 'guardrail_gate',
      handoffAction: buildHandoffAction(surface, plan),
      suggested_questions: buildSuggestedFollowUps(plan),
    };
    onEvent({ type: 'done', payload });
    return payload;
  }

  // 4. Stage 3: Deduplication & Unit/Scale Normalization
  emitStep({ stage: 'normalize', label: 'Deduplicating batches & auditing unit scales...', status: 'active' });
  const normResult = normalizeAndDeduplicate(evidence.observations, plan);
  const cleanRecords = normResult.cleanRecords;
  emitStep({
    stage: 'normalize',
    label: `Cleaned to ${cleanRecords.length} verified observation(s) (removed ${normResult.removedDuplicates} duplicate(s), ${normResult.scaleAnomaliesRemoved} scale artifact(s)).`,
    status: 'completed',
  });

  // 5. Stage 4: Deterministic Analytics & Chart Spec (Strictly gated by allowedComputations)
  const analytics = computeAnalyticsSummary(cleanRecords, plan);
  const chart = buildChartSpec(cleanRecords, plan);

  // 6. Stage 5: Critic Evidence & Semantic Alignment Audit
  const audit = auditEvidence({
    cleanRecords,
    policyChunks: hybridRag.chunks,
    retrievalMode: 'observations',
    plan,
    normMeta: normResult,
  });
  const semanticAudit = verifySemanticAlignment({
    query: effectiveQuery,
    plan,
    cleanRecords,
    analytics,
    policyChunks: hybridRag.chunks,
    retrievalMode: 'observations',
  });
  if (!semanticAudit.passed) {
    if (semanticAudit.issues.includes('unrequested_econometric_computation')) {
      analytics.econometric = null;
    }
    if (semanticAudit.issues.includes('non_additive_sum_violation') && analytics.spatial) {
      analytics.spatial.totalSumAcrossUnits = null;
      analytics.spatial.summableAcrossUnits = false;
    }
    if (semanticAudit.correctionAction === 'clarify' && !enrichedUiFilters.skipClarification) {
      const clarMsg = semanticAudit.clarificationPrompt;
      const clarOpts = evidence.candidateIndicators?.slice(0, 3).map((c, idx) => ({
        id: `sem_${idx}`,
        label: c.name,
        indicatorName: c.name,
        rewrittenQuery: `${effectiveQuery} [Clarified indicator: ${c.name}]`,
      })) || [];
      const pausedGraph = pauseForClarification(graph, {
        originalQuery: effectiveQuery,
        clarificationPrompt: clarMsg,
        options: clarOpts,
        reason: 'semantic_alignment_clarify',
        parentNodeId: graph.activeNodeId,
        partialPlan: plan,
      });
      const clarPayload = {
        status: 'needs_clarification',
        threadId: threadId || null,
        answer: clarMsg,
        plan,
        transitionType: TRANSITION_TYPES.CLARIFY_INTENT,
        routeTaken: plan.routeTaken,
        traceLabel: 'Semantic Alignment Critic',
        showGroundingBadge: true,
        useVerifiedWeb: false,
        confidence: audit.confidence,
        citations: [],
        conversationGraph: pausedGraph,
        workingMemory: { ...workingMemory, conversationGraph: pausedGraph },
        activeArtifacts: workingMemory.active_artifacts || [],
        data: [],
        chart: null,
        analytics: null,
        clarification: { reason: 'semantic_alignment_clarify', message: clarMsg, options: clarOpts },
        reasoningTrace,
        provider: 'semantic_critic_gate',
        suggested_questions: clarOpts.map((o) => o.rewrittenQuery),
      };
      onEvent({ type: 'clarify', clarification: clarPayload.clarification });
      onEvent({ type: 'done', payload: clarPayload });
      return clarPayload;
    }
  }

  const caveatBox = buildCaveatBox({ cleanRecords, normMeta: normResult, audit });
  emitStep({
    stage: 'critic',
    label: `Critic Gate: confidence=${Math.round((audit.confidence ?? 0) * 100)}% | tier_integrity=${audit.geographyIntegrity ? 'PASS' : 'WARN'} | semantic=${semanticAudit.passed ? 'PASS' : 'CORRECTED'}${
      audit.staleYearCaveat ? ` | latest_year=${audit.latestYear}` : ''
    }`,
    status: 'completed',
  });

  // 7. Stage 6: Resilient LLM Synthesis with Automatic Deterministic Fallback
  let rawAnswer = null;
  let provider = 'deterministic_brief';
  let messages = [];

  if (llmStream || llmCall) {
    const guidelinesContext = formatGuidelinesContext(guidelines);
    messages = [
      { role: 'system', content: buildGroundedSystemPrompt({ plan, surface, audit }) + guidelinesContext },
      {
        role: 'user',
        content: buildGroundedUserPrompt({
          plan,
          cleanRecords,
          analytics,
          audit,
          history,
          policyChunks: hybridRag.chunks,
          policyCitations: hybridRag.citations,
        }),
      },
    ];
    const llmRes = await runResilientLLM({
      messages,
      llmStream,
      llmCall,
      onEvent,
      onFirstToken: () => {
        if (!firstTokenAt) firstTokenAt = Date.now();
      },
      maxTokens: 1100,
      temperature: 0.25,
    });
    if (llmRes.content) {
      rawAnswer = llmRes.content;
      provider = llmRes.provider || 'llm';
    }
  }

  let finalAnswer = '';
  let postAudit = {
    groundingScore: 1.0,
    unverifiedNumbers: [],
    verifiedCitations: [...new Set(cleanRecords.map((r) => r.spi).filter(Boolean))],
  };

  if (rawAnswer) {
    let checked = auditResponseText(rawAnswer, cleanRecords, analytics, plan);
    if (checked.unverifiedNumbers.length > 0 && (llmStream || llmCall)) {
      const repairMessages = [
        ...messages,
        { role: 'assistant', content: rawAnswer },
        { role: 'user', content: `CRITICAL CORRECTION REQUIRED: The previous answer contained unverified numbers not present in the verified evidence table: ${checked.unverifiedNumbers.join(', ')}. Revise the text to remove or correct all unverified numbers to ensure strict factual grounding.` },
      ];
      const repairRes = await runResilientLLM({
        messages: repairMessages,
        llmStream,
        llmCall,
        onEvent: () => {},
        maxTokens: 1100,
        temperature: 0.1,
      });
      if (repairRes.content) {
        rawAnswer = repairRes.content;
        checked = auditResponseText(rawAnswer, cleanRecords, analytics, plan);
      }
    }

    if (checked.unverifiedNumbers.length > 2) {
      finalAnswer = buildDeterministicBrief({ plan, cleanRecords, analytics, audit });
      finalAnswer += `\n\n*(Note: Narrative response was withheld due to unverified quantitative claims not matching the KEDIS sovereign database records.)*`;
      postAudit = checked;
    } else {
      finalAnswer = checked.verifiedAnswer;
      postAudit = checked;
    }
  } else {
    finalAnswer = buildDeterministicBrief({
      plan,
      cleanRecords,
      analytics,
      audit,
    });
    if (hybridRag.chunks.length > 0) {
      finalAnswer += `\n\n### Policy Alignment (KIPPRA Public Policy Repository)\n${buildPolicyRagDeterministicBrief({
        query,
        plan,
        policyChunks: hybridRag.chunks,
        citations: hybridRag.citations,
      })}`;
    }
  }

  if (caveatBox && !finalAnswer.includes('Data Quality & Caveat')) {
    finalAnswer += `\n\n> **Data Quality & Caveat Box:** ${caveatBox}`;
  }

  finalAnswer = redactSecrets(finalAnswer);

  const postSyncGate = runSyncSecurityGates({ input: plan.rawQuery, output: finalAnswer });
  if (!postSyncGate.piiLeakage.passed) {
    finalAnswer = 'Output redacted by KEDIS Sovereign PII & Secret Guard: personal identifiers or credentials are not permitted in research responses.';
  }

  const verifiedCitations = [...new Set([...postAudit.verifiedCitations.slice(0, 12), ...(hybridRag.citations || [])])];
  const newThreadId = await persistTelemetry({
    supabase,
    surface,
    plan,
    audit: { ...audit, finalAnswer },
    latencyMs: Date.now() - startedAt,
    ttftMs: firstTokenAt ? firstTokenAt - startedAt : Date.now() - startedAt,
    status: 'success',
    threadId,
  });

  const resolvedCountyNames = Array.from(
    new Set([
      ...(plan.geography?.counties || []).map((c) => c.name).filter(Boolean),
      ...cleanRecords.map((r) => r.county_name).filter(Boolean),
    ])
  );
  const resolvedIndicatorIds = Array.from(
    new Set(cleanRecords.map((r) => r.indicator_id || r.indicator_code || r.id).filter(Boolean))
  ).slice(0, 20);
  const resolvedIndicatorNames = Array.from(
    new Set(cleanRecords.map((r) => r.name).filter(Boolean))
  ).slice(0, 20);
  const resolvedYears = Array.from(
    new Set(cleanRecords.map((r) => Number(r.year)).filter((y) => y >= 1960 && y <= 2035))
  ).sort((a, b) => a - b);

  const nextGraph = appendTurnNode(graph, {
    userQuery: effectiveQuery,
    rewrittenQuery: plan.rewrittenQuery,
    transitionType: plan.transitionType,
    mode: plan.mode,
    routeTaken: plan.routeTaken,
    intent: plan.intent,
    status: NODE_STATUS.COMPLETED,
    datasetScope: plan.geography?.datasetScope || null,
    countyNames: resolvedCountyNames,
    countyName: resolvedCountyNames[0] || plan.geography?.countyName || null,
    sector: plan.sectorFilter || cleanRecords[0]?.canonical_sector || cleanRecords[0]?.sector || null,
    indicatorIds: resolvedIndicatorIds,
    indicatorNames: resolvedIndicatorNames,
    years: resolvedYears,
    allowedComputations: plan.allowedComputations || [],
    summary: finalAnswer.slice(0, 320),
  });

  const finalWorkingMemory = {
    county_name: plan.geography?.countyName || resolvedCountyNames[0] || workingMemory.county_name || null,
    entity_level: plan.geography?.level || workingMemory.entity_level || null,
    dataset_scope: plan.geography?.datasetScope || workingMemory.dataset_scope || null,
    sector: plan.sectorFilter || cleanRecords[0]?.canonical_sector || cleanRecords[0]?.sector || workingMemory.sector || null,
    active_indicator_ids:
      plan.transitionType === TRANSITION_TYPES.BRANCH_NEW_TOPIC
        ? resolvedIndicatorIds
        : [...new Set([...(workingMemory.active_indicator_ids || []), ...resolvedIndicatorIds])].slice(0, 20),
    active_indicator_names: resolvedIndicatorNames,
    active_years: resolvedYears,
    active_artifacts: workingMemory.active_artifacts || [],
    citations: verifiedCitations,
    conversationGraph: nextGraph,
  };

  const payload = {
    status: 'success',
    threadId: newThreadId || threadId,
    answer: finalAnswer,
    plan,
    transitionType: plan.transitionType,
    conversationGraph: nextGraph,
    routeTaken: plan.routeTaken,
    traceLabel: plan.traceLabel,
    showGroundingBadge: audit.showGroundingBadge,
    confidence: audit.confidence,
    staleYearCaveat: audit.staleYearCaveat,
    caveatBox,
    groundingScore: postAudit.groundingScore,
    citations: verifiedCitations,
    spi_citations: postAudit.verifiedCitations.slice(0, 12),
    workingMemory: finalWorkingMemory,
    activeArtifacts: finalWorkingMemory.active_artifacts,
    policyChunks: hybridRag.chunks,
    data: cleanRecords.slice(0, 250),
    retrieved_indicators: cleanRecords.slice(0, 15).map((r) => ({
      id: r.id,
      indicator_id: r.indicator_id || null,
      name: r.name,
      year: r.year,
      value: r.numericValue ?? r.value,
      unit: r.unit_canonical || r.unit,
      aggregation_rule: r.aggregation_rule || null,
      granularity_tier: r.granularity_tier || null,
      source_mcda: r.source_mcda,
      entity_level: r.entity_level,
      county_name: r.county_name,
      spi: r.spi,
    })),
    chart,
    analytics: analytics.seriesSummaries,
    spatial_analytics: analytics.spatial || null,
    econometric_analytics: analytics.econometric || null,
    probability_score: analytics.probability,
    clarification: null,
    reasoningTrace,
    provider,
    handoffAction: buildHandoffAction(surface, plan),
    suggested_questions: buildSuggestedFollowUps(plan, cleanRecords),
  };

  onEvent({ type: 'done', payload });
  return payload;
}