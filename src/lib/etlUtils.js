/**
 * ============================================================================
 * KEDIS UltraEconomist — ETL Utilities (v17.0 - Separated Series & MTEF Alignment)
 * ============================================================================
 * File parsing, silo-healing, data contract validation, SHA-256 hashing,
 * header auto-mapping, FAIR scoring, session persistence, canonical MTEF
 * sector crosswalk resolution, unit/aggregation normalization, and KIPPRA
 * institutional guideline chunking.
 * ============================================================================
 */

import * as XLSX from 'xlsx';

// ---------------------------------------------------------------------------
// Global Schema — maps directly to the `indicators` Supabase table
// ---------------------------------------------------------------------------

export const GLOBAL_SCHEMA_FIELDS = [
  { key: 'indicator_id', label: 'Indicator ID', type: 'string', required: true },
  { key: 'name', label: 'Indicator Name', type: 'string', required: true },
  { key: 'pillar', label: 'Pillar', type: 'enum', enum: ['Economic', 'Social', 'Governance', 'Environmental', 'Political'], required: true },
  { key: 'sector', label: 'Sector', type: 'string', required: true },
  { key: 'sub_sector', label: 'Sub-Sector', type: 'string', required: false },
  { key: 'department', label: 'Department', type: 'string', required: false },
  { key: 'location_code', label: 'Location Code', type: 'string', required: false },
  { key: 'year', label: 'Year', type: 'integer', required: true, min: 1963, max: 2063 },
  { key: 'value', label: 'Value', type: 'number', required: true },
  { key: 'unit', label: 'Unit', type: 'string', required: true },
  { key: 'source_mcda', label: 'Source MCDA', type: 'string', required: true },
  { key: 'link_to_sdg', label: 'SDG Link', type: 'string', required: false },
];

export const NATIONAL_SCHEMA_FIELDS = [
  { key: 'name', label: 'Indicator Name *', type: 'string', required: true },
  { key: 'pillar', label: 'Pillar', type: 'string', required: false },
  { key: 'sector', label: 'MTEF Sector *', type: 'string', required: true },
  { key: 'sub_sector', label: 'MTEF Sub Sector', type: 'string', required: false },
  { key: 'department', label: 'Department', type: 'string', required: false },
  { key: 'outcome', label: 'Outcome', type: 'string', required: false },
  { key: 'breakdown', label: 'Breakdown', type: 'string', required: false },
  { key: 'domain', label: 'Domain', type: 'string', required: false },
  { key: 'sub_domain', label: 'Sub-domain', type: 'string', required: false },
  { key: 'sub_domain_code', label: 'Sub-domain Code', type: 'string', required: false },
  { key: 'baseline_year', label: 'Baseline Year', type: 'integer', required: false },
  { key: 'baseline_value', label: 'Baseline Values', type: 'number', required: false },
  { key: 'unit', label: 'Unit *', type: 'string', required: true },
  { key: 'data_source', label: 'Data Source', type: 'string', required: false },
  { key: 'link_to_sdg', label: 'Link to SDG', type: 'string', required: false },
  { key: 'year_series', label: 'Year * (1960–2030)', type: 'series', required: false },
];

export const PILLAR_VALUES = ['Economic', 'Social', 'Governance', 'Environmental', 'Political'];

// Header aliases for auto-mapping (normalized: lowercase, no non-alphanumeric)
const HEADER_ALIASES = {
  name: ['indicator', 'indicators', 'indicatorname', 'indicator_name', 'name', 'variable', 'metric', 'description', 'label', 'item'],
  pillar: ['pillar', 'pillarname', 'category', 'theme', 'dimension', 'type'],
  sector: ['mtefsector', 'mtef_sector', 'sector', 'sectorname', 'area', 'domain', 'field'],
  sub_sector: ['mtefsubsector', 'mtef_sub_sector', 'subsector', 'subsectorname', 'subarea', 'subcategory'],
  department: ['department', 'dept', 'ministry', 'agency', 'org', 'organization'],
  outcome: ['outcome', 'outcomename'],
  breakdown: ['breakdown', 'databreakdown', 'data_breakdown'],
  domain: ['domain'],
  sub_domain: ['subdomain', 'sub_domain', 'subdomainname', 'sub domain'],
  sub_domain_code: ['subdomaincode', 'sub_domain_code', 'sub domain code', 'code'],
  baseline_year: ['baselineyear', 'baseline_year', 'baseline year'],
  baseline_value: ['baselinevalue', 'baseline_values', 'baseline_value', 'baseline value'],
  unit: ['unit', 'units', 'uom', 'measure', 'measurementunit', 'scale', 'unitofmeasure', 'unit of measure'],
  data_source: ['datasource', 'data_source', 'source', 'publisher', 'provider', 'data source'],
  link_to_sdg: ['linktosdg', 'link_to_sdg', 'link to sdg', 'sdg', 'sdglink', 'sdggoal', 'goal'],
};

// ---------------------------------------------------------------------------
// SHA-256 Hashing (Web Crypto API)
// ---------------------------------------------------------------------------

export async function computeSHA256(file) {
  const buffer = await file.arrayBuffer();
  const hashBuffer = await crypto.subtle.digest('SHA-256', buffer);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map(b => b.toString(16).padStart(2, '0')).join('');
}

// ---------------------------------------------------------------------------
// File Parsing
// ---------------------------------------------------------------------------

export function parseCSV(text) {
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;
  let i = 0;

  while (i < text.length) {
    const char = text[i];
    const nextChar = text[i + 1];

    if (inQuotes) {
      if (char === '"') {
        if (nextChar === '"') {
          currentField += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      currentField += char;
      i++;
      continue;
    }

    if (char === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (char === ',') {
      currentRow.push(currentField);
      currentField = '';
      i++;
      continue;
    }
    if (char === '\n' || char === '\r') {
      if (char === '\r' && nextChar === '\n') i++;
      currentRow.push(currentField);
      currentField = '';
      rows.push(currentRow);
      currentRow = [];
      i++;
      continue;
    }
    currentField += char;
    i++;
  }

  if (currentField || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  if (rows.length === 0) return [];

  const headers = rows[0].map(h => h.trim()).filter(h => h !== '');
  if (headers.length === 0) return [];

  return rows.slice(1)
    .filter(r => r.some(c => c.trim() !== ''))
    .map(row => {
      const obj = {};
      headers.forEach((h, idx) => { obj[h] = (row[idx] || '').trim(); });
      return obj;
    });
}

export function parseJSONText(text) {
  const data = JSON.parse(text);
  if (Array.isArray(data)) return data;
  if (data.rows && Array.isArray(data.rows)) return data.rows;
  if (data.data && Array.isArray(data.data)) return data.data;
  if (data.records && Array.isArray(data.records)) return data.records;
  if (data.indicators && Array.isArray(data.indicators)) return data.indicators;
  if (typeof data === 'object' && data !== null) return [data];
  return [];
}

async function parseXLSX(file) {
  const buffer = await file.arrayBuffer();

  const workbook = XLSX.read(buffer, {
    type: 'array'
  });

  const rows = [];

  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];

    if (!worksheet) continue;

    rows.push(
      ...XLSX.utils.sheet_to_json(worksheet, {
        defval: '',
        raw: false
      })
    );
  }

  if (!rows.length) {
    throw new Error('Failed to extract data from XLSX file');
  }

  const output = rows;

  if (Array.isArray(output)) return output;
  if (output?.rows && Array.isArray(output.rows)) return output.rows;
  if (output?.data && Array.isArray(output.data)) return output.data;
  return [];
}

export async function parseFile(file) {
  const ext = file.name.split('.').pop().toUpperCase();
  let rows;

  if (ext === 'JSON') {
    const text = await file.text();
    rows = parseJSONText(text);
  } else if (ext === 'CSV') {
    const text = await file.text();
    rows = parseCSV(text);
  } else if (ext === 'XLSX') {
    rows = await parseXLSX(file);
  } else {
    throw new Error(`Unsupported file type: .${ext}. Supported: CSV, JSON, XLSX`);
  }

  if (!rows || rows.length === 0) {
    throw new Error('No data rows found in file');
  }

  return applySiloHealing(rows);
}

// ---------------------------------------------------------------------------
// Silo-Healing Engine
// ---------------------------------------------------------------------------

export function applySiloHealing(rows, fillColumns = 6) {
  if (!rows || rows.length === 0) return rows || [];
  const headers = Object.keys(rows[0]);
  const fillHeaders = headers.slice(0, Math.min(fillColumns, headers.length));
  
  const healed = rows.map(r => ({ ...r }));
  let lastSeen = {};

  for (let i = 0; i < healed.length; i++) {
    for (const header of fillHeaders) {
      const val = healed[i][header];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        lastSeen[header] = val;
      } else if (lastSeen[header] !== undefined) {
        healed[i][header] = lastSeen[header];
      }
    }
  }
  return healed;
}

// ---------------------------------------------------------------------------
// Data Transformation & Validation (National)
// ---------------------------------------------------------------------------

export function transformRow(row, mapping, defaults = {}) {
  const record = {};

  for (const [sourceHeader, targetField] of Object.entries(mapping)) {
    if (!targetField || row[sourceHeader] === undefined) continue;

    const fieldDef = GLOBAL_SCHEMA_FIELDS.find(f => f.key === targetField);
    if (!fieldDef) continue;

    let value = row[sourceHeader];

    if (fieldDef.type === 'integer') {
      value = Math.round(normalizeMagnitude(value));
    } else if (fieldDef.type === 'number') {
      value = normalizeMagnitude(value);
    } else if (fieldDef.type === 'enum') {
      value = String(value).trim();
      const match = fieldDef.enum.find(e => e.toLowerCase() === value.toLowerCase());
      value = match || value;
    } else {
      value = String(value).trim();
    }
    record[targetField] = value;
  }

  for (const [key, value] of Object.entries(defaults)) {
    if (value !== undefined && value !== null && value !== '' &&
        (record[key] === undefined || record[key] === null || record[key] === '')) {
      record[key] = key === 'year' ? parseInt(value, 10) : value;
    }
  }

  record.search_text = [
    record.name, record.pillar, record.sector, record.sub_sector,
    record.department, record.location_code, record.year,
    record.value, record.unit, record.source_mcda, record.link_to_sdg,
  ].filter(v => v !== undefined && v !== null && v !== '').join(' ');

  return record;
}

export function validateRow(row, mapping, defaults = {}) {
  const record = transformRow(row, mapping, defaults);
  const errors = [];

  for (const field of GLOBAL_SCHEMA_FIELDS) {
    const val = record[field.key];

    if (field.required && (val === undefined || val === null || val === '')) {
      errors.push(`Missing required field: ${field.label}`);
      continue;
    }

    if (val === undefined || val === null || val === '') continue;

    if (field.type === 'integer') {
      if (isNaN(val)) {
        errors.push(`${field.label} must be a valid number`);
      } else if (field.min !== undefined && val < field.min) {
        errors.push(`${field.label} must be ≥ ${field.min}`);
      } else if (field.max !== undefined && val > field.max) {
        errors.push(`${field.label} must be ≤ ${field.max}`);
      }
    }

    if (field.type === 'number' && isNaN(val)) {
      errors.push(`${field.label} must be a valid number`);
    }

    if (field.type === 'enum' && !field.enum.includes(val)) {
      errors.push(`${field.label} "${val}" not in: ${field.enum.join(', ')}`);
    }
  }

  return { valid: errors.length === 0, record, errors };
}

// ---------------------------------------------------------------------------
// FAIR Score Calculation
// ---------------------------------------------------------------------------

export function calculateFairScore(record) {
  let score = 0;
  if (record.indicator_id || record.indicator_code || record.name) score += 30;
  if (record.source_mcda || record.data_source) score += 25;
  if (record.unit || record.unit_canonical) score += 20;
  if (record.sector || record.canonical_sector || record.mtef_sector) score += 15;
  if (record.link_to_sdg) score += 10;
  return Math.min(score, 100);
}

// ---------------------------------------------------------------------------
// Auto-Mapping (fuzzy header matching) - National
// ---------------------------------------------------------------------------

function normalizeHeader(header) {
  if (!header) return '';
  return header.toLowerCase().replace(/[^a-z0-9]/g, '');
}



export function autoSuggestMapping(headers) {
  const mapping = {};
  const usedTargets = new Set();

  if (!headers || headers.length === 0) return mapping;

  for (const header of headers) {
    const trimmed = String(header).trim();
    const normalized = normalizeHeader(trimmed);

    if (/^\d{4}$/.test(trimmed)) {
      const yr = parseInt(trimmed, 10);
      if (yr >= 1950 && yr <= 2050) {
        mapping[header] = 'year_series';
        continue;
      }
    }

    let bestMatch = null;
    for (const [target, aliases] of Object.entries(HEADER_ALIASES)) {
      if (usedTargets.has(target)) continue;
      if (aliases.includes(normalized)) {
        bestMatch = target;
        break;
      }
      for (const alias of aliases) {
        if (normalized === alias || (normalized.length > 3 && (normalized.includes(alias) || alias.includes(normalized)))) {
          bestMatch = target;
          break;
        }
      }
      if (bestMatch) break;
    }

    mapping[header] = bestMatch || '';
    if (bestMatch && bestMatch !== 'year_series') usedTargets.add(bestMatch);
  }

  return mapping;
}

// ---------------------------------------------------------------------------
// Session Persistence (survives refresh)
// ---------------------------------------------------------------------------

export const ETL_STATE_KEY = 'kedis-etl-state';

export function saveEtlState(state) {
  const lite = {
    ...state,
    rawRows: state.rawRows ? state.rawRows.slice(0, 5000) : [],
  };
  try {
    sessionStorage.setItem(ETL_STATE_KEY, JSON.stringify(lite));
  } catch (e) {
    try {
      sessionStorage.setItem(ETL_STATE_KEY, JSON.stringify({ ...lite, rawRows: [], headers: [] }));
    } catch (e2) { /* give up silently */ }
  }
}

export function loadEtlState() {
  try {
    const saved = sessionStorage.getItem(ETL_STATE_KEY);
    return saved ? JSON.parse(saved) : null;
  } catch (e) {
    return null;
  }
}

export function clearEtlState() {
  sessionStorage.removeItem(ETL_STATE_KEY);
}

// ---------------------------------------------------------------------------
// Display Utilities
// ---------------------------------------------------------------------------

export function formatBytes(bytes) {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

export function formatRelativeTime(dateString) {
  const date = new Date(dateString);
  const now = new Date();
  const diff = Math.floor((now - date) / 1000);
  if (diff < 60) return 'just now';
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

// ============================================================================
// COUNTY & MULTI-SHEET SUPPORT (STRICT COLUMN ALIGNMENT)
// ============================================================================

export const COUNTY_SCHEMA_FIELDS = [
  { key: 'county_code', label: 'County Code', type: 'string', required: false },
  { key: 'county_name', label: 'County Name', type: 'string', required: false },
  { key: 'subcounty_code', label: 'SubCounty Code', type: 'string', required: false },
  { key: 'subcounty_name', label: 'SubCounty Name', type: 'string', required: false },
  { key: 'ward_code', label: 'Ward Code', type: 'string', required: false },
  { key: 'ward_name', label: 'Ward Name', type: 'string', required: false },
  { key: 'pillar', label: 'Pillar', type: 'string', required: false },
  { key: 'mtef_sector', label: 'MTEF Sector', type: 'string', required: false },
  { key: 'mtef_sub_sector', label: 'MTEF Sub-Sector', type: 'string', required: false },
  { key: 'outcome', label: 'Outcome', type: 'string', required: false },
  { key: 'output_name', label: 'Output Name', type: 'string', required: false },
  { key: 'indicator_name', label: 'Indicator Name', type: 'string', required: true },
  { key: 'indicator_description', label: 'Indicator Description', type: 'string', required: false },
  { key: 'unit', label: 'Unit of Measure', type: 'string', required: false },
  { key: 'data_breakdown', label: 'Data Breakdown', type: 'string', required: false },
  { key: 'domain', label: 'Domain', type: 'string', required: false },
  { key: 'sub_domain', label: 'Sub Domain', type: 'string', required: false },
  { key: 'sub_domain_code', label: 'Sub Domain Code', type: 'string', required: false },
  { key: 'baseline_year', label: 'Baseline Year', type: 'integer', required: false },
  { key: 'baseline_value', label: 'Baseline Value', type: 'number', required: false },
  { key: 'data_source', label: 'Data Source', type: 'string', required: false },
  { key: 'link_to_sdg', label: 'Link to SDG', type: 'string', required: false },
];

const COUNTY_HEADER_ALIASES = {
  county_code: ['County_Code', 'CountyCode', 'county_code', 'countycode', 'County Code', 'county code'],
  county_name: ['County_Name', 'CountyName', 'county_name', 'countyname', 'County Name', 'county name'],
  subcounty_code: ['SubCounty_Code', 'SubCountyCode', 'subcounty_code', 'subcountycode', 'SubCounty Code', 'subcounty code'],
  subcounty_name: ['SubCounty_Name', 'SubCountyName', 'subcounty_name', 'subcountyname', 'SubCounty Name', 'subcounty name'],
  ward_code: ['Ward_Code', 'WardCode', 'ward_code', 'wardcode', 'Ward Code', 'ward code'],
  ward_name: ['Ward_Name', 'WardName', 'ward_name', 'wardname', 'Ward Name', 'ward name'],
  pillar: ['Pillar', 'pillar', 'PILLAR'],
  mtef_sector: ['MTEF_Sector', 'MTEFSector', 'mtef_sector', 'mtefsector', 'MTEF Sector', 'sector'],
  mtef_sub_sector: ['MTEF_Sub_Sector', 'MTEFSubSector', 'mtef_sub_sector', 'mtefsubsector', 'MTEF Sub Sector', 'subsector'],
  outcome: ['Outcome', 'outcome', 'OUTCOME'],
  output_name: ['Output_Name', 'OutputName', 'output_name', 'outputname', 'Output Name', 'output name'],
  indicator_name: ['Indicator_Name', 'IndicatorName', 'indicator_name', 'indicatorname', 'Indicator Name', 'indicator name', 'Indicator'],
  unit: ['Unit_of_Measure', 'UnitOfMeasure', 'unit_of_measure', 'unitofmeasure', 'Unit of Measure', 'unit', 'Unit'],
  data_breakdown: ['Data_Breakdown', 'DataBreakdown', 'data_breakdown', 'databreakdown', 'Data Breakdown', 'breakdown'],
  domain: ['Domain', 'domain', 'DOMAIN'],
  sub_domain: ['Sub_domain', 'Subdomain', 'sub_domain', 'subdomain', 'Sub Domain', 'sub domain'],
  sub_domain_code: ['Sub_domain_Code', 'SubdomainCode', 'sub_domain_code', 'subdomaincode', 'Sub Domain Code', 'sub domain code'],
  baseline_year: ['Baseline_Year', 'BaselineYear', 'baseline_year', 'baselineyear', 'Baseline Year', 'baseline year'],
  baseline_value: ['Baseline_Value', 'BaselineValue', 'baseline_value', 'baselinevalue', 'Baseline Value', 'baseline value'],
  data_source: ['Data_Source', 'DataSource', 'data_source', 'datasource', 'Data Source', 'data source', 'Source'],
  link_to_sdg: ['Link_to_SDG', 'LinkToSDG', 'link_to_sdg', 'linktosdg', 'Link to SDG', 'sdg', 'SDG'],
};

export function mapCountyPillarToEnum(countyPillar) {
  if (!countyPillar || typeof countyPillar !== 'string') return 'Economic';
  const cleaned = countyPillar.trim();
  const exactMap = {
    'Foundations/Infrastructure Pillar': 'Governance',
    'Foundations/Infrastructure': 'Governance',
    'Infrastructure Pillar': 'Governance',
    'Social Pillar': 'Social',
    'Economic Pillar': 'Economic',
    'Governance/Enablers Pillar': 'Governance',
    'Governance Pillar': 'Governance',
    'Environmental Pillar': 'Environmental',
    'Political Pillar': 'Political',
  };
  if (exactMap[cleaned]) return exactMap[cleaned];

  const lower = cleaned.toLowerCase();
  if (lower.includes('economic')) return 'Economic';
  if (lower.includes('social')) return 'Social';
  if (lower.includes('governance')) return 'Governance';
  if (lower.includes('enablers')) return 'Governance';
  if (lower.includes('infrastructure')) return 'Governance';
  if (lower.includes('foundations')) return 'Governance';
  if (lower.includes('environmental')) return 'Environmental';
  if (lower.includes('political')) return 'Political';
  return 'Economic';
}

export function autoSuggestMappingCounty(headers) {
  const mapping = {};
  const usedTargets = new Set();

  if (!headers || headers.length === 0) return mapping;

  for (const header of headers) {
    const trimmedHeader = header.trim();
    let bestMatch = null;
    let matchScore = 0;

    for (const [target, aliases] of Object.entries(COUNTY_HEADER_ALIASES)) {
      if (usedTargets.has(target)) continue;
      for (const alias of aliases) {
        if (trimmedHeader === alias) {
          bestMatch = target;
          matchScore = 3;
          break;
        }
        if (trimmedHeader.toLowerCase() === alias.toLowerCase()) {
          bestMatch = target;
          matchScore = 2;
          break;
        }
        if (trimmedHeader.length > 2 && alias.length > 2) {
          const headerLower = trimmedHeader.toLowerCase();
          const aliasLower = alias.toLowerCase();
          if (headerLower.includes(aliasLower) || aliasLower.includes(headerLower)) {
            if (matchScore < 1) {
              bestMatch = target;
              matchScore = 1;
            }
          }
        }
      }
      if (matchScore === 3) break;
    }

    if (!bestMatch && /^\d{4}$/.test(trimmedHeader)) {
      bestMatch = '';
    }

    mapping[header] = bestMatch || '';
    if (bestMatch) usedTargets.add(bestMatch);
  }

  return mapping;
}

export function detectDataFormat(headers) {
  if (!headers || headers.length === 0) return 'national';
  const countyColumns = [
    'County_Code', 'County_Name', 'SubCounty_Code', 'SubCounty_Name',
    'Ward_Code', 'Ward_Name'
  ];
  const headerSet = new Set(headers.map(h => h.trim()));
  const hasCountyColumn = countyColumns.some(col => headerSet.has(col));
  const headerLowerSet = new Set(headers.map(h => h.trim().toLowerCase()));
  const hasCountyLower = countyColumns.some(col => headerLowerSet.has(col.toLowerCase()));
  return (hasCountyColumn || hasCountyLower) ? 'county' : 'national';
}

export function validateCountyRow(row, mapping, defaults = {}) {
  const record = {};
  const errors = [];

  if (!row) return { valid: false, record: {}, errors: ['Empty row provided'] };

  for (const [sourceHeader, targetField] of Object.entries(mapping)) {
    if (!targetField || row[sourceHeader] === undefined) continue;
    const fieldDef = COUNTY_SCHEMA_FIELDS.find(f => f.key === targetField);
    if (!fieldDef) continue;
    let value = row[sourceHeader];
    if (fieldDef.type === 'integer') {
      value = Math.round(normalizeMagnitude(value));
    } else if (fieldDef.type === 'number') {
      value = normalizeMagnitude(value);
    } else {
      value = String(value || '').trim();
    }
    record[targetField] = value;
  }

  for (const [key, value] of Object.entries(defaults)) {
    if (value !== undefined && value !== null && value !== '' &&
        (record[key] === undefined || record[key] === null || record[key] === '')) {
      record[key] = value;
    }
  }

  if (!record.indicator_name || record.indicator_name === '') {
    errors.push('Missing required field: Indicator Name');
  }

  if (record.county_code && !/^\d{3}$/.test(record.county_code)) {
    errors.push(`Invalid county_code format: ${record.county_code}. Expected 3 digits.`);
  }

  return { valid: errors.length === 0, record, errors };
}

export async function transformCountyRow(row, mapping, defaults = {}, domainResolver) {
  const baseRecord = {};
  if (!row) return [];

  for (const [sourceHeader, targetField] of Object.entries(mapping)) {
    if (!targetField || row[sourceHeader] === undefined) continue;
    const fieldDef = COUNTY_SCHEMA_FIELDS.find(f => f.key === targetField);
    if (!fieldDef) continue;
    let value = row[sourceHeader];
    if (fieldDef.type === 'integer') {
      value = Math.round(normalizeMagnitude(value));
    } else if (fieldDef.type === 'number') {
      value = normalizeMagnitude(value);
    } else {
      value = String(value || '').trim();
    }
    baseRecord[targetField] = value;
  }

  for (const [key, value] of Object.entries(defaults)) {
    if (value !== undefined && value !== null && value !== '' &&
        (baseRecord[key] === undefined || baseRecord[key] === null || baseRecord[key] === '')) {
      baseRecord[key] = value;
    }
  }

  const indicatorName = baseRecord.indicator_name || 'unknown';
  const countyCode = baseRecord.county_code || '000';
  const subDomainCode = baseRecord.sub_domain_code || 'gen';
  const indicatorId = indicatorName
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '_')
    .substring(0, 50) + '_' + countyCode + '_' + subDomainCode;

  baseRecord.indicator_id = indicatorId;

  let subdomainId = null;
  if (baseRecord.sub_domain_code && domainResolver) {
    try {
      subdomainId = await domainResolver(
        baseRecord.domain,
        baseRecord.sub_domain_code,
        baseRecord.sub_domain
      );
    } catch (e) {
      console.warn('Domain lookup failed:', e);
    }
  }

  const yearColumns = Object.keys(row).filter(h => /^\d{4}$/.test(h));
  const records = [];

  for (const yearKey of yearColumns) {
    const year = parseInt(yearKey, 10);
    const rawValue = row[yearKey];
    if (rawValue === undefined || rawValue === null || rawValue === '') continue;

    const value = normalizeMagnitude(rawValue);
    if (value === null) continue;

    const record = {
      ...baseRecord,
      year,
      value,
      subdomain_id: subdomainId,
    };

    delete record.domain;
    delete record.sub_domain;
    delete record.sub_domain_code;

    records.push(record);
  }

  return records;
}

export async function getOrCreateDomainSubdomain(supabaseClient, domainName, subdomainCode, subdomainName) {
  if (!subdomainCode) return null;

  try {
    const { data: existingSub, error: subError } = await supabaseClient
      .from('subdomains')
      .select('id, domain_id')
      .eq('code', subdomainCode)
      .maybeSingle();

    if (subError) return null;
    if (existingSub) return existingSub.id;

    let domainId = null;
    if (domainName) {
      const { data: existingDomain, error: domError } = await supabaseClient
        .from('domains')
        .select('id')
        .eq('name', domainName)
        .maybeSingle();

      if (domError) return null;
      if (existingDomain) {
        domainId = existingDomain.id;
      } else {
        const { data: newDomain, error: createDomError } = await supabaseClient
          .from('domains')
          .insert({ name: domainName, code: `custom-${Date.now()}` })
          .select('id')
          .single();
        if (createDomError) return null;
        domainId = newDomain.id;
      }
    }

    const { data: newSub, error: createSubError } = await supabaseClient
      .from('subdomains')
      .insert({
        code: subdomainCode,
        name: subdomainName || subdomainCode,
        domain_id: domainId,
      })
      .select('id')
      .single();

    if (createSubError) return null;
    return newSub.id;
  } catch (e) {
    return null;
  }
}

export async function parseMultiSheetXLSX(file, applyHealing = true) {
  const arrayBuffer = await file.arrayBuffer();
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  const allRows = [];

  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;

    const sheetRows = XLSX.utils.sheet_to_json(worksheet, {
      defval: '',
      raw: false,
    });

    if (sheetRows.length === 0) continue;

    const rowsWithSheet = sheetRows.map(row => ({
      ...row,
      __sheet: sheetName,
    }));

    if (applyHealing) {
      const healedRows = applySiloHealing(rowsWithSheet, 6);
      allRows.push(...healedRows);
    } else {
      allRows.push(...rowsWithSheet);
    }
  }

  if (allRows.length === 0) {
    throw new Error('No data found in any sheet.');
  }

  return allRows;
}

export async function parseCountyFile(file) {
  const ext = file.name.split('.').pop().toUpperCase();
  if (ext !== 'XLSX') {
    throw new Error('County data must be in XLSX format (multi-sheet workbook).');
  }

  const arrayBuffer = await file.arrayBuffer();
  const workbook = XLSX.read(arrayBuffer, { type: 'array' });
  const sheets = {};
  let allHeaders = [];

  for (const sheetName of workbook.SheetNames) {
    const worksheet = workbook.Sheets[sheetName];
    if (!worksheet) continue;

    const sheetRows = XLSX.utils.sheet_to_json(worksheet, {
      defval: '',
      raw: false,
    });

    if (sheetRows.length === 0) continue;

    const healedRows = applySiloHealing(sheetRows, 6);
    if (healedRows && healedRows.length > 0) {
      sheets[sheetName] = healedRows;
      if (allHeaders.length === 0) {
        allHeaders = Object.keys(healedRows[0]);
      }
    } else {
      sheets[sheetName] = [];
    }
  }

  if (Object.keys(sheets).length === 0) {
    throw new Error('No data found in any sheet.');
  }

  if (allHeaders.length === 0) {
    for (const sheetName of Object.keys(sheets)) {
      if (sheets[sheetName] && sheets[sheetName].length > 0) {
        allHeaders = Object.keys(sheets[sheetName][0]);
        break;
      }
    }
  }

  return { sheets, headers: allHeaders };
}

export function normalizeMagnitude(value) {
  if (value === null || value === undefined || value === '') return null;
  let str = String(value).trim().toLowerCase();
  
  const markers = ['...', '—', '–', '-', 'n/a', 'nil', 'tbd', 'none', 'nan', 'pending', 'unknown', 'not available'];
  if (markers.includes(str)) return null;

  str = str.replace(/[KES|USD|$|,|%]/gi, '');
  const match = str.match(/^(-?\d+\.?\d*)\s*([KMBT]?)/i);
  if (!match) return null;
  
  let num = parseFloat(match[1]);
  const suffix = (match[2] || '').toUpperCase();
  if (suffix === 'K') num *= 1e3;
  else if (suffix === 'M') num *= 1e6;
  else if (suffix === 'B') num *= 1e9;
  else if (suffix === 'T') num *= 1e12;
  return Number.isFinite(num) ? num : null;
}

export function sanitizeValue(val) {
  if (val === null || val === undefined) return null;
  const s = String(val).trim().toLowerCase();
  const markers = ['...', '—', '–', '-', 'n/a', 'nil', 'none', 'tbd', 'nan', 'pending', 'unknown', 'not available'];
  if (markers.includes(s)) return null;
  const numeric = parseFloat(s.replace(/[^0-9.-]+/g, ''));
  return Number.isFinite(numeric) ? numeric : null;
}

// ============================================================================
// MIGRATION 010 SEPARATED SERIES BUILDERS, MTEF CROSSWALK & GUIDELINE CHUNKER
// ============================================================================

const SENTINEL_STRINGS = new Set([
  '', '...', '—', '–', '-', 'n/a', 'na', 'nil', 'tbd', 'none', 'nan', 'null', 'pending', 'unknown', 'not available'
]);

function cleanMetaString(val, fallback = null) {
  if (val === null || val === undefined) return fallback;
  const s = String(val).trim();
  if (SENTINEL_STRINGS.has(s.toLowerCase())) return fallback;
  return s;
}

/**
 * Normalizes any county name or code into a deterministic lookup key
 * (handles 'Taita/Taveta' <-> 'taita taveta', 'Elgeyo/Marakwet' <-> 'elgeyo marakwet', 'Nairobi City' <-> 'nairobi').
 */
export function normalizeCountyLookupKey(input) {
  if (!input) return '';
  return String(input)
    .toLowerCase()
    .replace(/[/\-]+/g, ' ')
    .replace(/\s+(county|city)$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatCanonicalCountyDisplay(rawName) {
  const cleaned = cleanMetaString(rawName, 'Unknown');
  return cleaned
    .replace(/\//g, ' ')
    .replace(/\s+City$/i, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Maps raw MTEF Sector & MTEF Sub-Sector across both National and 47-County
 * spreadsheets to the exact `canonical_sector` taxonomy in `mtef_sector_crosswalk`.
 */
export function resolveCanonicalSector(mtefSector, mtefSubSector, indicatorName = '') {
  const sector = (mtefSector || '').toLowerCase();
  const sub = (mtefSubSector || '').toLowerCase();
  const name = (indicatorName || '').toLowerCase();
  const combined = `${sector} ${sub}`;

  if (
    sub.includes('transport') ||
    sub.includes('road') ||
    sub.includes('shipping') ||
    sub.includes('maritime') ||
    (sector.includes('infrastructure') && /\b(road|rail|bridge|port|shipping|maritime|airport|aviation|ferry|jetty|jetties|transport)\b/.test(name))
  ) {
    return 'Transport & Roads';
  }
  if (sub.includes('energy') || sub.includes('petroleum')) return 'Energy & Petroleum';
  if (sub.includes('ict') || sub.includes('digital')) return 'ICT & Digital Economy';
  if (sub.includes('housing') || sub.includes('urban')) return 'Housing & Urban Development';
  if (combined.includes('foundations/infrastructure') || combined.includes('energy, infrastructure')) {
    return 'Infrastructure & Public Works (General)';
  }
  if (combined.includes('health')) return 'Health';
  if (combined.includes('education')) return 'Education & Training';
  if (combined.includes('agriculture') || combined.includes('arud') || combined.includes('blue economy') || combined.includes('livestock')) {
    return 'Agriculture, Livestock & Blue Economy';
  }
  if (combined.includes('environment') || combined.includes('water') || combined.includes('mining') || combined.includes('wildlife') || combined.includes('irrigation')) {
    return 'Environment, Water & Natural Resources';
  }
  if (combined.includes('general economic') || combined.includes('geca') || combined.includes('trade') || combined.includes('tourism') || combined.includes('industrial')) {
    return 'Trade, Industry, Tourism & MSMEs';
  }
  if (combined.includes('public administration') || combined.includes('pair') || combined.includes('treasury') || combined.includes('finance') || combined.includes('devolution')) {
    return 'Public Finance, Planning & Devolution';
  }
  if (combined.includes('governance') || combined.includes('gjlo') || combined.includes('justice') || combined.includes('security')) {
    return 'Governance, Justice, Law & Order';
  }
  if (combined.includes('social protection') || combined.includes('culture') || combined.includes('labour') || combined.includes('youth')) {
    return 'Social Protection, Labour & Youth';
  }

  return cleanMetaString(mtefSector, 'General Economic & Planning');
}

/**
 * Normalizes unit strings (repairing shifted cells like 'National'/'Sub-county')
 * and assigns deterministic aggregation rules ('SUM' | 'AVERAGE' | 'NONE').
 */
export function normalizeUnitAndAggregation(rawUnit, indicatorName = '') {
  let u = cleanMetaString(rawUnit, 'Number');
  const lower = u.toLowerCase();
  const nameLower = (indicatorName || '').toLowerCase();

  // Repair shifted Unit cells discovered in National dataset ('National', 'Sub-county')
  if (lower === 'national' || lower === 'sub-county' || lower === 'subcounty') {
    u = nameLower.startsWith('%') || nameLower.includes('percentage') || nameLower.includes('proportion')
      ? 'Per cent'
      : 'Number';
  }

  const normLower = u.toLowerCase();

  if (normLower === 'binary' || normLower.includes('yes/no')) {
    return { unitRaw: rawUnit || u, unitCanonical: 'Binary', aggregationRule: 'NONE' };
  }
  if (normLower.includes('rank') || normLower.includes('rating') || normLower.includes('tier')) {
    return { unitRaw: rawUnit || u, unitCanonical: u, aggregationRule: 'NONE' };
  }
  if (
    normLower.includes('per cent') ||
    normLower.includes('percent') ||
    normLower === '%' ||
    normLower.includes('proportion') ||
    normLower.includes('share')
  ) {
    return { unitRaw: rawUnit || u, unitCanonical: 'Per cent', aggregationRule: 'AVERAGE' };
  }
  if (
    normLower.includes('rate') ||
    normLower.includes('ratio') ||
    normLower.includes('index') ||
    normLower.includes('per 1,000') ||
    normLower.includes('per 100,000') ||
    normLower.includes('per capita')
  ) {
    return { unitRaw: rawUnit || u, unitCanonical: u, aggregationRule: 'AVERAGE' };
  }
  if (normLower === 'km' || normLower === 'kilometres' || normLower === 'kilometers') {
    return { unitRaw: rawUnit || u, unitCanonical: 'Km', aggregationRule: 'SUM' };
  }
  if (normLower === 'm' || normLower === 'meters' || normLower === 'metres') {
    return { unitRaw: rawUnit || u, unitCanonical: 'Meters', aggregationRule: 'SUM' };
  }
  if (normLower.includes('ksh') && normLower.includes('b')) {
    return { unitRaw: rawUnit || u, unitCanonical: 'Ksh (Billions)', aggregationRule: 'SUM' };
  }
  if (normLower.includes('ksh') && normLower.includes('m')) {
    return { unitRaw: rawUnit || u, unitCanonical: 'Ksh (Millions)', aggregationRule: 'SUM' };
  }

  return { unitRaw: rawUnit || u, unitCanonical: u, aggregationRule: 'SUM' };
}

/**
 * Extracts all 4-digit year columns (`1960–2030`) into `series_json` and computes
 * actual (`< 2025`) vs. projection/target (`>= 2025`) summary statistics.
 */
function extractSeriesFromRow(row, minAllowedYear = 1950, maxAllowedYear = 2050, mapping = {}) {
  const seriesJson = {};
  const years = [];

  for (const [key, rawVal] of Object.entries(row)) {
    const trimmedKey = String(key).trim();
    const isMappedYear = mapping[key] === 'year_series';
    const isYearHeader = isMappedYear || /^\d{4}$/.test(trimmedKey);
    if (!isYearHeader) continue;

    const yrMatch = trimmedKey.match(/\d{4}/);
    if (!yrMatch) continue;
    const yr = parseInt(yrMatch[0], 10);
    if (yr < minAllowedYear || yr > maxAllowedYear) continue;

    const numVal = sanitizeValue(rawVal);
    if (numVal === null) continue;

    seriesJson[String(yr)] = numVal;
    years.push(yr);
  }

  const sortedKeys = Object.keys(seriesJson).sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  const sortedSeriesJson = {};
  for (const k of sortedKeys) {
    sortedSeriesJson[k] = seriesJson[k];
  }

  years.sort((a, b) => a - b);

  const actualYears = years.filter(y => y < 2025);
  const targetYears = years.filter(y => y >= 2025);

  const latestActualYear = actualYears.length > 0 ? actualYears[actualYears.length - 1] : null;
  const latestTargetYear = targetYears.length > 0 ? targetYears[targetYears.length - 1] : null;

  return {
    seriesJson: sortedSeriesJson,
    observationCount: years.length,
    minYear: years.length > 0 ? years[0] : null,
    maxActualYear: latestActualYear,
    latestActualYear,
    latestActualValue: latestActualYear !== null ? sortedSeriesJson[String(latestActualYear)] : null,
    latestTargetYear,
    latestTargetValue: latestTargetYear !== null ? sortedSeriesJson[String(latestTargetYear)] : null,
  };
}

function getValFromMappingOrFallbacks(row, mapping, targetField, fallbacks = []) {
  if (!row || typeof row !== 'object') return null;
  for (const [header, mappedTarget] of Object.entries(mapping || {})) {
    if (mappedTarget === targetField && row[header] !== undefined && row[header] !== null && String(row[header]).trim() !== '') {
      return row[header];
    }
  }
  const normalizedRowEntries = Object.entries(row).map(([k, v]) => [
    String(k).toLowerCase().replace(/[^a-z0-9]/g, ''),
    v
  ]);
  const rowMap = new Map(normalizedRowEntries);

  for (const fb of fallbacks) {
    if (row[fb] !== undefined && row[fb] !== null && String(row[fb]).trim() !== '') {
      return row[fb];
    }
    const cleanFb = String(fb).toLowerCase().replace(/[^a-z0-9]/g, '');
    if (rowMap.has(cleanFb)) {
      const val = rowMap.get(cleanFb);
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return val;
      }
    }
  }
  return null;
}

/**
 * Builds a complete, lossless series record for `public.national_indicators`
 * from a row of `Final_KIPPRASDEP_Dataset.xlsx` (`1960–2030`).
 */
export function buildNationalSeriesRecord(row, rowIndex, options = {}, mapping = {}) {
  const nameVal = getValFromMappingOrFallbacks(row, mapping, 'name', ['Indicators', 'Indicator', 'Indicator_Name', 'Indicator Name', 'Name', 'Variable', 'Metric']);
  const name = cleanMetaString(nameVal);
  if (!name) return null;

  const pillarVal = getValFromMappingOrFallbacks(row, mapping, 'pillar', ['Pillar']);
  const pillar = cleanMetaString(pillarVal, 'Economic');

  const sectorVal = getValFromMappingOrFallbacks(row, mapping, 'sector', ['MTEF Sector', 'MTEF_Sector', 'Sector', 'Domain']);
  const mtefSector = cleanMetaString(sectorVal, 'Public Administration & International Relations (PAIR)');

  const subSectorVal = getValFromMappingOrFallbacks(row, mapping, 'sub_sector', ['MTEF Sub Sector', 'MTEF_Sub_Sector', 'Sub-Sector', 'Subsector']);
  const mtefSubSector = cleanMetaString(subSectorVal, null);

  const deptVal = getValFromMappingOrFallbacks(row, mapping, 'department', ['Department', 'Dept']);
  const department = cleanMetaString(deptVal, null);

  const outcomeVal = getValFromMappingOrFallbacks(row, mapping, 'outcome', ['Outcome']);
  const outcome = cleanMetaString(outcomeVal, null);

  const domainVal = getValFromMappingOrFallbacks(row, mapping, 'domain', ['Domain']);
  const domain = cleanMetaString(domainVal, null);

  const subDomainVal = getValFromMappingOrFallbacks(row, mapping, 'sub_domain', ['Sub-domain', 'Sub domain', 'Sub_domain', 'Subdomain']);
  const subDomain = cleanMetaString(subDomainVal, null);

  const subDomainCodeVal = getValFromMappingOrFallbacks(row, mapping, 'sub_domain_code', ['Sub-domain Code', 'Sub domain Code', 'Sub_domain_Code', 'Subdomain Code']);
  const subDomainCode = cleanMetaString(subDomainCodeVal, null);

  const breakdownVal = getValFromMappingOrFallbacks(row, mapping, 'breakdown', ['Breakdown', 'Data Breakdown', 'Data_Breakdown']);
  const dataBreakdown = cleanMetaString(breakdownVal, 'National');

  const dataSourceVal = getValFromMappingOrFallbacks(row, mapping, 'data_source', ['Data Source', 'Data_Source', 'Source', 'DataSource']);
  const dataSource = cleanMetaString(dataSourceVal, options.sourceMcda || 'KIPPRA / SDEP');

  const linkToSdgVal = getValFromMappingOrFallbacks(row, mapping, 'link_to_sdg', ['Link to SDG', 'Link_to_SDG', 'SDG', 'LinkToSDG']);
  const linkToSdg = cleanMetaString(linkToSdgVal, null);

  const rawUnitVal = getValFromMappingOrFallbacks(row, mapping, 'unit', ['Unit', 'Units', 'Unit of Measure', 'Unit_of_Measure']);
  const rawUnit = cleanMetaString(rawUnitVal, 'Number');
  const { unitRaw, unitCanonical, aggregationRule } = normalizeUnitAndAggregation(rawUnit, name);
  const canonicalSector = resolveCanonicalSector(mtefSector, mtefSubSector, name);

  const baselineYearRaw = sanitizeValue(getValFromMappingOrFallbacks(row, mapping, 'baseline_year', ['Baseline Year', 'Baseline_Year']));
  const baselineYear = baselineYearRaw !== null ? Math.round(baselineYearRaw) : null;
  const baselineValue = sanitizeValue(getValFromMappingOrFallbacks(row, mapping, 'baseline_value', ['Baseline Values', 'Baseline Value', 'Baseline_Value']));

  const seriesMeta = extractSeriesFromRow(row, 1950, 2050, mapping);

  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .substring(0, 48);
  const indicatorCode = `${slug || 'nat_ind'}_${String(rowIndex + 1).padStart(4, '0')}`;

  return {
    indicator_code: indicatorCode,
    name,
    pillar,
    canonical_sector: canonicalSector,
    mtef_sector: mtefSector,
    mtef_sub_sector: mtefSubSector,
    department,
    outcome,
    domain,
    sub_domain: subDomain,
    sub_domain_code: subDomainCode,
    unit_raw: unitRaw,
    unit_canonical: unitCanonical,
    aggregation_rule: aggregationRule,
    data_breakdown: dataBreakdown,
    baseline_year: baselineYear,
    baseline_value: baselineValue,
    series_json: seriesMeta.seriesJson,
    raw_row_json: row,
    metadata: row, // 100% of workbook columns preserved without loss
    observation_count: seriesMeta.observationCount,
    min_year: seriesMeta.minYear,
    max_actual_year: seriesMeta.maxActualYear,
    latest_actual_year: seriesMeta.latestActualYear,
    latest_actual_value: seriesMeta.latestActualValue,
    latest_target_year: seriesMeta.latestTargetYear,
    latest_target_value: seriesMeta.latestTargetValue,
    data_source: dataSource,
    link_to_sdg: linkToSdg,
    fair_score: calculateFairScore({ indicator_code: indicatorCode, name, data_source: dataSource, unit_canonical: unitCanonical, canonical_sector: canonicalSector, link_to_sdg: linkToSdg }),
    is_verified: true,
    is_hidden: false,
  };
}

/**
 * Builds a complete, lossless series record for `public.county_indicators`
 * from a sheet row of `County_Dataset.xlsx` (`2013–2030`), resolving `county_id`
 * and separating `Countywide` vs `Sub-County` vs `Ward` granularity.
 */
export function buildCountySeriesRecord(row, sheetName, rowIndex, countyLookup, options = {}) {
  const name = cleanMetaString(row['Indicator_Name'] ?? row['Indicator'] ?? row['Name']);
  if (!name) return null;

  // Resolve county from sheet code ('001'..'047'), County_Code, or County_Name
  const sheetDigits = String(sheetName || '').trim().match(/^(\d{1,3})/);
  const rowCodeRaw = cleanMetaString(row['County_Code'] ?? row['county_code'], '');
  const rowDigits = rowCodeRaw.match(/(\d{1,3})/);
  const paddedCode = (sheetDigits ? sheetDigits[1] : (rowDigits ? rowDigits[1] : '')).padStart(3, '0');

  const rawCountyName = cleanMetaString(row['County_Name'] ?? row['county_name'], '');
  const lookupByName = normalizeCountyLookupKey(rawCountyName);

  const countyEntity = (paddedCode !== '000' && countyLookup.get(paddedCode))
    || (lookupByName && countyLookup.get(lookupByName))
    || null;

  if (!countyEntity) {
    throw new Error(`Unrecognized county for sheet "${sheetName}" (code="${paddedCode}", name="${rawCountyName}")`);
  }

  const countyCode = String(countyEntity.code).padStart(3, '0');
  const countyNameRaw = rawCountyName || countyEntity.name;
  const countyNameCanonical = formatCanonicalCountyDisplay(countyEntity.name);

  // Determine exact granularity tier ('Countywide' vs 'Sub-County' vs 'Ward')
  const rawBreakdown = cleanMetaString(row['Data_Breakdown'] ?? row['data_breakdown'], '');
  const rawSubcountyCode = cleanMetaString(row['SubCounty_Code'] ?? row['subcounty_code'], null);
  const rawSubcountyName = cleanMetaString(row['SubCounty_Name'] ?? row['subcounty_name'], null);
  const rawWardCode = cleanMetaString(row['Ward_Code'] ?? row['ward_code'], null);
  const rawWardName = cleanMetaString(row['Ward_Name'] ?? row['ward_name'], null);

  let granularityTier = 'Countywide';
  let subcountyCode = rawSubcountyCode;
  let subcountyName = rawSubcountyName;
  let wardCode = rawWardCode;
  let wardName = rawWardName;

  const isCountywide =
    rawBreakdown.toLowerCase() === 'countywide' ||
    (rawWardName && rawWardName.toLowerCase() === 'countywide') ||
    (!rawWardName && !rawSubcountyName);

  if (isCountywide) {
    granularityTier = 'Countywide';
    subcountyCode = null;
    subcountyName = 'Countywide';
    wardCode = null;
    wardName = 'Countywide';
  } else if (rawWardName && rawWardName.toLowerCase() !== 'countywide') {
    granularityTier = 'Ward';
  } else if (rawSubcountyName && rawSubcountyName.toLowerCase() !== 'countywide') {
    granularityTier = 'Sub-County';
  }

  const pillar = mapCountyPillarToEnum(cleanMetaString(row['Pillar'] ?? row['pillar'], 'Economic'));
  const mtefSector = cleanMetaString(row['MTEF_Sector'] ?? row['MTEF Sector'], 'Public Administration & International Relations (PAIR)');
  const mtefSubSector = cleanMetaString(row['MTEF_Sub_Sector'] ?? row['MTEF Sub Sector'], null);
  const outcome = cleanMetaString(row['Outcome'], null);
  const outputName = cleanMetaString(row['Output_Name'] ?? row['Output Name'], null);
  const domain = cleanMetaString(row['Domain'], null);
  const subDomain = cleanMetaString(row['Sub_domain'] ?? row['Sub_Domain'], null);
  const subDomainCode = cleanMetaString(row['Sub_domain_Code'] ?? row['Sub_Domain_Code'], null);
  const dataSource = cleanMetaString(row['Data_Source'] ?? row['Data Source'], options.sourceMcda || 'County Government');
  const linkToSdg = cleanMetaString(row['Link_to_SDG'] ?? row['Link to SDG'], null);

  const rawUnit = cleanMetaString(row['Unit_of_Measure'] ?? row['Unit'], 'Number');
  const { unitRaw, unitCanonical, aggregationRule } = normalizeUnitAndAggregation(rawUnit, name);
  const canonicalSector = resolveCanonicalSector(mtefSector, mtefSubSector, name);

  const baselineYearRaw = sanitizeValue(row['Baseline_Year'] ?? row['Baseline Year']);
  const baselineYear = baselineYearRaw !== null ? Math.round(baselineYearRaw) : null;
  const baselineValue = sanitizeValue(row['Baseline_Value'] ?? row['Baseline Value']);

  const seriesMeta = extractSeriesFromRow(row, 2000, 2050);

  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_|_$/g, '')
    .substring(0, 42);
  const indicatorCode = `${slug || 'cnty_ind'}_${countyCode}_${String(rowIndex + 1).padStart(4, '0')}`;

  return {
    indicator_code: indicatorCode,
    name,
    county_id: countyEntity.id,
    county_code: countyCode,
    county_name_raw: countyNameRaw,
    county_name_canonical: countyNameCanonical,
    subcounty_code: subcountyCode,
    subcounty_name: subcountyName,
    ward_code: wardCode,
    ward_name: wardName,
    granularity_tier: granularityTier,
    pillar,
    canonical_sector: canonicalSector,
    mtef_sector: mtefSector,
    mtef_sub_sector: mtefSubSector,
    outcome,
    output_name: outputName,
    domain,
    sub_domain: subDomain,
    sub_domain_code: subDomainCode,
    unit_raw: unitRaw,
    unit_canonical: unitCanonical,
    aggregation_rule: aggregationRule,
    baseline_year: baselineYear,
    baseline_value: baselineValue,
    series_json: seriesMeta.seriesJson,
    raw_row_json: row,
    observation_count: seriesMeta.observationCount,
    latest_actual_year: seriesMeta.latestActualYear,
    latest_actual_value: seriesMeta.latestActualValue,
    latest_target_year: seriesMeta.latestTargetYear,
    latest_target_value: seriesMeta.latestTargetValue,
    data_source: dataSource,
    link_to_sdg: linkToSdg,
    fair_score: calculateFairScore({ indicator_code: indicatorCode, name, data_source: dataSource, unit_canonical: unitCanonical, canonical_sector: canonicalSector, link_to_sdg: linkToSdg }),
    is_verified: true,
    is_hidden: false,
    ingestion_job_id: options.jobId || null,
  };
}

function isReadableExtractedText(text = '') {
  const sample = String(text || '').trim();
  if (sample.length < 20) return false;
  const nonWs = sample.replace(/\s+/g, '');
  if (!nonWs) return false;
  const alphaNumCount = (nonWs.match(/[A-Za-z0-9\u00C0-\u024F.,;:()'"%\-/]/g) || []).length;
  return alphaNumCount / nonWs.length >= 0.55;
}

function splitTextAtSentenceBoundary(text = '', maxChars = 1150, overlapChars = 160) {
  const clean = String(text || '').replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const paragraphs = clean.split(/\n{2,}/);
  const chunks = [];
  let buffer = '';

  const flushBuffer = () => {
    if (buffer.trim()) {
      chunks.push(buffer.trim());
    }
  };

  for (const para of paragraphs) {
    const trimmedPara = para.trim();
    if (!trimmedPara) continue;

    // Keep cohesive Markdown tables together when <= 1600 chars
    const isTableBlock = trimmedPara.startsWith('|') && trimmedPara.includes('\n|');
    const effectiveLimit = isTableBlock ? 1600 : maxChars;

    if (buffer && buffer.length + trimmedPara.length + 2 > effectiveLimit) {
      flushBuffer();
      const tail = buffer.slice(Math.max(0, buffer.length - overlapChars)).trim();
      buffer = tail && trimmedPara.length < maxChars ? `${tail}\n\n${trimmedPara}` : trimmedPara;
    } else {
      buffer = buffer ? `${buffer}\n\n${trimmedPara}` : trimmedPara;
    }

    while (buffer.length > effectiveLimit) {
      let cutIdx = buffer.lastIndexOf('. ', maxChars);
      if (cutIdx < maxChars * 0.45) cutIdx = buffer.lastIndexOf('\n', maxChars);
      if (cutIdx < maxChars * 0.45) cutIdx = buffer.lastIndexOf(' ', maxChars);
      if (cutIdx < maxChars * 0.35) cutIdx = maxChars;
      const head = buffer.slice(0, cutIdx + 1).trim();
      if (head) chunks.push(head);
      const nextStart = Math.max(cutIdx + 1 - overlapChars, Math.floor(cutIdx * 0.7));
      buffer = buffer.slice(nextStart).trim();
    }
  }
  flushBuffer();
  return chunks;
}

/**
 * Extracts clean, page-aware, section-structured chunks from uploaded KIPPRA
 * guidelines, National/County policy documents, and disseminated publications
 * (.pdf, .docx, .md, .txt) using real pdfjs-dist / mammoth parsers.
 */
export async function extractDocumentChunks(file, fallbackTitle = 'KIPPRA Institutional Document') {
  const { extractStructuredDocumentText } = await import('./documentTextExtractor.js');
  const extracted = await extractStructuredDocumentText(file);

  if (!extracted || !extracted.fullText || !isReadableExtractedText(extracted.fullText)) {
    throw new Error(
      `Could not extract readable text from "${file?.name || 'document'}". If it is a scanned image-only PDF, run OCR before uploading.`
    );
  }

  const sections = [];
  let currentHeading = fallbackTitle;

  for (const pageObj of extracted.pages || []) {
    const pageNum = Number(pageObj.pageNumber || 1);
    const lines = String(pageObj.text || '').split(/\r?\n/);
    let currentBuffer = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) {
        currentBuffer.push('');
        continue;
      }

      const isMarkdownHeading = /^#{1,4}\s+(.+)$/.test(trimmed);
      const isSectionLabel = /^(SECTION\s+[IVX0-9]+|CHAPTER\s+\d+|PART\s+\d+|[A-F]:\s+[A-Z][A-Z\s/&-]{3,}|[ivx]+\.\s+[A-Z].{4,80}|\d+(\.\d+)*\.?\s+[A-Z][A-Za-z0-9\s,&\-:/]{3,90})$/i.test(
        trimmed
      );
      const isAllCapsHeading =
        trimmed.length >= 6 &&
        trimmed.length <= 85 &&
        /^[A-Z0-9\s:&/\-(),]+$/.test(trimmed) &&
        /[A-Z]{3}/.test(trimmed) &&
        !/^\d+(\.\d+)*$/.test(trimmed);

      if (isMarkdownHeading || isSectionLabel || isAllCapsHeading) {
        const flushed = currentBuffer.join('\n').trim();
        if (flushed.length > 0) {
          sections.push({
            section_heading: currentHeading,
            page_number: pageNum,
            text: flushed,
          });
        }
        currentHeading = trimmed.replace(/^#{1,4}\s+/, '').trim().slice(0, 140) || fallbackTitle;
        currentBuffer = [];
      } else {
        currentBuffer.push(line);
      }
    }

    const tail = currentBuffer.join('\n').trim();
    if (tail.length > 0) {
      sections.push({
        section_heading: currentHeading,
        page_number: pageNum,
        text: tail,
      });
    }
  }

  const chunks = [];
  for (const sec of sections) {
    const parts = splitTextAtSentenceBoundary(sec.text, 1150, 160);
    for (const part of parts) {
      if (part.length < 25) continue;
      chunks.push({
        section_heading: sec.section_heading,
        page_number: sec.page_number,
        chunk_text: part,
        token_count: Math.max(1, Math.ceil(part.length / 4)),
      });
    }
  }

  return {
    chunks,
    pageCount: extracted.pageCount || 1,
    totalChars: extracted.fullText.length,
    extractionMethod: extracted.extractionMethod,
  };
}

/**
 * Backwards-compatible wrapper returning chunk array directly.
 */
export async function extractGuidelineChunks(file, fallbackTitle = 'KIPPRA Institutional Guideline') {
  const { chunks } = await extractDocumentChunks(file, fallbackTitle);
  return chunks;
}

/**
 * Generates server-side 384-dim semantic embeddings in batches of 25 via
 * `/api/admin/embedChunks`. Fails gracefully to null vectors in offline/dev modes.
 */
export async function generateChunkEmbeddingsBatch(chunks = [], accessToken = '') {
  const vectors = new Array(chunks.length).fill(null);
  if (!Array.isArray(chunks) || chunks.length === 0 || typeof fetch !== 'function') {
    return vectors;
  }

  const BATCH_SIZE = 25;
  for (let start = 0; start < chunks.length; start += BATCH_SIZE) {
    const slice = chunks.slice(start, start + BATCH_SIZE);
    const texts = slice.map((c) =>
      `${c.section_heading ? `${c.section_heading}: ` : ''}${c.chunk_text || ''}`.slice(0, 1800)
    );
    try {
      const resp = await fetch('/api/admin/embedChunks', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        },
        body: JSON.stringify({ texts }),
      });
      if (!resp.ok) continue;
      const json = await resp.json().catch(() => null);
      if (Array.isArray(json?.embeddings)) {
        json.embeddings.forEach((vec, idx) => {
          if (Array.isArray(vec) && vec.length === 384) {
            vectors[start + idx] = `[${vec.join(',')}]`;
          }
        });
      }
    } catch {
      // Gracefully keep lexical-only chunks if server endpoint is unreachable
    }
  }

  return vectors;
}