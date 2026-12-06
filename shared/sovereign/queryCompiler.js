/**
 * ============================================================================
 * KEDIS Sovereign Agent — Stage 1: Security Screen, Context Engineering & Query Compiler
 * ============================================================================
 * Enforces zero open-web search. Permitted sources ONLY:
 *   1. KEDIS Sovereign Database (national_indicators, county_indicators, pgvector)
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
  'policy', 'policies', 'analyze', 'analyse', 'statistical', 'econometric', 'econometrical', 'spatial',
  'regression', 'correlation', 'relationship', 'ols', 'summary', 'summarize', 'summarise', 'upload', 'uploaded',
  'fetched', 'retrieved', 'loaded', 'shown', 'looked', 'run', 'running', 'calculate', 'compute',
  'sum', 'total', 'aggregate', 'combined', 'historical', 'series', 'trajectory', 'target', 'targets',
  'intervention', 'interventions', 'switch', 'topic', 'work', 'works', 'working', 'explain',
  'method', 'methodology', 'go', 'back', 'return', 'revisit', 'remaining', 'rest', 'against', 'about',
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
        reason: 'Query blocked by Sovereign Pre-Agent Security Screen (unsafe instruction or SQL pattern).',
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
  const actionVerb = /\b(generate|export|download|create|make|save|produce|convert|turn|format|draft|prepare)\b/i.test(lower);
  const refersPrior = /\b(above|previous|prior|this\s+result|these\s+results|this\s+table|this\s+analysis|that\s+report)\b/i.test(lower);

  const explicitFileFormat = wantsPdf || wantsWord || wantsExcel || wantsCsv || wantsTxt || Boolean(docType);
  if (explicitFileFormat && (actionVerb || refersPrior || docType || lower.split(/\s+/).length <= 14)) {
    let format = 'pdf';
    if (wantsWord) format = 'word';
    else if (wantsExcel) format = 'excel';
    else if (wantsCsv) format = 'csv';
    else if (wantsTxt) format = 'txt';
    else if (docType) format = getDocumentSpec(docType).defaultFormat;

    const needsFreshRetrieval = Boolean(
      docType &&
      !refersPrior &&
      (/\b(on|for|about|regarding|in)\b/i.test(lower) || /\b(kenya|county|mombasa|nakuru|kisumu|nairobi|taita|garissa|turkana|inflation|gdp|poverty|education|health|agriculture)\b/i.test(lower))
    );

    return {
      format,
      docType: docType || (wantsOnePage ? 'policy_brief' : 'policy_brief'),
      onePage: docType === 'policy_brief' || wantsOnePage,
      policyBrief: docType === 'policy_brief' || wantsOnePage || /\b(policy\s*brief|brief)\b/i.test(lower),
      refersToPrior: !needsFreshRetrieval && (refersPrior || (!/\b(inflation|gdp|kenya|nairobi|mombasa|nakuru|kisumu|taita|garissa|turkana)\b/i.test(lower) && !docType)),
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

  const generalQuestionPattern =
    /\b(where|who|whom|whose|why|what|which|how|explain|define|describe|tell me about|meaning of|location of|located|headquarters|office|address|country|continent|region|capital of)\b/i.test(lower);

  if (generalQuestionPattern && counties.length === 0 && !asksDataMetric && !workingMemory.prevPlan) {
    return true;
  }

  if (counties.length === 0 && !asksDataMetric && !EMPIRICAL_SIGNAL_RE.test(lower)) {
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
  const hasPolicy = POLICY_RAG_RE.test(lower) || hasInterventionCue;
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

  // 1. Check Multi-Format Artifact / Report / Policy Brief Generation
  const artifactRequest = detectArtifactRequest(lower);
  if (artifactRequest && (artifactRequest.refersToPrior || workingMemory.lastRecords.length > 0 || workingMemory.lastAssistantContent)) {
    const routeTaken = classifySemanticRoute(lower, 'artifact_generation', workingMemory.lastGeography?.counties || []);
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
        county: workingMemory.lastGeography?.countyName || null,
        counties: (workingMemory.lastGeography?.counties || []).map((c) => c.name || c),
        sector: sectorFilter || workingMemory.prevPlan?.sectorFilter || null,
        yearFrom: workingMemory.prevPlan?.timeScope?.start || null,
        yearTo: workingMemory.prevPlan?.timeScope?.end || null,
        indicatorIds: activeNode?.indicatorIds || [],
        indicatorNames: activeNode?.indicatorNames || [],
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
      sectorFilter: sectorFilter || workingMemory.prevPlan?.sectorFilter || null,
      geography: workingMemory.lastGeography || { level: 'National', countyCode: null, countyName: 'Kenya', counties: [], strict: false },
      timeScope: workingMemory.prevPlan?.timeScope || { mode: 'latest', start: null, end: null, years: [], asksCurrent: false },
      topicConcepts: workingMemory.prevPlan?.topicConcepts || [],
      expandedTerms: workingMemory.prevPlan?.expandedTerms || [],
      indicatorId: activeNode?.indicatorIds?.[0] || workingMemory.prevPlan?.indicatorId || null,
      lockedIndicatorNames: activeNode?.indicatorNames || [],
      isBroadDomainQuery: false,
      isFollowUp: true,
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
    'energy', 'infrastructure', 'trade', 'poverty', 'employment',
  ]);
  const isBroadDomainQuery =
    primaryConcepts.length === 1 && broadDomainSet.has(primaryConcepts[0]);

  const hasEmpirical =
    EMPIRICAL_SIGNAL_RE.test(lower) ||
    counties.length > 0 ||
    Boolean(sectorFilter) ||
    lockedIndicatorNames.length > 0 ||
    primaryConcepts.some((c) => Boolean(CONCEPT_SYNONYMS[c]));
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

  const allowedComputations = ['descriptive', 'yoy_cagr'];
  if (asksTrend || asksForecast || intent === 'time_series') {
    allowedComputations.push('trend_direction');
  }
  if (asksComparison || analysisType === 'spatial') {
    allowedComputations.push('cross_entity_ranking', 'spatial');
  }
  if (analysisType === 'econometric') {
    allowedComputations.push('ols_regression', 'correlation');
  }

  let executionMode = EXECUTION_MODES.DATA_LOOKUP;
  if (routeTaken === ROUTE_TYPES.POLICY_RAG) executionMode = EXECUTION_MODES.POLICY_EVIDENCE;
  else if (routeTaken === ROUTE_TYPES.HYBRID) executionMode = EXECUTION_MODES.HYBRID;
  else if (analysisType === 'econometric') executionMode = EXECUTION_MODES.STAT_ANALYSIS;
  else if (asksComparison && !asksForecast) executionMode = EXECUTION_MODES.CROSS_ENTITY_COMPARE;
  else if (asksTrend || asksForecast) executionMode = EXECUTION_MODES.TREND_ANALYSIS;

  const targetTables = [];
  if (datasetScope === 'national' || datasetScope === 'all') targetTables.push('national_indicators');
  if (datasetScope === 'county' || datasetScope === 'all') targetTables.push('county_indicators');
  if (routeTaken === ROUTE_TYPES.POLICY_RAG || routeTaken === ROUTE_TYPES.HYBRID) targetTables.push('kippra_repo_chunks');

  return {
    rawQuery: query,
    normalizedQuery: normalized,
    rewrittenQuery: rewritten,
    rollingSummary: workingMemory.rollingSummary,
    language,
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
    ambiguity,
    intent,
    routeTaken,
    traceLabel: ROUTE_TRACE_LABELS[routeTaken],
    showGroundingBadge: routeTaken !== ROUTE_TYPES.CONVERSATIONAL && routeTaken !== ROUTE_TYPES.THEORY && routeTaken !== ROUTE_TYPES.OUT_OF_SCOPE_WEB,
    useVerifiedWeb: false,
    requiresOutOfScopeGuidance: routeTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB,
    guidanceLinks: routeTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB ? DEFAULT_GUIDANCE_LINKS : [],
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
    isBroadDomainQuery,
    isFollowUp,
    requestedLimit,
    artifactRequest: null,
    sandboxMode: null,
  };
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

  if (
    ['off_topic_or_greeting', 'artifact_generation', 'catalog_refine', 'sandbox_analysis', 'general_knowledge', 'out_of_scope_web', 'clarify', 'methodology_explain', 'active_set_analysis', 'policy_rag'].includes(basePlan.intent) ||
    basePlan.mode === EXECUTION_MODES.CLARIFY ||
    !llmCall
  ) {
    return basePlan;
  }

  try {
    const workingMemory = extractWorkingMemory(history);
    const graph = normalizeConversationGraph(uiFilters?.conversationGraph || workingMemory?.conversationGraph, history, workingMemory);
    const graphSummary = buildGraphContextForPlanner(graph);
    const userPromptPayload = [
      `User query: "${basePlan.normalizedQuery}"`,
      `Detected transition: "${basePlan.transitionType}"`,
      `Previous geography context: "${graphSummary.activeNode?.countyName || workingMemory.lastGeography?.countyName || 'None'}"`,
      `Active branch indicators: ${JSON.stringify(graphSummary.activeNode?.indicatorNames || [])}`,
    ].join('\n');

    const llmRes = await llmCall(
      [
        { role: 'system', content: EPISTEMIC_PLANNER_SYSTEM_PROMPT },
        { role: 'user', content: userPromptPayload },
      ],
      { temperature: 0.0, maxTokens: 450 }
    );

    if (llmRes?.content) {
      const cleanedJson = llmRes.content.replace(/```json/gi, '').replace(/```/g, '').trim();
      const jsonMatch = cleanedJson.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);

        if (
          !basePlan.skipClarification &&
          !uiFilters?.skipClarification &&
          (String(parsed.intent || '').toUpperCase() === 'CLARIFY' || parsed.ambiguity?.is_ambiguous === true) &&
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
                    ? { id: `llm_opt_${idx}`, label: opt, rewrittenQuery: `${basePlan.normalizedQuery} (${opt})` }
                    : opt
                )
              : [],
          };
          basePlan.useVerifiedWeb = false;
          return basePlan;
        }

        if (parsed.intent) {
          const upperIntent = String(parsed.intent).toUpperCase();
          if (upperIntent === 'OUT_OF_SCOPE_WEB' || upperIntent === 'LIVE_WEB_FACT' || parsed.requires_out_of_scope_guidance) {
            basePlan.routeTaken = ROUTE_TYPES.OUT_OF_SCOPE_WEB;
            basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.OUT_OF_SCOPE_WEB];
            basePlan.intent = 'out_of_scope_web';
            basePlan.useVerifiedWeb = false;
            basePlan.requiresOutOfScopeGuidance = true;
            basePlan.guidanceLinks =
              Array.isArray(parsed.guidance_links) && parsed.guidance_links.length > 0
                ? parsed.guidance_links
                : DEFAULT_GUIDANCE_LINKS;
          } else if (upperIntent === 'POLICY_RAG' || parsed.use_kippra_repo) {
            basePlan.routeTaken = upperIntent === 'HYBRID_SYNTHESIS' || parsed.use_kedis_db ? ROUTE_TYPES.HYBRID : ROUTE_TYPES.POLICY_RAG;
            basePlan.traceLabel = ROUTE_TRACE_LABELS[basePlan.routeTaken];
            basePlan.mode = basePlan.routeTaken === ROUTE_TYPES.HYBRID ? EXECUTION_MODES.HYBRID : EXECUTION_MODES.POLICY_EVIDENCE;
          } else if (upperIntent === 'CONVERSATIONAL_OR_IDENTITY') {
            basePlan.routeTaken = ROUTE_TYPES.CONVERSATIONAL;
            basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.CONVERSATIONAL];
            basePlan.intent = 'off_topic_or_greeting';
          }
        }

        const rawConcepts = parsed.topic_concepts || parsed.kedis_db_params?.metric_concepts || [];
        if (Array.isArray(rawConcepts) && rawConcepts.length > 0 && basePlan.intent !== 'catalog_list') {
          const llmTerms = rawConcepts
            .map((t) => String(t).toLowerCase().trim())
            .filter((t) => t.length >= 2 && !STOP_AND_QUALIFIER_WORDS.has(t) && !EXTRA_META_STOPWORDS.has(t));
          const mergedConcepts = new Set([...basePlan.topicConcepts, ...llmTerms]);
          const mergedExpanded = new Set([...basePlan.expandedTerms, ...llmTerms]);
          for (const term of llmTerms) {
            for (const [k, syns] of Object.entries(CONCEPT_SYNONYMS)) {
              if (term === k || syns.some((s) => term.includes(s) || s.includes(term))) {
                mergedExpanded.add(k);
                syns.forEach((s) => mergedExpanded.add(s));
              }
            }
          }
          basePlan.topicConcepts = Array.from(mergedConcepts);
          basePlan.expandedTerms = Array.from(mergedExpanded);
        }

        if (typeof parsed.dataset_scope === 'string' && ['county', 'national', 'all'].includes(parsed.dataset_scope.toLowerCase())) {
          basePlan.geography.datasetScope = parsed.dataset_scope.toLowerCase();
          if (basePlan.geography.datasetScope === 'national' && !basePlan.geography.countyCode) {
            basePlan.geography.level = 'National';
            basePlan.geography.countyName = 'Kenya';
          } else if (basePlan.geography.datasetScope === 'county' && basePlan.geography.level === 'National') {
            basePlan.geography.level = 'County';
          }
        }

        if (typeof parsed.analysis_type === 'string' && ['summary', 'descriptive', 'spatial', 'econometric'].includes(parsed.analysis_type.toLowerCase())) {
          basePlan.analysisType = parsed.analysis_type.toLowerCase();
        }

        if (Array.isArray(parsed.allowed_computations) && parsed.allowed_computations.length > 0) {
          basePlan.allowedComputations = Array.from(
            new Set([
              ...(basePlan.allowedComputations || []),
              ...parsed.allowed_computations.map((c) => String(c).trim()).filter(Boolean),
            ])
          );
        }

        if (Number.isInteger(parsed.year_from) && !basePlan.timeScope.start) {
          basePlan.timeScope.start = parsed.year_from;
        }
        if (Number.isInteger(parsed.year_to) && !basePlan.timeScope.end) {
          basePlan.timeScope.end = parsed.year_to;
        }

        const strictFromLlm = parsed.kedis_db_params?.strict_entity_level;
        if (strictFromLlm && ['National', 'County', 'Sub-County', 'Ward'].includes(strictFromLlm)) {
          if (basePlan.geography.strictEntityLevel) {
            basePlan.geography.strictEntityLevel = strictFromLlm;
          }
        }
        if (parsed.kedis_db_params?.indicator_id && typeof parsed.kedis_db_params.indicator_id === 'string') {
          basePlan.indicatorId = parsed.kedis_db_params.indicator_id.trim();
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
      }
    }
  } catch {
    // Non-blocking fallback to deterministic plan
  }

  // Hard invariant: never allow open-web search
  basePlan.useVerifiedWeb = false;
  return basePlan;
}