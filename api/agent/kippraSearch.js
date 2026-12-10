/**
 * ============================================================================
 * KEDIS Sovereign Agent — KIPPRA DSpace Repository Proxy (/api/agent/kippraSearch)
 * ============================================================================
 * CORS-safe institutional search endpoint restricted exclusively to the
 * official KIPPRA Public Policy Repository DSpace discovery API:
 *   https://repository.kippra.or.ke/server/api/discover/search/objects
 * Used when browser-side failover runs Policy RAG or Hybrid Synthesis and the
 * local kippra_repo_chunks index has 0 matching records.
 * ============================================================================
 */

import { redactSecrets, redactSecretsDeep } from '../../shared/sovereign/secretGuard.js';

const KIPPRA_DSPACE_DISCOVER_URL = 'https://repository.kippra.or.ke/server/api/discover/search/objects';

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

  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const rawQuery = req.method === 'GET' ? req.query?.query : req.body?.query;
  const rawSize = req.method === 'GET' ? req.query?.size : req.body?.size;
  const query = redactSecrets(String(rawQuery || '')).trim().slice(0, 220);
  const size = Math.min(Math.max(Number(rawSize) || 5, 1), 10);

  if (!query) {
    return res.status(400).json({ error: 'Query parameter is required', items: [] });
  }

  try {
    const targetUrl = new URL(KIPPRA_DSPACE_DISCOVER_URL);
    if (targetUrl.protocol !== 'https:' || targetUrl.hostname !== 'repository.kippra.or.ke') {
      return res.status(403).json({ error: 'Host not permitted', items: [] });
    }
    targetUrl.searchParams.set('query', query);
    targetUrl.searchParams.set('size', String(size));

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 7500);
    const resp = await fetch(targetUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/json',
        'User-Agent': 'KEDIS-Sovereign-Agent/2.0 (AlphaEconomist; +https://repository.kippra.or.ke)',
      },
      signal: controller.signal,
    }).finally(() => clearTimeout(timer));

    if (!resp.ok) {
      return res.status(200).json({
        status: 'degraded',
        httpStatus: resp.status,
        _embedded: { searchResult: { _embedded: { objects: [] } } },
        items: [],
      });
    }

    const payload = await resp.json().catch(() => null);
    const objects = payload?._embedded?.searchResult?._embedded?.objects || [];
    const safeObjects = Array.isArray(objects) ? objects.slice(0, size) : [];

    return res.status(200).json(
      redactSecretsDeep({
        status: 'ok',
        _embedded: {
          searchResult: {
            _embedded: {
              objects: safeObjects,
            },
          },
        },
        count: safeObjects.length,
      })
    );
  } catch (err) {
    return res.status(200).json({
      status: 'degraded',
      error: redactSecrets(String(err?.message || 'KIPPRA DSpace lookup unavailable')),
      _embedded: { searchResult: { _embedded: { objects: [] } } },
      items: [],
    });
  }
}
