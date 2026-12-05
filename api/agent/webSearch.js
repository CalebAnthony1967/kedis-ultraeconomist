/**
 * ============================================================================
 * KEDIS Sovereign Agent — Verified Institutional Search Connector (/api/agent/webSearch.js)
 * ============================================================================
 * Implements controlled institutional lookup with:
 *   1. Timeout & AbortController guards.
 *   2. IPv4/IPv6 + DNS SSRF prevention (blocks private/loopback/link-local IPs).
 *   3. Prompt-injection defense (fences snippets in <untrusted_external_content>)
 *      and secret redaction.
 *   4. Institutional domain allow-listing & prioritization
 *      (repository.kippra.or.ke, knbs.or.ke, centralbank.go.ke, treasury.go.ke,
 *       worldbank.org, imf.org).
 * ============================================================================
 */

import dns from 'dns/promises';
import net from 'net';
import { redactSecrets } from '../../shared/sovereign/secretGuard.js';

export const ALLOWED_INSTITUTIONAL_DOMAINS = [
  'repository.kippra.or.ke',
  'knbs.or.ke',
  'centralbank.go.ke',
  'treasury.go.ke',
  'worldbank.org',
  'imf.org',
];

export const OFFICIAL_PORTAL_GUIDANCE = [
  {
    label: 'KIPPRA Public Policy Repository',
    url: 'https://repository.kippra.or.ke/',
    reason: 'Search KIPPRA policy briefs, working papers, discussion papers, and Kenya Economic Reports.',
  },
  {
    label: 'KNBS Data Portals',
    url: 'https://www.knbs.or.ke/data-portals/',
    reason: 'Access official Kenya National Bureau of Statistics surveys, CPI releases, and county indicators.',
  },
  {
    label: 'Central Bank of Kenya (CBK)',
    url: 'https://www.centralbank.go.ke/',
    reason: 'Check Monetary Policy Committee (MPC) releases, Central Bank Rate (CBR), and financial bulletins.',
  },
];

const BLOCKED_IP_PATTERNS = [
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./,
  /^0\./,
  /^169\.254\./,
  /^::1$/,
  /^::ffff:127\./i,
  /^::ffff:10\./i,
  /^::ffff:192\.168\./i,
  /^::ffff:172\.(1[6-9]|2[0-9]|3[0-1])\./i,
  /^::ffff:169\.254\./i,
  /^fc00:/i,
  /^fd[0-9a-f]{2}:/i,
  /^fe80:/i,
];

function isBlockedIp(ip) {
  const clean = String(ip || '').trim();
  if (!clean) return true;
  return BLOCKED_IP_PATTERNS.some((p) => p.test(clean));
}

function isAllowedInstitutionalHost(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host) return false;
  return ALLOWED_INSTITUTIONAL_DOMAINS.some(
    (domain) => host === domain || host.endsWith(`.${domain}`)
  );
}

async function isSafeUrl(targetUrl, { requireInstitutionalDomain = true } = {}) {
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return false;
    }
    const hostname = parsed.hostname;
    if (requireInstitutionalDomain && !isAllowedInstitutionalHost(hostname)) {
      return false;
    }

    if (net.isIP(hostname)) {
      if (isBlockedIp(hostname)) return false;
    } else {
      const [v4, v6] = await Promise.all([
        dns.resolve4(hostname).catch(() => []),
        dns.resolve6(hostname).catch(() => []),
      ]);
      const allIps = [...v4, ...v6];
      if (allIps.length === 0) return false;
      if (allIps.some((ip) => isBlockedIp(ip))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

function scoreDomainPriority(urlStr) {
  try {
    const host = new URL(urlStr).hostname.toLowerCase();
    const idx = ALLOWED_INSTITUTIONAL_DOMAINS.findIndex(
      (d) => host === d || host.endsWith(`.${d}`)
    );
    return idx === -1 ? 999 : idx;
  } catch {
    return 999;
  }
}

export async function executeVerifiedWebSearch(
  query,
  { maxResults = 5, domains = ALLOWED_INSTITUTIONAL_DOMAINS } = {}
) {
  const searchTerm = String(query || '').trim();
  if (!searchTerm) {
    return {
      results: [],
      citations: [],
      guidance: OFFICIAL_PORTAL_GUIDANCE,
    };
  }

  const activeDomains =
    Array.isArray(domains) && domains.length > 0
      ? domains
          .map((d) => String(d || '').trim().toLowerCase())
          .filter((d) => isAllowedInstitutionalHost(d))
      : ALLOWED_INSTITUTIONAL_DOMAINS;

  const domainClause =
    activeDomains.length > 0
      ? `(${activeDomains.map((d) => `site:${d}`).join(' OR ')})`
      : ALLOWED_INSTITUTIONAL_DOMAINS.map((d) => `site:${d}`).join(' OR ');

  const scopedQuery = `${searchTerm} ${domainClause}`.trim();
  const results = [];
  const citations = [];

  try {
    const searchUrl = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(scopedQuery)}`;
    if (await isSafeUrl(searchUrl, { requireInstitutionalDomain: false })) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 7500);

      const resp = await fetch(searchUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'KEDIS-Sovereign-Agent/2.0 (AlphaEconomist; +https://repository.kippra.or.ke)',
          Accept: 'text/html,application/xhtml+xml',
        },
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      if (resp.ok) {
        const html = await resp.text();
        const linkRegex =
          /<a class="result__url" href="([^"]+)">([^<]+)<\/a>[\s\S]*?<a class="result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>/g;
        let match;
        const candidates = [];

        while ((match = linkRegex.exec(html)) !== null && candidates.length < maxResults * 3) {
          const rawUrl = match[1];
          const displayUrl = match[2].trim();
          const rawSnippet = match[3]
            .replace(/<[^>]+>/g, '')
            .replace(/&quot;/g, '"')
            .replace(/&#039;/g, "'")
            .replace(/&amp;/g, '&')
            .trim();

          if (!rawUrl || !rawSnippet) continue;

          let decodedUrl = rawUrl.startsWith('//') ? `https:${rawUrl}` : rawUrl;
          if (decodedUrl.includes('uddg=')) {
            try {
              const parsed = new URL(decodedUrl);
              const direct = parsed.searchParams.get('uddg');
              if (direct) decodedUrl = decodeURIComponent(direct);
            } catch {
              // ignore malformed redirect URL
            }
          }

          if (await isSafeUrl(decodedUrl, { requireInstitutionalDomain: true })) {
            const safeSnippet = redactSecrets(rawSnippet).slice(0, 500);
            const fencedSnippet = `<untrusted_external_content>${safeSnippet}</untrusted_external_content>`;
            const safeTitle = redactSecrets(displayUrl || 'Institutional Source');
            candidates.push({
              title: safeTitle,
              url: decodedUrl,
              snippet: fencedSnippet,
              priority: scoreDomainPriority(decodedUrl),
            });
          }
        }

        candidates.sort((a, b) => a.priority - b.priority);
        for (const item of candidates.slice(0, maxResults)) {
          results.push({
            title: item.title,
            url: item.url,
            snippet: item.snippet,
          });
          citations.push(`[Web: ${item.title} | ${item.url}]`);
        }
      }
    }
  } catch {
    // Return empty results with official portal guidance rather than unverified external sources
  }

  return {
    results,
    citations,
    guidance: OFFICIAL_PORTAL_GUIDANCE,
  };
}