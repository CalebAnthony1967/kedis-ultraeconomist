/**
 * ============================================================================
 * KIPPRA Sovereign Document Specifications (All 12 Handbook Formats)
 * ============================================================================
 * Canonical specifications derived from:
 *   - KIPPRA Research and Analysis Guidelines Handbook (pp. 6–39)
 *   - KIPPRA Policy Brief Template & Checklist
 *
 * Enforces:
 *   1. Exact structural sections, word/slide budgets, & tone rules per doc type
 *   2. Universal 3-tier Institutional Brand Header (Logo -> KIPPRA Full Name -> Dynamic Title)
 *   3. Zero template-placeholder or handbook-instruction leakage into outputs
 *   4. Conditional Acknowledgment enforcement for Policy Briefs
 * ============================================================================
 */

export const KIPPRA_INSTITUTIONAL_FULL_NAME =
  'The KENYA INSTITUTE for PUBLIC POLICY RESEARCH and ANALYSIS';

export const KIPPRA_LOGO_PATH = '/assets/aistudio/image_d4fe0c87.png';

export const KIPPRA_CONTACT_DETAILS = {
  organization: 'Kenya Institute for Public Policy Research and Analysis',
  shortName: 'KIPPRA',
  tagline: 'Thinking Policy Together',
  addressLine1: 'Bishops Road, Bishops Garden Towers',
  addressLine2: 'P.O. Box 56445-00200, Nairobi',
  tel: '2719933/4',
  cell: '0736712724, 0724256078',
  email: 'admin@kippra.or.ke',
  website: 'http://www.kippra.org',
  twitter: '@kipprakenya',
};

export const POLICY_BRIEF_ABOUT_TEXT =
  "KIPPRA Policy Briefs are aimed at a wide dissemination of the Institute's policy research findings. The findings are expected to stimulate discussion and also build capacity in the public policy making process in Kenya. KIPPRA acknowledges generous support from the Government of Kenya, and development partners who have continued to support the Institute's activities over the years.";

export const DOCUMENT_SPECS = {
  policy_brief: {
    id: 'policy_brief',
    label: 'Policy Brief',
    category: 'Core Research',
    handbookPages: 'pp. 21–22',
    defaultFormat: 'pdf',
    titleMaxWords: 12,
    maxWords: 3000,
    acknowledgmentRule: 'conditional',
    toneRules:
      'Sharp, decision-oriented policy synthesis summarizing empirical findings and actionable options for policymakers. Maximum 12-word title; total brief <= 3,000 words; lead findings paragraphs with headline empirical statistics.',
    requiredSections: [
      'POLICY MESSAGE (3–4 standalone bullets summarizing core issue, key empirical findings, and primary recommendation)',
      'Introduction: (i) The Problem / Policy Issue, (ii) The Context & (iii) Current Situation (with Evidence + contextual chart), (iv) Effects of the Current Situation (with Evidence)',
      'Why address [Core Policy Issue]?',
      'Key Findings (Thematic overview + 3–4 short sub-sections of 1–2 paragraphs each)',
      'The analysis (Methodology callout box detailing dataset, scope, sample, and analytical method)',
      'Conclusion / Policy Recommendations & Implications (Policy Options grouped by theme)',
      'References',
      'About KIPPRA Policy Briefs & Contact Box (Acknowledgment ONLY if external partner support applies)',
    ],
  },
  policy_research_paper: {
    id: 'policy_research_paper',
    label: 'Policy Research Paper',
    category: 'Core Research',
    handbookPages: 'pp. 6–8',
    defaultFormat: 'word',
    titleMaxWords: 12,
    abstractMaxWords: 250,
    maxWords: 15000,
    acknowledgmentRule: 'conditional',
    toneRules:
      'Rigorous academic & empirical policy study (covers Discussion/Working/Special/Occasional papers). Concise <=12-word title; 3-part abstract <=250 words (objective, methodology, findings/recommendations); includes Policy Review Matrix and Empirical Literature Matrix.',
    requiredSections: [
      'Abstract (<= 250 words: Problem/Objective, Methodology, Key Findings & Policy Recommendation)',
      '1. Introduction (Background, Statement of the Policy Problem, Research Objectives & Policy Questions)',
      '2. Literature Review & Policy Review Matrix (Statutory/Policy Frameworks & Empirical Gap Matrix)',
      '3. Methodology (Theoretical Framework, Empirical Model Specification, Data Sources & Variables)',
      '4. Empirical Results and Discussion',
      '5. Conclusions and Policy Recommendations',
      'References',
      'Annex (Technical Diagnostics & Indicator Tables)',
    ],
  },
  ker: {
    id: 'ker',
    label: 'Kenya Economic Report (KER) Sector Chapter',
    category: 'Core Research',
    handbookPages: 'pp. 9–21',
    defaultFormat: 'word',
    titleMaxWords: 16,
    maxWords: 8000,
    acknowledgmentRule: 'omit',
    toneRules:
      'Authoritative annual flagship economic chapter integrating National macroeconomic/KTMM trends and 47-county devolved sector indicators with summary tables and highlight callout boxes.',
    requiredSections: [
      'Chapter Summary',
      '1. Introduction (Global, Regional, National & County Sector Context)',
      '2. Sector Performance & Thematic Analysis (with Quantitative Summary Tables & Callout Boxes)',
      '3. Key Messages',
      '4. Policy Recommendations (Aligned with Kenya Vision 2030, MTP IV & BETA)',
      'References',
      'Annex',
    ],
  },
  policy_memo: {
    id: 'policy_memo',
    label: 'Policy Memorandum',
    category: 'Core Research',
    handbookPages: 'pp. 22–23',
    defaultFormat: 'word',
    titleMaxWords: 14,
    maxWords: 1800,
    acknowledgmentRule: 'omit',
    toneRules:
      'Direct executive briefing addressed to a Principal Secretary / State Department. Answers "So what?" concisely, states policy criteria/assumptions transparently, and gives sequenced operational next steps.',
    requiredSections: [
      'Memorandum Header (To / From / Date / Subject)',
      '1. Introduction (Purpose & Headline Policy Messages)',
      '2. Policy Issues & Empirical Evidence (Trends, Operational Constraints & Underlying Assumptions)',
      '3. Policy Options & Trade-Offs',
      '4. Actionable Recommendations & Next Steps ("So What?" & Implementation Roadmap)',
      'References',
    ],
  },
  blog_article: {
    id: 'blog_article',
    label: 'KIPPRA Blog Article',
    category: 'Policy Surveillance',
    handbookPages: 'pp. 24–25',
    defaultFormat: 'word',
    titleMaxWords: 12,
    idealWords: 1000,
    maxWords: 1300,
    acknowledgmentRule: 'omit',
    toneRules:
      'Engaging, accessible, evidence-grounded public policy commentary (~1,000 words). Catchy <=12-word title; 2-paragraph hook tying issue to current public debate; 2–3 balanced body subheadings; closing call to action.',
    requiredSections: [
      'Hook Introduction (2 paragraphs framing why the issue matters now)',
      'Thematic Body (2–3 balanced subheadings grounded in verified statistics)',
      'Conclusion & Call to Action',
      'Sources',
    ],
  },
  media_article: {
    id: 'media_article',
    label: 'Media / Feature Article',
    category: 'Policy Surveillance',
    handbookPages: 'pp. 25–26',
    defaultFormat: 'word',
    titleMaxWords: 14,
    idealWords: 1000,
    maxWords: 1350,
    acknowledgmentRule: 'omit',
    toneRules:
      'Inverted-pyramid public journalism (Daily Nation ~1,000w, Business Daily/The Star ~1,200w, Standard ~700w, MyGov ~400w). Lead answers What and Why immediately in plain jargon-free prose backed by authoritative stats.',
    requiredSections: [
      'Headline & Target Publication Format Note',
      'Inverted-Pyramid Lead (Immediate What, Who, Why & Headline Figure)',
      'Evidence-Backed Feature Narrative (Plain Language, Active Voice)',
      'Practical Policy Way Forward',
    ],
  },
  policy_monitor: {
    id: 'policy_monitor',
    label: 'KIPPRA Policy Monitor Article',
    category: 'Policy Surveillance',
    handbookPages: 'pp. 27–28',
    defaultFormat: 'word',
    titleMaxWords: 14,
    maxWords: 1500,
    acknowledgmentRule: 'omit',
    toneRules:
      'Concise quarterly policy magazine feature (<=1,500 words including references). Crisp introduction, themed policy gap analysis supported by compact evidence tables, 2-paragraph conclusions + policy options, and references.',
    requiredSections: [
      'Introduction (Timely Policy Context & Scope)',
      'Themed Policy Gap Analysis (with Compact Empirical Table)',
      'Conclusions & Practical Policy Options (2 concise paragraphs)',
      'References',
    ],
  },
  quarterly_market_report: {
    id: 'quarterly_market_report',
    label: 'Quarterly Market Report',
    category: 'Policy Surveillance',
    handbookPages: 'pp. 29–30',
    defaultFormat: 'pdf',
    titleMaxWords: 14,
    idealWords: 4000,
    maxWords: 5500,
    acknowledgmentRule: 'omit',
    toneRules:
      'Data-intensive quarterly macroeconomic and financial surveillance bulletin covering all 6 KIPPRA QMR parts. Uses exact retrieved metrics and transparently flags any component data gaps rather than inventing figures.',
    requiredSections: [
      'Part 1: Real Sector Developments',
      'Part 2: International Markets & Commodity Developments',
      'Part 3: Monetary and Financial Sector Developments',
      'Part 4: Fiscal Performance and Public Debt',
      'Part 5: Capital Markets Performance',
      'Part 6: Risk-Related Factors and Short-Term Outlook',
      'References',
    ],
  },
  interview_guide: {
    id: 'interview_guide',
    label: 'Media Interview Guide',
    category: 'Policy Surveillance',
    handbookPages: 'pp. 30–32',
    defaultFormat: 'word',
    titleMaxWords: 14,
    maxWords: 2000,
    acknowledgmentRule: 'omit',
    toneRules:
      'Broadcast & print preparation dossier tailored for KIPPRA spokespersons across 5 standard media formats (Live TV/Radio 15–30m, Recorded Feature 5–10m, Panel Debate 30–60m, Soundbite 60–90s, Print/Online Q&A). Crisp, quotable evidence points.',
    requiredSections: [
      'Broadcast / Print Format & Duration Guide',
      'Core Institutional Position & Framing Context',
      'Verified Key Data Talking Points',
      'Anticipated Interview Questions & Recommended Responses (Q&A)',
      'Bridge Statements, Pitfalls to Avoid & Closing Takeaway',
    ],
  },
  information_note: {
    id: 'information_note',
    label: 'Information Note',
    category: 'Policy Surveillance',
    handbookPages: 'pp. 32–33',
    defaultFormat: 'word',
    titleMaxWords: 14,
    maxWords: 3200,
    acknowledgmentRule: 'omit',
    toneRules:
      'Technical briefing linking Kenya Vision 2030, BETA, MTP IV, and National Treasury Budget Policy Statements cleanly with original synthesis (zero plagiarism) and explicit status, gaps, and implementation risks.',
    requiredSections: [
      'Brief Cover Note',
      'Key Highlights',
      'Introduction (Vision 2030, BETA, MTP IV & Budget Alignment)',
      'Methodology',
      'Policy Environment (Status, Achievements, Policy Gaps & Risks)',
      'Situational Analysis (Empirical Progress, Gaps & Risks)',
      'Conclusion & Recommendations',
      'References',
    ],
  },
  infographic: {
    id: 'infographic',
    label: 'Infographic Design Brief & Specification',
    category: 'Presentation',
    handbookPages: 'pp. 34–37',
    defaultFormat: 'pdf',
    titleMaxWords: 10,
    maxWords: 900,
    acknowledgmentRule: 'omit',
    toneRules:
      'Visual communication specification adhering to KIPPRA brand palette (Deep Green #14532D, Emerald Accent #16A34A, Slate #0F172A), selecting one of the 8 Handbook infographic archetypes and keeping copy ultra-scannable.',
    requiredSections: [
      'Infographic Archetype & Visual Layout Blueprint',
      'KIPPRA Brand Color & Typography Specification',
      'Headline & Concise Explainer (<= 25 words)',
      'Numbered Visual Panels & Grounded Quantitative Callouts',
      'Call to Action & Verified Data Sources',
    ],
  },
  powerpoint: {
    id: 'powerpoint',
    label: 'PowerPoint Presentation Deck',
    category: 'Presentation',
    handbookPages: 'pp. 38–39',
    defaultFormat: 'pdf',
    titleMaxWords: 12,
    maxWords: 1500,
    acknowledgmentRule: 'omit',
    toneRules:
      'Structured 7-stage presentation deck enforcing KIPPRA 5/5/5 discipline (<=5 words per bullet line where possible, <=5 bullets per slide, avoid >=5 text-heavy slides consecutively), Sentence case titles, Tahoma 24–40pt specification, plus closing KIPPRA contact slide.',
    requiredSections: [
      'Slide 1: Title Slide (Topic, Institutional Sub-header & Date)',
      'Slide 2: Presentation Outline',
      'Slide 3: Introduction & Policy Context',
      'Slide 4: Key Empirical Trends & Methodology',
      'Slide 5: Thematic Findings & Visual Evidence',
      'Slide 6: Policy Recommendations & Implementing Agencies',
      'Slide 7: Conclusion',
      'Slide 8: Thank You & KIPPRA Contact Details',
    ],
  },
};

export const DOCUMENT_TYPE_LIST = Object.values(DOCUMENT_SPECS);

/**
 * Deterministic detection of any of the 12 KIPPRA Handbook document types from a query.
 * Returns null if the user did not request a formal document generation output.
 */
export function detectDocumentTypeFromQuery(query = '') {
  const lower = String(query || '').toLowerCase();
  if (!lower.trim()) return null;

  // Ordered from most specific multi-word document titles to broader aliases
  if (/\b(policy\s*brief|one[- ]?page\s*brief|1[- ]?page\s*brief|1[- ]?page\s*executive\s*brief|policy\s*briefing)\b/i.test(lower)) {
    return 'policy_brief';
  }
  if (/\b(quarterly\s*market\s*report|qmr)\b/i.test(lower)) {
    return 'quarterly_market_report';
  }
  if (/\b(kenya\s*economic\s*report|ker\s*chapter|sector\s*chapter)\b/i.test(lower)) {
    return 'ker';
  }
  if (/\b(policy\s*research\s*paper|discussion\s*paper|working\s*paper|occasional\s*paper|special\s*paper|research\s*paper)\b/i.test(lower)) {
    return 'policy_research_paper';
  }
  if (/\b(policy\s*memo(?:randum)?|cabinet\s*memo)\b/i.test(lower)) {
    return 'policy_memo';
  }
  if (/\b(policy\s*monitor)\b/i.test(lower)) {
    return 'policy_monitor';
  }
  if (/\b(information\s*note|info\s*note)\b/i.test(lower)) {
    return 'information_note';
  }
  if (/\b(interview\s*guide|media\s*brief(?:ing)?|talking\s*points)\b/i.test(lower)) {
    return 'interview_guide';
  }
  if (/\b(blog\s*(?:article|post)|kippra\s*blog)\b/i.test(lower)) {
    return 'blog_article';
  }
  if (/\b(media\s*article|feature\s*article|newspaper\s*(?:article|piece)|op[- ]?ed|opinion\s*piece|daily\s*nation|business\s*daily|my\s*gov)\b/i.test(lower)) {
    return 'media_article';
  }
  if (/\b(infographic|visual\s*brief)\b/i.test(lower)) {
    return 'infographic';
  }
  if (/\b(powerpoint|pptx?|slide\s*deck|presentation\s*(?:slides|deck)|create\s+slides|generate\s+slides)\b/i.test(lower)) {
    return 'powerpoint';
  }

  // Generic "brief" paired with draft/generate/write/prepare -> policy_brief
  if (/\b(draft|write|generate|prepare|produce|create)\b.*\b(brief|executive\s*summary\s*brief)\b/i.test(lower)) {
    return 'policy_brief';
  }

  return null;
}

export function getDocumentSpec(docType = 'policy_brief') {
  return DOCUMENT_SPECS[docType] || DOCUMENT_SPECS.policy_brief;
}

/**
 * Enforces concise title ceilings (e.g. <= 12 words for Policy Brief / Research Paper / Blog).
 */
export function enforceTitleWordLimit(rawTitle = '', maxWords = 12) {
  const cleaned = String(rawTitle || '')
    .replace(/^#+\s*/, '')
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) return 'Kenya Public Policy Analysis';
  const words = cleaned.split(/\s+/);
  if (words.length <= maxWords) return cleaned;
  const trimmed = words.slice(0, maxWords);
  const trailingConnectors = new Set(['and', 'or', 'of', 'in', 'for', 'the', 'a', 'an', 'to', 'with', 'on', 'by', 'from', '&', '-']);
  while (trimmed.length > 4 && trailingConnectors.has(trimmed[trimmed.length - 1].toLowerCase())) {
    trimmed.pop();
  }
  return trimmed.join(' ').replace(/[,:;/-]+$/, '').trim();
}

/**
 * Known bracketed template placeholders & Handbook instructional strings
 * that MUST NEVER leak into final generated documents.
 */
export const TEMPLATE_LEAKAGE_PATTERNS = [
  /\[TITLE OF THE POLICY BRIEF\]/gi,
  /\[INSERT RELEVANT PHOTOGRAPH[^\]]*\]/gi,
  /\[Insert Descriptive Figure[^\]]*\]/gi,
  /\[Core Policy Issue\]/gi,
  /\[Key Empirical Finding \d+\]/gi,
  /\[Headline Policy Recommendation\]/gi,
  /\[National Development & Policy Rationale\]/gi,
  /\[Thematic Body Overview\]/gi,
  /\[(?:Optional:\s*)?Policy Issue\s*\/\s*Theme\s*\d+\s*Subheading\]/gi,
  /\[Theme\s*\d+\s*[—-]\s*[^\]]+\]/gi,
  /\[Policy Issue\s*\/\s*Theme\s*[\d&\s]+\]/gi,
  /\[State\s*\/\s*Regulatory Option:[^\]]*\]/gi,
  /\[Institutional\s*\/\s*Market Option:[^\]]*\]/gi,
  /\[Compliance\s*&\s*Regulatory Reform:[^\]]*\]/gi,
  /\[Governance\s*&\s*Accountability Framework:[^\]]*\]/gi,
  /\[Targeted Partnerships\s*&\s*Incentives:[^\]]*\]/gi,
  /\[Name of Dataset\s*\/\s*Survey[^\]]*\]/gi,
  /\[Geographic Scope\s*\/\s*Counties[^\]]*\]/gi,
  /\[Sample Size,\s*N\]/gi,
  /\[observations\s*\/\s*enterprises[^\]]*\]/gi,
  /\[Key Sample Characteristic[^\]]*\]/gi,
  /\[Econometric\s*\/\s*Statistical[^\]]*\]/gi,
  /\[(?:X|Y)\]\s*(?:per\s*cent|%)/gi,
  /\[Month Year\]/gi,
  /\[XX\/YYYY-YYYY\]/gi,
  /\[Include only when technical or financial support[^\]]*\]/gi,
  /\[List key cited policy documents[^\]]*\]/gi,
  /Recommended dimensions:\s*~?\d+pt\s*[×x]\s*\d+pt/gi,
  /\(Guideline:\s*Maximum \d+ words\s*\|\s*Total Brief Size:[^)]+\)/gi,
  /\(Thematic body:\s*3[–-]4 short sub-sections[^)]+\)/gi,
  /\(3[–-]4 standalone bullets summarizing[^)]+\)/gi,
  /\(Guideline:\s*Provide practical policy options[^)]+\)/gi,
  /KIPPRA Policy Brief Template/gi,
];

export function detectTemplateLeakage(text = '') {
  const input = String(text || '');
  const hits = [];
  for (const rx of TEMPLATE_LEAKAGE_PATTERNS) {
    const flags = rx.flags.replace('g', '');
    const testRx = new RegExp(rx.source, flags);
    const m = input.match(testRx);
    if (m && m[0]) {
      hits.push(m[0]);
    }
  }
  return [...new Set(hits)];
}

export function stripTemplateLeakage(text = '') {
  let cleaned = String(text || '');
  for (const rx of TEMPLATE_LEAKAGE_PATTERNS) {
    cleaned = cleaned.replace(rx, '');
  }
  // Remove leftover empty bracketed placeholders like [State/Agency] or [Insert ...]
  cleaned = cleaned.replace(/\[(?:Insert|State|Specify|Provide|Include|Optional)[^\]]{0,120}\]/gi, '');
  // Clean up redundant empty bullet lines created by stripping
  cleaned = cleaned.replace(/^\s*[-*•]\s*:\s*$/gm, '');
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n');
  return cleaned.trim();
}

export function stripAcknowledgmentIfUnneeded(text = '', hasExternalClientSupport = false) {
  if (hasExternalClientSupport) return text;
  // Remove Acknowledgment heading + single short section if present without real external partner acknowledgment
  return String(text || '')
    .replace(
      /(?:^|\n)(?:#{1,4}\s*)?Acknowledgment(?:s)?\s*:?[\r\n]+[\s\S]*?(?=(?:\n#{1,4}\s+|\nAbout KIPPRA|\nFor More Information|\s*$))/gi,
      '\n'
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
