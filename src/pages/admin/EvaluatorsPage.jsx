import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, ShieldCheck } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import EvaluatorsSuite from '@/components/admin/evaluators/EvaluatorsSuite';

export default function EvaluatorsPage() {
  const [activeSurface, setActiveSurface] = useState('all');
  const [runs, setRuns] = useState([]);
  const [scores, setScores] = useState([]);

  useEffect(() => {
    let cancelled = false;
    async function loadTelemetry() {
      try {
        const [rRes, sRes] = await Promise.all([
          supabase
            .from('agent_runs')
            .select('run_id, trace_id, status, ttft_ms, latency_ms, inputs_json, outputs_json, metadata_jsonb, created_at')
            .order('created_at', { ascending: false })
            .limit(40),
          supabase
            .from('evaluator_scores')
            .select('trace_id, pillar_name, score, evaluator_type, passed, created_at')
            .order('created_at', { ascending: false })
            .limit(100),
        ]);
        if (cancelled) return;
        if (!rRes.error && Array.isArray(rRes.data)) setRuns(rRes.data);
        if (!sRes.error && Array.isArray(sRes.data)) setScores(sRes.data);
      } catch {
        // ignore if tables are not yet provisioned
      }
    }
    loadTelemetry();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <div className="space-y-5 max-w-[1600px] mx-auto pb-12">
      <div className="bg-card border border-border rounded-xl px-5 py-4 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
            <span className="font-semibold text-emerald-800">Module 2 · Evaluators, Automations &amp; Alerts Suite</span>
          </div>
          <h1 className="text-xl font-bold font-heading text-foreground mt-1">
            Sovereign Guardrail Evaluators &amp; Governance Alerts
          </h1>
          <p className="text-xs text-muted-foreground">
            Configure the 9-section / 32-template evaluator suite, online trace automations, and real-time drift alerts across Data Explorer and AlphaEconomist.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="flex bg-secondary p-1 rounded-lg border border-border text-xs">
            {[
              { id: 'all', label: 'All Agents' },
              { id: 'data_explorer', label: 'Data Explorer' },
              { id: 'alpha_economist', label: 'AlphaEconomist' },
            ].map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => setActiveSurface(s.id)}
                className={`px-3 py-1 rounded-md font-semibold transition whitespace-nowrap ${
                  activeSurface === s.id ? 'bg-card text-foreground border border-border' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {s.label}
              </button>
            ))}
          </div>

          <Link
            to="/admin/agent-control"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-white text-xs font-semibold text-foreground hover:bg-slate-50"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Control Plane</span>
          </Link>
        </div>
      </div>

      <div className="bg-card border border-border rounded-xl p-5">
        <EvaluatorsSuite activeSurface={activeSurface} runs={runs} scores={scores} />
      </div>
    </div>
  );
}
