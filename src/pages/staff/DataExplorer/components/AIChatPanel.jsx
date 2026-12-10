import React, { useState, useRef, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Brain, Send, Sparkles, X, History, Trash2, CheckCircle2,
  AlertTriangle, Cpu, ChevronDown, ChevronUp, Copy, Check,
  Square, SlidersHorizontal, Download, Hash, HelpCircle,
  WifiOff, RotateCcw, FileText, FileSpreadsheet, Route, ArrowRightCircle,
  BookOpen, ExternalLink, Layers,
} from 'lucide-react';
import { useLanguage } from '@/lib/i18n';
import { runUnifiedAgent } from '@/lib/ai/agentClient';
import { saveConversation } from '@/lib/huggingfaceLLM';
import { exportArtifact } from '@/lib/export/reportExporter';
import { useToast } from '@/components/ui/use-toast';
import SovereignMarkdown from '@/components/shared/SovereignMarkdown';
import SovereignPlotlyChart from '@/components/shared/SovereignPlotlyChart';

const EXPLORER_CHAT_STORAGE_KEY = 'kedis_explorer_chat_v1';
const HANDOFF_STORAGE_KEY = 'kedis_cross_agent_handoff';

function createThreadId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `exp_thr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function emptyWorkingMemory() {
  return {
    county_name: null,
    entity_level: null,
    dataset_scope: null,
    sector: null,
    active_indicator_ids: [],
    active_indicator_names: [],
    active_years: [],
    active_artifacts: [],
    citations: [],
    conversationGraph: null,
  };
}

function extractCountyName(val) {
  if (!val) return null;
  if (typeof val === 'string') return val;
  if (typeof val === 'object') {
    return val.countyName || val.name || val.county_name || null;
  }
  return String(val);
}

function mergeWorkingMemory(prev = {}, incoming = {}, { transitionType = null, status = null } = {}) {
  const base = { ...emptyWorkingMemory(), ...(prev || {}) };
  const next = incoming || {};
  const nextGraph = next.conversationGraph || next.conversation_graph || base.conversationGraph || null;
  const mergedArtifacts = Array.from(
    new Set([
      ...(Array.isArray(base.active_artifacts) ? base.active_artifacts : []),
      ...(Array.isArray(next.active_artifacts) ? next.active_artifacts : []),
    ])
  ).slice(0, 15);

  if (status === 'no_match') {
    return {
      ...base,
      active_artifacts: mergedArtifacts,
      conversationGraph: nextGraph,
    };
  }

  const isTopicSwitch = transitionType === 'BRANCH_NEW_TOPIC';
  const nextIds = Array.isArray(next.active_indicator_ids) ? next.active_indicator_ids.filter(Boolean) : [];
  const baseIds = Array.isArray(base.active_indicator_ids) ? base.active_indicator_ids.filter(Boolean) : [];
  const mergedIndicators = isTopicSwitch
    ? nextIds.slice(0, 30)
    : Array.from(new Set([...baseIds, ...nextIds])).slice(0, 30);

  const nextNames = Array.isArray(next.active_indicator_names) ? next.active_indicator_names.filter(Boolean) : [];
  const baseNames = Array.isArray(base.active_indicator_names) ? base.active_indicator_names.filter(Boolean) : [];
  const mergedNames = isTopicSwitch
    ? nextNames.slice(0, 30)
    : (nextNames.length > 0 ? nextNames : baseNames).slice(0, 30);

  const nextYears = Array.isArray(next.active_years) ? next.active_years : [];
  const baseYears = Array.isArray(base.active_years) ? base.active_years : [];
  const mergedYears = isTopicSwitch
    ? nextYears
    : nextYears.length > 0
    ? nextYears
    : baseYears;

  const mergedCitations = isTopicSwitch
    ? (Array.isArray(next.citations) ? next.citations : []).slice(0, 25)
    : [
        ...(Array.isArray(next.citations) && next.citations.length > 0
          ? next.citations
          : Array.isArray(base.citations)
          ? base.citations
          : []),
      ].slice(0, 25);

  return {
    county_name: isTopicSwitch
      ? extractCountyName(next.county_name || next.countyName || null)
      : extractCountyName(next.county_name || next.countyName || base.county_name || null),
    entity_level: isTopicSwitch
      ? (next.entity_level || next.entityLevel || null)
      : (next.entity_level || next.entityLevel || base.entity_level || null),
    dataset_scope: isTopicSwitch
      ? (next.dataset_scope || next.datasetScope || null)
      : (next.dataset_scope || next.datasetScope || base.dataset_scope || null),
    sector: isTopicSwitch
      ? (next.sector || null)
      : (next.sector || base.sector || null),
    active_indicator_ids: mergedIndicators,
    active_indicator_names: mergedNames,
    active_years: mergedYears,
    active_artifacts: mergedArtifacts,
    citations: mergedCitations,
    conversationGraph: nextGraph,
  };
}

async function computeSha256(text = '') {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const buf = new TextEncoder().encode(String(text));
      const digest = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // ignore subtle fallback
  }
  return `kedis_${Date.now().toString(16)}`;
}

function formatCitationText(cit) {
  if (!cit) return '';
  if (typeof cit === 'string') return cit;
  if (cit.formatted) return cit.formatted;
  if (cit.spi) {
    return `[SPI: ${cit.spi} | indicator_id: ${cit.indicator_id || cit.id || 'N/A'} | ${cit.scope || cit.county_name || 'Kenya'}]`;
  }
  return String(cit.title || cit.label || JSON.stringify(cit));
}

function isSafeHttpUrl(url) {
  return typeof url === 'string' && /^https?:\/\//i.test(url.trim());
}

function loadSavedExplorerChat() {
  try {
    const raw = localStorage.getItem(EXPLORER_CHAT_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export default function AIChatPanel({
  currentFilters,
  onApplyFilters,
  onSyncAgentPayload,
  onRequestHITL,
  setLastClassification,
  conversationId,
  setConversationId,
  conversations,
  loadConversationsList,
  saveStructuredTurn,
  threadId: propThreadId = null,
  setThreadId: propSetThreadId = null,
  workingMemory: propWorkingMemory = null,
  onWorkingMemoryChange = null,
  externalPrompt = null,
  onExternalPromptConsumed,
  externalHandoff = null,
  onExternalHandoffConsumed,
  className = '',
}) {
  const { lang } = useLanguage();
  const navigate = useNavigate();
  const { toast } = useToast();
  const initialSession = useRef(loadSavedExplorerChat()).current;

  const [messages, setMessages] = useState(() => initialSession?.messages || []);
  const [localThreadId, setLocalThreadId] = useState(
    () => propThreadId || initialSession?.threadId || createThreadId()
  );
  const [localWorkingMemory, setLocalWorkingMemory] = useState(() =>
    mergeWorkingMemory(emptyWorkingMemory(), initialSession?.workingMemory || propWorkingMemory || {})
  );
  const [input, setInput] = useState('');
  const [isLoading, setIsLoading] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [agentSteps, setAgentSteps] = useState([]);
  const [expandedTraces, setExpandedTraces] = useState({});
  const [activePolicyPreviews, setActivePolicyPreviews] = useState({});
  const [copiedIdx, setCopiedIdx] = useState(null);
  const [showHistory, setShowHistory] = useState(false);
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );
  const messagesEndRef = useRef(null);
  const abortControllerRef = useRef(null);

  const activeThreadId = propThreadId || localThreadId;
  const effectiveWM = mergeWorkingMemory(localWorkingMemory, propWorkingMemory || {});

  const updateThreadId = useCallback(
    (nextTid) => {
      if (!nextTid) return;
      setLocalThreadId(nextTid);
      propSetThreadId?.(nextTid);
    },
    [propSetThreadId]
  );

  const updateWorkingMemory = useCallback(
    (nextWM) => {
      setLocalWorkingMemory(nextWM);
      onWorkingMemoryChange?.(nextWM);
    },
    [onWorkingMemoryChange]
  );

  useEffect(() => {
    if (initialSession?.conversationId && !conversationId) {
      setConversationId?.(initialSession.conversationId);
    }
    if (initialSession?.threadId && propSetThreadId && !propThreadId) {
      propSetThreadId(initialSession.threadId);
    }
    if (initialSession?.workingMemory && onWorkingMemoryChange) {
      onWorkingMemoryChange(mergeWorkingMemory(emptyWorkingMemory(), initialSession.workingMemory));
    }
  }, [initialSession, conversationId, setConversationId, propThreadId, propSetThreadId, onWorkingMemoryChange]);

  useEffect(() => {
    if (messages.length === 0) {
      setMessages([
        {
          role: 'assistant',
          showGroundingBadge: false,
          content:
            lang === 'sw'
              ? 'Karibu! Mimi ni **Data Explorer Agent**. Uliza kuhusu kiashiria chochote, orodha ya viashiria vya kaunti, au mlinganisho wa mwenendo wa kiuchumi.'
              : 'Welcome! I am the **Data Explorer Agent**. Ask for a specific indicator, inspect county/ward catalogs, or compare multi-year trends.',
        },
      ]);
    }
  }, [lang, messages.length]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingContent, agentSteps]);

  useEffect(() => {
    const onOnline = () => setIsOnline(true);
    const onOffline = () => setIsOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    try {
      const compactMsgs = messages.slice(-24).map((m) => ({
        ...m,
        data: Array.isArray(m.data) ? m.data.slice(0, 25) : [],
      }));
      localStorage.setItem(
        EXPLORER_CHAT_STORAGE_KEY,
        JSON.stringify({
          threadId: activeThreadId,
          workingMemory: effectiveWM,
          messages: compactMsgs,
          conversationId,
          savedAt: Date.now(),
        })
      );
    } catch {
      // ignore storage quota
    }
  }, [messages, conversationId, activeThreadId, effectiveWM]);

  const toggleTrace = (idx) => {
    setExpandedTraces((prev) => ({ ...prev, [idx]: !prev[idx] }));
  };

  const handleCitationClick = (msg, msgIdx, rawCit) => {
    const label = formatCitationText(rawCit);
    const chunks = Array.isArray(msg.policyChunks) ? msg.policyChunks : [];
    if (label.includes('KIPPRA-PPR') || chunks.length > 0) {
      const matched =
        chunks.find(
          (ch) =>
            label.includes(ch.document_id || '') ||
            label.includes(ch.title || '') ||
            label.includes(ch.handle || '')
        ) || chunks[0];
      if (matched) {
        setActivePolicyPreviews((prev) => ({
          ...prev,
          [msgIdx]: prev[msgIdx]?.citation === label ? null : { citation: label, chunk: matched },
        }));
      }
    }
  };

  const handleStop = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsLoading(false);
    setAgentSteps([]);
    setStreamingContent('');
  };

  const handleCopy = (msg, idx) => {
    navigator.clipboard?.writeText(msg.content || '');
    setCopiedIdx(idx);
    toast({ title: 'Copied to clipboard' });
    setTimeout(() => setCopiedIdx(null), 1800);
  };

  const handleExportMsg = async (msg, format, { onePage = false } = {}) => {
    try {
      const artifact = msg.artifactRequest;
      const isBrief = Boolean(onePage || artifact?.onePage || artifact?.docType === 'policy_brief');
      const title =
        artifact?.title ||
        (isBrief ? 'KIPPRA Policy Brief' : 'Data Explorer Verified Analysis');
      const res = await exportArtifact({
        format,
        title,
        content: artifact?.sourceContent || msg.content || '',
        rows: artifact?.rows?.length ? artifact.rows : msg.data || [],
        citations: artifact?.citations?.length ? artifact.citations : msg.citations || [],
        onePage: isBrief,
        docType: artifact?.docType || (isBrief ? 'policy_brief' : 'general_report'),
        plan: msg.plan,
        probabilityScore: msg.probability_score,
        generatedAt: artifact?.generatedAt || msg.generatedAt || null,
      });
      toast({
        title: `Exported ${String(res.format).toUpperCase()}`,
        description: `Saved ${res.fileName}`,
      });
    } catch (err) {
      toast({ title: 'Export failed', description: err.message, variant: 'destructive' });
    }
  };

  const handleSend = useCallback(
    async (overrideQuery = null, overrideMemory = null, overrideThreadId = null, clarificationReply = null) => {
      const text = (overrideQuery ?? input).trim();
      if (!text || isLoading) return;

      const currentTid = overrideThreadId || activeThreadId || createThreadId();
      if (currentTid !== activeThreadId) {
        updateThreadId(currentTid);
      }
      const sendWM = overrideMemory
        ? mergeWorkingMemory(effectiveWM, overrideMemory)
        : effectiveWM;
      if (overrideMemory) {
        updateWorkingMemory(sendWM);
      }

      const userMsg = { role: 'user', content: text };
      const priorHistory = messages;
      setMessages((prev) => [...prev, userMsg]);
      if (!overrideQuery) setInput('');
      setIsLoading(true);
      setStreamingContent('');
      setAgentSteps([{ stage: 'init', label: 'Connecting to KEDIS Alpha Economist Agent...', status: 'active' }]);

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        let convId = conversationId;
        if (!convId) {
          const title = text.substring(0, 60) + (text.length > 60 ? '...' : '');
          void saveConversation(null, [], title, lang || 'en', 'Data Explorer')
            .then((saved) => {
              if (saved?.id) {
                convId = saved.id;
                setConversationId(saved.id);
                loadConversationsList?.();
              }
            })
            .catch(() => {});
        }

        const result = await runUnifiedAgent({
          query: text,
          history: priorHistory,
          surface: 'data_explorer',
          uiFilters: currentFilters || {},
          language: lang || 'en',
          threadId: currentTid,
          workingMemory: sendWM,
          conversationGraph: sendWM.conversationGraph || null,
          clarificationReply: clarificationReply || null,
          activeArtifacts: sendWM.active_artifacts || [],
          citations: sendWM.citations || [],
          signal: controller.signal,
          onEvent: (evt) => {
            if (evt.type === 'reset_stream') {
              setStreamingContent('');
            } else if (evt.type === 'step') {
              setAgentSteps((prev) => {
                const filtered = prev.filter((s) => s.stage !== 'init');
                const existing = filtered.findIndex((s) => s.stage === evt.stage);
                if (existing >= 0) {
                  const updated = [...filtered];
                  updated[existing] = evt;
                  return updated;
                }
                return [...filtered, evt];
              });
            } else if (evt.type === 'token' && evt.chunk) {
              setStreamingContent((prev) => prev + evt.chunk);
            } else if (evt.type === 'error' && evt.message) {
              setAgentSteps((prev) => [
                ...prev.filter((s) => s.stage !== 'init'),
                { stage: 'error', label: evt.message, status: 'warn' },
              ]);
            }
          },
        });

        const returnedTid = result.threadId || currentTid;
        if (returnedTid !== activeThreadId) {
          updateThreadId(returnedTid);
        }

        const returnedCitations = result.citations || result.spi_citations || [];
        const returnedArtifacts = Array.isArray(result.activeArtifacts || result.active_artifacts)
          ? result.activeArtifacts || result.active_artifacts
          : [];
        const resultWM = result.workingMemory || result.working_memory || {};
        const nextWM = mergeWorkingMemory(
          sendWM,
          {
            ...resultWM,
            conversationGraph: result.conversationGraph || resultWM.conversationGraph || sendWM.conversationGraph,
            county_name: extractCountyName(
              resultWM.county_name ||
                result.plan?.geography?.countyName ||
                (result.status === 'no_match' ? sendWM.county_name : null)
            ),
            entity_level:
              resultWM.entity_level ||
              result.plan?.geography?.level ||
              (result.status === 'no_match' ? sendWM.entity_level : null),
            dataset_scope:
              resultWM.dataset_scope ||
              result.plan?.geography?.datasetScope ||
              (result.status === 'no_match' ? sendWM.dataset_scope : null),
            active_indicator_ids:
              Array.isArray(resultWM.active_indicator_ids) && resultWM.active_indicator_ids.length > 0
                ? resultWM.active_indicator_ids
                : (result.data || []).map((d) => d.indicator_id || d.id).filter(Boolean),
            active_indicator_names:
              Array.isArray(resultWM.active_indicator_names) && resultWM.active_indicator_names.length > 0
                ? resultWM.active_indicator_names
                : (result.data || []).map((d) => d.name).filter(Boolean),
            active_artifacts: returnedArtifacts,
            citations: returnedCitations,
          },
          { transitionType: result.transitionType || result.plan?.transitionType, status: result.status }
        );
        updateWorkingMemory(nextWM);

        if (result.status !== 'no_match' && result?.plan) {
          setLastClassification?.(result.plan);
        }

        onSyncAgentPayload?.(result);

        if (convId && result?.answer && saveStructuredTurn) {
          void Promise.resolve(
            saveStructuredTurn({
              conversationId: convId,
              query: text,
              classification: result.plan,
              answer: result.answer,
              spiCitations: returnedCitations,
              retrievedIndicatorIds: (result.data || []).map((d) => d.id).filter(Boolean),
              analytics: result.analytics || null,
            })
          ).catch(() => {});
        }

        const assistantMsg = {
          role: 'assistant',
          threadId: returnedTid,
          transitionType: result.transitionType || result.plan?.transitionType || null,
          workingMemory: nextWM,
          conversationGraph: nextWM.conversationGraph,
          activeArtifacts: nextWM.active_artifacts,
          content: result.answer,
          citations: returnedCitations,
          policyChunks: result.policyChunks || [],
          provider: result.provider,
          plan: result.plan,
          routeTaken: result.routeTaken || result.plan?.routeTaken || null,
          traceLabel: result.traceLabel || result.plan?.traceLabel || null,
          showGroundingBadge: result.showGroundingBadge,
          confidence: result.confidence,
          caveatBox: result.caveatBox || result.staleYearCaveat || null,
          staleYearCaveat: result.staleYearCaveat || null,
          clarification: result.clarification || null,
          artifactRequest: result.artifactRequest || null,
          reasoningTrace: result.reasoningTrace || [],
          handoffAction: result.handoffAction || null,
          requiresOutOfScopeGuidance: Boolean(result.requiresOutOfScopeGuidance),
          guidanceLinks: result.guidanceLinks || [],
          analytics: result.analytics || null,
          chart: result.chart || null,
          data: result.data || [],
          status: result.status,
        };

        setAgentSteps([]);
        setStreamingContent('');
        setMessages((prev) => [...prev, assistantMsg]);

        if (result.pendingApproval && onRequestHITL) {
          const resolvedHash =
            result.actionHash ||
            result.pendingApproval.actionHash ||
            result.pendingApproval.action_hash ||
            (await computeSha256(`${returnedTid}|${text}|${result.pendingApproval.sqlQuery || ''}`));
          onRequestHITL({
            ...result.pendingApproval,
            threadId: returnedTid,
            workingMemory: nextWM,
            actionHash: resolvedHash,
            action_hash: resolvedHash,
            payload: assistantMsg,
          });
        }

        // Explicit user-initiated downloads only via the artifact banner buttons.

        if (result.status === 'success' && result.data?.length > 0) {
          toast({
            title: lang === 'sw' ? 'Uchambuzi Umekamilika' : 'KEDIS Analysis Complete',
            description: `${result.data.length} ${lang === 'sw' ? 'viashiria vimethibitishwa' : 'grounded records'}`,
            duration: 2200,
          });
        }
        loadConversationsList?.();
      } catch (error) {
        if (error?.name === 'AbortError') return;
        setAgentSteps([]);
        setStreamingContent('');
        setMessages((prev) => [
          ...prev,
          {
            role: 'assistant',
            showGroundingBadge: false,
            content:
              lang === 'sw'
                ? `Muunganisho ulikatika (${error.message}). Muktadha wako umehifadhiwa — bonyeza **Retry Question**.`
                : `Connection interrupted (${error.message}). Your context is preserved — click **Retry Question** below.`,
            isError: true,
            retryQuery: text,
          },
        ]);
      } finally {
        abortControllerRef.current = null;
        setAgentSteps([]);
        setStreamingContent('');
        setIsLoading(false);
      }
    },
    [
      input,
      isLoading,
      messages,
      conversationId,
      lang,
      currentFilters,
      activeThreadId,
      effectiveWM,
      updateThreadId,
      updateWorkingMemory,
      setConversationId,
      loadConversationsList,
      setLastClassification,
      onSyncAgentPayload,
      saveStructuredTurn,
      onRequestHITL,
      toast,
    ]
  );

  // Trigger incoming external handoff payload (full workingMemory + threadId)
  useEffect(() => {
    if (externalHandoff && !isLoading) {
      const incomingTid = externalHandoff.threadId || externalHandoff.thread_id || null;
      const incomingWM = mergeWorkingMemory(emptyWorkingMemory(), {
        ...(externalHandoff.workingMemory || externalHandoff.working_memory || {}),
        active_artifacts: externalHandoff.activeArtifacts || externalHandoff.active_artifacts || [],
        citations: externalHandoff.citations || [],
      });
      const promptText =
        externalHandoff.query ||
        'Explore the verified indicators from the previous KEDIS Alpha Economist Agent session.';
      handleSend(promptText, incomingWM, incomingTid);
      onExternalHandoffConsumed?.();
    } else if (externalPrompt && !isLoading) {
      handleSend(externalPrompt);
      onExternalPromptConsumed?.();
    }
  }, [
    externalHandoff,
    externalPrompt,
    isLoading,
    handleSend,
    onExternalHandoffConsumed,
    onExternalPromptConsumed,
  ]);

  const handleSyncFiltersFromPlan = (msg) => {
    const plan = msg.plan;
    if (!plan) return;
    const syncedFilters = {
      query: plan.intent === 'catalog_list' || plan.intent === 'catalog_refine' ? '' : (plan.topicConcepts || []).join(' '),
      countyCodes: plan.geography?.counties?.map((c) => c.code) || [],
      entityLevels: plan.geography?.level ? [plan.geography.level] : [],
      yearStart: plan.timeScope?.start || null,
      yearEnd: plan.timeScope?.end || null,
    };
    onApplyFilters?.(syncedFilters, msg.data);
    toast({
      title: lang === 'sw' ? 'Vichujio Vimewekwa' : 'Synced to Data Explorer',
      description: `${plan.geography?.countyName || 'Kenya'} · ${plan.geography?.level || 'National'}`,
      duration: 2200,
    });
  };

  const handleDraftPolicyBrief = (msg) => {
    const handoffQuery =
      msg.handoffAction?.query ||
      `Draft a policy brief synthesizing verified findings on "${msg.plan?.rawQuery || 'the explored indicators'}" aligned with Vision 2030 and MTP IV.`;
    const handoffWM = mergeWorkingMemory(effectiveWM, msg.workingMemory || {});
    const handoffArtifacts = Array.from(
      new Set([...(handoffWM.active_artifacts || []), ...(msg.activeArtifacts || [])])
    );
    const handoffCitations = Array.from(
      new Set([...(msg.citations || []), ...(handoffWM.citations || [])])
    );
    try {
      sessionStorage.setItem(
        HANDOFF_STORAGE_KEY,
        JSON.stringify({
          sourceSurface: 'data_explorer',
          targetSurface: 'alpha_economist',
          threadId: msg.threadId || activeThreadId,
          workingMemory: handoffWM,
          activeArtifacts: handoffArtifacts,
          citations: handoffCitations,
          analytics: msg.analytics || null,
          chartSpec: msg.chart || null,
          query: handoffQuery,
          createdAt: Date.now(),
        })
      );
    } catch {
      // ignore
    }
    navigate('/staff?handoff=1');
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const handleNewConversation = () => {
    const newTid = createThreadId();
    updateThreadId(newTid);
    updateWorkingMemory(emptyWorkingMemory());
    setMessages([
      {
        role: 'assistant',
        showGroundingBadge: false,
        content:
          lang === 'sw'
            ? 'Mazungumzo mapya! Uliza Data Explorer Agent kuhusu takwimu zozote za Kenya.'
            : 'New session started. Ask the Data Explorer Agent about any indicator, county, or ward.',
      },
    ]);
    setConversationId(null);
    setLastClassification?.(null);
    setInput('');
    setShowHistory(false);
    try {
      localStorage.removeItem(EXPLORER_CHAT_STORAGE_KEY);
    } catch {
      // ignore
    }
  };

  return (
    <div className={`rounded-xl border border-border bg-card flex flex-col h-[460px] ${className}`}>
      {/* Clean Header */}
      <div className="px-4 py-2.5 border-b border-border flex items-center justify-between shrink-0 bg-slate-50/70">
        <div className="flex items-center gap-2 min-w-0">
          <div className="flex h-6 w-6 items-center justify-center rounded-lg bg-primary text-primary-foreground shrink-0">
            <Brain className="h-3.5 w-3.5" />
          </div>
          <span className="text-xs font-semibold font-heading text-foreground truncate">Data Explorer Agent</span>
          <span className="text-[11px] text-muted-foreground hidden sm:inline">· Multi-Tier SQL & PostGIS</span>
        </div>
        <div className="flex items-center gap-1 shrink-0">
          <button
            type="button"
            onClick={() => setShowHistory(!showHistory)}
            className="p-1.5 rounded-lg hover:bg-secondary transition-colors text-muted-foreground hover:text-foreground"
            title="Conversation History"
          >
            <History className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={handleNewConversation}
            className="p-1.5 rounded-lg hover:bg-secondary transition-colors text-muted-foreground hover:text-foreground"
            title="New conversation"
          >
            <Sparkles className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Active Session Context Bar */}
      {(effectiveWM.county_name ||
        (effectiveWM.active_artifacts && effectiveWM.active_artifacts.length > 0)) && (
        <div className="px-3.5 py-1 border-b border-border bg-emerald-50/60 flex items-center justify-between gap-2 text-[10px] text-emerald-900 shrink-0">
          <span className="inline-flex items-center gap-1.5 font-medium truncate">
            <Layers className="h-3 w-3 text-emerald-700 shrink-0" />
            <span>Context:</span>
            {effectiveWM.county_name && (
              <span className="rounded bg-white px-1.5 py-0.5 border border-emerald-200 font-semibold">
                {effectiveWM.county_name}
              </span>
            )}
            {effectiveWM.active_artifacts?.length > 0 && (
              <span className="rounded bg-white px-1.5 py-0.5 border border-emerald-200 font-mono">
                {effectiveWM.active_artifacts.length} artifact(s)
              </span>
            )}
          </span>
          <span className="font-mono text-[10px] text-emerald-700 shrink-0">
            thread:{String(activeThreadId).slice(0, 8)}
          </span>
        </div>
      )}

      {/* History Panel */}
      {showHistory && (
        <div className="border-b border-border bg-secondary/30 max-h-36 overflow-y-auto shrink-0">
          <div className="p-2 space-y-1">
            <div className="flex items-center justify-between px-2 py-1 text-[11px] font-semibold text-muted-foreground">
              <span>Saved Conversations</span>
              <button type="button" onClick={() => setShowHistory(false)}>
                <X className="h-3 w-3" />
              </button>
            </div>
            {!conversations || conversations.length === 0 ? (
              <p className="px-2 py-2 text-[11px] text-muted-foreground">No saved conversations yet.</p>
            ) : (
              conversations.map((conv) => (
                <div
                  key={conv.id}
                  className="flex items-center justify-between px-2 py-1.5 rounded-lg cursor-pointer hover:bg-secondary text-xs"
                  onClick={() => {
                    if (Array.isArray(conv.messages) && conv.messages.length > 0) {
                      setMessages(conv.messages);
                    }
                    setConversationId(conv.id);
                    setShowHistory(false);
                  }}
                >
                  <span className="truncate">{conv.title || 'Conversation'}</span>
                  <Trash2 className="h-3 w-3 text-muted-foreground opacity-50" />
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {!isOnline && (
        <div className="px-3 py-1.5 bg-amber-50 border-b border-amber-200 flex items-center gap-1.5 text-[11px] text-amber-900 shrink-0">
          <WifiOff className="h-3.5 w-3.5 text-amber-700" />
          <span>Offline — session saved locally, auto-reconnecting when online.</span>
        </div>
      )}

      {/* Messages */}
      <div className="flex-1 overflow-y-auto scrollbar-thin p-3.5 space-y-3 text-xs">
        {messages.map((msg, i) => {
          const isUser = msg.role === 'user';
          const traceOpen = Boolean(expandedTraces[i]);
          const showGrounding =
            msg.showGroundingBadge !== false &&
            msg.confidence !== undefined &&
            msg.confidence !== null &&
            Number(msg.confidence) > 0;
          const caveatText = msg.caveatBox || msg.staleYearCaveat;
          const hasMsgChart = Boolean(
            msg.chart &&
              ((Array.isArray(msg.chart.data) && msg.chart.data.length > 0) ||
                (Array.isArray(msg.chart.traces) && msg.chart.traces.length > 0))
          );
          const cleanCitations = (msg.citations || [])
            .map(formatCitationText)
            .filter((c) => c && !c.startsWith('SANDBOX:'));
          const safeGuidanceLinks = (msg.guidanceLinks || []).filter((g) => isSafeHttpUrl(g?.url));
          const policyPreview = activePolicyPreviews[i];

          return (
            <div key={i} className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
              <div
                className={`max-w-[94%] rounded-xl px-3.5 py-2.5 ${
                  isUser
                    ? 'bg-primary text-primary-foreground'
                    : 'bg-slate-50/90 border border-border text-foreground'
                }`}
              >
                {isUser ? (
                  <p className="text-xs leading-relaxed">{msg.content}</p>
                ) : (
                  <div className="space-y-2">
                    {msg.traceLabel && (
                      <div className="text-[10px] font-mono text-muted-foreground">
                        {msg.traceLabel}
                      </div>
                    )}

                    {caveatText && (
                      <div className="flex items-start gap-2 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-2 text-[11px] text-amber-900">
                        <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                        <span>{caveatText}</span>
                      </div>
                    )}

                    <SovereignMarkdown content={msg.content} className="text-xs" />

                    {(msg.requiresOutOfScopeGuidance || safeGuidanceLinks.length > 0) && safeGuidanceLinks.length > 0 && (
                      <div className="rounded-lg border border-slate-200 bg-white p-2.5 space-y-1.5">
                        <div className="text-[11px] font-semibold text-slate-800">
                          Official Verified Portals (No Open-Web Search)
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {safeGuidanceLinks.map((link, lIdx) => (
                            <a
                              key={lIdx}
                              href={link.url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 rounded-md border border-primary/25 bg-primary/5 px-2 py-1 text-[11px] font-medium text-primary hover:bg-primary/10 transition-colors"
                              title={link.guidance || link.url}
                            >
                              <ExternalLink className="w-3 h-3" />
                              {link.label}
                            </a>
                          ))}
                        </div>
                      </div>
                    )}

                    {hasMsgChart && <SovereignPlotlyChart chart={msg.chart} height={220} />}

                    {msg.isError && msg.retryQuery && (
                      <button
                        type="button"
                        onClick={() => handleSend(msg.retryQuery)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-red-200 bg-red-50 px-2.5 py-1 text-[11px] font-medium text-red-700 hover:bg-red-100 transition-colors"
                      >
                        <RotateCcw className="w-3 h-3" />
                        Retry Question
                      </button>
                    )}

                    {msg.artifactRequest && (
                      <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-2.5 py-2 flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-emerald-900">
                          {msg.artifactRequest.title || 'Document Ready'}
                        </span>
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() =>
                              handleExportMsg(msg, 'pdf', {
                                onePage: Boolean(msg.artifactRequest.onePage || msg.artifactRequest.docType === 'policy_brief'),
                              })
                            }
                            className="inline-flex items-center gap-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white px-2.5 py-1 text-[11px] font-medium"
                          >
                            <Download className="w-3 h-3" />
                            Download PDF
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              handleExportMsg(msg, 'word', {
                                onePage: Boolean(msg.artifactRequest.onePage || msg.artifactRequest.docType === 'policy_brief'),
                              })
                            }
                            className="inline-flex items-center gap-1 rounded border border-emerald-700/30 bg-white hover:bg-emerald-100/70 text-emerald-800 px-2.5 py-1 text-[11px] font-medium"
                          >
                            <Download className="w-3 h-3" />
                            Word
                          </button>
                        </div>
                      </div>
                    )}

                    {msg.clarification?.options?.length > 0 && (
                      <div className="rounded-lg border border-primary/20 bg-white p-2.5 space-y-2">
                        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-primary">
                          <HelpCircle className="w-3.5 h-3.5" />
                          <span>
                            {msg.clarification?.reason === 'missing_brief_topic'
                              ? 'Choose a suggested topic or type your own title below:'
                              : 'Select an option to continue:'}
                          </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {msg.clarification.options.map((opt, oIdx) => (
                            <button
                              key={oIdx}
                              type="button"
                              onClick={() => handleSend(opt.rewrittenQuery, null, null, opt)}
                              disabled={isLoading}
                              className="text-left px-2.5 py-1.5 rounded-lg border border-border bg-slate-50 hover:border-primary hover:bg-primary/5 text-[11px] font-medium text-foreground transition-colors"
                            >
                              {opt.label}
                              {opt.entity_level && (
                                <span className="ml-1.5 text-[10px] text-muted-foreground font-mono">
                                  ({opt.entity_level})
                                </span>
                              )}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {cleanCitations.length > 0 && (
                      <div className="flex flex-wrap gap-1 pt-1">
                        {cleanCitations.slice(0, 6).map((citText, cIdx) => {
                          const isKippra = citText.includes('KIPPRA-PPR');
                          return (
                            <button
                              key={cIdx}
                              type="button"
                              onClick={() => handleCitationClick(msg, i, citText)}
                              className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-mono tabular-nums transition-colors ${
                                isKippra
                                  ? 'bg-emerald-500/10 border-emerald-500/25 text-emerald-800 hover:bg-emerald-500/15'
                                  : 'bg-primary/5 border-primary/15 text-primary hover:bg-primary/10'
                              }`}
                            >
                              {isKippra ? <BookOpen className="h-2.5 w-2.5" /> : <Hash className="h-2.5 w-2.5" />}
                              {citText}
                            </button>
                          );
                        })}
                      </div>
                    )}

                    {policyPreview?.chunk && (
                      <div className="rounded-lg border border-border bg-white p-2.5 space-y-1 text-[11px]">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-semibold text-foreground">
                            KIPPRA Repository · {policyPreview.chunk.title || policyPreview.citation}
                          </span>
                          {isSafeHttpUrl(policyPreview.chunk.source_url) && (
                            <a
                              href={policyPreview.chunk.source_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 text-primary hover:underline shrink-0"
                            >
                              Source <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                        <p className="text-slate-700 leading-relaxed">
                          {policyPreview.chunk.chunk_text || policyPreview.chunk.snippet}
                        </p>
                      </div>
                    )}

                    {traceOpen && Array.isArray(msg.reasoningTrace) && msg.reasoningTrace.length > 0 && (
                      <div className="border border-border/80 rounded-lg bg-white px-2.5 py-2 space-y-1">
                        {msg.reasoningTrace.map((st, idx) => (
                          <div key={idx} className="flex items-start gap-1.5 text-[10px] font-mono text-slate-600">
                            <CheckCircle2 className="w-3 h-3 text-emerald-600 shrink-0 mt-0.5" />
                            <span>{st.label}</span>
                          </div>
                        ))}
                      </div>
                    )}

                    {/* Action Bar */}
                    {msg.content && i > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1.5 border-t border-border/60 text-[10px] text-muted-foreground">
                        <div className="flex items-center gap-2">
                          {Array.isArray(msg.reasoningTrace) && msg.reasoningTrace.length > 0 && (
                            <button
                              type="button"
                              onClick={() => toggleTrace(i)}
                              className="inline-flex items-center gap-1 hover:text-foreground font-medium"
                            >
                              <Cpu className="w-3 h-3 text-primary" />
                              Trace ({msg.reasoningTrace.length})
                              {traceOpen ? <ChevronUp className="w-2.5 h-2.5" /> : <ChevronDown className="w-2.5 h-2.5" />}
                            </button>
                          )}
                          {showGrounding && (
                            <span className="font-mono tabular-nums text-emerald-700">
                              {Math.round(msg.confidence * 100)}% grounded
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleCopy(msg, i)}
                            className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-border bg-white hover:border-primary hover:text-primary font-medium text-slate-700"
                          >
                            {copiedIdx === i ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                            {copiedIdx === i ? 'Copied' : 'Copy'}
                          </button>

                          {msg.plan && msg.plan.intent !== 'off_topic_or_greeting' && (
                            <button
                              type="button"
                              onClick={() => handleSyncFiltersFromPlan(msg)}
                              className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-border bg-white hover:border-primary hover:text-primary font-medium text-slate-700"
                            >
                              <SlidersHorizontal className="w-3 h-3" />
                              Sync Grid
                            </button>
                          )}

                          {(msg.data?.length > 0 || hasMsgChart) && (
                            <button
                              type="button"
                              onClick={() => handleDraftPolicyBrief(msg)}
                              className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-primary/30 bg-primary/5 text-primary font-medium hover:bg-primary/10"
                            >
                              <ArrowRightCircle className="w-3 h-3" />
                              Draft Brief
                            </button>
                          )}

                          {onRequestHITL && (
                            <button
                              type="button"
                              onClick={async () => {
                                const title = msg.plan?.rawQuery || 'Data Explorer Dispatch';
                                const tid = msg.threadId || activeThreadId;
                                const rowCnt = (msg.citations || []).length || msg.data?.length || 0;
                                const hash = await computeSha256(
                                  `route_to_ps|${tid}|${title}|${String(msg.content || '').slice(0, 300)}`
                                );
                                onRequestHITL({
                                  gate: 2,
                                  type: 'route_to_ps',
                                  threadId: tid,
                                  workingMemory: msg.workingMemory || effectiveWM,
                                  operationType: 'route_to_ps',
                                  prompt: `Approve dispatching verified Data Explorer analysis ("${title}") to the Principal Secretary?`,
                                  rowCount: rowCnt,
                                  actionHash: hash,
                                  action_hash: hash,
                                  payload: { message: msg, title },
                                });
                              }}
                              className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-border bg-white hover:border-primary hover:text-primary font-medium text-slate-700"
                            >
                              <Route className="w-3 h-3" />
                              Route to PS
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => handleExportMsg(msg, 'pdf')}
                            className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-border bg-white hover:border-primary hover:text-primary font-medium text-slate-700"
                          >
                            <FileText className="w-3 h-3" /> PDF
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportMsg(msg, 'word')}
                            className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-border bg-white hover:border-primary hover:text-primary font-medium text-slate-700"
                          >
                            Word
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportMsg(msg, 'excel')}
                            className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-border bg-white hover:border-primary hover:text-primary font-medium text-slate-700"
                          >
                            <FileSpreadsheet className="w-3 h-3" /> Excel
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExportMsg(msg, 'txt')}
                            className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-border bg-white hover:border-primary hover:text-primary font-medium text-slate-700"
                          >
                            TXT
                          </button>
                          {(msg.artifactRequest?.docType === 'policy_brief' ||
                            msg.artifactRequest?.onePage) && (
                            <button
                              type="button"
                              onClick={() => handleExportMsg(msg, 'pdf', { onePage: true })}
                              className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-primary/30 bg-primary/5 text-primary font-medium"
                            >
                              Policy Brief PDF
                            </button>
                          )}

                          {msg.data?.length > 0 && onRequestHITL && (
                            <button
                              type="button"
                              onClick={async () => {
                                const tid = msg.threadId || activeThreadId;
                                const rawQ = msg.plan?.rawQuery || 'query';
                                const hash = await computeSha256(
                                  `bulk_verified_export|${tid}|${rawQ}|${msg.data.length}`
                                );
                                onRequestHITL({
                                  gate: 2,
                                  type: 'bulk_verified_export',
                                  threadId: tid,
                                  workingMemory: msg.workingMemory || effectiveWM,
                                  operationType: 'bulk_verified_export',
                                  prompt: `Approve governance CSV export of ${msg.data.length} grounded indicator rows for "${rawQ}"?`,
                                  rowCount: msg.data.length,
                                  actionHash: hash,
                                  action_hash: hash,
                                  payload: msg,
                                });
                              }}
                              className="inline-flex items-center gap-1 px-1.5 py-1 rounded border border-border bg-white hover:border-emerald-600 hover:text-emerald-700 font-medium text-slate-700"
                            >
                              <Download className="w-3 h-3" />
                              CSV
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>
          );
        })}

        {agentSteps.length > 0 && (
          <div className="bg-amber-50/80 border border-amber-200 rounded-lg p-2.5 space-y-1.5">
            <div className="flex items-center gap-1.5 text-amber-900 font-semibold text-[11px]">
              <Cpu className="w-3.5 h-3.5 animate-spin text-amber-600" />
              <span>KEDIS Alpha Economist Agent Trace</span>
            </div>
            {agentSteps.map((st, idx) => (
              <div key={idx} className="flex items-start gap-2 text-[10px] text-amber-900 font-mono">
                <span
                  className={`w-2 h-2 rounded-full mt-1 shrink-0 ${
                    st.status === 'completed'
                      ? 'bg-emerald-500'
                      : st.status === 'warn'
                      ? 'bg-amber-500'
                      : 'bg-amber-500 animate-ping'
                  }`}
                />
                <span>{st.label}</span>
              </div>
            ))}
          </div>
        )}

        {isLoading && streamingContent && (
          <div className="flex justify-start">
            <div className="max-w-[92%] rounded-xl px-3.5 py-2.5 bg-slate-50 border border-border text-foreground">
              <SovereignMarkdown content={streamingContent} className="text-xs" />
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Input */}
      <div className="p-2.5 border-t border-border shrink-0 flex gap-2 bg-white rounded-b-xl">
        <input
          type="text"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={
            lang === 'sw'
              ? 'Uliza Data Explorer Agent kuhusu kiashiria au kaunti...'
              : 'Ask Data Explorer Agent (e.g., inflation in Kenya, indicators in Nairobi)...'
          }
          className="flex-1 rounded-lg border border-input bg-background px-3 py-1.5 text-xs outline-none focus:ring-1 focus:ring-primary"
          disabled={isLoading}
        />
        {isLoading ? (
          <button
            type="button"
            onClick={handleStop}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-red-600 text-white hover:bg-red-700 transition-colors"
            title="Stop generation"
          >
            <Square className="h-3 w-3 fill-current" />
          </button>
        ) : (
          <button
            type="button"
            onClick={() => handleSend()}
            disabled={!input.trim()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary text-primary-foreground disabled:opacity-50 transition-colors hover:bg-primary/90"
          >
            <Send className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
