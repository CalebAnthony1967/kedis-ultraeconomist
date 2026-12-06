import React, { useState } from 'react';
import { Plus, Play, Trash2, CheckCircle2, Loader2, GitPullRequest } from 'lucide-react';
import { runOnlineAutomationSweep } from '@/lib/ai/evaluatorsClient';

export default function AutomationsManager({
  automations = [],
  evaluators = [],
  recentRuns = [],
  annotationQueue = [],
  onCreateAutomation,
  onToggleAutomation,
  onDeleteAutomation,
  onAppendQueueItems,
  onUpdateQueueStatus,
}) {
  const [builderOpen, setBuilderOpen] = useState(false);
  const [name, setName] = useState('');
  const [surface, setSurface] = useState('all');
  const [environment, setEnvironment] = useState('production');
  const [statusFilter, setStatusFilter] = useState(['success', 'interrupted', 'error']);
  const [adminTier, setAdminTier] = useState('All');
  const [samplingRate, setSamplingRate] = useState(25);
  const [overrideHitl, setOverrideHitl] = useState(true);
  const [selectedEvalSlugs, setSelectedEvalSlugs] = useState(['hallucination', 'pii_leakage']);
  const [queueOnFail, setQueueOnFail] = useState(true);
  const [failThreshold, setFailThreshold] = useState(0.7);

  const [sweeping, setSweeping] = useState(false);
  const [sweepLog, setSweepLog] = useState(null);

  const toggleStatusChoice = (st) => {
    setStatusFilter((prev) => (prev.includes(st) ? prev.filter((x) => x !== st) : [...prev, st]));
  };

  const toggleEvalChoice = (slug) => {
    setSelectedEvalSlugs((prev) => (prev.includes(slug) ? prev.filter((x) => x !== slug) : [...prev, slug]));
  };

  const handleSaveRule = (e) => {
    e.preventDefault();
    if (!name.trim() || selectedEvalSlugs.length === 0) return;
    onCreateAutomation({
      id: `auto_${Date.now().toString(36)}`,
      name: name.trim(),
      surface,
      environment,
      statusFilter,
      adminTier,
      samplingRate: Number(samplingRate),
      overrideHitlOrThumbsDown: overrideHitl,
      evaluatorIds: selectedEvalSlugs,
      queueOnFail,
      failThreshold: Number(failThreshold),
      isActive: true,
      triggeredCount: 0,
      lastRunAt: null,
    });
    setName('');
    setBuilderOpen(false);
  };

  const handleRunSweep = async () => {
    setSweeping(true);
    try {
      const sampleTraces =
        recentRuns.length > 0
          ? recentRuns.map((r) => ({
              trace_id: r.trace_id,
              run_id: r.run_id,
              surface: r.metadata_jsonb?.surface || 'data_explorer',
              environment: 'production',
              status: r.status || 'success',
              admin_tier: r.metadata_jsonb?.tier || 'National',
              input: r.inputs_json?.query || '',
              output: r.outputs_json?.answer || `Confidence ${r.outputs_json?.confidence ?? 0.8}`,
              hitl_gate_3: r.status === 'interrupted',
            }))
          : [
              {
                trace_id: 'trace_sweep_01',
                run_id: 'run_sweep_01',
                surface: 'alpha_economist',
                environment: 'production',
                status: 'interrupted',
                admin_tier: 'Ward',
                hitl_gate_3: true,
                input: 'Run OLS regression on Mombasa wards maternal rate',
                output: 'Ward rate jumped to 88.2% with ungrounded claim.',
              },
              {
                trace_id: 'trace_sweep_02',
                run_id: 'run_sweep_02',
                surface: 'data_explorer',
                environment: 'production',
                status: 'success',
                admin_tier: 'National',
                input: 'Kenya national CPI inflation',
                output: 'National CPI inflation was 7.7% in 2023 (KEDIS-SPI-0001920).',
              },
            ];

      const res = await runOnlineAutomationSweep({
        traces: sampleTraces,
        automations,
        evaluators,
      });
      setSweepLog({
        ranAt: new Date().toLocaleTimeString(),
        evaluatedCount: res.executed.length,
        queuedCount: res.annotationQueueItems.length,
      });
      if (res.annotationQueueItems.length > 0) {
        onAppendQueueItems(res.annotationQueueItems);
      }
    } finally {
      setSweeping(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-base font-bold font-heading text-foreground">
            Online Evaluation Automations ({automations.length})
          </h3>
          <p className="text-xs text-muted-foreground">
            Attach evaluators to live production/staging trace streams with configurable sampling and 100% override on thumbs-down or HITL Gate 3 runs.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleRunSweep}
            disabled={sweeping}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-white hover:bg-slate-50 text-xs font-semibold text-foreground disabled:opacity-50"
          >
            {sweeping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 text-primary" />}
            Run Worker Sweep
          </button>
          <button
            type="button"
            onClick={() => setBuilderOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold"
          >
            <Plus className="w-3.5 h-3.5" />
            New Automation
          </button>
        </div>
      </div>

      {sweepLog && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50/60 px-4 py-2.5 flex items-center justify-between text-xs text-emerald-900">
          <span className="inline-flex items-center gap-2 font-medium">
            <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            Online sweep completed at {sweepLog.ranAt}: executed {sweepLog.evaluatedCount} evaluation(s).
          </span>
          <span className="font-mono tabular-nums font-semibold">
            {sweepLog.queuedCount} queued to Integrity Workbench
          </span>
        </div>
      )}

      {/* + New Automation Builder */}
      {builderOpen && (
        <form onSubmit={handleSaveRule} className="rounded-xl border border-border bg-slate-50 p-5 space-y-4 text-xs">
          <h4 className="text-sm font-bold text-foreground">Create Online Evaluation Rule</h4>
          <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
            <div className="md:col-span-2">
              <label className="block font-semibold mb-1">Rule Name</label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="e.g., County Policy Brief Quality Guard"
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
              <label className="block font-semibold mb-1">Environment</label>
              <select
                value={environment}
                onChange={(e) => setEnvironment(e.target.value)}
                className="w-full rounded-md border border-input bg-white px-2.5 py-1.5"
              >
                <option value="production">Production</option>
                <option value="staging">Staging</option>
                <option value="all">All</option>
              </select>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
            <div>
              <label className="block font-semibold mb-1">Admin Tier Filter</label>
              <select
                value={adminTier}
                onChange={(e) => setAdminTier(e.target.value)}
                className="w-full rounded-md border border-input bg-white px-2.5 py-1.5"
              >
                {['All', 'National', 'County', 'Sub-County', 'Ward'].map((tier) => (
                  <option key={tier} value={tier}>{tier}</option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-semibold mb-1">Status Filters</label>
              <div className="flex flex-wrap gap-2 pt-1">
                {['success', 'interrupted', 'error'].map((st) => (
                  <label key={st} className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={statusFilter.includes(st)}
                      onChange={() => toggleStatusChoice(st)}
                    />
                    <span className="font-mono">{st}</span>
                  </label>
                ))}
              </div>
            </div>

            <div>
              <label className="block font-semibold mb-1">
                Sampling Rate: <span className="font-mono tabular-nums">{samplingRate}%</span>
              </label>
              <input
                type="range"
                min={1}
                max={100}
                value={samplingRate}
                onChange={(e) => setSamplingRate(Number(e.target.value))}
                className="w-full"
              />
              <label className="inline-flex items-center gap-1.5 mt-1 text-[11px] text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={overrideHitl}
                  onChange={(e) => setOverrideHitl(e.target.checked)}
                />
                100% override on thumbs-down or HITL Gate 3 runs
              </label>
            </div>
          </div>

          <div>
            <label className="block font-semibold mb-1.5">Attached Evaluators (Celery / Redis Workers)</label>
            <div className="flex flex-wrap gap-2">
              {evaluators.map((ev) => (
                <label
                  key={ev.slug}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded border text-[11px] cursor-pointer ${
                    selectedEvalSlugs.includes(ev.slug)
                      ? 'bg-white border-primary text-foreground font-semibold'
                      : 'bg-slate-100 border-border text-muted-foreground'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={selectedEvalSlugs.includes(ev.slug)}
                    onChange={() => toggleEvalChoice(ev.slug)}
                  />
                  {ev.name}
                </label>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-border">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={queueOnFail}
                  onChange={(e) => setQueueOnFail(e.target.checked)}
                />
                Auto-route failing traces to Integrity Workbench Annotation Queue below score:
              </label>
              <input
                type="number"
                step="0.05"
                min="0"
                max="1"
                value={failThreshold}
                onChange={(e) => setFailThreshold(Number(e.target.value))}
                className="w-16 rounded border border-input bg-white px-2 py-1 font-mono tabular-nums"
              />
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setBuilderOpen(false)}
                className="px-3 py-1.5 rounded border border-border bg-white text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-1.5 rounded bg-primary text-primary-foreground font-semibold hover:bg-primary/90"
              >
                Save Automation Rule
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Rules Table */}
      <div className="border border-border rounded-xl overflow-x-auto bg-white">
        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-50 border-b border-border text-[11px] font-semibold text-muted-foreground">
              <th className="py-2.5 px-3">Automation Rule</th>
              <th className="py-2.5 px-3">Scope</th>
              <th className="py-2.5 px-3">Sampling</th>
              <th className="py-2.5 px-3">Attached Evaluators</th>
              <th className="py-2.5 px-3">Annotation Queue</th>
              <th className="py-2.5 px-3">State</th>
              <th className="py-2.5 px-3 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-border">
            {automations.map((rule) => (
              <tr key={rule.id} className="hover:bg-slate-50/70">
                <td className="py-2.5 px-3 font-semibold text-foreground">{rule.name}</td>
                <td className="py-2.5 px-3 text-slate-600 font-mono text-[11px]">
                  {rule.surface} · {rule.environment} · {rule.adminTier}
                </td>
                <td className="py-2.5 px-3 font-mono tabular-nums">
                  {rule.samplingRate}%
                  {rule.overrideHitlOrThumbsDown && (
                    <span className="text-[11px] text-amber-700 ml-1.5">(100% HITL/👎)</span>
                  )}
                </td>
                <td className="py-2.5 px-3 text-[11px] text-slate-700">
                  {(rule.evaluatorIds || []).join(', ')}
                </td>
                <td className="py-2.5 px-3 font-mono tabular-nums text-[11px]">
                  {rule.queueOnFail ? `Queue < ${rule.failThreshold}` : 'Disabled'}
                </td>
                <td className="py-2.5 px-3">
                  <button
                    type="button"
                    onClick={() => onToggleAutomation(rule.id)}
                    className={`text-[11px] font-semibold px-2 py-0.5 rounded border ${
                      rule.isActive
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-slate-100 text-slate-500 border-border'
                    }`}
                  >
                    {rule.isActive ? 'Active' : 'Paused'}
                  </button>
                </td>
                <td className="py-2.5 px-3 text-right">
                  <button
                    type="button"
                    onClick={() => onDeleteAutomation(rule.id)}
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

      {/* Integrity Workbench Annotation Queue Feed */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="text-sm font-bold font-heading text-foreground flex items-center gap-1.5">
            <GitPullRequest className="w-4 h-4 text-primary" />
            Integrity Workbench Annotation Queue ({annotationQueue.length})
          </h4>
          <span className="text-[11px] text-muted-foreground">
            Automatically populated when online evaluators flag traces below threshold.
          </span>
        </div>

        <div className="border border-border rounded-xl overflow-x-auto bg-white">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-border text-[11px] font-semibold text-muted-foreground">
                <th className="py-2 px-3">Trace ID</th>
                <th className="py-2 px-3">Failing Evaluator</th>
                <th className="py-2 px-3">Reason</th>
                <th className="py-2 px-3 text-right">Score</th>
                <th className="py-2 px-3">Status</th>
                <th className="py-2 px-3 text-right">Review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {annotationQueue.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-5 text-center text-muted-foreground">
                    No failing traces queued yet. Click &ldquo;Run Worker Sweep&rdquo; above to evaluate recent traces.
                  </td>
                </tr>
              ) : (
                annotationQueue.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/70">
                    <td className="py-2 px-3 font-mono text-[11px]">{String(item.trace_id).slice(0, 14)}</td>
                    <td className="py-2 px-3 font-semibold text-foreground">{item.failing_evaluator}</td>
                    <td className="py-2 px-3 text-slate-700 max-w-md truncate">{item.reason}</td>
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-red-700 font-semibold">
                      {Number(item.score).toFixed(2)}
                    </td>
                    <td className="py-2 px-3 font-mono text-[11px]">{item.status}</td>
                    <td className="py-2 px-3 text-right whitespace-nowrap">
                      {item.status === 'pending' && (
                        <button
                          type="button"
                          onClick={() => onUpdateQueueStatus(item.id, 'reviewed')}
                          className="px-2 py-0.5 rounded border border-border bg-white hover:bg-slate-100 text-[11px] font-medium"
                        >
                          Mark Reviewed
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
