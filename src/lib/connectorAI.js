/**
 * KEDIS UltraEconomist — Connector AI Agent
 * Uses Hugging Face free Inference API to monitor connector health,
 * detect new data releases, and provide automated recommendations.
 */

import { supabase } from '@/lib/supabaseClient';

// Known data release patterns for each connector type
const RELEASE_PATTERNS = {
  KNBS_SDMX: { frequency: 'monthly', description: 'KNBS Statistical Dissemination — monthly bulletins, quarterly Leading Economic Indicators' },
  CBK_Bulletin: { frequency: 'weekly', description: 'Central Bank of Kenya — weekly bulletins, daily exchange rates' },
  Treasury_BPS: { frequency: 'quarterly', description: 'National Treasury — Budget Policy Statement (annual), quarterly budget review' },
  SurveyCTO: { frequency: 'irregular', description: 'SurveyCTO field data — uploaded as surveys complete' },
  KOBO_Toolbox: { frequency: 'irregular', description: 'KOBO Toolbox field data — uploaded as forms are submitted' },
  Satellite_NightLights: { frequency: 'daily', description: 'NASA/NOAA VIIRS — nightly satellite imagery' },
  Mobile_Money: { frequency: 'daily', description: 'Safaricom M-Pesa — daily transaction aggregates' },
};

async function invokeServerConnectorAI(systemPrompt, userPrompt) {
  let token = '';
  try {
    const { data } = await supabase.auth.getSession();
    token = data?.session?.access_token || '';
  } catch {
    // ignore session lookup failure
  }

  try {
    const response = await fetch('/api/agent/llm', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.3,
        maxTokens: 1200,
        stream: false,
      }),
    });

    if (response.ok) {
      const data = await response.json();
      if (data?.content) return data.content;
    }
  } catch {
    // fallback to Supabase Edge Function below
  }

  try {
    const { data, error } = await supabase.functions.invoke('invoke llm', {
      body: {
        system_prompt: systemPrompt,
        user_prompt: userPrompt,
        temperature: 0.3,
      },
    });
    if (!error && data?.response) {
      return data.response;
    }
  } catch {
    // fallback handled deterministically by caller
  }

  return null;
}

/**
 * Analyze connector health and provide recommendations
 * @param {Array} connectors - Array of connector objects from Supabase
 * @returns {Object} { summary, recommendations, anomalies, overallHealth }
 */
export async function analyzeConnectorHealth(connectors) {
  if (!connectors || connectors.length === 0) {
    return {
      summary: 'No connectors configured. Add data source connectors to begin CDC pipeline monitoring.',
      recommendations: [],
      anomalies: [],
      overallHealth: 'unknown',
    };
  }

  // Build connector data summary for the AI
  const now = new Date();
  const connectorData = connectors.map(c => {
    const lastSync = c.last_sync ? new Date(c.last_sync) : null;
    const hoursSinceSync = lastSync ? Math.floor((now - lastSync) / 3600000) : null;
    const pattern = RELEASE_PATTERNS[c.type] || {};
    return {
      name: c.name,
      type: c.type,
      status: c.status,
      health_score: c.health_score,
      records_synced: c.records_synced,
      last_sync: c.last_sync,
      hours_since_sync: hoursSinceSync,
      source_url: c.source_url,
      auto_sync: c.auto_sync,
      poll_interval: c.poll_interval_minutes,
      last_error: c.last_error,
      expected_frequency: pattern.frequency,
      release_description: pattern.description,
    };
  });

  const systemPrompt = `You are the KEDIS CDC Pipeline AI Agent, an autonomous monitoring system for Kenya's verified KEDIS data connectors. You monitor data pipelines from KNBS, CBK, Treasury, KRA, and field survey platforms.

Your job:
1. Analyze the health of each data connector
2. Detect anomalies (stale data, error states, degraded health)
3. Identify connectors that likely have new data available based on their release patterns
4. Provide actionable recommendations

Respond in valid JSON only with this structure:
{
  "summary": "2-3 sentence overview of pipeline health",
  "overall_health": "healthy" | "degraded" | "critical",
  "anomalies": [{"connector": "name", "issue": "description", "severity": "warning" | "critical"}],
  "recommendations": [{"connector": "name", "action": "sync" | "pause" | "fix_url" | "investigate", "reason": "explanation"}],
  "new_data_available": [{"connector": "name", "confidence": "high" | "medium" | "low", "reason": "explanation"}]
}`;

  const userPrompt = `Analyze these ${connectorData.length} data connectors:\n\n${JSON.stringify(connectorData, null, 2)}`;
  const rawResponse = await invokeServerConnectorAI(systemPrompt, userPrompt);

  if (!rawResponse) {
    const stale = detectStaleConnectors(connectors);
    const errored = connectors.filter((c) => c.status === 'error' || c.last_error);
    return {
      summary: `Deterministic monitor checked ${connectors.length} connector(s): ${errored.length} error(s), ${stale.length} stale schedule(s).`,
      overall_health: errored.length > 0 ? 'critical' : stale.length > 0 ? 'degraded' : 'healthy',
      anomalies: [
        ...errored.map((c) => ({ connector: c.name, issue: c.last_error || 'Connector reported error status', severity: 'critical' })),
        ...stale.map((s) => ({ connector: s.connector.name, issue: s.reason, severity: s.severity })),
      ],
      recommendations: stale.map((s) => ({ connector: s.connector.name, action: 'sync', reason: s.reason })),
      new_data_available: [],
    };
  }

  // Parse JSON response
  try {
    // Extract JSON from response (handle markdown code blocks)
    const jsonMatch = rawResponse.match(/\{[\s\S]*\}/);
    const parsed = JSON.parse(jsonMatch ? jsonMatch[0] : rawResponse);
    return parsed;
  } catch (e) {
    return {
      summary: rawResponse.substring(0, 500),
      overall_health: 'unknown',
      anomalies: [],
      recommendations: [],
      new_data_available: [],
    };
  }
}

/**
 * Check if a connector's source URL is reachable (HEAD request)
 * Returns { reachable, lastModified, contentType, error }
 */
export async function checkSourceReachability(sourceUrl) {
  if (!sourceUrl) return { reachable: false, error: 'No source URL configured' };

  try {
    const response = await fetch(sourceUrl, {
      method: 'HEAD',
      mode: 'no-cors',
      signal: AbortSignal.timeout(10000),
    });
    return {
      reachable: true,
      lastModified: response.headers.get('last-modified'),
      contentType: response.headers.get('content-type'),
    };
  } catch (e) {
    return {
      reachable: false,
      error: e.message || 'Could not reach source URL (may be CORS-restricted)',
    };
  }
}

/**
 * Detect connectors that likely have new data based on release patterns
 */
export function detectStaleConnectors(connectors) {
  const now = new Date();
  const stale = [];

  for (const conn of connectors) {
    if (conn.status !== 'active') continue;
    const pattern = RELEASE_PATTERNS[conn.type];
    if (!pattern) continue;

    const lastSync = conn.last_sync ? new Date(conn.last_sync) : null;
    if (!lastSync) {
      stale.push({ connector: conn, reason: 'Never synced', severity: 'warning' });
      continue;
    }

    const hoursSinceSync = (now - lastSync) / 3600000;
    const intervalHours = (conn.poll_interval_minutes || 60) / 60;

    if (hoursSinceSync > intervalHours * 2) {
      stale.push({
        connector: conn,
        reason: `Last sync ${Math.floor(hoursSinceSync)}h ago (expected every ${Math.floor(intervalHours)}h)`,
        severity: hoursSinceSync > intervalHours * 4 ? 'critical' : 'warning',
      });
    }
  }

  return stale;
}