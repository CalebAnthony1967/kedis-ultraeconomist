/**
 * Groq API Provider — Authenticated Server Proxy (/api/agent/llm)
 * Never exposes or bundles GROQ_API_KEY in browser code.
 */

import { supabase } from '@/lib/supabaseClient';

async function getAuthHeaders() {
  try {
    const { data } = await supabase.auth.getSession();
    const token = data?.session?.access_token || '';
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

/**
 * Call Groq via server-side LLM proxy with conversation history
 */
export async function callGroq(messages, options = {}) {
  try {
    const authHeaders = await getAuthHeaders();
    const response = await fetch('/api/agent/llm', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({
        provider: 'groq',
        model: options.model,
        messages,
        temperature: options.temperature ?? 0.25,
        maxTokens: options.maxTokens ?? 800,
        topP: options.topP ?? 0.95,
        stream: false,
      }),
    });

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    if (!data?.content) return null;

    return {
      content: data.content,
      usage: data.usage,
      model: data.model,
    };
  } catch (error) {
    console.error('Server Groq proxy call failed:', error?.message || 'Request failed');
    return null;
  }
}

/**
 * Stream response from Groq via authenticated server SSE proxy
 */
export async function streamGroq(messages, onChunk, options = {}) {
  try {
    const authHeaders = await getAuthHeaders();
    const response = await fetch('/api/agent/llm', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders,
      },
      body: JSON.stringify({
        provider: 'groq',
        model: options.model,
        messages,
        temperature: options.temperature ?? 0.25,
        maxTokens: options.maxTokens ?? 800,
        topP: options.topP ?? 0.95,
        stream: true,
      }),
    });

    if (!response.ok || !response.body) {
      return null;
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const frames = buffer.split('\n\n');
      buffer = frames.pop() || '';

      for (const frame of frames) {
        const line = frame.trim();
        if (!line.startsWith('data: ')) continue;
        const payload = line.slice(6).trim();
        if (!payload || payload === '[DONE]') continue;
        try {
          const parsed = JSON.parse(payload);
          if (parsed.type === 'token' && parsed.chunk) {
            onChunk?.(parsed.chunk);
          }
        } catch {
          // Ignore partial SSE frames
        }
      }
    }

    return true;
  } catch (error) {
    console.error('Server Groq stream failed:', error?.message || 'Stream failed');
    return null;
  }
}

export default { callGroq, streamGroq };
