/**
 * ============================================================================
 * Vercel Serverless SSE Endpoint: /api/agent/stream
 * ============================================================================
 * Executes the unified KEDIS Sovereign Agent for both Data Explorer and
 * AlphaEconomist Copilot, forwarding the caller's Supabase JWT for strict RLS.
 * Enforces zero secret/API-key leakage across streamed tokens, SSE events,
 * error messages, and JSON responses.
 * ============================================================================
 */

import { createClient } from '@supabase/supabase-js';
import { runSovereignAgent } from '../../shared/sovereign/engine.js';
import { callServerLLM, streamServerLLM, generateServerEmbedding } from '../_lib/llmGateway.js';
import {
  StreamSecretBuffer,
  redactSecrets,
  redactSecretsDeep,
} from '../../shared/sovereign/secretGuard.js';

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
    return res.status(500).json({ error: 'Supabase environment variables are missing on server.' });
  }

  const authHeader = req.headers.authorization || '';
  const supabase = createClient(supabaseUrl, supabaseAnonKey, {
    global: {
      headers: authHeader ? { Authorization: authHeader } : {},
    },
  });

  if (authHeader) {
    try {
      const authRes = await Promise.race([
        supabase.auth.getUser(),
        new Promise((_, reject) => setTimeout(() => reject(new Error('Auth lookup timeout')), 3500)),
      ]);
      const {
        data: { user },
        error: authErr,
      } = authRes || {};
      if (authErr || !user) {
        return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
      }
    } catch (authCheckErr) {
      if (/timeout/i.test(authCheckErr?.message || '')) {
        if (process.env.NODE_ENV === 'production') {
          return res.status(401).json({ error: 'Unauthorized: Authentication verification timed out.' });
        }
      } else {
        return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
      }
    }
  } else if (process.env.NODE_ENV === 'production') {
    return res.status(401).json({ error: 'Unauthorized: Authentication token required.' });
  }

  const {
    query = '',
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
    sandboxFiles = [],
    stream = true,
  } = req.body || {};

  const safeQuery = redactSecrets(String(query || ''));
  const safeHistory = redactSecretsDeep(Array.isArray(history) ? history : []);
  const safeSandboxFiles = redactSecretsDeep(Array.isArray(sandboxFiles) ? sandboxFiles : []);
  const safeWorkingMemory = redactSecretsDeep(workingMemory || working_memory || null);
  const safeConversationGraph = redactSecretsDeep(conversationGraph || conversation_graph || safeWorkingMemory?.conversationGraph || null);
  const safeClarificationReply = redactSecretsDeep(clarificationReply || clarification_reply || null);
  const safeActiveArtifacts = redactSecretsDeep(activeArtifacts || active_artifacts || null);
  const safeUiFilters = {
    ...redactSecretsDeep(uiFilters && typeof uiFilters === 'object' ? uiFilters : {}),
    useVerifiedWeb: false,
  };

  if (stream) {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('Content-Encoding', 'identity');
    res.flushHeaders?.();

    let closed = false;
    req.on?.('close', () => {
      closed = true;
    });

    const secretBuffer = new StreamSecretBuffer();

    const writeRawEvent = (evt) => {
      if (closed) return;
      try {
        const sanitized = redactSecretsDeep(evt);
        res.write(`data: ${JSON.stringify(sanitized)}\n\n`);
      } catch {
        closed = true;
      }
    };

    try {
      res.write(`: stream-open\n\n`);
    } catch {
      closed = true;
    }

    writeRawEvent({
      type: 'step',
      stage: 'connect',
      label: 'Connected to KEDIS Alpha Economist Agent...',
      status: 'completed',
    });

    const handleAgentEvent = (evt) => {
      if (closed || !evt || typeof evt !== 'object') return;

      if (evt.type === 'token' && typeof evt.chunk === 'string') {
        const flushedChunk = secretBuffer.push(evt.chunk);
        if (flushedChunk) {
          writeRawEvent({ ...evt, chunk: flushedChunk });
        }
        return;
      }

      if (evt.type === 'reset_stream') {
        secretBuffer.clear();
        writeRawEvent(evt);
        return;
      }

      if (evt.type === 'done') {
        const tail = secretBuffer.flush();
        if (tail) {
          writeRawEvent({ type: 'token', chunk: tail });
        }
        const safePayload = evt.payload ? redactSecretsDeep(evt.payload) : evt.payload;
        writeRawEvent({ ...evt, payload: safePayload });
        return;
      }

      if (evt.type === 'error') {
        const tail = secretBuffer.flush();
        if (tail) {
          writeRawEvent({ type: 'token', chunk: tail });
        }
        writeRawEvent({
          ...evt,
          message: redactSecrets(evt.message || 'KEDIS Alpha Economist execution failed'),
        });
        return;
      }

      writeRawEvent(evt);
    };

    const heartbeat = setInterval(() => {
      if (closed) return;
      try {
        res.write(`: keep-alive ${Date.now()}\n\n`);
      } catch {
        closed = true;
      }
    }, 8000);

    try {
      await runSovereignAgent({
        query: safeQuery,
        history: safeHistory,
        surface,
        uiFilters: safeUiFilters,
        language,
        threadId,
        workingMemory: safeWorkingMemory,
        conversationGraph: safeConversationGraph,
        clarificationReply: safeClarificationReply,
        activeArtifacts: safeActiveArtifacts,
        sandboxFiles: safeSandboxFiles,
        supabase,
        llmCall: callServerLLM,
        llmStream: streamServerLLM,
        embedQuery: generateServerEmbedding,
        onEvent: handleAgentEvent,
      });

      const remaining = secretBuffer.flush();
      if (remaining) {
        writeRawEvent({ type: 'token', chunk: remaining });
      }
    } catch (err) {
      const remaining = secretBuffer.flush();
      if (remaining) {
        writeRawEvent({ type: 'token', chunk: remaining });
      }
      writeRawEvent({
        type: 'error',
        message: redactSecrets(err?.message || 'KEDIS Alpha Economist execution failed'),
      });
    } finally {
      clearInterval(heartbeat);
      if (!closed) {
        try {
          res.write('data: [DONE]\n\n');
          res.end();
        } catch {
          // already closed
        }
      }
    }
    return;
  }

  try {
    const result = await runSovereignAgent({
      query: safeQuery,
      history: safeHistory,
      surface,
      uiFilters: safeUiFilters,
      language,
      threadId,
      workingMemory: safeWorkingMemory,
      conversationGraph: safeConversationGraph,
      clarificationReply: safeClarificationReply,
      activeArtifacts: safeActiveArtifacts,
      sandboxFiles: safeSandboxFiles,
      supabase,
      llmCall: callServerLLM,
      embedQuery: generateServerEmbedding,
    });
    return res.status(200).json(redactSecretsDeep(result));
  } catch (err) {
    return res.status(500).json({ error: redactSecrets(err?.message || 'KEDIS Alpha Economist execution failed') });
  }
}