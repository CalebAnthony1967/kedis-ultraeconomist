import React, { useState } from 'react';
import { Wrench, FileJson, ChevronDown, ChevronUp } from 'lucide-react';
import { MCP_TOOL_CATALOG, OUTPUT_SCHEMA_PRESETS } from '../../../../shared/sovereign/playgroundRunner.js';

export default function ToolAndSchemaDrawer({
  selectedTools = [],
  onChangeTools,
  outputSchemaId = 'none',
  customSchemaText = '',
  onChangeSchema,
}) {
  const [activeDrawer, setActiveDrawer] = useState(null); // 'tools' | 'schema' | null

  const groupedTools = MCP_TOOL_CATALOG.reduce((acc, t) => {
    if (!acc[t.server]) acc[t.server] = [];
    acc[t.server].push(t);
    return acc;
  }, {});

  const toggleTool = (toolId) => {
    if (selectedTools.includes(toolId)) {
      onChangeTools(selectedTools.filter((id) => id !== toolId));
    } else {
      onChangeTools([...selectedTools, toolId]);
    }
  };

  let jsonError = null;
  if (outputSchemaId !== 'none' && customSchemaText.trim()) {
    try {
      JSON.parse(customSchemaText);
    } catch (err) {
      jsonError = err.message;
    }
  }

  return (
    <div className="rounded-lg border border-border bg-white">
      <div className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 rounded-lg">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'tools' ? null : 'tools')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium whitespace-nowrap transition-colors ${
              activeDrawer === 'tools'
                ? 'border-primary bg-primary/5 text-primary'
                : 'border-border bg-white text-foreground hover:bg-slate-50'
            }`}
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>MCP Tools ({selectedTools.length})</span>
            {activeDrawer === 'tools' ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>

          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'schema' ? null : 'schema')}
            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-xs font-medium whitespace-nowrap transition-colors ${
              activeDrawer === 'schema'
                ? 'border-primary bg-primary/5 text-primary'
                : 'border-border bg-white text-foreground hover:bg-slate-50'
            }`}
          >
            <FileJson className="w-3.5 h-3.5" />
            <span>
              Output Schema: {OUTPUT_SCHEMA_PRESETS[outputSchemaId]?.id || 'Custom'}
            </span>
            {activeDrawer === 'schema' ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>

        <span className="text-[11px] text-muted-foreground">
          {selectedTools.length > 0
            ? `${selectedTools.length} MCP schema(s) bound`
            : 'No MCP tools bound'}
        </span>
      </div>

      {activeDrawer === 'tools' && (
        <div className="p-3.5 border-t border-border space-y-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-foreground">
              MCP Tool Schema Binder (4 Sovereign MCP Servers)
            </span>
            <button
              type="button"
              onClick={() => onChangeTools([])}
              className="text-[11px] text-muted-foreground hover:text-foreground"
            >
              Clear All
            </button>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {Object.entries(groupedTools).map(([server, tools]) => (
              <div key={server} className="rounded border border-border p-2.5 bg-slate-50/50 space-y-1.5">
                <div className="text-[11px] font-mono font-semibold text-slate-700">{server}</div>
                {tools.map((tool) => {
                  const checked = selectedTools.includes(tool.id);
                  return (
                    <label
                      key={tool.id}
                      className="flex items-start gap-2 text-xs cursor-pointer hover:bg-white p-1.5 rounded transition-colors"
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleTool(tool.id)}
                        className="mt-0.5 rounded border-input"
                      />
                      <div className="min-w-0">
                        <div className="font-mono font-medium text-foreground">{tool.name}</div>
                        <div className="text-[11px] text-muted-foreground line-clamp-2">{tool.description}</div>
                      </div>
                    </label>
                  );
                })}
              </div>
            ))}
          </div>
        </div>
      )}

      {activeDrawer === 'schema' && (
        <div className="p-3.5 border-t border-border space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="text-xs font-semibold text-foreground">
              Structured Output Enforcer (JSON Schema)
            </label>
            <select
              value={outputSchemaId}
              onChange={(e) => {
                const presetId = e.target.value;
                const preset = OUTPUT_SCHEMA_PRESETS[presetId];
                onChangeSchema(
                  presetId,
                  preset?.schema ? JSON.stringify(preset.schema, null, 2) : ''
                );
              }}
              className="rounded border border-input bg-slate-50 px-2.5 py-1 text-xs font-medium"
            >
              {Object.values(OUTPUT_SCHEMA_PRESETS).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.label}
                </option>
              ))}
            </select>
          </div>

          {outputSchemaId !== 'none' ? (
            <>
              <textarea
                value={customSchemaText}
                onChange={(e) => onChangeSchema('custom', e.target.value)}
                rows={7}
                className="w-full rounded border border-input bg-background px-3 py-2 text-xs font-mono resize-y"
              />
              {jsonError && (
                <p className="text-[11px] text-red-600 font-mono">JSON Syntax Error: {jsonError}</p>
              )}
            </>
          ) : (
            <p className="text-xs text-muted-foreground">
              Select a preset schema (`PlannerDAGSchema`, `HITLDecisionSchema`, `PlotlyChartSpec`) to force grammar-constrained JSON output and live schema validation.
            </p>
          )}
        </div>
      )}
    </div>
  );
}
