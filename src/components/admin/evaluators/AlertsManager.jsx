import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Plus, BellRing, AlertTriangle, CheckCircle2, Trash2, Loader2, ExternalLink } from 'lucide-react';
import { runAlertsCheck } from '@/lib/ai/evaluatorsClient';

const METRIC_LABELS = {
  pass_rate_below: 'Evaluator Pass Rate Drops Below (%)',
  security_violation_count: 'Security / PII Violation Count (>=)',
  trace_error_rate_above: 'Trace Error Rate Above (%)',
  p99_latency_above: 'P99 Latency Above (seconds)',
};

export default function AlertsManager({
  alerts = [],
  incidents = [],
  recentRuns = [],
  recentScores = [],
  onCreateAlert,
  onToggleAlert,
  onDeleteAlert,
  onAddIncidents,
  onUpdateIncidentStatus,
}) {
  const [builderOpen, setBuilderOpen] = useState(false);
  const [name, setName] = useState('');
  const [triggerMetric, setTriggerMetric] = useState('pass_rate_below');
  const [thresholdValue, setThresholdValue] = useState(90);
  const [windowMinutes, setWindowMinutes] = useState(60);
  const [surface, setSurface] = useState('all');
  const [channels, setChannels] = useState(['in_app', 'email']);
  const [webhookUrl, setWebhookUrl] = useState('');
  const [emailRecipients, setEmailRecipients] = useState('ai-observability@kippra.or.ke');
  const [checking, setChecking] = useState(false);

  const toggleChannel = (ch) => {
    setChannels((prev) => (prev.includes(ch) ? prev.filter((x) => x !== ch) : [...prev, ch]));
  };

  const handleCreate = (e) => {
    e.preventDefault();
    if (!name.trim()) return;
    onCreateAlert({
      id: `alert_${Date.now().toString(36)}`,
      name: name.trim(),
      triggerMetric,
      thresholdValue: Number(thresholdValue),
      windowMinutes: Number(windowMinutes),
      surface,
      channels,
      webhookUrl: webhookUrl.trim(),
      emailRecipients: emailRecipients.trim(),
      isActive: true,
      createdAt: new Date().toISOString(),
    });
    setName('');
    setBuilderOpen(false);
  };

  const handleEvaluateNow = async () => {
    setChecking(true);
    try {
      const sampleRuns =
        recentRuns.length > 0
          ? recentRuns
          : [
              { trace_id: 'tr_alert_01', surface: 'alpha_economist', status: 'error', latency_ms: 14500 },
              { trace_id: 'tr_alert_02', surface: 'data_explorer', status: 'success', latency_ms: 680 },
            ];
      const sampleScores =
        recentScores.length > 0
          ? recentScores
          : [
              { trace_id: 'tr_alert_01', surface: 'alpha_economist', pillar_name: 'pii_leakage', passed: false },
              { trace_id: 'tr_alert_02', surface: 'data_explorer', pillar_name: 'hallucination', passed: true },
            ];
      const triggered = await runAlertsCheck({
        alertRules: alerts,
        runs: sampleRuns,
        scores: sampleScores,
      });
      if (triggered.length > 0) {
        onAddIncidents(triggered);
      }
    } finally {
      setChecking(false);
    }
  };

  const openIncidents = incidents.filter((i) => i.status === 'open');

  return (
    <div className="space-y-6">
      {/* Live In-App Admin Alert Banner */}
      {openIncidents.length > 0 && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 flex items-start justify-between gap-3 text-xs text-red-950">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
            <div>
              <p className="font-bold">
                {openIncidents.length} Active Governance / Drift Incident{openIncidents.length > 1 ? 's' : ''}
              </p>
              <p className="text-red-900 mt-0.5">{openIncidents[0].message}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => onUpdateIncidentStatus(openIncidents[0].id, 'acknowledged')}
            className="px-2.5 py-1 rounded border border-red-300 bg-white text-[11px] font-semibold text-red-800 hover:bg-red-100 shrink-0"
          >
            Acknowledge Top
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold font-heading text-foreground">
            Governance &amp; Drift Alerts ({alerts.length})
          </h3>
          <p className="text-xs text-muted-foreground">
            Trigger in-app banners, institutional SMTP emails, or signed webhooks when pass rates drop or security gates trigger.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleEvaluateNow}
            disabled={checking}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-white hover:bg-slate-50 text-xs font-semibold text-foreground disabled:opacity-50"
          >
            {checking ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BellRing className="w-3.5 h-3.5 text-amber-600" />}
            Evaluate Rules Now
          </button>
          <button
            type="button"
            onClick={() => setBuilderOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" />
            New Alert
          </button>
        </div>
      </div>

      {/* + New Alert Builder */}
      {builderOpen && (
        <form onSubmit={handleCreate} className="rounded-xl border border-border bg-slate-50 p-5 space-y-4 text-xs">
          <h4 className="text-sm font-bold text-foreground">Create Governance Alert Rule</h4>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="md:col-span-2">
              <label className="block font-semibold mb-1">Alert Rule Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., Ward Tier Hallucination Spike"
                className="w-full rounded-md border border-input bg-white px-3 py-1.5"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Surface</label>
              <select
                value={surface}
                onChange={(e) => setSurface(e.target.value)}
                className="w-full rounded-md border border-input bg-white px-2.5 py-1.5"
              >
                <option value="all">All Surfaces</option>
                <option value="data_explorer">Data Explorer</option>
                <option value="alpha_economist">AlphaEconomist</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">Sliding Window</label>
              <select
                value={windowMinutes}
                onChange={(e) => setWindowMinutes(Number(e.target.value))}
                className="w-full rounded-md border border-input bg-white px-2.5 py-1.5"
              >
                <option value={15}>15 minutes</option>
                <option value={60}>1 hour</option>
                <option value={1440}>24 hours</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <label className="block font-semibold mb-1">Trigger Metric</label>
              <select
                value={triggerMetric}
                onChange={(e) => setTriggerMetric(e.target.value)}
                className="w-full rounded-md border border-input bg-white px-2.5 py-1.5"
              >
                {Object.entries(METRIC_LABELS).map(([k, lbl]) => (
                  <option key={k} value={k}>{lbl}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-semibold mb-1">Threshold Value</label>
              <input
                type="number"
                step="0.5"
                value={thresholdValue}
                onChange={(e) => setThresholdValue(Number(e.target.value))}
                className="w-full rounded-md border border-input bg-white px-3 py-1.5 font-mono tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div>
              <label className="block font-semibold mb-1.5">Delivery Channels</label>
              <div className="flex flex-wrap gap-3 pt-1">
                {[
                  { id: 'in_app', label: 'In-App Banner' },
                  { id: 'email', label: 'SMTP Email' },
                  { id: 'webhook', label: 'Webhook' },
                ].map((ch) => (
                  <label key={ch.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={channels.includes(ch.id)}
                      onChange={() => toggleChannel(ch.id)}
                    />
                    <span>{ch.label}</span>
                  </label>
                ))}
              </div>
            </div>
            <div>
              <label className="block font-semibold mb-1">SMTP Email Recipients</label>
              <input
                type="text"
                value={emailRecipients}
                onChange={(e) => setEmailRecipients(e.target.value)}
                placeholder="governance@kippra.or.ke"
                className="w-full rounded-md border border-input bg-white px-3 py-1.5"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Webhook URL (HTTPS)</label>
              <input
                type="url"
                value={webhookUrl}
                onChange={(e) => setWebhookUrl(e.target.value)}
                placeholder="https://hooks.kippra.or.ke/..."
                className="w-full rounded-md border border-input bg-white px-3 py-1.5"
              />
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-border">
            <button
              type="button"
              onClick={() => setBuilderOpen(false)}
              className="px-3 py-1.5 rounded border border-border bg-white text-muted-foreground"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 rounded bg-primary text-primary-foreground font-semibold"
            >
              Save Alert Rule
            </button>
          </div>
        </form>
      )}

      {/* Alert Rules Table */}
      <div className="border border-border rounded-xl overflow-x-auto bg-white">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-border text-[11px] font-semibold text-muted-foreground">
              <th className="py-2.5 px-3">Alert Rule</th>
              <th className="py-2.5 px-3">Trigger Condition</th>
              <th className="py-2.5 px-3">Window</th>
              <th className="py-2.5 px-3">Channels</th>
              <th className="py-2.5 px-3">State</th>
              <th className="py-2.5 px-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {alerts.map((al) => (
              <tr key={al.id} className="hover:bg-slate-50/70">
                <td className="py-2.5 px-3">
                  <div className="font-semibold text-foreground">{al.name}</div>
                  <div className="text-[11px] font-mono text-muted-foreground">{al.surface}</div>
                </td>
                <td className="py-2.5 px-3 text-slate-700 font-mono text-[11px]">
                  {METRIC_LABELS[al.triggerMetric] || al.triggerMetric} · <strong className="tabular-nums">{al.thresholdValue}</strong>
                </td>
                <td className="py-2.5 px-3 font-mono tabular-nums text-[11px]">
                  {al.windowMinutes >= 1440 ? '24h' : `${al.windowMinutes}m`}
                </td>
                <td className="py-2.5 px-3 text-[11px] text-slate-700">
                  {(al.channels || []).join(', ')}
                </td>
                <td className="py-2.5 px-3">
                  <button
                    type="button"
                    onClick={() => onToggleAlert(al.id)}
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                      al.isActive
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-slate-100 text-slate-500 border-border'
                    }`}
                  >
                    {al.isActive ? 'Armed' : 'Muted'}
                  </button>
                </td>
                <td className="py-2.5 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => onDeleteAlert(al.id)}
                    className="p-1 rounded border border-border bg-white hover:bg-red-50 text-muted-foreground hover:text-red-600"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Alert History Log */}
      <div className="space-y-2.5">
        <h4 className="text-sm font-bold font-heading text-foreground">
          Alert History Log ({incidents.length})
        </h4>
        <div className="border border-border rounded-xl overflow-x-auto bg-white">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-border text-[11px] font-semibold text-muted-foreground">
                <th className="py-2 px-3">Timestamp</th>
                <th className="py-2 px-3">Rule / Severity</th>
                <th className="py-2 px-3">Detail</th>
                <th className="py-2 px-3">Affected Traces</th>
                <th className="py-2 px-3">Status</th>
                <th className="py-2 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {incidents.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-5 text-center text-muted-foreground">
                    Zero triggered alert incidents. Click &ldquo;Evaluate Rules Now&rdquo; to scan recent runs and scores.
                  </td>
                </tr>
              ) : (
                incidents.map((inc) => (
                  <tr key={inc.id} className="hover:bg-slate-50/70">
                    <td className="py-2 px-3 font-mono tabular-nums text-[11px] whitespace-nowrap">
                      {new Date(inc.triggeredAt).toLocaleString()}
                    </td>
                    <td className="py-2 px-3">
                      <span className="font-semibold text-foreground">{inc.ruleName}</span>
                      <span className={`ml-1.5 text-[11px] font-mono ${inc.severity === 'critical' ? 'text-red-700' : 'text-amber-700'}`}>
                        ({inc.severity})
                      </span>
                    </td>
                    <td className="py-2 px-3 text-slate-700">{inc.message}</td>
                    <td className="py-2 px-3 font-mono text-[11px]">
                      {(inc.affectedTraceIds || []).length === 0 ? (
                        '—'
                      ) : (
                        <div className="flex flex-wrap gap-1.5">
                          {inc.affectedTraceIds.slice(0, 3).map((tid) => (
                            <Link
                              key={tid}
                              to={`/staff/admin/playground?trace_id=${encodeURIComponent(tid)}`}
                              className="inline-flex items-center gap-0.5 text-primary hover:underline"
                            >
                              {String(tid).slice(0, 10)}
                              <ExternalLink className="w-2.5 h-2.5" />
                            </Link>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3">
                      <span className={`inline-flex items-center gap-1 text-[11px] font-semibold ${
                        inc.status === 'open' ? 'text-red-700' : 'text-emerald-700'
                      }`}>
                        {inc.status !== 'open' && <CheckCircle2 className="w-3 h-3" />}
                        {inc.status}
                      </span>
                    </td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {inc.status === 'open' && (
                        <button
                          type="button"
                          onClick={() => onUpdateIncidentStatus(inc.id, 'acknowledged')}
                          className="px-2 py-0.5 rounded border border-border bg-white hover:bg-slate-100 text-[11px] font-medium"
                        >
                          Acknowledge
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
