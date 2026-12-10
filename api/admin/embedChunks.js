/**
 * ============================================================================
 * Vercel Serverless Admin Endpoint: /api/admin/embedChunks
 * ============================================================================
 * Generates normalized 384-dimensional embeddings for ingested document chunks
 * server-side using `generateServerEmbedding` so semantic vector search works
 * on all Admin-uploaded Guidelines, National Policies, County CIDPs, and
 * KIPPRA Publications.
 * ============================================================================
 */

import { createClient } from '@supabase/supabase-js';
import { generateServerEmbedding } from '../_lib/llmGateway.js';
import { redactSecrets } from '../../shared/sovereign/secretGuard.js';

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
      return res.status(401).json({ error: 'Authentication required to generate embeddings.' });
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

  const { texts = [] } = req.body || {};
  if (!Array.isArray(texts) || texts.length === 0) {
    return res.status(400).json({ error: 'Provide a non-empty texts array.' });
  }

  const safeTexts = texts.slice(0, 25).map((t) => redactSecrets(String(t || '').slice(0, 2000)));
  const embeddings = new Array(safeTexts.length).fill(null);

  try {
    const CONCURRENCY = 4;
    for (let i = 0; i < safeTexts.length; i += CONCURRENCY) {
      const batch = safeTexts.slice(i, i + CONCURRENCY);
      const results = await Promise.all(
        batch.map((text) =>
          text.trim().length > 0
            ? generateServerEmbedding(text, { dimensions: 384 }).catch(() => null)
            : Promise.resolve(null)
        )
      );
      results.forEach((vec, offset) => {
        embeddings[i + offset] = Array.isArray(vec) && vec.length === 384 ? vec : null;
      });
    }

    const embeddedCount = embeddings.filter(Boolean).length;
    return res.status(200).json({
      embeddings,
      embeddedCount,
      totalCount: safeTexts.length,
    });
  } catch (err) {
    return res.status(200).json({
      embeddings,
      embeddedCount: 0,
      totalCount: safeTexts.length,
      warning: redactSecrets(err?.message || 'Embedding generation fell back to lexical indexing.'),
    });
  }
}
