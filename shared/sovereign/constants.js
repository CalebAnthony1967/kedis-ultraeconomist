/**
 * ============================================================================
 * KEDIS Sovereign Agent — Canonical Constants, Counties & Synonym Graph
 * ============================================================================
 * Pure JS module (no Vite aliases or browser-only APIs) shared between
 * Vercel Serverless Functions (/api/agent/*) and the React Frontend.
 * ============================================================================
 */

export const COUNTY_MAP = {
  mombasa: '001',
  kwale: '002',
  kilifi: '003',
  'tana river': '004',
  lamu: '005',
  'taita taveta': '006',
  'taita/taveta': '006',
  garissa: '007',
  wajir: '008',
  mandera: '009',
  marsabit: '010',
  isiolo: '011',
  meru: '012',
  'tharaka nithi': '013',
  'tharaka-nithi': '013',
  embu: '014',
  kitui: '015',
  machakos: '016',
  makueni: '017',
  nyandarua: '018',
  nyeri: '019',
  kirinyaga: '020',
  muranga: '021',
  "murang'a": '021',
  kiambu: '022',
  turkana: '023',
  'west pokot': '024',
  samburu: '025',
  'trans nzoia': '026',
  'uasin gishu': '027',
  'elgeyo marakwet': '028',
  'elgeyo/marakwet': '028',
  nandi: '029',
  baringo: '030',
  laikipia: '031',
  nakuru: '032',
  narok: '033',
  kajiado: '034',
  kericho: '035',
  bomet: '036',
  kakamega: '037',
  vihiga: '038',
  bungoma: '039',
  busia: '040',
  siaya: '041',
  kisumu: '042',
  'homa bay': '043',
  migori: '044',
  kisii: '045',
  nyamira: '046',
  nairobi: '047',
  'nairobi city': '047',
};

export const COUNTY_NAMES_BY_CODE = {
  '001': 'Mombasa',
  '002': 'Kwale',
  '003': 'Kilifi',
  '004': 'Tana River',
  '005': 'Lamu',
  '006': 'Taita/Taveta',
  '007': 'Garissa',
  '008': 'Wajir',
  '009': 'Mandera',
  '010': 'Marsabit',
  '011': 'Isiolo',
  '012': 'Meru',
  '013': 'Tharaka-Nithi',
  '014': 'Embu',
  '015': 'Kitui',
  '016': 'Machakos',
  '017': 'Makueni',
  '018': 'Nyandarua',
  '019': 'Nyeri',
  '020': 'Kirinyaga',
  '021': "Murang'a",
  '022': 'Kiambu',
  '023': 'Turkana',
  '024': 'West Pokot',
  '025': 'Samburu',
  '026': 'Trans Nzoia',
  '027': 'Uasin Gishu',
  '028': 'Elgeyo/Marakwet',
  '029': 'Nandi',
  '030': 'Baringo',
  '031': 'Laikipia',
  '032': 'Nakuru',
  '033': 'Narok',
  '034': 'Kajiado',
  '035': 'Kericho',
  '036': 'Bomet',
  '037': 'Kakamega',
  '038': 'Vihiga',
  '039': 'Bungoma',
  '040': 'Busia',
  '041': 'Siaya',
  '042': 'Kisumu',
  '043': 'Homa Bay',
  '044': 'Migori',
  '045': 'Kisii',
  '046': 'Nyamira',
  '047': 'Nairobi',
};

// Stop-words + temporal/meta/operation qualifiers that MUST NEVER be used as SQL ILIKE search terms
export const STOP_AND_QUALIFIER_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'what', 'which', 'who', 'whom', 'whose', 'where', 'when', 'why', 'how',
  'in', 'on', 'at', 'to', 'for', 'of', 'with', 'by', 'from', 'as', 'into', 'across', 'between', 'about', 'against',
  'and', 'or', 'but', 'if', 'then', 'than', 'that', 'this', 'these', 'those',
  'do', 'does', 'did', 'can', 'could', 'would', 'should', 'will', 'may', 'might',
  'show', 'list', 'give', 'tell', 'find', 'search', 'display', 'explain', 'explains', 'analyse', 'analyze',
  'run', 'calculate', 'compute', 'sum', 'total', 'aggregate', 'combined',
  'me', 'us', 'you', 'your', 'yours', 'our', 'ours', 'we', 'they', 'them', 'their', 'it', 'its', 'here', 'there',
  'please', 'all', 'any', 'some', 'each', 'both', 'same', 'only', 'just', 'remaining', 'rest', 'available', 'have', 'has', 'had',
  'current', 'currently', 'latest', 'now', 'today', 'recent', 'recently', 'present',
  'kenya', 'kenyan', 'national', 'county', 'counties', 'ward', 'wards', 'subcounty', 'sub-county',
  'data', 'dataset', 'datasets', 'indicator', 'indicators', 'metric', 'metrics', 'stat', 'stats', 'statistics',
  'percent', 'percentage', 'rate', 'rates', 'number', 'numbers', 'value', 'values', 'figure', 'figures',
  'trend', 'trends', 'trajectory', 'series', 'history', 'historical', 'compare', 'comparison', 'vs', 'versus',
  'report', 'brief', 'briefs', 'briefing', 'one-page', 'onepage', 'executive', 'overview', 'document', 'documents', 'kippra', 'repository', 'summary', 'chart', 'graph', 'table', 'tabular', 'page', 'draft',
  'top', 'highest', 'lowest', 'most', 'least', 'above', 'below', 'earlier', 'previous', 'prior',
  'fetched', 'retrieved', 'loaded', 'shown', 'looked', 'go', 'back', 'return', 'revisit', 'switch', 'topic',
  'work', 'works', 'working', 'method', 'methodology', 'statistical', 'econometric', 'econometrical',
  'ols', 'regression', 'correlation', 'relationship', 'model', 'models',
  'target', 'targets', 'intervention', 'interventions', 'policy', 'policies',
  'drivers', 'driver', 'risks', 'risk', 'evolved', 'evolution', 'since', 'many', 'thanks', 'say',
  // Common Swahili stop-words & qualifiers
  'je', 'ni', 'ya', 'wa', 'na', 'kwa', 'kwenye', 'katika', 'kutoka', 'sasa', 'hivi', 'kipindi', 'viashiria', 'kiashiria', 'kaunti',
]);

// Domain-grounded synonym graph for Kenyan economic & social statistics
export const CONCEPT_SYNONYMS = {
  macroeconomic: [
    'macroeconomic', 'macro', 'gdp', 'gross domestic product', 'economic growth',
    'inflation', 'cpi', 'consumer price', 'public debt', 'debt', 'revenue',
    'fiscal', 'current account', 'reserves', 'exchange rate', 'interest rate', 'fdi',
  ],
  macro: [
    'macroeconomic', 'gdp', 'inflation', 'cpi', 'public debt', 'revenue', 'fiscal', 'current account',
  ],
  economy: [
    'economic', 'gdp', 'gross domestic product', 'gcp', 'inflation', 'cpi', 'revenue', 'trade', 'jobs',
  ],
  economic: [
    'economic', 'gdp', 'gross domestic product', 'gcp', 'inflation', 'cpi', 'revenue', 'trade', 'jobs',
  ],
  inflation: ['inflation', 'cpi', 'consumer price', 'headline inflation', 'core inflation', 'cost of living'],
  gdp: ['gdp', 'gross domestic product', 'economic growth', 'real gdp', 'nominal gdp', 'gcp', 'gross county product'],
  debt: ['debt', 'public debt', 'external debt', 'domestic debt', 'debt service', 'borrowing'],
  revenue: ['revenue', 'tax', 'kra', 'own source revenue', 'osr', 'fiscal balance', 'exchequer'],
  fiscal: ['fiscal', 'revenue', 'expenditure', 'budget', 'tax', 'debt', 'own source revenue', 'osr', 'fiscal balance', 'deficit'],
  monetary: ['monetary', 'inflation', 'cpi', 'interest rate', 'central bank rate', 'cbr', 'exchange rate', 'credit'],
  expenditure: ['expenditure', 'spending', 'budget', 'absorption', 'development expenditure', 'recurrent'],
  trade: ['trade', 'export', 'import', 'current account', 'balance of payments', 'fdi', 'foreign direct investment', 'reserves'],
  employment: ['employment', 'unemployment', 'jobs', 'labour', 'labor', 'workforce', 'bpo', 'online jobs'],
  unemployment: ['unemployment', 'employment', 'jobs', 'labour', 'labor', 'workforce'],
  poverty: ['poverty', 'poor', 'gini', 'inequality', 'food poverty', 'hardcore poverty', 'relief food'],
  social: ['social', 'poverty', 'education', 'health', 'employment', 'bursary', 'gender', 'relief food'],
  governance: ['governance', 'audit', 'records', 'peace', 'statistical abstract', 'plan', 'cooperative'],
  environment: ['environment', 'mangrove', 'dumpsite', 'drought', 'relief food', 'forest', 'climate'],
  agriculture: ['agriculture', 'maize', 'crop', 'fertilizer', 'livestock', 'irrigation', 'farmer', 'wrs', 'tea', 'coffee', 'dairy'],
  education: ['education', 'enrolment', 'enrollment', 'ner', 'ger', 'literacy', 'ecde', 'pre-primary', 'primary', 'secondary', 'jss', 'completion', 'gender parity', 'bursary', 'tvet'],
  health: ['health', 'mortality', 'maternal', 'birth', 'skilled personnel', 'immunization', 'malaria', 'hiv', 'nutrition', 'stunting', 'hospital', 'clinic', 'consultation'],
  water: ['water', 'sanitation', 'borehole', 'piped water', 'sewerage', 'seawall', 'drain'],
  energy: ['energy', 'electricity', 'power', 'solar', 'grid', 'renewable', 'wi-fi', 'light'],
  ict: ['ict', 'digital', 'internet', 'broadband', 'computer', 'online', 'mobile', 'literacy training'],
  infrastructure: ['road', 'roads', 'infrastructure', 'transport', 'rail', 'sgr', 'bridge', 'seawall', 'housing', 'market'],
  population: ['population', 'census', 'demographic', 'fertility', 'urbanization'],
  vision2030: ['gdp', 'gross domestic product', 'economic growth', 'vision 2030'],
};

export const AUTHORITY_WEIGHTS = {
  knbs: 10,
  'kenya national bureau of statistics': 10,
  cbk: 9,
  'central bank of kenya': 9,
  'national treasury': 9,
  treasury: 8,
  'economic survey': 8,
  'world bank': 7,
  imf: 7,
  'county government': 6,
  apr: 5,
};

export const RELEVANCE_THRESHOLD = 0.60;
export const VECTOR_SIMILARITY_THRESHOLD = 0.72;

// Official Kenyan policy & statistical portals for polite out-of-scope resource guidance
export const OFFICIAL_RESOURCE_PORTALS = [
  {
    id: 'kippra_repo',
    name: 'KIPPRA Public Policy Repository',
    url: 'https://repository.kippra.or.ke/',
    description: 'Policy briefs, working papers, discussion papers, and Kenya Economic Reports.',
  },
  {
    id: 'knbs_portals',
    name: 'KNBS Data Portals',
    url: 'https://www.knbs.or.ke/data-portals/',
    description: 'Official Economic Surveys, Statistical Abstracts, CPI releases, and county statistics.',
  },
  {
    id: 'cbk',
    name: 'Central Bank of Kenya (CBK)',
    url: 'https://www.centralbank.go.ke/',
    description: 'Monetary Policy Committee (MPC) statements, Central Bank Rate (CBR), and daily FX/T-bill rates.',
  },
  {
    id: 'national_treasury',
    name: 'The National Treasury & Economic Planning',
    url: 'https://www.treasury.go.ke/',
    description: 'Budget Policy Statements (BPS), Fiscal Strategy Papers, and public debt reports.',
  },
  {
    id: 'cra',
    name: 'Commission on Revenue Allocation (CRA)',
    url: 'https://cra.go.ke/',
    description: 'County equitable share formulas, Own-Source Revenue (OSR) studies, and county fact sheets.',
  },
];

// Verified institutional reference facts for general conceptual/policy queries
export const KENYA_INSTITUTIONAL_KB = [
  {
    id: 'kippra',
    keywords: ['kippra', 'kenya institute for public policy research and analysis'],
    title: 'Kenya Institute for Public Policy Research and Analysis (KIPPRA)',
    summary:
      '**KIPPRA** (the Kenya Institute for Public Policy Research and Analysis) is an **autonomous Kenyan state corporation / public policy research institute** established by an Act of Parliament (KIPPRA Act No. 15 of 2006). It operates under the National Treasury and Economic Planning to provide objective, evidence-based public policy research and capacity building, helped shape and subscribes to Kenya’s **National AI and Emerging Technology Policy**, and maintains a dedicated **Modelling and Predictive Intelligence hub** staffed by microeconomists, AI engineers, machine learning specialists, policy analysts, and statisticians. KIPPRA is headquartered in Nairobi at **Bishops Garden Towers, 2nd Floor, Bishops Road, Community area, P.O. Box 56445-00200, Nairobi, Kenya**, and publishes its research via the [KIPPRA Public Policy Repository](https://repository.kippra.or.ke/).',
  },
  {
    id: 'knbs',
    keywords: ['knbs', 'kenya national bureau of statistics'],
    title: 'Kenya National Bureau of Statistics (KNBS)',
    summary:
      '**KNBS** is Kenya’s principal semi-autonomous government statistical agency established under the Statistics Act, 2006 (revised 2019). It is mandated to collect, compile, analyze, and disseminate official national and county statistics, including the *Economic Survey*, *Statistical Abstract*, CPI inflation, GDP, and Census data via [KNBS Data Portals](https://www.knbs.or.ke/data-portals/).',
  },
  {
    id: 'cbk',
    keywords: ['cbk', 'central bank of kenya', 'mpc', 'monetary policy'],
    title: 'Central Bank of Kenya (CBK)',
    summary:
      'The **Central Bank of Kenya (CBK)** is Kenya’s constitutional monetary authority (Article 231 of the Constitution of Kenya, 2010 and the CBK Act Cap 491). Its core mandate is formulating and implementing monetary policy to achieve price stability (via the Monetary Policy Committee and Central Bank Rate), maintaining financial stability, and issuing currency ([Central Bank of Kenya](https://www.centralbank.go.ke/)).',
  },
  {
    id: 'cra',
    keywords: ['commission on revenue allocation', 'cra', 'equitable share'],
    title: 'Commission on Revenue Allocation (CRA)',
    summary:
      'The **Commission on Revenue Allocation (CRA)** is an independent constitutional commission established under Article 215 of the Constitution of Kenya, 2010. Its principal mandate is recommending the basis for equitable sharing of nationally raised revenue between the National Government and Kenya’s 47 County Governments ([Commission on Revenue Allocation](https://cra.go.ke/)).',
  },
  {
    id: 'kedis',
    keywords: ['kedis', 'alphaeconomist', 'spi', 'kedis data pool', 'sovereign data pool'],
    title: 'KEDIS & Persistent Identifier (SPI)',
    summary:
      '**KEDIS** (Kenya Economic Data & Intelligence System) is KIPPRA’s verified analytical repository integrating KNBS, CBK, National Treasury, and 47-county APR/CIDP indicators alongside the [KIPPRA Public Policy Repository](https://repository.kippra.or.ke/). Every verified observation is indexed with a traceable **KEDIS-SPI** identifier (`KEDIS-SPI-*`) for auditability.',
  },
];