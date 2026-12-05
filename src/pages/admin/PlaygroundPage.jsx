import React from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ArrowLeft, ShieldCheck, Terminal } from 'lucide-react';
import PlaygroundIDE from '@/components/admin/playground/PlaygroundIDE';

export default function PlaygroundPage() {
  const [searchParams] = useSearchParams();
  const traceId = searchParams.get('trace_id');
  const runId = searchParams.get('run_id');
  const promptVersion = searchParams.get('prompt_version');
  const agentParam = searchParams.get('agent');
  const initialAgentSurface =
    agentParam === 'alpha_economist' || agentParam === 'data_explorer'
      ? agentParam
      : 'data_explorer';

  return (
    <div className="space-y-4 max-w-[1600px] mx-auto pb-12">
      <div className="bg-card border border-border rounded-xl px-5 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded-md">
              <Terminal className="w-3.5 h-3.5 text-emerald-700" />
              Module 7 · Prompt &amp; Agent Playground IDE
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-mono text-muted-foreground">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-600" />
              Sovereign Dual-Mode Gateway
            </span>
          </div>
          <h1 className="text-xl font-bold font-heading text-foreground mt-1.5">
            KEDIS Prompt &amp; Agent Playground
          </h1>
          <p className="text-xs text-muted-foreground">
            Iterate on system prompts, 6-role trajectories, MCP tool schemas, multi-model matrices, and 9-pillar evaluations for Data Explorer and AlphaEconomist.
          </p>
        </div>

        <Link
          to="/admin/agent-control"
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-border bg-white text-xs font-semibold text-foreground hover:bg-slate-50 transition shrink-0"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
          <span>Back to Agent Control Plane</span>
        </Link>
      </div>

      <PlaygroundIDE
        initialAgentSurface={initialAgentSurface}
        traceId={traceId}
        runId={runId}
        promptVersion={promptVersion}
      />
    </div>
  );
}
