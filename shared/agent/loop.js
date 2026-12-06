/**
 * ============================================================================
 * KEDIS Sovereign Agent — Multi-Step Tool-Calling Execution Loop (/shared/agent/loop.js)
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
  seedCitations = [],
  workingMemory = {},
  plan = null,
  allowedComputations = null,
  onEvent = () => {},
}) {
  const startedAt = Date.now();
  const maxSteps = 6;
  const timeoutMs = 45000;

  const emitStep = (stage, label, status = 'completed') => {
    onEvent({
      type: 'step',
      stage,
      label: redactSecrets(String(label || '')),
      status,
    });
  };

  emitStep('agent_plan', 'Initializing KEDIS Sovereign Agent multi-step planning loop (KEDIS + KIPPRA Repo only)...', 'in_progress');

  const sessionMemory = {
    activeSeries: Array.isArray(workingMemory.activeSeries) && workingMemory.activeSeries.length > 0
      ? [...workingMemory.activeSeries]
      : Array.isArray(seedObservations) ? [...seedObservations] : [],
    lastRecords: Array.isArray(workingMemory.lastRecords) ? [...workingMemory.lastRecords] : [],
    lastCitations: Array.isArray(workingMemory.lastCitations) && workingMemory.lastCitations.length > 0
      ? [...workingMemory.lastCitations]
      : Array.isArray(seedCitations) ? [...seedCitations] : [],
  };

  const memorySummaryBlock = sessionMemory.activeSeries.length > 0
    ? [
        '',
        'ACTIVE MULTI-TURN WORKING MEMORY:',
        `- ${sessionMemory.activeSeries.length} normalized indicator observations are already in active session memory from prior turns/tools.`,
        '- For follow-up calculations or charts on these active series (e.g., CAGR, growth, OLS, correlations, charts), you may call compute or make_chart directly without re-fetching unless new indicators or counties are requested.',
        sessionMemory.lastCitations.length > 0
          ? `- Active citations available: ${sessionMemory.lastCitations.slice(0, 8).join(', ')}`
          : '',
      ].filter(Boolean).join('\n')
    : '';

  const scopedTools = (AGENT_TOOL_SCHEMAS || []).filter(
    (schema) => schema?.function?.name !== 'web_search'
  );

  const rolePrompt = surface === 'data_explorer' ? explorerPrompt : economistPrompt;
  const secondaryPrompt = surface === 'data_explorer'
    ? 'Keep answers direct and grounded in verified KEDIS rows with [SPI: ...] citations.'
    : 'DATA EXPLORER RETRIEVAL PROTOCOL: Search National/County/Sub-County/Ward tiers via search_indicators (strict_tier=false unless requested); respect non-additive aggregation rules; format [SPI: <spi> | indicator_id: <id> | <scope>] and [KIPPRA-PPR: ...] citations.';

  const systemPrompt = [
    rolePrompt,
    '',
    secondaryPrompt,
    '',
    'AGENT EXECUTION RULES:',
    `1. Surface="${surface}". Open-web search is strictly disabled. Use ONLY internal KEDIS & KIPPRA tools.`,
    '2. For empirical/statistical/policy queries, retrieve verified records via tools before answering. Leave strict_tier=false on county queries unless one tier is demanded.',
    '3. Respect `aggregation_rule`: never sum non-additive indicators (`avg`, `weighted_avg`, `none`, `ratio`, `index`, `%`).',
    '4. For policy briefs, working papers, or formal reports, call get_kippra_guidelines first.',
    '5. Answer direct questions concisely first with verifiable citations — do NOT dump raw tables unless asked.',
    '6. Never compute OLS/dispersion mentally; call `compute` or quote `get_series` analytics.',
    '7. If zero verified records match or live open-web data is requested, abstain transparently and link [KIPPRA Public Policy Repository](https://repository.kippra.or.ke/), [KNBS Data Portals](https://www.knbs.or.ke/data-portals/), and [Central Bank of Kenya](https://www.centralbank.go.ke/).',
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
  const seenToolCalls = new Set();
  let allCitations = [...sessionMemory.lastCitations];
  let allObservations = [...sessionMemory.activeSeries];

  while (stepCount < maxSteps) {
    if (Date.now() - startedAt > timeoutMs) {
      emitStep('agent_timeout', 'Agent execution loop reached time budget limit.', 'completed');
      break;
    }

    stepCount++;
    const allowTools = stepCount < maxSteps;
    emitStep(`step_${stepCount}`, `Agent iteration ${stepCount}: evaluating tool calls or synthesizing response...`, 'in_progress');

    let llmRes = null;
    try {
      llmRes = await llmCall(messages, {
        ...(allowTools ? { tools: scopedTools, toolChoice: 'auto' } : {}),
        maxTokens: 1200,
        temperature: 0.2,
      });
    } catch (err) {
      llmRes = { content: null, toolCalls: [], error: err?.message || 'LLM gateway request failed' };
    }

    if (!llmRes || (llmRes.error && !llmRes.content && (!llmRes.toolCalls || llmRes.toolCalls.length === 0))) {
      lastLlmError = redactSecrets(llmRes?.error || 'LLM returned an empty response');
      emitStep('agent_error', `LLM gateway unavailable (${lastLlmError}). Failing over to deterministic KEDIS synthesis...`, 'completed');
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
          fnArgs = JSON.parse(tc.function?.arguments || '{}');
        } catch {
          fnArgs = {};
        }

        if (fnName === 'web_search') {
          const blockedResult = {
            status: 'blocked',
            message:
              'General web search is disabled in KEDIS. Search KEDIS indicators or the KIPPRA Public Policy Repository (https://repository.kippra.or.ke/) instead, or politely direct the user to official portals.',
          };
          emitStep('tool_execution', 'Blocked disallowed [web_search] tool call (KEDIS + KIPPRA Repo policy).', 'completed');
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
              'Zero KEDIS indicators matched prior search(es). Do NOT call search_indicators again. Either call search_policy_docs for KIPPRA Repository briefs or provide your transparent final answer with official portal links (https://repository.kippra.or.ke/, https://www.knbs.or.ke/data-portals/, https://www.centralbank.go.ke/).',
          };
          emitStep('tool_execution', `Prevented redundant [${fnName}] search loop — guiding agent to policy RAG or final answer.`, 'completed');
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
              ? 'Zero KEDIS indicators matched across 2 searches. Do NOT call search_indicators again. Call search_policy_docs if applicable or conclude now with transparent abstention and official portal links.'
              : 'No KEDIS indicators matched this exact query. Try one broader term or call search_policy_docs.';
          }
        }

        if (Array.isArray(toolResult.observations) && toolResult.observations.length > 0) {
          allObservations.push(...toolResult.observations);
          sessionMemory.activeSeries = toolResult.observations.slice(0, 120);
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

        emitStep('tool_execution', `Tool [${fnName}] executed successfully (${toolResult.status}).`, 'completed');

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
      emitStep('agent_synthesis', 'Agent successfully synthesized final grounded response.', 'completed');
      break;
    }

    break;
  }

  const dedupedCitations = [...new Set(allCitations)];
  const updatedWorkingMemory = {
    ...workingMemory,
    activeSeries: sessionMemory.activeSeries.slice(0, 120),
    lastCitations: dedupedCitations.slice(0, 40),
  };

  if (!finalAnswer) {
    return {
      status: 'llm_unavailable',
      error: redactSecrets(lastLlmError || `No final response produced after ${stepCount} agent iteration(s)`),
      answer: null,
      routeTaken: 'AGENT_TOOL_LOOP',
      traceLabel: `Agent Loop (${stepCount} tool step(s))`,
      showGroundingBadge: false,
      confidence: null,
      citations: dedupedCitations,
      observations: allObservations,
      workingMemory: updatedWorkingMemory,
      stepCount,
    };
  }

  return {
    status: 'success',
    answer: redactSecrets(finalAnswer),
    routeTaken: 'AGENT_TOOL_LOOP',
    traceLabel: `Agent Loop (${stepCount} tool step(s))`,
    showGroundingBadge: true,
    confidence: 0.94,
    citations: dedupedCitations,
    observations: allObservations,
    workingMemory: updatedWorkingMemory,
    stepCount,
  };
}