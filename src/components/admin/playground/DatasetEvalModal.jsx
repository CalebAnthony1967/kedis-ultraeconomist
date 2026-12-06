import React, { useState, useEffect, useMemo } from 'react';
import { X, Play, CheckCircle2, XCircle, Loader2, Database } from 'lucide-react';
import { GOLDEN_DATASETS, PLAYGROUND_EVALUATORS } from '../../../../shared/sovereign/playgroundRunner.js';
import { runPlaygroundBatchEval } from '@/lib/ai/playgroundClient';

export default function DatasetEvalModal({
  isOpen,
  onClose,
  agentSurface,
  messages,
  columns,
  selectedTools,
  outputSchema,
  customDatasets = [],
  initialDataset = null,
}) {
  const allDatasets = useMemo(() => {
    const map = new Map();
    for (const ds of GOLDEN_DATASETS) map.set(ds.id, ds);
    for (const ds of customDatasets || []) {
      if (ds?.id) map.set(ds.id, ds);
    }
    if (initialDataset?.id && !map.has(initialDataset.id)) {
      map.set(initialDataset.id, initialDataset);
    }
    return Array.from(map.values());
  }, [customDatasets, initialDataset]);

  const defaultDs =
    initialDataset?.id ||
    allDatasets.find((d) => d.agent === agentSurface)?.id ||
    allDatasets[0]?.id ||
    '';
  const [datasetId, setDatasetId] = useState(defaultDs);
  const [selectedEvaluators, setSelectedEvaluators] = useState([
    'hallucination',
    'exact_match',
    'tier_isolation',
    'pii_leakage',
  ]);
  const [isRunning, setIsRunning] = useState(false);
  const [results, setResults] = useState(null);

  useEffect(() => {
    if (!isOpen) return;
    if (initialDataset?.id) {
      setDatasetId(initialDataset.id);
      setResults(null);
      return;
    }
    const matching = allDatasets.find((d) => d.agent === agentSurface);
    if (matching) {
      setDatasetId(matching.id);
    }
  }, [isOpen, initialDataset, agentSurface, allDatasets]);

  if (!isOpen) return null;

  const dataset = allDatasets.find((d) => d.id === datasetId) || allDatasets[0];
  const datasetColumns =
    Array.isArray(dataset?.columns) && dataset.columns.length > 0
      ? dataset.columns
      : ['user_query'];

  const toggleEvaluator = (id) => {
    setSelectedEvaluators((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  };

  const handleRunEval = async () => {
    if (!dataset) return;
    setIsRunning(true);
    try {
      const res = await runPlaygroundBatchEval({
        messages,
        datasetRows: dataset.rows || [],
        columns,
        selectedTools,
        outputSchema,
        selectedEvaluators,
      });
      setResults(res);
    } finally {
      setIsRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-950/50 flex items-center justify-center p-4">
      <div className="bg-white border border-border rounded-xl max-w-5xl w-full max-h-[88vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-border flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Database className="w-4 h-4 text-primary" />
            <div>
              <h2 className="text-sm font-bold font-heading text-foreground">
                Golden Dataset & 9-Pillar Batch Evaluator
              </h2>
              <p className="text-xs text-muted-foreground">
                Binds dataset variables only (never raw multi-thousand-row SQL dumps) across active model columns.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-md hover:bg-slate-100 text-muted-foreground hover:text-foreground"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-5 overflow-y-auto space-y-5 flex-1">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <label className="block text-xs font-semibold text-foreground">Golden Dataset</label>
              <select
                value={dataset?.id || ''}
                onChange={(e) => {
                  setDatasetId(e.target.value);
                  setResults(null);
                }}
                className="w-full rounded-md border border-input bg-slate-50 px-3 py-2 text-xs font-medium"
              >
                {allDatasets.map((ds) => (
                  <option key={ds.id} value={ds.id}>
                    {ds.name} ({(ds.rows || []).length} rows)
                  </option>
                ))}
              </select>
              <p className="text-[11px] text-muted-foreground">{dataset?.description}</p>
              <div className="text-[11px] font-mono text-slate-600 bg-slate-50 border border-border rounded p-2">
                Mapped Columns: {datasetColumns.map((c) => `{{${c}}}`).join(', ')}
              </div>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-semibold text-foreground">
                Inline Evaluators ({selectedEvaluators.length} selected)
              </label>
              <div className="grid grid-cols-2 gap-1.5 border border-border rounded-lg p-2.5 bg-slate-50/60">
                {PLAYGROUND_EVALUATORS.map((ev) => (
                  <label key={ev.id} className="flex items-center gap-2 text-xs cursor-pointer">
                    <input
                      type="checkbox"
                      checked={selectedEvaluators.includes(ev.id)}
                      onChange={() => toggleEvaluator(ev.id)}
                      className="rounded border-input"
                    />
                    <span className="truncate">{ev.label}</span>
                  </label>
                ))}
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-border">
            <span className="text-xs text-muted-foreground font-mono tabular-nums">
              {dataset.rows.length} test cases × {columns.length} model column(s)
            </span>
            <button
              type="button"
              disabled={isRunning || selectedEvaluators.length === 0}
              onClick={handleRunEval}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-semibold disabled:opacity-50"
            >
              {isRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              {isRunning ? 'Running Batch Eval...' : 'Run Batch Evaluation'}
            </button>
          </div>

          {/* Scorecard Results Table */}
          {results && (
            <div className="border border-border rounded-lg overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-border text-[11px] text-muted-foreground uppercase">
                    <th className="p-3">Test Query</th>
                    {columns.map((c, idx) => (
                      <th key={c.id} className="p-3">
                        Col {String.fromCharCode(65 + idx)}: {c.model}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {results.map((r) => (
                    <tr key={r.rowId} className="align-top">
                      <td className="p-3 max-w-xs">
                        <div className="font-medium text-foreground">{r.row.user_query}</div>
                        <div className="text-[11px] font-mono text-muted-foreground mt-0.5">
                          tier={r.row.admin_level || r.row.policy_horizon || 'Default'}
                        </div>
                      </td>
                      {r.columns.map((colRes) => (
                        <td key={colRes.columnId} className="p-3 space-y-1.5">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`inline-flex items-center gap-1 text-xs font-semibold ${
                                colRes.allPassed ? 'text-emerald-700' : 'text-red-700'
                              }`}
                            >
                              {colRes.allPassed ? (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              ) : (
                                <XCircle className="w-3.5 h-3.5" />
                              )}
                              {colRes.allPassed ? 'PASS' : 'FAIL'}
                            </span>
                            <span className="text-[11px] font-mono tabular-nums text-muted-foreground">
                              {colRes.latencyMs}ms
                            </span>
                          </div>
                          <div className="space-y-0.5">
                            {colRes.evalScores.map((ev) => (
                              <div key={ev.id} className="text-[11px] flex items-center justify-between gap-2">
                                <span className="text-slate-600">{ev.label}</span>
                                <span className={`font-mono ${ev.passed ? 'text-emerald-700' : 'text-red-700'}`}>
                                  {ev.passed ? 'OK' : 'FAIL'}
                                </span>
                              </div>
                            ))}
                          </div>
                          <p className="text-[11px] text-muted-foreground line-clamp-2 pt-1 border-t border-border/50">
                            {colRes.content}
                          </p>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
