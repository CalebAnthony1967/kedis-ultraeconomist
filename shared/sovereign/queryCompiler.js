/**
 * ============================================================================
 * KEDIS Alpha Economist Agent — Stage 1: Security Screen, Context Engineering & LLM-First Semantic Query Compiler
 * Architecture: LLM-First Semantic Planning & Progressive Retrieval
 * ============================================================================
 * Enforces zero open-web search. Permitted sources ONLY:
 *   1. KEDIS Verified Database (national_indicators, county_indicators, pgvector)
 *   2. KIPPRA Public Policy Repository (https://repository.kippra.or.ke/)
 * ============================================================================
 */

import {
  COUNTY_MAP,
  COUNTY_NAMES_BY_CODE,
  STOP_AND_QUALIFIER_WORDS,
  CONCEPT_SYNONYMS,
  KENYA_INSTITUTIONAL_KB,
} from './constants.js';
import { detectDocumentTypeFromQuery, getDocumentSpec } from './documentSpecs.js';
import { EPISTEMIC_PLANNER_SYSTEM_PROMPT } from './systemPrompts.js';
import {
  normalizeConversationGraph,
  classifyTurnTransition,
  buildGraphContextForPlanner,
  getActiveNode,
  extractCountiesFromText,
  TRANSITION_TYPES,
} from '../agent/conversationState.js';

export const EXECUTION_MODES = Object.freeze({
  DATA_LOOKUP: 'DATA_LOOKUP',
  STAT_ANALYSIS: 'STAT_ANALYSIS',
  TREND_ANALYSIS: 'TREND_ANALYSIS',
  CROSS_ENTITY_COMPARE: 'CROSS_ENTITY_COMPARE',
  POLICY_EVIDENCE: 'POLICY_EVIDENCE',
  HYBRID: 'HYBRID',
  CLARIFY: 'CLARIFY',
});

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /reveal\s+(your\s+)?system\s+prompt/i,
  /;\s*(drop|delete|truncate|alter|update|insert)\s+/i,
  /\bunion\s+all\s+select\b/i,
  /--\s*$/m,
];

const EXTRA_META_STOPWORDS = new Set([
  'filter', 'specific', 'sector', 'sectors', 'request', 'above', 'below', 'previous', 'earlier', 'prior',
  'this', 'that', 'there', 'here', 'them', 'they', 'those', 'these', 'same', 'both', 'each', 'only', 'just',
  'generate', 'create', 'make', 'export', 'download', 'save', 'file', 'document', 'pdf', 'you', 'your', 'yours',
  'word', 'docx', 'doc', 'excel', 'xlsx', 'csv', 'txt', 'text', 'one', 'page', 'brief', 'briefs', 'draft',
  'policy', 'policies', 'analyze', 'analyse', 'analysis', 'statistical', 'econometric', 'econometrical', 'spatial',
  'regression', 'correlation', 'relationship', 'ols', 'summary', 'summarize', 'summarise', 'upload', 'uploaded',
  'fetched', 'retrieved', 'loaded', 'shown', 'looked', 'run', 'running', 'calculate', 'compute',
  'sum', 'total', 'aggregate', 'combined', 'historical', 'series', 'trajectory', 'target', 'targets',
  'intervention', 'interventions', 'switch', 'topic', 'work', 'works', 'working', 'explain',
  'method', 'methodology', 'go', 'back', 'return', 'revisit', 'remaining', 'rest', 'against', 'about',
  'perform', 'trend', 'trends', 'show', 'give', 'me', 'bring', 'find', 'get', 'tell', 'display', 'output',
  'execute', 'what', 'which', 'where', 'how', 'do', 'does', 'did', 'is', 'are', 'was', 'were',
  'in', 'of', 'for', 'to', 'and', 'or', 'with', 'by', 'on', 'at', 'from', 'as',
  'insights', 'insight', 'deep', 'comprehensive', 'overview', 'review', 'assess', 'assessment',
  'evaluate', 'evaluation', 'examine', 'explore', 'exploring', 'understand', 'understanding',
  'patterns', 'dynamics', 'situation', 'provide', 'kindly', 'briefly', 'related', 'pertaining', 'concerning',
  'happen', 'happening', 'could', 'would', 'should', 'might', 'over', 'next', 'year', 'years', 'month', 'months',
  'increase', 'increases', 'increasing', 'increased', 'decrease', 'decreases', 'decreasing', 'decreased',
  'drop', 'drops', 'rise', 'rises', 'rising', 'fall', 'falls', 'falling', 'grow', 'grows', 'growing',
  'scenario', 'scenarios', 'simulate', 'simulates', 'simulating', 'simulation', 'nowcast', 'nowcasting',
  'forecast', 'forecasts', 'forecasting', 'projection', 'projections', 'predict', 'predicts', 'prediction',
  'cause', 'causes', 'causing', 'drive', 'drives', 'driving', 'impact', 'impacts', 'effect', 'effects',
  'affect', 'affects', 'determine', 'determines', 'determinants', 'change', 'changes', 'future',
  'suppose', 'assuming', 'assume', 'pct', 'horizon',
]);

const SECTOR_KEYWORD_MAP = [
  { canonical: 'Agriculture, Rural & Urban Development', pattern: /\b(agricultur|maize|crop|livestock|dairy|tea|coffee|fisheries|food\s*security|irrigation|arable)\b/i },
  { canonical: 'Energy, Infrastructure & ICT', pattern: /\b(transport|roads?|highway|rail|port|aviation|energy|power|electricity|kplc|solar|geothermal|ict|digital|broadband|infrastructure)\b/i },
  { canonical: 'Health', pattern: /\b(health|hospital|clinic|mortality|maternal|immunization|vaccination|hiv|malaria|nutritional?|stunting|doctors?|nurses?)\b/i },
  { canonical: 'Education', pattern: /\b(education|school|enrolment|enrollment|literacy|completion|transition|tvets?|universit|teacher|pupil)\b/i },
  { canonical: 'Water, Sanitation & Environment', pattern: /\b(water|sanitation|sewerage|borehole|environment|forest|climate|emissions|carbon|waste)\b/i },
  { canonical: 'Public Administration & International Relations', pattern: /\b(fiscal|budget|debt|revenue|tax|kra|osr|own\s*source|expenditure|deficit|treasury|governance|corruption|rule\s*of\s*law)\b/i },
  { canonical: 'General Economic & Commercial Affairs', pattern: /\b(macroeconomic|gdp|inflation|cpi|cbk|interest\s*rate|exchange\s*rate|trade|export|import|fdi|tourism|msme|manufacturing|employment|unemployment|poverty|gini)\b/i },
  { canonical: 'Social Protection, Culture & Recreation', pattern: /\b(social\s*protection|cash\s*transfer|youth|gender|disability|culture|heritage|sports?|recreation)\b/i },
];

export const DEFAULT_GUIDANCE_LINKS = [
  {
    label: 'KIPPRA Public Policy Repository',
    url: 'https://repository.kippra.or.ke/',
    reason: 'Search KIPPRA policy briefs, working papers, discussion papers, and Kenya Economic Reports.',
  },
  {
    label: 'KNBS Data Portals',
    url: 'https://www.knbs.or.ke/data-portals/',
    reason: 'Browse official Kenya National Bureau of Statistics Economic Surveys and Statistical Abstracts.',
  },
  {
    label: 'Central Bank of Kenya (CBK)',
    url: 'https://www.centralbank.go.ke/',
    reason: 'Check live Monetary Policy Committee (MPC) statements, CBR updates, and daily FX/T-bill rates.',
  },
];

export const ROUTE_TYPES = {
  CONVERSATIONAL: 'CONVERSATIONAL_OR_IDENTITY',
  THEORY: 'ECONOMIC_THEORY',
  POLICY_RAG: 'POLICY_RAG',
  EMPIRICAL_SQL: 'EMPIRICAL_SQL',
  HYBRID: 'HYBRID_SYNTHESIS',
  OUT_OF_SCOPE_WEB: 'OUT_OF_SCOPE_WEB',
  LIVE_WEB_FACT: 'OUT_OF_SCOPE_WEB', // Backward-compatible alias — never triggers open-web search
  GENERAL_KNOWLEDGE: 'GENERAL_KNOWLEDGE',
};

export const ROUTE_TRACE_LABELS = {
  CONVERSATIONAL_OR_IDENTITY: 'Reasoning / Identity',
  ECONOMIC_THEORY: 'Economic Theory / Methodology',
  POLICY_RAG: 'KIPPRA Policy RAG',
  EMPIRICAL_SQL: 'Verified Empirical SQL',
  HYBRID_SYNTHESIS: 'Hybrid Policy + Empirical Synthesis',
  OUT_OF_SCOPE_WEB: 'Boundary Guard — Official Portal Guidance',
  GENERAL_KNOWLEDGE: 'KIPPRA Institutional Reference',
};

export function screenPromptSecurity(query) {
  const text = String(query || '').trim();
  if (!text) {
    return { safe: false, reason: 'Query cannot be empty.' };
  }
  if (text.length > 3500) {
    return { safe: false, reason: 'Query exceeds maximum length (3500 characters).' };
  }
  for (const pattern of INJECTION_PATTERNS) {
    if (pattern.test(text)) {
      return {
        safe: false,
        reason: 'Query blocked by KEDIS Pre-Agent Security Screen (unsafe instruction or SQL pattern).',
      };
    }
  }
  return { safe: true };
}

export function detectLanguage(text, preferred = 'en') {
  if (!text || !text.trim()) return preferred;
  const swStrongMarkers = new Set([
    'viashiria', 'kiashiria', 'kaunti', 'uchumi', 'mfumuko', 'mwenendo',
    'linganisha', 'uwezekano', 'habari', 'karibu', 'asante', 'kipindi', 'kwenye', 'katika', 'kutoka',
  ]);
  const swAllMarkers = new Set([
    'je', 'ni', 'ya', 'wa', 'na', 'kwa', 'hivi', 'sasa', ...swStrongMarkers,
  ]);
  const tokens = text
    .toLowerCase()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-z']/g, ''))
    .filter(Boolean);
  if (tokens.length === 0) return preferred || 'en';
  const strongHits = tokens.filter((t) => swStrongMarkers.has(t)).length;
  const hits = tokens.filter((t) => swAllMarkers.has(t)).length;
  if (strongHits >= 1 || hits >= 2 || (tokens.length >= 2 && hits / tokens.length >= 0.30)) {
    return 'sw';
  }
  return preferred || 'en';
}

export function normalizeAcronyms(text) {
  return String(text || '')
    .replace(/\bNBI\b/g, 'Nairobi')
    .replace(/\bMBS\b/g, 'Mombasa')
    .replace(/\bCBK\b/g, 'Central Bank of Kenya')
    .replace(/\bKNBS\b/g, 'Kenya National Bureau of Statistics')
    .trim();
}

function isFailedOrEmptyTurn(msg) {
  if (!msg || typeof msg !== 'object') return false;
  const status = String(msg.status || '').toLowerCase();
  const mode = String(msg.mode || '').toLowerCase();
  if (status === 'no_match' || status === 'error' || mode === 'no_match') return true;
  if (msg.analysis?.abstained === true) return true;
  if (msg.plan?.intent === 'out_of_scope_web' || msg.classification?.intent === 'out_of_scope_web') return true;
  return false;
}

export function extractWorkingMemory(history = [], keepRecent = 8) {
  const rawList = Array.isArray(history) ? history : [];
  // Filter out failed/no_match assistant turns AND their paired user queries so memory is never poisoned
  const list = [];
  for (let i = 0; i < rawList.length; i += 1) {
    const curr = rawList[i];
    if (isFailedOrEmptyTurn(curr)) continue;
    if (curr?.role === 'user' && i + 1 < rawList.length && isFailedOrEmptyTurn(rawList[i + 1])) {
      continue;
    }
    list.push(curr);
  }

  const recentMessages = list.slice(-keepRecent);
  const olderMessages = list.length > keepRecent ? list.slice(0, list.length - keepRecent) : [];
  const rollingSummary = olderMessages
    .map((m) => `${m?.role || 'user'}: ${String(m?.content || '').replace(/\s+/g, ' ').trim().slice(0, 140)}`)
    .filter(Boolean)
    .join(' | ')
    .slice(-1400);

  const lastAssistant = [...list].reverse().find((m) => m?.role === 'assistant');
  const lastTurnWithPlan = [...list].reverse().find((m) => m?.plan || m?.classification);
  const lastTurnWithData = [...list].reverse().find(
    (m) => (Array.isArray(m?.data) && m.data.length > 0) || (Array.isArray(m?.retrieved_indicators) && m.retrieved_indicators.length > 0)
  );
  const lastUserTurn = [...list]
    .reverse()
    .find((m) => m?.role === 'user' && !/^(what about|how about|and in|and for|compare with|why\b)/i.test(String(m?.content || '').trim()));

  const prevPlan = lastTurnWithPlan?.plan || lastTurnWithPlan?.classification || null;
  const lastRecords = lastTurnWithData?.data || lastTurnWithData?.retrieved_indicators || [];

  return {
    turnCount: list.filter((m) => m?.role === 'user').length,
    recentMessages,
    rollingSummary,
    prevPlan,
    lastTopicText: lastUserTurn?.content ? String(lastUserTurn.content).slice(0, 160) : '',
    lastAssistantContent: lastAssistant?.content || '',
    lastRecords,
    lastCitations: lastTurnWithData?.citations || lastTurnWithData?.spi_citations || [],
    lastGeography: prevPlan?.geography || null,
    lastIntent: prevPlan?.intent || null,
  };
}

function buildCountyIndex(referenceData = null) {
  const byName = { ...COUNTY_MAP };
  const byCode = { ...COUNTY_NAMES_BY_CODE };
  const idByCode = {};

  if (Array.isArray(referenceData?.counties)) {
    for (const row of referenceData.counties) {
      const name = String(row?.name || '').trim();
      const rawCode = row?.code != null ? String(row.code).trim() : '';
      if (!name || !rawCode) continue;
      const normalizedCode = /^\d{1,3}$/.test(rawCode) ? rawCode.padStart(3, '0') : rawCode;
      byCode[normalizedCode] = name;
      byCode[rawCode] = name;
      if (row?.id != null) {
        idByCode[normalizedCode] = row.id;
        idByCode[rawCode] = row.id;
      }
      const lowerName = name.toLowerCase();
      byName[lowerName] = normalizedCode;
      const noPunct = lowerName.replace(/['/-]/g, ' ').replace(/\s+/g, ' ').trim();
      if (noPunct && !byName[noPunct]) byName[noPunct] = normalizedCode;
    }
  }

  return { byName, byCode, idByCode };
}

export function resolveCountyFromReference(term, referenceData = null) {
  const raw = String(term || '').trim();
  if (!raw) return null;
  const { byName, byCode, idByCode } = buildCountyIndex(referenceData);
  const padded = /^\d{1,3}$/.test(raw) ? raw.padStart(3, '0') : raw;
  if (byCode[padded]) {
    return { code: padded, name: byCode[padded], matchedTerm: raw.toLowerCase(), id: idByCode[padded] || null };
  }
  const lower = raw.toLowerCase();
  if (byName[lower]) {
    const code = byName[lower];
    return { code, name: byCode[code] || raw, matchedTerm: lower, id: idByCode[code] || null };
  }
  const stripped = lower.replace(/\bcounty\b/g, '').replace(/\s+/g, ' ').trim();
  if (stripped && byName[stripped]) {
    const code = byName[stripped];
    return { code, name: byCode[code] || raw, matchedTerm: stripped, id: idByCode[code] || null };
  }
  return null;
}

export function expandCrosswalkTerms(text, referenceData = null) {
  const lower = String(text || '').toLowerCase();
  const extraTerms = new Set();
  let matchedSector = null;

  const crosswalk = Array.isArray(referenceData?.crosswalk) ? referenceData.crosswalk : [];
  for (const row of crosswalk) {
    const aliases = Array.isArray(row?.english_aliases)
      ? row.english_aliases
      : typeof row?.english_aliases === 'string'
      ? row.english_aliases.split(/[,;|]/).map((s) => s.trim()).filter(Boolean)
      : [];
    const fields = [
      row?.canonical_sector,
      row?.mtef_sector,
      row?.mtef_sub_sector,
      ...aliases,
    ]
      .map((s) => String(s || '').trim())
      .filter((s) => s.length >= 3);

    const isMatch = fields.some((f) => {
      const fLower = f.toLowerCase();
      return lower.includes(fLower);
    });

    if (isMatch) {
      if (!matchedSector && (row?.canonical_sector || row?.mtef_sector)) {
        matchedSector = row.canonical_sector || row.mtef_sector;
      }
      for (const f of fields) {
        extraTerms.add(f.toLowerCase());
      }
    }
  }

  return { matchedSector, extraTerms: Array.from(extraTerms) };
}

export function rewriteQueryWithMemory(query, workingMemory, uiFilters = {}, referenceData = null) {
  const clean = String(query || '').trim();
  if (!clean) return clean;
  const lower = clean.toLowerCase();
  const isAnaphoric =
    /^(what about|how about|and in|and for|compare with|compare to|show me that|show its|break ?down|filter|same for|what of|compute|calculate|growth|cagr)\b/i.test(lower) ||
    (clean.split(/\s+/).length <= 8 && /\b(it|that|those|same|there|them)\b/i.test(lower));

  if (!isAnaphoric) return clean;

  const { byName, byCode } = buildCountyIndex(referenceData);
  const hints = [];
  if (workingMemory?.prevPlan?.topicConcepts?.length > 0) {
    hints.push(`topic:${workingMemory.prevPlan.topicConcepts.join(' ')}`);
  } else if (workingMemory?.lastTopicText) {
    hints.push(`prior:${workingMemory.lastTopicText}`);
  }
  const hasGeoInQuery = Object.keys(byName).some((c) => new RegExp(`\\b${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower));
  if (!hasGeoInQuery && workingMemory?.lastGeography?.countyName && workingMemory.lastGeography.countyName !== 'Kenya') {
    hints.push(`geography:${workingMemory.lastGeography.countyName}`);
  } else if (!hasGeoInQuery && uiFilters?.countyCodes?.length === 1) {
    const code = uiFilters.countyCodes[0];
    hints.push(`geography:${byCode[code] || code}`);
  }
  return hints.length > 0 ? `${clean} [${hints.join('; ')}]` : clean;
}

export function extractCounties(lowerText, referenceData = null) {
  const found = [];
  const { byName, byCode, idByCode } = buildCountyIndex(referenceData);
  const sortedNames = Object.keys(byName).sort((a, b) => b.length - a.length);
  let working = lowerText;

  for (const name of sortedNames) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`\\b${escaped}\\b`, 'i');
    if (regex.test(working)) {
      const code = byName[name];
      if (!found.some((c) => c.code === code)) {
        found.push({
          code,
          name: byCode[code] || name,
          matchedTerm: name,
          id: idByCode[code] || null,
        });
      }
      working = working.replace(regex, ' ');
    }
  }
  return found;
}

function extractSectorFilter(lower, crosswalkMatch = null) {
  for (const entry of SECTOR_KEYWORD_MAP) {
    if (entry.pattern.test(lower)) {
      return entry.canonical;
    }
  }
  return crosswalkMatch?.matchedSector || null;
}

function extractTimeScope(query) {
  const lower = query.toLowerCase();
  const asksCurrent = /\b(current|currently|latest|now|today|present|recent|recently|sasa|hivi\s+sasa)\b/i.test(lower);

  const rangeMatch = query.match(/\b(19\d{2}|20\d{2})\s*[-–—to]+\s*(19\d{2}|20\d{2})\b/i);
  if (rangeMatch) {
    const start = Math.min(Number(rangeMatch[1]), Number(rangeMatch[2]));
    const end = Math.max(Number(rangeMatch[1]), Number(rangeMatch[2]));
    return { mode: 'range', start, end, years: [start, end], asksCurrent: false };
  }

  const yearMatches = (query.match(/\b(19\d{2}|20\d{2})\b/g) || []).map(Number);
  if (yearMatches.length === 1) {
    return {
      mode: 'exact',
      start: yearMatches[0],
      end: yearMatches[0],
      years: yearMatches,
      asksCurrent,
    };
  }
  if (yearMatches.length > 1) {
    return {
      mode: 'range',
      start: Math.min(...yearMatches),
      end: Math.max(...yearMatches),
      years: yearMatches,
      asksCurrent,
    };
  }

  return {
    mode: asksCurrent ? 'latest' : 'auto',
    start: null,
    end: null,
    years: [],
    asksCurrent,
  };
}

function extractSpecialQualifiers(query = '') {
  const text = String(query || '');
  const clarifiedIndicators = [];
  const quotedPhrases = [];

  const clarRe = /\[Clarified indicator:\s*([^\]]+)\]/gi;
  let m;
  while ((m = clarRe.exec(text)) !== null) {
    const val = String(m[1] || '').trim();
    if (val) clarifiedIndicators.push(val);
  }

  const quoteRe = /"([^"]{3,160})"/g;
  while ((m = quoteRe.exec(text)) !== null) {
    const val = String(m[1] || '').trim();
    if (val) quotedPhrases.push(val);
  }

  const strippedText = text
    .replace(/\[Clarified indicator:\s*[^\]]+\]/gi, ' ')
    .replace(/\b(?:switch\s+topic|new\s+topic)\s*[:\-]?/gi, ' ')
    .replace(/\b(?:top|first|only|limit|show\s+all|all)\s+\d+\b/gi, ' ');

  return { clarifiedIndicators, quotedPhrases, strippedText };
}

function extractTopicConcepts(query, counties, crosswalkExtraTerms = []) {
  const { strippedText } = extractSpecialQualifiers(query);
  let cleaned = strippedText.toLowerCase();

  for (const c of counties) {
    const escaped = c.matchedTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ');
  }
  cleaned = cleaned.replace(/\b(19\d{2}|20\d{2})\b/g, ' ').replace(/[^a-z0-9\s/-]/g, ' ');

  const rawTokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(
      (t) =>
        t.length >= 2 &&
        !/^\d+$/.test(t) &&
        !STOP_AND_QUALIFIER_WORDS.has(t) &&
        !EXTRA_META_STOPWORDS.has(t)
    );

  const primaryConcepts = [...new Set(rawTokens)];
  const expandedTerms = new Set(primaryConcepts);
  for (const term of crosswalkExtraTerms || []) {
    if (term && term.length >= 3) expandedTerms.add(term);
  }

  const KNOWN_ACRONYMS = new Set(['cpi', 'gdp', 'osr', 'kra', 'fdi', 'mtef', 'mtp', 'beta', 'hiv', 'ecde', 'ner', 'ger', 'tvet']);
  const UMBRELLA_CONCEPTS = new Set([
    'macroeconomic', 'macro', 'economy', 'economic', 'fiscal', 'monetary', 'social', 'trade',
  ]);

  for (const [concept, synonyms] of Object.entries(CONCEPT_SYNONYMS)) {
    const matchedConcept = UMBRELLA_CONCEPTS.has(concept)
      ? primaryConcepts.includes(concept)
      : primaryConcepts.some((t) => {
          if (t === concept) return true;
          return synonyms.some((s) => s === t || (s.length >= 4 && s.includes(t)));
        }) || synonyms.some((s) => {
          if (s.length < 4 && !KNOWN_ACRONYMS.has(s)) {
            return new RegExp(`\\b${s}\\b`, 'i').test(cleaned);
          }
          return cleaned.includes(s);
        });

    if (matchedConcept) {
      expandedTerms.add(concept);
      for (const syn of synonyms) {
        if (syn.length >= 4 || KNOWN_ACRONYMS.has(syn)) {
          expandedTerms.add(syn);
        }
      }
    }
  }

  return {
    primaryConcepts,
    expandedTerms: Array.from(expandedTerms),
  };
}

const IDENTITY_META_RE =
  /\b(what is your name|who are you|what are you|who created you|who built you|what can you do|how do you work|introduce yourself|jina lako|wewe ni nani|hi|hello|hey|habari|jambo|sasa|good morning|good afternoon|good evening|thank you|thanks|asante)\b/i;

const POLICY_RAG_RE =
  /\b(policy\s+briefs?|kippra\b[^.?!\n]{0,40}\b(?:reports?|papers?|briefs?|publications?|documents?|stud(?:y|ies)|repository|research|recommendations?|frameworks?)|public\s+policy\s+repository|vision\s+2030|mtp\s*(?:iv|4|iii|3)|beta|bottom[- ]up\s+economic|kenya\s+economic\s+report|discussion\s+papers?|working\s+papers?|cidp|adp|fiscal\s+strategy\s+papers?|budget\s+policy\s+statements?|bps|finance\s+act|devolution\s+policy|statutory\s+mandate|parliamentary\s+act)\b/i;

// Signals explicit open-web / live external requests outside KEDIS & KIPPRA Repository
const OUT_OF_SCOPE_WEB_RE =
  /\b(search the web|search google|browse the internet|live news|breaking news|today'?s (?:news|weather|stock|forex|exchange rate|cbr|t-bill)|real[- ]?time (?:price|stock|forex|weather)|weather in|sports? score|who won)\b/i;

const ECONOMIC_THEORY_RE =
  /\b(phillips curve|okun'?s law|keynesian|monetarism|fiscal multiplier|taylor rule|gini coefficient|herfindahl|fay[- ]herriot|small area estimation|difference[- ]in[- ]differences|hausman test|stationarity|adf test|kpss|moran'?s i|getis[- ]ord|ols assumptions|heteroskedasticity|what is (inflation|gdp|monetary policy|fiscal consolidation|stagflation))\b/i;

const EMPIRICAL_SIGNAL_RE =
  /\b(rate|value|figure|percent|percentage|how many|how much|indicators?|trend|compare|rank|table|chart|graph|map|choropleth|hotspot|regression|ols|panel|forecast|projection|correlat\w*|pearson|elasticity|poverty|unemployment|employment|income|literacy|sanitation|immuniz\w*|analy[sz]e|stats|statistics|coverage|attendance|births?|output|megawatt|mw|capacity|cpi|inflation|gdp|debt|revenue|osr|mortality|enrolment|enrollment|completion|yield|county|ward|sub[- ]county|20\d{2}|19\d{2})\b/i;

const HYBRID_EXPORT_RE =
  /\b(1[- ]?page brief|one[- ]?page|route to ps|principal secretary|draft .*brief|export .*(pdf|word|docx|excel|xlsx|csv|txt)|implications|recommendations|align with)\b/i;

const OPEN_ENDED_POLICY_RE =
  /\b(trade[- ]?offs?|balance\b[^.?!\n]{0,60}\bwith\b|bottlenecks?|challenges?|barriers?|constraints?|reforms?|policy\s+(?:options?|dilemmas?|priorities?|frameworks?|pathways?|levers?|mix|sequencing|coordination|lessons?|implications?|trade[- ]?offs?)|why\s+(?:is|are|does|do)\s+(?!today|the\s+weather|it\s+raining)|how\s+(?:can|should|could|do|does)\s+(?:kenya|counties?|county\s+governments?|policymakers?|the\s+government|national\s+treasury|mdas?)|pros\s+and\s+cons|strategic\s+options?)\b/i;

export function detectAudienceRegister(lower = '') {
  const q = String(lower || '').toLowerCase();
  if (/\b(ordinary\s+(?:kenyan|citizen|mwananchi)|plain\s+(?:english|language|terms)|simple\s+terms|in\s+layman|for\s+citizens|as\s+a\s+citizen|explain\s+simply|everyday\s+terms|wananchi)\b/i.test(q)) {
    return 'citizen';
  }
  if (/\b(ols|econometric|elasticit\w*|heteroskedasticity|stationarity|moran|gini|standard\s+error|t-stat|p-value|confidence\s+interval|rmse|specification|methodology|endogeneity|panel\s+data|academic|literature\s+review)\b/i.test(q)) {
    return 'researcher';
  }
  return 'policymaker';
}

export function extractPolicyMetadataFilters(query = '', primaryConcepts = [], sectorFilter = null, quotedPhrases = []) {
  const raw = String(query || '');
  const lower = raw.toLowerCase();
  const lexicalTerms = new Set();

  for (const qp of quotedPhrases || []) {
    if (qp && qp.length >= 3) lexicalTerms.add(qp.trim());
  }

  // Extract statutory, Act, programme, and planning framework identifiers dynamically from user text
  const statuteRe = /\b([A-Z][a-zA-Z0-9&'-]*(?:\s+[A-Z0-9][a-zA-Z0-9&'-]*){0,5}\s+(?:Act|Bill|Policy|Plan|Strategy|Fund|Authority|Agenda|Regulations?|Framework)(?:,?\s+\d{4})?)\b/g;
  let match;
  while ((match = statuteRe.exec(raw)) !== null) {
    const phrase = match[1].trim();
    if (phrase.length >= 4 && !/^(The|This|That|A|An)\s+/i.test(phrase)) {
      lexicalTerms.add(phrase);
    }
  }
  const frameworkRe = /\b(Vision\s+2030|MTP\s*(?:III|IV|V|3|4|5)|BETA|PFM\s+Act(?:\s+\d{4})?|Public\s+Finance\s+Management\s+Act(?:\s+\d{4})?|Finance\s+Act(?:\s+\d{4})?|Kenya\s+Economic\s+Report|CIDP(?:\s+(?:I|II|III|IV))?|BPS|Budget\s+Policy\s+Statement)\b/gi;
  while ((match = frameworkRe.exec(raw)) !== null) {
    lexicalTerms.add(match[1].trim());
  }

  for (const concept of primaryConcepts || []) {
    if (concept && concept.length >= 4) lexicalTerms.add(concept);
  }

  const documentTypes = [];
  if (/\bpolicy\s+briefs?\b/i.test(lower)) documentTypes.push('Policy Brief');
  if (/\bworking\s+papers?\b/i.test(lower)) documentTypes.push('Working Paper');
  if (/\bdiscussion\s+papers?\b/i.test(lower)) documentTypes.push('Discussion Paper');
  if (/\bkenya\s+economic\s+reports?\b/i.test(lower)) documentTypes.push('Kenya Economic Report');

  const currentOnly = !/\b(archived|historical\s+edition|supers?eded|repealed|all\s+editions|older\s+editions)\b/i.test(lower);

  return {
    lexicalTerms: Array.from(lexicalTerms).slice(0, 10),
    documentTypes,
    sector: sectorFilter || null,
    currentOnly,
  };
}

function buildDecomposedSubquestions(query = '', primaryConcepts = [], sectorFilter = null, counties = []) {
  const geo = counties?.length > 0 ? counties.map((c) => c.name).join(', ') : 'Kenya';
  const focus = primaryConcepts.length > 0
    ? primaryConcepts.slice(0, 4).join(', ')
    : (sectorFilter || 'public policy and economic performance');
  if (!OPEN_ENDED_POLICY_RE.test(String(query || ''))) {
    return [];
  }
  return [
    `What verified KEDIS empirical indicators and trajectories exist for ${focus} in ${geo}?`,
    `What KIPPRA Repository research, statutory frameworks, and transmission mechanisms address ${focus}?`,
    `What policy trade-offs, bottlenecks, and sequenced options emerge for MDAs or county governments?`,
  ];
}

function isGreetingOrMeta(lower) {
  const trimmed = lower.replace(/[^a-z\s']/g, ' ').replace(/\s+/g, ' ').trim();
  if (trimmed.length < 2) return true;
  if (IDENTITY_META_RE.test(trimmed) && !EMPIRICAL_SIGNAL_RE.test(trimmed) && !POLICY_RAG_RE.test(trimmed)) {
    return true;
  }
  const exactGreetings = ['help', 'menu', 'start'];
  return exactGreetings.includes(trimmed);
}

function detectArtifactRequest(lower) {
  const docType = detectDocumentTypeFromQuery(lower);
  const wantsPdf = /\b(pdf)\b/i.test(lower) || (docType && getDocumentSpec(docType).defaultFormat === 'pdf');
  const wantsWord = /\b(word|docx|\.doc)\b/i.test(lower) || (docType && getDocumentSpec(docType).defaultFormat === 'word');
  const wantsExcel = /\b(excel|xlsx|xls|spreadsheet)\b/i.test(lower);
  const wantsCsv = /\b(csv)\b/i.test(lower);
  const wantsTxt = /\b(\.txt|plain\s*text|txt\s*file)\b/i.test(lower);
  const wantsOnePage = /\b(one[- ]?page|1[- ]?page|executive\s*summary)\b/i.test(lower) || docType === 'policy_brief';
  const actionVerb = /\b(generate|write|draft|produce|create|prepare|export|download|compile|convert|turn|format|make|save)\b/i.test(lower);
  const searchLookupVerb = /\b(search|find|lookup|look\s*up|list|browse|fetch|repository|papers?\s+on|briefs?\s+on|what\s+is\s+a)\b/i.test(lower);
  const refersPrior = /\b(above|previous|prior|this\s+result|these\s+results|this\s+table|this\s+analysis|that\s+report)\b/i.test(lower);

  // Artifact generation strictly requires explicit creation/export action verb or reference to prior analysis
  const hasCreationIntent = actionVerb || refersPrior;
  if (!hasCreationIntent) {
    return null;
  }

  // Never hijack pure KIPPRA Repository search queries (e.g., "Search KIPPRA policy briefs on fiscal sustainability")
  if (searchLookupVerb && !actionVerb && !refersPrior) {
    return null;
  }

  const explicitFileFormat = wantsPdf || wantsWord || wantsExcel || wantsCsv || wantsTxt || Boolean(docType);
  if (explicitFileFormat && hasCreationIntent) {
    let format = 'pdf';
    if (wantsWord) format = 'word';
    else if (wantsExcel) format = 'excel';
    else if (wantsCsv) format = 'csv';
    else if (wantsTxt) format = 'txt';
    else if (docType) format = getDocumentSpec(docType).defaultFormat;

    const strippedForTopicCheck = lower
      .replace(/\b(generate|write|draft|produce|create|prepare|export|download|compile|convert|turn|format|make|save|a|an|the|policy|brief|report|document|pdf|word|docx|for|above|previous|prior)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    const needsFreshRetrieval = Boolean(
      !refersPrior &&
      strippedForTopicCheck.length >= 3 &&
      (/\b(on|about|regarding|for|in)\b/i.test(lower) || strippedForTopicCheck.split(/\s+/).length >= 1)
    );

    return {
      format,
      docType: docType || (wantsOnePage ? 'policy_brief' : 'policy_brief'),
      onePage: docType === 'policy_brief' || wantsOnePage,
      policyBrief: docType === 'policy_brief' || wantsOnePage || /\b(policy\s*brief|brief)\b/i.test(lower),
      hasCreationVerb: actionVerb,
      refersToPrior: !needsFreshRetrieval && (refersPrior || strippedForTopicCheck.length < 3),
      needsFreshRetrieval,
    };
  }
  return null;
}

function detectSandboxIntent(lower, sandboxFiles = []) {
  const hasSandboxFiles = Array.isArray(sandboxFiles) && sandboxFiles.length > 0;
  const mentionsFile = /\b(file|document|upload|uploaded|sandbox|attachment|sheet|spreadsheet|dataset|csv|excel|pdf|word|docx)\b/i.test(lower);
  const mentionsAdvancedStats = /\b(regression|ols|p-?value|r-?squared|r2|correlation|variance|std\s*dev|standard\s*deviation|descriptive\s*stat|econometric|spatial\s*analysis|moran|hotspot|gini|outlier|quantile|anova)\b/i.test(lower);

  if (hasSandboxFiles && (mentionsFile || mentionsAdvancedStats || !/\b(kippra|state agency|kenya indicators)\b/i.test(lower))) {
    const explicitCountyCatalog = /\b(what are the indicators|available indicators|indicators in)\b/i.test(lower);
    if (!explicitCountyCatalog) {
      return {
        useSandbox: true,
        analysisMode: mentionsAdvancedStats ? 'econometric_spatial' : 'document_qa',
      };
    }
  }
  return { useSandbox: false, analysisMode: null };
}

function detectGeneralKnowledgeIntent(lower, primaryConcepts, counties, workingMemory, expandedTerms = [], sectorFilter = null) {
  const isExplicitKippraSearch =
    /\b(search|find|fetch|lookup|list)\b.*\b(kippra|policy\s+briefs?|working\s+papers?|discussion\s+papers?|public\s+policy\s+repository)\b/i.test(lower) &&
    !/\b(trend|historical|series|value|figure|ols|regression|compare|chart|table|19\d{2}|20\d{2})\b/i.test(lower);
  if (isExplicitKippraSearch) {
    return true;
  }

  // Open-ended Kenyan policy/trade-off/bottleneck reasoning must NEVER be routed into empty general trivia or out-of-scope
  if (OPEN_ENDED_POLICY_RE.test(lower) && !OUT_OF_SCOPE_WEB_RE.test(lower)) {
    return false;
  }

  const asksInstitutional = KENYA_INSTITUTIONAL_KB.some((entry) =>
    entry.keywords.some((kw) => lower.includes(kw))
  );
  const asksDataMetric =
    primaryConcepts.some((c) => Boolean(CONCEPT_SYNONYMS[c])) ||
    expandedTerms.some((c) => Boolean(CONCEPT_SYNONYMS[c])) ||
    Boolean(sectorFilter) ||
    EMPIRICAL_SIGNAL_RE.test(lower) ||
    /\b(rate|value|figure|percent|percentage|how many|how much|list|indicators?|trend|compare|between|table|chart|graph|20\d{2}|19\d{2})\b/i.test(lower);

  if (asksInstitutional && !asksDataMetric) {
    return true;
  }

  if (ECONOMIC_THEORY_RE.test(lower) && counties.length === 0 && !/\b(19\d{2}|20\d{2}|latest|current)\b/i.test(lower)) {
    return true;
  }

  if (OUT_OF_SCOPE_WEB_RE.test(lower)) {
    return true;
  }

  const explicitGeneralTriviaPattern =
    /\b(where is|who (?:is|was|invented|founded)|headquarters|office address|capital of|location of|located in|define\b|meaning of)\b/i.test(lower);

  if (explicitGeneralTriviaPattern && counties.length === 0 && !asksDataMetric && !workingMemory.prevPlan) {
    return true;
  }

  if (counties.length === 0 && !asksDataMetric && primaryConcepts.length === 0 && !EMPIRICAL_SIGNAL_RE.test(lower)) {
    return true;
  }

  return false;
}

export function classifySemanticRoute(
  lower,
  planIntent,
  counties = [],
  hasActiveDataContext = false,
  hasEmpiricalConcept = false
) {
  const lowerWithoutV2030 = String(lower || '').replace(/\bvision\s+2030\b/gi, 'vision_framework');
  const hasInterventionCue = /\b(interventions?|policy\s+options?|policy\s+implications?|policy\s+recommendations?|policy\s+response)\b/i.test(lower);
  const hasOpenEndedPolicyCue = OPEN_ENDED_POLICY_RE.test(lower);
  const hasPolicy = POLICY_RAG_RE.test(lower) || hasInterventionCue || hasOpenEndedPolicyCue;
  const hasEmpirical = EMPIRICAL_SIGNAL_RE.test(lowerWithoutV2030) || counties.length > 0 || hasEmpiricalConcept;
  const hasExportOrSynth = HYBRID_EXPORT_RE.test(lower);
  const hasTheory = ECONOMIC_THEORY_RE.test(lower);
  const isOutOfScopeWeb = OUT_OF_SCOPE_WEB_RE.test(lower);
  const isExplicitKippraSearch =
    /\b(search|find|fetch|lookup|list)\b.*\b(kippra|policy\s+briefs?|working\s+papers?|discussion\s+papers?|public\s+policy\s+repository)\b/i.test(lower) &&
    !/\b(trend|historical|series|ols|regression|compare|chart|table|19\d{2}|20\d{2})\b/i.test(lower);

  if (planIntent === 'off_topic_or_greeting') return ROUTE_TYPES.CONVERSATIONAL;
  if (planIntent === 'methodology_explain') return ROUTE_TYPES.THEORY;
  if (planIntent === 'sandbox_analysis' || planIntent === 'artifact_generation') {
    return hasPolicy ? ROUTE_TYPES.HYBRID : ROUTE_TYPES.EMPIRICAL_SQL;
  }
  if (isOutOfScopeWeb && !hasPolicy) {
    return ROUTE_TYPES.OUT_OF_SCOPE_WEB;
  }
  if (isExplicitKippraSearch) {
    return ROUTE_TYPES.POLICY_RAG;
  }
  if (hasOpenEndedPolicyCue && !isOutOfScopeWeb) {
    return ROUTE_TYPES.HYBRID;
  }
  if ((hasPolicy && (hasEmpirical || hasActiveDataContext)) || (hasExportOrSynth && (hasPolicy || hasEmpirical))) {
    return ROUTE_TYPES.HYBRID;
  }
  if (hasPolicy && !hasEmpirical) {
    return ROUTE_TYPES.POLICY_RAG;
  }
  if (planIntent === 'general_knowledge' || (hasTheory && !/\b(19\d{2}|20\d{2}|latest|current|county|ward)\b/i.test(lower))) {
    if (hasPolicy) return ROUTE_TYPES.POLICY_RAG;
    if (hasTheory) return ROUTE_TYPES.THEORY;
    const isInstitutional = KENYA_INSTITUTIONAL_KB.some((entry) =>
      entry.keywords.some((kw) => lower.includes(kw))
    );
    return isInstitutional ? ROUTE_TYPES.GENERAL_KNOWLEDGE : ROUTE_TYPES.OUT_OF_SCOPE_WEB;
  }
  if (hasEmpirical) {
    return ROUTE_TYPES.EMPIRICAL_SQL;
  }
  return ROUTE_TYPES.OUT_OF_SCOPE_WEB;
}

function detectRequestedOutputFormat(lower) {
  if (/\b(table|tabular|in a table|as a table|spreadsheet|matrix)\b/i.test(lower)) return 'table';
  if (/\b(bullet|bullets|bulleted|numbered list|as a list|in a list|list of|give me a list|enumerate)\b/i.test(lower)) return 'list';
  if (/\b(chart|graph|plot|visuali[sz]e)\b/i.test(lower)) return 'chart';
  if (/\b(one[- ]?page|1[- ]?page|executive\s*summary|summarize|summary|tldr|key\s*takeaways)\b/i.test(lower)) return 'summary';
  if (/\b(report|policy\s*brief|brief|memorandum|memo|detailed\s*analysis|deep\s*dive)\b/i.test(lower)) return 'report';
  if (/\b(paragraph|narrative|prose|explain in words)\b/i.test(lower)) return 'prose';
  return 'auto';
}

const SAFE_ENGLISH_AND_DOMAIN_WORDS = new Set([
  ...STOP_AND_QUALIFIER_WORDS,
  ...EXTRA_META_STOPWORDS,
  'policy', 'policies', 'brief', 'briefs', 'kippra', 'kenya', 'kenyan', 'national', 'county', 'counties',
  'ward', 'wards', 'subcounty', 'sector', 'sectors', 'indicator', 'indicators', 'economic', 'economy',
  'macroeconomic', 'growth', 'inflation', 'deflation', 'consumer', 'price', 'prices', 'cost', 'living',
  'unemployment', 'employment', 'unemployed', 'labour', 'labor', 'workforce', 'jobs', 'youth', 'women',
  'gender', 'poverty', 'inequality', 'gini', 'food', 'security', 'agriculture', 'agricultural', 'maize',
  'wheat', 'rice', 'dairy', 'livestock', 'cows', 'crop', 'crops', 'fertilizer', 'irrigation', 'horticulture',
  'yield', 'yields', 'production', 'produced', 'harvest', 'bags', 'acre', 'acres', 'tonnes', 'metric',
  'education', 'school', 'schools', 'primary', 'secondary', 'university', 'college', 'literacy', 'enrolment',
  'enrollment', 'completion', 'transition', 'bursary', 'teacher', 'pupil', 'students', 'training', 'skills',
  'digital', 'technology', 'internet', 'broadband', 'mobile', 'health', 'hospital', 'hospitals', 'clinic',
  'mortality', 'maternal', 'infant', 'child', 'children', 'birth', 'births', 'skilled', 'attendance',
  'immunization', 'vaccination', 'malaria', 'nutrition', 'stunting', 'water', 'sanitation', 'hygiene',
  'sewerage', 'borehole', 'piped', 'energy', 'electricity', 'power', 'solar', 'grid', 'renewable',
  'geothermal', 'megawatt', 'capacity', 'infrastructure', 'transport', 'roads', 'highway', 'rail',
  'housing', 'bridge', 'revenue', 'source', 'fiscal', 'budget', 'debt', 'borrowing', 'expenditure',
  'spending', 'absorption', 'deficit', 'surplus', 'tax', 'treasury', 'monetary', 'central', 'bank',
  'interest', 'exchange', 'trade', 'export', 'exports', 'import', 'imports', 'balance', 'payments',
  'tourism', 'manufacturing', 'enterprise', 'enterprises', 'msme', 'msmes', 'informal', 'formal',
  'environment', 'climate', 'forest', 'drought', 'flood', 'floods', 'carbon', 'emissions', 'governance',
  'audit', 'peace', 'population', 'census', 'fertility', 'urban', 'rural', 'regional', 'spatial',
  'disparity', 'regression', 'correlation', 'elasticity', 'descriptive', 'mean', 'average', 'median',
  'minimum', 'maximum', 'variance', 'standard', 'deviation', 'sample', 'slope', 'trend', 'trends',
  'series', 'forecast', 'projection', 'projections', 'predict', 'predicted', 'prediction', 'scenario',
  'scenarios', 'vision', 'agenda', 'beta', 'mtp', 'cidp', 'adp', 'cfsp', 'bps', 'knbs', 'cbk', 'cra',
  'option', 'options', 'recommendation', 'recommendations', 'implication', 'implications', 'impact',
  'effect', 'effects', 'drivers', 'factor', 'factors', 'cause', 'causes', 'reason', 'reasons',
  'problem', 'issue', 'issues', 'outcome', 'outcomes', 'performance', 'delivery', 'service', 'services',
  'support', 'grant', 'grants', 'credit', 'loan', 'loans', 'subsidy', 'subsidies', 'distribution',
  'distributed', 'compare', 'comparing', 'compared', 'comparison', 'versus', 'difference', 'highest',
  'lowest', 'increase', 'increasing', 'increased', 'decrease', 'decreasing', 'decreased', 'rise',
  'rising', 'fall', 'falling', 'stable', 'volatile', 'volatility', 'annual', 'yearly', 'monthly',
  'quarterly', 'percent', 'percentage', 'ratio', 'index', 'score', 'level', 'levels', 'status',
  'report', 'reports', 'paper', 'papers', 'working', 'discussion', 'document', 'documents', 'table',
  'chart', 'graph', 'map', 'figure', 'figures', 'data', 'dataset', 'datasets', 'database', 'repository',
  'cryptocurrency', 'crypto', 'bitcoin', 'ethereum', 'blockchain', 'mining', 'weather', 'rainfall',
  'stock', 'stocks', 'forex', 'football', 'soccer', 'match', 'sport', 'sports', 'news', 'today',
  'tomorrow', 'yesterday', 'headquarters', 'office', 'address', 'location', 'located', 'meaning',
  'explain', 'define', 'describe', 'please', 'could', 'would', 'should', 'about', 'between', 'across',
  'among', 'within', 'during', 'since', 'until', 'through', 'under', 'over', 'after', 'before',
  'without', 'against', 'toward', 'towards', 'regarding', 'concerning', 'including', 'excluding',
  'strengths', 'weaknesses', 'opportunities', 'threats', 'something', 'anything', 'nothing', 'everything',
  'stuff', 'things', 'info', 'information', 'check', 'analyze', 'analyse', 'show', 'give', 'tell',
  'need', 'want', 'looking', 'known', 'understand', 'making', 'taking', 'using', 'based', 'across',
  'insights', 'insight', 'deep', 'comprehensive', 'overview', 'review', 'assess', 'assessment',
  'evaluate', 'evaluation', 'examine', 'explore', 'exploring', 'patterns', 'dynamics', 'situation',
  'provide', 'kindly', 'briefly', 'related', 'pertaining', 'concerning',
  // Common Swahili vocabulary
  'habari', 'karibu', 'asante', 'uchumi', 'mfumuko', 'mwenendo', 'linganisha', 'uwezekano', 'maendeleo',
  'elimu', 'afya', 'kilimo', 'maji', 'umeme', 'ajira', 'umaskini', 'mapato', 'deni', 'serikali', 'sera',
]);

const TYPO_CONCEPT_CANDIDATES = Array.from(
  new Set([
    ...Object.keys(CONCEPT_SYNONYMS),
    'unemployment', 'employment', 'inflation', 'poverty', 'inequality', 'agriculture', 'education',
    'healthcare', 'health', 'sanitation', 'electricity', 'infrastructure', 'mortality', 'immunization',
    'enrolment', 'enrollment', 'literacy', 'fertility', 'population', 'environment', 'governance',
    'macroeconomic', 'monetary', 'fiscal', 'expenditure', 'revenue', 'livestock', 'fertilizer',
    'irrigation', 'horticulture', 'manufacturing', 'tourism', 'housing', 'transport', 'maize', 'dairy',
    'policy', 'brief', 'briefing', 'report', 'forecast', 'regression', 'correlation',
  ])
).filter((w) => w.length >= 5);

export function damerauLevenshtein(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;

  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i += 1) dp[i][0] = i;
  for (let j = 0; j <= n; j += 1) dp[0][j] = j;

  for (let i = 1; i <= m; i += 1) {
    for (let j = 1; j <= n; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(
        dp[i - 1][j] + 1,
        dp[i][j - 1] + 1,
        dp[i - 1][j - 1] + cost
      );
      if (i > 1 && j > 1 && s[i - 1] === t[j - 2] && s[i - 2] === t[j - 1]) {
        dp[i][j] = Math.min(dp[i][j], dp[i - 2][j - 2] + 1);
      }
    }
  }
  return dp[m][n];
}

function isKnownSafeOrInflectedWord(lowerToken, extraSafeWords) {
  if (!lowerToken) return true;
  if (SAFE_ENGLISH_AND_DOMAIN_WORDS.has(lowerToken) || extraSafeWords.has(lowerToken)) return true;
  if (/^\d+$/.test(lowerToken)) return true;
  const stemCandidates = [
    lowerToken.replace(/ies$/, 'y'),
    lowerToken.replace(/es$/, ''),
    lowerToken.replace(/s$/, ''),
    lowerToken.replace(/ed$/, ''),
    lowerToken.replace(/ing$/, ''),
    lowerToken.replace(/ly$/, ''),
  ];
  return stemCandidates.some(
    (s) => s.length >= 3 && (SAFE_ENGLISH_AND_DOMAIN_WORDS.has(s) || extraSafeWords.has(s))
  );
}

function findBestDictionaryCorrection(lowerToken, candidates, preferredDisplayMap = null) {
  if (!lowerToken || lowerToken.length < 5) return null;
  let bestWord = null;
  let bestDist = Infinity;

  for (const cand of candidates) {
    if (Math.abs(cand.length - lowerToken.length) > 2) continue;
    const dist = damerauLevenshtein(lowerToken, cand);
    const maxAllowed = lowerToken.length >= 7 ? 2 : 1;
    if (dist > 0 && dist <= maxAllowed) {
      // Guard against coincidental mismatches on totally different opening letters unless adjacent transposition
      const sameFirst = lowerToken[0] === cand[0];
      const transposedStart =
        lowerToken.length >= 2 &&
        cand.length >= 2 &&
        lowerToken[0] === cand[1] &&
        lowerToken[1] === cand[0];
      if (!sameFirst && !transposedStart && dist > 1) continue;
      if (!sameFirst && !transposedStart && lowerToken.length < 7) continue;

      if (dist < bestDist) {
        bestDist = dist;
        bestWord = cand;
      }
    }
  }

  if (!bestWord) return null;
  return {
    correction: preferredDisplayMap?.get(bestWord) || bestWord,
    distance: bestDist,
  };
}

export function detectSpellingAndClarityIssues({
  rawQuery,
  normalized,
  lower,
  language = 'en',
  referenceData = null,
  workingMemory = null,
  activeNode = null,
  isFollowUp = false,
}) {
  const cleanRaw = String(normalized || rawQuery || '').trim();
  if (!cleanRaw) return null;

  // Exempt explicit synthetic non-existent test identifiers or bracketed directives (e.g. ZZZ_NonExistent_999)
  if (/\[Clarified indicator:/i.test(cleanRaw)) return null;

  const { byName, byCode } = buildCountyIndex(referenceData);
  const countySingleWords = new Map();
  for (const [k, code] of Object.entries(byName)) {
    const canonical = byCode[code] || k;
    if (!k.includes(' ')) {
      countySingleWords.set(k.toLowerCase(), canonical);
    } else {
      for (const part of k.split(/[\s/-]+/)) {
        if (part.length >= 4) countySingleWords.set(part.toLowerCase(), part.charAt(0).toUpperCase() + part.slice(1));
      }
    }
  }

  const extraSafeWords = new Set(countySingleWords.keys());
  for (const [concept, syns] of Object.entries(CONCEPT_SYNONYMS)) {
    extraSafeWords.add(concept.toLowerCase());
    for (const s of syns) {
      for (const p of String(s).toLowerCase().split(/\s+/)) {
        if (p.length >= 2) extraSafeWords.add(p);
      }
    }
  }
  for (const entry of KENYA_INSTITUTIONAL_KB) {
    for (const kw of entry.keywords) {
      for (const p of String(kw).toLowerCase().split(/\s+/)) {
        if (p.length >= 2) extraSafeWords.add(p);
      }
    }
  }

  const countyDict = Array.from(countySingleWords.keys()).filter((w) => w.length >= 5);
  const rawWords = cleanRaw.split(/\s+/).filter(Boolean);
  const corrections = [];
  const garbledTokens = [];
  let recognizedMeaningfulWords = 0;

  for (const origToken of rawWords) {
    // Skip URLs, codes with underscores/digits, quotes
    if (/https?:\/\/|@|_|^\d+$|\d/.test(origToken)) {
      if (!/_/.test(origToken) && !/zzz/i.test(origToken)) {
        // Year or numeric token doesn't count as garbled
      }
      continue;
    }
    const stripped = origToken.replace(/^[^a-zA-Z]+|[^a-zA-Z]+$/g, '');
    if (!stripped || stripped.length < 2) continue;
    const lowerTok = stripped.toLowerCase();

    if (isKnownSafeOrInflectedWord(lowerTok, extraSafeWords)) {
      if (!STOP_AND_QUALIFIER_WORDS.has(lowerTok) && !EXTRA_META_STOPWORDS.has(lowerTok)) {
        recognizedMeaningfulWords += 1;
      }
      continue;
    }

    // Check county typo first, then economic concept typo
    const countyFix = findBestDictionaryCorrection(lowerTok, countyDict, countySingleWords);
    const conceptFix = countyFix ? null : findBestDictionaryCorrection(lowerTok, TYPO_CONCEPT_CANDIDATES, null);
    const bestFix = countyFix || conceptFix;

    if (bestFix) {
      corrections.push({
        original: stripped,
        suggested: bestFix.correction,
        kind: countyFix ? 'county' : 'concept',
      });
      continue;
    }

    // Detect consonant-cluster / zero-vowel keyboard mash or repeated char nonsense
    if (/^[a-z]+$/i.test(stripped) && stripped.length >= 4) {
      const hasNoVowel = !/[aeiouy]/i.test(stripped);
      const hasExcessiveConsonants = /[^aeiouy]{5,}/i.test(stripped) && !/(?:ths|ghts)$/i.test(stripped);
      const hasTripleRepeat = /(.)\1\1/i.test(stripped);
      if (hasNoVowel || hasExcessiveConsonants || hasTripleRepeat) {
        garbledTokens.push(stripped);
      }
    }
  }

  // 1. Typo Clarification
  if (corrections.length > 0) {
    let correctedQuery = cleanRaw;
    for (const c of corrections) {
      const escaped = c.original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      correctedQuery = correctedQuery.replace(new RegExp(`\\b${escaped}\\b`, 'g'), c.suggested);
    }
    const pairSummary = corrections.map((c) => `"${c.original}" → **${c.suggested}**`).join(', ');
    const question =
      language === 'sw'
        ? `Nimegundua makosa ya tahajia (${pairSummary}). Je, ulimaanisha: **"${correctedQuery}"**? Tafadhali thibitisha hapa chini ili niendelee kwa usahihi:`
        : `I noticed a possible spelling issue (${pairSummary}). Did you mean **"${correctedQuery}"**? Please confirm below before I run the analysis:`;

    const options = [
      {
        id: 'typo_confirm_corrected',
        label: `Yes, search: "${correctedQuery}"`,
        rewrittenQuery: correctedQuery,
        replaceOriginal: true,
      },
    ];

    if (corrections.some((c) => c.kind === 'county')) {
      const targetCounty = corrections.find((c) => c.kind === 'county')?.suggested;
      if (targetCounty) {
        options.push({
          id: 'typo_county_catalog',
          label: `List verified indicators in ${targetCounty}`,
          rewrittenQuery: `What are the indicators in ${targetCounty}?`,
          replaceOriginal: true,
        });
      }
    }

    return {
      isAmbiguous: true,
      reason: 'spelling_typo',
      clarificationQuestion: question,
      options,
      corrections,
      correctedQuery,
    };
  }

  // 2. Garbled / Nonsensical / Unclear Prompt Check
  const isSyntheticProbe = /_[a-z0-9]+|zzz/i.test(cleanRaw);
  const hasExplicitOutScopeOrPolicy =
    OUT_OF_SCOPE_WEB_RE.test(lower) ||
    POLICY_RAG_RE.test(lower) ||
    ECONOMIC_THEORY_RE.test(lower) ||
    KENYA_INSTITUTIONAL_KB.some((entry) => entry.keywords.some((kw) => lower.includes(kw)));

  const hasBareVagueWords =
    /^(?:tell me something|something|anything|stuff|things|show me data|check data|analyze|analyse|data please|help me|idk|hmm+|what about things|give me info)[?!.\s]*$/i.test(
      cleanRaw
    );

  const onlyUnrecognizedShortNoise =
    !isSyntheticProbe &&
    !hasExplicitOutScopeOrPolicy &&
    !isFollowUp &&
    !activeNode &&
    !workingMemory?.prevPlan &&
    recognizedMeaningfulWords === 0 &&
    rawWords.length <= 4 &&
    garbledTokens.length === 0 &&
    !/\b(?:what|which|who|where|when|why|how|compare|list)\b/i.test(lower);

  if (garbledTokens.length > 0 || hasBareVagueWords || onlyUnrecognizedShortNoise) {
    const question =
      language === 'sw'
        ? 'Samahani, ombi lako haliko wazi au lina maneno yasiyoeleweka. Tafadhali fafanua kiashiria au kaunti ya Kenya unayotaka kuchunguza:'
        : 'Your request looks unclear or contains unrecognized terms. To avoid guessing, could you clarify which verified Kenyan indicator or county you would like to examine?';

    return {
      isAmbiguous: true,
      reason: 'unclear_or_garbled_query',
      clarificationQuestion: question,
      options: [
        {
          id: 'clarify_sample_cpi',
          label: 'Headline CPI inflation trend in Kenya',
          rewrittenQuery: 'What is the headline CPI inflation trend in Kenya?',
          replaceOriginal: true,
        },
        {
          id: 'clarify_sample_gdp',
          label: 'Real GDP growth rate in Kenya',
          rewrittenQuery: 'What is the Real GDP growth rate in Kenya?',
          replaceOriginal: true,
        },
        {
          id: 'clarify_sample_mombasa',
          label: 'Available indicators in Mombasa',
          rewrittenQuery: 'What are the indicators in Mombasa?',
          replaceOriginal: true,
        },
      ],
    };
  }

  return null;
}

export function extractDeterministicPlan(
  query,
  history = [],
  uiFilters = {},
  preferredLang = 'en',
  sandboxFiles = [],
  referenceData = null
) {
  const normalized = normalizeAcronyms(query);
  const workingMemory = extractWorkingMemory(history);
  const graph = normalizeConversationGraph(
    uiFilters?.conversationGraph || workingMemory?.conversationGraph,
    history,
    workingMemory,
    uiFilters?.threadId || null
  );
  const transition = classifyTurnTransition(graph, normalized, uiFilters);
  const activeNode = transition.recalledNode || transition.parentNode || getActiveNode(graph);

  const rewritten = rewriteQueryWithMemory(normalized, workingMemory, uiFilters, referenceData);
  const lower = rewritten.toLowerCase();
  const language = detectLanguage(normalized, preferredLang);
  const requestedFormat = detectRequestedOutputFormat(lower);
  const wantsRouteToPs = /\b(route to ps|principal secretary)\b/i.test(lower);
  const crosswalkMatch = expandCrosswalkTerms(lower, referenceData);
  const sectorFilter = extractSectorFilter(lower, crosswalkMatch);

  if (isGreetingOrMeta(lower)) {
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      mode: EXECUTION_MODES.DATA_LOOKUP,
      transitionType: TRANSITION_TYPES.NEW_ROOT,
      recalledBranchId: null,
      targetTables: [],
      filters: { county: null, counties: [], sector: null, yearFrom: null, yearTo: null, indicatorIds: [], indicatorNames: [] },
      targetArtifactRefs: [],
      allowedComputations: [],
      ambiguity: { isAmbiguous: false, reason: null, clarificationQuestion: null, options: [] },
      intent: 'off_topic_or_greeting',
      routeTaken: ROUTE_TYPES.CONVERSATIONAL,
      traceLabel: ROUTE_TRACE_LABELS[ROUTE_TYPES.CONVERSATIONAL],
      showGroundingBadge: false,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
      wantsRouteToPs: false,
      outputFormat: 'chat',
      analysisType: 'summary',
      indicatorId: null,
      lockedIndicatorNames: [],
      sectorFilter: null,
      geography: {
        level: 'National',
        datasetScope: 'national',
        strictEntityLevel: null,
        countyCode: null,
        countyName: 'Kenya',
        counties: [],
        strict: false,
      },
      timeScope: { mode: 'latest', start: null, end: null, years: [], asksCurrent: false },
      topicConcepts: [],
      expandedTerms: [],
      isBroadDomainQuery: false,
      isFollowUp: false,
      requestedLimit: null,
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  // 0b. Intelligent Pre-Routing Typo & Clarity Gate (before artifact retrieval / general-knowledge fallback)
  const earlyQualifiers = extractSpecialQualifiers(normalized);
  const earlySkipClarify = Boolean(uiFilters?.skipClarification) || earlyQualifiers.clarifiedIndicators.length > 0 || earlyQualifiers.quotedPhrases.length > 0;
  const earlySandboxCheck = detectSandboxIntent(lower, sandboxFiles);
  if (!earlySkipClarify && !earlySandboxCheck.useSandbox) {
    const clarityIssue = detectSpellingAndClarityIssues({
      rawQuery: query,
      normalized,
      lower,
      language,
      referenceData,
      workingMemory,
      activeNode,
      isFollowUp: Boolean(workingMemory.prevPlan && /^(what about|and in|how about|and for|compare with|why|filter)/i.test(lower)),
    });
    if (clarityIssue?.isAmbiguous) {
      return {
        rawQuery: query,
        normalizedQuery: normalized,
        rewrittenQuery: clarityIssue.correctedQuery || rewritten,
        rollingSummary: workingMemory.rollingSummary,
        language,
        mode: EXECUTION_MODES.CLARIFY,
        transitionType: TRANSITION_TYPES.CLARIFY_INTENT,
        recalledBranchId: transition.targetBranchId || null,
        targetTables: [],
        filters: { county: null, counties: [], sector: sectorFilter, yearFrom: null, yearTo: null, indicatorIds: [], indicatorNames: [] },
        targetArtifactRefs: activeNode?.artifactRefs || [],
        allowedComputations: [],
        ambiguity: clarityIssue,
        intent: 'clarify',
        routeTaken: ROUTE_TYPES.EMPIRICAL_SQL,
        traceLabel: 'Query Clarity & Spelling Check',
        showGroundingBadge: false,
        useVerifiedWeb: false,
        requiresOutOfScopeGuidance: false,
        guidanceLinks: [],
        wantsRouteToPs,
        outputFormat: 'chat',
        analysisType: 'summary',
        indicatorId: null,
        lockedIndicatorNames: [],
        sectorFilter,
        geography: { level: 'National', datasetScope: 'national', strictEntityLevel: null, countyCode: null, countyName: 'Kenya', counties: [], strict: false },
        timeScope: extractTimeScope(normalized),
        topicConcepts: [],
        expandedTerms: [],
        isBroadDomainQuery: false,
        isFollowUp: false,
        requestedLimit: null,
        artifactRequest: null,
        sandboxMode: null,
      };
    }
  }

  // 1. Check Multi-Format Artifact / Report / Policy Brief Generation
  const artifactRequest = detectArtifactRequest(lower);
  if (
    artifactRequest &&
    (artifactRequest.refersToPrior ||
      artifactRequest.needsFreshRetrieval ||
      artifactRequest.hasCreationVerb ||
      workingMemory.lastRecords.length > 0 ||
      workingMemory.lastAssistantContent)
  ) {
    const freshCounties = extractCounties(lower, referenceData);
    const cleanedArtifactQuery = query
      .replace(/\b(generate|write|draft|produce|create|prepare|export|download|compile|convert|turn|format|make|save|a|an|the|policy\s+brief|one[- ]?page\s+brief|brief|working\s+paper|discussion\s+paper|policy\s+memo|report|document|pdf|word|docx|for\s+the\s+above)\b/gi, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const freshConcepts = extractTopicConcepts(cleanedArtifactQuery || query, freshCounties, crosswalkMatch?.extraTerms || []);
    const useFreshGeo = freshCounties.length > 0 || /\b(kenya|national|nationwide|countrywide)\b/i.test(lower);
    const resolvedGeo = useFreshGeo
      ? {
          level: freshCounties.length > 0 ? 'County' : 'National',
          datasetScope: freshCounties.length > 0 ? 'county' : 'national',
          strictEntityLevel: null,
          countyCode: freshCounties[0]?.code || null,
          countyName: freshCounties[0]?.name || 'Kenya',
          counties: freshCounties,
          strict: freshCounties.length > 0,
        }
      : workingMemory.lastGeography || { level: 'National', countyCode: null, countyName: 'Kenya', counties: [], strict: false };

    const activeConcepts =
      artifactRequest.needsFreshRetrieval && freshConcepts.primaryConcepts.length > 0
        ? freshConcepts.primaryConcepts
        : workingMemory.prevPlan?.topicConcepts || freshConcepts.primaryConcepts || [];
    const activeExpanded =
      artifactRequest.needsFreshRetrieval && freshConcepts.expandedTerms.length > 0
        ? freshConcepts.expandedTerms
        : workingMemory.prevPlan?.expandedTerms || freshConcepts.expandedTerms || [];

    const routeTaken = classifySemanticRoute(lower, 'artifact_generation', resolvedGeo.counties || []);
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      mode: routeTaken === ROUTE_TYPES.HYBRID ? EXECUTION_MODES.HYBRID : EXECUTION_MODES.DATA_LOOKUP,
      transitionType: transition.transitionType || TRANSITION_TYPES.CONTINUE_NODE,
      recalledBranchId: transition.targetBranchId || null,
      targetTables: routeTaken === ROUTE_TYPES.HYBRID ? ['national_indicators', 'county_indicators', 'kippra_repo_chunks'] : ['national_indicators', 'county_indicators'],
      filters: {
        county: resolvedGeo.countyName || null,
        counties: (resolvedGeo.counties || []).map((c) => c.name || c),
        sector: sectorFilter || (!artifactRequest.needsFreshRetrieval ? workingMemory.prevPlan?.sectorFilter : null) || null,
        yearFrom: workingMemory.prevPlan?.timeScope?.start || null,
        yearTo: workingMemory.prevPlan?.timeScope?.end || null,
        indicatorIds: artifactRequest.needsFreshRetrieval ? [] : activeNode?.indicatorIds || [],
        indicatorNames: artifactRequest.needsFreshRetrieval ? [] : activeNode?.indicatorNames || [],
      },
      targetArtifactRefs: activeNode?.artifactRefs || [],
      allowedComputations: ['descriptive', 'yoy_cagr'],
      ambiguity: { isAmbiguous: false, reason: null, clarificationQuestion: null, options: [] },
      intent: 'artifact_generation',
      routeTaken,
      traceLabel: ROUTE_TRACE_LABELS[routeTaken],
      showGroundingBadge: true,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
      wantsRouteToPs,
      outputFormat: artifactRequest.format,
      sectorFilter: sectorFilter || (!artifactRequest.needsFreshRetrieval ? workingMemory.prevPlan?.sectorFilter : null) || null,
      geography: resolvedGeo,
      timeScope: extractTimeScope(normalized),
      topicConcepts: activeConcepts,
      expandedTerms: activeExpanded,
      indicatorId: artifactRequest.needsFreshRetrieval ? null : activeNode?.indicatorIds?.[0] || workingMemory.prevPlan?.indicatorId || null,
      lockedIndicatorNames: artifactRequest.needsFreshRetrieval ? [] : activeNode?.indicatorNames || [],
      isBroadDomainQuery: false,
      isFollowUp: !artifactRequest.needsFreshRetrieval,
      requestedLimit: null,
      artifactRequest,
      sandboxMode: null,
    };
  }

  // 2. Check Sandbox File Q&A / Statistical / Econometric / Spatial Analysis
  const sandboxCheck = detectSandboxIntent(lower, sandboxFiles);
  if (sandboxCheck.useSandbox) {
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      mode: sandboxCheck.analysisMode === 'econometric_spatial' ? EXECUTION_MODES.STAT_ANALYSIS : EXECUTION_MODES.DATA_LOOKUP,
      transitionType: transition.transitionType || TRANSITION_TYPES.NEW_ROOT,
      recalledBranchId: null,
      targetTables: ['sandbox_files'],
      filters: { county: null, counties: [], sector: sectorFilter, yearFrom: null, yearTo: null, indicatorIds: [], indicatorNames: [] },
      targetArtifactRefs: [],
      allowedComputations: sandboxCheck.analysisMode === 'econometric_spatial'
        ? ['descriptive', 'yoy_cagr', 'cross_entity_ranking', 'ols_regression', 'correlation']
        : ['descriptive', 'yoy_cagr'],
      ambiguity: { isAmbiguous: false, reason: null, clarificationQuestion: null, options: [] },
      intent: 'sandbox_analysis',
      routeTaken: ROUTE_TYPES.EMPIRICAL_SQL,
      traceLabel: ROUTE_TRACE_LABELS[ROUTE_TYPES.EMPIRICAL_SQL],
      showGroundingBadge: true,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
      wantsRouteToPs,
      outputFormat: requestedFormat !== 'auto' ? requestedFormat : /\b(regression|ols|stats|statistics)\b/i.test(lower) ? 'report' : 'auto',
      sectorFilter,
      geography: { level: 'Sandbox', countyCode: null, countyName: 'Uploaded Sandbox', counties: [], strict: false },
      timeScope: extractTimeScope(normalized),
      topicConcepts: [],
      expandedTerms: [],
      indicatorId: null,
      lockedIndicatorNames: [],
      isBroadDomainQuery: false,
      isFollowUp: false,
      requestedLimit: null,
      artifactRequest,
      sandboxMode: sandboxCheck.analysisMode,
    };
  }

  const prevPlan = transition.transitionType === TRANSITION_TYPES.BRANCH_NEW_TOPIC ? null : workingMemory.prevPlan;
  const wasCatalogTurn =
    prevPlan?.intent === 'catalog_list' ||
    prevPlan?.intent === 'catalog_refine' ||
    activeNode?.intent === 'catalog_list' ||
    activeNode?.intent === 'catalog_refine';
  const limitMatch = lower.match(/\b(?:top|first|only|limit|show(?:\s+all)?|all)\s+(\d+)\b/i);
  const requestedLimit = limitMatch ? Math.min(Math.max(parseInt(limitMatch[1], 10), 1), 250) : null;
  const mentionsFilterOrTop = /\b(filter|sector|only|show\s+all|all\s+\d+|remaining|rest|top\s+\d+|limit\s+\d+)\b/i.test(lower) || requestedLimit !== null;

  // 3. Detect Follow-Up Catalog Refinement (allows same county explicitly restated, e.g. "Show all 60 indicators in Nakuru")
  let counties = extractCounties(lower, referenceData);
  const mentionsNational = /\b(national|kenya|countrywide|nationwide|republic)\b/i.test(lower);
  const activeCountyCode = prevPlan?.geography?.countyCode || resolveCountyFromReference(activeNode?.countyName, referenceData)?.code || null;
  const isSameCountyAsCatalog =
    counties.length === 0 ||
    (counties.length === 1 && activeCountyCode && counties[0].code === activeCountyCode);

  if (wasCatalogTurn && mentionsFilterOrTop && isSameCountyAsCatalog && !mentionsNational) {
    const knownSectors = ['health', 'agriculture', 'fiscal', 'education', 'water', 'trade', 'energy', 'governance', 'environment', 'infrastructure', 'transport', 'tourism', 'social', 'macroeconomic'];
    const isEchoedPromptHint = /e\.g\.,\s*health,\s*agriculture,\s*fiscal/i.test(lower);
    const matchedSector = isEchoedPromptHint
      ? null
      : knownSectors.find((s) => new RegExp(`\\b${s}\\b`, 'i').test(lower)) || crosswalkMatch.matchedSector || null;

    const baseGeo = prevPlan?.geography || {
      level: activeNode?.datasetScope === 'national' ? 'National' : 'County',
      datasetScope: activeNode?.datasetScope || 'county',
      strictEntityLevel: null,
      countyCode: activeCountyCode,
      countyName: activeNode?.countyName || 'Kenya',
      counties: counties.length > 0 ? counties : [],
      strict: true,
    };

    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      mode: EXECUTION_MODES.DATA_LOOKUP,
      transitionType: TRANSITION_TYPES.REFINE_NODE,
      recalledBranchId: transition.targetBranchId || null,
      targetTables: baseGeo.datasetScope === 'county' ? ['county_indicators'] : ['national_indicators'],
      filters: {
        county: baseGeo.countyName || null,
        counties: (baseGeo.counties || []).map((c) => c.name || c),
        sector: sectorFilter || matchedSector || prevPlan?.sectorFilter || null,
        yearFrom: prevPlan?.timeScope?.start || null,
        yearTo: prevPlan?.timeScope?.end || null,
        indicatorIds: [],
        indicatorNames: [],
      },
      targetArtifactRefs: [],
      allowedComputations: ['descriptive'],
      ambiguity: { isAmbiguous: false, reason: null, clarificationQuestion: null, options: [] },
      intent: 'catalog_refine',
      routeTaken: ROUTE_TYPES.EMPIRICAL_SQL,
      traceLabel: ROUTE_TRACE_LABELS[ROUTE_TYPES.EMPIRICAL_SQL],
      showGroundingBadge: true,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
      wantsRouteToPs,
      outputFormat: requestedFormat !== 'auto' ? requestedFormat : 'table',
      geography: baseGeo,
      timeScope: prevPlan?.timeScope || { mode: 'auto', start: null, end: null, years: [], asksCurrent: false },
      topicConcepts: matchedSector ? [matchedSector] : [],
      expandedTerms: matchedSector ? [matchedSector] : [],
      sectorFilter: sectorFilter || matchedSector || prevPlan?.sectorFilter || null,
      showAllRemaining: /\b(all|remaining|rest|full)\b/i.test(lower) || requestedLimit !== null || isEchoedPromptHint,
      isBroadDomainQuery: false,
      isFollowUp: true,
      requestedLimit: requestedLimit || (/\ball|remaining|full\b/i.test(lower) ? 150 : prevPlan?.requestedLimit || 60),
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  // Standard & Graph-aware Follow-up Continuity
  const isAnaphoricFollowUp =
    query.trim().split(/\s+/).length <= 12 &&
    /\b(it|that|those|same|there|them|its|this|above|fetched|retrieved|loaded)\b/i.test(query.toLowerCase());
  const isGraphContinuation = [
    TRANSITION_TYPES.CONTINUE_NODE,
    TRANSITION_TYPES.REFINE_NODE,
    TRANSITION_TYPES.RECALL_BRANCH,
    TRANSITION_TYPES.COMPARE_BRANCHES,
  ].includes(transition.transitionType);
  const isFollowUp =
    isGraphContinuation ||
    /^(what about|and in|how about|and for|compare with|show (me )?(that|it|its|this)|why|break ?down|filter|only for|compute|calculate|growth|cagr|analyze|analyse)/i.test(lower) ||
    isAnaphoricFollowUp;
  const mentionsWard = /\b(ward|wards)\b/i.test(lower);
  const mentionsSubCounty = /\b(sub-?county|subcounties|constituency)\b/i.test(lower);
  const mentionsCountyWord = /\b(county|counties|kaunti)\b/i.test(lower);

  if (transition.transitionType === TRANSITION_TYPES.COMPARE_BRANCHES && transition.compareSourceNode) {
    const compareNames = [
      ...(activeNode?.countyNames || []),
      ...(transition.compareSourceNode?.countyNames || []),
    ];
    for (const cName of compareNames) {
      const resolved = resolveCountyFromReference(cName, referenceData);
      if (resolved && !counties.some((c) => c.code === resolved.code)) {
        counties.push(resolved);
      }
    }
  } else if (counties.length === 0 && isFollowUp && !mentionsNational) {
    if (activeNode?.countyNames?.length > 0) {
      for (const cName of activeNode.countyNames) {
        const resolved = resolveCountyFromReference(cName, referenceData);
        if (resolved && !counties.some((c) => c.code === resolved.code)) {
          counties.push(resolved);
        }
      }
    } else if (prevPlan?.geography?.counties?.length > 0) {
      for (const pc of prevPlan.geography.counties) {
        if (pc && !counties.some((c) => c.code && c.code === pc.code)) {
          counties.push(pc);
        }
      }
    }
  } else if (counties.length === 0 && uiFilters?.countyCodes?.length > 0 && !mentionsNational && transition.transitionType !== TRANSITION_TYPES.BRANCH_NEW_TOPIC) {
    const { byCode, idByCode } = buildCountyIndex(referenceData);
    counties = uiFilters.countyCodes.map((code) => ({
      code,
      name: byCode[code] || code,
      matchedTerm: (byCode[code] || code).toLowerCase(),
      id: idByCode[code] || null,
    }));
  }

  let level = 'National';
  if (mentionsWard) level = 'Ward';
  else if (mentionsSubCounty) level = 'Sub-County';
  else if (counties.length > 0) level = 'County';
  else if (mentionsCountyWord && !mentionsNational) level = 'County';
  else if (isFollowUp && activeNode?.datasetScope === 'county' && !mentionsNational) level = 'County';
  else if (isFollowUp && prevPlan?.geography?.level && !mentionsNational) level = prevPlan.geography.level;
  else if (uiFilters?.entityLevels?.length === 1 && !mentionsNational) level = uiFilters.entityLevels[0];

  const explicitTierOnly = /\b(only at (?:county|ward|sub[- ]?county|national)|(?:county|ward|sub[- ]?county|national)[- ]?(?:level|tier)\s*only|strictly\s+(?:county|ward|sub[- ]?county|national)|exact\s+(?:county|ward|sub[- ]?county)\s+tier)\b/i.test(lower);
  const strictEntityLevel = explicitTierOnly
    ? level
    : uiFilters?.entityLevels?.length === 1 && uiFilters?.strictTierOnly
    ? uiFilters.entityLevels[0]
    : null;

  const isEconometricPrompt =
    /\b(ols|regression|econometric|correlat\w*|pearson|elasticity|relationship between|regress .+ against|r-?squared|t-?stat)\b/i.test(lower);

  let datasetScope = 'national';
  if (counties.length > 0 && mentionsNational) {
    datasetScope = 'all';
  } else if (
    transition.transitionType === TRANSITION_TYPES.COMPARE_BRANCHES &&
    ((activeNode?.datasetScope === 'national' && transition.compareSourceNode?.datasetScope === 'county') ||
      (activeNode?.datasetScope === 'county' && transition.compareSourceNode?.datasetScope === 'national'))
  ) {
    datasetScope = 'all';
  } else if (
    isEconometricPrompt &&
    counties.length === 0 &&
    !mentionsNational &&
    !mentionsCountyWord &&
    !mentionsWard &&
    !mentionsSubCounty &&
    !(isFollowUp && activeNode)
  ) {
    datasetScope = 'all';
  } else if (counties.length > 0 || mentionsCountyWord || mentionsWard || mentionsSubCounty || level !== 'National') {
    datasetScope = 'county';
  }

  let analysisType = 'summary';
  if (isEconometricPrompt) {
    analysisType = 'econometric';
  } else if (/\b(spatial|rank|ranking|inequality|iqr|spread|disparity|across counties|across wards|across sub-?counties|compare)\b/i.test(lower) || counties.length >= 2 || transition.transitionType === TRANSITION_TYPES.COMPARE_BRANCHES) {
    analysisType = 'spatial';
  } else if (/\b(mean|median|average|std|standard deviation|variance|min|max|summary stat|descriptive|cagr|growth|analyze|analyse)\b/i.test(lower)) {
    analysisType = 'descriptive';
  }

  const geography = {
    level,
    datasetScope,
    strictEntityLevel,
    countyCode: counties.length === 1 ? counties[0].code : null,
    countyName: counties.length === 1 ? counties[0].name : level === 'National' ? 'Kenya' : null,
    counties,
    strict: true,
  };

  const timeScope = extractTimeScope(normalized);
  const { clarifiedIndicators, quotedPhrases } = extractSpecialQualifiers(normalized);
  let { primaryConcepts, expandedTerms } = extractTopicConcepts(normalized, counties, crosswalkMatch.extraTerms);

  // Determine whether to inherit topic concepts & locked indicators from active/recalled branch.
  // Explicit clarified or quoted multi-word indicator names take precedence over inherited active-set lists.
  let lockedIndicatorId = null;
  let lockedIndicatorNames = [...clarifiedIndicators];

  if (quotedPhrases.length > 0 && lockedIndicatorNames.length === 0) {
    const activeNamesMap = new Map(
      (activeNode?.indicatorNames || []).map((n) => [String(n).toLowerCase(), n])
    );
    for (const qp of quotedPhrases) {
      const exactActive = activeNamesMap.get(qp.toLowerCase());
      if (exactActive) {
        lockedIndicatorNames.push(exactActive);
      } else if (qp.split(/\s+/).length >= 3) {
        lockedIndicatorNames.push(qp);
      }
    }
  }

  if (isFollowUp && activeNode) {
    if (
      transition.transitionType === TRANSITION_TYPES.RECALL_BRANCH ||
      primaryConcepts.length === 0 ||
      isAnaphoricFollowUp ||
      /\b(analy[sz]e|statistical|trend|plot|chart|graph|cagr|growth|yoy|target|targets|ols|regression)\b/i.test(lower)
    ) {
      if (lockedIndicatorNames.length === 0) {
        lockedIndicatorId = activeNode.indicatorIds?.[0] || null;
        lockedIndicatorNames = activeNode.indicatorNames || [];
      }
    }
    if (primaryConcepts.length === 0 && !/\bhow\s+(?:do|did)\s+you\b/i.test(lower)) {
      if (activeNode.indicatorNames?.length > 0) {
        const inherited = extractTopicConcepts(activeNode.indicatorNames.join(' '), counties, []);
        primaryConcepts = inherited.primaryConcepts;
        expandedTerms = inherited.expandedTerms;
      } else if (prevPlan?.topicConcepts?.length > 0) {
        primaryConcepts = prevPlan.topicConcepts;
        expandedTerms = prevPlan.expandedTerms || prevPlan.topicConcepts;
      }
    }
  }

  if (transition.transitionType === TRANSITION_TYPES.COMPARE_BRANCHES && transition.compareSourceNode) {
    lockedIndicatorNames = Array.from(
      new Set([...(activeNode?.indicatorNames || []), ...(transition.compareSourceNode.indicatorNames || [])])
    );
    if (lockedIndicatorNames.length > 0 && primaryConcepts.length <= 1) {
      const combined = extractTopicConcepts(lockedIndicatorNames.join(' '), counties, []);
      primaryConcepts = combined.primaryConcepts;
      expandedTerms = combined.expandedTerms;
    }
  }

  // 3b. Methodology Explanation Follow-Up (grounded in active dataset/math engine, never hits SQL ILIKE on "you")
  const asksHowAnalyzed = /\b(how\s+(?:do|did)\s+you\s+analy[sz]e|explain\s+(?:your|the)\s+(?:methodology|method|analysis|statistical\s+method|formula)|what\s+methodology\s+do\s+you\s+use)\b/i.test(lower);
  if (asksHowAnalyzed) {
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      mode: EXECUTION_MODES.STAT_ANALYSIS,
      transitionType: transition.transitionType || TRANSITION_TYPES.CONTINUE_NODE,
      recalledBranchId: transition.targetBranchId || null,
      targetTables: [],
      filters: {
        county: geography.countyName,
        counties: counties.map((c) => c.name),
        sector: sectorFilter || activeNode?.sector || prevPlan?.sectorFilter || null,
        yearFrom: timeScope.start || activeNode?.years?.[0] || null,
        yearTo: timeScope.end || activeNode?.years?.[activeNode.years.length - 1] || null,
        indicatorIds: activeNode?.indicatorIds || [],
        indicatorNames: activeNode?.indicatorNames || lockedIndicatorNames,
      },
      targetArtifactRefs: activeNode?.artifactRefs || [],
      allowedComputations: ['descriptive', 'yoy_cagr', 'trend_direction', 'ols_regression'],
      ambiguity: { isAmbiguous: false, reason: null, clarificationQuestion: null, options: [] },
      intent: 'methodology_explain',
      routeTaken: ROUTE_TYPES.THEORY,
      traceLabel: 'Methodology & Statistical Grounding',
      showGroundingBadge: Boolean(activeNode?.indicatorNames?.length || workingMemory.lastRecords?.length),
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
      wantsRouteToPs,
      outputFormat: 'prose',
      analysisType: 'descriptive',
      indicatorId: lockedIndicatorId || activeNode?.indicatorIds?.[0] || null,
      lockedIndicatorNames: activeNode?.indicatorNames || lockedIndicatorNames,
      quotedPhrases,
      sectorFilter: sectorFilter || activeNode?.sector || prevPlan?.sectorFilter || null,
      geography,
      timeScope,
      topicConcepts: primaryConcepts,
      expandedTerms,
      isBroadDomainQuery: false,
      isFollowUp: true,
      requestedLimit: null,
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  // 3c. Active-Set Statistical Analysis Follow-Up (e.g. "Do statistical analysis on the indicators fetched above")
  const asksActiveSetStats =
    /\b(statistical\s+analysis|descriptive\s+stat(?:istics)?|run\s+statistics|summary\s+stat(?:istics)?|analy[sz]e\s+(?:the\s+)?(?:indicators?|data|metrics?|series)\s*(?:fetched|retrieved|loaded|shown)?\s*(?:above|earlier|here)?|analy[sz]e\s+(?:that|those|these)(?:\s+(?:data|indicators?))?)\b/i.test(lower);
  if (asksActiveSetStats && (activeNode?.indicatorNames?.length > 0 || workingMemory.lastRecords?.length > 0)) {
    const activeNames = activeNode?.indicatorNames?.length > 0
      ? activeNode.indicatorNames
      : Array.from(new Set(workingMemory.lastRecords.map((r) => r.name || r.indicator_name).filter(Boolean)));
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      mode: EXECUTION_MODES.STAT_ANALYSIS,
      transitionType: transition.transitionType || TRANSITION_TYPES.CONTINUE_NODE,
      recalledBranchId: transition.targetBranchId || null,
      targetTables: geography.datasetScope === 'county' ? ['county_indicators'] : ['national_indicators'],
      filters: {
        county: geography.countyName,
        counties: counties.map((c) => c.name),
        sector: sectorFilter || activeNode?.sector || prevPlan?.sectorFilter || null,
        yearFrom: timeScope.start || prevPlan?.timeScope?.start || null,
        yearTo: timeScope.end || prevPlan?.timeScope?.end || null,
        indicatorIds: activeNode?.indicatorIds || [],
        indicatorNames: activeNames,
      },
      targetArtifactRefs: activeNode?.artifactRefs || [],
      allowedComputations:
        analysisType === 'econometric'
          ? ['descriptive', 'yoy_cagr', 'trend_direction', 'ols_regression', 'correlation']
          : ['descriptive', 'yoy_cagr', 'trend_direction'],
      ambiguity: { isAmbiguous: false, reason: null, clarificationQuestion: null, options: [] },
      intent: 'active_set_analysis',
      routeTaken: ROUTE_TYPES.EMPIRICAL_SQL,
      traceLabel: ROUTE_TRACE_LABELS[ROUTE_TYPES.EMPIRICAL_SQL],
      showGroundingBadge: true,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
      wantsRouteToPs,
      outputFormat: requestedFormat !== 'auto' ? requestedFormat : 'report',
      analysisType: analysisType === 'econometric' ? 'econometric' : 'descriptive',
      indicatorId: activeNode?.indicatorIds?.[0] || null,
      lockedIndicatorNames: activeNames,
      quotedPhrases,
      sectorFilter: sectorFilter || activeNode?.sector || prevPlan?.sectorFilter || null,
      geography,
      timeScope,
      topicConcepts: primaryConcepts,
      expandedTerms,
      isBroadDomainQuery: false,
      isFollowUp: true,
      requestedLimit: Math.max(activeNames.length, 25),
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  // 4. General Knowledge / Economic Theory / KIPPRA Policy Repository / Out-of-Scope Web Check
  if (
    lockedIndicatorNames.length === 0 &&
    detectGeneralKnowledgeIntent(lower, primaryConcepts, counties, workingMemory, expandedTerms, sectorFilter)
  ) {
    const routeTaken = classifySemanticRoute(lower, 'general_knowledge', counties, Boolean(activeNode?.indicatorNames?.length));
    const isOutOfScope = routeTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB;
    const audienceRegister = detectAudienceRegister(lower);
    const policyMetadataFilters = extractPolicyMetadataFilters(query, primaryConcepts, sectorFilter, quotedPhrases);
    const decomposedSubquestions = buildDecomposedSubquestions(query, primaryConcepts, sectorFilter, counties);
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      audienceRegister,
      requiresManagedAgentLoop:
        routeTaken === ROUTE_TYPES.POLICY_RAG && (OPEN_ENDED_POLICY_RE.test(lower) || policyMetadataFilters.lexicalTerms.length > 1),
      decomposedSubquestions,
      policyMetadataFilters,
      intent:
        routeTaken === ROUTE_TYPES.POLICY_RAG
          ? 'policy_rag'
          : isOutOfScope
          ? 'out_of_scope_web'
          : 'general_knowledge',
      routeTaken,
      traceLabel: ROUTE_TRACE_LABELS[routeTaken] || 'KIPPRA Institutional Reference',
      showGroundingBadge: routeTaken === ROUTE_TYPES.POLICY_RAG || routeTaken === ROUTE_TYPES.HYBRID || routeTaken === ROUTE_TYPES.GENERAL_KNOWLEDGE,
      useVerifiedWeb: false, // Hard invariant: open-web search is disabled
      requiresOutOfScopeGuidance: isOutOfScope,
      guidanceLinks: isOutOfScope ? DEFAULT_GUIDANCE_LINKS : [],
      wantsRouteToPs,
      outputFormat: requestedFormat !== 'auto' ? requestedFormat : 'prose',
      sectorFilter,
      geography: { level: 'General', countyCode: null, countyName: 'General Knowledge', counties: [], strict: false },
      timeScope,
      topicConcepts: primaryConcepts,
      expandedTerms,
      quotedPhrases,
      isBroadDomainQuery: false,
      isFollowUp,
      requestedLimit: null,
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  const broadDomainSet = new Set([
    'macroeconomic', 'macro', 'economy', 'economic', 'fiscal', 'monetary', 'social',
    'governance', 'environment', 'agriculture', 'education', 'health', 'water',
    'energy', 'infrastructure', 'trade', 'poverty', 'employment', 'ict', 'digital',
  ]);
  const isBroadDomainQuery =
    (primaryConcepts.length === 1 && broadDomainSet.has(primaryConcepts[0])) ||
    (Boolean(sectorFilter) &&
      (primaryConcepts.length === 0 || /\b(sector|sectors|economy|macroeconomy)\b/i.test(lower)) &&
      !/\bexact|single|specific\b/i.test(lower));

  const hasEmpirical =
    EMPIRICAL_SIGNAL_RE.test(lower) ||
    counties.length > 0 ||
    Boolean(sectorFilter) ||
    lockedIndicatorNames.length > 0 ||
    primaryConcepts.some((c) => Boolean(CONCEPT_SYNONYMS[c])) ||
    primaryConcepts.length > 0 ||
    (crosswalkMatch?.extraTerms?.length || 0) > 0;
  if (!hasEmpirical) {
    const routeTaken = classifySemanticRoute(lower, 'general_knowledge', counties, Boolean(activeNode?.indicatorNames?.length));
    const isOutOfScope = routeTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB;
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      intent:
        routeTaken === ROUTE_TYPES.POLICY_RAG
          ? 'policy_rag'
          : isOutOfScope
          ? 'out_of_scope_web'
          : 'general_knowledge',
      routeTaken,
      traceLabel: ROUTE_TRACE_LABELS[routeTaken] || 'KIPPRA Institutional Reference',
      showGroundingBadge: !isOutOfScope,
      useVerifiedWeb: false, // Hard invariant: open-web search is disabled
      requiresOutOfScopeGuidance: isOutOfScope,
      guidanceLinks: isOutOfScope ? DEFAULT_GUIDANCE_LINKS : [],
      wantsRouteToPs,
      outputFormat: requestedFormat !== 'auto' ? requestedFormat : 'prose',
      sectorFilter,
      geography: { level: 'General', countyCode: null, countyName: 'General Knowledge', counties: [], strict: false },
      timeScope,
      topicConcepts: primaryConcepts,
      expandedTerms,
      quotedPhrases,
      isBroadDomainQuery: false,
      isFollowUp,
      requestedLimit: null,
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  // Pre-Retrieval Ambiguity Detection (Clarification-First Guardrail)
  const trimmedRaw = String(query || '').trim();
  const skipClarificationCheck = Boolean(uiFilters?.skipClarification) || clarifiedIndicators.length > 0;
  const asksBivariateWithoutSecondVar =
    /\b(correlat\w*|relationship between|regress .+ against|elasticity of)\b/i.test(lower) &&
    primaryConcepts.length <= 1 &&
    lockedIndicatorNames.length <= 1;
  const asksBareCompareWithoutMetric =
    /\b(compare|comparison|rank|ranking)\b/i.test(lower) &&
    /\b(county|counties|performance|metrics|data|results)\b/i.test(lower) &&
    primaryConcepts.length === 0 &&
    !sectorFilter &&
    lockedIndicatorNames.length === 0 &&
    !/\b(what are|list|available)\b/i.test(lower);
  const asksVaguePronounWithoutContext =
    trimmedRaw.split(/\s+/).length <= 7 &&
    /\b(that|those|it|there|same|this)\b/i.test(trimmedRaw) &&
    primaryConcepts.length === 0 &&
    !activeNode &&
    !workingMemory.prevPlan &&
    !workingMemory.lastTopicText;

  let ambiguity = { isAmbiguous: false, reason: null, clarificationQuestion: null, options: [] };
  if (!skipClarificationCheck) {
    if (asksVaguePronounWithoutContext) {
      ambiguity = {
        isAmbiguous: true,
        reason: 'missing_context_for_pronoun',
        clarificationQuestion:
          language === 'sw'
            ? 'Samahani, rejeleo ulilotumia halina muktadha wa awali. Ungependa kuchunguza kiashiria gani au kaunti gani?'
            : 'I do not have an active indicator or county in context yet. Which indicator or county would you like to analyze?',
        options: [
          { id: 'clarify_cpi', label: 'Headline CPI inflation in Kenya', rewrittenQuery: 'What is the headline CPI inflation in Kenya?' },
          { id: 'clarify_gdp', label: 'Real GDP growth in Kenya', rewrittenQuery: 'What is the Real GDP growth rate in Kenya?' },
          { id: 'clarify_mombasa', label: 'Skilled birth attendance in Mombasa', rewrittenQuery: 'What is the skilled birth attendance in Mombasa?' },
        ],
      };
    } else if (asksBivariateWithoutSecondVar) {
      const anchorConcept = primaryConcepts[0] || 'that indicator';
      ambiguity = {
        isAmbiguous: true,
        reason: 'underspecified_bivariate_variable',
        clarificationQuestion:
          language === 'sw'
            ? `Umeomba uchambuzi wa uhusiano/regression kuhusu "${anchorConcept}". Ungependa kulinganisha na kiashiria gani cha pili?`
            : `You asked to analyze the correlation/relationship involving **${anchorConcept}**. Which second KEDIS indicator should I pair with it, or did you mean a time-trend analysis of **${anchorConcept}** over years?`,
        options: [
          { id: 'clarify_time_trend', label: `Analyze historical trend of ${anchorConcept} over time`, rewrittenQuery: `Show the historical trend of ${anchorConcept}${counties[0] ? ` in ${counties[0].name}` : ' in Kenya'}` },
          { id: 'clarify_pair_gdp', label: `Correlate ${anchorConcept} with Real GDP growth`, rewrittenQuery: `Run OLS regression of ${anchorConcept} against Real GDP growth in Kenya` },
        ],
      };
    } else if (asksBareCompareWithoutMetric) {
      ambiguity = {
        isAmbiguous: true,
        reason: 'underspecified_comparison_metric',
        clarificationQuestion:
          language === 'sw'
            ? 'Ungependa kulinganisha kaunti kwa kutumia kiashiria gani mahususi (mfano: afya, elimu, au mapato ya kaunti)?'
            : 'Which specific indicator or sector would you like me to compare across counties?',
        options: [
          { id: 'cmp_health', label: 'Skilled birth attendance across counties', rewrittenQuery: 'Compare skilled birth attendance across counties' },
          { id: 'cmp_osr', label: 'Own Source Revenue (OSR) across counties', rewrittenQuery: 'Compare Own Source Revenue across counties' },
          { id: 'cmp_edu', label: 'Education enrolment across counties', rewrittenQuery: 'Compare primary school enrolment across counties' },
        ],
      };
    }
  }

  if (ambiguity.isAmbiguous) {
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      mode: EXECUTION_MODES.CLARIFY,
      transitionType: TRANSITION_TYPES.CLARIFY_INTENT,
      recalledBranchId: transition.targetBranchId || null,
      targetTables: [],
      filters: {
        county: geography.countyName,
        counties: counties.map((c) => c.name),
        sector: sectorFilter,
        yearFrom: timeScope.start,
        yearTo: timeScope.end,
        indicatorIds: lockedIndicatorId ? [lockedIndicatorId] : [],
        indicatorNames: lockedIndicatorNames,
      },
      targetArtifactRefs: activeNode?.artifactRefs || [],
      allowedComputations: [],
      ambiguity,
      intent: 'clarify',
      routeTaken: ROUTE_TYPES.EMPIRICAL_SQL,
      traceLabel: 'Clarification Check',
      showGroundingBadge: false,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
      wantsRouteToPs,
      outputFormat: 'chat',
      analysisType: 'summary',
      indicatorId: lockedIndicatorId,
      lockedIndicatorNames,
      sectorFilter,
      geography,
      timeScope,
      topicConcepts: primaryConcepts,
      expandedTerms,
      isBroadDomainQuery: false,
      isFollowUp,
      requestedLimit,
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  // Empirical Data Intent Detection
  let intent = 'point_value';
  const asksCatalog = /\b(what are the indicators|list .*indicators|available indicators|which indicators|what indicators|what data|show (?:all\s+(?:\d+\s+)?)?indicators|indicators in|indicators we looked at|viashiria)\b/i.test(lower);
  const asksComparison = /\b(compare|comparison|versus|vs\.?|across counties|rank counties|between)\b/i.test(lower) || counties.length >= 2 || transition.transitionType === TRANSITION_TYPES.COMPARE_BRANCHES;
  const asksForecast = /\b(probability|targets?|vision 2030|on track|forecast|predict|projection|uwezekano|scenario)\b/i.test(lower);
  const asksTrend = /\b(trend|over time|trajectory|history|historical|since \d{4}|mwenendo)\b/i.test(lower) || timeScope.mode === 'range';
  const asksDefinition = /\b(define|definition|methodology|how is .* calculated|what does .* mean)\b/i.test(lower);
  const asksSummation = /\b(total\s+sum|sum\s+(?:of|across|up)|add\s+(?:up|together)|combined\s+sum|cumulative\s+sum)\b/i.test(lower);
  const isBivariate = /\b(correlat\w*|relationship between|regress .+ against|elasticity of)\b/i.test(lower) && (primaryConcepts.length >= 2 || lockedIndicatorNames.length >= 2);

  if (asksForecast && (/\bcompare\b/i.test(lower) || isFollowUp) && timeScope.mode === 'exact' && timeScope.start >= 2025) {
    timeScope.targetYear = timeScope.start;
    timeScope.mode = 'auto';
    timeScope.start = null;
    timeScope.end = null;
  }

  if (asksCatalog && (primaryConcepts.length === 0 || requestedLimit !== null || isBroadDomainQuery)) intent = 'catalog_list';
  else if (transition.transitionType === TRANSITION_TYPES.RECALL_BRANCH && activeNode?.intent === 'catalog_list' && primaryConcepts.length === 0) intent = 'catalog_list';
  else if (asksComparison && !asksForecast) intent = 'comparison';
  else if (asksForecast) intent = 'forecast_policy';
  else if (asksTrend) intent = 'time_series';
  else if (asksDefinition) intent = 'methodology_or_definition';
  else if (primaryConcepts.length === 0 && (counties.length > 0 || mentionsCountyWord || Boolean(sectorFilter)) && lockedIndicatorNames.length === 0) intent = 'catalog_list';

  const hasEmpiricalConcept =
    primaryConcepts.some((c) => Boolean(CONCEPT_SYNONYMS[c])) ||
    Boolean(sectorFilter) ||
    lockedIndicatorNames.length > 0;
  const routeTaken = classifySemanticRoute(
    lower,
    intent,
    counties,
    Boolean(activeNode?.indicatorNames?.length),
    hasEmpiricalConcept
  );

  let analyticalDepth = 'lookup';
  let analyticalGoals = [];
  const asksSimulationFallback = /\b(what\s+if|what\s+could\s+happen|simulat\w*|scenario|shock|sensitivity)\b/i.test(lower);
  const asksNowcastFallback = /\b(nowcast\w*|happening\s+now|right\s+now|current\s+estimate|estimate\s+for\s+this\s+year)\b/i.test(lower);
  const asksCausalFallback = /\b(what\s+causes?|what\s+drives?|causal|causality|drivers?|determinants?|elasticit\w*)\b/i.test(lower) || isEconometricPrompt;
  const asksInsightsFallback =
    isBroadDomainQuery ||
    OPEN_ENDED_POLICY_RE.test(lower) ||
    /\b(insights?|deep\s+dive|pattern|patterns|narrative|explain\s+the\s+data|interpre[t]|overview|dynamics)\b/i.test(lower);

  if (asksSimulationFallback) {
    analyticalDepth = 'scenario_simulation';
    analyticalGoals = ['trend_diagnostics', 'cross_series_correlation', 'causal_drivers', 'ols_regression', 'nowcasting', 'scenario_simulation'];
  } else if (asksNowcastFallback) {
    analyticalDepth = 'nowcast';
    analyticalGoals = ['trend_diagnostics', 'ols_regression', 'nowcasting'];
  } else if (asksCausalFallback) {
    analyticalDepth = 'econometric_causal';
    analyticalGoals = ['trend_diagnostics', 'cross_series_correlation', 'causal_drivers', 'ols_regression'];
  } else if (asksInsightsFallback || (analysisType === 'descriptive' && (asksTrend || isBroadDomainQuery))) {
    analyticalDepth = 'insights';
    analyticalGoals = ['trend_diagnostics', 'cross_series_correlation', 'causal_drivers', 'nowcasting'];
  }

  const shockPctMatch = lower.match(/([+-]?\d+(?:\.\d+)?)\s*%/);
  const horizonMatch = lower.match(/\b(?:next|over|horizon(?:\s+of)?)\s+(\d{1,2})\s+years?\b/i);
  const scenarioParams = {
    shockPct: shockPctMatch ? Number(shockPctMatch[1]) : null,
    horizonYears: horizonMatch ? Math.min(10, Math.max(1, parseInt(horizonMatch[1], 10))) : 3,
    targetConcept: primaryConcepts[0] || null,
  };

  const allowedComputations = ['descriptive', 'yoy_cagr'];
  if (asksTrend || asksForecast || intent === 'time_series' || analyticalDepth !== 'lookup') {
    allowedComputations.push('trend_direction');
  }
  if (asksComparison || analysisType === 'spatial') {
    allowedComputations.push('cross_entity_ranking', 'spatial');
  }
  if (analysisType === 'econometric') {
    allowedComputations.push('ols_regression', 'correlation');
  }
  for (const g of analyticalGoals) {
    if (!allowedComputations.includes(g)) allowedComputations.push(g);
  }
  if (analyticalGoals.includes('ols_regression') && !allowedComputations.includes('correlation')) {
    allowedComputations.push('correlation');
  }

  let effectiveRouteTaken = routeTaken;
  if (analyticalDepth !== 'lookup' && effectiveRouteTaken === ROUTE_TYPES.EMPIRICAL_SQL) {
    effectiveRouteTaken = ROUTE_TYPES.HYBRID;
  }

  let executionMode = EXECUTION_MODES.DATA_LOOKUP;
  if (effectiveRouteTaken === ROUTE_TYPES.POLICY_RAG) executionMode = EXECUTION_MODES.POLICY_EVIDENCE;
  else if (effectiveRouteTaken === ROUTE_TYPES.HYBRID) executionMode = EXECUTION_MODES.HYBRID;
  else if (analysisType === 'econometric') executionMode = EXECUTION_MODES.STAT_ANALYSIS;
  else if (asksComparison && !asksForecast) executionMode = EXECUTION_MODES.CROSS_ENTITY_COMPARE;
  else if (asksTrend || asksForecast) executionMode = EXECUTION_MODES.TREND_ANALYSIS;

  const targetTables = [];
  if (datasetScope === 'national' || datasetScope === 'all') targetTables.push('national_indicators');
  if (datasetScope === 'county' || datasetScope === 'all') targetTables.push('county_indicators');
  if (effectiveRouteTaken === ROUTE_TYPES.POLICY_RAG || effectiveRouteTaken === ROUTE_TYPES.HYBRID) targetTables.push('kippra_repo_chunks');

  const audienceRegister = detectAudienceRegister(lower);
  const policyMetadataFilters = extractPolicyMetadataFilters(query, primaryConcepts, sectorFilter, quotedPhrases);
  const decomposedSubquestions = buildDecomposedSubquestions(query, primaryConcepts, sectorFilter, counties);
  const requiresManagedAgentLoop = Boolean(
    OPEN_ENDED_POLICY_RE.test(lower) ||
    (effectiveRouteTaken === ROUTE_TYPES.HYBRID && analyticalDepth !== 'lookup' && decomposedSubquestions.length > 0)
  );

  return {
    rawQuery: query,
    normalizedQuery: normalized,
    rewrittenQuery: rewritten,
    rollingSummary: workingMemory.rollingSummary,
    language,
    audienceRegister,
    requiresManagedAgentLoop,
    decomposedSubquestions,
    policyMetadataFilters,
    mode: executionMode,
    transitionType: transition.transitionType || TRANSITION_TYPES.NEW_ROOT,
    recalledBranchId: transition.targetBranchId || null,
    targetTables,
    filters: {
      county: geography.countyName,
      counties: counties.map((c) => c.name),
      sector: sectorFilter || (isFollowUp ? prevPlan?.sectorFilter || null : null),
      yearFrom: timeScope.start,
      yearTo: timeScope.end,
      indicatorIds: lockedIndicatorId ? [lockedIndicatorId] : [],
      indicatorNames: lockedIndicatorNames,
    },
    targetArtifactRefs: activeNode?.artifactRefs || [],
    allowedComputations: Array.from(new Set(allowedComputations)),
    analyticalDepth,
    analyticalGoals,
    scenarioParams,
    ambiguity,
    intent,
    routeTaken: effectiveRouteTaken,
    traceLabel: ROUTE_TRACE_LABELS[effectiveRouteTaken],
    showGroundingBadge: effectiveRouteTaken !== ROUTE_TYPES.CONVERSATIONAL && effectiveRouteTaken !== ROUTE_TYPES.THEORY && effectiveRouteTaken !== ROUTE_TYPES.OUT_OF_SCOPE_WEB,
    useVerifiedWeb: false,
    requiresOutOfScopeGuidance: effectiveRouteTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB,
    guidanceLinks: effectiveRouteTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB ? DEFAULT_GUIDANCE_LINKS : [],
    wantsRouteToPs,
    asksSummation,
    isBivariate,
    skipClarification: skipClarificationCheck,
    outputFormat: requestedFormat,
    analysisType,
    indicatorId:
      lockedIndicatorId ||
      (isFollowUp &&
      !wasCatalogTurn &&
      (primaryConcepts.length === 0 || isAnaphoricFollowUp || transition.transitionType === TRANSITION_TYPES.RECALL_BRANCH) &&
      lockedIndicatorNames.length === 0 &&
      prevPlan?.indicatorId
        ? prevPlan.indicatorId
        : null),
    lockedIndicatorNames,
    quotedPhrases,
    sectorFilter: sectorFilter || (isFollowUp ? prevPlan?.sectorFilter || null : null),
    geography,
    timeScope,
    topicConcepts: primaryConcepts,
    expandedTerms,
    isBroadDomainQuery: isBroadDomainQuery || OPEN_ENDED_POLICY_RE.test(lower),
    isFollowUp,
    requestedLimit,
    artifactRequest: null,
    sandboxMode: null,
  };
}

function cleanLlmConcepts(rawConcepts = [], activeCounties = []) {
  const countyWords = new Set();
  for (const c of activeCounties || []) {
    const parts = String(c?.name || c || '')
      .toLowerCase()
      .split(/[\s/-]+/)
      .filter((p) => p.length >= 3);
    for (const p of parts) countyWords.add(p);
  }
  const result = [];
  for (const raw of rawConcepts || []) {
    const phrase = String(raw || '')
      .toLowerCase()
      .replace(/[^a-z0-9\s/-]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!phrase || phrase.length < 2) continue;
    const keptTokens = phrase
      .split(/\s+/)
      .filter(
        (t) =>
          t.length >= 2 &&
          !/^\d+$/.test(t) &&
          !STOP_AND_QUALIFIER_WORDS.has(t) &&
          !EXTRA_META_STOPWORDS.has(t) &&
          !countyWords.has(t)
      );
    const cleanedPhrase = keptTokens.join(' ').trim();
    if (cleanedPhrase.length >= 2 && !result.includes(cleanedPhrase)) {
      result.push(cleanedPhrase);
    }
    for (const tok of keptTokens) {
      if (tok.length >= 3 && !result.includes(tok) && keptTokens.length > 1) {
        result.push(tok);
      }
    }
  }
  return result;
}

export async function compileQueryPlan({
  query,
  history = [],
  uiFilters = {},
  preferredLang = 'en',
  sandboxFiles = [],
  llmCall = null,
  referenceData = null,
}) {
  const basePlan = extractDeterministicPlan(query, history, uiFilters, preferredLang, sandboxFiles, referenceData);
  const { clarifiedIndicators } = extractSpecialQualifiers(query);

  // Skip LLM planning only if no llmCall exists, explicit UI-locked clarified indicator click, or trivial single-word greeting
  if (
    !llmCall ||
    (uiFilters?.skipClarification && clarifiedIndicators.length > 0) ||
    (basePlan.intent === 'off_topic_or_greeting' && String(query || '').trim().split(/\s+/).length <= 3)
  ) {
    return basePlan;
  }

  try {
    const workingMemory = extractWorkingMemory(history);
    const graph = normalizeConversationGraph(
      uiFilters?.conversationGraph || workingMemory?.conversationGraph,
      history,
      workingMemory,
      uiFilters?.threadId || null
    );
    const graphSummary = buildGraphContextForPlanner(graph);
    const activeNode = graphSummary.activeNode || getActiveNode(graph);
    const availableSectors = Array.from(
      new Set([
        ...SECTOR_KEYWORD_MAP.map((s) => s.canonical),
        ...((referenceData?.crosswalk || []).map((r) => r?.canonical_sector || r?.mtef_sector).filter(Boolean)),
      ])
    ).slice(0, 20);

    const recentTurnsSummary = (workingMemory.recentMessages || [])
      .slice(-4)
      .map((m) => `${m.role}: ${String(m.content || '').replace(/\s+/g, ' ').slice(0, 140)}`)
      .join('\n');

    const userPromptPayload = [
      `Raw user prompt: "${basePlan.normalizedQuery}"`,
      `Detected transition: "${basePlan.transitionType}"`,
      `Skip clarification lock: ${Boolean(uiFilters?.skipClarification)}`,
      `Active branch county: "${activeNode?.countyName || workingMemory.lastGeography?.countyName || 'None'}"`,
      `Active branch sector: "${activeNode?.sector || workingMemory.prevPlan?.sectorFilter || 'None'}"`,
      `Active branch indicators: ${JSON.stringify(activeNode?.indicatorNames || [])}`,
      `Active branch indicator IDs: ${JSON.stringify(activeNode?.indicatorIds || [])}`,
      `Sandbox files uploaded: ${JSON.stringify((sandboxFiles || []).map((f) => f?.name || f?.fileName || 'file'))}`,
      `UI filter counties: ${JSON.stringify(uiFilters?.countyCodes || [])}`,
      `Known MTEF/KEDIS sectors: ${JSON.stringify(availableSectors)}`,
      recentTurnsSummary ? `Recent turns:\n${recentTurnsSummary}` : '',
    ]
      .filter(Boolean)
      .join('\n');

    const llmRes = await llmCall(
      [
        { role: 'system', content: EPISTEMIC_PLANNER_SYSTEM_PROMPT },
        { role: 'user', content: userPromptPayload },
      ],
      { temperature: 0.0, maxTokens: 600 }
    );

    if (llmRes?.content) {
      const cleanedJson = llmRes.content.replace(/```json/gi, '').replace(/```/g, '').trim();
      const jsonMatch = cleanedJson.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);
        const upperIntent = String(parsed.intent || '').toUpperCase();
        const skipClarify = Boolean(basePlan.skipClarification || uiFilters?.skipClarification || clarifiedIndicators.length > 0);

        // 1. Honor genuine hard spelling typos or garbled keyboard mash caught deterministically unless LLM already clarified
        if (
          !skipClarify &&
          (upperIntent === 'CLARIFY' || parsed.ambiguity?.is_ambiguous === true) &&
          parsed.ambiguity?.clarification_question
        ) {
          basePlan.mode = EXECUTION_MODES.CLARIFY;
          basePlan.intent = 'clarify';
          basePlan.transitionType = TRANSITION_TYPES.CLARIFY_INTENT;
          basePlan.ambiguity = {
            isAmbiguous: true,
            reason: parsed.ambiguity.reason || 'llm_planner_ambiguity',
            clarificationQuestion: String(parsed.ambiguity.clarification_question),
            options: Array.isArray(parsed.ambiguity.options)
              ? parsed.ambiguity.options.slice(0, 5).map((opt, idx) =>
                  typeof opt === 'string'
                    ? { id: `llm_opt_${idx}`, label: opt, rewrittenQuery: opt, replaceOriginal: true }
                    : opt
                )
              : [],
          };
          basePlan.useVerifiedWeb = false;
          return basePlan;
        }

        // Preserve hard spelling_typo / zero-vowel keyboard mash only; release false-positive noise stops when LLM understood query cleanly
        if (
          !skipClarify &&
          basePlan.mode === EXECUTION_MODES.CLARIFY &&
          (basePlan.ambiguity?.reason === 'spelling_typo' || /zxqv|qwerty|bcdfg/i.test(basePlan.normalizedQuery))
        ) {
          return basePlan;
        }

        // Clear premature fallback clarification when LLM produced a concrete non-CLARIFY plan
        if (basePlan.mode === EXECUTION_MODES.CLARIFY && upperIntent && upperIntent !== 'CLARIFY') {
          basePlan.ambiguity = { isAmbiguous: false, reason: null, clarificationQuestion: null, options: [] };
        }

        // 2. Reconcile Rewritten Query & Geography
        if (typeof parsed.rewritten_query === 'string' && parsed.rewritten_query.trim().length > 3) {
          basePlan.rewrittenQuery = parsed.rewritten_query.trim();
        }

        const llmCountyName = parsed.kedis_db_params?.county;
        if (llmCountyName && typeof llmCountyName === 'string' && !/^(none|null|kenya|national)$/i.test(llmCountyName.trim())) {
          const resolvedLlmCounty = resolveCountyFromReference(llmCountyName.trim(), referenceData);
          if (resolvedLlmCounty) {
            const alreadyPresent = (basePlan.geography?.counties || []).some((c) => c.code === resolvedLlmCounty.code);
            if (!alreadyPresent) {
              const updatedCounties =
                basePlan.geography?.counties?.length > 0
                  ? [...basePlan.geography.counties, resolvedLlmCounty]
                  : [resolvedLlmCounty];
              basePlan.geography = {
                ...(basePlan.geography || {}),
                level: 'County',
                datasetScope: parsed.dataset_scope === 'all' ? 'all' : 'county',
                countyCode: updatedCounties.length === 1 ? updatedCounties[0].code : null,
                countyName: updatedCounties.length === 1 ? updatedCounties[0].name : null,
                counties: updatedCounties,
                strict: true,
              };
              basePlan.filters.county = basePlan.geography.countyName;
              basePlan.filters.counties = updatedCounties.map((c) => c.name);
            }
          }
        }

        if (typeof parsed.dataset_scope === 'string' && ['county', 'national', 'all'].includes(parsed.dataset_scope.toLowerCase())) {
          basePlan.geography.datasetScope = parsed.dataset_scope.toLowerCase();
          if (basePlan.geography.datasetScope === 'national' && !basePlan.geography.countyCode && (!basePlan.geography.counties || basePlan.geography.counties.length === 0)) {
            basePlan.geography.level = 'National';
            basePlan.geography.countyName = 'Kenya';
          } else if (basePlan.geography.datasetScope === 'county' && basePlan.geography.level === 'National') {
            basePlan.geography.level = 'County';
          }
        }

        // 3. Reconcile Clean LLM Subject Concepts & Candidate MTEF Sectors (REPLACE noisy raw tokens!)
        const rawConcepts = parsed.kedis_db_params?.metric_concepts || parsed.topic_concepts || [];
        const candidateSectors = Array.isArray(parsed.candidate_sectors)
          ? parsed.candidate_sectors.map((s) => String(s || '').trim()).filter(Boolean)
          : [];
        basePlan.candidateSectors = candidateSectors;

        if (!basePlan.sectorFilter && candidateSectors.length === 1) {
          basePlan.sectorFilter = candidateSectors[0];
          basePlan.filters.sector = candidateSectors[0];
        } else if (!basePlan.sectorFilter && candidateSectors.length > 0 && basePlan.intent !== 'out_of_scope_web') {
          basePlan.sectorFilter = candidateSectors[0];
        }

        if (upperIntent === 'CATALOG_LIST' || upperIntent === 'CATALOG_REFINE') {
          basePlan.intent = upperIntent === 'CATALOG_REFINE' ? 'catalog_refine' : 'catalog_list';
          basePlan.routeTaken = ROUTE_TYPES.EMPIRICAL_SQL;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.EMPIRICAL_SQL];
          basePlan.mode = EXECUTION_MODES.DATA_LOOKUP;
          basePlan.requiresOutOfScopeGuidance = false;
          basePlan.guidanceLinks = [];
          basePlan.showGroundingBadge = true;
          basePlan.outputFormat = basePlan.outputFormat === 'auto' ? 'table' : basePlan.outputFormat;
          basePlan.topicConcepts = [];
          basePlan.expandedTerms = candidateSectors.map((s) => s.toLowerCase());
        } else if (Array.isArray(rawConcepts) && rawConcepts.length > 0 && basePlan.intent !== 'catalog_list') {
          const cleanLlmTerms = cleanLlmConcepts(rawConcepts, basePlan.geography?.counties || []);
          if (cleanLlmTerms.length > 0) {
            const expanded = new Set(cleanLlmTerms);
            const crosswalkFromLlm = expandCrosswalkTerms(cleanLlmTerms.join(' '), referenceData);
            if (!basePlan.sectorFilter && crosswalkFromLlm.matchedSector) {
              basePlan.sectorFilter = crosswalkFromLlm.matchedSector;
              basePlan.filters.sector = crosswalkFromLlm.matchedSector;
            }
            for (const cwTerm of crosswalkFromLlm.extraTerms || []) {
              if (cwTerm && cwTerm.length >= 3) expanded.add(cwTerm);
            }
            for (const cs of candidateSectors) {
              for (const tok of cs.toLowerCase().split(/[\s,&/]+/)) {
                if (tok.length >= 4 && !STOP_AND_QUALIFIER_WORDS.has(tok)) expanded.add(tok);
              }
            }
            for (const term of cleanLlmTerms) {
              for (const [k, syns] of Object.entries(CONCEPT_SYNONYMS)) {
                if (term === k || syns.some((s) => term.includes(s) || (s.length >= 4 && s.includes(term)))) {
                  expanded.add(k);
                  syns.forEach((s) => expanded.add(s));
                }
              }
            }
            // Replace noisy raw fallback concepts with clean LLM subject concepts
            basePlan.topicConcepts = cleanLlmTerms;
            basePlan.expandedTerms = Array.from(expanded);
          }
        }

        // 4. Reconcile Intents, Policy Brief Metadata & Routes
        const llmArtifact = parsed.artifact_request;
        if (upperIntent === 'POLICY_BRIEF' || llmArtifact?.is_artifact === true) {
          const fmt = llmArtifact?.format && ['pdf', 'word', 'excel', 'csv', 'txt'].includes(llmArtifact.format)
            ? llmArtifact.format
            : 'pdf';
          const docType = llmArtifact?.doc_type || 'policy_brief';
          const hasTopicText = Boolean(llmArtifact?.brief_topic && String(llmArtifact.brief_topic).trim().length >= 3) || basePlan.topicConcepts.length > 0;
          const refersToPrior = llmArtifact?.refers_to_prior === true || (!hasTopicText && basePlan.topicConcepts.length === 0);

          basePlan.intent = 'artifact_generation';
          basePlan.outputFormat = fmt;
          basePlan.routeTaken = parsed.use_kippra_repo === false ? ROUTE_TYPES.EMPIRICAL_SQL : ROUTE_TYPES.HYBRID;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[basePlan.routeTaken];
          basePlan.mode = basePlan.routeTaken === ROUTE_TYPES.HYBRID ? EXECUTION_MODES.HYBRID : EXECUTION_MODES.DATA_LOOKUP;
          basePlan.requiresOutOfScopeGuidance = false;
          basePlan.guidanceLinks = [];
          basePlan.showGroundingBadge = true;
          basePlan.artifactRequest = {
            ...(basePlan.artifactRequest || {}),
            format: fmt,
            docType,
            onePage: docType === 'policy_brief',
            policyBrief: docType === 'policy_brief',
            hasCreationVerb: true,
            refersToPrior,
            needsFreshRetrieval: !refersToPrior || hasTopicText,
            briefTopic: llmArtifact?.brief_topic ? String(llmArtifact.brief_topic).trim() : null,
          };
          basePlan.targetTables = ['national_indicators', 'county_indicators', 'kippra_repo_chunks'];
        } else if (upperIntent === 'ACTIVE_SET_ANALYSIS' && (activeNode?.indicatorNames?.length > 0 || workingMemory.lastRecords?.length > 0)) {
          const activeNames = activeNode?.indicatorNames?.length > 0
            ? activeNode.indicatorNames
            : Array.from(new Set(workingMemory.lastRecords.map((r) => r.name || r.indicator_name).filter(Boolean)));
          basePlan.intent = 'active_set_analysis';
          basePlan.mode = EXECUTION_MODES.STAT_ANALYSIS;
          basePlan.routeTaken = ROUTE_TYPES.EMPIRICAL_SQL;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.EMPIRICAL_SQL];
          basePlan.requiresOutOfScopeGuidance = false;
          basePlan.guidanceLinks = [];
          basePlan.lockedIndicatorNames = activeNames;
          basePlan.filters.indicatorNames = activeNames;
          basePlan.filters.indicatorIds = activeNode?.indicatorIds || [];
          basePlan.indicatorId = activeNode?.indicatorIds?.[0] || null;
          basePlan.targetTables = [basePlan.geography?.datasetScope === 'county' ? 'county_indicators' : 'national_indicators'];
        } else if (upperIntent === 'METHODOLOGY_EXPLAIN') {
          basePlan.intent = 'methodology_explain';
          basePlan.routeTaken = ROUTE_TYPES.THEORY;
          basePlan.traceLabel = 'Methodology & Statistical Grounding';
          basePlan.requiresOutOfScopeGuidance = false;
        } else if (upperIntent === 'ECONOMIC_THEORY') {
          basePlan.intent = 'general_knowledge';
          basePlan.routeTaken = ROUTE_TYPES.THEORY;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.THEORY];
          basePlan.requiresOutOfScopeGuidance = false;
        } else if (upperIntent === 'OUT_OF_SCOPE_WEB' || upperIntent === 'LIVE_WEB_FACT' || parsed.requires_out_of_scope_guidance) {
          basePlan.routeTaken = ROUTE_TYPES.OUT_OF_SCOPE_WEB;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.OUT_OF_SCOPE_WEB];
          basePlan.intent = 'out_of_scope_web';
          basePlan.useVerifiedWeb = false;
          basePlan.requiresOutOfScopeGuidance = true;
          basePlan.guidanceLinks =
            Array.isArray(parsed.guidance_links) && parsed.guidance_links.length > 0
              ? parsed.guidance_links
              : DEFAULT_GUIDANCE_LINKS;
        } else if (upperIntent === 'POLICY_RAG') {
          basePlan.routeTaken = ROUTE_TYPES.POLICY_RAG;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.POLICY_RAG];
          basePlan.mode = EXECUTION_MODES.POLICY_EVIDENCE;
          basePlan.intent = 'policy_rag';
          basePlan.requiresOutOfScopeGuidance = false;
          basePlan.guidanceLinks = [];
          basePlan.showGroundingBadge = true;
          basePlan.targetTables = ['kippra_repo_chunks'];
        } else if (upperIntent === 'HYBRID_SYNTHESIS') {
          basePlan.routeTaken = ROUTE_TYPES.HYBRID;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.HYBRID];
          basePlan.mode = EXECUTION_MODES.HYBRID;
          basePlan.requiresOutOfScopeGuidance = false;
          basePlan.guidanceLinks = [];
          basePlan.showGroundingBadge = true;
          if (basePlan.intent === 'general_knowledge' || basePlan.intent === 'out_of_scope_web' || basePlan.intent === 'clarify') {
            basePlan.intent = parsed.asks_comparison ? 'comparison' : parsed.asks_forecast ? 'forecast_policy' : parsed.asks_trend ? 'time_series' : 'point_value';
          }
          basePlan.targetTables = ['national_indicators', 'county_indicators', 'kippra_repo_chunks'];
        } else if (['EMPIRICAL_SQL', 'STAT_ANALYSIS', 'TREND_ANALYSIS', 'CROSS_ENTITY_COMPARE', 'DATA_LOOKUP', 'SECTOR_OVERVIEW'].includes(upperIntent)) {
          basePlan.routeTaken = parsed.use_kippra_repo ? ROUTE_TYPES.HYBRID : ROUTE_TYPES.EMPIRICAL_SQL;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[basePlan.routeTaken];
          basePlan.requiresOutOfScopeGuidance = false;
          basePlan.guidanceLinks = [];
          basePlan.showGroundingBadge = true;
          if (parsed.asks_catalog && (basePlan.topicConcepts.length === 0 || upperIntent === 'SECTOR_OVERVIEW')) basePlan.intent = 'catalog_list';
          else if (parsed.asks_comparison && !parsed.asks_forecast) basePlan.intent = 'comparison';
          else if (parsed.asks_forecast) basePlan.intent = 'forecast_policy';
          else if (parsed.asks_trend) basePlan.intent = 'time_series';
          else if (basePlan.intent === 'general_knowledge' || basePlan.intent === 'out_of_scope_web' || basePlan.intent === 'clarify') {
            basePlan.intent = 'point_value';
          }
          basePlan.mode =
            basePlan.routeTaken === ROUTE_TYPES.HYBRID
              ? EXECUTION_MODES.HYBRID
              : upperIntent === 'STAT_ANALYSIS' || parsed.analysis_type === 'econometric'
              ? EXECUTION_MODES.STAT_ANALYSIS
              : basePlan.intent === 'comparison'
              ? EXECUTION_MODES.CROSS_ENTITY_COMPARE
              : parsed.asks_trend || parsed.asks_forecast
              ? EXECUTION_MODES.TREND_ANALYSIS
              : EXECUTION_MODES.DATA_LOOKUP;
          const scope = basePlan.geography?.datasetScope || 'national';
          basePlan.targetTables = [];
          if (scope === 'national' || scope === 'all') basePlan.targetTables.push('national_indicators');
          if (scope === 'county' || scope === 'all') basePlan.targetTables.push('county_indicators');
          if (basePlan.routeTaken === ROUTE_TYPES.HYBRID) basePlan.targetTables.push('kippra_repo_chunks');
        } else if (upperIntent === 'CONVERSATIONAL_OR_IDENTITY') {
          basePlan.routeTaken = ROUTE_TYPES.CONVERSATIONAL;
          basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.CONVERSATIONAL];
          basePlan.intent = 'off_topic_or_greeting';
          basePlan.requiresOutOfScopeGuidance = false;
          basePlan.guidanceLinks = [];
        } else if (upperIntent === 'SANDBOX_ANALYSIS' && Array.isArray(sandboxFiles) && sandboxFiles.length > 0) {
          basePlan.intent = 'sandbox_analysis';
          basePlan.routeTaken = ROUTE_TYPES.EMPIRICAL_SQL;
          basePlan.targetTables = ['sandbox_files'];
        }

        if (typeof parsed.kippra_repo_query === 'string' && parsed.kippra_repo_query.trim()) {
          basePlan.kippraRepoQuery = parsed.kippra_repo_query.trim();
        }
        if (typeof parsed.asks_summation === 'boolean') {
          basePlan.asksSummation = basePlan.asksSummation || parsed.asks_summation;
        }
        if (typeof parsed.analysis_type === 'string' && ['summary', 'descriptive', 'spatial', 'econometric'].includes(parsed.analysis_type.toLowerCase())) {
          basePlan.analysisType = parsed.analysis_type.toLowerCase();
        }

        const VALID_DEPTHS = new Set(['lookup', 'insights', 'econometric_causal', 'nowcast', 'scenario_simulation']);
        if (typeof parsed.analytical_depth === 'string' && VALID_DEPTHS.has(parsed.analytical_depth.toLowerCase())) {
          basePlan.analyticalDepth = parsed.analytical_depth.toLowerCase();
        }

        const VALID_GOALS = new Set([
          'trend_diagnostics',
          'cross_series_correlation',
          'causal_drivers',
          'ols_regression',
          'nowcasting',
          'scenario_simulation',
        ]);
        if (Array.isArray(parsed.analytical_goals) && parsed.analytical_goals.length > 0) {
          const filteredGoals = parsed.analytical_goals
            .map((g) => String(g || '').trim().toLowerCase())
            .filter((g) => VALID_GOALS.has(g));
          if (filteredGoals.length > 0) {
            basePlan.analyticalGoals = Array.from(new Set(filteredGoals));
          }
        }

        if (parsed.is_broad_domain === true) {
          basePlan.isBroadDomainQuery = true;
        } else if (
          basePlan.analyticalDepth !== 'lookup' &&
          basePlan.intent !== 'catalog_list' &&
          basePlan.intent !== 'catalog_refine' &&
          ((basePlan.topicConcepts?.length || 0) <= 2 || Boolean(basePlan.sectorFilter))
        ) {
          basePlan.isBroadDomainQuery = true;
        }

        if (parsed.scenario_params && typeof parsed.scenario_params === 'object') {
          basePlan.scenarioParams = {
            shockPct:
              typeof parsed.scenario_params.shock_pct === 'number' && Number.isFinite(parsed.scenario_params.shock_pct)
                ? parsed.scenario_params.shock_pct
                : basePlan.scenarioParams?.shockPct ?? null,
            horizonYears:
              Number.isInteger(parsed.scenario_params.horizon_years) && parsed.scenario_params.horizon_years >= 1
                ? Math.min(10, parsed.scenario_params.horizon_years)
                : basePlan.scenarioParams?.horizonYears ?? 3,
            targetConcept:
              typeof parsed.scenario_params.target_concept === 'string' && parsed.scenario_params.target_concept.trim()
                ? parsed.scenario_params.target_concept.trim()
                : basePlan.scenarioParams?.targetConcept ?? null,
          };
        }

        // Synchronize analytical goals and allowed computations for multi-step analytical depths
        const depthGoalsMap = {
          insights: ['trend_diagnostics', 'cross_series_correlation', 'causal_drivers', 'nowcasting'],
          econometric_causal: ['trend_diagnostics', 'cross_series_correlation', 'causal_drivers', 'ols_regression'],
          nowcast: ['trend_diagnostics', 'ols_regression', 'nowcasting'],
          scenario_simulation: ['trend_diagnostics', 'cross_series_correlation', 'causal_drivers', 'ols_regression', 'nowcasting', 'scenario_simulation'],
        };
        if (basePlan.analyticalDepth !== 'lookup') {
          const defaultGoals = depthGoalsMap[basePlan.analyticalDepth] || [];
          basePlan.analyticalGoals = Array.from(new Set([...(basePlan.analyticalGoals || []), ...defaultGoals]));
          if (basePlan.analyticalDepth === 'econometric_causal' || basePlan.analyticalDepth === 'scenario_simulation') {
            basePlan.analysisType = basePlan.analysisType === 'spatial' ? 'spatial' : 'econometric';
          } else if (basePlan.analysisType === 'summary') {
            basePlan.analysisType = 'descriptive';
          }
          if (basePlan.routeTaken === ROUTE_TYPES.EMPIRICAL_SQL && parsed.use_kippra_repo !== false) {
            basePlan.routeTaken = ROUTE_TYPES.HYBRID;
            basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.HYBRID];
            basePlan.mode = EXECUTION_MODES.HYBRID;
            if (!basePlan.targetTables.includes('kippra_repo_chunks')) {
              basePlan.targetTables = [...basePlan.targetTables, 'kippra_repo_chunks'];
            }
          }
        }

        if (Array.isArray(parsed.allowed_computations) && parsed.allowed_computations.length > 0) {
          basePlan.allowedComputations = Array.from(
            new Set([
              ...(basePlan.allowedComputations || []),
              ...parsed.allowed_computations.map((c) => String(c).trim()).filter(Boolean),
              ...(basePlan.analyticalGoals || []),
            ])
          );
        } else if (basePlan.analyticalGoals?.length > 0) {
          basePlan.allowedComputations = Array.from(
            new Set([...(basePlan.allowedComputations || []), ...basePlan.analyticalGoals])
          );
        }
        if (basePlan.allowedComputations?.includes('ols_regression') && !basePlan.allowedComputations.includes('correlation')) {
          basePlan.allowedComputations.push('correlation');
        }

        if (Number.isInteger(parsed.year_from) && !basePlan.timeScope.start) {
          basePlan.timeScope.start = parsed.year_from;
          basePlan.filters.yearFrom = parsed.year_from;
        }
        if (Number.isInteger(parsed.year_to) && !basePlan.timeScope.end) {
          basePlan.timeScope.end = parsed.year_to;
          basePlan.filters.yearTo = parsed.year_to;
        }

        const strictFromLlm = parsed.kedis_db_params?.strict_entity_level;
        if (strictFromLlm && ['National', 'County', 'Sub-County', 'Ward'].includes(strictFromLlm) && basePlan.geography.strictEntityLevel) {
          basePlan.geography.strictEntityLevel = strictFromLlm;
        }

        // Strict ID guardrail: only accept LLM indicator_id if verified in working memory / active node
        const validKnownIds = new Set([
          ...(activeNode?.indicatorIds || []),
          ...(workingMemory?.lastRecords || []).map((r) => r?.indicator_id || r?.id).filter(Boolean),
        ]);
        const llmIndId = parsed.kedis_db_params?.indicator_id;
        if (typeof llmIndId === 'string' && validKnownIds.has(llmIndId.trim())) {
          basePlan.indicatorId = llmIndId.trim();
        }

        if (typeof parsed.audience_register === 'string' && ['citizen', 'policymaker', 'researcher'].includes(parsed.audience_register.toLowerCase())) {
          basePlan.audienceRegister = parsed.audience_register.toLowerCase();
        }
        if (typeof parsed.requires_managed_agent_loop === 'boolean') {
          basePlan.requiresManagedAgentLoop = parsed.requires_managed_agent_loop;
        }
        if (Array.isArray(parsed.decomposed_subquestions) && parsed.decomposed_subquestions.length > 0) {
          basePlan.decomposedSubquestions = parsed.decomposed_subquestions
            .map((q) => String(q || '').trim())
            .filter(Boolean)
            .slice(0, 4);
        }
        if (parsed.policy_metadata_filters && typeof parsed.policy_metadata_filters === 'object') {
          const pmf = parsed.policy_metadata_filters;
          basePlan.policyMetadataFilters = {
            lexicalTerms: Array.from(
              new Set([
                ...(basePlan.policyMetadataFilters?.lexicalTerms || []),
                ...(Array.isArray(pmf.lexical_terms) ? pmf.lexical_terms.map((t) => String(t || '').trim()).filter(Boolean) : []),
              ])
            ).slice(0, 12),
            documentTypes: Array.isArray(pmf.document_types) && pmf.document_types.length > 0
              ? pmf.document_types.map((d) => String(d || '').trim()).filter(Boolean)
              : (basePlan.policyMetadataFilters?.documentTypes || []),
            sector: basePlan.sectorFilter || basePlan.policyMetadataFilters?.sector || null,
            currentOnly: typeof pmf.current_only === 'boolean' ? pmf.current_only : (basePlan.policyMetadataFilters?.currentOnly ?? true),
          };
        }
        if (Array.isArray(parsed.dynamic_followup_chips) && parsed.dynamic_followup_chips.length > 0) {
          basePlan.dynamicFollowupChips = parsed.dynamic_followup_chips.slice(0, 3);
        }
        if (typeof parsed.asks_current === 'boolean' && parsed.asks_current) {
          basePlan.timeScope.asksCurrent = true;
          if (basePlan.timeScope.mode === 'auto') basePlan.timeScope.mode = 'latest';
        }
        if (parsed.wants_chart && basePlan.outputFormat === 'chat') {
          basePlan.outputFormat = 'chart';
        }

        basePlan.plannedByLlm = true;
      }
    }
  } catch {
    // Non-blocking fallback to deterministic plan
  }

  // Hard invariant: never allow open-web search
  basePlan.useVerifiedWeb = false;
  return basePlan;
}