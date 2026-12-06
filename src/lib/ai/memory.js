/**
 * ============================================================================
 * Conversation Memory – History & Context Management (/src/lib/ai/memory.js)
 * ============================================================================
 */

import { supabase } from '@/lib/supabaseClient';
import {
  COUNTY_MAP,
  COUNTY_NAMES_BY_CODE,
  CONCEPT_SYNONYMS,
} from '../../../shared/sovereign/constants.js';
import {
  createConversationGraph,
  normalizeConversationGraph,
  getActiveNode,
  getBranchNodes,
  listBranches,
  appendTurnNode,
  pauseForClarification,
  resolvePendingClarification,
  classifyTurnTransition,
  recallBranch,
  TRANSITION_TYPES,
} from '../../../shared/agent/conversationState.js';

export {
  createConversationGraph,
  normalizeConversationGraph,
  getActiveNode,
  getBranchNodes,
  listBranches,
  appendTurnNode,
  pauseForClarification,
  resolvePendingClarification,
  classifyTurnTransition,
  recallBranch,
  TRANSITION_TYPES,
};

/**
 * Save conversation to Supabase
 */
export async function saveConversation(conversationId, messages, title, language, sector) {
  const user = await supabase.auth.getUser();
  const userId = user.data.user?.id;

  const payload = {
    title: title || 'New Conversation',
    messages: messages,
    language: language || 'en',
    sector: sector || 'General',
    updated_at: new Date().toISOString(),
  };

  if (conversationId) {
    const { error } = await supabase
      .from('copilot_conversations')
      .update(payload)
      .eq('id', conversationId)
      .select('id')
      .single();
    if (error) throw error;
    return { id: conversationId };
  } else {
    const { data, error } = await supabase
      .from('copilot_conversations')
      .insert({ ...payload, created_by: userId })
      .select('id')
      .single();
    if (error) throw error;
    return { id: data.id };
  }
}

/**
 * Load conversation history
 */
export async function loadConversations(limit = 20) {
  const { data, error } = await supabase
    .from('copilot_conversations')
    .select('id, title, messages, language, sector, updated_at, created_at')
    .order('updated_at', { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data || [];
}

/**
 * Load a single conversation with full history
 */
export async function loadConversation(conversationId) {
  const { data, error } = await supabase
    .from('copilot_conversations')
    .select('*')
    .eq('id', conversationId)
    .single();
  if (error) throw error;
  return data;
}

/**
 * Delete a conversation
 */
export async function deleteConversation(conversationId) {
  const { error } = await supabase
    .from('copilot_conversations')
    .delete()
    .eq('id', conversationId);
  if (error) throw error;
  return true;
}

/**
 * Build context from conversation history
 */
export function buildConversationContext(messages = [], maxTurns = 5) {
  if (!Array.isArray(messages) || messages.length === 0) return '';

  const recent = messages.slice(-maxTurns * 2);
  return recent
    .map((m) => {
      const role = m.role === 'user' ? 'User' : 'Assistant';
      return `${role}: ${String(m.content || '').trim()}`;
    })
    .join('\n');
}

/**
 * Extract key entities across all 47 Kenyan counties, 1960–2030 years,
 * canonical economic concepts, and KEDIS-SPI citations from conversation history.
 */
export function extractContextEntities(messages = []) {
  const entities = {
    indicators: [],
    counties: [],
    countyCodes: [],
    years: [],
    domains: [],
    spis: [],
  };

  if (!Array.isArray(messages) || messages.length === 0) {
    return entities;
  }

  const recent = messages.slice(-10);
  const text = recent.map((m) => String(m.content || '')).join(' ');
  const lowerText = text.toLowerCase();

  // Extract years across National (1960–2030) and County (2013–2030) horizons
  const yearMatches = text.match(/\b(19[6-9]\d|20[0-3]\d)\b/g);
  if (yearMatches) {
    entities.years = [...new Set(yearMatches.map(Number))].sort((a, b) => a - b);
  }

  // Extract any of the 47 Kenyan counties
  const matchedCodes = new Set();
  for (const [alias, code] of Object.entries(COUNTY_MAP)) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(lowerText)) {
      matchedCodes.add(code);
    }
  }
  entities.countyCodes = [...matchedCodes];
  entities.counties = entities.countyCodes.map((code) => COUNTY_NAMES_BY_CODE[code]).filter(Boolean);

  // Extract canonical indicator concepts & domains
  const matchedIndicators = new Set();
  const matchedDomains = new Set();
  for (const [domain, terms] of Object.entries(CONCEPT_SYNONYMS)) {
    for (const term of terms) {
      const escaped = term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const regex = new RegExp(`\\b${escaped}\\b`, 'i');
      if (regex.test(lowerText)) {
        matchedIndicators.add(term);
        matchedDomains.add(domain);
      }
    }
  }
  entities.indicators = [...matchedIndicators];
  entities.domains = [...matchedDomains];

  // Extract surfaced KEDIS-SPI citations
  const spiMatches = text.match(/KEDIS-SPI-[A-Z0-9-]+/g);
  if (spiMatches) {
    entities.spis = [...new Set(spiMatches)];
  }

  return entities;
}

/**
 * Build structured working memory object for Sovereign Agent & Epistemic Planner
 */
export function buildWorkingMemorySnapshot(messages = [], priorMemory = {}, threadId = null) {
  const entities = extractContextEntities(messages);
  const graph = normalizeConversationGraph(
    priorMemory?.conversationGraph,
    messages,
    priorMemory,
    threadId || priorMemory?.threadId || null
  );
  const activeNode = getActiveNode(graph);

  const latestCounty =
    activeNode?.countyName ||
    (entities.counties.length > 0
      ? entities.counties[entities.counties.length - 1]
      : priorMemory.activeCounty || priorMemory.county_name || null);

  return {
    ...priorMemory,
    county_name: latestCounty,
    activeCounty: latestCounty,
    resolvedEntityLevel: activeNode?.datasetScope === 'national'
      ? 'National'
      : latestCounty
        ? 'County'
        : priorMemory.resolvedEntityLevel || 'National',
    active_indicator_ids:
      activeNode?.indicatorIds?.length > 0
        ? activeNode.indicatorIds
        : priorMemory.active_indicator_ids || [],
    active_indicator_names:
      activeNode?.indicatorNames?.length > 0
        ? activeNode.indicatorNames
        : priorMemory.active_indicator_names || [],
    surfacedIndicators:
      entities.indicators.length > 0
        ? entities.indicators.slice(0, 12)
        : priorMemory.surfacedIndicators || [],
    lastCitations:
      entities.spis.length > 0
        ? entities.spis.slice(0, 20)
        : priorMemory.lastCitations || [],
    conversationGraph: graph,
  };
}