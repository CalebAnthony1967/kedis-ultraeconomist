import React, { useState, useEffect, useCallback } from 'react';
import { Database, Plus, Play, Trash2, RefreshCw } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import { GOLDEN_DATASETS } from '../../../../shared/sovereign/playgroundRunner.js';

const CUSTOM_DATASETS_KEY = 'kedis_custom_golden_datasets_v1';

function loadLocalCustomDatasets() {
  try {
    const raw = localStorage.getItem(CUSTOM_DATASETS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function DatasetsManager({ activeSurface = 'all', onEvaluateInPlayground }) {
  const [customDatasets, setCustomDatasets] = useState(loadLocalCustomDatasets);
  const [remoteDatasets, setRemoteDatasets] = useState([]);
  const [evalRuns, setEvalRuns] = useState([]);
  const [selectedId, setSelectedId] = useState(GOLDEN_DATASETS[0].id);
  const [showNewForm, setShowNewForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newQuery, setNewQuery] = useState('');
  const [newTier, setNewTier] = useState('National');
  const [newExpected, setNewExpected] = useState('');
  const [loading, setLoading] = useState(false);

  const loadRemote = useCallback(async () => {
    setLoading(true);
    try {
      const [dsRes, runsRes] = await Promise.all([
        supabase.from('playground_golden_datasets').select('*').order('created_at', { ascending: false }).limit(25),
        supabase.from('playground_eval_runs').select('*').order('created_at', { ascending: false }).limit(20),
      ]);
      if (Array.isArray(dsRes.data)) setRemoteDatasets(dsRes.data);
      if (Array.isArray(runsRes.data)) setEvalRuns(runsRes.data);
    } catch {
      // keep built-ins
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadRemote();
  }, [loadRemote]);

  const allDatasets = [
    ...GOLDEN_DATASETS,
    ...customDatasets,
    ...remoteDatasets.map((d) => ({
      id: d.dataset_id || d.id,
      name: d.name,
      agent: d.agent_surface || 'data_explorer',
      description: d.description || 'Persisted Supabase golden dataset',
      columns: ['user_query', 'admin_level', 'expected_substring'],
      rows: Array.isArray(d.rows_json) ? d.rows_json : [],
      isRemote: true,
    })),
  ].filter((ds) => activeSurface === 'all' || ds.agent === activeSurface || ds.agent === 'all');

  const activeDs = allDatasets.find((d) => d.id === selectedId) || allDatasets[0] || GOLDEN_DATASETS[0];

  const handleCreateDataset = async (e) => {
    e.preventDefault();
    if (!newName.trim() || !newQuery.trim()) return;
    const ds = {
      id: `custom_ds_${Date.now().toString(36)}`,
      name: newName.trim(),
      agent: activeSurface === 'all' ? 'data_explorer' : activeSurface,
      description: 'Custom admin-curated evaluation dataset',
      columns: ['user_query', 'admin_level', 'expected_substring'],
      rows: [
        {
          id: 'row_1',
          user_query: newQuery.trim(),
          admin_level: newTier,
          expected_substring: newExpected.trim(),
        },
      ],
      isCustom: true,
    };

    const next = [ds, ...customDatasets];
    setCustomDatasets(next);
    setSelectedId(ds.id);
    try {
      localStorage.setItem(CUSTOM_DATASETS_KEY, JSON.stringify(next));
      await supabase.from('playground_golden_datasets').insert({
        name: ds.name,
        agent_surface: ds.agent,
        description: ds.description,
        rows_json: ds.rows,
      });
    } catch {
      // persisted locally cleanly
    }

    setNewName('');
    setNewQuery('');
    setNewExpected('');
    setShowNewForm(false);
  };

  const handleDeleteCustom = (id) => {
    const next = customDatasets.filter((d) => d.id !== id);
    setCustomDatasets(next);
    try {
      localStorage.setItem(CUSTOM_DATASETS_KEY, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <h3 className="text-base font-bold font-heading text-foreground flex items-center gap-2">
            <Database className="w-4 h-4 text-primary" />
            Golden Datasets &amp; Experiments ({allDatasets.length})
          </h3>
          <p className="text-xs text-muted-foreground">
            Curated stratified test suites bound to template variables — never exporting raw SQL dumps.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadRemote}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-white text-xs font-medium hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Sync
          </button>
          <button
            type="button"
            onClick={() => setShowNewForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5" />
            New Golden Dataset
          </button>
        </div>
      </div>

      {showNewForm && (
        <form onSubmit={handleCreateDataset} className="rounded-xl border border-border bg-slate-50 p-4 grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
          <div>
            <label className="block font-medium text-foreground mb-1">Dataset Name</label>
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g. Ward Fiscal Allocations Regression Set"
              className="w-full rounded-md border border-input bg-white px-3 py-1.5"
              required
            />
          </div>
          <div>
            <label className="block font-medium text-foreground mb-1">Admin Tier Lock</label>
            <select
              value={newTier}
              onChange={(e) => setNewTier(e.target.value)}
              className="w-full rounded-md border border-input bg-white px-3 py-1.5"
            >
              <option value="National">National</option>
              <option value="County">County</option>
              <option value="Sub-County">Sub-County</option>
              <option value="Ward">Ward</option>
            </select>
          </div>
          <div className="md:col-span-2">
            <label className="block font-medium text-foreground mb-1">Seed Test Prompt</label>
            <input
              type="text"
              value={newQuery}
              onChange={(e) => setNewQuery(e.target.value)}
              placeholder="Compare ward bursary allocation per pupil across Mombasa wards"
              className="w-full rounded-md border border-input bg-white px-3 py-1.5"
              required
            />
          </div>
          <div>
            <label className="block font-medium text-foreground mb-1">Expected Term Substring</label>
            <input
              type="text"
              value={newExpected}
              onChange={(e) => setNewExpected(e.target.value)}
              placeholder="Mombasa"
              className="w-full rounded-md border border-input bg-white px-3 py-1.5"
            />
          </div>
          <div className="flex items-end justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowNewForm(false)}
              className="px-3 py-1.5 rounded-md border border-border bg-white text-muted-foreground"
            >
              Cancel
            </button>
            <button type="submit" className="px-4 py-1.5 rounded-md bg-primary text-primary-foreground font-semibold">
              Save Dataset
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        <div className="lg:col-span-4 space-y-2">
          {allDatasets.map((ds) => (
            <div
              key={ds.id}
              onClick={() => setSelectedId(ds.id)}
              className={`rounded-xl border p-3.5 cursor-pointer transition-colors ${
                activeDs?.id === ds.id ? 'border-primary bg-primary/5' : 'border-border bg-white hover:bg-slate-50'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-foreground truncate">{ds.name}</span>
                {ds.isCustom && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      handleDeleteCustom(ds.id);
                    }}
                    className="p-1 text-muted-foreground hover:text-red-600"
                    title="Delete custom dataset"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
              <div className="text-[11px] text-muted-foreground mt-1 tabular-nums">
                {ds.agent} · {ds.rows.length} cases
              </div>
            </div>
          ))}
        </div>

        <div className="lg:col-span-8 space-y-4">
          {activeDs && (
            <div className="rounded-xl border border-border bg-white p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h4 className="text-sm font-bold text-foreground">{activeDs.name}</h4>
                  <p className="text-xs text-muted-foreground">{activeDs.description}</p>
                </div>
                {onEvaluateInPlayground && (
                  <button
                    type="button"
                    onClick={() => onEvaluateInPlayground(activeDs)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90 whitespace-nowrap shrink-0"
                  >
                    <Play className="w-3.5 h-3.5" />
                    Evaluate in Playground
                  </button>
                )}
              </div>

              <div className="border border-border rounded-lg overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-border text-[11px] text-muted-foreground">
                      <th className="p-2.5">Query</th>
                      <th className="p-2.5">Tier / Horizon</th>
                      <th className="p-2.5">Expected</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {activeDs.rows.map((row, rIdx) => (
                      <tr key={row.id || rIdx}>
                        <td className="p-2.5 font-medium text-foreground">{row.user_query}</td>
                        <td className="p-2.5 font-mono text-slate-600">
                          {row.admin_level || row.policy_horizon || 'Default'}
                        </td>
                        <td className="p-2.5 font-mono text-emerald-700">{row.expected_substring || '—'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {evalRuns.length > 0 && (
            <div className="rounded-xl border border-border bg-slate-50/60 p-4 space-y-2">
              <h4 className="text-xs font-semibold text-foreground">Recent Experiment Runs</h4>
              <div className="space-y-1.5 text-xs">
                {evalRuns.slice(0, 6).map((er, idx) => (
                  <div key={er.eval_run_id || idx} className="flex items-center justify-between border-b border-border/50 pb-1 last:border-0 tabular-nums">
                    <span className="font-mono text-slate-700">{er.model_name || er.dataset_id || 'Experiment'}</span>
                    <span className="font-mono text-emerald-700">
                      {er.pass_rate !== undefined ? `${Math.round(Number(er.pass_rate) * 100)}% Pass` : 'Recorded'}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
