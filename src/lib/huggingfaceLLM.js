/**
 * ============================================================================
 * KEDIS UltraEconomist — Unified AlphaEconomist RAG & Governance Dispatch Adapter
 * ============================================================================
 */

import { supabase } from './supabaseClient';
import { runUnifiedAgent } from './ai/agentClient';
import { COUNTY_NAMES_BY_CODE } from '../../shared/sovereign/constants.js';
import { loadSovereignReferenceData } from '../../shared/sovereign/retriever.js';
import { resolveCountyFromReference } from '../../shared/sovereign/queryCompiler.js';

const DISPATCH_STORAGE_KEY = 'kedis_route_to_ps_dispatches_v1';

async function sha256Hex(text = '') {
  try {
    if (typeof crypto !== 'undefined' && crypto.subtle) {
      const data = new TextEncoder().encode(String(text));
      const digest = await crypto.subtle.digest('SHA-256', data);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    }
  } catch {
    // ignore subtle error
  }
  return `kedis_${Date.now().toString(16)}`;
}

async function withTimeout(promise, ms, fallback = null) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function runRAG(
  query,
  filter = { type: 'all' },
  lang = 'en',
  messages = [],
  conversationId = null,
  previousContext = null,
  onEvent = null,
  sandboxFiles = [],
  signal = undefined,
  options = {}
) {
  const uiFilters = {};
  if (filter?.type === 'source' && filter?.value) {
    uiFilters.sourceMcdas = [filter.value];
  } else if (filter?.type === 'job' && filter?.value?.source_mcda) {
    uiFilters.sourceMcdas = [filter.value.source_mcda];
  }
  if (filter?.geography) {
    const referenceData = await loadSovereignReferenceData(supabase).catch(() => null);
    const resolvedCounty = resolveCountyFromReference(filter.geography, referenceData);
    if (resolvedCounty?.code) {
      uiFilters.countyCodes = [resolvedCounty.code];
    } else {
      const lowerGeo = String(filter.geography).toLowerCase();
      const matchedEntry = Object.entries(COUNTY_NAMES_BY_CODE).find(
        ([, name]) => name.toLowerCase() === lowerGeo
      );
      if (matchedEntry) {
        uiFilters.countyCodes = [matchedEntry[0]];
      }
    }
  }
  if (Array.isArray(filter?.pillars) && filter.pillars.length > 0) {
    uiFilters.pillars = filter.pillars;
  }

  const historyWithPrev =
    previousContext && messages.length > 0
      ? messages.map((m, i) => (i === messages.length - 1 ? { ...m, plan: m.plan || previousContext } : m))
      : messages;

  const opts = options && typeof options === 'object' ? options : {};
  const requestedThreadId = opts.threadId || opts.thread_id || null;
  const requestedWorkingMemory = opts.workingMemory || opts.working_memory || null;
  const requestedGraph =
    opts.conversationGraph ||
    opts.conversation_graph ||
    requestedWorkingMemory?.conversationGraph ||
    requestedWorkingMemory?.conversation_graph ||
    null;
  const requestedClarificationReply = opts.clarificationReply || opts.clarification_reply || null;
  const requestedArtifacts = opts.activeArtifacts || opts.active_artifacts || requestedWorkingMemory?.active_artifacts || null;
  const requestedCitations = opts.citations || requestedWorkingMemory?.citations || null;

  const result = await runUnifiedAgent({
    query,
    history: historyWithPrev,
    surface: 'alpha_economist',
    uiFilters,
    language: lang,
    threadId: requestedThreadId,
    workingMemory: requestedWorkingMemory,
    conversationGraph: requestedGraph,
    clarificationReply: requestedClarificationReply,
    activeArtifacts: requestedArtifacts,
    citations: requestedCitations,
    sandboxFiles,
    signal,
    onEvent: onEvent || (() => {}),
  });

  if (conversationId && result?.answer) {
    void saveStructuredTurn(conversationId, {
      query,
      classification: result.plan,
      answer: result.answer,
      spiCitations: result.citations || [],
      retrievedIndicatorIds: (result.retrieved_indicators || []).map((r) => r.id).filter(Boolean),
      analytics: {
        results: result.analytics,
        probability: result.probability_score,
      },
    }).catch(() => {});
  }

  const resolvedWorkingMemory = result.workingMemory || result.working_memory || requestedWorkingMemory || null;
  const resolvedGraph =
    result.conversationGraph ||
    result.conversation_graph ||
    resolvedWorkingMemory?.conversationGraph ||
    requestedGraph ||
    null;
  const resolvedArtifacts =
    result.activeArtifacts ||
    result.active_artifacts ||
    resolvedWorkingMemory?.active_artifacts ||
    requestedArtifacts ||
    [];

  return {
    ...result,
    threadId: result.threadId || result.thread_id || requestedThreadId || null,
    workingMemory: resolvedWorkingMemory ? { ...resolvedWorkingMemory, conversationGraph: resolvedGraph } : { conversationGraph: resolvedGraph },
    conversationGraph: resolvedGraph,
    transitionType: result.transitionType || result.plan?.transitionType || null,
    activeArtifacts: resolvedArtifacts,
    answer: result.answer,
    chart: result.chart || null,
    spi_citations: result.spi_citations || result.citations || [],
    citations: result.citations || result.spi_citations || [],
    probability_score: result.probability_score ?? null,
    context_count: (result.retrieved_indicators || result.data || []).length,
    retrieved_indicators: result.retrieved_indicators || result.data || [],
    classification: result.plan,
    plan: result.plan,
    analytics: result.analytics || [],
    confidence: result.confidence ?? null,
    showGroundingBadge: result.showGroundingBadge ?? (result.confidence !== null && result.confidence !== undefined),
    routeTaken: result.routeTaken || result.plan?.routeTaken || null,
    traceLabel: result.traceLabel || result.plan?.traceLabel || null,
    caveatBox: result.caveatBox || result.staleYearCaveat || null,
    policyChunks: result.policyChunks || [],
    pendingApproval: result.pendingApproval || null,
    actionHash: result.actionHash || result.pendingApproval?.actionHash || null,
    handoffAction: result.handoffAction || null,
    requiresOutOfScopeGuidance: Boolean(result.requiresOutOfScopeGuidance),
    guidanceLinks: Array.isArray(result.guidanceLinks) ? result.guidanceLinks : [],
    groundingScore: result.groundingScore ?? null,
    missing_entities: result.missing_entities || [],
    artifactRequest: result.artifactRequest || null,
    sandboxAnalysis: result.sandboxAnalysis || null,
  };
}

export async function saveStructuredTurn(conversationId, turnData) {
  const { query, classification, answer, spiCitations, retrievedIndicatorIds, analytics } = turnData;
  if (!conversationId) return;

  const res = await withTimeout(
    supabase
      .from('copilot_conversations')
      .select('messages')
      .eq('id', conversationId)
      .single(),
    3000,
    { data: null, error: new Error('timeout') }
  );
  const { data: conv, error } = res || {};
  if (error || !conv) return;

  const messages = conv.messages || [];
  const newMessages = [
    ...messages,
    {
      role: 'user',
      content: query,
      entities: classification?.topicConcepts || [],
      intent: classification?.intent || 'point_value',
    },
    {
      role: 'assistant',
      content: answer,
      spi_citations: spiCitations || [],
      probability_score: analytics?.probability || null,
    },
  ];

  const structuredContext = {
    last_intent: classification?.intent || 'point_value',
    last_entities: classification?.topicConcepts || [],
    last_geography: classification?.geography || { level: 'National', countyName: 'Kenya' },
    last_time_range: classification?.timeScope || { start: null, end: null },
  };

  await withTimeout(
    supabase
      .from('copilot_conversations')
      .update({
        messages: newMessages,
        structured_context: structuredContext,
        retrieved_indicator_ids: retrievedIndicatorIds || [],
        analysis: analytics || {},
        updated_at: new Date().toISOString(),
      })
      .eq('id', conversationId),
    3000,
    null
  );
}

export async function saveConversation(conversationId, messages, title, language, sector) {
  const user = await withTimeout(supabase.auth.getUser(), 2500, { data: { user: null } });
  const userId = user?.data?.user?.id || null;
  const payload = {
    title: title || 'New Conversation',
    messages: messages || [],
    language: language || 'en',
    sector: sector || 'General',
    updated_at: new Date().toISOString(),
  };

  if (conversationId) {
    const res = await withTimeout(
      supabase
        .from('copilot_conversations')
        .update(payload)
        .eq('id', conversationId),
      3000,
      { error: new Error('Conversation update timed out') }
    );
    if (res?.error) throw res.error;
    return { id: conversationId };
  }

  const res = await withTimeout(
    supabase
      .from('copilot_conversations')
      .insert({ ...payload, ...(userId ? { created_by: userId } : {}) })
      .select('id')
      .single(),
    3000,
    { data: null, error: new Error('Conversation insert timed out') }
  );
  if (res?.error || !res?.data?.id) throw res?.error || new Error('Failed to create conversation');
  return { id: res.data.id };
}

export async function loadConversations(limit = 15) {
  const { data, error } = await supabase
    .from('copilot_conversations')
    .select('id, title, sector, updated_at, structured_context, retrieved_indicator_ids, analysis')
    .order('updated_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

export async function getConversation(conversationId) {
  const { data, error } = await supabase
    .from('copilot_conversations')
    .select('*')
    .eq('id', conversationId)
    .single();
  if (error) throw error;
  return data;
}

export async function routeToPS(payload = {}) {
  const summaryText = payload.summaryMarkdown || payload.content || payload.summary_markdown || '';
  const title = payload.title || 'KEDIS Executive Policy Dispatch';
  const citations = payload.citations || payload.spi_citations || [];
  const actionHash =
    payload.actionHash ||
    payload.action_hash ||
    (await sha256Hex(`${payload.surface || 'alpha_economist'}|${title}|${summaryText.slice(0, 500)}|${citations.join(',')}`));

  const record = {
    surface: payload.surface || 'alpha_economist',
    thread_id: payload.threadId || payload.thread_id || null,
    title: String(title).slice(0, 240),
    summary_markdown: String(summaryText).slice(0, 25000),
    citations: Array.isArray(citations) ? citations.slice(0, 30) : [],
    target_recipient: payload.targetRecipient || 'Principal Secretary — Economic Planning',
    action_hash: actionHash,
    hitl_approved: Boolean(payload.hitlApproved ?? true),
    reviewer_note: payload.reviewerNote || null,
    status: 'dispatched',
    created_at: new Date().toISOString(),
  };

  let persistedRemote = false;
  let remoteRow = null;
  try {
    const { data, error } = await supabase
      .from('route_to_ps_dispatches')
      .insert({
        surface: record.surface,
        thread_id: record.thread_id,
        title: record.title,
        summary_markdown: record.summary_markdown,
        citations: record.citations,
        target_recipient: record.target_recipient,
        action_hash: record.action_hash,
        hitl_approved: record.hitl_approved,
        reviewer_note: record.reviewer_note,
        status: record.status,
      })
      .select('id, created_at, status, action_hash')
      .single();
    if (!error && data) {
      persistedRemote = true;
      remoteRow = data;
    }
  } catch {
    // Graceful localStorage fallback when Migration 006 hasn't been executed on remote Supabase yet
  }

  const localEntry = {
    ...record,
    id: remoteRow?.id || `dispatch_${Date.now().toString(36)}`,
    persistedRemote,
  };

  try {
    const existing = JSON.parse(localStorage.getItem(DISPATCH_STORAGE_KEY) || '[]');
    const next = [localEntry, ...(Array.isArray(existing) ? existing : [])].slice(0, 50);
    localStorage.setItem(DISPATCH_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // ignore storage quota
  }

  return {
    success: true,
    persistedRemote,
    dispatch: localEntry,
  };
}
