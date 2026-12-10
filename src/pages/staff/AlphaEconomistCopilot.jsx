import React, { useState, useEffect, useRef, useCallback } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useLanguage } from '@/lib/i18n';
import { TooltipProvider } from '@/components/ui/tooltip';
import { supabase } from '@/lib/supabaseClient';
import { runRAG, saveConversation, loadConversations, routeToPS } from '@/lib/huggingfaceLLM';
import { resumeUnifiedAgent } from '@/lib/ai/agentClient';
import { parseSandboxFile } from '@/lib/sandbox/documentParser';
import DatasetSelector from '@/components/staff/DatasetSelector';
import CopilotMessage from '@/components/staff/CopilotMessage';
import HITLApprovalDrawer from '@/pages/staff/DataExplorer/components/HITLApprovalDrawer';
import {
  Brain, Send, Sparkles, Mic, MessageSquare, Plus, History, X, Cpu,
  Paperclip, Square, WifiOff, FileSpreadsheet, Layers,
} from 'lucide-react';
import SovereignMarkdown from '@/components/shared/SovereignMarkdown';

const COPILOT_STORAGE_KEY = 'kedis_copilot_session_v1';
const HANDOFF_STORAGE_KEY = 'kedis_cross_agent_handoff';

const SUGGESTED_QUERIES = {
  en: [
    'What is the current inflation % in Kenya?',
    'What indicators are available in Mombasa?',
    'Search KIPPRA Public Policy Repository on youth unemployment and MSMEs',
    'Compare maize yield trends across counties from 2018-2024.',
  ],
  sw: [
    'Mfumuko wa bei nchini Kenya ni kiasi gani kwa sasa?',
    'Ni viashiria gani vinapatikana katika kaunti ya Mombasa?',
    'Tafuta machapisho ya KIPPRA kuhusu ajira kwa vijana na biashara ndogo',
    'Linganisha mwenendo wa mavuno ya mahindi katika kaunti kutoka 2018-2024.',
  ],
};

function createThreadId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `thr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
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
  ).slice(0, 12);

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
    ? nextIds.slice(0, 25)
    : Array.from(new Set([...baseIds, ...nextIds])).slice(0, 25);

  const nextNames = Array.isArray(next.active_indicator_names) ? next.active_indicator_names.filter(Boolean) : [];
  const baseNames = Array.isArray(base.active_indicator_names) ? base.active_indicator_names.filter(Boolean) : [];
  const mergedNames = isTopicSwitch
    ? nextNames.slice(0, 25)
    : (nextNames.length > 0 ? nextNames : baseNames).slice(0, 25);

  const nextYears = Array.isArray(next.active_years) ? next.active_years : [];
  const baseYears = Array.isArray(base.active_years) ? base.active_years : [];
  const mergedYears = isTopicSwitch
    ? nextYears
    : nextYears.length > 0
    ? nextYears
    : baseYears;

  const mergedCitations = isTopicSwitch
    ? (Array.isArray(next.citations) ? next.citations : []).slice(0, 20)
    : [
        ...(Array.isArray(next.citations) && next.citations.length > 0
          ? next.citations
          : Array.isArray(base.citations)
          ? base.citations
          : []),
      ].slice(0, 20);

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

function loadPersistedSession() {
  try {
    const raw = localStorage.getItem(COPILOT_STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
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

export default function AlphaEconomistCopilot() {
  const { lang, setLang, t } = useLanguage();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [toasts, setToasts] = useState([]);
  const removeToast = useCallback((id) => {
    setToasts((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const toast = useCallback(
    ({ title, description, variant, duration = 4000 }) => {
      const id = Math.random().toString(36).slice(2, 11);
      setToasts((prev) => [...prev, { id, title, description, variant }]);
      setTimeout(() => removeToast(id), duration);
    },
    [removeToast]
  );

  const initialSession = useRef(loadPersistedSession()).current;

  const [messages, setMessages] = useState(() => initialSession?.messages || []);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [listening, setListening] = useState(false);
  const [liveSteps, setLiveSteps] = useState([]);
  const [streamingContent, setStreamingContent] = useState('');
  const [isOnline, setIsOnline] = useState(() =>
    typeof navigator !== 'undefined' ? navigator.onLine !== false : true
  );

  const [sandboxFiles, setSandboxFiles] = useState([]);
  const [isParsingFile, setIsParsingFile] = useState(false);
  const [isDraggingFile, setIsDraggingFile] = useState(false);

  const [jobs, setJobs] = useState([]);
  const [isLoadingJobs, setIsLoadingJobs] = useState(false);
  const [selectedFilter, setSelectedFilter] = useState({ type: 'all', label: 'All KEDIS Data' });
  const [indicatorCounts, setIndicatorCounts] = useState({ total: 0 });

  const [threadId, setThreadId] = useState(() => initialSession?.threadId || createThreadId());
  const [workingMemory, setWorkingMemory] = useState(() =>
    mergeWorkingMemory(emptyWorkingMemory(), initialSession?.workingMemory || {})
  );
  const [conversationId, setConversationId] = useState(() => initialSession?.conversationId || null);
  const [conversations, setConversations] = useState([]);
  const [showHistory, setShowHistory] = useState(false);
  const [lastClassification, setLastClassification] = useState(
    () => initialSession?.lastClassification || null
  );
  const [hitlInterrupt, setHitlInterrupt] = useState(null);

  const messagesEndRef = useRef(null);
  const recognitionRef = useRef(null);
  const fileInputRef = useRef(null);
  const abortControllerRef = useRef(null);
  const handoffHandledRef = useRef(false);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, loading, liveSteps, streamingContent]);

  useEffect(() => {
    const goOnline = () => {
      setIsOnline(true);
      toast({ title: 'Connection restored', description: 'Session continuity preserved.' });
    };
    const goOffline = () => setIsOnline(false);
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
    return () => {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    };
  }, [toast]);

  useEffect(() => {
    try {
      const compactMsgs = messages.slice(-24).map((m) => ({
        ...m,
        retrieved_indicators: Array.isArray(m.retrieved_indicators)
          ? m.retrieved_indicators.slice(0, 25)
          : [],
        data: Array.isArray(m.data) ? m.data.slice(0, 25) : [],
      }));
      localStorage.setItem(
        COPILOT_STORAGE_KEY,
        JSON.stringify({
          threadId,
          workingMemory,
          messages: compactMsgs,
          conversationId,
          lastClassification,
          savedAt: Date.now(),
        })
      );
    } catch {
      // ignore storage quota overflow
    }
  }, [threadId, workingMemory, messages, conversationId, lastClassification]);

  const loadJobs = useCallback(async () => {
    setIsLoadingJobs(true);
    try {
      const { data, error } = await supabase
        .from('data_ingestion_jobs')
        .select('id, file_name, file_type, source_mcda, status, records_ingested, fair_score, temporal_year, created_at')
        .order('created_at', { ascending: false })
        .limit(50);
      if (error) throw error;
      setJobs(data || []);

      const [natRes, ctyRes] = await Promise.all([
        supabase.from('national_indicators').select('data_source, metadata').limit(1000),
        supabase.from('county_indicators').select('data_source, raw_row_json').limit(1500),
      ]);
      const allCountRows = [
        ...(!natRes?.error && Array.isArray(natRes?.data) ? natRes.data : []),
        ...(!ctyRes?.error && Array.isArray(ctyRes?.data) ? ctyRes.data : []),
      ];
      if (allCountRows.length > 0) {
        const counts = { total: allCountRows.length };
        allCountRows.forEach((item) => {
          const src =
            item.data_source ||
            item.metadata?.data_source ||
            item.metadata?.['Data Source'] ||
            item.raw_row_json?.['Data Source'] ||
            item.raw_row_json?.data_source ||
            'Unknown';
          counts[src] = (counts[src] || 0) + 1;
        });
        setIndicatorCounts(counts);
      }
    } catch (e) {
      toast({ title: 'Failed to load datasets', description: e.message, variant: 'destructive' });
    } finally {
      setIsLoadingJobs(false);
    }
  }, [toast]);

  const loadConversationsList = useCallback(async () => {
    try {
      const list = await loadConversations(15);
      setConversations(list);
    } catch {
      // ignore RLS deny
    }
  }, []);

  useEffect(() => {
    loadJobs();
    loadConversationsList();
  }, [loadJobs, loadConversationsList]);

  const handleSandboxFiles = async (fileList) => {
    const files = Array.from(fileList || []);
    if (files.length === 0) return;

    setIsParsingFile(true);
    const parsedList = [];
    for (const file of files.slice(0, 4)) {
      try {
        const parsed = await parseSandboxFile(file);
        parsedList.push(parsed);
      } catch (err) {
        toast({
          title: `Could not load ${file.name}`,
          description: err.message,
          variant: 'destructive',
        });
      }
    }

    if (parsedList.length > 0) {
      setSandboxFiles((prev) => [...prev, ...parsedList].slice(0, 5));
      toast({
        title: `${parsedList.length} file(s) loaded into Sandbox`,
        description: parsedList
          .map((f) => `${f.name} (${f.rowCount ? `${f.rowCount} rows` : `${f.text.length} chars`})`)
          .join(', '),
      });
    }
    setIsParsingFile(false);
  };

  const removeSandboxFile = (id) => {
    setSandboxFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const handleStop = () => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setLoading(false);
    setLiveSteps([]);
    setStreamingContent('');
  };

  const handleSend = useCallback(
    async (query, overrideWorkingMemory = null, clarificationReply = null) => {
      const text = (query || input).trim();
      if (!text || loading) return;

      const activeThreadId = threadId || createThreadId();
      if (!threadId) setThreadId(activeThreadId);

      const effectiveWorkingMemory = overrideWorkingMemory
        ? mergeWorkingMemory(workingMemory, overrideWorkingMemory)
        : workingMemory;
      if (overrideWorkingMemory) {
        setWorkingMemory(effectiveWorkingMemory);
      }

      const priorHistory = messages;
      const userMsg = { role: 'user', content: text };
      const newMessages = [...priorHistory, userMsg];
      setMessages(newMessages);
      if (!query) setInput('');
      setLoading(true);
      setLiveSteps([{ stage: 'init', label: 'Initializing KEDIS Alpha Economist Agent...', status: 'active' }]);
      setStreamingContent('');

      const controller = new AbortController();
      abortControllerRef.current = controller;

      try {
        let currentConversationId = conversationId;
        if (!currentConversationId) {
          const title = text.substring(0, 60) + (text.length > 60 ? '...' : '');
          void saveConversation(null, [], title, lang, selectedFilter.label)
            .then(({ id }) => {
              if (id) {
                currentConversationId = id;
                setConversationId(id);
                loadConversationsList();
              }
            })
            .catch(() => {});
        }

        const result = await runRAG(
          text,
          selectedFilter,
          lang,
          priorHistory,
          currentConversationId,
          lastClassification,
          (evt) => {
            if (evt.type === 'reset_stream') {
              setStreamingContent('');
            } else if (evt.type === 'step') {
              setLiveSteps((prev) => {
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
              setLiveSteps((prev) => [
                ...prev.filter((s) => s.stage !== 'init'),
                { stage: 'error', label: evt.message, status: 'warn' },
              ]);
            }
          },
          sandboxFiles,
          controller.signal,
          {
            threadId: activeThreadId,
            workingMemory: effectiveWorkingMemory,
            conversationGraph: effectiveWorkingMemory.conversationGraph || null,
            clarificationReply: clarificationReply || null,
          }
        );

        if (result.threadId && result.threadId !== activeThreadId) {
          setThreadId(result.threadId);
        }

        if (result.status !== 'no_match' && result.classification) {
          setLastClassification(result.classification);
        }

        const returnedIndicators = Array.isArray(result.retrieved_indicators)
          ? result.retrieved_indicators
          : [];
        const returnedRows = returnedIndicators.length > 0 ? returnedIndicators : (Array.isArray(result.data) ? result.data : []);
        const returnedCitations = result.citations || result.spi_citations || [];
        const resultWM = result.workingMemory || result.working_memory || {};
        const nextWorkingMemory = mergeWorkingMemory(
          effectiveWorkingMemory,
          {
            ...resultWM,
            conversationGraph: result.conversationGraph || resultWM.conversationGraph || effectiveWorkingMemory.conversationGraph,
            county_name: extractCountyName(
              resultWM.county_name ||
                result.classification?.geography ||
                (result.status === 'no_match' ? effectiveWorkingMemory.county_name : null)
            ),
            active_indicator_ids:
              Array.isArray(resultWM.active_indicator_ids) && resultWM.active_indicator_ids.length > 0
                ? resultWM.active_indicator_ids
                : returnedRows.map((r) => r.indicator_id || r.id).filter(Boolean),
            active_indicator_names:
              Array.isArray(resultWM.active_indicator_names) && resultWM.active_indicator_names.length > 0
                ? resultWM.active_indicator_names
                : returnedRows.map((r) => r.name).filter(Boolean),
            active_artifacts: Array.isArray(result.activeArtifacts || result.active_artifacts)
              ? result.activeArtifacts || result.active_artifacts
              : [],
            citations: returnedCitations,
          },
          { transitionType: result.transitionType || result.plan?.transitionType, status: result.status }
        );
        setWorkingMemory(nextWorkingMemory);

        const aiMsg = {
          role: 'assistant',
          status: result.status || 'success',
          transitionType: result.transitionType || result.plan?.transitionType || null,
          threadId: result.threadId || activeThreadId,
          content: result.answer || 'I could not process that query.',
          spi_citations: result.spi_citations || [],
          citations: returnedCitations,
          activeArtifacts: nextWorkingMemory.active_artifacts,
          workingMemory: nextWorkingMemory,
          conversationGraph: nextWorkingMemory.conversationGraph,
          policyChunks: result.policyChunks || [],
          probability_score: result.probability_score,
          context_count: result.context_count || 0,
          retrieved_indicators: returnedIndicators,
          data: result.data || [],
          confidence: result.confidence,
          showGroundingBadge: result.showGroundingBadge,
          routeTaken: result.routeTaken,
          traceLabel: result.traceLabel,
          caveatBox: result.caveatBox,
          missing_entities: result.missing_entities || [],
          classification: result.classification,
          plan: result.plan,
          analytics: result.analytics,
          chart: result.chart || null,
          staleYearCaveat: result.staleYearCaveat || null,
          clarification: result.clarification || null,
          artifactRequest: result.artifactRequest || null,
          sandboxAnalysis: result.sandboxAnalysis || null,
          reasoningTrace: result.reasoningTrace || [],
          handoffAction: result.handoffAction || null,
          requiresOutOfScopeGuidance: Boolean(result.requiresOutOfScopeGuidance),
          guidanceLinks: result.guidanceLinks || [],
          suggested_questions: result.suggested_questions || [],
        };
        setLiveSteps([]);
        setStreamingContent('');
        setMessages([...newMessages, aiMsg]);

        if (result.pendingApproval) {
          const resolvedHash =
            result.actionHash ||
            result.pendingApproval.actionHash ||
            result.pendingApproval.action_hash ||
            (await computeSha256(`${activeThreadId}|${text}`));
          setHitlInterrupt({
            ...result.pendingApproval,
            threadId: result.threadId || activeThreadId,
            actionHash: resolvedHash,
            action_hash: resolvedHash,
            payload: aiMsg,
          });
        }

        if (result.status === 'no_match') {
          toast({
            title: 'No matching indicators found',
            description: 'AlphaEconomist abstained instead of pulling unrelated data.',
            variant: 'warning',
          });
        }

        loadConversationsList();
      } catch (e) {
        if (e?.name === 'AbortError') return;
        setLiveSteps([]);
        setStreamingContent('');
        const errMsg = {
          role: 'assistant',
          content:
            lang === 'sw'
              ? `Samahani, hitilafu imetokea: ${e.message}. Bonyeza "Retry Question" hapa chini kuendelea.`
              : `Connection or reasoning interrupted (${e.message}). Your session context is preserved — click **Retry Question** below.`,
          spi_citations: [],
          context_count: 0,
          showGroundingBadge: false,
          isError: true,
          retryQuery: text,
        };
        setMessages((prev) => [...prev, errMsg]);
        toast({
          title: 'Recovery ready',
          description: e.message,
          variant: 'destructive',
        });
      } finally {
        abortControllerRef.current = null;
        setLiveSteps([]);
        setStreamingContent('');
        setLoading(false);
      }
    },
    [
      input,
      loading,
      threadId,
      workingMemory,
      messages,
      conversationId,
      lang,
      selectedFilter,
      lastClassification,
      sandboxFiles,
      loadConversationsList,
      toast,
    ]
  );

  // Consume incoming handoff from Data Explorer (/staff?handoff=1)
  useEffect(() => {
    if (handoffHandledRef.current) return;
    if (searchParams.get('handoff') !== '1') return;
    handoffHandledRef.current = true;
    try {
      const raw = sessionStorage.getItem(HANDOFF_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        sessionStorage.removeItem(HANDOFF_STORAGE_KEY);
        if (parsed?.threadId || parsed?.thread_id) {
          setThreadId(parsed.threadId || parsed.thread_id);
        }
        const incomingMemory = mergeWorkingMemory(emptyWorkingMemory(), {
          ...(parsed?.workingMemory || parsed?.working_memory || {}),
          active_artifacts: parsed?.activeArtifacts || parsed?.active_artifacts || [],
          citations: parsed?.citations || [],
        });
        setWorkingMemory(incomingMemory);
        const promptText =
          parsed?.query ||
          'Draft a KIPPRA policy brief synthesizing the verified Data Explorer findings and active artifacts.';
        handleSend(promptText, incomingMemory);
      }
    } catch {
      // ignore storage error
    } finally {
      const nextParams = new URLSearchParams(searchParams);
      nextParams.delete('handoff');
      setSearchParams(nextParams, { replace: true });
    }
  }, [searchParams, setSearchParams, handleSend]);

  const handleVoice = () => {
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      toast({ title: 'Voice input not supported', description: 'Use Chrome or Edge browser', variant: 'destructive' });
      return;
    }

    const recognition = new SpeechRecognition();
    recognition.lang = lang === 'sw' ? 'sw-KE' : 'en-KE';
    recognition.interimResults = false;
    recognition.maxAlternatives = 1;

    recognition.onresult = (event) => {
      const transcript = event.results[0][0].transcript;
      setInput(transcript);
      setListening(false);
    };
    recognition.onerror = () => {
      setListening(false);
      toast({ title: 'Voice recognition failed', variant: 'destructive' });
    };
    recognition.onend = () => setListening(false);

    recognitionRef.current = recognition;
    recognition.start();
    setListening(true);
  };

  const handleNewConversation = () => {
    setMessages([]);
    setThreadId(createThreadId());
    setWorkingMemory(emptyWorkingMemory());
    setConversationId(null);
    setLastClassification(null);
    setInput('');
    setShowHistory(false);
    try {
      localStorage.removeItem(COPILOT_STORAGE_KEY);
    } catch {
      // ignore
    }
    toast({ title: 'New chat started', description: 'Context has been cleared' });
  };

  const handleLoadConversation = async (conv) => {
    try {
      const { data, error } = await supabase
        .from('copilot_conversations')
        .select('*')
        .eq('id', conv.id)
        .single();
      if (error) throw error;
      setMessages(data.messages || []);
      setConversationId(data.id);
      setThreadId(data.thread_id || createThreadId());
      if (data.structured_context) {
        setLastClassification({
          intent: data.structured_context.last_intent || 'fact',
          entities: data.structured_context.last_entities || [],
          geography: data.structured_context.last_geography || 'national',
          time_range: data.structured_context.last_time_range || { start: 2000, end: new Date().getFullYear() },
          pillars: data.structured_context.last_pillars || [],
        });
        setWorkingMemory(
          mergeWorkingMemory(emptyWorkingMemory(), {
            county_name: data.structured_context.last_geography || null,
            active_artifacts: data.structured_context.active_artifacts || [],
            citations: data.structured_context.citations || [],
          })
        );
      } else {
        setLastClassification(null);
        setWorkingMemory(emptyWorkingMemory());
      }
      setShowHistory(false);
      toast({ title: 'Conversation loaded' });
    } catch {
      toast({ title: 'Failed to load conversation', variant: 'destructive' });
    }
  };

  const handleRouteToPS = async (message) => {
    const content = message?.content || '';
    const title =
      message?.artifactRequest?.title ||
      `Policy Dispatch: ${String(message?.plan?.rawQuery || content).slice(0, 72)}`;
    const hash = await computeSha256(`route_to_ps|${threadId}|${title}|${content.slice(0, 300)}`);

    setHitlInterrupt({
      gate: 2,
      type: 'route_to_ps',
      threadId,
      prompt: `Approve dispatching "${title}" to the Principal Secretary (Economic Planning)? All verified citations will be bound to SHA-256 governance log.`,
      rowCount: (message?.citations || message?.spi_citations || []).length,
      actionHash: hash,
      action_hash: hash,
      payload: { message, title },
    });
  };

  const handleHITLApprove = async (approvedInterrupt) => {
    const resolvedHash = approvedInterrupt.actionHash || approvedInterrupt.action_hash;
    const activeTid = approvedInterrupt.threadId || threadId;
    try {
      if (approvedInterrupt.type === 'route_to_ps') {
        const msg = approvedInterrupt.payload?.message;
        const title = approvedInterrupt.payload?.title || 'AlphaEconomist Policy Dispatch';
        await resumeUnifiedAgent({
          decision: 'approve',
          surface: 'alpha_economist',
          threadId: activeTid,
          actionHash: resolvedHash,
          workingMemory,
          originalQuery: msg?.plan?.rawQuery || title,
        });
        const dispatchRes = await routeToPS({
          surface: 'alpha_economist',
          threadId: msg?.threadId || activeTid,
          title,
          summaryMarkdown: msg?.content || '',
          citations: msg?.citations || msg?.spi_citations || [],
          actionHash: resolvedHash,
          hitlApproved: true,
          reviewerNote: approvedInterrupt.reviewNote || null,
        });
        toast({
          title: 'Dispatched to Principal Secretary',
          description: dispatchRes.persistedRemote
            ? `Logged to route_to_ps_dispatches (${String(resolvedHash || '').slice(0, 10)})`
            : 'Saved locally & queued for Principal Secretary review',
        });
      } else {
        await resumeUnifiedAgent({
          decision: 'approve',
          surface: 'alpha_economist',
          threadId: activeTid,
          actionHash: resolvedHash,
          workingMemory,
          originalQuery: approvedInterrupt.payload?.plan?.rawQuery || '',
        });
        toast({ title: 'Governance Gate Approved', description: 'Action resumed and logged.' });
      }
    } finally {
      setHitlInterrupt(null);
    }
  };

  const handleHITLReject = async (rejectedInterrupt) => {
    const resolvedHash = rejectedInterrupt.actionHash || rejectedInterrupt.action_hash;
    await resumeUnifiedAgent({
      decision: 'reject',
      surface: 'alpha_economist',
      threadId: rejectedInterrupt.threadId || threadId,
      actionHash: resolvedHash,
      workingMemory,
    });
    setHitlInterrupt(null);
    toast({
      title: 'Dispatch Cancelled',
      description: 'Action rejected at HITL Gate 2.',
      variant: 'destructive',
    });
  };

  const handleHandoffToExplorer = (handoffAction) => {
    const query = handoffAction?.query || 'Explore verified KEDIS indicators';
    try {
      sessionStorage.setItem(
        HANDOFF_STORAGE_KEY,
        JSON.stringify({
          sourceSurface: 'alpha_economist',
          targetSurface: 'data_explorer',
          threadId,
          workingMemory,
          activeArtifacts: workingMemory.active_artifacts || [],
          citations: workingMemory.citations || [],
          query,
          createdAt: Date.now(),
        })
      );
    } catch {
      // ignore storage error
    }
    navigate('/staff/explorer?handoff=1');
  };

  return (
    <TooltipProvider>
      <div className="fixed top-6 right-6 z-[9999] flex flex-col items-end gap-3 pointer-events-none">
        {toasts.map((item) => (
          <div
            key={item.id}
            className={`
              pointer-events-auto min-w-[300px] max-w-md p-4 rounded-xl shadow-lg text-white flex items-start gap-3
              ${item.variant === 'destructive' ? 'bg-red-600' : item.variant === 'warning' ? 'bg-amber-600' : 'bg-emerald-700'}
            `}
          >
            <div className="flex-1">
              {item.title && <div className="font-semibold text-sm">{item.title}</div>}
              {item.description && <div className="text-xs opacity-90 mt-1">{item.description}</div>}
            </div>
            <button type="button" onClick={() => removeToast(item.id)} className="shrink-0 opacity-75 hover:opacity-100">
              <X className="h-4 w-4" />
            </button>
          </div>
        ))}
      </div>

      <div className="h-full flex flex-col">
        {/* Header */}
        <div className="border-b border-border bg-card px-4 lg:px-8 py-3.5">
          <div className="flex items-center justify-between max-w-7xl mx-auto gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary text-primary-foreground shrink-0">
                <Brain className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h1 className="font-display text-lg font-bold text-foreground truncate">{t('staff.copilot')}</h1>
                <p className="text-xs text-muted-foreground truncate">
                  KEDIS KIPPRA Policy & Data Assistant · {selectedFilter?.label}
                </p>
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <div className="inline-flex items-center rounded-lg border border-border bg-slate-50 p-0.5">
                <button
                  type="button"
                  onClick={() => setLang('en')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    lang === 'en' ? 'bg-white text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  EN
                </button>
                <button
                  type="button"
                  onClick={() => setLang('sw')}
                  className={`px-2.5 py-1 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                    lang === 'sw' ? 'bg-white text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground'
                  }`}
                >
                  SW
                </button>
              </div>

              <button
                type="button"
                onClick={() => setShowHistory(!showHistory)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary transition-colors whitespace-nowrap shrink-0"
              >
                <History className="h-3.5 w-3.5" />
                History
              </button>
              <button
                type="button"
                onClick={handleNewConversation}
                className="inline-flex items-center gap-1.5 rounded-lg border border-border px-3 py-1.5 text-xs font-medium hover:bg-secondary transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="h-3.5 w-3.5" />
                New
              </button>
            </div>
          </div>
        </div>

        <div className="flex-1 flex overflow-hidden">
          <div className="hidden lg:block w-72 border-r border-border shrink-0">
            <DatasetSelector
              jobs={jobs}
              selectedFilter={selectedFilter}
              onSelectFilter={(filter) => {
                setSelectedFilter(filter);
                const isAll = filter.type === 'all';
                toast({
                  title: isAll ? 'All Datasets Selected' : `${filter.label} Selected`,
                  description: isAll
                    ? 'KEDIS Alpha Economist Agent is now searching all available verified KEDIS data.'
                    : `KEDIS Alpha Economist Agent will now focus on ${filter.label} datasets.`,
                });
              }}
              isLoading={isLoadingJobs}
              onRefresh={loadJobs}
              indicatorCounts={indicatorCounts}
            />
          </div>

          <div className="flex-1 flex flex-col min-w-0">
            {(workingMemory.county_name ||
              (workingMemory.active_artifacts && workingMemory.active_artifacts.length > 0)) && (
              <div className="border-b border-border bg-emerald-50/60 px-4 lg:px-8 py-1.5">
                <div className="max-w-4xl mx-auto flex flex-wrap items-center justify-between gap-2 text-[11px] text-emerald-900">
                  <span className="inline-flex items-center gap-1.5 font-medium">
                    <Layers className="h-3.5 w-3.5 text-emerald-700" />
                    Active Session Context:
                    {workingMemory.county_name && (
                      <span className="rounded bg-white px-1.5 py-0.5 border border-emerald-200 font-semibold">
                        {workingMemory.county_name}
                      </span>
                    )}
                    {workingMemory.active_artifacts?.length > 0 && (
                      <span className="rounded bg-white px-1.5 py-0.5 border border-emerald-200 font-mono">
                        {workingMemory.active_artifacts.length} artifact(s)
                      </span>
                    )}
                  </span>
                  <span className="font-mono text-[10px] text-emerald-700">
                    thread:{String(threadId).slice(0, 8)}
                  </span>
                </div>
              </div>
            )}

            {showHistory && (
              <div className="border-b border-border bg-card max-h-64 overflow-y-auto scrollbar-thin">
                <div className="px-4 py-2 flex items-center justify-between border-b border-border">
                  <span className="text-xs font-semibold flex items-center gap-1.5">
                    <MessageSquare className="h-3.5 w-3.5" />
                    Conversation History
                  </span>
                  <button type="button" onClick={() => setShowHistory(false)} className="text-muted-foreground hover:text-foreground">
                    <X className="h-3.5 w-3.5" />
                  </button>
                </div>
                {conversations.length === 0 ? (
                  <p className="px-4 py-6 text-center text-xs text-muted-foreground">No saved conversations</p>
                ) : (
                  conversations.map((conv) => (
                    <button
                      key={conv.id}
                      type="button"
                      onClick={() => handleLoadConversation(conv)}
                      className={`w-full px-4 py-2.5 text-left border-b border-border/50 hover:bg-secondary/30 transition-colors ${
                        conversationId === conv.id ? 'bg-primary/5' : ''
                      }`}
                    >
                      <p className="text-xs font-medium text-foreground truncate">{conv.title}</p>
                      <p className="text-[10px] text-muted-foreground mt-0.5 tabular-nums">
                        {conv.sector} · {new Date(conv.updated_at).toLocaleDateString()}
                      </p>
                    </button>
                  ))
                )}
              </div>
            )}

            {!isOnline && (
              <div className="border-b border-amber-300 bg-amber-50 px-4 py-2 flex items-center justify-between text-xs text-amber-900">
                <span className="flex items-center gap-2 font-medium">
                  <WifiOff className="h-3.5 w-3.5 text-amber-700" />
                  Internet connection offline — session history and sandbox files saved locally.
                </span>
                <span className="text-[11px] font-mono">Auto-reconnecting</span>
              </div>
            )}

            {(sandboxFiles.length > 0 || isParsingFile) && (
              <div className="border-b border-border bg-slate-50/90 px-4 lg:px-8 py-2.5">
                <div className="max-w-4xl mx-auto space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                      <FileSpreadsheet className="h-3.5 w-3.5 text-primary" />
                      Analytical Sandbox ({sandboxFiles.length} file{sandboxFiles.length === 1 ? '' : 's'})
                    </span>
                    {sandboxFiles.length > 0 && (
                      <div className="flex flex-wrap gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleSend('Run descriptive statistics and correlation matrix on the uploaded sandbox file.')}
                          disabled={loading}
                          className="rounded-md border border-border bg-white px-2.5 py-1 text-[11px] text-slate-700 hover:border-primary hover:text-primary transition-colors"
                        >
                          Stats & Correlations
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSend('Run OLS regression analysis on the uploaded sandbox dataset.')}
                          disabled={loading}
                          className="rounded-md border border-border bg-white px-2.5 py-1 text-[11px] text-slate-700 hover:border-primary hover:text-primary transition-colors"
                        >
                          OLS Regression
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSend('Perform spatial analysis (Gini, hotspots, regional breakdown) on the uploaded file.')}
                          disabled={loading}
                          className="rounded-md border border-border bg-white px-2.5 py-1 text-[11px] text-slate-700 hover:border-primary hover:text-primary transition-colors"
                        >
                          Spatial Analysis
                        </button>
                        <button
                          type="button"
                          onClick={() => handleSend('Generate a one-page executive policy brief PDF from the uploaded sandbox file.')}
                          disabled={loading}
                          className="rounded-md border border-primary/30 bg-primary/5 px-2.5 py-1 text-[11px] font-medium text-primary hover:bg-primary/10 transition-colors"
                        >
                          1-Page Policy Brief (PDF)
                        </button>
                      </div>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {sandboxFiles.map((f) => (
                      <div
                        key={f.id}
                        className="inline-flex items-center gap-2 rounded-lg border border-border bg-white px-2.5 py-1 text-xs"
                      >
                        <span className="font-mono text-[10px] uppercase font-semibold text-primary">{f.type}</span>
                        <span className="font-medium text-foreground max-w-[180px] truncate">{f.name}</span>
                        <span className="text-[10px] text-muted-foreground font-mono tabular-nums">
                          {f.rowCount ? `${f.rowCount} rows` : f.pageCount ? `${f.pageCount}p` : `${Math.round((f.size || 0) / 1024)}KB`}
                        </span>
                        <button
                          type="button"
                          onClick={() => removeSandboxFile(f.id)}
                          className="text-muted-foreground hover:text-red-600 transition-colors"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      </div>
                    ))}
                    {isParsingFile && <span className="text-xs text-muted-foreground">Parsing file...</span>}
                  </div>
                </div>
              </div>
            )}

            <div
              className={`flex-1 overflow-y-auto scrollbar-thin px-4 lg:px-8 py-6 transition-colors ${
                isDraggingFile ? 'bg-primary/5 ring-2 ring-inset ring-primary/40' : ''
              }`}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDraggingFile(true);
              }}
              onDragLeave={() => setIsDraggingFile(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDraggingFile(false);
                handleSandboxFiles(e.dataTransfer?.files);
              }}
            >
              <div className="max-w-4xl mx-auto">
                {messages.length === 0 ? (
                  <div className="text-center py-12">
                    <div className="inline-flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 mb-4">
                      <Brain className="h-8 w-8 text-primary" />
                    </div>
                    <h2 className="font-display text-xl font-bold text-foreground">KEDIS Alpha Economist Agent</h2>
                    <p className="mt-2 text-sm text-muted-foreground max-w-md mx-auto">
                      {lang === 'sw'
                        ? 'Uliza maswali kuhusu sera za kiuchumi au pakia faili za Word, PDF, Excel, CSV kwenye Sandbox kwa uchambuzi.'
                        : 'Ask policy questions grounded in verified SPI data and the KIPPRA Public Policy Repository, or attach files for econometric & spatial analysis.'}
                    </p>
                    <div className="mt-3 flex items-center justify-center gap-3 flex-wrap">
                      <span className="text-xs text-muted-foreground">
                        Scope: {selectedFilter?.label}
                      </span>
                      <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-card px-3 py-1.5 text-xs font-medium text-foreground hover:border-primary hover:text-primary transition-colors"
                      >
                        <Paperclip className="h-3.5 w-3.5" />
                        Attach File to Sandbox (PDF, Word, Excel, CSV, TXT)
                      </button>
                    </div>
                    <div className="mt-8 grid sm:grid-cols-2 gap-3 max-w-2xl mx-auto">
                      {(SUGGESTED_QUERIES[lang] || SUGGESTED_QUERIES.en).map((q, i) => (
                        <button
                          key={i}
                          type="button"
                          onClick={() => handleSend(q)}
                          className="text-left rounded-xl border border-border bg-card p-4 text-sm text-foreground/80 hover:border-primary hover:bg-primary/5 transition-all"
                        >
                          <Sparkles className="h-4 w-4 text-primary mb-2" />
                          {q}
                        </button>
                      ))}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {messages.map((msg, i) => (
                      <CopilotMessage
                        key={i}
                        message={msg}
                        onRouteToPS={handleRouteToPS}
                        onClarifySelect={(q, opt) => handleSend(q, null, opt)}
                        onRetry={(q) => handleSend(q)}
                        onHandoffToExplorer={handleHandoffToExplorer}
                      />
                    ))}
                    {loading && liveSteps.length > 0 && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50/80 p-3.5 space-y-2">
                        <div className="flex items-center gap-2 text-xs font-semibold text-amber-900">
                          <Cpu className="h-4 w-4 animate-spin text-amber-600" />
                          <span>KEDIS Alpha Economist Execution Trace</span>
                        </div>
                        {liveSteps.map((st, idx) => (
                          <div key={idx} className="flex items-start gap-2 text-xs font-mono text-amber-900">
                            <span
                              className={`w-2 h-2 rounded-full mt-1.5 shrink-0 ${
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
                    {loading && streamingContent && (
                      <div className="rounded-xl border border-border bg-card px-4 py-3.5">
                        <SovereignMarkdown content={streamingContent} />
                      </div>
                    )}
                    <div ref={messagesEndRef} />
                  </div>
                )}
              </div>
            </div>

            <div className="border-t border-border bg-card px-4 lg:px-8 py-4">
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".pdf,.docx,.xlsx,.xls,.csv,.txt,.md,.json"
                className="hidden"
                onChange={(e) => {
                  handleSandboxFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <div className="max-w-4xl mx-auto flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={isParsingFile}
                  title="Upload Word, PDF, Excel, CSV, or TXT file to Analytical Sandbox"
                  className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-border text-muted-foreground hover:bg-secondary hover:text-primary transition-colors"
                >
                  <Paperclip className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={handleVoice}
                  className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition-colors ${
                    listening ? 'border-primary bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:bg-secondary'
                  }`}
                >
                  <Mic className="h-4 w-4" />
                </button>
                <input
                  type="text"
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleSend()}
                  placeholder={
                    sandboxFiles.length > 0
                      ? 'Ask questions, run regressions/spatial analysis, or export PDF/Word/Excel...'
                      : lang === 'sw'
                      ? 'Uliza swali kuhusu sera...'
                      : 'Ask a policy question, search KIPPRA repository, or generate a report...'
                  }
                  className="flex-1 rounded-xl border border-input bg-background px-4 py-2.5 text-sm outline-none focus:ring-2 focus:ring-primary"
                />
                {loading ? (
                  <button
                    type="button"
                    onClick={handleStop}
                    title="Stop generation"
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-600 text-white hover:bg-red-700 transition-colors"
                  >
                    <Square className="h-4 w-4 fill-current" />
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => handleSend()}
                    disabled={!input.trim()}
                    className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-primary text-primary-foreground disabled:opacity-50 transition-colors"
                  >
                    <Send className="h-4 w-4" />
                  </button>
                )}
              </div>
              {listening && (
                <p className="mt-2 text-xs text-center text-primary">
                  {lang === 'sw' ? 'Inasikiliza...' : 'Listening...'}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      <HITLApprovalDrawer
        isOpen={Boolean(hitlInterrupt)}
        interruptData={hitlInterrupt}
        onApprove={handleHITLApprove}
        onReject={handleHITLReject}
      />
    </TooltipProvider>
  );
}