/**
 * ============================================================================
 * Vercel Serverless API: /api/admin/playground
 * ============================================================================
 * Supports:
 *   - action: 'run_stream' (Parallel SSE multi-model comparison)
 *   - action: 'step_tool' (Execute staging MCP tool call)
 *   - action: 'hydrate' (Load trace/run_id snapshot from Supabase agent_runs)
 *   - action: 'batch_eval' (Run Golden Dataset batch eval across model columns)
 *   - action: 'commit_prompt' (Persist new versioned prompt commit to Supabase)
 * ============================================================================
 */

import { createClient } from '@supabase/supabase-js';
import { callServerLLM, streamServerLLM } from '../_lib/llmGateway.js';
import { redactSecrets, redactSecretsDeep } from '../../shared/sovereign/secretGuard.js';
import {
  runPlaygroundColumn,
  executeStagingToolCall,
  hydratePlaygroundFromRun,
  evaluatePlaygroundOutput,
  OUTPUT_SCHEMA_PRESETS,
  validateAgainstOutputSchema,
} from '../../shared/sovereign/playgroundRunner.js';

export default async function handler(req, res) {
  const origin = req.headers?.origin || '';
  if (origin) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  const authHeader = req.headers.authorization || '';
  const supabase =
    supabaseUrl && supabaseAnonKey
      ? createClient(supabaseUrl, supabaseAnonKey, {
          global: { headers: authHeader ? { Authorization: authHeader } : {} },
        })
      : null;

  if (supabase && authHeader) {
    const { data: { user }, error: authErr } = await supabase.auth.getUser();
    if (authErr || !user) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
    }
  }

  // GET /api/admin/playground?trace_id=...&run_id=...
  if (req.method === 'GET') {
    const { trace_id: traceId, run_id: runId } = req.query || {};
    if (!supabase || (!traceId && !runId)) {
      return res.status(400).json({ error: 'Provide trace_id or run_id' });
    }
    try {
      let q = supabase.from('agent_runs').select('*').limit(1);
      if (runId) q = q.eq('run_id', runId);
      else if (traceId) q = q.eq('trace_id', traceId).order('created_at', { ascending: false });
      const { data, error } = await q;
      if (error || !data?.length) {
        return res.status(404).json({ error: error?.message || 'Trace run not found' });
      }
      return res.status(200).json(hydratePlaygroundFromRun(data[0]));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = req.body || {};
  const action = body.action || 'run_stream';

  if (action === 'step_tool') {
    try {
      const output = await executeStagingToolCall({ toolCall: body.toolCall, supabase });
      return res.status(200).json({ status: 'success', output });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  if (action === 'commit_prompt') {
    if (!supabase) {
      return res.status(200).json({ status: 'local_only', sha: Math.random().toString(16).slice(2, 9) });
    }
    try {
      const sha = Math.random().toString(16).slice(2, 9);
      const { error } = await supabase.from('prompt_registry_commits').insert({
        bundle_id: body.bundleId,
        agent_surface: body.agentSurface,
        version: body.version,
        commit_sha: sha,
        commit_message: body.commitMessage || 'Playground commit',
        messages_json: body.messages || [],
        hyperparams_json: body.hyperparams || {},
      });
      if (error) {
        return res.status(200).json({ status: 'local_fallback', sha, note: error.message });
      }
      return res.status(200).json({ status: 'committed', sha });
    } catch (err) {
      return res.status(200).json({ status: 'local_fallback', sha: Math.random().toString(16).slice(2, 9), note: err.message });
    }
  }

  if (action === 'batch_eval') {
    const {
      messages = [],
      datasetRows = [],
      columns = [],
      selectedTools = [],
      outputSchema = null,
      selectedEvaluators = [],
    } = body;

    const schemaPreset =
      typeof outputSchema === 'string' ? OUTPUT_SCHEMA_PRESETS[outputSchema]?.schema || null : outputSchema || null;

    const matrixResults = [];
    for (const row of datasetRows.slice(0, 10)) {
      const colOutputs = await Promise.all(
        columns.slice(0, 3).map(async (col) => {
          const out = await runPlaygroundColumn({
            messages,
            variables: row,
            column: col,
            selectedTools,
            outputSchema: schemaPreset,
            autoLoopTools: true,
            maxIterations: 2,
            llmCall: callServerLLM,
            supabase,
          });
          const schemaCheck = validateAgainstOutputSchema(out.content, schemaPreset);
          const evalScores = evaluatePlaygroundOutput({
            outputText: out.content,
            row,
            selectedEvaluators,
            schemaValidation: schemaCheck,
          });
          return {
            columnId: col.id,
            columnLabel: col.label,
            content: out.content,
            latencyMs: out.latencyMs,
            evalScores,
            allPassed: evalScores.every((e) => e.passed),
          };
        })
      );
      matrixResults.push({ rowId: row.id, row, columns: colOutputs });
    }
    return res.status(200).json({ status: 'completed', results: matrixResults });
  }

  // Default: Parallel SSE Streaming across up to 3 active model columns
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders?.();

  let closed = false;
  req.on?.('close', () => {
    closed = true;
  });

  const writeEvent = (evt) => {
    if (closed) return;
    try {
      res.write(`data: ${JSON.stringify(redactSecretsDeep(evt))}\n\n`);
    } catch {
      closed = true;
    }
  };

  try {
    const columns = Array.isArray(body.columns) ? body.columns.slice(0, 3) : [];
    const results = await Promise.all(
      columns.map((col) =>
        runPlaygroundColumn({
          messages: body.messages || [],
          variables: body.variables || {},
          column: col,
          selectedTools: body.selectedTools || [],
          outputSchema: body.outputSchema || null,
          autoLoopTools: Boolean(body.autoLoopTools),
          maxIterations: Number(body.maxIterations || 3),
          llmCall: callServerLLM,
          llmStream: streamServerLLM,
          supabase,
          onEvent: writeEvent,
        })
      )
    );
    writeEvent({ type: 'all_done', results });
  } catch (err) {
    writeEvent({ type: 'error', message: redactSecrets(err?.message || 'Playground execution failed') });
  } finally {
    if (!closed) {
      try {
        res.write('data: [DONE]\n\n');
        res.end();
      } catch {
        // already closed
      }
    }
  }
}
