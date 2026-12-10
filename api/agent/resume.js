/**
 * ============================================================================
 * Vercel Serverless Endpoint: /api/agent/resume
 * ============================================================================
 * Resumes interrupted HITL Gate 1, Gate 2 (SHA-256 hash-bound), and Gate 3 runs
 * and logs human-in-the-loop decisions in `hitl_approvals`.
 * Enforces KEDIS + KIPPRA Repository boundaries (no open-web search) and
 * redacts secrets across all responses and errors.
 * ============================================================================
 */

import { createClient } from '@supabase/supabase-js';
import { runSovereignAgent } from '../../shared/sovereign/engine.js';
import { computeGovernanceActionHash } from '../../shared/sovereign/criticGate.js';
import { DEFAULT_GUIDANCE_LINKS } from '../../shared/sovereign/queryCompiler.js';
import { callServerLLM, generateServerEmbedding } from '../_lib/llmGateway.js';
import { redactSecrets, redactSecretsDeep } from '../../shared/sovereign/secretGuard.js';

export default async function handler(req, res) {
  const origin = req.headers?.origin || '';
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;

  if (!supabaseUrl || !supabaseAnonKey) {
    return res.status(500).json({ error: 'Supabase configuration missing on server.' });
  }

  const authHeader = req.headers.authorization || '';
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: authHeader ? { Authorization: authHeader } : {},
    },
  });

  if (authHeader) {
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser();
    if (authErr || !user) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
    }
  } else if (process.env.NODE_ENV === 'production') {
    return res.status(401).json({ error: 'Authentication required to resume HITL agent execution.' });
  }

  const body = req.body || {};
  const {
    decision = 'approve', // 'approve' | 'edit' | 'reject'
    rewrittenQuery = body.rewritten_query || '',
    originalQuery = body.original_query || '',
    surface = 'data_explorer',
    uiFilters = {},
    language = 'en',
    history = [],
    threadId = body.thread_id || null,
    checkpointId = body.checkpoint_id || null,
    actionHash = body.action_hash || null,
    operationType = body.operation_type || null,
    sqlQuery = body.sql_query || '',
    rowCount = body.row_count ?? 0,
    parameters = {},
    workingMemory = body.working_memory || null,
    conversationGraph = body.conversation_graph || null,
    clarificationReply = body.clarification_reply || null,
    activeArtifacts = body.active_artifacts || null,
  } = body;

  // Verify cryptographic Gate 2 hash binding whenever sensitive payload metadata is present
  if (operationType && actionHash) {
    const expectedHash = await computeGovernanceActionHash({
      operation: operationType,
      sql: String(sqlQuery || '').trim(),
      rows: Number(rowCount || 0),
      params: parameters && typeof parameters === 'object' ? parameters : {},
    });
    if (expectedHash !== actionHash) {
      return res.status(403).json({
        error: 'HITL Gate 2 Security Violation: execution payload mutated after governance preview (actionHash mismatch).',
      });
    }
  }

  if (threadId && checkpointId && actionHash) {
    try {
      await supabase.from('hitl_approvals').upsert({
        thread_id: threadId,
        checkpoint_id: checkpointId,
        action_hash: actionHash,
        gate_type: operationType ? 'gate_2_governance' : 'gate_1_scope',
        decision: decision === 'reject' ? 'rejected' : decision === 'edit' ? 'edited' : 'approved',
        sql_preview: redactSecrets(String(sqlQuery || '').slice(0, 1000)),
        estimated_rows: Number(rowCount || 0),
        edited_parameters: redactSecretsDeep(parameters || {}),
        decided_at: new Date().toISOString(),
      });
    } catch {
      // Optional audit write
    }
  }

  if (decision === 'reject') {
    return res.status(200).json({
      status: 'cancelled',
      answer: 'Execution cancelled by analyst at HITL Governance Gate.',
      actionHash,
      threadId,
      workingMemory: redactSecretsDeep(workingMemory),
      data: [],
      citations: [],
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
    });
  }

  const queryToRun = (rewrittenQuery || originalQuery || '').trim();
  if (!queryToRun) {
    return res.status(400).json({ error: 'rewrittenQuery or originalQuery is required to resume.' });
  }

  const scopedFilters = {
    ...(uiFilters && typeof uiFilters === 'object' ? uiFilters : {}),
    useVerifiedWeb: false,
  };

  try {
    const result = await runSovereignAgent({
      query: queryToRun,
      history,
      surface,
      uiFilters: scopedFilters,
      language,
      threadId,
      workingMemory: redactSecretsDeep(workingMemory),
      conversationGraph: redactSecretsDeep(conversationGraph || workingMemory?.conversationGraph || null),
      clarificationReply: redactSecretsDeep(clarificationReply || null),
      activeArtifacts: redactSecretsDeep(activeArtifacts),
      gate2Approved: decision === 'approve' || decision === 'edit',
      supabase,
      llmCall: callServerLLM,
      embedQuery: generateServerEmbedding,
    });

    const plan = result?.plan || {};
    const requiresOutOfScopeGuidance = Boolean(
      result?.requiresOutOfScopeGuidance ?? plan.requiresOutOfScopeGuidance ?? plan.intent === 'out_of_scope_web'
    );
    const guidanceLinks =
      result?.guidanceLinks ||
      plan.guidanceLinks ||
      (requiresOutOfScopeGuidance ? DEFAULT_GUIDANCE_LINKS : []);

    return res.status(200).json(
      redactSecretsDeep({
        ...result,
        useVerifiedWeb: false,
        requiresOutOfScopeGuidance,
        guidanceLinks,
        resumedFromHash: actionHash,
      })
    );
  } catch (err) {
    return res.status(500).json({ error: redactSecrets(err?.message || 'Resume failed') });
  }
}