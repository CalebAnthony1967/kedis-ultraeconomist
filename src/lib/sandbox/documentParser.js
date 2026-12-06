/**
 * ============================================================================
 * KEDIS Analytical Sandbox — Browser Document & Dataset Parser
 * ============================================================================
 * Parses user-uploaded Word (.docx), PDF (.pdf), Excel (.xlsx/.xls),
 * CSV (.csv), JSON (.json), and Text (.txt/.md) files cleanly in-browser
 * without external API uploads, producing normalized structured payloads
 * for the Sovereign Sandbox Engine.
 * ============================================================================
 */

import * as XLSX from 'xlsx';
import mammoth from 'mammoth';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

if (pdfjsLib?.GlobalWorkerOptions) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorker;
}

const MAX_FILE_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_ROWS_PER_TABLE = 2000;
const MAX_TEXT_CHARS = 120000;

function isNumericValue(val) {
  if (typeof val === 'number') return Number.isFinite(val);
  if (val === null || val === undefined || val === '') return false;
  const cleaned = String(val).replace(/[%,\s]/g, '').replace(/^(KES|USD|KSh)/i, '').trim();
  if (!cleaned) return false;
  return /^[-+]?\d*\.?\d+(?:[eE][-+]?\d+)?$/.test(cleaned);
}

function detectColumns(rows = [], columns = []) {
  const sample = rows.slice(0, 60);
  const numericColumns = columns.filter((col) => {
    const nonEmpty = sample.filter((r) => r[col] !== null && r[col] !== undefined && String(r[col]).trim() !== '');
    if (nonEmpty.length === 0) return false;
    const numericCount = nonEmpty.filter((r) => isNumericValue(r[col])).length;
    return numericCount / nonEmpty.length >= 0.6;
  });

  const geoColumns = columns.filter((col) =>
    /^(county|county_name|region|ward|ward_name|subcounty|sub_county|district|location|geography|country|province|lat|lon|lng|latitude|longitude)$/i.test(
      col.trim()
    )
  );

  return { numericColumns, geoColumns };
}

function parseCSVText(csvText) {
  const rows = [];
  let currentRow = [];
  let currentField = '';
  let inQuotes = false;

  const normalized = String(csvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');

  for (let i = 0; i < normalized.length; i++) {
    const ch = normalized[i];
    const next = normalized[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentField += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      currentRow.push(currentField.trim());
      currentField = '';
    } else if (ch === '\n') {
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell !== '')) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = '';
    } else {
      currentField += ch;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField.trim());
    if (currentRow.some((cell) => cell !== '')) {
      rows.push(currentRow);
    }
  }

  if (rows.length === 0) return { columns: [], rows: [] };

  const rawHeaders = rows[0];
  const columns = rawHeaders.map((h, idx) => (h ? String(h).trim() : `Column_${idx + 1}`));
  const objects = rows.slice(1, MAX_ROWS_PER_TABLE + 1).map((vals) => {
    const obj = {};
    columns.forEach((col, idx) => {
      obj[col] = vals[idx] ?? '';
    });
    return obj;
  });

  return { columns, rows: objects };
}

function extractHtmlTables(html) {
  if (!html || typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const tableEls = Array.from(doc.querySelectorAll('table'));
  const tables = [];

  tableEls.forEach((tbl, tIdx) => {
    const trs = Array.from(tbl.querySelectorAll('tr'));
    if (trs.length < 2) return;
    const matrix = trs.map((tr) =>
      Array.from(tr.querySelectorAll('th, td')).map((cell) => cell.textContent?.trim() || '')
    );
    const columns = matrix[0].map((c, idx) => c || `Col_${idx + 1}`);
    const rows = matrix.slice(1, MAX_ROWS_PER_TABLE + 1).map((vals) => {
      const obj = {};
      columns.forEach((col, idx) => {
        obj[col] = vals[idx] ?? '';
      });
      return obj;
    });
    if (rows.length > 0) {
      tables.push({
        sheetName: `Table_${tIdx + 1}`,
        columns,
        rows,
      });
    }
  });

  return tables;
}

export async function parseSandboxFile(file) {
  if (!file) throw new Error('No file provided.');
  if (file.size > MAX_FILE_BYTES) {
    throw new Error(`"${file.name}" exceeds the 15 MB sandbox limit.`);
  }

  const name = file.name || 'uploaded_file';
  const ext = name.split('.').pop()?.toLowerCase() || '';
  const id = `sbx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  // 1. CSV
  if (ext === 'csv') {
    const raw = await file.text();
    const { columns, rows } = parseCSVText(raw);
    const { numericColumns, geoColumns } = detectColumns(rows, columns);
    return {
      id,
      name,
      type: 'csv',
      size: file.size,
      rowCount: rows.length,
      pageCount: null,
      columns,
      numericColumns,
      geoColumns,
      tables: rows.length > 0 ? [{ sheetName: 'CSV', columns, rows }] : [],
      text: raw.slice(0, MAX_TEXT_CHARS),
    };
  }

  // 2. Excel (.xlsx, .xls)
  if (ext === 'xlsx' || ext === 'xls') {
    const buf = await file.arrayBuffer();
    const workbook = XLSX.read(buf, { type: 'array' });
    const tables = [];
    const textParts = [];

    for (const sheetName of workbook.SheetNames.slice(0, 5)) {
      const sheet = workbook.Sheets[sheetName];
      const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' }).slice(0, MAX_ROWS_PER_TABLE);
      if (rows.length > 0) {
        const columns = Object.keys(rows[0]);
        tables.push({ sheetName, columns, rows });
      }
      const csvSnippet = XLSX.utils.sheet_to_csv(sheet).slice(0, 12000);
      if (csvSnippet) textParts.push(`[Sheet: ${sheetName}]\n${csvSnippet}`);
    }

    const primaryRows = tables[0]?.rows || [];
    const primaryCols = tables[0]?.columns || [];
    const { numericColumns, geoColumns } = detectColumns(primaryRows, primaryCols);

    return {
      id,
      name,
      type: ext,
      size: file.size,
      rowCount: primaryRows.length,
      pageCount: workbook.SheetNames.length,
      columns: primaryCols,
      numericColumns,
      geoColumns,
      tables,
      text: textParts.join('\n\n').slice(0, MAX_TEXT_CHARS),
    };
  }

  // 3. Word (.docx)
  if (ext === 'docx') {
    const buf = await file.arrayBuffer();
    const [textRes, htmlRes] = await Promise.all([
      mammoth.extractRawText({ arrayBuffer: buf }),
      mammoth.convertToHtml({ arrayBuffer: buf }).catch(() => ({ value: '' })),
    ]);
    const text = (textRes?.value || '').trim().slice(0, MAX_TEXT_CHARS);
    const tables = extractHtmlTables(htmlRes?.value || '');
    const primaryRows = tables[0]?.rows || [];
    const primaryCols = tables[0]?.columns || [];
    const { numericColumns, geoColumns } = detectColumns(primaryRows, primaryCols);

    return {
      id,
      name,
      type: 'docx',
      size: file.size,
      rowCount: primaryRows.length,
      pageCount: null,
      columns: primaryCols,
      numericColumns,
      geoColumns,
      tables,
      text,
    };
  }

  // 4. PDF (.pdf)
  if (ext === 'pdf') {
    const buf = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(buf) });
    const pdf = await loadingTask.promise;
    const totalPages = pdf.numPages || 0;
    const pagesToRead = Math.min(totalPages, 80);
    const pageTexts = [];

    for (let p = 1; p <= pagesToRead; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const strings = (content.items || []).map((item) => item.str || '').filter(Boolean);
      if (strings.length > 0) {
        pageTexts.push(`[Page ${p}]\n${strings.join(' ')}`);
      }
      if (pageTexts.join('\n\n').length >= MAX_TEXT_CHARS) break;
    }

    return {
      id,
      name,
      type: 'pdf',
      size: file.size,
      rowCount: 0,
      pageCount: totalPages,
      columns: [],
      numericColumns: [],
      geoColumns: [],
      tables: [],
      text: pageTexts.join('\n\n').slice(0, MAX_TEXT_CHARS),
    };
  }

  // 5. JSON
  if (ext === 'json') {
    const raw = await file.text();
    let tables = [];
    let columns = [];
    let numericColumns = [];
    let geoColumns = [];
    let rowCount = 0;

    try {
      const parsed = JSON.parse(raw);
      const arr = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.data)
        ? parsed.data
        : Array.isArray(parsed?.rows)
        ? parsed.rows
        : null;
      if (arr && arr.length > 0 && typeof arr[0] === 'object') {
        const rows = arr.slice(0, MAX_ROWS_PER_TABLE);
        columns = Object.keys(rows[0]);
        rowCount = rows.length;
        ({ numericColumns, geoColumns } = detectColumns(rows, columns));
        tables = [{ sheetName: 'JSON', columns, rows }];
      }
    } catch {
      // treat as plain text if malformed JSON
    }

    return {
      id,
      name,
      type: 'json',
      size: file.size,
      rowCount,
      pageCount: null,
      columns,
      numericColumns,
      geoColumns,
      tables,
      text: raw.slice(0, MAX_TEXT_CHARS),
    };
  }

  // 6. Plain Text / Markdown (.txt, .md, .log)
  if (ext === 'txt' || ext === 'md' || ext === 'tsv') {
    const raw = await file.text();
    return {
      id,
      name,
      type: ext,
      size: file.size,
      rowCount: 0,
      pageCount: null,
      columns: [],
      numericColumns: [],
      geoColumns: [],
      tables: [],
      text: raw.slice(0, MAX_TEXT_CHARS),
    };
  }

  throw new Error(
    `Unsupported file format ".${ext}". Please upload Word (.docx), PDF (.pdf), Excel (.xlsx/.xls), CSV (.csv), JSON (.json), or Text (.txt/.md).`
  );
}

export default { parseSandboxFile };
