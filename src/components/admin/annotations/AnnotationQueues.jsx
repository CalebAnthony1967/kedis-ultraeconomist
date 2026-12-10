import React, { useState, useEffect, useCallback } from 'react';
import { CheckCircle2, XCircle, RefreshCw, ShieldCheck, Route, ClipboardCheck } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';

const DISPATCH_STORAGE_KEY = 'kedis_route_to_ps_dispatches_v1';

function loadLocalDispatches() {
  try {
    const raw = localStorage.getItem(DISPATCH_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export default function AnnotationQueues() {
  const [subTab, setSubTab] = useState('annotations');
  const [annotations, setAnnotations] = useState([]);
  const [hitlApprovals, setHitlApprovals] = useState([]);
  const [dispatches, setDispatches] = useState([]);
  const [loading, setLoading] = useState(true);

  const fetchAll = useCallback(async () => {
    setLoading(true);
    try {
      const [annRes, hitlRes, dispRes] = await Promise.all([
        supabase
          .from('integrity_annotation_queue')
          .select('id, trace_id, run_id, surface, reason, failing_evaluator, score, status, created_at')
          .order('created_at', { ascending: false })
          .limit(50),
        supabase
          .from('hitl_approvals')
          .select('id, gate_type, decision, action_hash, created_at')
          .order('created_at', { ascending: false })
          .limit(50),
        supabase
          .from('route_to_ps_dispatches')
          .select('id, surface, title, citations, action_hash, hitl_approved, status, created_at')
          .order('created_at', { ascending: false })
          .limit(50),
      ]);

      setAnnotations(Array.isArray(annRes.data) ? annRes.data : []);
      setHitlApprovals(Array.isArray(hitlRes.data) ? hitlRes.data : []);

      const remoteDisps = Array.isArray(dispRes.data) ? dispRes.data : [];
      const localDisps = loadLocalDispatches();
      const merged = [...remoteDisps];
      for (const ld of localDisps) {
        if (!merged.some((rd) => rd.action_hash && rd.action_hash === ld.action_hash)) {
          merged.push(ld);
        }
      }
      setDispatches(merged);
    } catch {
      setDispatches(loadLocalDispatches());
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  const handleUpdateAnnotationStatus = async (item, nextStatus) => {
    const safeStatus = nextStatus === 'dismissed' ? 'dismissed' : 'reviewed';
    setAnnotations((prev) => prev.map((a) => (a.id === item.id ? { ...a, status: safeStatus } : a)));
    try {
      await supabase
        .from('integrity_annotation_queue')
        .update({ status: safeStatus })
        .eq('id', item.id);
    } catch {
      // non-blocking
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-4">
        <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg border border-border">
          <button
            type="button"
            onClick={() => setSubTab('annotations')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold transition whitespace-nowrap shrink-0 ${
              subTab === 'annotations' ? 'bg-white text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            Annotation Queue ({annotations.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('hitl')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold transition whitespace-nowrap shrink-0 ${
              subTab === 'hitl' ? 'bg-white text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            HITL Approvals ({hitlApprovals.length})
          </button>
          <button
            type="button"
            onClick={() => setSubTab('dispatches')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-md text-xs font-semibold transition whitespace-nowrap shrink-0 ${
              subTab === 'dispatches' ? 'bg-white text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
            }`}
          >
            <Route className="w-3.5 h-3.5" />
            PS Dispatches ({dispatches.length})
          </button>
        </div>

        <button
          type="button"
          onClick={fetchAll}
          disabled={loading}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-border bg-white text-xs font-medium hover:bg-slate-50 whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      {subTab === 'annotations' && (
        annotations.length === 0 ? (
          <div className="rounded-xl border border-border bg-slate-50/50 p-10 text-center text-xs text-muted-foreground">
            No items currently queued in <code className="font-mono">integrity_annotation_queue</code>.
          </div>
        ) : (
          <div className="border border-border rounded-xl overflow-x-auto bg-white">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-border text-[11px] text-muted-foreground">
                  <th className="p-3">Trace ID</th>
                  <th className="p-3">Flagged Reason</th>
                  <th className="p-3">Evaluator / Severity</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {annotations.map((item) => (
                  <tr key={item.id}>
                    <td className="p-3 font-mono text-slate-600">{String(item.trace_id || '').slice(0, 12)}…</td>
                    <td className="p-3 text-foreground">{item.reason || 'Escalated trace review'}</td>
                    <td className="p-3 font-mono">
                      {item.failing_evaluator || item.severity || (Number(item.score) < 0.35 ? 'high' : 'medium')}
                    </td>
                    <td className="p-3 font-mono">{item.status || 'pending'}</td>
                    <td className="p-3 text-right whitespace-nowrap space-x-1.5">
                      <button
                        type="button"
                        onClick={() => handleUpdateAnnotationStatus(item, 'reviewed')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100"
                      >
                        <CheckCircle2 className="w-3 h-3" /> Mark Reviewed
                      </button>
                      <button
                        type="button"
                        onClick={() => handleUpdateAnnotationStatus(item, 'dismissed')}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-border bg-white text-slate-700 hover:bg-slate-50"
                      >
                        <XCircle className="w-3 h-3" /> Dismiss
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {subTab === 'hitl' && (
        hitlApprovals.length === 0 ? (
          <div className="rounded-xl border border-border bg-slate-50/50 p-10 text-center text-xs text-muted-foreground">
            No HITL Gate 1/2/3 approval records recorded yet.
          </div>
        ) : (
          <div className="border border-border rounded-xl overflow-x-auto bg-white">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-border text-[11px] text-muted-foreground">
                  <th className="p-3">Approval ID</th>
                  <th className="p-3">Gate Type</th>
                  <th className="p-3">Decision</th>
                  <th className="p-3">Action SHA-256</th>
                  <th className="p-3">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {hitlApprovals.map((h, i) => (
                  <tr key={h.id || i}>
                    <td className="p-3 font-mono text-slate-600">{String(h.id || '').slice(0, 12)}</td>
                    <td className="p-3 font-medium text-foreground">{h.gate_type || 'gate_2'}</td>
                    <td className="p-3 font-mono">{h.decision || h.status || 'pending'}</td>
                    <td className="p-3 font-mono text-slate-500">{String(h.action_hash || '').slice(0, 18) || '—'}</td>
                    <td className="p-3 font-mono text-muted-foreground">{String(h.created_at || '').slice(0, 19).replace('T', ' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}

      {subTab === 'dispatches' && (
        dispatches.length === 0 ? (
          <div className="rounded-xl border border-border bg-slate-50/50 p-10 text-center text-xs text-muted-foreground">
            No briefings have been routed to the Principal Secretary yet.
          </div>
        ) : (
          <div className="border border-border rounded-xl overflow-x-auto bg-white">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-border text-[11px] text-muted-foreground">
                  <th className="p-3">Title</th>
                  <th className="p-3">Surface</th>
                  <th className="p-3">Citations</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border tabular-nums">
                {dispatches.map((d, idx) => (
                  <tr key={d.id || idx}>
                    <td className="p-3 font-medium text-foreground max-w-md truncate">{d.title}</td>
                    <td className="p-3 font-mono text-slate-600">{d.surface || 'alpha_economist'}</td>
                    <td className="p-3 font-mono">{Array.isArray(d.citations) ? d.citations.length : 0}</td>
                    <td className="p-3 font-mono text-emerald-700">{d.status || 'dispatched'}</td>
                    <td className="p-3 font-mono text-muted-foreground">{String(d.created_at || '').slice(0, 19).replace('T', ' ')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </div>
  );
}
