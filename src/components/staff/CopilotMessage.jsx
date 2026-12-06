import React, { useState } from 'react';
import {
  Brain, Hash, TrendingUp, FileText, Route, Database,
  ChevronDown, ChevronUp, Copy, Check, AlertCircle, AlertTriangle,
  BarChart3, TrendingDown, Minus, Download, Cpu, CheckCircle2, HelpCircle, Sparkles,
  FileSpreadsheet, RotateCcw, BookOpen, ExternalLink, ArrowRightCircle,
} from 'lucide-react';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useToast } from '@/components/ui/use-toast';
import SovereignMarkdown from '@/components/shared/SovereignMarkdown';
import SovereignPlotlyChart from '@/components/shared/SovereignPlotlyChart';
import { exportArtifact } from '@/lib/export/reportExporter';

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
  const { toast } = useToast();

  if (isUser) {
    return (
      <div className="flex justify-end">
        <div className="max-w-[80%] rounded-2xl rounded-br-md bg-primary px-4 py-3 text-sm text-primary-foreground">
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

  const getConfidenceTextColor = (val) => {
    if (val === undefined || val === null) return 'text-muted-foreground';
    if (val >= 0.7) return 'text-emerald-700';
    if (val >= 0.4) return 'text-amber-700';
    return 'text-red-700';
  };

  const handleCitationClick = (cit) => {
    const label = formatCitationLabel(cit);
    if (label.startsWith('KIPPRA-PPR') || label.includes('KIPPRA-PPR') || /kippra/i.test(label) || policyChunks.length > 0) {
      const matchedChunk =
        policyChunks.find(
          (ch) =>
            label.includes(ch.document_id || '') ||
            label.includes(ch.title || '') ||
            label.includes(ch.handle || '')
        ) || policyChunks[0];

      if (matchedChunk) {
        setActivePolicyCitation((prev) =>
          prev?.citation === label ? null : { citation: label, chunk: matchedChunk }
        );
        return;
      }
    }
    setShowSources(true);
  };

  const handleExportFormat = async (format, { onePage = false } = {}) => {
    try {
      const artifact = message.artifactRequest;
      const exportContent = artifact?.sourceContent || message.content || '';
      const exportRows = artifact?.rows?.length ? artifact.rows : message.retrieved_indicators || [];
      const exportCitations = artifact?.citations?.length ? artifact.citations : allCitations;
      const title = onePage
        ? 'KEDIS One-Page Executive Policy Brief'
        : artifact?.title || 'AlphaEconomist Verified Analysis';

      const res = await exportArtifact({
        format,
        title,
        content: exportContent,
        rows: exportRows,
        citations: exportCitations,
        onePage,
        probabilityScore: message.probability_score,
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

  const renderAnalytics = () => {
    if (!hasAnalytics) return null;

    if (isArrayAnalytics) {
      return (
        <div>
          <button
            type="button"
            onClick={() => setShowAnalytics(!showAnalytics)}
            className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 whitespace-nowrap shrink-0"
          >
            {showAnalytics ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
            <BarChart3 className="h-3 w-3" />
            Econometric summary ({message.analytics.length})
          </button>
          {showAnalytics && (
            <div className="mt-2 rounded-lg border border-border bg-slate-50/80 p-3 text-xs space-y-2">
              {message.analytics.map((series, idx) => (
                <div
                  key={idx}
                  className="flex flex-wrap items-center justify-between gap-3 py-1.5 border-b border-border/60 last:border-0"
                >
                  <div className="min-w-0 flex-1">
                    <div className="font-medium text-foreground truncate">{series.indicator}</div>
                    <div className="text-[11px] text-muted-foreground">
                      {series.geography} · {series.source || 'Sovereign Pool'}
                    </div>
                  </div>
                  <div className="flex items-center gap-3 font-mono tabular-nums text-[11px]">
                    {series.latestYear && (
                      <span className="text-slate-700">
                        {series.latestYear}: <strong>{series.latestValue}</strong>
                      </span>
                    )}
                    {series.yoyDelta !== null && series.yoyDelta !== undefined && (
                      <span
                        className={`flex items-center gap-0.5 ${
                          series.yoyDelta > 0
                            ? 'text-emerald-700'
                            : series.yoyDelta < 0
                            ? 'text-red-700'
                            : 'text-muted-foreground'
                        }`}
                      >
                        {series.yoyDelta > 0 ? (
                          <TrendingUp className="h-3 w-3" />
                        ) : series.yoyDelta < 0 ? (
                          <TrendingDown className="h-3 w-3" />
                        ) : (
                          <Minus className="h-3 w-3" />
                        )}
                        {series.yoyDelta > 0 ? '+' : ''}
                        {Number(series.yoyDelta).toFixed(2)} YoY
                      </span>
                    )}
                    {series.cagr !== null && series.cagr !== undefined && (
                      <span className="text-primary">{Number(series.cagr).toFixed(1)}% CAGR</span>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      );
    }

    const entries = Object.entries(message.analytics);
    return (
      <div>
        <button
          type="button"
          onClick={() => setShowAnalytics(!showAnalytics)}
          className="text-[11px] text-muted-foreground hover:text-foreground inline-flex items-center gap-1 whitespace-nowrap shrink-0"
        >
          {showAnalytics ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
          <BarChart3 className="h-3 w-3" />
          Analytics ({entries.length})
        </button>
        {showAnalytics && (
          <div className="mt-2 rounded-lg border border-border bg-secondary/30 p-3 text-xs">
            {entries.map(([id, stats]) => (
              <div key={id} className="flex items-center gap-4 py-1 border-b border-border/50 last:border-0">
                <span className="font-medium text-foreground truncate max-w-[40%]">{id.substring(0, 8)}…</span>
                <div className="flex items-center gap-2 flex-1 font-mono tabular-nums">
                  {stats.cagr !== null && stats.cagr !== undefined ? (
                    <span className="flex items-center gap-1">
                      <TrendingUp className="h-3 w-3 text-primary" />
                      {Number(stats.cagr).toFixed(1)}% CAGR
                    </span>
                  ) : (
                    <span className="text-muted-foreground">—</span>
                  )}
                  <span className="text-muted-foreground">·</span>
                  {stats.trend?.direction === 'increasing' && (
                    <span className="flex items-center gap-1 text-emerald-600">
                      <TrendingUp className="h-3 w-3" /> Up
                    </span>
                  )}
                  {stats.trend?.direction === 'decreasing' && (
                    <span className="flex items-center gap-1 text-red-600">
                      <TrendingDown className="h-3 w-3" /> Down
                    </span>
                  )}
                  {stats.trend?.direction === 'stable' && (
                    <span className="flex items-center gap-1 text-muted-foreground">
                      <Minus className="h-3 w-3" /> Stable
                    </span>
                  )}
                  {stats.volatility !== null && stats.volatility !== undefined && (
                    <span className="text-muted-foreground">· Vol: {Number(stats.volatility).toFixed(2)}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    );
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
    <div className="flex justify-start">
      <div className="max-w-[92%] w-full">
        {/* Clean Unboxed Assistant Header */}
        <div className="flex flex-wrap items-center gap-2 mb-1.5 text-xs">
          <div className="flex h-6 w-6 items-center justify-center rounded-full bg-primary text-primary-foreground shrink-0">
            <Brain className="h-3.5 w-3.5" />
          </div>
          <span className="font-semibold font-heading text-foreground">AlphaEconomist</span>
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

        {/* Single-Elevation Surface Card */}
        <div className="rounded-xl border border-border bg-card px-5 py-4 space-y-3.5">
          {caveatMessage && (
            <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-900">
              <AlertTriangle className="h-3.5 w-3.5 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <span className="font-semibold">Data Quality & Caveat: </span>
                <span>{caveatMessage}</span>
              </div>
            </div>
          )}

          <SovereignMarkdown content={message.content} />

          {/* Official Resource Guidance Links (Abstention / Out-of-Scope) */}
          {(message.requiresOutOfScopeGuidance || safeGuidanceLinks.length > 0) && safeGuidanceLinks.length > 0 && (
            <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3 space-y-2">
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
                    className="inline-flex items-center gap-1.5 rounded-md border border-primary/25 bg-white px-2.5 py-1 text-xs font-medium text-primary hover:bg-primary/5 transition-colors"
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
            <div className="rounded-lg border border-primary/25 bg-slate-50 p-3 space-y-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-primary">
                <HelpCircle className="h-4 w-4" />
                <span>Select an option to continue:</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {message.clarification.options.map((opt, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => onClarifySelect?.(opt.rewrittenQuery, opt)}
                    className="text-left px-3 py-1.5 rounded-lg border border-border bg-white hover:border-primary hover:bg-primary/5 text-xs font-medium text-foreground transition-colors"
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

          {/* Probability score */}
          {message.probability_score !== undefined && message.probability_score !== null && (
            <div className="rounded-lg bg-secondary/50 border border-border p-3">
              <div className="flex items-center justify-between mb-1.5">
                <span className="text-xs font-semibold text-foreground flex items-center gap-1.5">
                  <TrendingUp className="h-3.5 w-3.5 text-primary" />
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
              <div className="h-1.5 rounded-full bg-background overflow-hidden">
                <div
                  className={`h-full rounded-full ${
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
          {hasChart && <SovereignPlotlyChart chart={message.chart} height={270} />}

          {/* Generated Artifact Download Banner */}
          {message.artifactRequest && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs text-emerald-900">
                <span className="font-semibold">{message.artifactRequest.title || 'Report Ready'}</span>
                <span className="ml-2 text-[11px] font-mono uppercase text-emerald-700">
                  {message.artifactRequest.format || 'pdf'}
                  {message.artifactRequest.onePage ? ' · Generate Policy Brief' : ''}
                </span>
              </div>
              <button
                type="button"
                onClick={() =>
                  handleExportFormat(message.artifactRequest.format || 'pdf', {
                    onePage: Boolean(message.artifactRequest.onePage),
                  })
                }
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white px-3 py-1.5 text-xs font-medium transition-colors whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                Download {String(message.artifactRequest.format || 'PDF').toUpperCase()}
              </button>
            </div>
          )}

          {/* Error Recovery Action */}
          {message.isError && message.retryQuery && onRetry && (
            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => onRetry(message.retryQuery)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-100 transition-colors"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Retry Question
              </button>
            </div>
          )}

          {/* Compact Sources, Policy Chunks & Verification Drawer */}
          {hasVerificationMeta && (
            <div className="pt-2 border-t border-border/60 space-y-2">
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-muted-foreground">
                {message.retrieved_indicators && message.retrieved_indicators.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowSources(!showSources)}
                    className="inline-flex items-center gap-1 hover:text-foreground transition-colors whitespace-nowrap shrink-0"
                  >
                    <Database className="h-3 w-3 text-primary/70" />
                    <span className="tabular-nums">{message.retrieved_indicators.length} verified records</span>
                    {showSources ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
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
                    className="inline-flex items-center gap-1 hover:text-foreground transition-colors whitespace-nowrap shrink-0"
                  >
                    <BookOpen className="h-3 w-3 text-primary/70" />
                    <span className="tabular-nums">{policyChunks.length} KIPPRA policy excerpt(s)</span>
                  </button>
                )}

                {traceSteps.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowTrace(!showTrace)}
                    className="inline-flex items-center gap-1 hover:text-foreground transition-colors whitespace-nowrap shrink-0"
                  >
                    <Cpu className="h-3 w-3 text-primary/70" />
                    <span>Verification trace</span>
                    {showTrace ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
                  </button>
                )}

                {shouldShowGrounding && (
                  <span className={`font-mono tabular-nums ${getConfidenceTextColor(confidence)}`}>
                    {Math.round(confidence * 100)}% grounded
                  </span>
                )}

                {renderAnalytics()}
              </div>

              {showTrace && traceSteps.length > 0 && (
                <div className="rounded-lg border border-border bg-slate-50/70 px-3 py-2 space-y-1">
                  {traceSteps.map((st, idx) => (
                    <div key={idx} className="flex items-start gap-2 text-[11px] font-mono text-slate-600">
                      <CheckCircle2 className="h-3.5 w-3.5 text-emerald-600 shrink-0 mt-0.5" />
                      <span>{st.label}</span>
                    </div>
                  ))}
                </div>
              )}

              {activePolicyCitation?.chunk && (
                <div className="rounded-lg border border-border bg-slate-50 p-3 space-y-1.5 text-xs">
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
                  <p className="text-slate-700 leading-relaxed text-[11px]">
                    {activePolicyCitation.chunk.chunk_text || activePolicyCitation.chunk.snippet}
                  </p>
                  <div className="text-[10px] font-mono tabular-nums text-muted-foreground">
                    Document ID: {activePolicyCitation.chunk.document_id || 'KIPPRA-PPR'}
                    {activePolicyCitation.chunk.similarity !== undefined
                      ? ` · Similarity: ${Number(activePolicyCitation.chunk.similarity).toFixed(2)}`
                      : ''}
                  </div>
                </div>
              )}

              {showSources && message.retrieved_indicators && message.retrieved_indicators.length > 0 && (
                <div className="rounded-lg border border-border max-h-48 overflow-y-auto scrollbar-thin">
                  {message.retrieved_indicators.map((ind, i) => (
                    <div key={i} className="px-3 py-1.5 border-b border-border/50 last:border-0 text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-medium text-foreground truncate">{ind.name}</span>
                        {ind.spi && (
                          <span className="font-mono tabular-nums text-primary text-[10px] shrink-0">
                            {ind.spi}
                          </span>
                        )}
                      </div>
                      <span className="text-muted-foreground font-mono tabular-nums">
                        {ind.year} · {ind.value} {ind.unit} · {ind.entity_level || 'National'} · {ind.source_mcda}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {allCitations.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {allCitations.map((cit, i) => {
                    const isKippra = cit.includes('KIPPRA-PPR');
                    return (
                      <button
                        key={i}
                        type="button"
                        onClick={() => handleCitationClick(cit)}
                        className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono tabular-nums transition-colors ${
                          isKippra
                            ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 hover:bg-emerald-500/15'
                            : 'bg-primary/5 border-primary/15 text-primary hover:bg-primary/10'
                        }`}
                      >
                        {isKippra ? <BookOpen className="h-2.5 w-2.5" /> : <Hash className="h-2.5 w-2.5" />}
                        {cit}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {/* Cross-Agent Handoff & Follow-up Suggestions */}
          {(message.suggested_questions?.length > 0 || (message.handoffAction && onHandoffToExplorer)) && (
            <div className="pt-2 border-t border-border/50 flex flex-wrap gap-1.5">
              {message.handoffAction && onHandoffToExplorer && (
                <button
                  type="button"
                  onClick={() => onHandoffToExplorer(message.handoffAction)}
                  className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-md border border-primary/30 bg-primary/5 text-primary font-medium hover:bg-primary/10 transition-colors whitespace-nowrap shrink-0"
                >
                  <ArrowRightCircle className="h-3 w-3" />
                  {message.handoffAction.label || 'Analyze Deeper in Data Explorer'}
                </button>
              )}
              {onClarifySelect &&
                (message.suggested_questions || []).map((sq, idx) => (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => {
                      if (/analyze deeper in data explorer/i.test(sq) && onHandoffToExplorer) {
                        onHandoffToExplorer(message.handoffAction || { query: message.plan?.rawQuery || sq });
                      } else {
                        onClarifySelect(sq);
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[11px] px-2.5 py-1 rounded-md border border-border bg-slate-50 hover:border-primary hover:text-primary transition-colors"
                  >
                    <Sparkles className="h-3 w-3 text-primary" />
                    {sq}
                  </button>
                ))}
            </div>
          )}
        </div>

        {/* Clean Action Bar */}
        <div className="mt-1.5 px-1 flex items-center gap-3 flex-wrap">
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={handleCopy}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary whitespace-nowrap shrink-0"
              >
                {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </TooltipTrigger>
            <TooltipContent>Copy response text to clipboard</TooltipContent>
          </Tooltip>
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                onClick={() => onRouteToPS?.(message)}
                className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-primary whitespace-nowrap shrink-0"
              >
                <Route className="h-3.5 w-3.5" />
                Route to PS
              </button>
            </TooltipTrigger>
            <TooltipContent>Dispatch this brief to the Principal Secretary (Gate 2 HITL)</TooltipContent>
          </Tooltip>

          <div className="inline-flex items-center gap-1.5 border-l border-border pl-2.5 flex-wrap">
            <span className="text-[11px] text-muted-foreground mr-0.5">Export:</span>
            <button
              type="button"
              onClick={() => handleExportFormat('pdf')}
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[11px] text-foreground hover:border-primary hover:text-primary transition-colors whitespace-nowrap shrink-0"
            >
              <FileText className="h-3 w-3" /> PDF
            </button>
            <button
              type="button"
              onClick={() => handleExportFormat('word')}
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[11px] text-foreground hover:border-primary hover:text-primary transition-colors whitespace-nowrap shrink-0"
            >
              Word
            </button>
            <button
              type="button"
              onClick={() => handleExportFormat('excel')}
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[11px] text-foreground hover:border-primary hover:text-primary transition-colors whitespace-nowrap shrink-0"
            >
              <FileSpreadsheet className="h-3 w-3" /> Excel
            </button>
            <button
              type="button"
              onClick={() => handleExportFormat('csv')}
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[11px] text-foreground hover:border-primary hover:text-primary transition-colors whitespace-nowrap shrink-0"
            >
              CSV
            </button>
            <button
              type="button"
              onClick={() => handleExportFormat('txt')}
              className="inline-flex items-center gap-1 rounded border border-border bg-card px-2 py-0.5 text-[11px] text-foreground hover:border-primary hover:text-primary transition-colors whitespace-nowrap shrink-0"
            >
              TXT
            </button>
            <button
              type="button"
              onClick={() => handleExportFormat('pdf', { onePage: true })}
              className="inline-flex items-center gap-1 rounded border border-primary/30 bg-primary/5 px-2 py-0.5 text-[11px] font-medium text-primary hover:bg-primary/10 transition-colors whitespace-nowrap shrink-0"
            >
              Generate Policy Brief
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
