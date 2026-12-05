/**
 * ============================================================================
 * Vercel Serverless Authenticated LLM Proxy: /api/agent/llm
 * ============================================================================
 * Replaces all direct browser-side calls that previously used VITE_GROQ_API_KEY
 * or VITE_HF_TOKEN. All provider secrets stay strictly server-side in process.env
 * and streamed/returned content passes through StreamSecretBuffer + Secret Guard.
 * ============================================================================
 */

import { createClient } from '@supabase/supabase-js';
import { callServerLLM, streamServerLLM } from '../_lib/llmGateway.js';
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
  const authHeader = req.headers.authorization || '';

  if (supabaseUrl && supabaseAnonKey) {
    if (!authHeader) {
      return res.status(401).json({ error: 'Authentication required to access server LLM gateway.' });
    }
    const supabase = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: authHeader } },
    });
    const {
      data: { user },
      error: authErr,
    } = await supabase.auth.getUser();
    if (authErr || !user) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
    }
  } else if (process.env.NODE_ENV === 'production') {
    return res.status(503).json({ error: 'Server authentication configuration is incomplete.' });
  }

  const {
    messages,
    provider,
    model,
    temperature = 0.25,
    maxTokens = 900,
    topP,
    tools,
    toolChoice,
    stream = false,
  } = req.body || {};

  if (!Array.isArray(messages) || messages.length === 0 || messages.length > 24) {
    return res.status(400).json({ error: 'Provide between 1 and 24 chat messages.' });
  }

  const allowedRoles = new Set(['system', 'user', 'assistant', 'tool']);
  const safeMessages = messages.map((m) => ({
    role: allowedRoles.has(m?.role) ? m.role : 'user',
    content: redactSecrets(String(m?.content || '').slice(0, 24000)),
    ...(m?.tool_call_id ? { tool_call_id: String(m.tool_call_id).slice(0, 128) } : {}),
    ...(Array.isArray(m?.tool_calls) ? { tool_calls: redactSecretsDeep(m.tool_calls) } : {}),
  }));

  // Strip any open-web search tool declarations at the proxy boundary
  const safeTools = Array.isArray(tools)
    ? tools.filter((t) => {
        const fnName = String(t?.function?.name || t?.name || '').toLowerCase();
        return fnName && !fnName.includes('web_search') && !fnName.includes('google_search');
      })
    : undefined;

  const parsedTemp = Number(temperature);
  const parsedMaxTokens = Number(maxTokens);

  const safeOptions = {
    provider: typeof provider === 'string' ? provider : undefined,
    model: typeof model === 'string' ? model : undefined,
    temperature: Number.isFinite(parsedTemp) ? Math.min(Math.max(parsedTemp, 0), 1.2) : 0.25,
    maxTokens: Number.isFinite(parsedMaxTokens) ? Math.min(Math.max(parsedMaxTokens, 32), 4096) : 900,
    ...(typeof topP === 'number' && Number.isFinite(topP)
      ? { topP: Math.min(Math.max(topP, 0), 1) }
      : {}),
    ...(safeTools && safeTools.length > 0 ? { tools: safeTools } : {}),
    ...(toolChoice ? { toolChoice } : {}),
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
    const writeEvent = (evt) => {
      if (closed) return;
      try {
        res.write(`data: ${JSON.stringify(redactSecretsDeep(evt))}\n\n`);
      } catch {
        closed = true;
      }
    };

    try {
      const result = await streamServerLLM(
        safeMessages,
        (chunk) => {
          const safeChunk = secretBuffer.push(chunk);
          if (safeChunk) {
            writeEvent({ type: 'token', chunk: safeChunk });
          }
        },
        safeOptions
      );

      const trailingChunk = secretBuffer.flush();
      if (trailingChunk) {
        writeEvent({ type: 'token', chunk: trailingChunk });
      }

      if (result?.error && !result?.content) {
        writeEvent({ type: 'error', message: redactSecrets(result.error) });
      } else {
        writeEvent({
          type: 'done',
          content: redactSecrets(result?.content || ''),
          model: result?.model || safeOptions.model || null,
          provider: result?.provider || null,
          usage: result?.usage || null,
        });
      }
    } catch (err) {
      writeEvent({ type: 'error', message: redactSecrets(err?.message || 'LLM stream failed') });
    } finally {
      if (!closed) {
        try {
          res.write('data: [DONE]\n\n');
          res.end();
        } catch {
          // ignore
        }
      }
    }
    return;
  }

  try {
    const result = await callServerLLM(safeMessages, safeOptions);
    const toolCalls = result?.toolCalls || result?.tool_calls || [];
    if (!result || (result.error && !result.content && toolCalls.length === 0)) {
      return res.status(502).json({
        error: redactSecrets(result?.error || 'Server LLM provider unavailable'),
      });
    }
    return res.status(200).json({
      content: redactSecrets(result.content || ''),
      ...(Array.isArray(toolCalls) && toolCalls.length > 0
        ? { tool_calls: redactSecretsDeep(toolCalls) }
        : {}),
      model: result.model || null,
      provider: result.provider || null,
      usage: result.usage || null,
    });
  } catch (err) {
    return res.status(500).json({ error: redactSecrets(err?.message || 'LLM request failed') });
  }
}