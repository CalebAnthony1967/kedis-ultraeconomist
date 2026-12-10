/**
 * ============================================================================
 * KEDIS Module 2: Frontend Client for Evaluators, Automations & Alerts Suite
 * ============================================================================
 * Connects React UI cleanly to /api/admin/evaluators + Supabase + localStorage
 * resilience so all CRUD, test-on-trace previews, online sweeps, and alerts
 * work seamlessly in both Vite dev and Vercel production.
 * ============================================================================
 */

import { supabase } from '@/lib/supabaseClient';
import {
  EVALUATOR_SECTIONS,
  EVALUATOR_TEMPLATES,
  DEFAULT_ACTIVE_EVALUATORS,
  DEFAULT_AUTOMATIONS,
  DEFAULT_ALERTS,
  executeEvaluatorOnTrace,
  traceMatchesAutomationRule,
  evaluateAlertRulesJS,
} from '../../../shared/sovereign/evaluatorSuite.js';

const STORAGE_KEY = 'kedis_module2_evaluators_suite_v1';

function loadLocalState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        evaluators: Array.isArray(parsed.evaluators) && parsed.evaluators.length ? parsed.evaluators : DEFAULT_ACTIVE_EVALUATORS,
        automations: Array.isArray(parsed.automations) ? parsed.automations : DEFAULT_AUTOMATIONS,
        alerts: Array.isArray(parsed.alerts) ? parsed.alerts : DEFAULT_ALERTS,
        incidents: Array.isArray(parsed.incidents) ? parsed.incidents : [],
        annotationQueue: Array.isArray(parsed.annotationQueue) ? parsed.annotationQueue : [],
      };
    }
  } catch {
    // ignore
  }
  return {
    evaluators: DEFAULT_ACTIVE_EVALUATORS,
    automations: DEFAULT_AUTOMATIONS,
    alerts: DEFAULT_ALERTS,
    incidents: [],
    annotationQueue: [],
  };
}

export function saveLocalSuiteState(state) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        evaluators: state.evaluators,
        automations: state.automations,
        alerts: state.alerts,
        incidents: state.incidents,
        annotationQueue: state.annotationQueue,
      })
    );
  } catch {
    // ignore storage quota
  }
}

export async function fetchEvaluatorsSuiteState() {
  const local = loadLocalState();
  try {
    const resp = await fetch('/api/admin/evaluators', { method: 'GET' });
    if (resp.ok) {
      const data = await resp.json();
      if (data.source === 'supabase') {
        const merged = {
          sections: EVALUATOR_SECTIONS,
          templates: EVALUATOR_TEMPLATES,
          evaluators: data.evaluators,
          automations: data.automations,
          alerts: data.alerts,
          incidents: data.incidents || [],
          annotationQueue: data.annotationQueue || [],
        };
        saveLocalSuiteState(merged);
        return merged;
      }
    }
  } catch {
    // Vite dev or offline fallback
  }

  // Try direct Supabase tables if provisioned
  try {
    const [evRes, autoRes, alRes, incRes, qRes] = await Promise.all([
      supabase.from('evaluator_definitions').select('*').order('created_at', { ascending: false }).limit(100),
      supabase.from('evaluation_automations').select('*').order('created_at', { ascending: false }).limit(50),
      supabase.from('evaluation_alerts').select('*').order('created_at', { ascending: false }).limit(50),
      supabase.from('alert_incidents').select('*').order('triggered_at', { ascending: false }).limit(50),
      supabase.from('integrity_annotation_queue').select('*').order('created_at', { ascending: false }).limit(50),
    ]);
    if (!evRes.error && Array.isArray(evRes.data) && evRes.data.length > 0) {
      const merged = {
        sections: EVALUATOR_SECTIONS,
        templates: EVALUATOR_TEMPLATES,
        evaluators: evRes.data.map(normalizeDbEvaluator),
        automations: autoRes.data?.length ? autoRes.data.map(normalizeDbAutomation) : local.automations,
        alerts: alRes.data?.length ? alRes.data.map(normalizeDbAlert) : local.alerts,
        incidents: incRes.data || local.incidents,
        annotationQueue: qRes.data || local.annotationQueue,
      };
      saveLocalSuiteState(merged);
      return merged;
    }
  } catch {
    // ignore missing migration tables
  }

  return {
    sections: EVALUATOR_SECTIONS,
    templates: EVALUATOR_TEMPLATES,
    ...local,
  };
}

function normalizeDbEvaluator(r) {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    description: r.description,
    section: r.section,
    scope: r.scope,
    badgeType: r.badge_type || r.badgeType || 'LLM-as-a-Judge',
    evaluatorKind: r.evaluator_kind || r.evaluatorKind || 'llm_judge',
    scoreType: r.score_type || r.scoreType || 'boolean',
    surface: r.surface || 'all',
    syncGatePhase: r.sync_gate_phase || r.syncGatePhase || 'none',
    judgeSystemPrompt: r.judge_system_prompt || r.judgeSystemPrompt || '',
    judgeUserPrompt: r.judge_user_prompt || r.judgeUserPrompt || '',
    codeBody: r.code_body || r.codeBody || '',
    decisionCategories: r.decision_categories || r.decisionCategories || [],
    isActive: r.is_active !== false,
    passRate: Number(r.pass_rate ?? r.passRate ?? 1),
    runCount: Number(r.run_count ?? r.runCount ?? 0),
    createdAt: r.created_at || r.createdAt,
  };
}

function normalizeDbAutomation(r) {
  return {
    id: r.id,
    name: r.name,
    surface: r.surface || 'all',
    environment: r.environment || 'production',
    statusFilter: r.status_filter || r.statusFilter || ['success', 'interrupted', 'error'],
    adminTier: r.admin_tier || r.adminTier || 'All',
    samplingRate: Number(r.sampling_rate ?? r.samplingRate ?? 25),
    overrideHitlOrThumbsDown: r.override_hitl_or_thumbs_down ?? r.overrideHitlOrThumbsDown ?? true,
    evaluatorIds: r.evaluator_ids || r.evaluatorIds || [],
    queueOnFail: r.queue_on_fail ?? r.queueOnFail ?? true,
    failThreshold: Number(r.fail_threshold ?? r.failThreshold ?? 0.7),
    isActive: r.is_active !== false,
    triggeredCount: Number(r.triggered_count ?? r.triggeredCount ?? 0),
    lastRunAt: r.last_run_at || r.lastRunAt,
  };
}

function normalizeDbAlert(r) {
  return {
    id: r.id,
    name: r.name,
    triggerMetric: r.trigger_metric || r.triggerMetric,
    thresholdValue: Number(r.threshold_value ?? r.thresholdValue ?? 0),
    windowMinutes: Number(r.window_minutes ?? r.windowMinutes ?? 60),
    surface: r.surface || 'all',
    channels: r.channels_json || r.channels || ['in_app'],
    webhookUrl: r.webhook_url || r.webhookUrl || '',
    emailRecipients: r.email_recipients || r.emailRecipients || '',
    isActive: r.is_active !== false,
    createdAt: r.created_at || r.createdAt,
  };
}

export async function runLiveEvaluatorTest({ evaluator, trace, example, judgeProvider = 'groq', judgeModel = 'llama-3.3-70b-versatile' }) {
  try {
    const resp = await fetch('/api/admin/evaluators', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'test_evaluator',
        evaluator,
        trace,
        example,
        judgeProvider,
        judgeModel,
      }),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (data?.result) return data.result;
    }
  } catch {
    // fallback cleanly to shared sovereign evaluator
  }

  return await executeEvaluatorOnTrace({
    evaluator,
    trace,
    example,
    judgeProvider,
    judgeModel,
  });
}

export async function runOnlineAutomationSweep({ traces = [], automations = [], evaluators = [] }) {
  const executed = [];
  const annotationQueueItems = [];

  for (const trace of traces.slice(0, 12)) {
    for (const rule of automations) {
      if (!traceMatchesAutomationRule(trace, rule)) continue;
      const threshold = Number(rule.failThreshold ?? 0.7);
      for (const evalSlug of rule.evaluatorIds || []) {
        const evalDef =
          evaluators.find((e) => e.slug === evalSlug || e.id === evalSlug) ||
          EVALUATOR_TEMPLATES.find((t) => t.slug === evalSlug);
        if (!evalDef) continue;

        const result = await runLiveEvaluatorTest({ evaluator: evalDef, trace });
        executed.push({
          ruleId: rule.id,
          ruleName: rule.name,
          traceId: trace.trace_id || trace.run_id,
          ...result,
        });

        if (rule.queueOnFail && (!result.passed || Number(result.score) < threshold)) {
          annotationQueueItems.push({
            id: `aq_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
            trace_id: trace.trace_id || trace.run_id || 'trace_unknown',
            run_id: trace.run_id || null,
            surface: trace.surface || 'data_explorer',
            reason: `Rule "${rule.name}" flagged ${evalDef.name} (score=${result.score})`,
            failing_evaluator: evalDef.name,
            score: Number(result.score || 0),
            status: 'pending',
            payload_summary: { query: trace.input || trace.query || '' },
            created_at: new Date().toISOString(),
          });
        }
      }
    }
  }

  return { executed, annotationQueueItems };
}

export async function runAlertsCheck({ alertRules = [], runs = [], scores = [] }) {
  try {
    const resp = await fetch('/api/admin/evaluators', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'evaluate_alerts', alertRules, runs, scores }),
    });
    if (resp.ok) {
      const data = await resp.json();
      if (Array.isArray(data?.incidents)) return data.incidents;
    }
  } catch {
    // local deterministic alert evaluator fallback
  }

  return evaluateAlertRulesJS({ alertRules, runs, scores });
}
