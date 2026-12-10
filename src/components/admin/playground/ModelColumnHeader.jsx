import React, { useState } from 'react';
import { Plus, X, SlidersHorizontal } from 'lucide-react';
import { PLAYGROUND_MODEL_CATALOG, MCP_TOOL_CATALOG } from '../../../../shared/sovereign/playgroundRunner.js';

export default function ModelColumnHeader({
  columns = [],
  selectedTools = [],
  onUpdateColumn,
  onAddColumn,
  onRemoveColumn,
}) {
  const [expandedHyperCol, setExpandedHyperCol] = useState(null);

  const attachedTools = MCP_TOOL_CATALOG.filter((t) => selectedTools.includes(t.id));

  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-foreground">Model Comparison Matrix</span>
          <span className="text-muted-foreground font-mono tabular-nums">
            {columns.length}/3 active
          </span>
        </div>

        {columns.length < 3 && (
          <button
            type="button"
            onClick={onAddColumn}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-border bg-white hover:bg-slate-50 text-xs font-medium text-foreground whitespace-nowrap shrink-0 transition-colors"
          >
            <Plus className="w-3.5 h-3.5" />
            Add Model
          </button>
        )}
      </div>

      <div
        className={`grid gap-3 ${
          columns.length === 1
            ? 'grid-cols-1'
            : columns.length === 2
            ? 'grid-cols-1 md:grid-cols-2'
            : 'grid-cols-1 md:grid-cols-3'
        }`}
      >
        {columns.map((col, idx) => {
          const isOpen = expandedHyperCol === col.id;
          return (
            <div key={col.id} className="rounded-lg border border-border bg-white p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-semibold text-muted-foreground">
                  Column {String.fromCharCode(65 + idx)}
                </span>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setExpandedHyperCol(isOpen ? null : col.id)}
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] font-medium border transition-colors ${
                      isOpen
                        ? 'border-primary bg-primary/5 text-primary'
                        : 'border-border bg-slate-50 text-slate-700 hover:bg-slate-100'
                    }`}
                  >
                    <SlidersHorizontal className="w-3 h-3" />
                    Params
                  </button>
                  {columns.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onRemoveColumn(col.id)}
                      className="p-1 rounded text-muted-foreground hover:text-red-600 hover:bg-red-50"
                      title="Remove model column"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              </div>

              <select
                value={col.catalogId}
                onChange={(e) => {
                  const chosen = PLAYGROUND_MODEL_CATALOG.find((m) => m.id === e.target.value);
                  if (!chosen) return;
                  onUpdateColumn(col.id, {
                    catalogId: chosen.id,
                    label: chosen.label,
                    provider: chosen.provider,
                    model: chosen.model,
                    mode: chosen.mode,
                    temperature: chosen.defaultTemp,
                  });
                }}
                className="w-full rounded-md border border-input bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-foreground outline-none focus:ring-1 focus:ring-primary"
              >
                {PLAYGROUND_MODEL_CATALOG.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-2 text-[11px] text-muted-foreground font-mono tabular-nums">
                <span>T={col.temperature}</span>
                <span>·</span>
                <span>max={col.maxTokens}</span>
                <span>·</span>
                <span>{col.mode === 'local' ? 'Local vLLM' : 'Cloud'}</span>
              </div>

              {isOpen && (
                <div className="pt-2 border-t border-border/70 grid grid-cols-2 gap-2 text-[11px]">
                  <div>
                    <label className="block text-muted-foreground mb-0.5">Temperature (0–1)</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      max="1"
                      value={col.temperature}
                      onChange={(e) =>
                        onUpdateColumn(col.id, { temperature: Math.min(1, Math.max(0, Number(e.target.value))) })
                      }
                      className="w-full rounded border border-input px-2 py-1 font-mono tabular-nums bg-background"
                    />
                  </div>
                  <div>
                    <label className="block text-muted-foreground mb-0.5">Max Tokens</label>
                    <input
                      type="number"
                      step="100"
                      min="64"
                      max="4096"
                      value={col.maxTokens}
                      onChange={(e) => onUpdateColumn(col.id, { maxTokens: Number(e.target.value) || 1000 })}
                      className="w-full rounded border border-input px-2 py-1 font-mono tabular-nums bg-background"
                    />
                  </div>
                  <div>
                    <label className="block text-muted-foreground mb-0.5">Top-P</label>
                    <input
                      type="number"
                      step="0.05"
                      min="0.1"
                      max="1"
                      value={col.topP}
                      onChange={(e) =>
                        onUpdateColumn(col.id, { topP: Math.min(1, Math.max(0.1, Number(e.target.value))) })
                      }
                      className="w-full rounded border border-input px-2 py-1 font-mono tabular-nums bg-background"
                    />
                  </div>
                  <div>
                    <label className="block text-muted-foreground mb-0.5">Seed</label>
                    <input
                      type="number"
                      value={col.seed ?? ''}
                      placeholder="Auto"
                      onChange={(e) =>
                        onUpdateColumn(col.id, {
                          seed: e.target.value === '' ? null : Number(e.target.value),
                        })
                      }
                      className="w-full rounded border border-input px-2 py-1 font-mono tabular-nums bg-background"
                    />
                  </div>
                  <div className="col-span-2">
                    <label className="block text-muted-foreground mb-0.5">Stop Sequences (comma-separated)</label>
                    <input
                      type="text"
                      value={(col.stop || []).join(', ')}
                      placeholder="e.g. END, </json>"
                      onChange={(e) =>
                        onUpdateColumn(col.id, {
                          stop: e.target.value
                            .split(',')
                            .map((s) => s.trim())
                            .filter(Boolean),
                        })
                      }
                      className="w-full rounded border border-input px-2 py-1 font-mono bg-background"
                    />
                  </div>
                  {attachedTools.length > 0 && (
                    <div className="col-span-2">
                      <label className="block text-muted-foreground mb-0.5">tool_choice</label>
                      <select
                        value={col.toolChoice || 'auto'}
                        onChange={(e) => onUpdateColumn(col.id, { toolChoice: e.target.value })}
                        className="w-full rounded border border-input px-2 py-1 font-mono bg-background"
                      >
                        <option value="auto">auto</option>
                        <option value="required">required</option>
                        <option value="none">none</option>
                        {attachedTools.map((t) => (
                          <option key={t.id} value={t.name}>
                            Force: {t.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
