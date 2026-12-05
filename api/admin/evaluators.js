/**
 * ============================================================================
 * Vercel Serverless API: /api/admin/evaluators
 * ============================================================================
 * Module 2 Backend Gateway supporting:
 *   - GET: Fetch catalog, active evaluators, automations, alerts, incidents, queue
 *   - POST actions:
 *       * test_evaluator (Live execution on trace via Sovereign LLM / Code engine)
 *       * create_evaluator / toggle_evaluator / delete_evaluator
 *       * create_automation / toggle_automation / delete_automation / sweep_automations
 *       * create_alert / toggle_alert / evaluate_alerts / acknowledge_incident
 * ============================================================================
 */

import { createClient } from '@supabase/supabase-js';
import { callServerLLM } from '../_lib/llmGateway.js';
import {
  EVALUATOR_SECTIONS,
  EVALUATOR_TEMPLATES,
  DEFAULT_ACTIVE_EVALUATORS,
  DEFAULT_AUTOMATIONS,
  DEFAULT_ALERTS,
  executeEvaluatorOnTrace,
  traceMatchesAutomationRule,
  evaluateAlertRulesJS,
} from '../../shared/sovereign/evaluatorSuite.js';

function isSafeWebhookUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (!['https:', 'http:'].includes(parsed.protocol)) return false;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host === '169.254.169.254' ||
      host.startsWith('10.') ||
      host.startsWith('192.168.') ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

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

  const supabaseUrl = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  const authHeader = req.headers.authorization || '';
  const supabase =
    supabaseUrl && supabaseAnonKey
      ? createClient(supabaseUrl, supabaseAnonKey, {
          global: { headers: authHeader ? { Authorization: authHeader } : {} },
        })
      : null;

  if (supabase && authHeader) {
    const { data: { user }, error: authErr } = await supabase.auth.getUser();
    if (authErr || !user) {
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired session token.' });
    }
  }

  if (req.method === 'GET') {
    if (!supabase) {
      return res.status(200).json({
        sections: EVALUATOR_SECTIONS,
        templates: EVALUATOR_TEMPLATES,
        evaluators: DEFAULT_ACTIVE_EVALUATORS,
        automations: DEFAULT_AUTOMATIONS,
        alerts: DEFAULT_ALERTS,
        incidents: [],
        annotationQueue: [],
        source: 'defaults',
      });
    }

    try {
      const [evRes, autoRes, alertRes, incRes, queueRes] = await Promise.all([
        supabase.from('evaluator_definitions').select('*').order('created_at', { ascending: false }).limit(100),
        supabase.from('evaluation_automations').select('*').order('created_at', { ascending: false }).limit(50),
        supabase.from('evaluation_alerts').select('*').order('created_at', { ascending: false }).limit(50),
        supabase.from('alert_incidents').select('*').order('triggered_at', { ascending: false }).limit(50),
        supabase.from('integrity_annotation_queue').select('*').order('created_at', { ascending: false }).limit(50),
      ]);

      return res.status(200).json({
        sections: EVALUATOR_SECTIONS,
        templates: EVALUATOR_TEMPLATES,
        evaluators: evRes.error || !evRes.data?.length ? DEFAULT_ACTIVE_EVALUATORS : evRes.data,
        automations: autoRes.error || !autoRes.data?.length ? DEFAULT_AUTOMATIONS : autoRes.data,
        alerts: alertRes.error || !alertRes.data?.length ? DEFAULT_ALERTS : alertRes.data,
        incidents: incRes.error ? [] : incRes.data || [],
        annotationQueue: queueRes.error ? [] : queueRes.data || [],
        source: evRes.error ? 'defaults' : 'supabase',
      });
    } catch {
      return res.status(200).json({
        sections: EVALUATOR_SECTIONS,
        templates: EVALUATOR_TEMPLATES,
        evaluators: DEFAULT_ACTIVE_EVALUATORS,
        automations: DEFAULT_AUTOMATIONS,
        alerts: DEFAULT_ALERTS,
        incidents: [],
        annotationQueue: [],
        source: 'defaults',
      });
    }
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const body = req.body || {};
  const action = body.action || '';

  if (action === 'test_evaluator') {
    const { evaluator, trace, example, judgeProvider = 'groq', judgeModel = 'llama-3.3-70b-versatile' } = body;
    if (!evaluator) return res.status(400).json({ error: 'evaluator is required' });
    const result = await executeEvaluatorOnTrace({
      evaluator,
      trace: trace || {},
      example: example || {},
      llmCall: callServerLLM,
      judgeProvider,
      judgeModel,
    });
    return res.status(200).json({ status: 'completed', result });
  }

  if (action === 'sweep_automations') {
    const { trace, automations = [], evaluators = [] } = body;
    const executed = [];
    const annotationQueueItems = [];

    for (const rule of automations) {
      if (!traceMatchesAutomationRule(trace, rule)) continue;
      const threshold = Number(rule.failThreshold ?? 0.7);
      for (const evalSlug of rule.evaluatorIds || []) {
        const evalDef =
          evaluators.find((e) => e.slug === evalSlug || e.id === evalSlug) ||
          EVALUATOR_TEMPLATES.find((t) => t.slug === evalSlug);
        if (!evalDef) continue;
        const result = await executeEvaluatorOnTrace({
          evaluator: evalDef,
          trace,
          llmCall: callServerLLM,
        });
        executed.push({ ruleId: rule.id, ruleName: rule.name, ...result });
        if (rule.queueOnFail && (!result.passed || Number(result.score) < threshold)) {
          const qItem = {
            trace_id: trace.trace_id || `trace_${Date.now().toString(36)}`,
            run_id: trace.run_id || null,
            surface: trace.surface || 'data_explorer',
            reason: `Automation "${rule.name}" flagged ${evalDef.name} (score=${result.score})`,
            failing_evaluator: evalDef.name,
            score: Number(result.score || 0),
            status: 'pending',
            payload_summary: { query: trace.input || trace.query || '' },
          };
          annotationQueueItems.push(qItem);
          if (supabase) {
            await supabase.from('integrity_annotation_queue').insert(qItem).catch(() => {});
          }
        }
      }
    }
    return res.status(200).json({ status: 'swept', executed, annotationQueueItems });
  }

  if (action === 'evaluate_alerts') {
    const { alertRules = [], runs = [], scores = [] } = body;
    const incidents = evaluateAlertRulesJS({ alertRules, runs, scores });

    for (const inc of incidents) {
      const rule = alertRules.find((r) => r.id === inc.alertId);
      if (rule?.channels?.includes('webhook') && isSafeWebhookUrl(rule.webhookUrl)) {
        try {
          await fetch(rule.webhookUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ source: 'kedis_sovereign_alerts', incident: inc }),
            signal: AbortSignal.timeout(4000),
          });
        } catch {
          // Best-effort webhook delivery
        }
      }
    }
    return res.status(200).json({ status: 'evaluated', incidents });
  }

  return res.status(400).json({ error: `Unsupported action: ${action}` });
}
