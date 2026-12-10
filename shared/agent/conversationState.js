/**
 * @fileoverview First-class Conversation Tree / DAG (`ConversationGraph`) for KEDIS Alpha Economist Agents.
 * Tracks active turn nodes, parent-child drill-down chains, topic branches, branch recall,
 * cross-branch comparisons, and clarification pause/resume lifecycles.
 *
 * Pure ES module safe for Node.js, Vite browser bundles, and Vercel Edge/Serverless runtimes.
 */

const MAX_NODES = 60;

export const TRANSITION_TYPES = Object.freeze({
  NEW_ROOT: 'NEW_ROOT',
  CONTINUE_NODE: 'CONTINUE_NODE',
  REFINE_NODE: 'REFINE_NODE',
  BRANCH_NEW_TOPIC: 'BRANCH_NEW_TOPIC',
  RECALL_BRANCH: 'RECALL_BRANCH',
  COMPARE_BRANCHES: 'COMPARE_BRANCHES',
  CLARIFY_INTENT: 'CLARIFY_INTENT',
  CLARIFY_RESUME: 'CLARIFY_RESUME',
});

export const NODE_STATUS = Object.freeze({
  COMPLETED: 'completed',
  PAUSED_FOR_CLARIFICATION: 'paused_for_clarification',
  NO_MATCH: 'no_match',
  ERROR: 'error',
});

const KENYA_COUNTY_ALIASES = Object.freeze([
  ['mombasa', 'Mombasa'],
  ['kwale', 'Kwale'],
  ['kilifi', 'Kilifi'],
  ['tana river', 'Tana River'],
  ['lamu', 'Lamu'],
  ['taita taveta', 'Taita/Taveta'],
  ['taita/taveta', 'Taita/Taveta'],
  ['taita-taveta', 'Taita/Taveta'],
  ['taita', 'Taita/Taveta'],
  ['taveta', 'Taita/Taveta'],
  ['garissa', 'Garissa'],
  ['wajir', 'Wajir'],
  ['mandera', 'Mandera'],
  ['marsabit', 'Marsabit'],
  ['isiolo', 'Isiolo'],
  ['meru', 'Meru'],
  ['tharaka nithi', 'Tharaka-Nithi'],
  ['tharaka-nithi', 'Tharaka-Nithi'],
  ['embu', 'Embu'],
  ['kitui', 'Kitui'],
  ['machakos', 'Machakos'],
  ['makueni', 'Makueni'],
  ['nyandarua', 'Nyandarua'],
  ['nyeri', 'Nyeri'],
  ['kirinyaga', 'Kirinyaga'],
  ["murang'a", "Murang'a"],
  ['muranga', "Murang'a"],
  ['kiambu', 'Kiambu'],
  ['turkana', 'Turkana'],
  ['west pokot', 'West Pokot'],
  ['samburu', 'Samburu'],
  ['trans nzoia', 'Trans Nzoia'],
  ['uasin gishu', 'Uasin Gishu'],
  ['elgeyo marakwet', 'Elgeyo/Marakwet'],
  ['elgeyo/marakwet', 'Elgeyo/Marakwet'],
  ['nandi', 'Nandi'],
  ['baringo', 'Baringo'],
  ['laikipia', 'Laikipia'],
  ['nakuru', 'Nakuru'],
  ['narok', 'Narok'],
  ['kajiado', 'Kajiado'],
  ['kericho', 'Kericho'],
  ['bomet', 'Bomet'],
  ['kakamega', 'Kakamega'],
  ['vihiga', 'Vihiga'],
  ['bungoma', 'Bungoma'],
  ['busia', 'Busia'],
  ['siaya', 'Siaya'],
  ['kisumu', 'Kisumu'],
  ['homa bay', 'Homa Bay'],
  ['migori', 'Migori'],
  ['kisii', 'Kisii'],
  ['nyamira', 'Nyamira'],
  ['nairobi', 'Nairobi'],
]);

function safeString(val) {
  if (val === null || val === undefined) return '';
  if (typeof val === 'string') return val.trim();
  if (typeof val === 'number' || typeof val === 'boolean') return String(val);
  if (typeof val === 'object') {
    if (typeof val.countyName === 'string') return val.countyName.trim();
    if (typeof val.name === 'string') return val.name.trim();
    if (typeof val.label === 'string') return val.label.trim();
  }
  return '';
}

function uniqueStrings(arr = []) {
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const str = safeString(item);
    if (!str) continue;
    const key = str.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(str);
    }
  }
  return out;
}

function makeNodeId(prefix = 'turn') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
}

export function extractCountiesFromText(text = '') {
  const lower = safeString(text).toLowerCase();
  if (!lower) return [];
  const found = [];
  for (const [alias, canonical] of KENYA_COUNTY_ALIASES) {
    const escaped = alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(lower)) {
      found.push(canonical);
    }
  }
  return uniqueStrings(found);
}

export function createConversationGraph(threadId = null, initialWorkingMemory = {}) {
  return {
    version: 2,
    threadId: threadId || null,
    activeNodeId: null,
    rootNodeIds: [],
    nodes: {},
    pendingClarification: null,
    workingMemoryMirror: {
      county_name: safeString(initialWorkingMemory?.county_name) || null,
      sector: safeString(initialWorkingMemory?.sector) || null,
      active_indicator_ids: uniqueStrings(initialWorkingMemory?.active_indicator_ids || []),
      active_indicator_names: uniqueStrings(initialWorkingMemory?.active_indicator_names || []),
      active_years: Array.isArray(initialWorkingMemory?.active_years)
        ? initialWorkingMemory.active_years.filter((y) => Number.isFinite(Number(y))).map(Number)
        : [],
    },
    updatedAt: new Date().toISOString(),
  };
}

function sanitizeNode(rawNode) {
  if (!rawNode || typeof rawNode !== 'object') return null;
  const id = safeString(rawNode.id) || makeNodeId('turn');
  const countyNames = uniqueStrings([
    ...(Array.isArray(rawNode.countyNames) ? rawNode.countyNames : []),
    safeString(rawNode.countyName),
  ]);
  return {
    id,
    parentId: safeString(rawNode.parentId) || null,
    branchId: safeString(rawNode.branchId) || id,
    userQuery: safeString(rawNode.userQuery),
    rewrittenQuery: safeString(rawNode.rewrittenQuery || rawNode.userQuery),
    transitionType: safeString(rawNode.transitionType) || TRANSITION_TYPES.NEW_ROOT,
    mode: safeString(rawNode.mode) || 'DATA_LOOKUP',
    intent: safeString(rawNode.intent) || null,
    routeTaken: safeString(rawNode.routeTaken) || null,
    status: safeString(rawNode.status) || NODE_STATUS.COMPLETED,
    datasetScope: safeString(rawNode.datasetScope) || null,
    countyNames,
    countyName: countyNames[0] || safeString(rawNode.countyName) || null,
    sector: safeString(rawNode.sector) || null,
    indicatorIds: uniqueStrings(rawNode.indicatorIds || []),
    indicatorNames: uniqueStrings(rawNode.indicatorNames || []),
    years: Array.isArray(rawNode.years)
      ? Array.from(new Set(rawNode.years.map(Number).filter((y) => y >= 1960 && y <= 2035))).sort((a, b) => a - b)
      : [],
    tierBreakdown:
      rawNode.tierBreakdown && typeof rawNode.tierBreakdown === 'object' ? { ...rawNode.tierBreakdown } : null,
    artifactRefs: uniqueStrings(rawNode.artifactRefs || []),
    allowedComputations: uniqueStrings(rawNode.allowedComputations || []),
    summary: safeString(rawNode.summary).slice(0, 500),
    createdAt: rawNode.createdAt || new Date().toISOString(),
  };
}

/**
 * Normalizes any graph payload (or reconstructs a baseline graph from history/workingMemory)
 * into a clean, bounded `ConversationGraph`.
 */
export function normalizeConversationGraph(input, fallbackHistory = [], workingMemory = {}, threadId = null) {
  let graph;
  if (input && typeof input === 'object' && input.nodes && typeof input.nodes === 'object') {
    graph = createConversationGraph(input.threadId || threadId, workingMemory);
    graph.activeNodeId = safeString(input.activeNodeId) || null;
    graph.rootNodeIds = uniqueStrings(input.rootNodeIds || []);
    graph.pendingClarification =
      input.pendingClarification && typeof input.pendingClarification === 'object'
        ? { ...input.pendingClarification }
        : null;
    for (const [key, val] of Object.entries(input.nodes)) {
      const clean = sanitizeNode({ ...val, id: val?.id || key });
      if (clean) graph.nodes[clean.id] = clean;
    }
    const activeCand = graph.activeNodeId ? graph.nodes[graph.activeNodeId] : null;
    if (!activeCand || activeCand.status === NODE_STATUS.NO_MATCH || activeCand.status === NODE_STATUS.ERROR) {
      const completedIds = Object.values(graph.nodes)
        .filter((n) => n.status === NODE_STATUS.COMPLETED || n.status === NODE_STATUS.PAUSED_FOR_CLARIFICATION)
        .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime())
        .map((n) => n.id);
      graph.activeNodeId = completedIds.length ? completedIds[completedIds.length - 1] : null;
    }
  } else {
    graph = createConversationGraph(threadId, workingMemory);
  }

  // Bootstrap from message history if graph has no nodes yet
  if (Object.keys(graph.nodes).length === 0 && Array.isArray(fallbackHistory) && fallbackHistory.length > 0) {
    let prevId = null;
    let currentBranch = null;
    for (let i = 0; i < fallbackHistory.length; i += 1) {
      const msg = fallbackHistory[i];
      if (!msg || msg.role !== 'user') continue;
      const text = safeString(msg.content);
      if (!text) continue;
      const nextAssistant =
        fallbackHistory[i + 1] && fallbackHistory[i + 1].role === 'assistant'
          ? fallbackHistory[i + 1]
          : null;
      const id = makeNodeId('hist');
      const counties = extractCountiesFromText(text);
      const isLast = i >= fallbackHistory.length - 2;
      const node = sanitizeNode({
        id,
        parentId: prevId,
        branchId: currentBranch || id,
        userQuery: text,
        rewrittenQuery: text,
        transitionType: prevId ? TRANSITION_TYPES.CONTINUE_NODE : TRANSITION_TYPES.NEW_ROOT,
        status: NODE_STATUS.COMPLETED,
        countyNames:
          counties.length > 0
            ? counties
            : isLast && workingMemory?.county_name
              ? [workingMemory.county_name]
              : [],
        sector: isLast ? safeString(workingMemory?.sector) || null : null,
        indicatorIds: isLast ? workingMemory?.active_indicator_ids || [] : [],
        indicatorNames: isLast ? workingMemory?.active_indicator_names || [] : [],
        years: isLast && Array.isArray(workingMemory?.active_years) ? workingMemory.active_years : [],
        summary: safeString(nextAssistant?.content).slice(0, 280),
      });
      if (!currentBranch) {
        currentBranch = node.id;
        graph.rootNodeIds.push(node.id);
      }
      graph.nodes[node.id] = node;
      graph.activeNodeId = node.id;
      prevId = node.id;
    }
  }

  // If still empty but workingMemory already holds active entities, seed a synthetic anchor node
  if (
    Object.keys(graph.nodes).length === 0 &&
    (safeString(workingMemory?.county_name) ||
      safeString(workingMemory?.sector) ||
      (workingMemory?.active_indicator_ids || []).length > 0 ||
      (workingMemory?.active_indicator_names || []).length > 0)
  ) {
    const seedId = makeNodeId('seed');
    const seedNode = sanitizeNode({
      id: seedId,
      parentId: null,
      branchId: seedId,
      userQuery: safeString(workingMemory?.last_query) || 'Previous session context',
      rewrittenQuery: safeString(workingMemory?.last_query) || 'Previous session context',
      transitionType: TRANSITION_TYPES.NEW_ROOT,
      countyNames: safeString(workingMemory?.county_name) ? [workingMemory.county_name] : [],
      sector: safeString(workingMemory?.sector) || null,
      indicatorIds: workingMemory?.active_indicator_ids || [],
      indicatorNames: workingMemory?.active_indicator_names || [],
      years: workingMemory?.active_years || [],
    });
    graph.nodes[seedId] = seedNode;
    graph.rootNodeIds.push(seedId);
    graph.activeNodeId = seedId;
  }

  return pruneGraph(graph);
}

function pruneGraph(graph) {
  const ids = Object.keys(graph.nodes);
  if (ids.length <= MAX_NODES) return graph;
  const sorted = ids.sort((a, b) => {
    const ta = new Date(graph.nodes[a]?.createdAt || 0).getTime();
    const tb = new Date(graph.nodes[b]?.createdAt || 0).getTime();
    return ta - tb;
  });
  const keepSet = new Set(sorted.slice(-MAX_NODES));
  if (graph.activeNodeId) keepSet.add(graph.activeNodeId);
  const nextNodes = {};
  for (const id of keepSet) {
    if (graph.nodes[id]) nextNodes[id] = graph.nodes[id];
  }
  return {
    ...graph,
    nodes: nextNodes,
    rootNodeIds: graph.rootNodeIds.filter((id) => Boolean(nextNodes[id])),
  };
}

export function getActiveNode(graph) {
  if (!graph || !graph.activeNodeId || !graph.nodes) return null;
  return graph.nodes[graph.activeNodeId] || null;
}

export function findNodeById(graph, nodeId) {
  if (!graph || !nodeId || !graph.nodes) return null;
  return graph.nodes[nodeId] || null;
}

export function getBranchNodes(graph, branchId = null) {
  if (!graph || !graph.nodes) return [];
  const active = getActiveNode(graph);
  const targetBranch = branchId || active?.branchId || null;
  const all = Object.values(graph.nodes);
  const filtered = targetBranch ? all.filter((n) => n.branchId === targetBranch) : all;
  return filtered.sort(
    (a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime()
  );
}

export function listBranches(graph) {
  if (!graph || !graph.nodes) return [];
  const byBranch = new Map();
  const ordered = Object.values(graph.nodes)
    .filter((n) => n.status === NODE_STATUS.COMPLETED)
    .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
  for (const node of ordered) {
    const bId = node.branchId || node.id;
    const existing = byBranch.get(bId) || {
      branchId: bId,
      rootNodeId: node.parentId ? null : node.id,
      latestNode: node,
      turnCount: 0,
      countyNames: [],
      indicatorNames: [],
      indicatorIds: [],
      sector: null,
    };
    existing.turnCount += 1;
    existing.latestNode = node;
    existing.countyNames = uniqueStrings([...existing.countyNames, ...(node.countyNames || [])]);
    existing.indicatorNames = uniqueStrings([...existing.indicatorNames, ...(node.indicatorNames || [])]);
    existing.indicatorIds = uniqueStrings([...existing.indicatorIds, ...(node.indicatorIds || [])]);
    if (node.sector) existing.sector = node.sector;
    if (!existing.rootNodeId) existing.rootNodeId = node.id;
    byBranch.set(bId, existing);
  }
  return Array.from(byBranch.values());
}

/**
 * Matches an earlier non-active branch or node when the user says e.g.
 * "go back to the Taita/Taveta education numbers" or "compare that with Nairobi inflation".
 */
export function recallBranch(graph, queryText = '') {
  if (!graph || !graph.nodes) return null;
  const q = safeString(queryText).toLowerCase();
  if (!q) return null;
  const active = getActiveNode(graph);
  const mentionedCounties = extractCountiesFromText(q);
  const queryTokens = new Set(
    q
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((t) => t.length >= 3 && !['back', 'return', 'revisit', 'earlier', 'previous', 'compare', 'with', 'those', 'that', 'them', 'from', 'the', 'numbers', 'data'].includes(t))
  );

  const candidates = Object.values(graph.nodes)
    .filter((n) => n.status === NODE_STATUS.COMPLETED)
    .map((node) => {
      let score = 0;
      const isActiveBranch = active && node.branchId === active.branchId;
      // Strong preference for non-active branch when user explicitly recalls or compares branches
      if (!isActiveBranch) score += 0.15;

      const nodeCounties = (node.countyNames || []).map((c) => c.toLowerCase());
      for (const mc of mentionedCounties) {
        if (nodeCounties.includes(mc.toLowerCase())) score += 2.0;
      }
      const haystack = [
        node.userQuery,
        node.rewrittenQuery,
        node.sector,
        ...(node.indicatorNames || []),
        ...(node.indicatorIds || []),
        node.summary,
      ]
        .filter(Boolean)
        .join(' ')
        .toLowerCase();

      let tokenHits = 0;
      for (const tok of queryTokens) {
        if (haystack.includes(tok)) tokenHits += 1;
      }
      score += Math.min(2.5, tokenHits * 0.45);

      return { node, score, tokenHits, matchedCounty: mentionedCounties.some((mc) => nodeCounties.includes(mc.toLowerCase())) };
    })
    .filter((item) => item.matchedCounty || item.tokenHits >= 1)
    .sort((a, b) => b.score - a.score);

  return candidates.length > 0 ? candidates[0].node : null;
}

const RECALL_REGEX = /\b(go back to|return to|revisit|back to|earlier|previous topic|we looked at|first query|before that)\b/i;
const COMPARE_BRANCH_REGEX = /\b(compare (that|those|it|this|both)|compare .{1,40} with (the )?(earlier|previous|other)|versus what we saw|vs earlier|compare those two)\b/i;
const FOLLOWUP_PRONOUN_REGEX = /\b(there|that county|that indicator|that metric|same indicator|same metric|the same|it|its|those values|those numbers|this series|what about|how about|now analyze|analy[sz]e that|analy[sz]e the (?:fetched|above|retrieved|loaded)|indicators?\s+(?:fetched|retrieved|loaded|shown)\s+above|fetched above|retrieved above|above indicators?|how do you analy[sz]e|break it down|plot it|chart it|graph it|trend of it|forecast it|drill down|policy interventions?)\b/i;
const EXPLICIT_TOPIC_SWITCH_REGEX = /\b(new topic|switch topic|switch to|unrelated|forget that|start over|different question|instead tell me|now let's look at)\b/i;
const REFINE_SCOPE_REGEX = /\b(only for|filter to|narrow to|limit to|just for|between \d{4} and \d{4}|since \d{4}|from \d{4}|exclude|without|in percentage|instead of)\b/i;

/**
 * Classifies how the current user message transitions within the `ConversationGraph`.
 */
export function classifyTurnTransition(graph, queryText = '', explicitMeta = {}) {
  const q = safeString(queryText);
  const active = getActiveNode(graph);

  if (graph?.pendingClarification && !explicitMeta?.skipPendingClarification) {
    return {
      transitionType: TRANSITION_TYPES.CLARIFY_RESUME,
      parentNode: findNodeById(graph, graph.pendingClarification.pausedNodeId) || active,
      recalledNode: null,
      compareSourceNode: null,
      targetBranchId: graph.pendingClarification.branchId || active?.branchId || null,
    };
  }

  if (explicitMeta?.recalledBranchId) {
    const branchNodes = getBranchNodes(graph, explicitMeta.recalledBranchId);
    const recalledNode = branchNodes[branchNodes.length - 1] || active;
    return {
      transitionType: TRANSITION_TYPES.RECALL_BRANCH,
      parentNode: recalledNode,
      recalledNode,
      compareSourceNode: null,
      targetBranchId: recalledNode?.branchId || null,
    };
  }

  if (!active || Object.keys(graph?.nodes || {}).length === 0) {
    return {
      transitionType: TRANSITION_TYPES.NEW_ROOT,
      parentNode: null,
      recalledNode: null,
      compareSourceNode: null,
      targetBranchId: null,
    };
  }

  if (RECALL_REGEX.test(q)) {
    const recalled = recallBranch(graph, q) || active;
    return {
      transitionType: TRANSITION_TYPES.RECALL_BRANCH,
      parentNode: recalled,
      recalledNode: recalled,
      compareSourceNode: null,
      targetBranchId: recalled?.branchId || active.branchId,
    };
  }

  if (COMPARE_BRANCH_REGEX.test(q)) {
    const branches = listBranches(graph);
    const otherBranch = branches
      .filter((b) => b.branchId !== active.branchId)
      .slice(-1)[0];
    const recalled = recallBranch(graph, q) || otherBranch?.latestNode || null;
    return {
      transitionType: TRANSITION_TYPES.COMPARE_BRANCHES,
      parentNode: active,
      recalledNode: recalled,
      compareSourceNode: recalled,
      targetBranchId: active.branchId,
    };
  }

  if (EXPLICIT_TOPIC_SWITCH_REGEX.test(q)) {
    return {
      transitionType: TRANSITION_TYPES.BRANCH_NEW_TOPIC,
      parentNode: null,
      recalledNode: null,
      compareSourceNode: null,
      targetBranchId: null,
    };
  }

  // Detect implicit topic switch: new county + no continuation pronoun, OR completely new distinct domain
  const mentionedCounties = extractCountiesFromText(q);
  const activeCounties = (active.countyNames || []).map((c) => c.toLowerCase());
  const hasNewCounty =
    mentionedCounties.length > 0 &&
    activeCounties.length > 0 &&
    mentionedCounties.some((c) => !activeCounties.includes(c.toLowerCase()));

  const qLower = q.toLowerCase();
  const hasContinuationCue =
    FOLLOWUP_PRONOUN_REGEX.test(qLower) ||
    /\b(compare|versus|vs\.?|between|both|ols|regression|2030 targets?|targets?)\b/i.test(qLower);

  const activeConceptTokens = new Set(
    [
      ...(active.indicatorNames || []),
      active.sector || '',
      active.userQuery || '',
    ]
      .join(' ')
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 4)
  );
  const qTokens = qLower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(
      (w) =>
        w.length >= 4 &&
        ![
          'what', 'show', 'give', 'tell', 'kenya', 'county', 'counties', 'data', 'rate',
          'trend', 'analyze', 'analyse', 'analysis', 'latest', 'value', 'year', 'years',
          'statistical', 'econometric', 'summary', 'statistics', 'regression', 'forecast',
          'projection', 'targets', 'target', 'historical', 'series', 'indicators', 'indicator',
        ].includes(w)
    );
  const sharesConcept = qTokens.some((tok) => activeConceptTokens.has(tok));

  if (hasNewCounty && !hasContinuationCue && !sharesConcept) {
    return {
      transitionType: TRANSITION_TYPES.BRANCH_NEW_TOPIC,
      parentNode: null,
      recalledNode: null,
      compareSourceNode: null,
      targetBranchId: null,
    };
  }

  // If user asks a standalone multi-word new question with zero pronouns and zero shared concept tokens
  if (!hasContinuationCue && qTokens.length >= 2 && !sharesConcept && !REFINE_SCOPE_REGEX.test(qLower)) {
    return {
      transitionType: TRANSITION_TYPES.BRANCH_NEW_TOPIC,
      parentNode: null,
      recalledNode: null,
      compareSourceNode: null,
      targetBranchId: null,
    };
  }

  if (REFINE_SCOPE_REGEX.test(qLower)) {
    return {
      transitionType: TRANSITION_TYPES.REFINE_NODE,
      parentNode: active,
      recalledNode: null,
      compareSourceNode: null,
      targetBranchId: active.branchId,
    };
  }

  return {
    transitionType: TRANSITION_TYPES.CONTINUE_NODE,
    parentNode: active,
    recalledNode: null,
    compareSourceNode: null,
    targetBranchId: active.branchId,
  };
}

/**
 * Records a clarification pause in the ConversationGraph without polluting completed empirical nodes.
 */
export function pauseForClarification(graph, {
  originalQuery,
  clarificationPrompt,
  options = [],
  reason = 'ambiguous_intent',
  candidateIndicators = [],
  parentNodeId = null,
  branchId = null,
  partialPlan = null,
} = {}) {
  const base = normalizeConversationGraph(graph);
  const pausedNodeId = makeNodeId('clarify');
  const active = getActiveNode(base);
  const effectiveParentId = parentNodeId || active?.id || null;
  const effectiveBranchId = branchId || active?.branchId || pausedNodeId;

  const pausedNode = sanitizeNode({
    id: pausedNodeId,
    parentId: effectiveParentId,
    branchId: effectiveBranchId,
    userQuery: originalQuery,
    rewrittenQuery: originalQuery,
    transitionType: TRANSITION_TYPES.CLARIFY_INTENT,
    mode: 'CLARIFY',
    status: NODE_STATUS.PAUSED_FOR_CLARIFICATION,
    countyNames: active?.countyNames || extractCountiesFromText(originalQuery),
    sector: active?.sector || null,
    indicatorIds: active?.indicatorIds || [],
    indicatorNames: active?.indicatorNames || [],
    summary: safeString(clarificationPrompt).slice(0, 300),
  });

  const nextNodes = { ...base.nodes, [pausedNodeId]: pausedNode };
  const nextRoots = effectiveParentId ? [...base.rootNodeIds] : [...base.rootNodeIds, pausedNodeId];

  return pruneGraph({
    ...base,
    activeNodeId: pausedNodeId,
    rootNodeIds: uniqueStrings(nextRoots),
    nodes: nextNodes,
    pendingClarification: {
      pausedNodeId,
      branchId: effectiveBranchId,
      parentNodeId: effectiveParentId,
      originalQuery: safeString(originalQuery),
      prompt: safeString(clarificationPrompt),
      reason: safeString(reason),
      options: Array.isArray(options) ? options.slice(0, 8) : [],
      candidateIndicators: Array.isArray(candidateIndicators) ? candidateIndicators.slice(0, 8) : [],
      partialPlan: partialPlan && typeof partialPlan === 'object' ? partialPlan : null,
      createdAt: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Resolves an active clarification pause with the user's selected option or typed reply.
 */
export function resolvePendingClarification(graph, userReplyText = '', selectedOption = null) {
  const base = normalizeConversationGraph(graph);
  const pending = base.pendingClarification;
  if (!pending) {
    return {
      graph: base,
      resolvedQuery: safeString(userReplyText),
      clarificationMetadata: null,
    };
  }

  const replyClean = safeString(selectedOption?.value || selectedOption?.label || userReplyText);
  const original = safeString(pending.originalQuery);

  // Merge original question with user's clarification cleanly, or replace verbatim when resolving typos/garbled/brief topic
  let resolvedQuery = replyClean;
  const shouldReplaceVerbatim =
    pending.reason === 'spelling_typo' ||
    pending.reason === 'unclear_or_garbled_query' ||
    pending.reason === 'missing_brief_topic' ||
    selectedOption?.replaceOriginal === true;

  if (shouldReplaceVerbatim) {
    resolvedQuery = safeString(selectedOption?.rewrittenQuery || userReplyText || replyClean);
  } else if (original && replyClean && !replyClean.toLowerCase().includes(original.toLowerCase())) {
    if (selectedOption?.indicatorId || selectedOption?.indicatorName) {
      const targetName = safeString(selectedOption.indicatorName || selectedOption.label || replyClean);
      resolvedQuery = `${original} [Clarified indicator: ${targetName}]`;
    } else if (selectedOption?.countyName) {
      resolvedQuery = `${original} in ${safeString(selectedOption.countyName)}`;
    } else if (selectedOption?.datasetScope === 'national') {
      resolvedQuery = `${original} (National Kenya aggregate)`;
    } else {
      resolvedQuery = `${original} — Clarification: ${replyClean}`;
    }
  }

  // Restore active pointer to pre-clarification parent if paused node was just a placeholder
  const parentNode = pending.parentNodeId ? base.nodes[pending.parentNodeId] : null;
  const nextGraph = {
    ...base,
    activeNodeId: parentNode ? parentNode.id : base.activeNodeId,
    pendingClarification: null,
    updatedAt: new Date().toISOString(),
  };

  return {
    graph: nextGraph,
    resolvedQuery,
    clarificationMetadata: {
      originalQuery: original,
      replyText: replyClean,
      selectedOption: selectedOption || null,
      reason: pending.reason,
      partialPlan: pending.partialPlan || null,
      candidateIndicators: pending.candidateIndicators || [],
    },
  };
}

/**
 * Appends a TurnNode into the ConversationGraph.
 * Critical Invariant: `NO_MATCH` and `ERROR` nodes are recorded for auditability
 * ONLY — they NEVER advance `activeNodeId` and NEVER overwrite `workingMemoryMirror`,
 * preventing ungrounded/empty turns from poisoning subsequent follow-ups.
 */
export function appendTurnNode(graph, turnData = {}) {
  const base = normalizeConversationGraph(graph);
  const id = safeString(turnData.id) || makeNodeId('turn');
  const transitionType = safeString(turnData.transitionType) || TRANSITION_TYPES.CONTINUE_NODE;
  const active = getActiveNode(base);
  const status = turnData.status || NODE_STATUS.COMPLETED;
  const isFailureOrEmpty = status === NODE_STATUS.NO_MATCH || status === NODE_STATUS.ERROR;

  const usableActive =
    active &&
    active.status !== NODE_STATUS.PAUSED_FOR_CLARIFICATION &&
    active.status !== NODE_STATUS.NO_MATCH &&
    active.status !== NODE_STATUS.ERROR
      ? active
      : null;

  let parentId = safeString(turnData.parentId) || null;
  let branchId = safeString(turnData.branchId) || null;

  if (
    transitionType === TRANSITION_TYPES.NEW_ROOT ||
    transitionType === TRANSITION_TYPES.BRANCH_NEW_TOPIC
  ) {
    parentId = null;
    branchId = id;
  } else {
    if (!parentId && usableActive) {
      parentId = usableActive.id;
    } else if (!parentId && active?.parentId) {
      parentId = active.parentId;
    }
    const parentNode = parentId ? base.nodes[parentId] : null;
    branchId = branchId || parentNode?.branchId || id;
  }

  const node = sanitizeNode({
    ...turnData,
    id,
    parentId,
    branchId,
    transitionType,
    status,
  });

  const nextNodes = { ...base.nodes, [id]: node };
  const nextRoots = parentId ? [...base.rootNodeIds] : [...base.rootNodeIds, id];

  if (isFailureOrEmpty) {
    return pruneGraph({
      ...base,
      activeNodeId: usableActive ? usableActive.id : base.activeNodeId,
      rootNodeIds: uniqueStrings(nextRoots),
      nodes: nextNodes,
      pendingClarification: null,
      workingMemoryMirror: base.workingMemoryMirror,
      updatedAt: new Date().toISOString(),
    });
  }

  const prevMirror = base.workingMemoryMirror || {};
  const nextMirror = {
    county_name: node.countyName || (transitionType === TRANSITION_TYPES.BRANCH_NEW_TOPIC ? null : prevMirror.county_name || null),
    sector: node.sector || (transitionType === TRANSITION_TYPES.BRANCH_NEW_TOPIC ? null : prevMirror.sector || null),
    active_indicator_ids:
      node.indicatorIds.length > 0
        ? node.indicatorIds
        : transitionType === TRANSITION_TYPES.BRANCH_NEW_TOPIC
          ? []
          : prevMirror.active_indicator_ids || [],
    active_indicator_names:
      node.indicatorNames.length > 0
        ? node.indicatorNames
        : transitionType === TRANSITION_TYPES.BRANCH_NEW_TOPIC
          ? []
          : prevMirror.active_indicator_names || [],
    active_years:
      node.years.length > 0
        ? node.years
        : transitionType === TRANSITION_TYPES.BRANCH_NEW_TOPIC
          ? []
          : prevMirror.active_years || [],
  };

  return pruneGraph({
    ...base,
    activeNodeId: id,
    rootNodeIds: uniqueStrings(nextRoots),
    nodes: nextNodes,
    pendingClarification: null,
    workingMemoryMirror: nextMirror,
    updatedAt: new Date().toISOString(),
  });
}

/**
 * Produces a concise summary of the active branch + non-active branches for planner & LLM prompts.
 */
export function buildGraphContextForPlanner(graph) {
  const base = normalizeConversationGraph(graph);
  const active = getActiveNode(base);
  const branches = listBranches(base);
  const activeBranchNodes = active ? getBranchNodes(base, active.branchId).slice(-5) : [];

  return {
    activeNode: active,
    activeBranchSummary: activeBranchNodes.map((n) => ({
      id: n.id,
      query: n.userQuery,
      mode: n.mode,
      countyName: n.countyName,
      indicatorIds: n.indicatorIds,
      indicatorNames: n.indicatorNames,
      years: n.years,
      summary: n.summary,
    })),
    otherBranches: branches
      .filter((b) => !active || b.branchId !== active.branchId)
      .slice(-4)
      .map((b) => ({
        branchId: b.branchId,
        countyNames: b.countyNames,
        indicatorNames: b.indicatorNames,
        indicatorIds: b.indicatorIds,
        sector: b.sector,
        latestQuery: b.latestNode?.userQuery || '',
      })),
    pendingClarification: base.pendingClarification || null,
  };
}

/**
 * Merges two graphs cleanly (e.g. client UI snapshot + backend updated node).
 */
export function mergeConversationGraphs(primary, secondary) {
  const a = normalizeConversationGraph(primary);
  const b = normalizeConversationGraph(secondary);
  const mergedNodes = { ...a.nodes, ...b.nodes };
  return pruneGraph({
    ...a,
    ...b,
    nodes: mergedNodes,
    rootNodeIds: uniqueStrings([...a.rootNodeIds, ...b.rootNodeIds]),
    pendingClarification: b.pendingClarification !== undefined ? b.pendingClarification : a.pendingClarification,
    activeNodeId: b.activeNodeId || a.activeNodeId,
  });
}
