/**
 * HuggingFace API Provider — Authenticated Server Proxy (/api/agent/llm)
 * Never exposes or bundles HF_TOKEN in browser code.
 */

import { supabase } from '@/lib/supabaseClient';

export async function callHuggingFace(messages, options = {}) {
  try {
    const { data: sessionData } = await supabase.auth.getSession();
    const token = sessionData?.session?.access_token || '';

    const response = await fetch('/api/agent/llm', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        provider: 'huggingface',
        model: options.model,
        messages,
        maxTokens: options.maxTokens ?? 800,
        temperature: options.temperature ?? 0.25,
        topP: options.topP ?? 0.9,
        stream: false,
      }),
    });

    if (!response.ok) {
      return null;
    }

    const data = await response.json();
    if (data?.content) {
      return { content: String(data.content).trim(), model: data.model || null };
    }
  } catch {
    // non-blocking proxy failure
  }

  return null;
}

export default { callHuggingFace };
