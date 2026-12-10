/**
 * ============================================================================
 * KEDIS Sovereign Server-Side LLM Gateway (Vercel Serverless)
 * ============================================================================
 * Keeps all LLM keys strictly server-side (process.env).
 * Supports Cloud APIs (Groq, Gemini, OpenAI, OpenRouter, HuggingFace Router)
 * AND optional Local vLLM / OpenVINO endpoints when LLM_MODE=local &
 * LOCAL_VLLM_ENDPOINT are configured. Supports tools, tool_choice,
 * response_format, top_p, stop, seed, automatic Groq 404 model discovery,
 * and returns rich telemetry (tokens, ttftMs, latencyMs, costUsd).
 * ============================================================================
 */

import {
  containsSecretPattern,
  createStreamingSecretFilter,
  redactSecrets,
  redactSecretsDeep,
} from '../../shared/sovereign/secretGuard.js';

function getEnv(key) {
  const val = process.env[key] || '';
  const trimmed = val.trim();
  if (!trimmed || trimmed.startsWith('gsk_PASTE') || trimmed.startsWith('hf_PASTE') || trimmed.startsWith('MY_')) {
    return '';
  }
  return trimmed;
}

/**
 * Validates that an env-supplied model name is an actual model identifier and
 * NOT an accidentally pasted API key/token (e.g. `xai-...`, `AQ....`, `gsk_...`).
 */
export function sanitizeModelName(candidate, fallback) {
  const raw = String(candidate || '').trim();
  if (!raw) return fallback;
  if (
    containsSecretPattern(raw) ||
    /^(gsk_|hf_|AIza|AQ\.|xai-|sk-|ghp_|gho_|sbp_|Bearer\s)/i.test(raw) ||
    /^gemini-(?:1\.|2\.0|2\.5)/i.test(raw) ||
    /\s/.test(raw) ||
    (!raw.includes('/') && raw.length > 60)
  ) {
    return fallback;
  }
  return raw;
}

export function getAvailableProviders() {
  return {
    gemini: Boolean(getEnv('GEMINI_API_KEY') || getEnv('GOOGLE_API_KEY')),
    groq: Boolean(getEnv('GROQ_API_KEY')),
    openrouter: Boolean(getEnv('OPENROUTER_API_KEY')),
    huggingface: Boolean(getEnv('HF_TOKEN')),
    openai: Boolean(getEnv('OPENAI_API_KEY')),
    local: process.env.LLM_MODE?.toLowerCase() === 'local' && Boolean(process.env.LOCAL_VLLM_ENDPOINT),
  };
}

// Generous free-tier model pools ordered by capability + rate-limit headroom
const GEMINI_FREE_MODELS = [
  'gemini-2.5-flash',
  'gemini-3.5-flash',
  'gemini-3.5-flash-lite',
  'gemini-2.0-flash',
  'gemini-1.5-flash',
  'gemini-3.1-flash-lite',
  'gemini-flash-lite-latest',
  'gemini-flash-latest',
];

const GROQ_PREFERRED_MODELS = [
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'qwen/qwen3-32b',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'openai/gpt-oss-120b',
];

const OPENROUTER_FREE_MODELS = [
  'meta-llama/llama-3.3-70b-instruct:free',
  'google/gemma-3-27b-it:free',
  'mistralai/mistral-small-3.1-24b-instruct:free',
  'qwen/qwen3-235b-a22b:free',
];

const HF_FREE_MODELS = [
  'Qwen/Qwen2.5-72B-Instruct',
  'meta-llama/Llama-3.1-8B-Instruct',
  'mistralai/Mistral-7B-Instruct-v0.3',
];

const groqModelsCache = new Map();
// Tracks exhausted / rate-limited provider+model keys: key -> expiresAtMs
const cooldownMap = new Map();

function getCooldownKey(provider, model = '*') {
  return `${provider}::${model}`;
}

function isCoolingDown(provider, model = '*') {
  const now = Date.now();
  for (const key of [getCooldownKey(provider, '*'), getCooldownKey(provider, model)]) {
    const until = cooldownMap.get(key);
    if (until && until > now) return true;
    if (until && until <= now) cooldownMap.delete(key);
  }
  return false;
}

function setCooldown(provider, model, durationMs) {
  cooldownMap.set(getCooldownKey(provider, model || '*'), Date.now() + durationMs);
}

async function discoverGroqFallbackModel(apiKey, excludedModels = new Set()) {
  const cacheKey = apiKey.slice(-8);
  const now = Date.now();
  let modelIds = null;

  const cached = groqModelsCache.get(cacheKey);
  if (cached && now - cached.ts < 300000) {
    modelIds = cached.models;
  } else {
    try {
      const resp = await fetch('https://api.groq.com/openai/v1/models', {
        headers: { Authorization: `Bearer ${apiKey}` },
        signal: AbortSignal.timeout(3500),
      });
      if (resp.ok) {
        const json = await resp.json();
        modelIds = (json?.data || [])
          .map((m) => String(m?.id || ''))
          .filter((id) => id && !/(whisper|tts|guard|embed|distil|playai|orpheus|safeguard)/i.test(id));
        groqModelsCache.set(cacheKey, { ts: now, models: modelIds });
      }
    } catch {
      // ignore network error and fall back to static list
    }
  }

  const candidates = Array.isArray(modelIds) && modelIds.length > 0 ? modelIds : GROQ_PREFERRED_MODELS;
  for (const preferred of GROQ_PREFERRED_MODELS) {
    if (!excludedModels.has(preferred) && !isCoolingDown('groq', preferred) && candidates.includes(preferred)) {
      return preferred;
    }
  }
  const remaining = candidates.find((id) => !excludedModels.has(id) && !isCoolingDown('groq', id));
  return remaining || null;
}

function estimateCostUsd(model, inputTokens = 0, outputTokens = 0) {
  const m = String(model || '').toLowerCase();
  if ((m.includes('qwen') && m.includes('local')) || m.includes(':free')) return 0;
  if (m.includes('gpt-4o-mini') || m.includes('gemini')) {
    return Number((((inputTokens * 0.15) + (outputTokens * 0.6)) / 1_000_000).toFixed(6));
  }
  if (m.includes('llama-3.3-70b')) {
    return Number((((inputTokens * 0.59) + (outputTokens * 0.79)) / 1_000_000).toFixed(6));
  }
  return Number((((inputTokens * 0.25) + (outputTokens * 0.4)) / 1_000_000).toFixed(6));
}

function estimateTokens(textOrMessages) {
  const str = typeof textOrMessages === 'string' ? textOrMessages : JSON.stringify(textOrMessages || '');
  return Math.max(1, Math.ceil(str.length / 4));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchWithRetry(url, init, { timeoutMs = 12000, retries = 0 } = {}) {
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      const resp = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
      // Never retry auth (401/403), billing (402), client bad request (400/404), or rate limit (429) — fail over immediately
      if (resp.ok || resp.status < 500 || attempt === retries) {
        return resp;
      }
      lastError = new Error(`HTTP ${resp.status}`);
    } catch (err) {
      lastError = err;
      if (attempt === retries) throw err;
    }
    await sleep(300 * (attempt + 1));
  }
  throw lastError || new Error('Request failed');
}

function sanitizeMessagesForProvider(messages = [], provider = '') {
  if (provider === 'gemini') return messages;
  return (messages || []).map((msg) => {
    if (!Array.isArray(msg?.tool_calls)) return msg;
    return {
      ...msg,
      tool_calls: msg.tool_calls.map((tc) => {
        if (!tc || typeof tc !== 'object' || !('extra_content' in tc)) return tc;
        const { extra_content: _ignored, ...rest } = tc;
        return rest;
      }),
    };
  });
}

function buildProviderRequestBody(messages, options = {}, modelName, provider = '') {
  const body = {
    model: modelName,
    messages: sanitizeMessagesForProvider(messages, provider),
    temperature: options.temperature ?? 0.25,
    max_tokens: options.maxTokens ?? 1100,
  };
  if (typeof options.topP === 'number') body.top_p = options.topP;
  if (Array.isArray(options.stop) && options.stop.length > 0) body.stop = options.stop;
  if (typeof options.seed === 'number' && Number.isFinite(options.seed)) body.seed = options.seed;
  if (Array.isArray(options.tools) && options.tools.length > 0) {
    body.tools = options.tools;
    if (options.toolChoice) {
      body.tool_choice = options.toolChoice;
    }
  }
  if (options.responseFormat) {
    body.response_format = options.responseFormat;
  }
  if (options.stream) {
    body.stream = true;
  }
  return body;
}

function resolveProviderTarget(options = {}) {
  const requestedProvider = String(options.provider || '').toLowerCase();
  const groqKey = getEnv('GROQ_API_KEY');
  const geminiKey = getEnv('GEMINI_API_KEY') || getEnv('GOOGLE_API_KEY');
  const openrouterKey = getEnv('OPENROUTER_API_KEY');
  const hfToken = getEnv('HF_TOKEN');
  const openaiKey = getEnv('OPENAI_API_KEY');
  const localEndpoint = process.env.LOCAL_VLLM_ENDPOINT || '';

  const defaultGeminiModel = sanitizeModelName(getEnv('GEMINI_MODEL'), GEMINI_FREE_MODELS[0]);
  const defaultGroqModel = sanitizeModelName(
    getEnv('GROQ_MODEL') || getEnv('CLOUD_ECONOMIST_MODEL') || getEnv('CLOUD_LLM_MODEL'),
    GROQ_PREFERRED_MODELS[0]
  );
  const defaultOpenRouterModel = sanitizeModelName(
    getEnv('OPENROUTER_MODEL'),
    OPENROUTER_FREE_MODELS[0]
  );
  const safeRequestedModel = sanitizeModelName(options.model, '');

  const targets = [];

  if (requestedProvider === 'local') {
    if (localEndpoint) {
      targets.push({
        provider: 'local_vllm',
        url: localEndpoint,
        apiKey: process.env.LOCAL_VLLM_API_KEY || 'local-sovereign',
        models: [safeRequestedModel || sanitizeModelName(process.env.LOCAL_MODEL_NAME, 'Qwen/Qwen2.5-32B-Instruct')],
      });
    }
    return targets;
  }

  if (requestedProvider === 'gemini' && geminiKey) {
    targets.push({
      provider: 'gemini',
      url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
      apiKey: geminiKey,
      models: [safeRequestedModel || defaultGeminiModel, ...GEMINI_FREE_MODELS],
    });
  } else if (requestedProvider === 'groq' && groqKey) {
    targets.push({
      provider: 'groq',
      url: 'https://api.groq.com/openai/v1/chat/completions',
      apiKey: groqKey,
      models: [safeRequestedModel || defaultGroqModel, ...GROQ_PREFERRED_MODELS],
    });
  } else if (requestedProvider === 'openrouter' && openrouterKey) {
    targets.push({
      provider: 'openrouter',
      url: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: openrouterKey,
      models: [safeRequestedModel || defaultOpenRouterModel, ...OPENROUTER_FREE_MODELS],
    });
  } else if (requestedProvider === 'huggingface' && hfToken) {
    targets.push({
      provider: 'huggingface',
      url: 'https://router.huggingface.co/v1/chat/completions',
      apiKey: hfToken,
      models: [safeRequestedModel || HF_FREE_MODELS[0], ...HF_FREE_MODELS],
    });
  } else if (requestedProvider === 'openai' && openaiKey) {
    targets.push({
      provider: 'openai',
      url: 'https://api.openai.com/v1/chat/completions',
      apiKey: openaiKey,
      models: [safeRequestedModel || 'gpt-4o-mini'],
    });
  }

  // Default generous free-tier-first fallback chain:
  // 1. Gemini Free Tier (1M TPM / high RPD)
  // 2. Groq Free Tier (multi-model rotation across 70B, 8B-instant, Llama-4 Scout, Qwen3-32B)
  // 3. OpenRouter `:free` models
  // 4. HuggingFace Router
  // 5. OpenAI (paid fallback only if configured & funded)
  if (targets.length === 0) {
    if (geminiKey) {
      targets.push({
        provider: 'gemini',
        url: 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions',
        apiKey: geminiKey,
        models: [
          ...(safeRequestedModel && safeRequestedModel.includes('gemini') ? [safeRequestedModel] : []),
          defaultGeminiModel,
          ...GEMINI_FREE_MODELS,
        ],
      });
    }
    if (groqKey) {
      targets.push({
        provider: 'groq',
        url: 'https://api.groq.com/openai/v1/chat/completions',
        apiKey: groqKey,
        models: [
          ...(safeRequestedModel && !safeRequestedModel.includes('gemini') && !safeRequestedModel.includes(':free')
            ? [safeRequestedModel]
            : []),
          defaultGroqModel,
          ...GROQ_PREFERRED_MODELS,
        ],
      });
    }
    if (openrouterKey) {
      targets.push({
        provider: 'openrouter',
        url: 'https://openrouter.ai/api/v1/chat/completions',
        apiKey: openrouterKey,
        models: [defaultOpenRouterModel, ...OPENROUTER_FREE_MODELS],
      });
    }
    if (hfToken) {
      targets.push({
        provider: 'huggingface',
        url: 'https://router.huggingface.co/v1/chat/completions',
        apiKey: hfToken,
        models: [...HF_FREE_MODELS],
      });
    }
    if (openaiKey) {
      targets.push({
        provider: 'openai',
        url: 'https://api.openai.com/v1/chat/completions',
        apiKey: openaiKey,
        models: ['gpt-4o-mini'],
      });
    }
  }

  return targets.map((t) => ({
    ...t,
    models: [...new Set(t.models.filter(Boolean))],
  }));
}

function classifyFailureCooldown(status, errText = '') {
  const lower = String(errText || '').toLowerCase();
  if (status === 402 || /pre-?paid credits|no credits|insufficient_quota|exceeded your current quota|billing/i.test(lower)) {
    return { scope: 'provider', durationMs: 10 * 60 * 1000 }; // 10m skip unfunded provider
  }
  if (status === 401) {
    return { scope: 'provider', durationMs: 5 * 60 * 1000 }; // 5m skip invalid key
  }
  if (status === 403) {
    if (/invalid.?key|unauthorized|expired|api_key_invalid|has not been used/i.test(lower)) {
      return { scope: 'provider', durationMs: 5 * 60 * 1000 };
    }
    return { scope: 'model', durationMs: 5 * 60 * 1000 }; // model-level restriction shouldn't poison entire provider
  }
  if (status === 429) {
    return { scope: 'model', durationMs: 45 * 1000 }; // 45s skip rate-limited model, try next model
  }
  if (status === 503 || /high demand|overloaded|unavailable/i.test(lower)) {
    return { scope: 'model', durationMs: 30 * 1000 }; // 30s skip temporarily overloaded model
  }
  if (status === 404 || (status === 400 && /no longer available|deprecated|model|not_found|does not exist|not supported/i.test(lower))) {
    return { scope: 'model', durationMs: 10 * 60 * 1000 };
  }
  return null;
}

export async function callServerLLM(messages, options = {}) {
  const startedAt = Date.now();
  const targets = resolveProviderTarget(options);
  const errors = [];

  if (String(options.provider || '').toLowerCase() === 'local' && targets.length === 0) {
    return {
      content: null,
      toolCalls: [],
      error: 'Local vLLM/OpenVINO pipeline is in standby (LLM_MODE=cloud). Uncomment # [LOCAL_LLM_PIPELINE] in backend/app/harness/llm_provider.py and set LOCAL_VLLM_ENDPOINT to activate.',
    };
  }

  for (const target of targets) {
    if (isCoolingDown(target.provider, '*')) {
      errors.push(`${target.provider} skipped (quota/auth cooldown)`);
      continue;
    }

    const triedModels = new Set();
    const queue = [...target.models];
    let attempts = 0;
    const maxAttempts = target.provider === 'groq' || target.provider === 'gemini' ? 4 : target.provider === 'openrouter' ? 3 : 2;

    while (queue.length > 0 && attempts < maxAttempts) {
      const currentModel = queue.shift();
      if (!currentModel || triedModels.has(currentModel) || isCoolingDown(target.provider, currentModel)) {
        continue;
      }
      triedModels.add(currentModel);
      attempts++;

      try {
        const body = buildProviderRequestBody(messages, options, currentModel, target.provider);
        const resp = await fetchWithRetry(
          target.url,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${target.apiKey}`,
            },
            body: JSON.stringify(body),
          },
          { timeoutMs: 12000, retries: 0 }
        );
        if (resp.ok) {
          const data = await resp.json();
          const choice = data?.choices?.[0] || {};
          const msg = choice.message || {};
          const rawContent = typeof msg.content === 'string' ? msg.content.trim() : '';
          const content = redactSecrets(rawContent);
          const toolCalls = Array.isArray(msg.tool_calls) ? redactSecretsDeep(msg.tool_calls) : [];
          const inputTokens = data?.usage?.prompt_tokens ?? estimateTokens(messages);
          const outputTokens = data?.usage?.completion_tokens ?? estimateTokens(content || JSON.stringify(toolCalls));
          const latencyMs = Date.now() - startedAt;

          if (content || toolCalls.length > 0) {
            return {
              content,
              toolCalls,
              finishReason: choice.finish_reason || (toolCalls.length > 0 ? 'tool_calls' : 'stop'),
              provider: target.provider,
              model: data?.model || currentModel,
              usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
              ttftMs: latencyMs,
              latencyMs,
              costUsd: estimateCostUsd(currentModel, inputTokens, outputTokens),
            };
          }
          errors.push(`${target.provider} (${currentModel}) returned empty response`);
          continue;
        } else {
          const errText = redactSecrets(await resp.text().catch(() => ''));
          errors.push(`${target.provider} (${currentModel}) ${resp.status}${errText ? `: ${errText.slice(0, 100)}` : ''}`);

          const cd = classifyFailureCooldown(resp.status, errText);
          if (cd) {
            setCooldown(target.provider, cd.scope === 'provider' ? '*' : currentModel, cd.durationMs);
            if (cd.scope === 'provider') {
              break; // Skip directly to next provider
            }
          }

          if (
            target.provider === 'groq' &&
            (resp.status === 404 || resp.status === 429 || (resp.status === 400 && /model|does not exist|not_found|not supported/i.test(errText)))
          ) {
            const nextModel = await discoverGroqFallbackModel(target.apiKey, triedModels);
            if (nextModel && !queue.includes(nextModel)) {
              queue.push(nextModel);
            }
          }
        }
      } catch (e) {
        errors.push(`${target.provider} (${currentModel}): ${redactSecrets(e.message)}`);
      }
    }

    if (attempts === 0) {
      errors.push(`${target.provider} (all models in temporary cooldown)`);
    }
  }

  return {
    content: null,
    toolCalls: [],
    error: errors.length > 0 ? redactSecrets(errors.join('; ')) : 'No free/active LLM provider configured on server (using deterministic KEDIS synthesis)',
  };
}

export async function streamServerLLM(messages, onChunk, options = {}) {
  const startedAt = Date.now();
  let ttftMs = null;
  const targets = resolveProviderTarget(options);

  if (String(options.provider || '').toLowerCase() === 'local' && targets.length === 0) {
    return {
      content: null,
      toolCalls: [],
      error: 'Local vLLM/OpenVINO pipeline is not enabled in this cloud sandbox (LLM_MODE=cloud).',
    };
  }

  if (!(Array.isArray(options.tools) && options.tools.length > 0)) {
    for (const target of targets) {
      if (isCoolingDown(target.provider, '*')) continue;
      const candidateModels = target.models
        .filter((m) => !isCoolingDown(target.provider, m))
        .slice(0, 3);
      if (candidateModels.length === 0) continue;

      for (const candidateModel of candidateModels) {
        if (isCoolingDown(target.provider, '*') || isCoolingDown(target.provider, candidateModel)) continue;
        try {
          const body = buildProviderRequestBody(messages, { ...options, stream: true }, candidateModel, target.provider);
          const resp = await fetchWithRetry(
            target.url,
            {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${target.apiKey}`,
              },
              body: JSON.stringify(body),
            },
            { timeoutMs: 14000, retries: 0 }
          );

          if (resp.ok && resp.body) {
            const reader = resp.body.getReader();
            const decoder = new TextDecoder();
            const streamFilter = createStreamingSecretFilter((safeDelta) => {
              onChunk?.(safeDelta);
            });
            let buffer = '';
            let fullText = '';
            let finishReason = 'stop';

            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() || '';
              for (const line of lines) {
                if (!line.startsWith('data: ')) continue;
                const raw = line.slice(6).trim();
                if (!raw || raw === '[DONE]') continue;
                try {
                  const parsed = JSON.parse(raw);
                  const choice = parsed?.choices?.[0];
                  if (choice?.finish_reason) finishReason = choice.finish_reason;
                  const delta = choice?.delta?.content;
                  if (delta) {
                    if (ttftMs === null) ttftMs = Date.now() - startedAt;
                    fullText += delta;
                    streamFilter.push(delta);
                  }
                } catch {
                  // ignore partial frame
                }
              }
            }
            streamFilter.flush();
            const safeFullText = redactSecrets(fullText).trim();
            if (safeFullText) {
              const latencyMs = Date.now() - startedAt;
              const inputTokens = estimateTokens(messages);
              const outputTokens = estimateTokens(safeFullText);
              return {
                content: safeFullText,
                toolCalls: [],
                finishReason,
                provider: target.provider,
                model: candidateModel,
                usage: { inputTokens, outputTokens, totalTokens: inputTokens + outputTokens },
                ttftMs: ttftMs ?? latencyMs,
                latencyMs,
                costUsd: estimateCostUsd(candidateModel, inputTokens, outputTokens),
              };
            }
          } else {
            const errText = redactSecrets(await resp.text().catch(() => ''));
            const cd = classifyFailureCooldown(resp.status, errText);
            if (cd) {
              setCooldown(target.provider, cd.scope === 'provider' ? '*' : candidateModel, cd.durationMs);
              if (cd.scope === 'provider') {
                break;
              }
            }
          }
        } catch {
          // try next model or streaming target
        }
      }
    }
  }

  const fallbackRes = await callServerLLM(messages, options);
  if (fallbackRes?.content || fallbackRes?.toolCalls?.length > 0) {
    if (fallbackRes.content) onChunk?.(redactSecrets(fallbackRes.content));
    return fallbackRes;
  }
  return fallbackRes;
}

/**
 * Generates a normalized 384-dim query embedding server-side for pgvector RPCs
 * (`search_indicators_scoped`, `search_kippra_repo_hybrid`). Returns null if
 * no embedding provider is reachable so lexical/BM25 retrieval proceeds safely.
 */
export async function generateServerEmbedding(text, { dimensions = 384 } = {}) {
  const input = String(text || '').trim();
  if (!input) return null;

  const geminiKey = getEnv('GEMINI_API_KEY') || getEnv('GOOGLE_API_KEY');
  const openaiKey = getEnv('OPENAI_API_KEY');
  const hfToken = getEnv('HF_TOKEN');

  if (geminiKey) {
    try {
      const resp = await fetchWithRetry(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-001:embedContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: 'models/gemini-embedding-001',
            content: { parts: [{ text: input.slice(0, 2000) }] },
            outputDimensionality: dimensions,
          }),
        },
        { timeoutMs: 8000, retries: 0 }
      );
      if (resp.ok) {
        const json = await resp.json();
        const values = json?.embedding?.values;
        if (Array.isArray(values) && values.length === dimensions) {
          return values;
        }
      }
    } catch {
      // Fall through to next provider
    }
  }

  if (openaiKey) {
    try {
      const resp = await fetchWithRetry(
        'https://api.openai.com/v1/embeddings',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${openaiKey}`,
          },
          body: JSON.stringify({
            model: 'text-embedding-3-small',
            input: input.slice(0, 2000),
            dimensions,
          }),
        },
        { timeoutMs: 8000, retries: 0 }
      );
      if (resp.ok) {
        const json = await resp.json();
        const vec = json?.data?.[0]?.embedding;
        if (Array.isArray(vec) && vec.length === dimensions) {
          return vec;
        }
      }
    } catch {
      // Fall through to next provider
    }
  }

  if (hfToken) {
    try {
      const model = getEnv('CLOUD_EMBEDDING_MODEL') || 'sentence-transformers/all-MiniLM-L6-v2';
      const resp = await fetchWithRetry(
        `https://router.huggingface.co/hf-inference/models/${model}/pipeline/feature-extraction`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${hfToken}`,
          },
          body: JSON.stringify({ inputs: input.slice(0, 1000) }),
        },
        { timeoutMs: 8000, retries: 0 }
      );
      if (resp.ok) {
        const vec = await resp.json();
        const flat = Array.isArray(vec?.[0]) ? vec[0] : vec;
        if (Array.isArray(flat) && flat.length === dimensions) {
          return flat;
        }
      }
    } catch {
      // Gracefully fall back to lexical search
    }
  }

  return null;
}

