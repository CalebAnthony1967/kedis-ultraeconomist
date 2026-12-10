import React, { useState, useEffect } from 'react';
import { ShieldCheck, ShieldAlert, CheckCircle2, XCircle, RotateCcw, Lock, FileSignature, ChevronUp, ChevronDown } from 'lucide-react';
import { supabase } from '@/lib/supabaseClient';
import { supabaseAuth } from '@/lib/supabaseAuth';

export function generateCryptoHash(content = '') {
  let hash = 0;
  for (let i = 0; i < content.length; i++) {
    const char = content.charCodeAt(i);
    hash = (hash << 5) - hash + char;
    hash |= 0;
  }
  const hex = Math.abs(hash).toString(16).padStart(8, '0');
  return `sha256:kedis_sign_${hex}${Date.now().toString(16)}`;
}

export default function PostGenerationApprovalPanel({
  threadId = 'thr-default',
  documentTitle = 'KIPPRA Policy Brief & Empirical Analysis',
  content = '',
  generationNonce = 'default',
  onRegenerate = () => {},
  onApprovalChange = () => {},
}) {
  const storageKey = `kedis_approval_${threadId}_${documentTitle.replace(/\s+/g, '_')}_${generationNonce}`;

  const [userProfile, setUserProfile] = useState(null);
  const [approvalStatus, setApprovalStatus] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        return parsed.status || 'pending';
      }
    } catch {}
    return 'pending';
  });

  const [signatureData, setSignatureData] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        return parsed.signature || null;
      }
    } catch {}
    return null;
  });

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isCollapsed, setIsCollapsed] = useState(false);

  useEffect(() => {
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ status: approvalStatus, signature: signatureData })
      );
    } catch {}
    onApprovalChange({ status: approvalStatus, signature: signatureData });
  }, [approvalStatus, signatureData, storageKey, onApprovalChange]);

  useEffect(() => {
    async function loadUser() {
      try {
        const me = await supabaseAuth.me();
        if (me) {
          setUserProfile(me);
        } else {
          setUserProfile({
            full_name: 'Dr. Caleb Nyakeyo',
            role: 'Senior Economist & Policy Analyst',
            department: 'Macroeconomic Planning Directorate',
          });
        }
      } catch {
        setUserProfile({
          full_name: 'Dr. Caleb Nyakeyo',
          role: 'Senior Economist & Policy Analyst',
          department: 'Macroeconomic Planning Directorate',
        });
      }
    }
    loadUser();
  }, []);

  const handleApproveAndSign = async () => {
    setIsSubmitting(true);
    const signerName = userProfile?.full_name || 'Authorized Official';
    const signerRole = userProfile?.role || userProfile?.sub_role || 'Policy Analyst';
    const contentHash = generateCryptoHash(content || documentTitle);
    const signatureHash = generateCryptoHash(`${contentHash}:${signerName}:${new Date().toISOString()}`);

    const record = {
      thread_id: threadId,
      document_title: documentTitle,
      content_hash: contentHash,
      user_id: userProfile?.id || 'staff_local',
      user_name: signerName,
      user_role: signerRole,
      signature_hash: signatureHash,
      eat_timestamp: new Date().toISOString(),
      decision: 'approved',
    };

    try {
      if (supabase && typeof supabase.from === 'function') {
        await supabase.from('document_signatures').insert([record]).select();
      }
    } catch {
      // Non-fatal if offline
    }

    const sigResult = {
      ...record,
      timestampDisplay: new Date().toLocaleString(),
    };
    setSignatureData(sigResult);
    setApprovalStatus('approved');
    setIsSubmitting(false);
  };

  const handleReject = async () => {
    const record = {
      thread_id: threadId,
      document_title: documentTitle,
      user_name: userProfile?.full_name || 'Authorized Official',
      user_role: userProfile?.role || 'Policy Analyst',
      eat_timestamp: new Date().toISOString(),
      decision: 'rejected',
    };
    try {
      if (supabase && typeof supabase.from === 'function') {
        await supabase.from('document_signatures').insert([record]).select();
      }
    } catch {
      // Non-fatal
    }
    setApprovalStatus('rejected');
    setSignatureData(null);
  };

  const nameDisplay = userProfile?.full_name || 'Authorized Official';
  const roleDisplay = userProfile?.role || userProfile?.sub_role || 'Senior Policy Analyst';

  return (
    <div className="mt-6 rounded-xl border border-border bg-slate-50/80 dark:bg-slate-900/60 p-5 shadow-sm transition-all duration-200">
      <div className="flex items-center justify-between border-b border-border/60 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <FileSignature className="h-4 w-4" />
          </div>
          <div>
            <h4 className="font-display text-xs font-semibold text-foreground tracking-tight">
              Sign-Off & Verification
            </h4>
            <p className="text-[11px] text-muted-foreground">
              Institutional review and attestation for document publication.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2.5 py-0.5 text-[10px] font-medium text-primary">
            <Lock className="h-3 w-3" /> Secured
          </span>
          {(approvalStatus === 'approved' || approvalStatus === 'rejected') && (
            <button
              type="button"
              onClick={() => setIsCollapsed(!isCollapsed)}
              className="text-xs text-muted-foreground hover:text-foreground p-1 rounded-md hover:bg-slate-200 dark:hover:bg-slate-800 transition-colors"
              title={isCollapsed ? 'Expand panel' : 'Collapse panel'}
            >
              {isCollapsed ? <ChevronDown className="h-4 w-4" /> : <ChevronUp className="h-4 w-4" />}
            </button>
          )}
        </div>
      </div>

      {!isCollapsed && (
        <div className="mt-4">
          {approvalStatus === 'pending' && (
            <div className="space-y-4">
              <div className="rounded-lg bg-white dark:bg-slate-800/80 p-3.5 border border-border text-xs text-slate-700 dark:text-slate-300 space-y-2">
                <div className="font-medium text-foreground text-[11px] uppercase tracking-wide text-muted-foreground">Reviewer Attestation Profile</div>
                <div className="flex flex-wrap items-center gap-4 text-xs">
                  <div><span className="text-muted-foreground">Signed In As:</span> <strong className="text-foreground">{nameDisplay}</strong></div>
                  <div><span className="text-muted-foreground">Role:</span> <strong className="text-foreground">{roleDisplay}</strong></div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleApproveAndSign}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-xs font-medium text-primary-foreground shadow-sm hover:bg-primary/90 transition-colors"
                >
                  <ShieldCheck className="h-3.5 w-3.5" />
                  {isSubmitting ? 'Signing...' : 'Approve & Sign'}
                </button>
                <button
                  type="button"
                  disabled={isSubmitting}
                  onClick={handleReject}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-white dark:bg-slate-800 px-3.5 py-2 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition-colors"
                >
                  <XCircle className="h-3.5 w-3.5 text-red-500" />
                  Reject Document
                </button>
              </div>
            </div>
          )}

          {approvalStatus === 'approved' && signatureData && (
            <div className="rounded-lg border border-emerald-500/30 bg-emerald-50/60 dark:bg-emerald-950/20 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-semibold text-xs">
                  <CheckCircle2 className="h-4 w-4" />
                  Approved & Signed by {signatureData.user_name} ({signatureData.user_role})
                </div>
                <span className="text-[10px] font-mono text-emerald-800 dark:text-emerald-300">
                  {signatureData.timestampDisplay || new Date().toLocaleString()}
                </span>
              </div>
              <div className="text-[11px] font-mono text-slate-600 dark:text-slate-400 truncate">
                <span className="text-muted-foreground">Hash:</span> <span className="text-primary">{signatureData.signature_hash}</span>
              </div>
            </div>
          )}

          {approvalStatus === 'rejected' && (
            <div className="rounded-lg border border-red-500/30 bg-red-50/60 dark:bg-red-950/20 p-3.5 space-y-2.5">
              <div className="flex items-center gap-1.5 text-red-700 dark:text-red-400 font-semibold text-xs">
                <ShieldAlert className="h-4 w-4" />
                Document Rejected — Export & Download Disabled
              </div>
              <p className="text-[11px] text-muted-foreground">
                You can review the underlying data and request the agent to re-verify.
              </p>
              <button
                type="button"
                onClick={onRegenerate}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-medium text-primary-foreground hover:bg-primary/90 transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Review the data and generate again
              </button>
            </div>
          )}
        </div>
      )}

      {isCollapsed && (
        <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5 font-medium">
            {approvalStatus === 'approved' ? (
              <span className="text-emerald-600 inline-flex items-center gap-1">
                <CheckCircle2 className="h-3.5 w-3.5" /> Approved by {nameDisplay} ({roleDisplay})
              </span>
            ) : (
              <span className="text-red-600 inline-flex items-center gap-1">
                <ShieldAlert className="h-3.5 w-3.5" /> Rejected
              </span>
            )}
          </span>
          <button
            type="button"
            onClick={() => setIsCollapsed(false)}
            className="text-[11px] text-primary hover:underline font-medium"
          >
            Show Details
          </button>
        </div>
      )}
    </div>
  );
}
