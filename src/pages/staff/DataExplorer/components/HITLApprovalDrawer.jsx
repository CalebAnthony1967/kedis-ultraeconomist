/**
 * ============================================================================
 * KEDIS Interactive HITL Approval Drawer & Card Component
 * ============================================================================
 * Handles Interrupt Gates 1, 2, and 3 with cryptographic hash binding,
 * reviewer rationale capture, methodology selector (Gate 3), and
 * Approve / Edit Parameters / Reject controls.
 * ============================================================================
 */

import React, { useState, useEffect } from 'react';
import { AlertTriangle, CheckCircle, XCircle, Edit3, ShieldCheck, HelpCircle } from 'lucide-react';

export default function HITLApprovalDrawer({ isOpen, interruptData, onApprove, onEdit, onReject }) {
  const [reviewNote, setReviewNote] = useState('');
  const [selectedMethodology, setSelectedMethodology] = useState('fay_herriot_sae');
  const [selectedCandidateQuery, setSelectedCandidateQuery] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const gateOptions = Array.isArray(interruptData?.options)
    ? interruptData.options
    : Array.isArray(interruptData?.candidates)
    ? interruptData.candidates
    : [];

  useEffect(() => {
    if (isOpen && interruptData) {
      setReviewNote('');
      setSelectedMethodology(interruptData.recommendedMethodology || 'fay_herriot_sae');
      const firstOpt =
        interruptData.options?.[0]?.rewrittenQuery ||
        interruptData.options?.[0]?.label ||
        interruptData.candidates?.[0]?.rewrittenQuery ||
        '';
      setSelectedCandidateQuery(firstOpt);
      setIsSubmitting(false);
    }
  }, [isOpen, interruptData]);

  if (!isOpen || !interruptData) return null;

  const gateNum = interruptData.gate || 2;
  const gateType = String(interruptData.type || 'governance_gate').replace(/_/g, ' ');
  const actionHash = interruptData.actionHash || interruptData.action_hash || '';
  const rowCount = interruptData.rowCount ?? interruptData.row_count;
  const sqlQuery = interruptData.sqlQuery || interruptData.sql_query;
  const isGate1 = Number(gateNum) === 1 || gateOptions.length > 0;
  const isGate3 = Number(gateNum) === 3 || /methodology|small_sample|extrapolation/i.test(gateType);

  const handleApproveClick = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onApprove?.({
        ...interruptData,
        reviewNote,
        selectedMethodology,
        selectedCandidateQuery,
        rewrittenQuery: selectedCandidateQuery || interruptData.rewrittenQuery,
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleRejectClick = async () => {
    if (isSubmitting) return;
    setIsSubmitting(true);
    try {
      await onReject?.({ ...interruptData, reviewNote });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 backdrop-blur-xs p-4">
      <div className="bg-white rounded-xl border border-border max-w-2xl w-full overflow-hidden shadow-xl">
        <div className="px-6 py-4 border-b border-border bg-slate-50 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <div className="p-2 bg-amber-600 text-white rounded-lg shrink-0">
              <AlertTriangle className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <h3 className="text-base font-bold text-foreground truncate">
                Gate {gateNum}: {gateType}
              </h3>
              <p className="text-xs text-muted-foreground">
                Cryptographic hash-bound Human-in-the-Loop governance checkpoint
              </p>
            </div>
          </div>
          <span className="text-xs font-mono tabular-nums text-amber-800 whitespace-nowrap shrink-0">
            {isSubmitting ? 'Verifying…' : 'Pending approval'}
          </span>
        </div>

        <div className="p-6 space-y-4 max-h-[70vh] overflow-y-auto">
          <div className="bg-slate-50 p-4 rounded-lg border border-border">
            <h4 className="text-xs font-semibold text-muted-foreground mb-1">Governance Interception Prompt</h4>
            <p className="text-sm text-foreground leading-relaxed">{interruptData.prompt}</p>
          </div>

          {sqlQuery && (
            <div className="space-y-1">
              <span className="text-xs font-semibold text-muted-foreground">Generated PostGIS / SQL Query</span>
              <pre className="p-3 bg-slate-900 text-emerald-400 font-mono text-xs rounded-lg overflow-x-auto">
                {sqlQuery}
              </pre>
            </div>
          )}

          {isGate1 && gateOptions.length > 0 && (
            <div className="rounded-lg border border-border p-3.5 space-y-2 bg-white">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <HelpCircle className="w-4 h-4 text-primary" />
                <span>Select Target Indicator Disambiguation (Gate 1)</span>
              </div>
              <div className="space-y-1.5 text-xs">
                {gateOptions.map((opt, idx) => {
                  const optQuery = opt.rewrittenQuery || opt.label || '';
                  return (
                    <label
                      key={idx}
                      className="flex items-start gap-2 rounded-md border border-border p-2.5 cursor-pointer hover:bg-slate-50"
                    >
                      <input
                        type="radio"
                        name="hitl_gate1_candidate"
                        value={optQuery}
                        checked={selectedCandidateQuery === optQuery}
                        onChange={(e) => setSelectedCandidateQuery(e.target.value)}
                        className="mt-0.5"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="font-semibold text-foreground">{opt.label || optQuery}</div>
                        {(opt.entity_level || opt.spi) && (
                          <div className="text-[11px] font-mono text-muted-foreground">
                            {[opt.entity_level, opt.spi].filter(Boolean).join(' · ')}
                          </div>
                        )}
                      </div>
                    </label>
                  );
                })}
              </div>
            </div>
          )}

          {isGate3 && (
            <div className="rounded-lg border border-border p-3.5 space-y-2 bg-white">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <ShieldCheck className="w-4 h-4 text-primary" />
                <span>Select Statistical Estimation Methodology (Gate 3)</span>
              </div>
              <div className="grid sm:grid-cols-2 gap-2 text-xs">
                <label className="flex items-start gap-2 rounded-md border border-border p-2.5 cursor-pointer hover:bg-slate-50">
                  <input
                    type="radio"
                    name="hitl_methodology"
                    value="fay_herriot_sae"
                    checked={selectedMethodology === 'fay_herriot_sae'}
                    onChange={(e) => setSelectedMethodology(e.target.value)}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-semibold text-foreground">Fay-Herriot Small Area Estimation</div>
                    <div className="text-[11px] text-muted-foreground">Borrow strength across auxiliary county covariates</div>
                  </div>
                </label>
                <label className="flex items-start gap-2 rounded-md border border-border p-2.5 cursor-pointer hover:bg-slate-50">
                  <input
                    type="radio"
                    name="hitl_methodology"
                    value="descriptive_only"
                    checked={selectedMethodology === 'descriptive_only'}
                    onChange={(e) => setSelectedMethodology(e.target.value)}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-semibold text-foreground">Descriptive Bounds Only</div>
                    <div className="text-[11px] text-muted-foreground">Suppress point predictions; report exact CI bounds</div>
                  </div>
                </label>
              </div>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 bg-slate-50 border border-border px-3.5 py-2.5 rounded-lg">
            <span>
              Affected scope / records:{' '}
              <strong className="font-mono tabular-nums">{rowCount !== undefined ? rowCount : '—'}</strong>
            </span>
            <span className="font-mono tabular-nums text-[11px] text-slate-500" title={actionHash}>
              SHA-256: {actionHash ? `${actionHash.slice(0, 18)}…` : 'binding'}
            </span>
          </div>

          <div>
            <label className="block text-xs font-medium text-muted-foreground mb-1">
              Reviewer Audit Rationale (optional)
            </label>
            <input
              type="text"
              value={reviewNote}
              onChange={(e) => setReviewNote(e.target.value)}
              disabled={isSubmitting}
              placeholder="Document sign-off note for immutable hitl_approvals log..."
              className="w-full rounded-lg border border-input bg-background px-3 py-2 text-xs outline-none focus:ring-1 focus:ring-primary disabled:opacity-60"
            />
          </div>
        </div>

        <div className="bg-slate-50 px-6 py-4 border-t border-border flex flex-wrap items-center justify-end gap-2.5">
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleRejectClick}
            className="px-4 py-2 bg-white border border-red-300 text-red-700 hover:bg-red-50 font-medium rounded-lg text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition disabled:opacity-50"
          >
            <XCircle className="w-4 h-4" />
            <span>Reject</span>
          </button>
          {onEdit && (
            <button
              type="button"
              disabled={isSubmitting}
              onClick={() => onEdit({ ...interruptData, reviewNote })}
              className="px-4 py-2 bg-white border border-border text-slate-700 hover:bg-slate-100 font-medium rounded-lg text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition disabled:opacity-50"
            >
              <Edit3 className="w-4 h-4" />
              <span>Edit Parameters</span>
            </button>
          )}
          <button
            type="button"
            disabled={isSubmitting}
            onClick={handleApproveClick}
            className="px-4 py-2 bg-emerald-700 hover:bg-emerald-800 text-white font-medium rounded-lg text-xs inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 transition disabled:opacity-50"
          >
            <CheckCircle className="w-4 h-4" />
            <span>{isSubmitting ? 'Resuming…' : 'Approve & Resume'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
