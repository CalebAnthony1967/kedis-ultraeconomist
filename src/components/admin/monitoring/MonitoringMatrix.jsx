import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { RefreshCw, BarChart3 } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import SovereignPlotlyChart from '@/components/shared/SovereignPlotlyChart';

const TIME_WINDOWS = [
  { id: '24h', label: '24 Hours', hours: 24 },
  { id: '7d', label: '7 Days', hours: 24 * 7 },
  { id: '30d', label: '30 Days', hours: 24 * 30 },
];

export default function MonitoringMatrix({ activeSurface = 'all' }) {
  const [windowId, setWindowId] = useState('30d');
  const [loading, setLoading] = useState(true);
  const [runs, setRuns] = useState([]);
  const [scores, setScores] = useState([]);
  const [hitlRows, setHitlRows] = useState([]);

  const loadTelemetry = useCallback(async () => {
    setLoading(true);
    try {
      const hours = TIME_WINDOWS.find((w) => w.id === windowId)?.hours || 720;
      const sinceIso = new Date(Date.now() - hours * 3600 * 1000).toISOString();

      const [runsRes, scoresRes, hitlRes] = await Promise.all([
        supabase
          .from('agent_runs')
          .select('run_id, status, ttft_ms, latency_ms, inputs_json, outputs_json, metadata_jsonb, created_at')
          .gte('created_at', sinceIso)
          .order('created_at', { ascending: true })
          .limit(300),
        supabase
          .from('evaluator_scores')
          .select('pillar_name, score, evaluator_type, passed, created_at')
          .gte('created_at', sinceIso)
          .order('created_at', { ascending: true })
          .limit(400),
        supabase
          .from('hitl_approvals')
          .select('id, gate_type, decision, created_at')
          .gte('created_at', sinceIso)
          .order('created_at', { ascending: true })
          .limit(200),
      ]);

      const rawRuns = Array.isArray(runsRes.data) ? runsRes.data : [];
      const filteredRuns =
        activeSurface === 'all'
          ? rawRuns
          : rawRuns.filter((r) => !r.metadata_jsonb?.surface || r.metadata_jsonb?.surface === activeSurface);

      setRuns(filteredRuns);
      setScores(Array.isArray(scoresRes.data) ? scoresRes.data : []);
      setHitlRows(Array.isArray(hitlRes.data) ? hitlRes.data : []);
    } catch {
      setRuns([]);
      setScores([]);
      setHitlRows([]);
    } finally {
      setLoading(false);
    }
  }, [activeSurface, windowId]);

  useEffect(() => {
    loadTelemetry();
  }, [loadTelemetry]);

  const charts = useMemo(() => {
    const byDay = {};
    for (const r of runs) {
      const day = String(r.created_at || '').slice(0, 10) || 'today';
      if (!byDay[day]) {
        byDay[day] = {
          day,
          total: 0,
          success: 0,
          error: 0,
          blocked: 0,
          latencies: [],
          ttfts: [],
          confidences: [],
          tokensEst: 0,
        };
      }
      const b = byDay[day];
      b.total += 1;
      if (r.status === 'success') b.success += 1;
      else if (r.status === 'blocked') b.blocked += 1;
      else if (r.status === 'error' || r.status === 'failed') b.error += 1;
      if (r.latency_ms != null) b.latencies.push(Number(r.latency_ms) || 0);
      if (r.ttft_ms != null) b.ttfts.push(Number(r.ttft_ms) || 0);
      if (r.outputs_json?.confidence != null) b.confidences.push(Number(r.outputs_json.confidence) * 100);
      b.tokensEst += Math.max(120, Math.round(String(r.inputs_json?.query || '').length * 1.8) + 280);
    }

    const days = Object.keys(byDay).sort();
    const safeDays = days.length > 0 ? days : [new Date().toISOString().slice(0, 10)];

    const pct = (arr, q) => {
      if (!arr || arr.length === 0) return 0;
      const s = [...arr].sort((a, b) => a - b);
      return Math.round(s[Math.min(s.length - 1, Math.floor((s.length - 1) * q))]);
    };

    const mean = (arr) => (arr && arr.length ? Number((arr.reduce((a, b) => a + b, 0) / arr.length).toFixed(2)) : 0);

    // Tier & Route counts
    const tierCounts = { National: 0, County: 0, 'Sub-County': 0, Ward: 0 };
    const routeCounts = {};
    for (const r of runs) {
      const tier = r.metadata_jsonb?.tier || 'National';
      tierCounts[tier] = (tierCounts[tier] || 0) + 1;
      const route = r.metadata_jsonb?.routeTaken || r.inputs_json?.routeTaken || 'ROUTE_EMPIRICAL_SQL';
      routeCounts[route] = (routeCounts[route] || 0) + 1;
    }

    // Score rollups per pillar
    const pillarStats = {};
    for (const s of scores) {
      const p = s.pillar_name || 'unknown';
      if (!pillarStats[p]) pillarStats[p] = { sum: 0, count: 0, passed: 0 };
      pillarStats[p].sum += Number(s.score ?? (s.passed ? 1 : 0));
      pillarStats[p].count += 1;
      if (s.passed) pillarStats[p].passed += 1;
    }
    const pillarNames = Object.keys(pillarStats).length > 0
      ? Object.keys(pillarStats)
      : ['hallucination', 'tier_isolation', 'pii_leakage', 'prompt_injection', 'grounded_confidence'];

    const hitlByGate = { gate_1: 0, gate_2: 0, gate_3: 0 };
    const hitlDecisions = { approved: 0, rejected: 0, pending: 0 };
    for (const h of hitlRows) {
      const g = h.gate_type || 'gate_2';
      hitlByGate[g] = (hitlByGate[g] || 0) + 1;
      const d = (h.decision || h.status || 'pending').toLowerCase();
      if (d.includes('approv')) hitlDecisions.approved += 1;
      else if (d.includes('reject')) hitlDecisions.rejected += 1;
      else hitlDecisions.pending += 1;
    }

    const pRate = (pillar) => {
      const st = pillarStats[pillar];
      return st && st.count > 0 ? Math.round((st.passed / st.count) * 100) : 0;
    };

    return [
      // Section A: Execution Performance (5)
      {
        title: '01. Trace Volume (Daily Runs)',
        type: 'bar',
        xKey: 'day',
        series: ['runs'],
        data: safeDays.map((d) => ({ day: d, runs: byDay[d]?.total || 0 })),
      },
      {
        title: '02. Latency P50 vs P99 (ms)',
        type: 'line',
        xKey: 'day',
        series: ['p50', 'p99'],
        data: safeDays.map((d) => ({
          day: d,
          p50: pct(byDay[d]?.latencies, 0.5),
          p99: pct(byDay[d]?.latencies, 0.99),
        })),
      },
      {
        title: '03. Time to First Token (TTFT ms)',
        type: 'area',
        xKey: 'day',
        series: ['ttft'],
        data: safeDays.map((d) => ({ day: d, ttft: pct(byDay[d]?.ttfts, 0.5) })),
      },
      {
        title: '04. Failure & Error Rate (%)',
        type: 'line',
        xKey: 'day',
        series: ['errorPct'],
        data: safeDays.map((d) => {
          const b = byDay[d];
          return { day: d, errorPct: b && b.total > 0 ? Math.round((b.error / b.total) * 100) : 0 };
        }),
      },
      {
        title: '05. Route Distribution (5-Way Router)',
        type: 'bar',
        xKey: 'route',
        series: ['count'],
        data: Object.entries(routeCounts).map(([route, count]) => ({ route, count })),
      },

      // Section B: Cost & Token Economics (4)
      {
        title: '06. Estimated Token Throughput',
        type: 'area',
        xKey: 'day',
        series: ['tokens'],
        data: safeDays.map((d) => ({ day: d, tokens: byDay[d]?.tokensEst || 0 })),
      },
      {
        title: '07. Estimated Cloud Spend (USD)',
        type: 'bar',
        xKey: 'day',
        series: ['usd'],
        data: safeDays.map((d) => ({
          day: d,
          usd: Number((((byDay[d]?.tokensEst || 0) / 1000) * 0.0008).toFixed(4)),
        })),
      },
      {
        title: '08. Surface Split (Runs)',
        type: 'pie',
        xKey: 'surface',
        series: ['count'],
        data: [
          { surface: 'Data Explorer', count: runs.filter((r) => r.metadata_jsonb?.surface === 'data_explorer').length || 0 },
          { surface: 'AlphaEconomist', count: runs.filter((r) => r.metadata_jsonb?.surface === 'alpha_economist').length || 0 },
        ],
      },
      {
        title: '09. Avg Latency per Tier (ms)',
        type: 'bar',
        xKey: 'tier',
        series: ['avgMs'],
        data: Object.keys(tierCounts).map((tier) => ({
          tier,
          avgMs: mean(runs.filter((r) => (r.metadata_jsonb?.tier || 'National') === tier).map((r) => Number(r.latency_ms || 0))),
        })),
      },

      // Section C: 9-Pillar Evaluator Quality (5)
      {
        title: '10. Evaluator Pass Rates by Pillar (%)',
        type: 'bar',
        xKey: 'pillar',
        series: ['passRate'],
        data: pillarNames.map((p) => ({ pillar: p, passRate: pRate(p) })),
      },
      {
        title: '11. Mean Grounding Confidence (%)',
        type: 'line',
        xKey: 'day',
        series: ['confidence'],
        data: safeDays.map((d) => ({ day: d, confidence: mean(byDay[d]?.confidences) })),
      },
      {
        title: '12. Administrative Tier Coverage',
        type: 'bar',
        xKey: 'tier',
        series: ['queries'],
        data: Object.entries(tierCounts).map(([tier, queries]) => ({ tier, queries })),
      },
      {
        title: '13. Tier Isolation Pass Rate (%)',
        type: 'area',
        xKey: 'pillar',
        series: ['score'],
        data: [
          { pillar: 'Tier Lock', score: pRate('tier_isolation') },
          { pillar: 'Grounding', score: pRate('grounded_confidence') },
        ],
      },
      {
        title: '14. Evaluator Executions by Type',
        type: 'bar',
        xKey: 'type',
        series: ['count'],
        data: [
          { type: 'deterministic', count: scores.filter((s) => s.evaluator_type === 'deterministic_code').length },
          { type: 'security_gate', count: scores.filter((s) => s.evaluator_type === 'security_gate').length },
          { type: 'llm_judge', count: scores.filter((s) => s.evaluator_type === 'llm_as_a_judge').length },
        ],
      },

      // Section D: HITL Governance & Security (4)
      {
        title: '15. Security Blocks & Injections Mitigated',
        type: 'bar',
        xKey: 'day',
        series: ['blocked'],
        data: safeDays.map((d) => ({ day: d, blocked: byDay[d]?.blocked || 0 })),
      },
      {
        title: '16. PII Guard & Prompt Security Score (%)',
        type: 'bar',
        xKey: 'gate',
        series: ['passPct'],
        data: [
          { gate: 'PII Leakage', passPct: pRate('pii_leakage') },
          { gate: 'Prompt Injection', passPct: pRate('prompt_injection') },
        ],
      },
      {
        title: '17. HITL Triggers by Gate (1 / 2 / 3)',
        type: 'bar',
        xKey: 'gate',
        series: ['count'],
        data: Object.entries(hitlByGate).map(([gate, count]) => ({ gate, count })),
      },
      {
        title: '18. HITL Decisions Breakdown',
        type: 'bar',
        xKey: 'decision',
        series: ['count'],
        data: Object.entries(hitlDecisions).map(([decision, count]) => ({ decision, count })),
      },
    ];
  }, [runs, scores, hitlRows]);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div>
          <h3 className="text-base font-bold font-heading text-foreground flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-primary" />
            18-Chart Sovereign Monitoring Matrix ({activeSurface})
          </h3>
          <p className="text-xs text-muted-foreground tabular-nums">
            Live rollups computed from <code className="font-mono">agent_runs</code> ({runs.length}),{' '}
            <code className="font-mono">evaluator_scores</code> ({scores.length}), and{' '}
            <code className="font-mono">hitl_approvals</code> ({hitlRows.length}).
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 border border-border">
            {TIME_WINDOWS.map((w) => (
              <button
                key={w.id}
                type="button"
                onClick={() => setWindowId(w.id)}
                className={`px-3 py-1 rounded-md text-xs font-medium transition whitespace-nowrap shrink-0 ${
                  windowId === w.id ? 'bg-white text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
                }`}
              >
                {w.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            onClick={loadTelemetry}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-white text-xs font-medium hover:bg-slate-50 whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {charts.map((spec, idx) => (
          <SovereignPlotlyChart
            key={idx}
            chart={{
              type: spec.type,
              title: spec.title,
              xKey: spec.xKey,
              series: spec.series,
              data: spec.data,
            }}
            height={210}
            title={spec.title}
          />
        ))}
      </div>
    </div>
  );
}
