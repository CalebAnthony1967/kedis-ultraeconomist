/**
 * ============================================================================
 * KEDIS Sovereign Agent — Unified Frontend SSE Client & Local Dev Bridge
 * ============================================================================
 * Connects BOTH Data Explorer (/staff/explorer) and AlphaEconomist Copilot
 * (/staff) to the single Sovereign Agent Orchestrator (/api/agent/stream).
 * When running in static `vite` dev without Vercel serverless runtime,
 * executes the exact same shared Sovereign Engine with Supabase Edge LLM proxy.
 * Open-web search is strictly disabled across both remote and local paths.
 * ============================================================================
 */

import { supabase } from '@/lib/supabaseClient';
import { runSovereignAgent } from '../../../shared/sovereign/engine.js';
import { DEFAULT_GUIDANCE_LINKS } from '../../../shared/sovereign/queryCompiler.js';

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    if (signal) {
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(new DOMException('Aborted', 'AbortError'));
        },
        { once: true }
      );
    }
  });
}

async function waitForOnlineIfNeeded(onEvent, signal, maxWaitMs = 6000) {
  if (typeof navigator === 'undefined' || navigator.onLine !== false) return true;
  onEvent?.({
    type: 'step',
    stage: 'reconnect',
    label: 'Network connection lost — waiting up to 6s to reconnect...',
    status: 'warn',
  });
  return new Promise((resolve, reject) => {
    let settled = false;
    const cleanup = () => {
      window.removeEventListener('online', onOnline);
      if (signal) signal.removeEventListener('abort', onAbort);
    };
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        cleanup();
        resolve(typeof navigator !== 'undefined' ? navigator.onLine !== false : false);
      }
    }, maxWaitMs);

    const onOnline = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        onEvent?.({
          type: 'step',
          stage: 'reconnect',
          label: 'Connection restored — resuming KEDIS Alpha Economist session...',
          status: 'completed',
        });
        resolve(true);
      }
    };

    const onAbort = () => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        cleanup();
        reject(new DOMException('Aborted', 'AbortError'));
      }
    };

    window.addEventListener('online', onOnline);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

function compactHistoryForPayload(history = []) {
  return history.slice(-10).map((m) => ({
    role: m.role,
    content: typeof m.content === 'string' ? m.content.slice(0, 6000) : '',
    plan: m.plan || m.classification || null,
    status: m.status || null,
    transitionType: m.transitionType || null,
    citations: Array.isArray(m.citations || m.spi_citations)
      ? (m.citations || m.spi_citations).slice(0, 15)
      : [],
    data: Array.isArray(m.data || m.retrieved_indicators)
      ? (m.data || m.retrieved_indicators).slice(0, 40)
      : [],
  }));
}

function compactSandboxForServer(sandboxFiles = []) {
  if (!Array.isArray(sandboxFiles) || sandboxFiles.length === 0) return [];
  return sandboxFiles.map((f) => ({
    id: f.id,
    name: f.name,
    type: f.type,
    size: f.size,
    rowCount: f.rowCount,
    numericColumns: f.numericColumns || [],
    geoColumns: f.geoColumns || [],
    text: typeof f.text === 'string' ? f.text.slice(0, 60000) : '',
    tables: Array.isArray(f.tables)
      ? f.tables.slice(0, 2).map((t) => ({
          sheetName: t.sheetName,
          columns: t.columns,
          rows: Array.isArray(t.rows) ? t.rows.slice(0, 600) : [],
        }))
      : [],
  }));
}

function normalizeAgentResult(payload = {}) {
  const plan = payload.plan || {};
  const requiresOutOfScopeGuidance = Boolean(
    payload.requiresOutOfScopeGuidance ?? plan.requiresOutOfScopeGuidance ?? plan.intent === 'out_of_scope_web'
  );
  const guidanceLinks =
    payload.guidanceLinks ||
    plan.guidanceLinks ||
    (requiresOutOfScopeGuidance ? DEFAULT_GUIDANCE_LINKS : []);
  const workingMemory = payload.workingMemory || payload.working_memory || null;
  const conversationGraph = payload.conversationGraph || payload.conversation_graph || workingMemory?.conversationGraph || workingMemory?.conversation_graph || null;
  const activeArtifacts =
    payload.activeArtifacts ||
    payload.active_artifacts ||
    workingMemory?.active_artifacts ||
    [];
  const citations = payload.citations || payload.spi_citations || [];
  const pendingApproval = payload.pendingApproval || payload.pending_approval || null;
  const actionHash =
    payload.actionHash ||
    payload.action_hash ||
    pendingApproval?.actionHash ||
    pendingApproval?.action_hash ||
    null;

  return {
    ...payload,
    threadId: payload.threadId || payload.thread_id || null,
    workingMemory: workingMemory ? { ...workingMemory, conversationGraph } : { conversationGraph },
    conversationGraph,
    activeArtifacts,
    citations,
    spi_citations: payload.spi_citations || citations,
    pendingApproval,
    actionHash,
    handoffAction: payload.handoffAction || payload.handoff_action || null,
    useVerifiedWeb: false,
    requiresOutOfScopeGuidance,
    guidanceLinks,
  };
}

let edgeLlmUnavailableUntil = 0;

async function withTimeoutOrFallback(promise, ms, fallback = null) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function invokeSupabaseEdgeLLM(messages, options = {}) {
  if (Date.now() < edgeLlmUnavailableUntil) {
    return { content: null, error: 'Edge LLM unavailable (cached cooldown)' };
  }

  const sys = messages.find((m) => m.role === 'system')?.content || '';
  const usr = [...messages].reverse().find((m) => m.role === 'user')?.content || '';
  const history = messages.filter((m) => m.role !== 'system').slice(0, -1);

  try {
    const invokePromise = supabase.functions.invoke('invoke-llm', {
      body: {
        system_prompt: sys,
        user_prompt: usr,
        conversation_history: history,
        temperature: options.temperature ?? 0.25,
        max_tokens: options.maxTokens ?? 1200,
      },
    });
    const timeoutPromise = new Promise((_, reject) =>
      setTimeout(() => reject(new Error('Edge LLM request timed out')), 12000)
    );
    const { data, error } = await Promise.race([invokePromise, timeoutPromise]);

    if (!error && data?.response) {
      return { content: data.response, provider: `huggingface-edge (${data.model || 'router'})` };
    }
    const errMsg = String(error?.message || data?.error || 'Edge LLM unavailable');
    if (/404|NOT_FOUND|402|credits|non-2xx|Failed to send a request/i.test(errMsg)) {
      edgeLlmUnavailableUntil = Date.now() + 5 * 60 * 1000;
    }
    return { content: null, error: errMsg };
  } catch (err) {
    const errMsg = String(err?.message || 'Edge LLM unavailable');
    if (/404|NOT_FOUND|402|credits|Failed to fetch/i.test(errMsg)) {
      edgeLlmUnavailableUntil = Date.now() + 5 * 60 * 1000;
    }
    return { content: null, error: errMsg };
  }
}

export async function runUnifiedAgent({
  query,
  history = [],
  surface = 'alpha_economist',
  uiFilters = {},
  language = 'en',
  threadId = null,
  workingMemory = null,
  working_memory = null,
  conversationGraph = null,
  conversation_graph = null,
  clarificationReply = null,
  clarification_reply = null,
  activeArtifacts = null,
  active_artifacts = null,
  citations = null,
  sandboxFiles = [],
  onEvent = () => {},
  signal = undefined,
}) {
  await waitForOnlineIfNeeded(onEvent, signal, 6000);

  onEvent?.({
    type: 'step',
    stage: 'connect',
    label: 'Connecting to KEDIS Alpha Economist Agent...',
    status: 'active',
  });

  let accessToken = '';
  try {
    const sessionRes = await withTimeoutOrFallback(supabase.auth.getSession(), 2500, null);
    accessToken = sessionRes?.data?.session?.access_token || '';
  } catch {
    // non-blocking auth lookup
  }

  const compactHistory = compactHistoryForPayload(history);
  const compactSandbox = compactSandboxForServer(sandboxFiles);
  const resolvedWorkingMemory = workingMemory || working_memory || null;
  const resolvedGraph = conversationGraph || conversation_graph || resolvedWorkingMemory?.conversationGraph || resolvedWorkingMemory?.conversation_graph || null;
  const resolvedClarificationReply = clarificationReply || clarification_reply || null;
  const resolvedArtifacts = activeArtifacts || active_artifacts || resolvedWorkingMemory?.active_artifacts || null;
  const scopedFilters = {
    ...uiFilters,
    useVerifiedWeb: false,
  };

  // 1. Primary Production Path: Serverless SSE (/api/agent/stream) with auto-reconnect retries
  const maxAttempts = 2;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    let streamedTokens = false;
    try {
      const resp = await fetch('/api/agent/stream', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({
          query,
          history: compactHistory,
          surface,
          uiFilters: scopedFilters,
          language,
          threadId,
          workingMemory: resolvedWorkingMemory,
          working_memory: resolvedWorkingMemory,
          conversationGraph: resolvedGraph,
          conversation_graph: resolvedGraph,
          clarificationReply: resolvedClarificationReply,
          clarification_reply: resolvedClarificationReply,
          activeArtifacts: resolvedArtifacts,
          citations,
          sandboxFiles: compactSandbox,
          stream: true,
        }),
        signal,
      });

      const contentType = resp.headers.get('content-type') || '';
      if (resp.status === 404) {
        // Static Vite dev without /api/agent/stream — jump directly to local sovereign engine
        break;
      }

      if (resp.status === 401 && accessToken && attempt === 0) {
        // Refresh or drop stale token once before failing over
        accessToken = '';
        continue;
      }

      if (resp.ok && contentType.includes('text/event-stream') && resp.body) {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalPayload = null;
        const SSE_READ_TIMEOUT_MS = 28000;

        const processFrames = (rawFrames) => {
          for (const frame of rawFrames) {
            const line = frame.trim();
            if (!line || line.startsWith(':')) continue; // ignore SSE keep-alive comments
            if (!line.startsWith('data: ')) continue;
            const raw = line.slice(6).trim();
            if (!raw || raw === '[DONE]') continue;
            try {
              const evt = JSON.parse(raw);
              if (evt.type === 'token') streamedTokens = true;
              onEvent(evt);
              if (evt.type === 'done' && evt.payload) {
                finalPayload = evt.payload;
              } else if (evt.type === 'error') {
                throw new Error(evt.message || 'Serverless agent error');
              }
            } catch (parseErr) {
              if (parseErr?.message?.includes('Serverless agent error')) throw parseErr;
            }
          }
        };

        try {
          while (true) {
            let chunkTimeoutId;
            const readResult = await Promise.race([
              reader.read(),
              new Promise((_, reject) => {
                chunkTimeoutId = setTimeout(() => {
                  reader.cancel().catch(() => {});
                  reject(new Error('SSE stream inactivity timeout'));
                }, SSE_READ_TIMEOUT_MS);
              }),
            ]).finally(() => clearTimeout(chunkTimeoutId));

            const { done, value } = readResult;
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const frames = buffer.split('\n\n');
            buffer = frames.pop() || '';
            processFrames(frames);
          }

          if (buffer.trim()) {
            processFrames([buffer]);
          }
        } finally {
          reader.releaseLock?.();
        }

        if (finalPayload) {
          return normalizeAgentResult(finalPayload);
        }
        throw new Error('Stream disconnected before completion');
      }

      if (resp.status >= 400 && resp.status < 500 && resp.status !== 429) {
        break;
      }
      throw new Error(`Server returned HTTP ${resp.status}`);
    } catch (networkErr) {
      if (networkErr?.name === 'AbortError') throw networkErr;
      if (streamedTokens) {
        onEvent({ type: 'reset_stream' });
      }
      if (attempt < maxAttempts - 1) {
        onEvent({
          type: 'step',
          stage: 'recover',
          label: `Connection interrupted (${networkErr.message || 'stream drop'}) — auto-reconnecting (attempt ${attempt + 2}/${maxAttempts})...`,
          status: 'warn',
        });
        await waitForOnlineIfNeeded(onEvent, signal, 5000);
        await sleep(750 * (attempt + 1), signal);
      } else {
        onEvent({
          type: 'step',
          stage: 'recover',
          label: 'Remote stream unavailable — seamlessly failing over to resilient in-session KEDIS Alpha Economist Engine...',
          status: 'warn',
        });
      }
    }
  }

  // 2. Resilient Failover & Static Vite Dev Path: Identical shared Sovereign Engine in-session
  const localResult = await runSovereignAgent({
    query,
    history: compactHistory,
    surface,
    uiFilters: scopedFilters,
    language,
    threadId,
    workingMemory: resolvedWorkingMemory,
    conversationGraph: resolvedGraph,
    clarificationReply: resolvedClarificationReply,
    activeArtifacts: resolvedArtifacts,
    sandboxFiles,
    supabase,
    llmCall: invokeSupabaseEdgeLLM,
    onEvent,
  });

  return normalizeAgentResult(localResult);
}

export async function resumeUnifiedAgent({
  decision = 'approve',
  rewrittenQuery = '',
  originalQuery = '',
  surface = 'data_explorer',
  uiFilters = {},
  language = 'en',
  history = [],
  threadId = null,
  checkpointId = null,
  actionHash = null,
  operationType = null,
  sqlQuery = '',
  rowCount = 0,
  parameters = {},
  workingMemory = null,
  working_memory = null,
  conversationGraph = null,
  conversation_graph = null,
  clarificationReply = null,
  clarification_reply = null,
  activeArtifacts = null,
  active_artifacts = null,
  pendingApproval = null,
  selectedMethodology = null,
  reviewNote = '',
}) {
  let accessToken = '';
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    accessToken = sessionData?.session?.access_token || '';
  } catch {
    // non-blocking auth lookup
  }

  const resolvedWorkingMemory = workingMemory || working_memory || null;
  const resolvedGraph = conversationGraph || conversation_graph || resolvedWorkingMemory?.conversationGraph || resolvedWorkingMemory?.conversation_graph || null;
  const resolvedClarificationReply = clarificationReply || clarification_reply || null;
  const resolvedArtifacts = activeArtifacts || active_artifacts || resolvedWorkingMemory?.active_artifacts || null;
  const effectiveOpType = operationType || pendingApproval?.operationType || pendingApproval?.operation_type || null;
  const effectiveSql = sqlQuery || pendingApproval?.sqlQuery || pendingApproval?.sql_query || '';
  const effectiveRowCount = rowCount ?? pendingApproval?.rowCount ?? pendingApproval?.row_count ?? 0;
  const effectiveParams =
    parameters && Object.keys(parameters).length > 0
      ? parameters
      : pendingApproval?.parameters || {};
  const scopedFilters = {
    ...uiFilters,
    useVerifiedWeb: false,
  };

  try {
    const resp = await fetch('/api/agent/resume', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
      body: JSON.stringify({
        decision,
        rewrittenQuery,
        originalQuery,
        surface,
        uiFilters: scopedFilters,
        language,
        history: compactHistoryForPayload(history),
        threadId,
        checkpointId,
        actionHash,
        operationType: effectiveOpType,
        sqlQuery: effectiveSql,
        rowCount: effectiveRowCount,
        parameters: effectiveParams,
        workingMemory: resolvedWorkingMemory,
        working_memory: resolvedWorkingMemory,
        conversationGraph: resolvedGraph,
        conversation_graph: resolvedGraph,
        clarificationReply: resolvedClarificationReply,
        clarification_reply: resolvedClarificationReply,
        activeArtifacts: resolvedArtifacts,
        selectedMethodology,
        reviewNote,
      }),
    });

    const contentType = resp.headers.get('content-type') || '';
    if (resp.ok && contentType.includes('application/json')) {
      return normalizeAgentResult(await resp.json());
    }
    if (resp.status === 400 || resp.status === 401 || resp.status === 403) {
      let errMsg = `HITL Resume rejected (HTTP ${resp.status})`;
      if (contentType.includes('application/json')) {
        const errBody = await resp.json().catch(() => null);
        if (errBody?.error) errMsg = errBody.error;
      }
      throw new Error(errMsg);
    }
  } catch (err) {
    if (/Security Violation|rejected|required|Unauthorized/i.test(err?.message || '')) {
      throw err;
    }
    // fallback to shared engine below when /api/agent/resume is unavailable (404/local vite dev)
  }

  const expectedLocalHash = pendingApproval?.actionHash || pendingApproval?.action_hash || null;
  if (expectedLocalHash && actionHash && expectedLocalHash !== actionHash) {
    throw new Error('HITL Gate 2 Security Violation: execution payload mutated after governance preview (actionHash mismatch).');
  }

  if (decision === 'reject') {
    return {
      status: 'cancelled',
      threadId,
      workingMemory: resolvedWorkingMemory,
      actionHash,
      answer: 'Execution cancelled by analyst at HITL Governance Gate.',
      data: [],
      citations: [],
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
    };
  }

  const localResumed = await runSovereignAgent({
    query: rewrittenQuery || originalQuery,
    history,
    surface,
    uiFilters: scopedFilters,
    language,
    threadId,
    workingMemory: resolvedWorkingMemory,
    conversationGraph: resolvedGraph,
    clarificationReply: resolvedClarificationReply,
    activeArtifacts: resolvedArtifacts,
    gate2Approved: decision === 'approve' || decision === 'edit',
    supabase,
    llmCall: invokeSupabaseEdgeLLM,
  });

  return normalizeAgentResult(localResumed);
}

export default { runUnifiedAgent, resumeUnifiedAgent };