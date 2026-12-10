import { useState, useEffect, useCallback } from 'react';
import {
  searchExplorer,
  getDomainTree,
  getAllFilterOptions,
} from '@/lib/explorerAPI';
import { classifyQuery } from '@/lib/ai/classifier';
import {
  loadConversations as fetchSavedConversations,
  saveStructuredTurn as persistStructuredTurn,
} from '@/lib/huggingfaceLLM';

export function createExplorerThreadId() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `exp_thr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function emptyExplorerWorkingMemory() {
  return {
    county_name: null,
    entity_level: null,
    dataset_scope: null,
    active_indicator_ids: [],
    active_artifacts: [],
    citations: [],
    conversationGraph: null,
    conversation_graph: null,
  };
}

export function mergeExplorerWorkingMemory(prev = {}, incoming = {}) {
  const base = { ...emptyExplorerWorkingMemory(), ...(prev || {}) };
  const next = incoming || {};
  const mergedIndicators = Array.from(
    new Set([
      ...(Array.isArray(base.active_indicator_ids) ? base.active_indicator_ids : []),
      ...(Array.isArray(next.active_indicator_ids) ? next.active_indicator_ids : []),
    ])
  ).slice(0, 25);
  const mergedArtifacts = Array.from(
    new Set([
      ...(Array.isArray(base.active_artifacts) ? base.active_artifacts : []),
      ...(Array.isArray(next.active_artifacts) ? next.active_artifacts : []),
    ])
  ).slice(0, 15);
  const mergedCitations = [
    ...(Array.isArray(next.citations) && next.citations.length > 0
      ? next.citations
      : Array.isArray(base.citations)
      ? base.citations
      : []),
  ].slice(0, 25);
  const mergedGraph = next.conversationGraph || next.conversation_graph || base.conversationGraph || base.conversation_graph || null;

  return {
    county_name: next.county_name || next.countyName || base.county_name || null,
    entity_level: next.entity_level || next.entityLevel || base.entity_level || null,
    dataset_scope: next.dataset_scope || next.datasetScope || base.dataset_scope || null,
    active_indicator_ids: mergedIndicators,
    active_artifacts: mergedArtifacts,
    citations: mergedCitations,
    conversationGraph: mergedGraph,
    conversation_graph: mergedGraph,
  };
}

export function useExplorerData() {
  const [results, setResults] = useState([]);
  const [totalCount, setTotalCount] = useState(0);
  const [levelCounts, setLevelCounts] = useState(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState(null);
  const [domainTree, setDomainTree] = useState([]);
  const [filterOptions, setFilterOptions] = useState({
    domains: [],
    years: [],
    sources: [],
    pillars: [],
    counties: [],
  });

  const [filters, setFilters] = useState({
    query: '',
    domainIds: [],
    subdomainIds: [],
    pillars: [],
    countyCodes: [],
    sourceMcdas: [],
    yearStart: null,
    yearEnd: null,
    entityLevels: [],
    sortBy: 'relevance',
    sortOrder: 'desc',
    limit: 20,
    offset: 0,
  });

  // AI & Structured Context State
  const [lastClassification, setLastClassification] = useState(null);
  const [conversationId, setConversationId] = useState(null);
  const [conversations, setConversations] = useState([]);
  const [aiConfidence, setAiConfidence] = useState(null);
  const [missingEntities, setMissingEntities] = useState([]);
  const [detectedGeography, setDetectedGeography] = useState(null);
  const [detectedIntent, setDetectedIntent] = useState(null);
  const [citations, setCitations] = useState([]);
  const [threadId, setThreadId] = useState(() => createExplorerThreadId());
  const [workingMemory, setWorkingMemory] = useState(() => emptyExplorerWorkingMemory());
  const [activeArtifacts, setActiveArtifacts] = useState([]);
  const [guidanceLinks, setGuidanceLinks] = useState([]);
  const [requiresOutOfScopeGuidance, setRequiresOutOfScopeGuidance] = useState(false);

  const loadConversationsList = useCallback(async () => {
    try {
      const list = await fetchSavedConversations(15);
      setConversations(list || []);
      return list || [];
    } catch {
      return [];
    }
  }, []);

  const loadInitialData = useCallback(async () => {
    try {
      setIsLoading(true);
      const [tree, options] = await Promise.all([
        getDomainTree(),
        getAllFilterOptions(),
      ]);
      setDomainTree(tree || []);
      setFilterOptions(options || { domains: [], years: [], sources: [], pillars: [], counties: [] });
    } catch (err) {
      setError(err.message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadInitialData();
    loadConversationsList();
  }, [loadInitialData, loadConversationsList]);

  const search = useCallback(async (searchFilters = {}) => {
    const mergedFilters = { ...filters, ...searchFilters };
    setFilters(mergedFilters);
    setIsLoading(true);
    setError(null);

    try {
      const response = await searchExplorer({
        query: mergedFilters.query,
        domainIds: mergedFilters.domainIds,
        subdomainIds: mergedFilters.subdomainIds,
        pillars: mergedFilters.pillars,
        countyCodes: mergedFilters.countyCodes,
        sourceMcdas: mergedFilters.sourceMcdas,
        yearStart: mergedFilters.yearStart,
        yearEnd: mergedFilters.yearEnd,
        entityLevels: mergedFilters.entityLevels,
        sortBy: mergedFilters.sortBy,
        sortOrder: mergedFilters.sortOrder,
        limit: mergedFilters.limit,
        offset: mergedFilters.offset,
      });

      const data = response?.data || [];
      const count = response?.totalCount ?? response?.total ?? data.length;

      setResults(data);
      setTotalCount(count);
      setLevelCounts(response?.levelCounts || null);
    } catch (err) {
      setError(err.message);
      setResults([]);
      setTotalCount(0);
      setLevelCounts(null);
    } finally {
      setIsLoading(false);
    }
  }, [filters]);

  const updateFilter = useCallback((key, value) => {
    setFilters((prev) => ({
      ...prev,
      [key]: value,
      offset: 0,
    }));
  }, []);

  const updateFilters = useCallback((newFilters) => {
    setFilters((prev) => ({
      ...prev,
      ...newFilters,
      offset: 0,
    }));
  }, []);

  const resetWorkingMemory = useCallback((resetThread = false) => {
    setWorkingMemory(emptyExplorerWorkingMemory());
    setActiveArtifacts([]);
    setGuidanceLinks([]);
    setRequiresOutOfScopeGuidance(false);
    if (resetThread) {
      setThreadId(createExplorerThreadId());
    }
  }, []);

  const mergeAndSetWorkingMemory = useCallback((incoming) => {
    setWorkingMemory((prev) => {
      const merged = mergeExplorerWorkingMemory(prev, incoming);
      setActiveArtifacts(merged.active_artifacts || []);
      if (Array.isArray(merged.citations) && merged.citations.length > 0) {
        setCitations(merged.citations);
      }
      if (merged.county_name) {
        setDetectedGeography({
          type: merged.entity_level || 'County',
          name: merged.county_name,
          code: null,
        });
      }
      return merged;
    });
  }, []);

  const clearFilters = useCallback(() => {
    setFilters({
      query: '',
      domainIds: [],
      subdomainIds: [],
      pillars: [],
      countyCodes: [],
      sourceMcdas: [],
      yearStart: null,
      yearEnd: null,
      entityLevels: [],
      sortBy: 'relevance',
      sortOrder: 'desc',
      limit: 20,
      offset: 0,
    });
    setAiConfidence(null);
    setDetectedGeography(null);
    setDetectedIntent(null);
    setMissingEntities([]);
    setCitations([]);
    resetWorkingMemory(false);
  }, [resetWorkingMemory]);

  const goToPage = useCallback((page) => {
    const offset = (page - 1) * filters.limit;
    setFilters((prev) => ({ ...prev, offset }));
  }, [filters.limit]);

  const setPageSize = useCallback((size) => {
    setFilters((prev) => ({
      ...prev,
      limit: size,
      offset: 0,
    }));
  }, []);

  const getConfidenceColor = useCallback((confidenceValue = 0) => {
    if (confidenceValue >= 0.7) return 'bg-emerald-500/10 text-emerald-700 border-emerald-500/20';
    if (confidenceValue >= 0.4) return 'bg-amber-500/10 text-amber-700 border-amber-500/20';
    return 'bg-red-500/10 text-red-700 border-red-500/20';
  }, []);

  const getConfidenceLabel = useCallback((confidenceValue = 0) => {
    if (confidenceValue >= 0.7) return 'High';
    if (confidenceValue >= 0.4) return 'Medium';
    return 'Low';
  }, []);

  const classifyUserQuery = useCallback(async (query, history = []) => {
    if (!query) return null;

    const classification = await classifyQuery(query, history, filters);

    setAiConfidence(classification.confidence);
    setDetectedIntent(classification.intent);
    setDetectedGeography(
      classification.geography_name
        ? { type: classification.geography, name: classification.geography_name, code: classification.geography_code }
        : null
    );
    setLastClassification(classification);

    return classification;
  }, [filters]);

  const syncAgentPayload = useCallback((payload) => {
    if (!payload) return;
    if (payload.threadId || payload.thread_id) {
      setThreadId(payload.threadId || payload.thread_id);
    }
    if (payload.showGroundingBadge === false) {
      setAiConfidence(null);
    } else if (payload.confidence !== undefined) {
      setAiConfidence(payload.confidence);
    }
    if (payload.plan?.intent) setDetectedIntent(payload.plan.intent);
    if (payload.plan?.geography) {
      setDetectedGeography({
        type: payload.plan.geography.level,
        name: payload.plan.geography.countyName,
        code: payload.plan.geography.countyCode,
      });
    }
    const nextCitations = Array.isArray(payload.citations) ? payload.citations : [];
    if (nextCitations.length > 0) {
      setCitations(nextCitations);
    }
    if (Array.isArray(payload.missing_entities)) {
      setMissingEntities(payload.missing_entities);
    }
    setRequiresOutOfScopeGuidance(Boolean(payload.requiresOutOfScopeGuidance));
    if (Array.isArray(payload.guidanceLinks)) {
      setGuidanceLinks(payload.guidanceLinks);
    }

    const incomingWM = payload.workingMemory || payload.working_memory || {};
    const incomingGraph = payload.conversationGraph || payload.conversation_graph || incomingWM.conversationGraph || incomingWM.conversation_graph || null;
    const incomingArtifacts = Array.isArray(payload.activeArtifacts || payload.active_artifacts)
      ? payload.activeArtifacts || payload.active_artifacts
      : [];
    const indicatorIds = Array.isArray(payload.data)
      ? payload.data.map((d) => d.indicator_id || d.id).filter(Boolean)
      : [];

    setWorkingMemory((prev) => {
      const merged = mergeExplorerWorkingMemory(prev, {
        ...incomingWM,
        county_name:
          incomingWM.county_name ||
          payload.plan?.geography?.countyName ||
          null,
        entity_level:
          incomingWM.entity_level ||
          payload.plan?.geography?.level ||
          null,
        dataset_scope:
          incomingWM.dataset_scope ||
          payload.plan?.geography?.datasetScope ||
          null,
        conversationGraph: incomingGraph,
        conversation_graph: incomingGraph,
        active_indicator_ids: indicatorIds,
        active_artifacts: incomingArtifacts,
        citations: nextCitations,
      });
      setActiveArtifacts(merged.active_artifacts || []);
      return merged;
    });

    if (Array.isArray(payload.data) && payload.data.length > 0 && payload.data[0]?.value !== undefined) {
      setResults(payload.data);
      setTotalCount(payload.data.length);
    }
  }, []);

  const saveStructuredTurn = useCallback(async (turnData) => {
    const activeConvId = turnData?.conversationId || conversationId;
    if (!activeConvId) return false;
    try {
      await persistStructuredTurn(activeConvId, turnData);
      return true;
    } catch {
      return false;
    }
  }, [conversationId]);

  return {
    results,
    totalCount,
    levelCounts,
    isLoading,
    error,
    domainTree,
    filterOptions,
    filters,
    setFilters,
    search,
    updateFilter,
    updateFilters,
    clearFilters,
    goToPage,
    setPageSize,
    lastClassification,
    setLastClassification,
    conversationId,
    setConversationId,
    conversations,
    loadConversationsList,
    saveStructuredTurn,
    syncAgentPayload,
    threadId,
    setThreadId,
    workingMemory,
    setWorkingMemory,
    mergeAndSetWorkingMemory,
    resetWorkingMemory,
    activeArtifacts,
    guidanceLinks,
    requiresOutOfScopeGuidance,
    isAIActive: true,
    aiConfidence,
    missingEntities,
    detectedGeography,
    detectedIntent,
    citations,
    classifyUserQuery,
    getConfidenceColor,
    getConfidenceLabel,
  };
}
