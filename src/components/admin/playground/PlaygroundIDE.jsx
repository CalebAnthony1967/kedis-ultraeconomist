import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  Play, Square, GitCommit, Database, RotateCcw, Sparkles, CheckCircle2,
} from 'lucide-react';
import { useToast } from '@/components/ui/use-toast';
import MessageStackEditor from './MessageStackEditor';
import VariableInputsPanel from './VariableInputsPanel';
import ModelColumnHeader from './ModelColumnHeader';
import ToolAndSchemaDrawer from './ToolAndSchemaDrawer';
import OutputComparisonGrid from './OutputComparisonGrid';
import DatasetEvalModal from './DatasetEvalModal';
import {
  PROMPT_REGISTRY_BUNDLES,
  PLAYGROUND_MODEL_CATALOG,
  OUTPUT_SCHEMA_PRESETS,
  parseTemplateVariables,
} from '../../../../shared/sovereign/playgroundRunner.js';
import {
  runPlaygroundMatrix,
  stepPlaygroundTool,
  hydrateTraceForPlayground,
  commitPromptRegistryVersion,
} from '@/lib/ai/playgroundClient';

const REGISTRY_STORAGE_KEY = 'kedis_prompt_registry_commits_v1';

function loadSavedBundles() {
  try {
    const raw = localStorage.getItem(REGISTRY_STORAGE_KEY);
    if (!raw) return PROMPT_REGISTRY_BUNDLES;
    const saved = JSON.parse(raw);
    return Array.isArray(saved) && saved.length > 0 ? saved : PROMPT_REGISTRY_BUNDLES;
  } catch {
    return PROMPT_REGISTRY_BUNDLES;
  }
}

function makeColumnFromCatalog(catalogEntry, suffix) {
  return {
    id: `col_${suffix}_${Date.now().toString(36).slice(-4)}`,
    catalogId: catalogEntry.id,
    label: catalogEntry.label,
    provider: catalogEntry.provider,
    model: catalogEntry.model,
    mode: catalogEntry.mode,
    temperature: catalogEntry.defaultTemp,
    maxTokens: 1100,
    topP: 1.0,
    stop: [],
    seed: null,
    toolChoice: 'auto',
  };
}

export default function PlaygroundIDE({
  initialAgentSurface = 'data_explorer',
  traceId = null,
  runId = null,
  promptVersion = null,
  initialDataset = null,
  evalTriggerKey = 0,
}) {
  const { toast } = useToast();
  const [bundles, setBundles] = useState(loadSavedBundles);
  const [agentSurface, setAgentSurface] = useState(initialAgentSurface);

  const initialBundle = useMemo(() => {
    if (promptVersion) {
      const byVer = bundles.find((b) => b.id === promptVersion || b.version === promptVersion || b.commitSha === promptVersion);
      if (byVer) return byVer;
    }
    return bundles.find((b) => b.agent === initialAgentSurface) || bundles[0];
  }, [bundles, initialAgentSurface, promptVersion]);

  const [selectedBundleId, setSelectedBundleId] = useState(initialBundle.id);
  const [messages, setMessages] = useState(() => JSON.parse(JSON.stringify(initialBundle.messages)));
  const [variables, setVariables] = useState(() => ({ ...(initialBundle.variables || {}) }));
  const [selectedTools, setSelectedTools] = useState(() => [...(initialBundle.defaultTools || [])]);
  const [outputSchemaId, setOutputSchemaId] = useState(initialBundle.outputSchemaId || 'none');
  const [customSchemaText, setCustomSchemaText] = useState('');

  const [columns, setColumns] = useState(() => [
    makeColumnFromCatalog(PLAYGROUND_MODEL_CATALOG[0], 'a'),
    makeColumnFromCatalog(PLAYGROUND_MODEL_CATALOG[1], 'b'),
  ]);
  const [outputs, setOutputs] = useState({});
  const [isRunning, setIsRunning] = useState(false);
  const [autoLoopTools, setAutoLoopTools] = useState(false);
  const [maxIterations, setMaxIterations] = useState(3);
  const [hydratedBadge, setHydratedBadge] = useState(null);
  const [evalModalOpen, setEvalModalOpen] = useState(false);
  const [commitOpen, setCommitOpen] = useState(false);
  const [commitMessage, setCommitMessage] = useState('');

  const abortRef = useRef(null);

  // Sync parent agent switcher if toggled externally
  useEffect(() => {
    setAgentSurface(initialAgentSurface);
  }, [initialAgentSurface]);

  const loadBundle = (bundle) => {
    setSelectedBundleId(bundle.id);
    setMessages(JSON.parse(JSON.stringify(bundle.messages)));
    setVariables({ ...(bundle.variables || {}) });
    setSelectedTools([...(bundle.defaultTools || [])]);
    setOutputSchemaId(bundle.outputSchemaId || 'none');
    setCustomSchemaText('');
    setOutputs({});
    setHydratedBadge(null);
  };

  // Sync external promptVersion selection from Registry tab or URL params
  useEffect(() => {
    if (!promptVersion) return;
    const latestBundles = loadSavedBundles();
    const match = latestBundles.find(
      (b) => b.id === promptVersion || b.version === promptVersion || b.commitSha === promptVersion
    );
    if (match) {
      setBundles(latestBundles);
      loadBundle(match);
    }
  }, [promptVersion]);

  // Open Dataset Eval Modal when launched from Datasets & Experiments tab
  useEffect(() => {
    if (!initialDataset) return;
    if (initialDataset.agent === 'data_explorer' || initialDataset.agent === 'alpha_economist') {
      setAgentSurface(initialDataset.agent);
    }
    setEvalModalOpen(true);
  }, [initialDataset, evalTriggerKey]);

  // Hydrate from ?trace_id=...&run_id=... deep links
  useEffect(() => {
    if (!traceId && !runId) return;
    let cancelled = false;
    hydrateTraceForPlayground(traceId, runId).then((hydrated) => {
      if (cancelled || !hydrated) return;
      if (hydrated.agentSurface) setAgentSurface(hydrated.agentSurface);
      if (Array.isArray(hydrated.messages)) setMessages(hydrated.messages);
      if (hydrated.variables) setVariables(hydrated.variables);
      setHydratedBadge(hydrated.traceMeta || { traceId, runId });
      toast({
        title: 'Hydrated Trace Snapshot',
        description: `Loaded state from trace ${String(traceId || runId).slice(0, 12)}...`,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [traceId, runId, toast]);

  const detectedVars = useMemo(() => parseTemplateVariables(messages), [messages]);

  const handleAgentSwitch = (nextAgent) => {
    setAgentSurface(nextAgent);
    const matchingBundle = bundles.find((b) => b.agent === nextAgent) || bundles[0];
    if (matchingBundle) {
      loadBundle(matchingBundle);
    }
  };

  const activeSchemaPayload = useMemo(() => {
    if (outputSchemaId === 'none') return null;
    if (outputSchemaId === 'custom') {
      try {
        return JSON.parse(customSchemaText);
      } catch {
        return null;
      }
    }
    return OUTPUT_SCHEMA_PRESETS[outputSchemaId]?.schema || null;
  }, [outputSchemaId, customSchemaText]);

  const handleRunComparison = async (overrideMessages = null, targetColId = null) => {
    const activeMessages = overrideMessages || messages;
    const colsToRun = targetColId ? columns.filter((c) => c.id === targetColId) : columns;
    if (colsToRun.length === 0) return;

    setIsRunning(true);
    setOutputs((prev) => {
      const next = { ...prev };
      for (const col of colsToRun) {
        next[col.id] = { status: 'streaming', content: '', toolCalls: [], trajectory: [] };
      }
      return next;
    });

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await runPlaygroundMatrix({
        messages: activeMessages,
        variables,
        columns: colsToRun,
        selectedTools,
        outputSchema: activeSchemaPayload,
        autoLoopTools,
        maxIterations,
        signal: controller.signal,
        onEvent: (evt) => {
          if (evt.type === 'token' && evt.columnId) {
            setOutputs((prev) => ({
              ...prev,
              [evt.columnId]: {
                ...(prev[evt.columnId] || {}),
                status: 'streaming',
                content: (prev[evt.columnId]?.content || '') + evt.chunk,
              },
            }));
          } else if (evt.type === 'column_done' && evt.columnId && evt.payload) {
            setOutputs((prev) => ({
              ...prev,
              [evt.columnId]: evt.payload,
            }));
          }
        },
      });
    } catch (err) {
      if (err?.name !== 'AbortError') {
        toast({
          title: 'Playground run failed',
          description: err.message || 'Execution interrupted',
          variant: 'destructive',
        });
      }
    } finally {
      abortRef.current = null;
      setIsRunning(false);
    }
  };

  const handleStop = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setIsRunning(false);
  };

  const appendToolTrajectoryAndContinue = async (colId, toolCall, toolContentString) => {
    const nextStack = [
      ...messages,
      {
        id: `ai_step_${Date.now()}`,
        role: 'AI',
        muted: false,
        content: '',
        tool_calls: [toolCall],
      },
      {
        id: `tool_step_${Date.now()}`,
        role: 'Tool',
        muted: false,
        tool_call_id: toolCall.id || 'call_step_1',
        name: toolCall.function?.name || 'execute_query',
        content: toolContentString,
      },
    ];
    setMessages(nextStack);
    await handleRunComparison(nextStack, colId);
  };

  const handleExecuteStagingTool = async (colId, toolCall) => {
    const output = await stepPlaygroundTool(toolCall);
    await appendToolTrajectoryAndContinue(colId, toolCall, JSON.stringify(output, null, 2));
  };

  const handleInjectMockToolAndContinue = async (colId, toolCall, mockJsonString) => {
    await appendToolTrajectoryAndContinue(colId, toolCall, mockJsonString);
  };

  const handleCommitPrompt = async () => {
    const activeBundle = bundles.find((b) => b.id === selectedBundleId) || bundles[0];
    const verMatch = String(activeBundle?.version || 'v1.0.0').match(/v?(\d+)\.(\d+)\.(\d+)/);
    const nextVersion = verMatch
      ? `v${verMatch[1]}.${verMatch[2]}.${Number(verMatch[3]) + 1}`
      : 'v1.0.1';

    const res = await commitPromptRegistryVersion({
      bundleId: selectedBundleId,
      agentSurface,
      version: nextVersion,
      commitMessage: commitMessage || 'Updated prompt stack from Playground IDE',
      messages,
      hyperparams: columns[0],
    });

    const newBundle = {
      ...activeBundle,
      id: `${selectedBundleId}_${res.sha}`,
      agent: agentSurface,
      version: nextVersion,
      commitSha: res.sha,
      tag: 'playground-commit',
      label: `${activeBundle.id.split('_')[0]} (${nextVersion} · ${res.sha})`,
      messages: JSON.parse(JSON.stringify(messages)),
      variables: { ...variables },
      defaultTools: [...selectedTools],
      outputSchemaId,
    };

    const nextBundles = [newBundle, ...bundles];
    setBundles(nextBundles);
    setSelectedBundleId(newBundle.id);
    try {
      localStorage.setItem(REGISTRY_STORAGE_KEY, JSON.stringify(nextBundles));
    } catch {
      // ignore storage quota
    }
    setCommitOpen(false);
    setCommitMessage('');
    toast({
      title: `Committed ${nextVersion}`,
      description: `Saved to Prompt Registry (SHA: ${res.sha})`,
    });
  };

  return (
    <div className="space-y-4">
      {/* Top IDE Command Bar */}
      <div className="rounded-xl border border-border bg-white p-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Admin Agent Target Dropdown */}
          <div className="flex items-center gap-1.5">
            <label className="text-xs font-semibold text-foreground whitespace-nowrap">Target Agent:</label>
            <select
              value={agentSurface}
              onChange={(e) => handleAgentSwitch(e.target.value)}
              className="rounded-md border border-input bg-slate-50 px-2.5 py-1.5 text-xs font-semibold text-foreground outline-none focus:ring-1 focus:ring-primary"
            >
              <option value="data_explorer">KEDIS Data Explorer Agent</option>
              <option value="alpha_economist">AlphaEconomist Institutional GPT</option>
            </select>
          </div>

          {/* Prompt & SKILL.md Registry Loader */}
          <div className="flex items-center gap-1.5">
            <label className="text-xs font-medium text-muted-foreground whitespace-nowrap">Registry:</label>
            <select
              value={selectedBundleId}
              onChange={(e) => {
                const found = bundles.find((b) => b.id === e.target.value);
                if (found) loadBundle(found);
              }}
              className="rounded-md border border-input bg-white px-2.5 py-1.5 text-xs font-mono text-foreground max-w-[270px] outline-none focus:ring-1 focus:ring-primary"
            >
              {bundles.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>

          {hydratedBadge && (
            <span className="text-[11px] font-mono text-emerald-700 inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              Trace hydrated ({String(hydratedBadge.traceId || hydratedBadge.runId).slice(0, 8)})
            </span>
          )}
        </div>

        {/* Right Controls */}
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 border border-border rounded-md px-2.5 py-1 bg-slate-50 text-xs">
            <span className="text-muted-foreground whitespace-nowrap">Tool Loop:</span>
            <select
              value={autoLoopTools ? 'auto' : 'manual'}
              onChange={(e) => setAutoLoopTools(e.target.value === 'auto')}
              className="bg-transparent font-medium text-foreground outline-none"
            >
              <option value="manual">Manual Step</option>
              <option value="auto">Auto-Loop</option>
            </select>
            {autoLoopTools && (
              <input
                type="number"
                min="1"
                max="5"
                value={maxIterations}
                onChange={(e) => setMaxIterations(Number(e.target.value) || 3)}
                className="w-10 rounded border border-input bg-white px-1 py-0.5 text-center font-mono text-[11px]"
                title="Max tool iterations"
              />
            )}
          </div>

          <button
            type="button"
            onClick={() => setEvalModalOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-white hover:bg-slate-50 text-xs font-medium text-foreground whitespace-nowrap shrink-0"
          >
            <Database className="w-3.5 h-3.5" />
            Dataset Eval
          </button>

          <button
            type="button"
            onClick={() => setCommitOpen((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-border bg-white hover:bg-slate-50 text-xs font-medium text-foreground whitespace-nowrap shrink-0"
          >
            <GitCommit className="w-3.5 h-3.5" />
            Commit Version
          </button>

          <button
            type="button"
            onClick={() => {
              const found = bundles.find((b) => b.id === selectedBundleId) || bundles[0];
              loadBundle(found);
            }}
            className="p-1.5 rounded-md border border-border bg-white hover:bg-slate-50 text-muted-foreground hover:text-foreground"
            title="Reset stack to loaded registry version"
          >
            <RotateCcw className="w-3.5 h-3.5" />
          </button>

          {isRunning ? (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-red-600 hover:bg-red-700 text-white text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              Stop
            </button>
          ) : (
            <button
              type="button"
              onClick={() => handleRunComparison()}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-md bg-primary hover:bg-primary/90 text-primary-foreground text-xs font-semibold whitespace-nowrap shrink-0"
            >
              <Play className="w-3.5 h-3.5" />
              Run Comparison ({columns.length})
            </button>
          )}
        </div>
      </div>

      {/* Commit Prompt Version Inline Drawer */}
      {commitOpen && (
        <div className="rounded-lg border border-border bg-slate-50 p-3 flex flex-wrap items-center gap-2">
          <Sparkles className="w-4 h-4 text-primary shrink-0" />
          <input
            type="text"
            value={commitMessage}
            onChange={(e) => setCommitMessage(e.target.value)}
            placeholder="Commit message (e.g., Tighten Ward tier lock + Gate 3 N<30 rule)..."
            className="flex-1 min-w-[240px] rounded-md border border-input bg-white px-3 py-1.5 text-xs"
          />
          <button
            type="button"
            onClick={handleCommitPrompt}
            className="px-3 py-1.5 rounded-md bg-primary text-primary-foreground text-xs font-semibold hover:bg-primary/90"
          >
            Save & Bump Version
          </button>
          <button
            type="button"
            onClick={() => setCommitOpen(false)}
            className="px-3 py-1.5 rounded-md border border-border bg-white text-xs text-muted-foreground hover:text-foreground"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Synchronized 4-Pane Workspace Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* Pane 1 (Left/Center): Prompt & Trajectory Composer + Template Variables */}
        <div className="xl:col-span-5 space-y-4">
          <div className="rounded-xl border border-border bg-slate-50/50 p-3.5">
            <MessageStackEditor messages={messages} onChange={setMessages} />
          </div>

          <VariableInputsPanel
            detectedVars={detectedVars}
            variables={variables}
            onChange={setVariables}
          />
        </div>

        {/* Panes 2 & 3 (Right): Model Matrix + Tools/Schema + Live Parallel Output Inspector */}
        <div className="xl:col-span-7 space-y-4">
          <div className="rounded-xl border border-border bg-slate-50/50 p-3.5 space-y-3">
            <ModelColumnHeader
              columns={columns}
              selectedTools={selectedTools}
              onUpdateColumn={(colId, patch) =>
                setColumns((prev) => prev.map((c) => (c.id === colId ? { ...c, ...patch } : c)))
              }
              onAddColumn={() => {
                if (columns.length >= 3) return;
                const nextCatalog =
                  PLAYGROUND_MODEL_CATALOG[columns.length] || PLAYGROUND_MODEL_CATALOG[2];
                setColumns((prev) => [
                  ...prev,
                  makeColumnFromCatalog(nextCatalog, String.fromCharCode(97 + prev.length)),
                ]);
              }}
              onRemoveColumn={(colId) =>
                setColumns((prev) => prev.filter((c) => c.id !== colId))
              }
            />

            <ToolAndSchemaDrawer
              selectedTools={selectedTools}
              onChangeTools={setSelectedTools}
              outputSchemaId={outputSchemaId}
              customSchemaText={customSchemaText}
              onChangeSchema={(id, text) => {
                setOutputSchemaId(id);
                setCustomSchemaText(text);
              }}
            />
          </div>

          <OutputComparisonGrid
            columns={columns}
            outputs={outputs}
            isRunning={isRunning}
            onExecuteStagingTool={handleExecuteStagingTool}
            onInjectMockToolAndContinue={handleInjectMockToolAndContinue}
          />
        </div>
      </div>

      {/* Pane 4 Modal: Golden Dataset & 9-Pillar Evaluators */}
      <DatasetEvalModal
        isOpen={evalModalOpen}
        onClose={() => setEvalModalOpen(false)}
        agentSurface={agentSurface}
        messages={messages}
        columns={columns}
        selectedTools={selectedTools}
        outputSchema={activeSchemaPayload}
        initialDataset={initialDataset}
        customDatasets={initialDataset ? [initialDataset] : []}
      />
    </div>
  );
}
