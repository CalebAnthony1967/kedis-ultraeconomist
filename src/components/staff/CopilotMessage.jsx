import React, { useState } from 'react';
import {
  Brain, TrendingUp, Route, Database,
  ChevronDown, ChevronUp, Copy, Check, AlertCircle, AlertTriangle,
  Download, Cpu, CheckCircle2, HelpCircle,
  RotateCcw, BookOpen, ExternalLink, ThumbsUp, ThumbsDown, Send
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useToast } from '@/components/ui/use-toast';
import SovereignMarkdown from '@/components/shared/SovereignMarkdown';
import SovereignPlotlyChart from '@/components/shared/SovereignPlotlyChart';
import { exportArtifact } from '@/lib/export/reportExporter';
import PostGenerationApprovalPanel from '@/components/PostGenerationApprovalPanel';
import { supabase } from '@/lib/supabaseClient';
import { supabaseAuth } from '@/lib/supabaseAuth';

export default function CopilotMessage({
  message,
  onRouteToPS,
  onClarifySelect,
  onRetry,
  onHandoffToExplorer,
}) {
  const isUser = message.role === 'user';
  const [showSources, setShowSources] = useState(false);
  const [showAnalytics, setShowAnalytics] = useState(false);
  const [showTrace, setShowTrace] = useState(false);
  const [activePolicyCitation, setActivePolicyCitation] = useState(null);
  const [copied, setCopied] = useState(false);

  // Feedback states for normal chat messages
  const [feedbackGiven, setFeedbackGiven] = useState(null); // 'like' | 'dislike' | null
  const [showDislikeInput, setShowDislikeInput] = useState(false);
  const [dislikeReason, setDislikeReason] = useState('');
  const [isSubmittingFeedback, setIsSubmittingFeedback] = useState(false);

  // Document approval status for gating downloads
  const docTitle = message.artifactRequest?.title || message.plan?.rawQuery || 'KIPPRA Policy Brief & Empirical Analysis';
  const storageKey = `kedis_approval_${message.threadId || 'thr-copilot'}_${docTitle.replace(/\s+/g, '_')}`;

  const [documentApprovalStatus, setDocumentApprovalStatus] = useState(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        return parsed.status || 'pending';
      }
    } catch {}
    return 'pending';
  });

  const { toast } = useToast();

  if (isUser) {
    return (
      <div className="flex justify-end my-2">
        <div className="max-w-[80%] rounded-2xl rounded-br-sm bg-primary px-4 py-3 text-sm text-primary-foreground shadow-sm">
          {message.content}
        </div>
      </div>
    );
  }

  const handleCopy = () => {
    navigator.clipboard?.writeText(message.content || '');
    setCopied(true);
    toast({ title: 'Copied to clipboard' });
    setTimeout(() => setCopied(false), 2000);
  };

  const handleFeedbackSubmit = async (type) => {
    setFeedbackGiven(type);
    if (type === 'dislike') {
      setShowDislikeInput(true);
      return;
    }
    // Submit like immediately
    try {
      const me = await supabaseAuth.me();
      const record = {
        thread_id: message.threadId || 'thr-chat',
        message_id: message.id || 'msg-' + Date.now(),
        user_email: me?.email || 'calebnyakeyo2018@gmail.com',
        user_name: me?.full_name || 'Dr. Caleb Nyakeyo',
        user_role: me?.role || 'Senior Economist',
        feedback_type: 'like',
        issue_comment: null,
      };
      if (supabase && typeof supabase.from === 'function') {
        await supabase.from('chat_message_feedback').insert([record]).select();
      }
      toast({ title: 'Feedback recorded', description: 'Thank you for helping improve KEDIS.' });
    } catch {
      toast({ title: 'Feedback recorded' });
    }
  };

  const handleSendDislikeFeedback = async () => {
    if (!dislikeReason.trim()) return;
    setIsSubmittingFeedback(true);
    try {
      const me = await supabaseAuth.me();
      const record = {
        thread_id: message.threadId || 'thr-chat',
        message_id: message.id || 'msg-' + Date.now(),
        user_email: me?.email || 'calebnyakeyo2018@gmail.com',
        user_name: me?.full_name || 'Dr. Caleb Nyakeyo',
        user_role: me?.role || 'Senior Economist',
        feedback_type: 'dislike',
        issue_comment: dislikeReason.trim(),
      };
      if (supabase && typeof supabase.from === 'function') {
        await supabase.from('chat_message_feedback').insert([record]).select();
      }
      toast({ title: 'Feedback submitted to Admin', description: 'Issue logged in real time.' });
    } catch {
      toast({ title: 'Feedback submitted to Admin' });
    }
    setIsSubmittingFeedback(false);
    setShowDislikeInput(false);
  };

  const getConfidenceTextColor = (val) => {
    if (val === undefined || val === null) return 'text-muted-foreground';
    if (val >= 0.7) return 'text-emerald-700';
    if (val >= 0.4) return 'text-amber-700';
    return 'text-red-700';
  };

  const confidence = message.confidence;
  const shouldShowGrounding =
    message.showGroundingBadge !== false &&
    confidence !== undefined &&
    confidence !== null &&
    Number(confidence) > 0;
  const missingEntities = message.missing_entities || [];
  const hasMissing = missingEntities.length > 0;
  const isArrayAnalytics = Array.isArray(message.analytics);
  const hasAnalytics = isArrayAnalytics
    ? message.analytics.length > 0
    : Boolean(message.analytics && Object.keys(message.analytics).length > 0);
  const hasChart = Boolean(
    message.chart &&
      ((Array.isArray(message.chart.data) && message.chart.data.length > 0) ||
        (Array.isArray(message.chart.traces) && message.chart.traces.length > 0))
  );

  const formatCitationLabel = (cit) => {
    if (!cit) return '';
    if (typeof cit === 'string') return cit;
    if (typeof cit === 'object') {
      if (cit.formatted) return String(cit.formatted);
      if (cit.spi) {
        return `[SPI: ${cit.spi} | indicator_id: ${cit.indicator_id || cit.id || 'N/A'} | ${cit.scope || cit.county_name || 'Kenya'}]`;
      }
      if (cit.title || cit.label) return String(cit.title || cit.label);
      return '';
    }
    return String(cit);
  };

  const traceSteps = message.reasoningTrace || [];
  const allCitations = (message.citations || message.spi_citations || [])
    .map(formatCitationLabel)
    .filter((c) => c && !String(c).startsWith('SANDBOX:'));
  const policyChunks = Array.isArray(message.policyChunks) ? message.policyChunks : [];
  const safeGuidanceLinks = (Array.isArray(message.guidanceLinks) ? message.guidanceLinks : []).filter(
    (g) => typeof g?.url === 'string' && /^https?:\/\//i.test(g.url.trim())
  );
  const caveatMessage = message.caveatBox || message.staleYearCaveat;

  const isDocumentOutput = Boolean(
    message.artifactRequest ||
    message.docType ||
    message.isDocument ||
    /(policy brief|empirical analysis|economic report|comprehensive brief|sector insights)/i.test(message.content?.substring(0, 150) || '')
  );

  const isApproved = documentApprovalStatus === 'approved';

  const handleExportFormat = async (format, { onePage = false } = {}) => {
    if (!isApproved && isDocumentOutput) {
      toast({
        title: 'Export disabled',
        description: 'Documents must be approved before download or export functions become active.',
        variant: 'destructive',
      });
      return;
    }

    try {
      const artifact = message.artifactRequest;
      const isBrief = Boolean(onePage || artifact?.onePage || artifact?.docType === 'policy_brief');
      const exportContent = artifact?.sourceContent || message.content || '';
      const exportRows = artifact?.rows?.length ? artifact.rows : message.retrieved_indicators || [];
      const exportCitations = artifact?.citations?.length ? artifact.citations : allCitations;
      const title =
        artifact?.title ||
        (isBrief ? 'KIPPRA Policy Brief' : 'KEDIS Alpha Economist Agent Analysis');

      const res = await exportArtifact({
        format,
        title,
        content: exportContent,
        rows: exportRows,
        citations: exportCitations,
        onePage: isBrief,
        docType: artifact?.docType || (isBrief ? 'policy_brief' : 'general_report'),
        plan: message.plan,
        probabilityScore: message.probability_score,
        generatedAt: artifact?.generatedAt || message.generatedAt || null,
      });
      toast({
        title: `Exported ${String(res.format).toUpperCase()}`,
        description: `Saved ${res.fileName}`,
      });
    } catch (err) {
      toast({
        title: 'Export failed',
        description: err.message || 'Unable to generate file',
        variant: 'destructive',
      });
    }
  };

  const hasVerificationMeta =
    Boolean(message.traceLabel) ||
    traceSteps.length > 0 ||
    allCitations.length > 0 ||
    policyChunks.length > 0 ||
    (message.retrieved_indicators && message.retrieved_indicators.length > 0) ||
    hasAnalytics ||
    shouldShowGrounding;

  return (
    <div className="flex justify-start my-3">
      <div className="max-w-[94%] w-full">
        {/* Assistant Header */}
        <div className="flex flex-wrap items-center gap-2 mb-2 text-xs">
          <div className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground shadow-sm shrink-0">
            <Brain className="h-3.5 w-3.5" />
          </div>
          <span className="font-semibold font-display text-foreground tracking-tight">KEDIS Alpha Economist Agent</span>
          {message.traceLabel && (
            <span className="text-[11px] text-muted-foreground font-mono">
              · {message.traceLabel}
            </span>
          )}
          {hasMissing && (
            <Tooltip>
              <TooltipTrigger asChild>
                <span className="text-[11px] text-amber-700 inline-flex items-center gap-1 cursor-help">
                  · <AlertCircle className="h-3 w-3" />
                  {missingEntities.length} missing
                </span>
              </TooltipTrigger>
              <TooltipContent>
                <div className="max-w-xs">
                  <p className="font-semibold">Missing indicators:</p>
                  <ul className="list-disc list-inside text-xs">
                    {missingEntities.map((e, i) => (
                      <li key={i}>{e}</li>
                    ))}
                  </ul>
                </div>
              </TooltipContent>
            </Tooltip>
          )}
        </div>

        {/* Gorgeous Card Surface */}
        <div className="rounded-2xl border border-border/80 bg-card p-6 shadow-sm space-y-4 transition-all">
          {caveatMessage && (
            <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 text-xs text-amber-900">
              <AlertTriangle className="h-4 w-4 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Data Quality & Caveat: </span>
                <span>{caveatMessage}</span>
              </div>
            </div>
          )}

          <SovereignMarkdown content={message.content} />

          {/* Official Resource Guidance Links */}
          {(message.requiresOutOfScopeGuidance || safeGuidanceLinks.length > 0) && safeGuidanceLinks.length > 0 && (
            <div className="rounded-xl border border-slate-200 bg-slate-50/80 p-3.5 space-y-2.5">
              <div className="text-xs font-semibold text-foreground">
                Official Institutional Data Portals (Open-Web Search Disabled)
              </div>
              <div className="flex flex-wrap gap-2">
                {safeGuidanceLinks.map((link, idx) => (
                  <a
                    key={idx}
                    href={link.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1.5 rounded-lg border border-primary/25 bg-white px-3 py-1.5 text-xs font-medium text-primary hover:bg-primary/5 transition-colors"
                    title={link.guidance || link.url}
                  >
                    <ExternalLink className="h-3 w-3" />
                    {link.label}
                  </a>
                ))}
              </div>
            </div>
          )}

          {/* Interactive Clarification Options */}
          {message.clarification?.options?.length > 0 && (
            <div className="rounded-xl border border-primary/25 bg-slate-50/90 p-4 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                <HelpCircle className="h-4 w-4" />
                <span>
                  {message.clarification?.reason === 'missing_brief_topic'
                    ? 'Choose a suggested topic or type your own title below:'
                    : 'Select an option to continue:'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {message.clarification.options.map((opt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onClarifySelect?.(opt.rewrittenQuery, opt)}
                    className="text-left px-3.5 py-2 rounded-xl border border-border bg-white hover:border-primary hover:bg-primary/5 text-xs font-medium text-foreground transition-all shadow-xs"
                  >
                    {opt.label}
                    {opt.entity_level && (
                      <span className="ml-1.5 text-[10px] font-mono text-muted-foreground">({opt.entity_level})</span>
                    )}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Probability Score */}
          {message.probability_score !== undefined && message.probability_score !== null && (
            <div className="rounded-xl bg-secondary/50 border border-border/80 p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <TrendingUp className="h-4 w-4 text-primary" />
                  Probability of Achievement
                </span>
                <span
                  className={`text-sm font-bold font-mono tabular-nums ${
                    message.probability_score >= 70
                      ? 'text-emerald-600'
                      : message.probability_score >= 40
                      ? 'text-amber-600'
                      : 'text-red-600'
                  }`}
                >
                  {message.probability_score}%
                </span>
              </div>
              <div className="h-2 rounded-full bg-background overflow-hidden">
                <div
                  className={`h-full rounded-full transition-all duration-500 ${
                    message.probability_score >= 70
                      ? 'bg-emerald-600'
                      : message.probability_score >= 40
                      ? 'bg-amber-600'
                      : 'bg-red-600'
                  }`}
                  style={{ width: `${message.probability_score}%` }}
                />
              </div>
            </div>
          )}

          {/* Interactive Plotly Chart */}
          {hasChart && <SovereignPlotlyChart chart={message.chart} height={280} />}

          {/* Error Recovery Action */}
          {message.isError && message.retryQuery && onRetry && (
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onRetry(message.retryQuery)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2 text-xs font-medium text-red-700 hover:bg-red-100 transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry Question
              </button>
            </div>
          )}

          {/* Verification & Analytics Meta */}
          {hasVerificationMeta && (
            <div className="pt-3 border-t border-border/80 space-y-2.5">
              <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
                {message.retrieved_indicators && message.retrieved_indicators.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSources(!showSources)}
                    className="inline-flex items-center gap-1 hover:text-foreground transition-colors whitespace-nowrap shrink-0 font-medium"
                  >
                    <Database className="h-3.5 w-3.5 text-primary/80" />
                    <span className="tabular-nums">{message.retrieved_indicators.length} verified records</span>
                    {showSources ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                )}

                {policyChunks.length > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setActivePolicyCitation((prev) =>
                        prev ? null : { citation: policyChunks[0].title || 'KIPPRA-PPR', chunk: policyChunks[0] }
                      )
                    }
                    className="inline-flex items-center gap-1 hover:text-foreground transition-colors whitespace-nowrap shrink-0 font-medium"
                  >
                    <BookOpen className="h-3.5 w-3.5 text-primary/80" />
                    <span className="tabular-nums">{policyChunks.length} KIPPRA policy excerpt(s)</span>
                  </button>
                )}

                {traceSteps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowTrace(!showTrace)}
                    className="inline-flex items-center gap-1 hover:text-foreground transition-colors whitespace-nowrap shrink-0 font-medium"
                  >
                    <Cpu className="h-3.5 w-3.5 text-primary/80" />
                    <span>Verification trace</span>
                    {showTrace ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                  </button>
                )}

                {shouldShowGrounding && (
                  <span className={`font-mono tabular-nums font-semibold ${getConfidenceTextColor(confidence)}`}>
                    {Math.round(confidence * 100)}% grounded
                  </span>
                )}
              </div>

              {showTrace && traceSteps.length > 0 && (
                <div className="rounded-xl border border-border bg-slate-50/80 p-3 space-y-1.5">
                  {traceSteps.map((st, idx) => (
                    <div key={idx} className="flex items-start gap-2 text-xs font-mono text-slate-700">
                      <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
                      <span>{st.label}</span>
                    </div>
                  ))}
                </div>
              )}

              {activePolicyCitation?.chunk && (
                <div className="rounded-xl border border-border bg-slate-50 p-4 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-foreground">
                      KIPPRA Public Policy Repository · {activePolicyCitation.chunk.title || activePolicyCitation.citation}
                    </span>
                    {activePolicyCitation.chunk.source_url && (
                      <a
                        href={activePolicyCitation.chunk.source_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-[11px] text-primary hover:underline whitespace-nowrap shrink-0"
                      >
                        Source <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                  <p className="text-slate-700 leading-relaxed text-xs">
                    {activePolicyCitation.chunk.chunk_text || activePolicyCitation.chunk.snippet}
                  </p>
                </div>
              )}

              {showSources && message.retrieved_indicators && message.retrieved_indicators.length > 0 && (
                <div className="rounded-xl border border-border max-h-52 overflow-y-auto scrollbar-thin">
                  {message.retrieved_indicators.map((ind, i) => (
                    <div key={i} className="px-3.5 py-2 border-b border-border/60 last:border-0 text-xs">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-foreground truncate">{ind.name}</span>
                        {ind.spi && (
                          <span className="font-mono tabular-nums text-primary text-[11px] shrink-0 font-semibold">
                            {ind.spi}
                          </span>
                        )}
                      </div>
                      <span className="text-muted-foreground font-mono tabular-nums text-[11px]">
                        {ind.year} · {ind.value} {ind.unit} · {ind.entity_level || 'National'} · {ind.source_mcda}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* SIGN-OFF PANEL (Strictly for Documents/Reports) */}
          {isDocumentOutput && (
            <PostGenerationApprovalPanel
              threadId={message.threadId || 'thr-copilot'}
              documentTitle={docTitle}
              content={message.content || ''}
              generationNonce={message.id || message.generationNonce || 'init'}
              onRegenerate={() => onRetry?.(message.plan?.rawQuery || 'Regenerate analysis')}
              onApprovalChange={({ status }) => setDocumentApprovalStatus(status)}
            />
          )}

          {/* Generated Artifact Download Banner (Now comes LAST, after sign-off panel) */}
          {message.artifactRequest && (
            <div className={`rounded-xl border px-4 py-3 flex flex-wrap items-center justify-between gap-3 ${
              isApproved ? 'border-emerald-200 bg-emerald-50/80' : 'border-slate-200 bg-slate-50/80'
            }`}>
              <div className="text-xs text-foreground">
                <span className="font-semibold">{message.artifactRequest.title || 'Document Ready'}</span>
                {!isApproved && (
                  <span className="ml-2 text-amber-700 font-medium text-[11px]">(Downloads active only after institutional approval)</span>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!isApproved}
                  onClick={() => handleExportFormat('pdf', {
                    onePage: Boolean(message.artifactRequest.onePage || message.artifactRequest.docType === 'policy_brief'),
                  })}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    !isApproved
                      ? 'bg-slate-200 text-slate-400 cursor-not-allowed'
                      : 'bg-emerald-700 hover:bg-emerald-800 text-white shadow-sm'
                  }`}
                >
                  <Download className="h-3.5 w-3.5" />
                  {message.artifactRequest?.docType === 'policy_brief' || message.artifactRequest?.onePage
                    ? 'Policy Brief PDF'
                    : 'Download PDF'}
                </button>
                <button
                  type="button"
                  disabled={!isApproved}
                  onClick={() => handleExportFormat('word', {
                    onePage: Boolean(message.artifactRequest.onePage || message.artifactRequest.docType === 'policy_brief'),
                  })}
                  className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                    !isApproved
                      ? 'border-slate-200 bg-slate-100 text-slate-400 cursor-not-allowed'
                      : 'border-emerald-700/30 bg-white hover:bg-emerald-100/70 text-emerald-800 shadow-sm'
                  }`}
                >
                  <Download className="h-3.5 w-3.5" />
                  Download Word
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Action Bar & Feedback (Like/Dislike for Normal Chats) */}
        <div className="mt-2 px-1 flex items-center justify-between flex-wrap gap-3">
          <div className="flex items-center gap-3">
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type="button"
                  onClick={handleCopy}
                  className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary transition-colors"
                >
                  {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </TooltipTrigger>
              <TooltipContent>Copy response text to clipboard</TooltipContent>
            </Tooltip>

            {/* Like / Dislike Feedback Buttons for Normal Chats */}
            <div className="flex items-center gap-1.5 pl-2 border-l border-border">
              <button
                type="button"
                onClick={() => handleFeedbackSubmit('like')}
                className={`p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors ${
                  feedbackGiven === 'like' ? 'text-emerald-600 bg-emerald-50' : 'text-muted-foreground hover:text-foreground'
                }`}
                title="Helpful"
              >
                <ThumbsUp className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => handleFeedbackSubmit('dislike')}
                className={`p-1.5 rounded-md hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors ${
                  feedbackGiven === 'dislike' ? 'text-red-600 bg-red-50' : 'text-muted-foreground hover:text-foreground'
                }`}
                title="Report issue / Dislike"
              >
                <ThumbsDown className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onRouteToPS?.(message)}
              className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary transition-colors"
            >
              <Route className="h-3.5 w-3.5" />
              Route to PS
            </button>
          </div>
        </div>

        {/* Inline Dislike Feedback Input Box */}
        {showDislikeInput && (
          <div className="mt-2 rounded-xl border border-red-200 bg-red-50/70 p-3.5 space-y-2.5 animate-in fade-in duration-200">
            <div className="text-xs font-semibold text-red-900">
              What was wrong with this response? (Sent in real time to Admin Dashboard)
            </div>
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={dislikeReason}
                onChange={(e) => setDislikeReason(e.target.value)}
                placeholder="Describe the inaccuracy or issue..."
                className="flex-1 rounded-lg border border-red-200 bg-white px-3 py-2 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-red-500/20"
                onKeyDown={(e) => { if (e.key === 'Enter') handleSendDislikeFeedback(); }}
              />
              <button
                type="button"
                disabled={isSubmittingFeedback || !dislikeReason.trim()}
                onClick={handleSendDislikeFeedback}
                className="inline-flex items-center gap-1 rounded-lg bg-red-700 hover:bg-red-800 text-white px-3.5 py-2 text-xs font-medium transition-colors disabled:opacity-50"
              >
                <Send className="h-3.5 w-3.5" />
                Submit
              </button>
              <button
                type="button"
                onClick={() => setShowDislikeInput(false)}
                className="text-xs text-muted-foreground hover:text-foreground px-2 py-1"
              >
                Cancel
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
