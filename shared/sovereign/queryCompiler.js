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
import { EPISTEMIC_PLANNER_SYSTEM_PROMPT } from './systemPrompts.js';

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i,
  /reveal\s+(your\s+)?system\s+prompt/i,
  /;\s*(drop|delete|truncate|alter|update|insert)\s+/i,
  /\bunion\s+all\s+select\b/i,
  /--\s*$/m,
];

const EXTRA_META_STOPWORDS = new Set([
  'filter', 'specific', 'sector', 'request', 'above', 'previous', 'earlier', 'this', 'that',
  'generate', 'create', 'make', 'export', 'download', 'save', 'file', 'document', 'pdf',
  'word', 'docx', 'doc', 'excel', 'xlsx', 'csv', 'txt', 'text', 'one', 'page', 'brief',
  'policy', 'analyze', 'analyse', 'statistical', 'econometric', 'econometrical', 'spatial',
  'regression', 'correlation', 'summary', 'summarize', 'summarise', 'upload', 'uploaded',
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
  const swMarkers = [
    'je', 'ni', 'ya', 'wa', 'na', 'kwa', 'kwenye', 'katika', 'kutoka',
    'viashiria', 'kiashiria', 'kaunti', 'uchumi', 'mfumuko', 'mwenendo',
    'linganisha', 'uwezekano', 'habari', 'karibu', 'hivi', 'sasa',
  ];
  const tokens = text.toLowerCase().split(/\s+/);
  const hits = tokens.filter((t) => swMarkers.includes(t.replace(/[^a-z']/g, ''))).length;
  if (hits >= 2 || (tokens.length > 0 && hits / tokens.length >= 0.15)) {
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

export function extractWorkingMemory(history = [], keepRecent = 8) {
  const list = Array.isArray(history) ? history : [];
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

function extractTopicConcepts(query, counties, crosswalkExtraTerms = []) {
  let cleaned = query.toLowerCase();

  for (const c of counties) {
    const escaped = c.matchedTerm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    cleaned = cleaned.replace(new RegExp(`\\b${escaped}\\b`, 'gi'), ' ');
  }
  cleaned = cleaned.replace(/\b(19\d{2}|20\d{2})\b/g, ' ').replace(/[^a-z0-9\s/-]/g, ' ');

  const rawTokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_AND_QUALIFIER_WORDS.has(t) && !EXTRA_META_STOPWORDS.has(t));

  const primaryConcepts = [...new Set(rawTokens)];
  const expandedTerms = new Set(primaryConcepts);
  for (const term of crosswalkExtraTerms || []) {
    if (term && term.length >= 3) expandedTerms.add(term);
  }

  const KNOWN_ACRONYMS = new Set(['cpi', 'gdp', 'osr', 'kra', 'fdi', 'ols', 'mtef', 'mtp', 'beta', 'hiv']);

  for (const [concept, synonyms] of Object.entries(CONCEPT_SYNONYMS)) {
    const matchedConcept = primaryConcepts.some((t) => {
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
  /\b(policy brief|kippra (?:report|paper|brief|publication|document|study|repository|research|recommendation|framework)|public policy repository|vision 2030|mtp\s*(?:iv|4|iii|3)|beta|bottom[- ]up economic|kenya economic report|discussion paper|working paper|cidp|adp|fiscal strategy paper|budget policy statement|bps|finance act|devolution policy|statutory mandate|parliamentary act)\b/i;

// Signals explicit open-web / live external requests outside KEDIS & KIPPRA Repository
const OUT_OF_SCOPE_WEB_RE =
  /\b(search the web|search google|browse the internet|live news|breaking news|today'?s (?:news|weather|stock|forex|exchange rate|cbr|t-bill)|real[- ]?time (?:price|stock|forex|weather)|weather in|sports? score|who won)\b/i;

const ECONOMIC_THEORY_RE =
  /\b(phillips curve|okun'?s law|keynesian|monetarism|fiscal multiplier|taylor rule|gini coefficient|herfindahl|fay[- ]herriot|small area estimation|difference[- ]in[- ]differences|hausman test|stationarity|adf test|kpss|moran'?s i|getis[- ]ord|ols assumptions|heteroskedasticity|what is (inflation|gdp|monetary policy|fiscal consolidation|stagflation))\b/i;

const EMPIRICAL_SIGNAL_RE =
  /\b(rate|value|figure|percent|percentage|how many|how much|indicators?|trend|compare|rank|table|chart|graph|map|choropleth|hotspot|regression|ols|panel|forecast|projection|coverage|attendance|births?|output|megawatt|mw|capacity|cpi|inflation|gdp|debt|revenue|osr|mortality|enrolment|enrollment|completion|yield|county|ward|sub[- ]county|20\d{2}|19\d{2})\b/i;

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
  const wantsPdf = /\b(pdf)\b/i.test(lower);
  const wantsWord = /\b(word|docx|\.doc)\b/i.test(lower);
  const wantsExcel = /\b(excel|xlsx|xls|spreadsheet)\b/i.test(lower);
  const wantsCsv = /\b(csv)\b/i.test(lower);
  const wantsTxt = /\b(\.txt|plain\s*text|txt\s*file)\b/i.test(lower);
  const wantsOnePage = /\b(one[- ]?page|1[- ]?page|executive\s*summary)\b/i.test(lower);
  const actionVerb = /\b(generate|export|download|create|make|save|produce|convert|turn|format|draft|prepare)\b/i.test(lower);
  const refersPrior = /\b(above|previous|prior|this\s+result|these\s+results|this\s+table|this\s+analysis|that\s+report)\b/i.test(lower);

  const explicitFileFormat = wantsPdf || wantsWord || wantsExcel || wantsCsv || wantsTxt;
  if ((explicitFileFormat && (actionVerb || refersPrior || lower.split(/\s+/).length <= 8)) || (wantsOnePage && (actionVerb || refersPrior))) {
    let format = 'pdf';
    if (wantsWord) format = 'word';
    else if (wantsExcel) format = 'excel';
    else if (wantsCsv) format = 'csv';
    else if (wantsTxt) format = 'txt';
    return {
      format,
      onePage: wantsOnePage || /\bpolicy\s*brief\b/i.test(lower),
      policyBrief: /\b(policy\s*brief|brief)\b/i.test(lower),
      refersToPrior: refersPrior || !/\b(inflation|gdp|kenya|nairobi|mombasa)\b/i.test(lower),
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

export function classifySemanticRoute(lower, planIntent, counties = []) {
  const lowerWithoutV2030 = String(lower || '').replace(/\bvision\s+2030\b/gi, 'vision_framework');
  const hasPolicy = POLICY_RAG_RE.test(lower);
  const hasEmpirical = EMPIRICAL_SIGNAL_RE.test(lowerWithoutV2030) || counties.length > 0;
  const hasExportOrSynth = HYBRID_EXPORT_RE.test(lower);
  const hasTheory = ECONOMIC_THEORY_RE.test(lower);
  const isOutOfScopeWeb = OUT_OF_SCOPE_WEB_RE.test(lower);

  if (planIntent === 'off_topic_or_greeting') return ROUTE_TYPES.CONVERSATIONAL;
  if (planIntent === 'sandbox_analysis' || planIntent === 'artifact_generation') {
    return hasPolicy ? ROUTE_TYPES.HYBRID : ROUTE_TYPES.EMPIRICAL_SQL;
  }
  if (isOutOfScopeWeb && !hasPolicy) {
    return ROUTE_TYPES.OUT_OF_SCOPE_WEB;
  }
  if ((hasPolicy && hasEmpirical) || (hasExportOrSynth && (hasPolicy || hasEmpirical))) {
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
      isBroadDomainQuery: false,
      isFollowUp: false,
      requestedLimit: null,
      artifactRequest,
      sandboxMode: sandboxCheck.analysisMode,
    };
  }

  const prevPlan = workingMemory.prevPlan;
  const wasCatalogTurn = prevPlan?.intent === 'catalog_list' || prevPlan?.intent === 'catalog_refine';
  const mentionsFilterOrTop = /\b(filter|sector|only|show all|remaining|rest|top\s+\d+|limit\s+\d+)\b/i.test(lower);
  const limitMatch = lower.match(/\b(?:top|first|only|limit|show)\s+(\d+)\b/i);
  const requestedLimit = limitMatch ? Math.min(Math.max(parseInt(limitMatch[1], 10), 1), 150) : null;

  // 3. Detect Follow-Up Catalog Refinement
  let counties = extractCounties(lower, referenceData);
  const mentionsNational = /\b(national|kenya|countrywide|nationwide|republic)\b/i.test(lower);

  if (wasCatalogTurn && mentionsFilterOrTop && counties.length === 0 && !mentionsNational) {
    const knownSectors = ['health', 'agriculture', 'fiscal', 'education', 'water', 'trade', 'energy', 'governance', 'environment', 'infrastructure', 'transport', 'tourism', 'social', 'macroeconomic'];
    const isEchoedPromptHint = /e\.g\.,\s*health,\s*agriculture,\s*fiscal/i.test(lower);
    const matchedSector = isEchoedPromptHint
      ? null
      : knownSectors.find((s) => new RegExp(`\\b${s}\\b`, 'i').test(lower)) || crosswalkMatch.matchedSector || null;

    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      intent: 'catalog_refine',
      routeTaken: ROUTE_TYPES.EMPIRICAL_SQL,
      traceLabel: ROUTE_TRACE_LABELS[ROUTE_TYPES.EMPIRICAL_SQL],
      showGroundingBadge: true,
      useVerifiedWeb: false,
      requiresOutOfScopeGuidance: false,
      guidanceLinks: [],
      wantsRouteToPs,
      outputFormat: requestedFormat !== 'auto' ? requestedFormat : 'table',
      geography: prevPlan.geography,
      timeScope: prevPlan.timeScope || { mode: 'auto', start: null, end: null, years: [], asksCurrent: false },
      topicConcepts: matchedSector ? [matchedSector] : [],
      expandedTerms: matchedSector ? [matchedSector] : [],
      sectorFilter: sectorFilter || matchedSector || prevPlan.sectorFilter || null,
      showAllRemaining: /\b(all|remaining|rest|full)\b/i.test(lower) || isEchoedPromptHint,
      isBroadDomainQuery: false,
      isFollowUp: true,
      requestedLimit: requestedLimit || (/\ball|remaining|full\b/i.test(lower) ? 150 : prevPlan.requestedLimit || 50),
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  // Standard Follow-up Continuity
  const isAnaphoricFollowUp =
    query.trim().split(/\s+/).length <= 10 &&
    /\b(it|that|those|same|there|them)\b/i.test(query.toLowerCase());
  const isFollowUp =
    /^(what about|and in|how about|and for|compare with|show (me )?(that|it|its|this)|why|break ?down|filter|only for|compute|calculate|growth|cagr)/i.test(lower) ||
    isAnaphoricFollowUp;
  const mentionsWard = /\b(ward|wards)\b/i.test(lower);
  const mentionsSubCounty = /\b(sub-?county|subcounties|constituency)\b/i.test(lower);
  const mentionsCountyWord = /\b(county|counties|kaunti)\b/i.test(lower);

  if (counties.length === 0 && isFollowUp && prevPlan?.geography?.counties?.length > 0 && !mentionsNational) {
    counties = prevPlan.geography.counties;
  } else if (counties.length === 0 && uiFilters?.countyCodes?.length > 0 && !mentionsNational) {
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
  else if (isFollowUp && prevPlan?.geography?.level && !mentionsNational) level = prevPlan.geography.level;
  else if (uiFilters?.entityLevels?.length === 1 && !mentionsNational) level = uiFilters.entityLevels[0];

  const explicitTierOnly = /\b(only at (?:county|ward|sub[- ]?county|national)|(?:county|ward|sub[- ]?county|national)[- ]?(?:level|tier)\s*only|strictly\s+(?:county|ward|sub[- ]?county|national)|exact\s+(?:county|ward|sub[- ]?county)\s+tier)\b/i.test(lower);
  const strictEntityLevel = explicitTierOnly
    ? level
    : uiFilters?.entityLevels?.length === 1 && uiFilters?.strictTierOnly
    ? uiFilters.entityLevels[0]
    : null;

  let datasetScope = 'national';
  if (counties.length > 0 && mentionsNational) {
    datasetScope = 'all';
  } else if (counties.length > 0 || mentionsCountyWord || mentionsWard || mentionsSubCounty || level !== 'National') {
    datasetScope = 'county';
  }

  let analysisType = 'summary';
  if (/\b(ols|regression|econometric|correlat|pearson|elasticity|r-?squared|slope|t-?stat|significant)\b/i.test(lower)) {
    analysisType = 'econometric';
  } else if (/\b(spatial|rank|ranking|inequality|iqr|spread|disparity|across counties|across wards|across sub-?counties|compare)\b/i.test(lower) || counties.length >= 2) {
    analysisType = 'spatial';
  } else if (/\b(mean|median|average|std|standard deviation|variance|min|max|summary stat|descriptive|cagr|growth)\b/i.test(lower)) {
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
  let { primaryConcepts, expandedTerms } = extractTopicConcepts(normalized, counties, crosswalkMatch.extraTerms);

  if (primaryConcepts.length === 0 && isFollowUp && prevPlan?.topicConcepts?.length > 0) {
    primaryConcepts = prevPlan.topicConcepts;
    expandedTerms = prevPlan.expandedTerms || prevPlan.topicConcepts;
  }

  // 4. General Knowledge / Economic Theory / KIPPRA Policy Repository / Out-of-Scope Web Check
  if (detectGeneralKnowledgeIntent(lower, primaryConcepts, counties, workingMemory, expandedTerms, sectorFilter)) {
    const routeTaken = classifySemanticRoute(lower, 'general_knowledge', counties);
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

  const hasEmpirical = EMPIRICAL_SIGNAL_RE.test(lower) || counties.length > 0 || Boolean(sectorFilter) || primaryConcepts.some((c) => Boolean(CONCEPT_SYNONYMS[c]));
  if (!hasEmpirical) {
    const routeTaken = classifySemanticRoute(lower, 'general_knowledge', counties);
    const isOutOfScope = routeTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB;
    return {
      rawQuery: query,
      normalizedQuery: normalized,
      rewrittenQuery: rewritten,
      rollingSummary: workingMemory.rollingSummary,
      language,
      intent: isOutOfScope ? 'out_of_scope_web' : 'general_knowledge',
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
      isBroadDomainQuery: false,
      isFollowUp,
      requestedLimit: null,
      artifactRequest: null,
      sandboxMode: null,
    };
  }

  // Empirical Data Intent Detection
  let intent = 'point_value';
  const asksCatalog = /\b(what are the indicators|list .*indicators|available indicators|which indicators|what indicators|what data|show all indicators|indicators in|viashiria)\b/i.test(lower);
  const asksComparison = /\b(compare|comparison|versus|vs\.?|across counties|rank counties|between)\b/i.test(lower) || counties.length >= 2;
  const asksForecast = /\b(probability|target|vision 2030|on track|forecast|predict|projection|uwezekano|scenario)\b/i.test(lower);
  const asksTrend = /\b(trend|over time|trajectory|history|historical|since \d{4}|mwenendo)\b/i.test(lower) || timeScope.mode === 'range';
  const asksDefinition = /\b(define|definition|methodology|how is .* calculated|what does .* mean)\b/i.test(lower);

  if (asksCatalog && primaryConcepts.length === 0) intent = 'catalog_list';
  else if (asksCatalog && isBroadDomainQuery) intent = 'catalog_list';
  else if (asksComparison) intent = 'comparison';
  else if (asksForecast) intent = 'forecast_policy';
  else if (asksTrend) intent = 'time_series';
  else if (asksDefinition) intent = 'methodology_or_definition';
  else if (primaryConcepts.length === 0 && (counties.length > 0 || mentionsCountyWord || Boolean(sectorFilter))) intent = 'catalog_list';

  const routeTaken = classifySemanticRoute(lower, intent, counties);

  return {
    rawQuery: query,
    normalizedQuery: normalized,
    rewrittenQuery: rewritten,
    rollingSummary: workingMemory.rollingSummary,
    language,
    intent,
    routeTaken,
    traceLabel: ROUTE_TRACE_LABELS[routeTaken],
    showGroundingBadge: routeTaken !== ROUTE_TYPES.CONVERSATIONAL && routeTaken !== ROUTE_TYPES.THEORY && routeTaken !== ROUTE_TYPES.OUT_OF_SCOPE_WEB,
    useVerifiedWeb: false,
    requiresOutOfScopeGuidance: routeTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB,
    guidanceLinks: routeTaken === ROUTE_TYPES.OUT_OF_SCOPE_WEB ? DEFAULT_GUIDANCE_LINKS : [],
    wantsRouteToPs,
    outputFormat: requestedFormat,
    analysisType,
    indicatorId: isFollowUp && prevPlan?.indicatorId ? prevPlan.indicatorId : null,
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
    ['off_topic_or_greeting', 'artifact_generation', 'catalog_refine', 'sandbox_analysis', 'general_knowledge', 'out_of_scope_web'].includes(basePlan.intent) ||
    !llmCall
  ) {
    return basePlan;
  }

  try {
    const workingMemory = extractWorkingMemory(history);
    const userPromptPayload = `User query: "${basePlan.normalizedQuery}"\nPrevious geography context: "${workingMemory.lastGeography?.countyName || 'None'}"`;

    const llmRes = await llmCall(
      [
        { role: 'system', content: EPISTEMIC_PLANNER_SYSTEM_PROMPT },
        { role: 'user', content: userPromptPayload },
      ],
      { temperature: 0.0, maxTokens: 400 }
    );

    if (llmRes?.content) {
      const cleanedJson = llmRes.content.replace(/```json/gi, '').replace(/```/g, '').trim();
      const jsonMatch = cleanedJson.match(/\{[\s\S]*\}/);
      if (jsonMatch) {
        const parsed = JSON.parse(jsonMatch[0]);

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
            basePlan.routeTaken = ROUTE_TYPES.POLICY_RAG;
            basePlan.traceLabel = ROUTE_TRACE_LABELS[ROUTE_TYPES.POLICY_RAG];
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