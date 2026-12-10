/**
 * ============================================================================
 * KEDIS Sovereign RAG Pipeline (Unified Entry Point for Data Explorer)
 * ============================================================================
 * Delegates to the shared Sovereign Agent Core (runUnifiedAgent) so Data
 * Explorer uses identical two-stage guardrails, KEDIS + KIPPRA Repository
 * (https://repository.kippra.or.ke/) boundaries, tier isolation, scale
 * normalization, deterministic math, and critic auditing.
 * ============================================================================
 */

import { runUnifiedAgent } from './agentClient';
import { DEFAULT_GUIDANCE_LINKS } from '../../../shared/sovereign/queryCompiler.js';

export async function runRAG(query, conversationHistory = [], options = {}) {
  const {
    filterContext = {},
    language = 'en',
    threadId = null,
    workingMemory = null,
    working_memory = null,
    conversationGraph = null,
    conversation_graph = null,
    clarificationReply = null,
    clarification_reply = null,
    sandboxFiles = [],
    onChunk = null,
    onEvent = null,
    signal = undefined,
  } = options;

  const result = await runUnifiedAgent({
    query,
    history: conversationHistory,
    surface: 'data_explorer',
    uiFilters: {
      ...filterContext,
      useVerifiedWeb: false,
    },
    language,
    threadId,
    workingMemory: workingMemory || working_memory || null,
    conversationGraph: conversationGraph || conversation_graph || null,
    clarificationReply: clarificationReply || clarification_reply || null,
    sandboxFiles,
    signal,
    onEvent: (evt) => {
      onEvent?.(evt);
      if (evt.type === 'token' && evt.chunk && onChunk) {
        onChunk(evt.chunk);
      }
    },
  });

  const plan = result.plan || {};
  const geo = plan.geography || {};
  const requiresOutOfScopeGuidance = Boolean(
    result.requiresOutOfScopeGuidance ?? plan.requiresOutOfScopeGuidance ?? plan.intent === 'out_of_scope_web'
  );
  const guidanceLinks =
    result.guidanceLinks ||
    plan.guidanceLinks ||
    (requiresOutOfScopeGuidance ? DEFAULT_GUIDANCE_LINKS : []);

  return {
    ...result,
    answer: result.answer,
    data: result.data || [],
    classification: plan,
    provider: result.provider || 'sovereign_agent',
    citations: result.citations || [],
    confidence: result.confidence ?? 0.8,
    suggested_questions: result.suggested_questions || [],
    artifactRequest: result.artifactRequest || null,
    sandboxAnalysis: result.sandboxAnalysis || null,
    requiresOutOfScopeGuidance,
    guidanceLinks,
    metadata: {
      totalFound: (result.data || []).length,
      geography: geo.countyName || (geo.level === 'National' ? 'Kenya' : geo.level || 'Kenya'),
      tier: geo.level || 'National',
      datasetScope: geo.datasetScope || (geo.level === 'National' ? 'national' : 'county'),
      strictEntityLevel: geo.strictEntityLevel || null,
      intent: plan.intent || 'point_value',
      routeTaken: plan.routeTaken || result.routeTaken || 'EMPIRICAL_SQL',
      requiresOutOfScopeGuidance,
      guidanceLinks,
    },
  };
}

export default { runRAG };