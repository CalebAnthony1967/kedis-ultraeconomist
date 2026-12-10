import React, { useState } from 'react';
import { Play, Code2, Eye, CheckCircle2, AlertTriangle, Wrench, Loader2 } from 'lucide-react';
import SovereignMarkdown from '@/components/shared/SovereignMarkdown';

export default function OutputComparisonGrid({
  columns = [],
  outputs = {},
  isRunning = false,
  onExecuteStagingTool,
  onInjectMockToolAndContinue,
}) {
  const [viewMode, setViewMode] = useState({}); // { [colId]: 'rendered' | 'raw' }
  const [mockToolDrafts, setMockToolDrafts] = useState({}); // { [colId]: string }
  const [steppingCol, setSteppingCol] = useState(null);

  const toggleView = (colId, mode) => {
    setViewMode((prev) => ({ ...prev, [colId]: mode }));
  };

  const handleStageToolRun = async (colId, toolCall) => {
    setSteppingCol(colId);
    try {
      await onExecuteStagingTool(colId, toolCall);
    } finally {
      setSteppingCol(null);
    }
  };

  const handleContinueMock = async (colId, toolCall) => {
    setSteppingCol(colId);
    try {
      const draft = mockToolDrafts[colId] ?? '{\n  "status": "success",\n  "row_count": 12,\n  "denominator": 0\n}';
      await onInjectMockToolAndContinue(colId, toolCall, draft);
    } finally {
      setSteppingCol(null);
    }
  };

  return (
    <div
      className={`grid gap-3 ${
        columns.length === 1
          ? 'grid-cols-1'
          : columns.length === 2
          ? 'grid-cols-1 lg:grid-cols-2'
          : 'grid-cols-1 lg:grid-cols-3'
      }`}
    >
      {columns.map((col, idx) => {
        const out = outputs[col.id] || {};
        const mode = viewMode[col.id] || 'rendered';
        const isStreaming = out.status === 'streaming';
        const isPausedTool = out.status === 'awaiting_tool_step' && Array.isArray(out.toolCalls) && out.toolCalls.length > 0;
        const firstToolCall = isPausedTool ? out.toolCalls[0] : null;

        return (
          <div
            key={col.id}
            className="rounded-lg border border-border bg-white flex flex-col min-h-[340px]"
          >
            {/* Column Telemetry Bar */}
            <div className="px-3.5 py-2.5 border-b border-border bg-slate-50/70 flex flex-wrap items-center justify-between gap-2 rounded-t-lg">
              <div className="min-w-0">
                <div className="text-xs font-semibold text-foreground truncate">
                  {String.fromCharCode(65 + idx)}. {col.label}
                </div>
                <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground font-mono tabular-nums mt-0.5">
                  <span>TTFT {out.ttftMs ?? '—'}ms</span>
                  <span aria-hidden="true">·</span>
                  <span>{out.latencyMs ? `${(out.latencyMs / 1000).toFixed(2)}s` : '—'}</span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {out.usage ? `${out.usage.inputTokens}/${out.usage.outputTokens} tok` : '—'}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>${out.costUsd !== undefined ? Number(out.costUsd).toFixed(4) : '0.0000'}</span>
                </div>
              </div>

              <div className="flex items-center gap-1 bg-slate-200/70 p-0.5 rounded-md shrink-0">
                <button
                  type="button"
                  onClick={() => toggleView(col.id, 'rendered')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                    mode === 'rendered'
                      ? 'bg-white text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Eye className="w-3 h-3" />
                  Rendered
                </button>
                <button
                  type="button"
                  onClick={() => toggleView(col.id, 'raw')}
                  className={`inline-flex items-center gap-1 px-2 py-1 rounded text-[11px] font-medium transition-colors ${
                    mode === 'raw'
                      ? 'bg-white text-foreground shadow-2xs'
                      : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  <Code2 className="w-3 h-3" />
                  Raw JSON
                </button>
              </div>
            </div>

            {/* Schema Validation Bar (when active) */}
            {out.schemaValidation && (out.content || out.status === 'completed') && (
              <div
                className={`px-3.5 py-1.5 border-b border-border text-[11px] flex items-center gap-1.5 ${
                  out.schemaValidation.valid
                    ? 'bg-emerald-50/70 text-emerald-800'
                    : 'bg-red-50/70 text-red-800'
                }`}
              >
                {out.schemaValidation.valid ? (
                  <>
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    <span>Output conforms to active JSON Schema</span>
                  </>
                ) : (
                  <>
                    <AlertTriangle className="w-3.5 h-3.5 text-red-600 shrink-0" />
                    <span className="truncate">
                      Schema mismatch: {(out.schemaValidation.errors || []).join('; ')}
                    </span>
                  </>
                )}
              </div>
            )}

            {/* Output Body */}
            <div className="p-4 flex-1 overflow-y-auto space-y-3">
              {!out.status && !isRunning && (
                <div className="h-full flex flex-col items-center justify-center text-center py-10 text-muted-foreground">
                  <Play className="w-7 h-7 opacity-30 mb-2" />
                  <p className="text-xs font-medium text-foreground">Ready to execute</p>
                  <p className="text-[11px] mt-1 max-w-xs">
                    Click Run Comparison to stream parallel outputs and inspect tool trajectories.
                  </p>
                </div>
              )}

              {isStreaming && !out.content && (
                <div className="flex items-center gap-2 text-xs text-muted-foreground py-4">
                  <Loader2 className="w-4 h-4 animate-spin text-primary" />
                  <span>Streaming response from {col.provider}...</span>
                </div>
              )}

              {mode === 'raw' ? (
                <pre className="text-[11px] font-mono bg-slate-900 text-slate-100 rounded-md p-3 overflow-x-auto leading-relaxed">
                  {JSON.stringify(
                    out.rawJson || {
                      status: out.status || 'idle',
                      finish_reason: out.finishReason || null,
                      content: out.content || '',
                      tool_calls: out.toolCalls || [],
                      trajectory: out.trajectory || [],
                    },
                    null,
                    2
                  )}
                </pre>
              ) : (
                <>
                  {out.content && <SovereignMarkdown content={out.content} className="text-xs" />}

                  {/* Auto-Loop Tool Execution Steps */}
                  {Array.isArray(out.trajectory) && out.trajectory.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-border/70">
                      <div className="text-[11px] font-semibold text-muted-foreground">
                        Auto-Loop MCP Execution ({out.trajectory.length} step{out.trajectory.length === 1 ? '' : 's'})
                      </div>
                      {out.trajectory.map((step, sIdx) => (
                        <div key={sIdx} className="rounded border border-border bg-slate-50/70 p-2.5 text-[11px] space-y-1">
                          <div className="font-mono font-semibold text-slate-800">
                            Step {step.iteration}: {step.toolCall?.function?.name}
                          </div>
                          <pre className="font-mono text-slate-600 overflow-x-auto">
                            {JSON.stringify(step.toolOutput, null, 2)}
                          </pre>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Manual Tool Step Gate */}
                  {isPausedTool && firstToolCall && (
                    <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 space-y-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-amber-950 flex items-center gap-1.5">
                          <Wrench className="w-3.5 h-3.5 text-amber-700" />
                          Manual Tool Step Paused: <code className="font-mono">{firstToolCall.function?.name}</code>
                        </span>
                        <span className="text-[11px] font-mono text-amber-800">{firstToolCall.id}</span>
                      </div>

                      <pre className="rounded border border-amber-200/80 bg-white p-2 text-[11px] font-mono text-slate-800 overflow-x-auto">
                        {firstToolCall.function?.arguments}
                      </pre>

                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          disabled={steppingCol === col.id}
                          onClick={() => handleStageToolRun(col.id, firstToolCall)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-primary text-primary-foreground hover:bg-primary/90 text-xs font-medium disabled:opacity-50"
                        >
                          {steppingCol === col.id ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Play className="w-3.5 h-3.5" />
                          )}
                          Execute Tool in Staging Sandbox
                        </button>
                      </div>

                      <div className="pt-2 border-t border-amber-200/70 space-y-1.5">
                        <label className="block text-[11px] font-medium text-amber-950">
                          Or inject custom mock Tool JSON (e.g. simulate Gate 3 N &lt; 30 / denominator = 0):
                        </label>
                        <textarea
                          value={
                            mockToolDrafts[col.id] ??
                            '{\n  "status": "success",\n  "row_count": 14,\n  "denominator": 0,\n  "warning": "N < 30 sample threshold breached"\n}'
                          }
                          onChange={(e) =>
                            setMockToolDrafts((prev) => ({ ...prev, [col.id]: e.target.value }))
                          }
                          rows={4}
                          className="w-full rounded border border-amber-200 bg-white px-2.5 py-1.5 text-[11px] font-mono"
                        />
                        <button
                          type="button"
                          disabled={steppingCol === col.id}
                          onClick={() => handleContinueMock(col.id, firstToolCall)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-white hover:bg-slate-50 text-xs font-medium text-foreground"
                        >
                          Inject Mock Tool Response & Continue
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
