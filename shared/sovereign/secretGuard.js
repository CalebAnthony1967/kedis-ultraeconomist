/**
 * ============================================================================
 * KEDIS Sovereign Secret Guard — Stream & Payload API Key Redaction
 * ============================================================================
 * Prevents accidental exposure or SSE streaming of API keys, bearer tokens,
 * provider credentials, or inline environment secrets across agent traces,
 * LLM streams, tool outputs, and error payloads.
 * ============================================================================
 */

const REDACTED_TOKEN = '[REDACTED_API_KEY]';

const SECRET_PATTERNS = [
  // Provider prefixes
  /\bgsk_[A-Za-z0-9_-]{16,}\b/g,
  /\bhf_[A-Za-z0-9_-]{16,}\b/g,
  /\bAIza[0-9A-Za-z_-]{20,}\b/g,
  /\bAQ\.[0-9A-Za-z_-]{20,}\b/g,
  /\bxai-[A-Za-z0-9_-]{16,}\b/g,
  /\bsk-(?:proj-|svcacct-|live-|test-|ant-[a-z0-9-]+-|or-v1-)?[A-Za-z0-9_-]{16,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{22,}\b/g,
  /\bsbp_[A-Za-z0-9]{20,}\b/g,
  /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  // Bearer headers & JWT-like bearer tokens
  /\b(Authorization\s*:\s*Bearer\s+)[A-Za-z0-9._~+/-]{16,}=*/gi,
  /\b(Bearer\s+)(?:gsk_|hf_|AIza|AQ\.|xai-|sk-|ghp_|eyJ)[A-Za-z0-9._~+/-]{12,}=*/gi,
  // Named env/config assignments
  /\b((?:GROQ_API_KEY|VITE_GROQ_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|HF_TOKEN|VITE_HF_TOKEN|OPENAI_API_KEY|OPENROUTER_API_KEY|XAI_API_KEY|CLOUD_LLM_API_KEY|SUPABASE_SERVICE_ROLE_KEY|LOCAL_VLLM_API_KEY|MINIO_SECRET_KEY|DATABASE_URL|api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*["']?)([A-Za-z0-9._:/@+-]{12,})(["']?)/gi,
];

const SENSITIVE_OBJECT_KEY_REGEX =
  /^(api_?key|secret|password|authorization|hf_token|vite_hf_token|groq_api_key|vite_groq_api_key|gemini_api_key|google_api_key|openai_api_key|openrouter_api_key|xai_api_key|cloud_llm_api_key|supabase_service_role_key|local_vllm_api_key|minio_secret_key|database_url)$/i;

// Partial prefix markers that could split across streaming chunks
const PARTIAL_PREFIX_REGEX =
  /(?:gsk_|hf_|AIza|AQ\.|xai-|sk-|ghp_|gho_|github_pat_|sbp_|xox[baprs]-|AKIA|Bearer\s+|(?:GROQ_API_KEY|VITE_GROQ_API_KEY|GEMINI_API_KEY|GOOGLE_API_KEY|HF_TOKEN|VITE_HF_TOKEN|OPENAI_API_KEY|OPENROUTER_API_KEY|XAI_API_KEY|CLOUD_LLM_API_KEY|SUPABASE_SERVICE_ROLE_KEY|LOCAL_VLLM_API_KEY|MINIO_SECRET_KEY|DATABASE_URL|api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*["']?)[A-Za-z0-9._~+/"'=-]{0,60}$/i;

export function containsSecretPattern(text) {
  if (typeof text !== 'string' || !text) return false;
  for (const rx of SECRET_PATTERNS) {
    const testRx = new RegExp(rx.source, rx.flags.replace('g', ''));
    if (testRx.test(text)) {
      return true;
    }
  }
  return false;
}

export function redactSecrets(text) {
  if (typeof text !== 'string' || !text) return text;
  let out = text;
  for (const rx of SECRET_PATTERNS) {
    const replaceRx = new RegExp(rx.source, rx.flags.includes('g') ? rx.flags : `${rx.flags}g`);
    if (rx.source.includes('Authorization') || rx.source.includes('Bearer')) {
      out = out.replace(replaceRx, `$1${REDACTED_TOKEN}`);
    } else if (rx.source.includes('GROQ_API_KEY')) {
      out = out.replace(replaceRx, `$1${REDACTED_TOKEN}$3`);
    } else {
      out = out.replace(replaceRx, REDACTED_TOKEN);
    }
  }
  return out;
}

export function redactSecretsDeep(value, depth = 0) {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === 'string') return redactSecrets(value);
  if (Array.isArray(value)) return value.map((item) => redactSecretsDeep(item, depth + 1));
  if (typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_OBJECT_KEY_REGEX.test(k) && typeof v === 'string' && v.trim()) {
        out[k] = REDACTED_TOKEN;
      } else {
        out[k] = redactSecretsDeep(v, depth + 1);
      }
    }
    return out;
  }
  return value;
}

/**
 * Stateful streaming buffer that holds potential secret prefixes across adjacent
 * SSE chunks so split API keys/tokens are redacted before flushing downstream.
 */
export class StreamSecretBuffer {
  constructor() {
    this.pending = '';
  }

  push(chunk) {
    if (!chunk || typeof chunk !== 'string') return '';
    this.pending += chunk;
    const scrubbed = redactSecrets(this.pending);
    const partialMatch = scrubbed.match(PARTIAL_PREFIX_REGEX);
    const holdLen = partialMatch ? partialMatch[0].length : 0;
    const emitEnd = scrubbed.length - holdLen;
    if (emitEnd > 0) {
      const safeSlice = scrubbed.slice(0, emitEnd);
      this.pending = scrubbed.slice(emitEnd);
      return safeSlice;
    }
    this.pending = scrubbed;
    return '';
  }

  flush() {
    if (!this.pending) return '';
    const safeTail = redactSecrets(this.pending);
    this.pending = '';
    return safeTail;
  }

  clear() {
    this.pending = '';
  }
}

/**
 * Wraps an incremental streaming chunk callback so secret tokens split across
 * adjacent SSE chunks are held until safe to flush and always redacted.
 */
export function createStreamingSecretFilter(onSafeChunk) {
  const buffer = new StreamSecretBuffer();

  return {
    push(chunk) {
      const safeSlice = buffer.push(chunk);
      if (safeSlice) {
        onSafeChunk?.(safeSlice);
      }
    },
    flush() {
      const safeTail = buffer.flush();
      if (safeTail) {
        onSafeChunk?.(safeTail);
      }
    },
    clear() {
      buffer.clear();
    },
  };
}