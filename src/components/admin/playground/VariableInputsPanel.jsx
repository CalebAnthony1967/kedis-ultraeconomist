import React, { useState } from 'react';
import { Braces, Database } from 'lucide-react';
import { GOLDEN_DATASETS } from '../../../../shared/sovereign/playgroundRunner.js';

export default function VariableInputsPanel({ detectedVars = [], variables = {}, onChange }) {
  const [selectedDatasetId, setSelectedDatasetId] = useState('');

  const handleLoadSampleRow = (datasetId, rowIdx = 0) => {
    setSelectedDatasetId(datasetId);
    const ds = GOLDEN_DATASETS.find((d) => d.id === datasetId);
    if (!ds || !ds.rows[rowIdx]) return;
    const row = ds.rows[rowIdx];
    const next = { ...variables };
    for (const key of Object.keys(row)) {
      if (key !== 'id' && key !== 'expected_substring' && key !== 'forbidden_substring') {
        next[key] = row[key];
      }
    }
    onChange(next);
  };

  return (
    <div className="rounded-lg border border-border bg-white p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Braces className="w-3.5 h-3.5 text-primary" />
          <h3 className="text-xs font-semibold text-foreground">Template Variables</h3>
          <span className="text-[11px] text-muted-foreground font-mono tabular-nums">
            ({detectedVars.length})
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <Database className="w-3 h-3 text-muted-foreground" />
          <select
            value={selectedDatasetId}
            onChange={(e) => handleLoadSampleRow(e.target.value, 0)}
            className="rounded border border-input bg-slate-50 px-2 py-1 text-[11px] text-foreground outline-none"
          >
            <option value="">Bind Golden Row...</option>
            {GOLDEN_DATASETS.map((ds) => (
              <option key={ds.id} value={ds.id}>
                {ds.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {detectedVars.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          Add <code className="font-mono bg-slate-100 px-1 py-0.5 rounded">{'{{variable_name}}'}</code> inside any message block to populate test inputs automatically.
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-2.5">
          {detectedVars.map((varName) => (
            <div key={varName}>
              <label className="block text-[11px] font-mono text-slate-600 mb-1">
                {`{{${varName}}}`}
              </label>
              <input
                type="text"
                value={variables[varName] ?? ''}
                onChange={(e) => onChange({ ...variables, [varName]: e.target.value })}
                placeholder={`Enter test value for ${varName}...`}
                className="w-full rounded-md border border-input bg-background px-2.5 py-1.5 text-xs focus:outline-none focus:ring-1 focus:ring-primary"
              />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
