/**
 * ============================================================================
 * KEDIS Alpha Economist Agent — Multi-Step Tool-Calling Execution Loop (/shared/agent/loop.js)
 * ============================================================================
 * Implements the iterative tool-calling agent loop:
 *   1. Sends role-specialized system prompts (Data Explorer + AlphaEconomist),
 *      history, working memory, and scoped agent tool schemas (zero open-web search).
 *   2. Executes model tool_calls iteratively (up to 6 steps / 45s budget).
 *   3. Appends tool results and streams reasoning step events to the UI.
 * ============================================================================
 */

import { AGENT_TOOL_SCHEMAS, executeAgentTool } from './tools.js';
import {
  DATA_EXPLORER_SYSTEM_PROMPT,
  ALPHAECONOMIST_SYSTEM_PROMPT,
} from '../sovereign/systemPrompts.js';
import { redactSecrets, redactSecretsDeep } from '../sovereign/secretGuard.js';

export async function runAgentLoop({
  query,
  history = [],
  surface = 'alpha_economist',
  supabase,
  uiFilters = {},
  referenceData = null,
  explorerPrompt = DATA_EXPLORER_SYSTEM_PROMPT,
  economistPrompt = ALPHAECONOMIST_SYSTEM_PROMPT,
  llmCall,
  embedQuery = null,
  seedObservations = [],
  seedPolicyChunks = [],
  seedCitations = [],
  workingMemory = {},
  plan = null,
  allowedComputations = null,
  maxSteps = 6,
  onEvent = () => {},
}) {
  const startedAt = Date.now();
  const timeoutMs = 45000;
  const loopTrace = [];

  const emitStep = (stage, label, status = 'completed') => {
    const safeLabel = redactSecrets(String(label || ''));
    loopTrace.push({ stage, label: safeLabel, status, ts: Date.now() });
    onEvent({
      type: 'step',
      stage,
      label: safeLabel,
      status,
    });
  };

  emitStep('agent_plan', 'Initializing dynamic Managed Agent loop (Plan -> Reason -> Act -> Observe across KEDIS + KIPPRA)...', 'in_progress');

  const sessionMemory = {
    activeSeries: Array.isArray(workingMemory.activeSeries) && workingMemory.activeSeries.length > 0
      ? [...workingMemory.activeSeries]
      : Array.isArray(seedObservations) ? [...seedObservations] : [],
    lastRecords: Array.isArray(workingMemory.lastRecords) ? [...workingMemory.lastRecords] : [],
    policyChunks: Array.isArray(seedPolicyChunks) && seedPolicyChunks.length > 0
      ? [...seedPolicyChunks]
      : Array.isArray(workingMemory.lastPolicyChunks) ? [...workingMemory.lastPolicyChunks] : [],
    lastCitations: Array.isArray(workingMemory.lastCitations) && workingMemory.lastCitations.length > 0
      ? [...workingMemory.lastCitations]
      : Array.isArray(seedCitations) ? [...seedCitations] : [],
  };

  const memorySummaryBlock = sessionMemory.activeSeries.length > 0
    ? [
        '',
        'ACTIVE MULTI-TURN WORKING MEMORY:',
        `- ${sessionMemory.activeSeries.length} normalized indicator observations are already in active session memory from prior turns/tools.`,
        '- For follow-up calculations or charts on these active series (e.g., CAGR, growth, trend_diagnostics, causal_drivers, OLS, correlations, nowcast, scenario_simulation, charts), you may call compute or make_chart directly without re-fetching unless new indicators or counties are requested.',
        sessionMemory.lastCitations.length > 0
          ? `- Active citations available: ${sessionMemory.lastCitations.slice(0, 8).join(', ')}`
          : '',
      ].filter(Boolean).join('\n')
    : '';

  const allowGuidelineTool = Boolean(plan?.intent === 'artifact_generation' || plan?.artifactRequest);
  const scopedTools = (AGENT_TOOL_SCHEMAS || []).filter((schema) => {
    const name = schema?.function?.name;
    if (name === 'web_search') return false;
    if (name === 'get_kippra_guidelines' && !allowGuidelineTool) return false;
    return true;
  });

  const subQuestions = Array.isArray(plan?.decomposedSubquestions) ? plan.decomposedSubquestions : [];
  const audienceRegister = plan?.audienceRegister || 'policymaker';
  const subQuestionsBlock = subQuestions.length > 0
    ? [
        '',
        'DECOMPOSED REASONING PLAN (investigate via tools before concluding):',
        ...subQuestions.map((sq, idx) => `${idx + 1}. ${sq}`),
      ].join('\n')
    : '';

  const rolePrompt = surface === 'data_explorer' ? explorerPrompt : economistPrompt;
  const secondaryPrompt = surface === 'data_explorer'
    ? 'Keep answers direct and grounded in verified KEDIS rows with [SPI: ...] citations.'
    : 'DATA EXPLORER RETRIEVAL PROTOCOL: Search National/County/Sub-County/Ward tiers via search_indicators (strict_tier=false unless requested) and policy literature via search_policy_docs; respect non-additive aggregation rules; format [SPI: <spi> | indicator_id: <id> | <scope>] and [KIPPRA-PPR: ...] citations.';

  const systemPrompt = [
    rolePrompt,
    '',
    secondaryPrompt,
    '',
    'DYNAMIC MANAGED AGENT EXECUTION PROTOCOL (PLAN -> REASON -> ACT -> OBSERVE):',
    `1. Surface="${surface}" | AudienceRegister="${audienceRegister}". Open-web search is strictly disabled. Use ONLY internal KEDIS & KIPPRA tools.`,
    '2. Reason iteratively: verify BOTH empirical KEDIS indicators (search_indicators / get_series / compute) AND KIPPRA policy literature (search_policy_docs) when answering open-ended policy, trade-off, or multi-part questions.',
    '3. Observe tool outputs carefully: if an initial search yields zero matches or partial coverage, adapt by broadening sector/topic terms or pivoting between KEDIS indicators and KIPPRA Repository literature rather than guessing.',
    '4. Respect `aggregation_rule`: never sum non-additive indicators (`avg`, `weighted_avg`, `none`, `ratio`, `index`, `%`).',
    allowGuidelineTool
      ? '5. Document Drafting Mode: call get_kippra_guidelines before drafting a formal Policy Brief, Working Paper, or Report.'
      : '5. ANTI-TEMPLATE GUARDRAIL: You are answering a policy/analytical question, NOT drafting a blank Policy Brief PDF template. Never output template headers or placeholders.',
    '6. Never compute OLS/CAGR/nowcasts/scenarios mentally; call `compute` or quote `get_series` analytics.',
    '7. Structure open-ended policy answers cleanly using: (1) Direct Takeaway, (2) Empirical & KIPPRA Evidence, (3) Key Bottlenecks, Trade-Offs & Policy Options, and (4) Provenance & Data/Evidence Gaps — adapted to the target AudienceRegister.',
    '8. If zero verified records match across both KEDIS and KIPPRA or live open-web data is requested, abstain transparently and link [KIPPRA Public Policy Repository](https://repository.kippra.or.ke/), [KNBS Data Portals](https://www.knbs.or.ke/data-portals/), and [Central Bank of Kenya](https://www.centralbank.go.ke/).',
    subQuestionsBlock,
    memorySummaryBlock,
  ].filter(Boolean).join('\n');

  const formattedHistory = (history || [])
    .slice(-6)
    .map((m) => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      content: String(m.content || '').slice(0, 1800),
    }));

  const messages = [
    { role: 'system', content: systemPrompt },
    ...formattedHistory,
    { role: 'user', content: query },
  ];

  let stepCount = 0;
  let finalAnswer = null;
  let lastLlmError = null;
  let zeroIndicatorSearches = 0;
  let zeroPolicySearches = 0;
  const seenToolCalls = new Set();
  const allCitations = [...sessionMemory.lastCitations];
  const allObservations = [...sessionMemory.activeSeries];
  const allPolicyChunks = [...sessionMemory.policyChunks];
  let collectedAnalytics = null;
  let collectedChart = null;

  const pushUniquePolicyChunk = (c) => {
    if (!c) return;
    const key = `${c.id || ''}::${c.title || ''}::${c.page_number || 1}`;
    if (!allPolicyChunks.some((existing) => `${existing.id || ''}::${existing.title || ''}::${existing.page_number || 1}` === key)) {
      allPolicyChunks.push(c);
    }
  };

  while (stepCount < maxSteps) {
    if (Date.now() - startedAt > timeoutMs) {
      emitStep('agent_timeout', 'Agent execution loop reached time budget limit.', 'completed');
      break;
    }

    stepCount++;
    const allowTools = stepCount < maxSteps;
    if (!allowTools && stepCount > 1) {
      messages.push({
        role: 'system',
        content: 'FINAL SYNTHESIS STEP: Do not call additional tools. Synthesize your final evidence-grounded response from the observations and KIPPRA repository chunks already collected, noting any coverage gaps honestly.',
      });
    }
    emitStep(`step_${stepCount}`, `Agent iteration ${stepCount}: reasoning over evidence & tool calls...`, 'in_progress');

    let llmRes = null;
    try {
      llmRes = await llmCall(messages, {
        ...(allowTools ? { tools: scopedTools, toolChoice: 'auto' } : {}),
        maxTokens: 1400,
        temperature: 0.2,
      });
    } catch (err) {
      llmRes = { content: null, toolCalls: [], error: err?.message || 'LLM gateway request failed' };
    }

    if (!llmRes || (llmRes.error && !llmRes.content && (!llmRes.toolCalls || llmRes.toolCalls.length === 0))) {
      lastLlmError = redactSecrets(llmRes?.error || 'LLM returned an empty response');
      emitStep('agent_error', `LLM gateway unavailable (${lastLlmError}). Failing over to deterministic KEDIS + KIPPRA synthesis...`, 'completed');
      break;
    }

    // If model returned tool calls
    if (allowTools && Array.isArray(llmRes.toolCalls) && llmRes.toolCalls.length > 0) {
      messages.push({
        role: 'assistant',
        content: redactSecrets(llmRes.content || ''),
        tool_calls: redactSecretsDeep(llmRes.toolCalls),
      });

      for (const tc of llmRes.toolCalls) {
        const fnName = tc.function?.name;
        let fnArgs = {};
        try {
          fnArgs = typeof tc.function?.arguments === 'string'
            ? JSON.parse(tc.function.arguments || '{}')
            : (tc.function?.arguments || {});
        } catch {
          fnArgs = {};
        }

        if (fnName === 'web_search' || (fnName === 'get_kippra_guidelines' && !allowGuidelineTool)) {
          const blockedMsg = fnName === 'web_search'
            ? 'General web search is disabled in KEDIS. Search KEDIS indicators or the KIPPRA Public Policy Repository (https://repository.kippra.or.ke/) instead.'
            : 'get_kippra_guidelines is reserved strictly for formal Policy Brief/Report document generation. Use search_policy_docs for substantive policy research.';
          const blockedResult = { status: 'blocked', message: blockedMsg };
          emitStep('tool_execution', `Blocked disallowed [${fnName}] tool call.`, 'completed');
          messages.push({
            role: 'tool',
            tool_call_id: tc.id || `call_${Math.random().toString(36).slice(2, 8)}`,
            name: fnName,
            content: JSON.stringify(blockedResult),
          });
          continue;
        }

        const callSig = `${fnName}::${JSON.stringify(fnArgs)}`;
        if (fnName === 'search_indicators' && (zeroIndicatorSearches >= 2 || seenToolCalls.has(callSig))) {
          const skipResult = {
            status: 'skipped',
            candidates: [],
            observations_count: 0,
            agent_guidance:
              'Zero KEDIS indicators matched prior search(es). Do NOT repeat search_indicators. Pivot to search_policy_docs for KIPPRA Repository briefs or synthesize your final answer noting the empirical gap.',
          };
          emitStep('tool_execution', `Prevented redundant [${fnName}] search loop — pivoting to policy RAG or synthesis.`, 'completed');
          messages.push({
            role: 'tool',
            tool_call_id: tc.id || `call_${Math.random().toString(36).slice(2, 8)}`,
            name: fnName,
            content: JSON.stringify(skipResult),
          });
          continue;
        }
        if (fnName === 'search_policy_docs' && (zeroPolicySearches >= 2 || seenToolCalls.has(callSig))) {
          const skipResult = {
            status: 'skipped',
            chunks: [],
            chunks_count: 0,
            agent_guidance:
              'No additional KIPPRA Repository chunks matched those terms. Conclude with the evidence gathered so far and note repository coverage gaps transparently.',
          };
          emitStep('tool_execution', `Prevented redundant [${fnName}] policy loop.`, 'completed');
          messages.push({
            role: 'tool',
            tool_call_id: tc.id || `call_${Math.random().toString(36).slice(2, 8)}`,
            name: fnName,
            content: JSON.stringify(skipResult),
          });
          continue;
        }
        seenToolCalls.add(callSig);

        emitStep('tool_execution', `Executing tool [${fnName}] with args: ${redactSecrets(JSON.stringify(fnArgs))}`, 'in_progress');

        const toolResult = redactSecretsDeep(
          await executeAgentTool(fnName, fnArgs, {
            supabase,
            uiFilters,
            embedQuery,
            sessionMemory,
            referenceData,
            allowedComputations: allowedComputations || plan?.allowedComputations || null,
          })
        );

        if (fnName === 'search_indicators') {
          const hitCount = (toolResult.candidates?.length || 0) + (toolResult.observations_count || 0);
          if (hitCount === 0) {
            zeroIndicatorSearches++;
            toolResult.agent_guidance = zeroIndicatorSearches >= 2
              ? 'Zero KEDIS indicators matched across 2 searches. Call search_policy_docs if not yet run, or synthesize with transparent empirical abstention.'
              : 'No KEDIS indicators matched this narrow query. Try one broader domain term or sector, or call search_policy_docs.';
          } else if (Array.isArray(sessionMemory.activeSeries) && sessionMemory.activeSeries.length > allObservations.length) {
            for (const obs of sessionMemory.activeSeries) {
              allObservations.push(obs);
            }
          }
        }

        if (fnName === 'search_policy_docs') {
          const chunkHits = toolResult.chunks?.length || 0;
          if (chunkHits === 0) {
            zeroPolicySearches++;
            toolResult.agent_guidance = zeroPolicySearches >= 2
              ? 'Zero KIPPRA Repository documents matched across 2 searches. Note this literature gap explicitly and direct the user to https://repository.kippra.or.ke/.'
              : 'No KIPPRA Repository chunks matched those exact filters. Broaden query terms or omit document_types filter.';
          } else {
            for (const c of toolResult.chunks) {
              pushUniquePolicyChunk(c);
            }
          }
        }

        if (Array.isArray(toolResult.observations) && toolResult.observations.length > 0) {
          allObservations.push(...toolResult.observations);
          sessionMemory.activeSeries = toolResult.observations.slice(0, 120);
        }
        if (toolResult.analytics) {
          collectedAnalytics = toolResult.analytics;
        }
        if (toolResult.chart_spec) {
          collectedChart = toolResult.chart_spec;
        }

        const chunkCitations = Array.isArray(toolResult.chunks)
          ? toolResult.chunks.map((c) => c?.citation).filter(Boolean)
          : [];
        const combinedToolCitations = [
          ...(Array.isArray(toolResult.citations) ? toolResult.citations : []),
          ...chunkCitations,
        ];
        if (combinedToolCitations.length > 0) {
          allCitations.push(...combinedToolCitations);
          sessionMemory.lastCitations = [...new Set(allCitations)];
        }

        emitStep('tool_execution', `Tool [${fnName}] completed (${toolResult.status}).`, 'completed');

        messages.push({
          role: 'tool',
          tool_call_id: tc.id || `call_${Math.random().toString(36).slice(2, 8)}`,
          name: fnName,
          content: JSON.stringify(toolResult),
        });
      }
      continue;
    }

    // If model provided final text response
    if (llmRes.content) {
      finalAnswer = redactSecrets(llmRes.content);
      emitStep('agent_synthesis', 'Managed Agent completed iterative Plan-Reason-Act-Observe synthesis.', 'completed');
      break;
    }

    break;
  }

  const dedupedCitations = [...new Set(allCitations)];
  const updatedWorkingMemory = {
    ...workingMemory,
    activeSeries: sessionMemory.activeSeries.slice(0, 120),
    lastPolicyChunks: allPolicyChunks.slice(0, 12),
    lastCitations: dedupedCitations.slice(0, 40),
  };

  if (!finalAnswer) {
    return {
      status: 'llm_unavailable',
      error: redactSecrets(lastLlmError || `No final response produced after ${stepCount} agent iteration(s)`),
      answer: null,
      routeTaken: 'AGENT_TOOL_LOOP',
      traceLabel: `Managed Agent Loop (${stepCount} step(s))`,
      showGroundingBadge: false,
      confidence: null,
      citations: dedupedCitations,
      observations: allObservations,
      policyChunks: allPolicyChunks,
      analytics: collectedAnalytics,
      chart: collectedChart,
      workingMemory: updatedWorkingMemory,
      stepCount,
      loopTrace,
    };
  }

  return {
    status: 'success',
    answer: redactSecrets(finalAnswer),
    routeTaken: 'AGENT_TOOL_LOOP',
    traceLabel: `Managed Agent Loop (${stepCount} step(s))`,
    showGroundingBadge: true,
    confidence: 0.94,
    citations: dedupedCitations,
    observations: allObservations,
    policyChunks: allPolicyChunks,
    analytics: collectedAnalytics,
    chart: collectedChart,
    workingMemory: updatedWorkingMemory,
    stepCount,
    loopTrace,
  };
}