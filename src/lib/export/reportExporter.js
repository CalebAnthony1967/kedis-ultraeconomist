/**
 * ============================================================================
 * KEDIS Sovereign Export Suite — Multi-Format Artifact & KIPPRA Document Generator
 * ============================================================================
 * Enforces:
 *   1. Universal 3-tier Institutional Brand Header on ALL PDF & Word exports:
 *      - Official KIPPRA Logo image (embedded synchronously via Base64)
 *      - The KENYA INSTITUTE for PUBLIC POLICY RESEARCH and ANALYSIS
 *      - Dynamic Document Title / Topic (strictly <= 12 words for Briefs)
 *   2. Exact KIPPRA Policy Brief Template layout (Handbook pp. 21-22 + PDF Template):
 *      - Green masthead banner (Logo box, "Policy Brief", No., Date, "Thinking Policy Together" pill)
 *      - Rounded green Title banner + Byline & Approval notice
 *      - Pale-green bordered `POLICY MESSAGE` box (3-4 vector-bulleted points)
 *      - Two-column editorial layout (Introduction + Table/Chart + Why address | Key Findings)
 *      - `"The analysis"` pale-green methodology callout box
 *      - Conclusion / Policy Recommendations & Implications + References
 *      - Twin bottom institutional boxes ("About KIPPRA Policy Briefs" | "For More Information Contact")
 *      - Running footer with green page number badge
 *   3. Bulletproof WinAnsi PDF sanitization:
 *      - Strips all Markdown (`**`, `*`, `__`, `_`, backticks), inline LaTeX, and HTML entities
 *      - Normalizes Unicode > 255 (narrow no-break spaces `\u202f`, en-dashes, math symbols)
 *        into pure ASCII/WinAnsi so jsPDF NEVER enters UTF-16BE garbled mode
 *   4. Decoupled synthesis guard & explicit user-controlled downloads only.
 * ============================================================================
 */

import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import * as XLSX from 'xlsx';
import {
  Document,
  Packer,
  Paragraph,
  HeadingLevel,
  Table,
  TableRow,
  TableCell,
  TextRun,
  WidthType,
  BorderStyle,
  ImageRun,
  AlignmentType,
} from 'docx';
import {
  KIPPRA_INSTITUTIONAL_FULL_NAME,
  KIPPRA_CONTACT_DETAILS,
  POLICY_BRIEF_ABOUT_TEXT,
  enforceTitleWordLimit,
} from '../../../shared/sovereign/documentSpecs.js';
import { KIPPRA_LOGO_BASE64, KIPPRA_LOGO_RAW_BASE64 } from './kippraLogoBase64.js';
import {
  buildTemplateCompliantPolicyBrief,
  parseStructuredPolicyBrief,
  stripTemplateLeakage,
  extractBriefChartData,
  formatExactTimestamp,
} from '../../../shared/sovereign/policyBriefBuilder.js';

function sanitizeFileSlug(title = 'kedis-report') {
  return (
    String(title || 'kedis-report')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 48) || 'kedis-report'
  );
}

function triggerBlobDownload(blob, filename) {
  if (typeof document === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Strips all Markdown syntax, LaTeX delimiters, HTML entities, and non-WinAnsi Unicode
 * characters (> 0xFF) so jsPDF built-in fonts NEVER switch to UTF-16BE and NEVER render
 * slashes, null bytes, or broken glyphs.
 */
export function cleanTextForPdf(str = '') {
  let out = String(str || '');

  // Strip code fences & markdown links/images
  out = out
    .replace(/```[\s\S]*?```/g, '')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');

  // Strip inline LaTeX markers cleanly while preserving numbers/operators
  out = out
    .replace(/\$\$([\s\S]*?)\$\$/g, '$1')
    .replace(/\$([^$]{1,120})\$/g, '$1')
    .replace(/\\text\{([^}]*)\}/g, '$1')
    .replace(/\\frac\{([^}]*)\}\{([^}]*)\}/g, '$1/$2')
    .replace(/\\approx/g, '~')
    .replace(/\\times/g, 'x')
    .replace(/\\pm/g, '+/-')
    .replace(/\\leq?/g, '<=')
    .replace(/\\geq?/g, '>=')
    .replace(/\\neq?/g, '!=')
    .replace(/\\%/g, '%');

  // Strip Markdown bold/italic/underline/code (including unpaired markers)
  out = out
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|[.,;:!?)]|$)/g, '$1$2')
    .replace(/(^|\s)_([^_\n]+)_(?=\s|[.,;:!?)]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/(^|\s)\*(?=\s|$)/g, '$1')
    .replace(/\\([*_[\]()#+\-.!])/g, '$1');

  // Decode HTML entities
  out = out
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');

  // Normalize all non-WinAnsi / special Unicode characters strictly into clean WinAnsi / ASCII
  out = out
    .replace(/[\u202F\u00A0\u2002-\u200A\u205F\u3000]/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/[\u2022\u25CF\u25E6\u25AA]/g, '-')
    .replace(/\u2248/g, '~')
    .replace(/\u2264/g, '<=')
    .replace(/\u2265/g, '>=')
    .replace(/\u2260/g, '!=')
    .replace(/\u00B1/g, '+/-')
    .replace(/\u00D7/g, 'x')
    .replace(/\u00F7/g, '/')
    .replace(/[\u2192\u21D2]/g, '->')
    .replace(/\u2026/g, '...')
    .replace(/\u00B7/g, '|')
    // Final safety belt: eliminate any character outside safe printable ASCII + WinAnsi Latin-1
    .replace(/[^\x09\x0A\x0D\x20-\x7E\xA0-\xFF]/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .trim();

  return out;
}

function parseMarkdownBlocks(md = '') {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Markdown Table
    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|/.test(lines[i + 1].trim())) {
      const parseRow = (rowLine) =>
        rowLine
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => cleanTextForPdf(c.trim()));

      const headers = parseRow(trimmed);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        bodyRows.push(parseRow(lines[i]));
        i++;
      }
      blocks.push({ type: 'table', headers, rows: bodyRows });
      continue;
    }

    // Blockquote / Callout box
    if (trimmed.startsWith('>')) {
      const quoteLines = [];
      while (
        i < lines.length &&
        (lines[i].trim().startsWith('>') ||
          (lines[i].trim() !== '' && quoteLines.length > 0 && !lines[i].trim().startsWith('#') && !lines[i].trim().startsWith('|')))
      ) {
        quoteLines.push(lines[i].trim().replace(/^>\s?/, ''));
        i++;
      }
      const rawQuoteText = quoteLines.join('\n');
      const isPolicyMessage = /POLICY MESSAGE/i.test(rawQuoteText);
      const isTheAnalysis = /The analysis|The researchers/i.test(rawQuoteText);

      blocks.push({
        type: 'callout',
        title: isPolicyMessage ? 'POLICY MESSAGE' : isTheAnalysis ? 'The analysis' : 'Policy Highlight',
        style: isPolicyMessage ? 'policy_message' : isTheAnalysis ? 'the_analysis' : 'general',
        rawText: rawQuoteText,
        lines: quoteLines.map((l) => cleanTextForPdf(l)).filter(Boolean),
      });
      continue;
    }

    // Heading
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: cleanTextForPdf(headingMatch[2]),
      });
      i++;
      continue;
    }

    // List item
    if (/^([-*\u2022]|\d+\.)\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^([-*\u2022]|\d+\.)\s+/.test(lines[i].trim())) {
        items.push(cleanTextForPdf(lines[i].trim().replace(/^([-*\u2022]|\d+\.)\s+/, '')));
        i++;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // Horizontal Rule
    if (/^---+$/.test(trimmed)) {
      blocks.push({ type: 'divider' });
      i++;
      continue;
    }

    // Regular Paragraph
    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('|') &&
      !lines[i].trim().startsWith('>') &&
      !/^([-*\u2022]|\d+\.)\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: cleanTextForPdf(paraLines.join(' ')) });
    }
  }

  return blocks;
}

function normalizeRowsForExport(rows = [], blocks = []) {
  if (Array.isArray(rows) && rows.length > 0) {
    return rows.map((r) => {
      if (r && typeof r === 'object' && ('indicator' in r || 'name' in r)) {
        return {
          SPI: cleanTextForPdf(r.spi || r.sample_spi || ''),
          Indicator: cleanTextForPdf(r.name || r.indicator || ''),
          Geography: cleanTextForPdf(r.county_name || r.geography || 'Kenya'),
          Year: r.year ?? r.latest_year ?? '',
          Value: r.numericValue ?? r.value ?? '',
          Unit: cleanTextForPdf(r.unit || ''),
        };
      }
      return r;
    });
  }

  const firstTable = blocks.find((b) => b.type === 'table');
  if (firstTable && firstTable.rows.length > 0) {
    return firstTable.rows.map((cells) => {
      const obj = {};
      firstTable.headers.forEach((h, idx) => {
        obj[cleanTextForPdf(h || `Col_${idx + 1}`)] = cleanTextForPdf(cells[idx] ?? '');
      });
      return obj;
    });
  }

  return [];
}

function buildDocxParagraphsWithBold(text = '') {
  const parts = String(text || '').split(/(\*\*.*?\*\*)/g);
  return parts
    .filter(Boolean)
    .map((part) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return new TextRun({ text: cleanTextForPdf(part.slice(2, -2)), bold: true });
      }
      return new TextRun({ text: cleanTextForPdf(part) });
    });
}

function buildDocxTable(headers = [], rows = []) {
  const borderStyle = { style: BorderStyle.SINGLE, size: 1, color: 'CBD5E1' };
  const borders = { top: borderStyle, bottom: borderStyle, left: borderStyle, right: borderStyle };

  const headerRow = new TableRow({
    tableHeader: true,
    children: headers.map(
      (h) =>
        new TableCell({
          borders,
          shading: { fill: '006837' },
          children: [
            new Paragraph({
              children: [new TextRun({ text: cleanTextForPdf(String(h || '')), bold: true, color: 'FFFFFF', size: 18 })],
            }),
          ],
        })
    ),
  });

  const bodyRows = rows.map(
    (r, idx) =>
      new TableRow({
        children: headers.map((_, cIdx) => {
          const val = Array.isArray(r) ? r[cIdx] : r[headers[cIdx]];
          return new TableCell({
            borders,
            shading: idx % 2 === 1 ? { fill: 'F8FAFC' } : undefined,
            children: [
              new Paragraph({
                children: [new TextRun({ text: cleanTextForPdf(String(val ?? '')), size: 18 })],
              }),
            ],
          });
        }),
      })
  );

  return new Table({
    width: { size: 100, type: WidthType.PERCENTAGE },
    rows: [headerRow, ...bodyRows],
  });
}

/**
 * Draws a crisp green or dark vector bullet dot and avoids passing Unicode bullets to jsPDF
 */
function drawBulletText(doc, text, x, y, width, lineH, fontSize, bulletColor = [0, 104, 55]) {
  const clean = cleanTextForPdf(text);
  const indent = 9;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(fontSize);
  const wrapped = doc.splitTextToSize(clean, Math.max(40, width - indent));
  doc.setFillColor(bulletColor[0], bulletColor[1], bulletColor[2]);
  doc.circle(x + 2.5, y - fontSize * 0.3, 1.5, 'F');
  doc.setTextColor(30, 41, 59);
  for (let idx = 0; idx < wrapped.length; idx++) {
    doc.text(wrapped[idx], x + indent, y);
    y += lineH;
  }
  return y;
}

/**
 * Draws a crisp footer matching KIPPRA Policy Brief Example (odd pages right badge, even pages left badge)
 */
function renderPolicyBriefFooter(doc, pageNumber, briefNumber) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 30;
  const lineY = pageHeight - 30;

  doc.setDrawColor(0, 104, 55);
  doc.setLineWidth(0.75);
  doc.line(margin, lineY, pageWidth - margin, lineY);

  const isEven = pageNumber % 2 === 0;
  const badgeX = isEven ? margin : pageWidth - margin - 14;

  // Page number badge
  doc.setFillColor(0, 104, 55);
  doc.roundedRect(badgeX, lineY + 4, 14, 14, 2, 2, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(String(pageNumber), badgeX + 7, lineY + 13.5, { align: 'center' });

  doc.setTextColor(139, 30, 30);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.8);
  const footerText = cleanTextForPdf(`KIPPRA Policy Brief No. ${briefNumber}  |  Content subject to approval`);
  if (isEven) {
    doc.text(footerText, pageWidth - margin, lineY + 13, { align: 'right' });
  } else {
    doc.text(footerText, margin, lineY + 13);
  }
}

function paintPolicyBriefPaperBackground(doc) {
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  // Soft sage outer margin band matching Policy_Brief_Example
  doc.setFillColor(220, 226, 217);
  doc.rect(0, 0, pageWidth, pageHeight, 'F');
  // Warm archival parchment inner sheet (#F5F1E8 = 245, 241, 232)
  doc.setFillColor(245, 241, 232);
  doc.rect(16, 0, pageWidth - 32, pageHeight, 'F');
}

function formatAxisCompact(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return '0';
  if (Math.abs(n) >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (Math.abs(n) >= 1000) return `${(n / 1000).toFixed(1)}k`;
  if (Number.isInteger(n)) return String(n);
  return n.toFixed(1);
}

/**
 * Draws a crisp single-column vector chart (~colWidth x 92pt) directly inside PDF Column 1
 * Zero external canvas dependency, bounded strictly inside the column.
 */
function drawInlineBriefChartPdf(doc, x, y, width, height = 92, chartData = null) {
  if (!chartData) return y;

  // Card surface
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(198, 214, 202);
  doc.setLineWidth(0.6);
  doc.roundedRect(x, y, width, height, 3, 3, 'FD');

  // Mini green top accent strip
  doc.setFillColor(0, 104, 55);
  doc.rect(x, y, width, 15, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.0);
  const titleStr = cleanTextForPdf(chartData.title || 'Verified Empirical Summary').slice(0, 52);
  doc.text(titleStr, x + 6, y + 10.2);

  if (chartData.unit) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(6.5);
    doc.text(cleanTextForPdf(chartData.unit).slice(0, 18), x + width - 6, y + 10.2, { align: 'right' });
  }

  const plotX = x + 30;
  const plotY = y + 22;
  const plotW = width - 40;
  const plotH = height - 40;

  if (chartData.chartType === 'line' && Array.isArray(chartData.series) && chartData.series.length > 0) {
    const allPts = chartData.series.flatMap((s) => s.points || []);
    const vals = allPts.map((p) => Number(p.value)).filter(Number.isFinite);
    if (vals.length === 0) return y + height + 4;

    let vMin = Math.min(...vals);
    let vMax = Math.max(...vals);
    if (vMin === vMax) {
      vMin = vMin === 0 ? 0 : vMin * 0.9;
      vMax = vMax === 0 ? 1 : vMax * 1.1;
    } else {
      const pad = (vMax - vMin) * 0.12;
      vMin = Math.max(0, vMin - pad);
      vMax = vMax + pad;
    }

    // Horizontal gridlines & Y labels
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.2);
    for (let g = 0; g <= 2; g++) {
      const frac = g / 2;
      const gy = plotY + plotH - frac * plotH;
      const gVal = vMin + frac * (vMax - vMin);
      doc.setDrawColor(226, 232, 240);
      doc.setLineWidth(0.4);
      doc.line(plotX, gy, plotX + plotW, gy);
      doc.setTextColor(100, 116, 139);
      doc.text(formatAxisCompact(gVal), plotX - 3, gy + 2, { align: 'right' });
    }

    // Axes
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.5);
    doc.line(plotX, plotY, plotX, plotY + plotH);
    doc.line(plotX, plotY + plotH, plotX + plotW, plotY + plotH);

    // X-axis tick labels from series[0]
    const basePts = chartData.series[0].points || [];
    const stepCount = basePts.length;
    const labelStep = stepCount > 6 ? 2 : 1;
    doc.setFontSize(6.2);
    doc.setTextColor(71, 85, 105);
    basePts.forEach((pt, idx) => {
      if (idx % labelStep === 0 || idx === stepCount - 1) {
        const px = stepCount > 1 ? plotX + (idx / (stepCount - 1)) * plotW : plotX + plotW / 2;
        doc.text(cleanTextForPdf(String(pt.label)), px, plotY + plotH + 8.5, { align: 'center' });
      }
    });

    // Plot polylines & markers
    const palette = [
      [0, 104, 55],   // KIPPRA Green
      [154, 52, 18],  // Warm Rust
    ];
    chartData.series.slice(0, 2).forEach((ser, sIdx) => {
      const pts = ser.points || [];
      if (pts.length === 0) return;
      const col = palette[sIdx % palette.length];
      doc.setDrawColor(col[0], col[1], col[2]);
      doc.setLineWidth(1.2);
      const coords = pts.map((pt, idx) => {
        const px = pts.length > 1 ? plotX + (idx / (pts.length - 1)) * plotW : plotX + plotW / 2;
        const py = plotY + plotH - ((Number(pt.value) - vMin) / (vMax - vMin || 1)) * plotH;
        return { px, py };
      });
      for (let k = 0; k < coords.length - 1; k++) {
        doc.line(coords[k].px, coords[k].py, coords[k + 1].px, coords[k + 1].py);
      }
      doc.setFillColor(col[0], col[1], col[2]);
      for (const c of coords) {
        doc.circle(c.px, c.py, 1.7, 'F');
      }
    });

    // Compact legend if 2 series
    if (chartData.series.length > 1) {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(5.8);
      let legX = plotX;
      const legY = y + height - 3.5;
      chartData.series.slice(0, 2).forEach((ser, sIdx) => {
        const col = palette[sIdx % palette.length];
        doc.setFillColor(col[0], col[1], col[2]);
        doc.rect(legX, legY - 3.5, 6, 3, 'F');
        doc.setTextColor(51, 65, 85);
        const sLabel = cleanTextForPdf(ser.name || `Series ${sIdx + 1}`).slice(0, 22);
        doc.text(sLabel, legX + 8, legY - 0.5);
        legX += 110;
      });
    }
  } else if (Array.isArray(chartData.bars) && chartData.bars.length > 0) {
    const bars = chartData.bars.slice(0, 5);
    const maxVal = Math.max(...bars.map((b) => Math.abs(Number(b.value) || 0)), 1);
    const barLeft = x + 78;
    const barAreaW = width - 112;
    const rowStep = (height - 24) / Math.max(bars.length, 1);
    const barH = Math.min(9.5, rowStep - 3);

    bars.forEach((b, idx) => {
      const by = y + 20 + idx * rowStep;
      const val = Number(b.value) || 0;
      const fillW = Math.max(3, (Math.abs(val) / maxVal) * barAreaW);

      doc.setFont('helvetica', 'normal');
      doc.setFontSize(6.2);
      doc.setTextColor(30, 41, 59);
      doc.text(cleanTextForPdf(String(b.label)).slice(0, 18), x + 6, by + barH * 0.72);

      doc.setFillColor(idx % 2 === 0 ? 0 : 46, idx % 2 === 0 ? 104 : 125, idx % 2 === 0 ? 55 : 50);
      doc.roundedRect(barLeft, by, fillW, barH, 1.5, 1.5, 'F');

      doc.setFont('helvetica', 'bold');
      doc.setFontSize(6.2);
      doc.setTextColor(20, 83, 45);
      doc.text(formatAxisCompact(val), barLeft + fillW + 3, by + barH * 0.72);
    });
  }

  return y + height + 5;
}

/**
 * Generates an offscreen PNG image buffer of the Policy Brief chart for Word (.docx) embedding
 */
function buildBriefChartPngForDocx(chartData = null) {
  if (!chartData || typeof document === 'undefined') return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 560;
    canvas.height = 220;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;

    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = '#C6D6CA';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, canvas.width - 2, canvas.height - 2);

    ctx.fillStyle = '#006837';
    ctx.fillRect(0, 0, canvas.width, 32);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = 'bold 13px sans-serif';
    ctx.fillText(cleanTextForPdf(chartData.title || 'Empirical Summary').slice(0, 56), 12, 21);

    const plotX = 56;
    const plotY = 48;
    const plotW = canvas.width - 80;
    const plotH = 132;

    if (chartData.chartType === 'line' && chartData.series?.length > 0) {
      const vals = chartData.series.flatMap((s) => s.points || []).map((p) => Number(p.value)).filter(Number.isFinite);
      let vMin = Math.min(...vals);
      let vMax = Math.max(...vals);
      if (vMin === vMax) {
        vMin = vMin === 0 ? 0 : vMin * 0.9;
        vMax = vMax === 0 ? 1 : vMax * 1.1;
      } else {
        const pad = (vMax - vMin) * 0.12;
        vMin = Math.max(0, vMin - pad);
        vMax += pad;
      }

      ctx.font = '11px sans-serif';
      for (let g = 0; g <= 2; g++) {
        const frac = g / 2;
        const gy = plotY + plotH - frac * plotH;
        ctx.strokeStyle = '#E2E8F0';
        ctx.beginPath();
        ctx.moveTo(plotX, gy);
        ctx.lineTo(plotX + plotW, gy);
        ctx.stroke();
        ctx.fillStyle = '#64748B';
        ctx.fillText(formatAxisCompact(vMin + frac * (vMax - vMin)), 8, gy + 4);
      }

      const basePts = chartData.series[0].points || [];
      basePts.forEach((pt, idx) => {
        if (basePts.length <= 6 || idx % 2 === 0 || idx === basePts.length - 1) {
          const px = basePts.length > 1 ? plotX + (idx / (basePts.length - 1)) * plotW : plotX + plotW / 2;
          ctx.fillStyle = '#475569';
          ctx.fillText(String(pt.label), px - 12, plotY + plotH + 16);
        }
      });

      const colors = ['#006837', '#9A3412'];
      chartData.series.slice(0, 2).forEach((ser, sIdx) => {
        const pts = ser.points || [];
        ctx.strokeStyle = colors[sIdx % colors.length];
        ctx.fillStyle = colors[sIdx % colors.length];
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        pts.forEach((pt, idx) => {
          const px = pts.length > 1 ? plotX + (idx / (pts.length - 1)) * plotW : plotX + plotW / 2;
          const py = plotY + plotH - ((Number(pt.value) - vMin) / (vMax - vMin || 1)) * plotH;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.stroke();
        pts.forEach((pt, idx) => {
          const px = pts.length > 1 ? plotX + (idx / (pts.length - 1)) * plotW : plotX + plotW / 2;
          const py = plotY + plotH - ((Number(pt.value) - vMin) / (vMax - vMin || 1)) * plotH;
          ctx.beginPath();
          ctx.arc(px, py, 3.5, 0, Math.PI * 2);
          ctx.fill();
        });
      });
    } else if (chartData.bars?.length > 0) {
      const bars = chartData.bars.slice(0, 5);
      const maxVal = Math.max(...bars.map((b) => Math.abs(Number(b.value) || 0)), 1);
      const rowH = 150 / bars.length;
      bars.forEach((b, idx) => {
        const by = 46 + idx * rowH;
        const val = Number(b.value) || 0;
        const w = Math.max(6, (Math.abs(val) / maxVal) * 290);
        ctx.fillStyle = '#1E293B';
        ctx.font = '12px sans-serif';
        ctx.fillText(cleanTextForPdf(String(b.label)).slice(0, 18), 12, by + 14);
        ctx.fillStyle = idx % 2 === 0 ? '#006837' : '#2E7D32';
        ctx.fillRect(156, by + 2, w, Math.min(18, rowH - 6));
        ctx.fillStyle = '#14532D';
        ctx.font = 'bold 12px sans-serif';
        ctx.fillText(formatAxisCompact(val), 164 + w, by + 14);
      });
    }

    const dataUrl = canvas.toDataURL('image/png');
    const base64 = dataUrl.split(',')[1];
    if (!base64) return null;
    const binStr = atob(base64);
    const bytes = new Uint8Array(binStr.length);
    for (let i = 0; i < binStr.length; i++) {
      bytes[i] = binStr.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

/**
 * Exact Two-Pane Editorial Policy Brief PDF Renderer
 * Tailored after Policy_Brief_Example.pdf + KIPPRA Template POLICY MESSAGE box.
 * Zero raw tables; compact single-column inline vector chart in Column 1; sequential footers.
 */
async function renderPolicyBriefPdf({
  title = '',
  content = '',
  rows = [],
  citations = [],
  probabilityScore = null,
  generatedAt = null,
}) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: 'portrait' });
  const pageWidth = doc.internal.pageSize.getWidth(); // 595.28
  const pageHeight = doc.internal.pageSize.getHeight(); // 841.89
  const margin = 30;
  const maxWidth = pageWidth - margin * 2; // 535.28
  const colGap = 16;
  const colWidth = (maxWidth - colGap) / 2; // ~259.64
  const leftColX = margin;
  const rightColX = margin + colWidth + colGap;
  const bottomSafeY = pageHeight - 42;

  const parsed = parseStructuredPolicyBrief(content, title, { generatedAt });
  const briefTitle = enforceTitleWordLimit(cleanTextForPdf(parsed.title || title || 'KIPPRA Policy Brief'), 12).toUpperCase();
  const briefNo = cleanTextForPdf(parsed.briefNumber);
  const timestampStr = cleanTextForPdf(parsed.timestampStr || formatExactTimestamp(generatedAt || new Date()));
  const byline = 'Generated by KEDIS Alpha Economist Agent';
  const chartData = extractBriefChartData(rows, content, briefTitle);

  // Paint warm archival parchment background on Page 1
  paintPolicyBriefPaperBackground(doc);

  // =========================================================================
  // PAGE 1 EDGE-TO-EDGE MASTHEAD BANNER (matches Policy_Brief_Example)
  // =========================================================================
  doc.setFillColor(0, 104, 55); // KIPPRA Forest Green #006837
  doc.rect(0, 0, pageWidth, 76, 'F');
  // Subtle geometric overlay wave accent
  doc.setFillColor(12, 118, 66);
  doc.rect(0, 0, pageWidth * 0.42, 76, 'F');

  // White logo card on top-left
  doc.setFillColor(255, 255, 255);
  doc.roundedRect(margin, 8, 134, 45, 2, 2, 'F');
  try {
    if (KIPPRA_LOGO_BASE64) {
      doc.addImage(KIPPRA_LOGO_BASE64, 'PNG', margin + 28, 10, 78, 41);
    }
  } catch {
    // Non-canvas fallback
  }

  // Right-side "Policy Brief" + "No. ..."
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(23);
  doc.text('Policy Brief', pageWidth - margin, 34, { align: 'right' });

  doc.setFont('helvetica', 'bolditalic');
  doc.setFontSize(10);
  doc.text(cleanTextForPdf(`No. ${briefNo}`), pageWidth - margin, 49, { align: 'right' });

  // Slogan Pill Bar "Thinking Policy Together"
  doc.setFillColor(242, 226, 210);
  doc.roundedRect(margin + 24, 57, maxWidth - 48, 14, 5, 5, 'F');
  doc.setTextColor(139, 30, 30);
  doc.setFont('helvetica', 'bolditalic');
  doc.setFontSize(8.5);
  doc.text('Thinking Policy Together', pageWidth / 2, 67, { align: 'center' });

  let y = 86;

  // Institutional Full Name
  doc.setTextColor(0, 104, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  doc.text(cleanTextForPdf(KIPPRA_INSTITUTIONAL_FULL_NAME.toUpperCase()), pageWidth / 2, y, { align: 'center' });
  y += 6;

  // Dynamic Title Banner (Rounded Green Card)
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  const titleLines = doc.splitTextToSize(briefTitle, maxWidth - 36);
  const titleBoxH = Math.max(28, titleLines.length * 14 + 12);
  doc.setFillColor(0, 127, 63);
  doc.roundedRect(margin + 6, y, maxWidth - 12, titleBoxH, 5, 5, 'F');
  doc.setTextColor(255, 255, 255);
  let tY = y + 16;
  for (const tLine of titleLines) {
    doc.text(tLine, pageWidth / 2, tY, { align: 'center' });
    tY += 14;
  }
  y += titleBoxH + 10;

  // Exact Attribution & Exact Timestamp
  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.3);
  doc.text(byline, pageWidth / 2, y, { align: 'center' });
  y += 10;

  doc.setTextColor(124, 45, 18);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.6);
  const metaLine = probabilityScore !== null && probabilityScore !== undefined
    ? `Date & Time: ${timestampStr}  |  Content subject to approval.  |  Target Probability: ${probabilityScore}%`
    : `Date & Time: ${timestampStr}  |  Content subject to approval.`;
  doc.text(cleanTextForPdf(metaLine), pageWidth / 2, y, { align: 'center' });
  y += 10;

  // =========================================================================
  // COMPACT POLICY MESSAGE BOX (Full width bordered box)
  // =========================================================================
  const pmBullets = parsed.policyMessageBullets.length > 0
    ? parsed.policyMessageBullets.slice(0, 4)
    : ['Core Policy Issue: Grounded empirical synthesis compiled for Kenyan public policy decision-making.'];

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  let pmInnerHeight = 16;
  const wrappedBullets = pmBullets.map((b) => {
    const lines = doc.splitTextToSize(cleanTextForPdf(b), maxWidth - 28);
    pmInnerHeight += lines.length * 9.6 + 2.2;
    return lines;
  });
  pmInnerHeight += 4;

  doc.setFillColor(237, 247, 240); // #EDF7F0 pale green
  doc.setDrawColor(0, 104, 55);
  doc.setLineWidth(0.8);
  doc.rect(margin, y, maxWidth, pmInnerHeight, 'FD');

  doc.setFillColor(0, 104, 55);
  doc.rect(margin, y, 3, pmInnerHeight, 'F');

  doc.setTextColor(0, 104, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.8);
  doc.text('POLICY MESSAGE', margin + 10, y + 12);

  let pmY = y + 22.5;
  for (const lines of wrappedBullets) {
    doc.setFillColor(0, 104, 55);
    doc.circle(margin + 13, pmY - 2.3, 1.4, 'F');
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.8);
    doc.setTextColor(30, 41, 59);
    for (const l of lines) {
      doc.text(l, margin + 20, pmY);
      pmY += 9.6;
    }
    pmY += 2.2;
  }

  y += pmInnerHeight + 10;

  // =========================================================================
  // TWO-COLUMN NARRATIVE PROSE ENGINE (ZERO RAW MULTI-PAGE TABLES)
  // =========================================================================
  let activeCol = 0; // 0 = left, 1 = right
  const page1BodyStartY = y;
  const pageNBodyStartY = 30;
  let colY = [page1BodyStartY, page1BodyStartY];
  let chartRenderedInBrief = false;

  const getColX = () => (activeCol === 0 ? leftColX : rightColX);

  const switchColumnOrPage = (neededHeight = 20) => {
    if (colY[activeCol] + neededHeight <= bottomSafeY) return;
    if (activeCol === 0) {
      activeCol = 1;
      if (colY[activeCol] + neededHeight <= bottomSafeY) return;
    }
    doc.addPage();
    paintPolicyBriefPaperBackground(doc);
    activeCol = 0;
    colY = [pageNBodyStartY, pageNBodyStartY];
  };

  const renderInlineChartWithCaption = (captionText = '') => {
    if (!chartData || chartRenderedInBrief) return;
    chartRenderedInBrief = true;
    const chartH = 92;
    switchColumnOrPage(chartH + 18);
    colY[activeCol] = drawInlineBriefChartPdf(doc, getColX(), colY[activeCol], colWidth, chartH, chartData);
    if (captionText) {
      doc.setFont('helvetica', 'italic');
      doc.setFontSize(7.2);
      doc.setTextColor(71, 85, 105);
      const wrappedCap = doc.splitTextToSize(cleanTextForPdf(captionText), colWidth);
      for (const wc of wrappedCap) {
        switchColumnOrPage(9.5);
        doc.text(wc, getColX(), colY[activeCol]);
        colY[activeCol] += 9.5;
      }
      colY[activeCol] += 3;
    }
  };

  const renderBlocksIntoActiveFlow = (blocks = [], { forceNextColumnAtEnd = false } = {}) => {
    const bodyFont = 8.0;
    const lineH = 10.1;

    for (const block of blocks) {
      // Skip sprawling raw markdown tables in 2-pane editorial Policy Briefs
      if (block.type === 'table') {
        continue;
      }

      if (block.type === 'heading') {
        const isMajor = block.level <= 2;
        const fSize = isMajor ? 9.4 : 8.3;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(fSize);
        const wrapped = doc.splitTextToSize(block.text, colWidth);
        const needed = wrapped.length * (lineH + 0.8) + 8;
        switchColumnOrPage(needed);
        colY[activeCol] += isMajor ? 4 : 2;
        doc.setFont('helvetica', 'bold');
        doc.setFontSize(fSize);
        // Rust red-brown for major editorial headers matching Policy_Brief_Example, dark slate for subheadings
        if (isMajor) {
          doc.setTextColor(139, 30, 30);
        } else {
          doc.setTextColor(15, 23, 42);
        }
        for (const w of wrapped) {
          doc.text(w, getColX(), colY[activeCol]);
          colY[activeCol] += lineH + 0.8;
        }
        colY[activeCol] += 1.5;
      } else if (block.type === 'paragraph') {
        const isCaption = /^Figure \d+:/i.test(block.text);
        if (isCaption && chartData && !chartRenderedInBrief) {
          renderInlineChartWithCaption(block.text);
          continue;
        }
        doc.setFont('helvetica', isCaption ? 'italic' : 'normal');
        doc.setFontSize(isCaption ? 7.2 : bodyFont);
        const wrapped = doc.splitTextToSize(block.text, colWidth);
        for (const w of wrapped) {
          switchColumnOrPage(lineH);
          doc.setFont('helvetica', isCaption ? 'italic' : 'normal');
          doc.setFontSize(isCaption ? 7.2 : bodyFont);
          doc.setTextColor(isCaption ? 71 : 30, isCaption ? 85 : 41, isCaption ? 105 : 59);
          doc.text(w, getColX(), colY[activeCol]);
          colY[activeCol] += lineH;
        }
        colY[activeCol] += 3.5;
      } else if (block.type === 'list') {
        for (const item of block.items) {
          doc.setFont('helvetica', 'normal');
          doc.setFontSize(bodyFont);
          const wrapped = doc.splitTextToSize(item, colWidth - 10);
          switchColumnOrPage(wrapped.length * lineH + 2.5);
          colY[activeCol] = drawBulletText(doc, item, getColX(), colY[activeCol], colWidth, lineH, bodyFont);
          colY[activeCol] += 1.5;
        }
        colY[activeCol] += 2;
      }
    }

    if (forceNextColumnAtEnd && activeCol === 0) {
      activeCol = 1;
    }
  };

  // Left Column Page 1: Introduction + Inline Visual Chart + Why address?
  const leftBlocks = [];
  if (parsed.introSection) {
    leftBlocks.push({ type: 'heading', level: 2, text: 'Introduction' });
    leftBlocks.push(...parseMarkdownBlocks(parsed.introSection));
  }
  const introHasCaption = leftBlocks.some((b) => b.type === 'paragraph' && /^Figure \d+:/i.test(b.text));
  if (!introHasCaption && chartData) {
    leftBlocks.push({
      type: 'paragraph',
      text: `Figure 1: ${chartData.title} (Source: ${chartData.source})`,
    });
  }
  if (parsed.whyBody) {
    leftBlocks.push({ type: 'heading', level: 2, text: cleanTextForPdf(parsed.whyHeading) });
    leftBlocks.push(...parseMarkdownBlocks(parsed.whyBody));
  }

  renderBlocksIntoActiveFlow(leftBlocks, { forceNextColumnAtEnd: true });

  // Right Column Page 1 -> flows cleanly to Page 2: Key Findings
  const keyFindingBlocks = [];
  if (parsed.keyFindingsSection) {
    keyFindingBlocks.push({ type: 'heading', level: 2, text: 'Key Findings' });
    keyFindingBlocks.push(...parseMarkdownBlocks(parsed.keyFindingsSection));
  }
  renderBlocksIntoActiveFlow(keyFindingBlocks);

  // "The analysis" Pale Green Methodology Callout Box (strictly bounded inside active column)
  if (parsed.theAnalysisText) {
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.8);
    const analysisLines = doc.splitTextToSize(cleanTextForPdf(parsed.theAnalysisText), colWidth - 16);
    const boxH = analysisLines.length * 10.0 + 24;
    switchColumnOrPage(boxH + 6);
    const cx = getColX();
    const cy = colY[activeCol];

    doc.setFillColor(220, 238, 225); // #DCEEE1 pale green
    doc.setDrawColor(0, 104, 55);
    doc.setLineWidth(0.6);
    doc.rect(cx, cy, colWidth, boxH, 'FD');

    doc.setFillColor(0, 104, 55);
    doc.rect(cx, cy, 3, boxH, 'F');

    doc.setTextColor(0, 104, 55);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.0);
    doc.text('The analysis', cx + 9, cy + 12.5);

    doc.setTextColor(20, 38, 28);
    doc.setFont('helvetica', 'italic');
    doc.setFontSize(7.8);
    let ay = cy + 23.5;
    for (const al of analysisLines) {
      doc.text(al, cx + 9, ay);
      ay += 10.0;
    }
    colY[activeCol] = cy + boxH + 8;
  }

  // Recommendations & References (flow cleanly into next available space/column)
  if (activeCol === 0 && colY[1] < bottomSafeY - 80 && colY[0] > pageNBodyStartY + 140) {
    activeCol = 1;
  }
  const recAndRefBlocks = [];
  if (parsed.recommendationsSection) {
    recAndRefBlocks.push({ type: 'heading', level: 2, text: 'Conclusion / Policy Recommendations & Implications' });
    recAndRefBlocks.push(...parseMarkdownBlocks(parsed.recommendationsSection));
  }
  if (parsed.referencesSection) {
    recAndRefBlocks.push({ type: 'heading', level: 2, text: 'References' });
    recAndRefBlocks.push(...parseMarkdownBlocks(parsed.referencesSection));
  } else if (citations.length > 0) {
    recAndRefBlocks.push({ type: 'heading', level: 2, text: 'References' });
    recAndRefBlocks.push({ type: 'list', items: citations.slice(0, 4).map((c) => `KEDIS Repository Record: ${c}`) });
  }

  if (leftBlocks.length === 0 && keyFindingBlocks.length === 0 && recAndRefBlocks.length === 0 && parsed.cleanedBodyMarkdown) {
    recAndRefBlocks.push(...parseMarkdownBlocks(parsed.cleanedBodyMarkdown));
  }
  renderBlocksIntoActiveFlow(recAndRefBlocks);

  // =========================================================================
  // BOTTOM TWIN INSTITUTIONAL BOXES (About KIPPRA | Contact Info)
  // =========================================================================
  const maxUsedY = Math.max(colY[0], colY[1]);
  const twinBoxH = 98;
  if (maxUsedY + twinBoxH + 10 > bottomSafeY) {
    doc.addPage();
    paintPolicyBriefPaperBackground(doc);
  }
  const twinY = pageHeight - 36 - twinBoxH;

  // Soft outer border card wrapping twin boxes matching Policy_Brief_Example
  doc.setDrawColor(148, 163, 184);
  doc.setLineWidth(0.5);
  doc.setFillColor(225, 232, 228);
  doc.roundedRect(leftColX, twinY, colWidth, twinBoxH, 4, 4, 'FD');

  doc.setTextColor(0, 104, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.4);
  doc.text('About KIPPRA Policy Briefs', leftColX + colWidth / 2, twinY + 13, { align: 'center' });

  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.2);
  const aboutLines = doc.splitTextToSize(cleanTextForPdf(POLICY_BRIEF_ABOUT_TEXT), colWidth - 16);
  let aboutY = twinY + 24;
  for (const al of aboutLines) {
    if (aboutY > twinY + twinBoxH - 4) break;
    doc.text(al, leftColX + 8, aboutY);
    aboutY += 9.0;
  }

  doc.setFillColor(225, 232, 228);
  doc.setDrawColor(148, 163, 184);
  doc.roundedRect(rightColX, twinY, colWidth, twinBoxH, 4, 4, 'FD');

  doc.setTextColor(139, 30, 30);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.4);
  doc.text('For More Information Contact:', rightColX + colWidth / 2, twinY + 13, { align: 'center' });

  doc.setTextColor(20, 83, 45);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.3);
  doc.text(cleanTextForPdf(KIPPRA_CONTACT_DETAILS.organization), rightColX + colWidth / 2, twinY + 24, { align: 'center' });

  doc.setTextColor(30, 41, 59);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.1);
  const contactLines = [
    KIPPRA_CONTACT_DETAILS.addressLine1,
    KIPPRA_CONTACT_DETAILS.addressLine2,
    `Tel: ${KIPPRA_CONTACT_DETAILS.tel} | Cell: ${KIPPRA_CONTACT_DETAILS.cell}`,
    `Email: ${KIPPRA_CONTACT_DETAILS.email}`,
    `Website: ${KIPPRA_CONTACT_DETAILS.website}`,
    `Twitter: ${KIPPRA_CONTACT_DETAILS.twitter}`,
  ];
  let cY = twinY + 34;
  for (const cl of contactLines) {
    doc.text(cleanTextForPdf(cl), rightColX + colWidth / 2, cY, { align: 'center' });
    cY += 9.2;
  }

  // Stamp sequential footers cleanly across ALL pages at the very end (fixes duplicate Page 1 footer bug)
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    renderPolicyBriefFooter(doc, p, briefNo);
  }

  const fileName = `${sanitizeFileSlug(briefTitle)}-policy-brief-${Date.now()}.pdf`;
  if (typeof document !== 'undefined' && typeof doc.save === 'function') {
    doc.save(fileName);
  }
  return { fileName, format: 'pdf', doc };
}

/**
 * Universal 3-Tier KIPPRA Brand Header Renderer for General Reports (PDF)
 */
function renderStandardKippraPdfHeader(doc, title = '', docTypeLabel = 'KIPPRA Policy Report', margin = 40, maxWidth = 515, y = 36) {
  try {
    if (KIPPRA_LOGO_BASE64) {
      doc.addImage(KIPPRA_LOGO_BASE64, 'PNG', margin, y, 78, 42);
    }
  } catch {
    // Graceful fallback
  }

  const headerRightX = margin + 88;
  const headerRightW = maxWidth - 88;
  doc.setFillColor(0, 104, 55);
  doc.rect(headerRightX, y, headerRightW, 42, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12.5);
  doc.text(cleanTextForPdf(docTypeLabel.toUpperCase()), headerRightX + 10, y + 17);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  const dateStr = new Date().toLocaleDateString('en-KE', { month: 'long', year: 'numeric' });
  doc.text(`Thinking Policy Together  |  Date: ${dateStr}`, headerRightX + 10, y + 32);

  y += 50;

  doc.setFillColor(240, 253, 244);
  doc.setDrawColor(0, 104, 55);
  doc.setLineWidth(0.75);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  const wrappedTitle = doc.splitTextToSize(cleanTextForPdf(title || 'KIPPRA Policy Analysis'), maxWidth - 24);
  const boxH = Math.max(40, wrappedTitle.length * 13 + 24);
  doc.roundedRect(margin, y, maxWidth, boxH, 3, 3, 'FD');

  doc.setTextColor(0, 104, 55);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.text(cleanTextForPdf(KIPPRA_INSTITUTIONAL_FULL_NAME.toUpperCase()), margin + 12, y + 14);

  doc.setTextColor(30, 41, 59);
  doc.setFontSize(10.5);
  let tY = y + 29;
  for (const tl of wrappedTitle) {
    doc.text(tl, margin + 12, tY);
    tY += 13;
  }

  return y + boxH + 12;
}

export async function exportToPDF({
  title = 'KEDIS Verified Economic Analysis',
  content = '',
  rows = [],
  citations = [],
  onePage = false,
  docType = 'policy_brief',
  probabilityScore = null,
  generatedAt = null,
}) {
  const isBrief = Boolean(docType === 'policy_brief' || onePage || /POLICY MESSAGE/i.test(content));
  if (isBrief) {
    return await renderPolicyBriefPdf({ title, content, rows, citations, probabilityScore, generatedAt });
  }

  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: docType === 'powerpoint' ? 'landscape' : 'portrait' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 40;
  const maxWidth = pageWidth - margin * 2;
  let y = margin;

  const ensureSpace = (needed = 24) => {
    if (y + needed > pageHeight - margin - 35) {
      doc.addPage();
      y = margin;
    }
    return true;
  };

  y = renderStandardKippraPdfHeader(doc, title, 'KIPPRA Policy Publication', margin, maxWidth, y);

  if (probabilityScore !== null && probabilityScore !== undefined) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(9.5);
    doc.setTextColor(0, 104, 55);
    doc.text(cleanTextForPdf(`Target Achievement Probability: ${probabilityScore}%`), margin, y);
    y += 16;
  }

  const blocks = parseMarkdownBlocks(stripTemplateLeakage(content));
  const bodyFontSize = 9.5;
  const lineH = 13.5;

  for (const block of blocks) {
    if (block.type === 'callout') {
      const calloutLines = block.lines.filter((l) => !/^(POLICY MESSAGE|The analysis|#)/i.test(l));
      const boxHeight = Math.min(calloutLines.length * (lineH + 1) + 26, 260);
      ensureSpace(boxHeight + 10);
      doc.setFillColor(240, 253, 244);
      doc.setDrawColor(0, 104, 55);
      doc.setLineWidth(0.75);
      doc.roundedRect(margin, y, maxWidth, boxHeight, 3, 3, 'FD');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9.5);
      doc.setTextColor(0, 104, 55);
      doc.text(cleanTextForPdf(block.title.toUpperCase()), margin + 10, y + 14);
      let innerY = y + 26;
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(bodyFontSize);
      doc.setTextColor(30, 41, 59);
      for (const line of calloutLines) {
        const wrapped = doc.splitTextToSize(line, maxWidth - 20);
        for (const wLine of wrapped) {
          if (innerY + lineH > y + boxHeight - 4) break;
          doc.text(wLine, margin + 10, innerY);
          innerY += lineH;
        }
      }
      y += boxHeight + 10;
    } else if (block.type === 'heading') {
      ensureSpace(24);
      y += 4;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(block.level <= 2 ? 11.5 : 9.5);
      doc.setTextColor(0, 104, 55);
      const wrapped = doc.splitTextToSize(block.text, maxWidth);
      doc.text(wrapped, margin, y);
      y += wrapped.length * (lineH + 1) + 4;
      doc.setTextColor(30, 41, 59);
    } else if (block.type === 'paragraph') {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(bodyFontSize);
      doc.setTextColor(30, 41, 59);
      const wrapped = doc.splitTextToSize(block.text, maxWidth);
      for (const line of wrapped) {
        ensureSpace(lineH);
        doc.text(line, margin, y);
        y += lineH;
      }
      y += 5;
    } else if (block.type === 'list') {
      for (const item of block.items) {
        const wrapped = doc.splitTextToSize(item, maxWidth - 12);
        ensureSpace(wrapped.length * lineH + 2);
        y = drawBulletText(doc, item, margin, y, maxWidth, lineH, bodyFontSize);
        y += 2;
      }
      y += 4;
    } else if (block.type === 'table') {
      ensureSpace(50);
      autoTable(doc, {
        startY: y,
        head: [block.headers],
        body: block.rows.slice(0, 80),
        margin: { left: margin, right: margin },
        styles: { fontSize: 8, cellPadding: 3.5, overflow: 'linebreak' },
        headStyles: { fillColor: [0, 104, 55], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = (doc.lastAutoTable?.finalY || y + 40) + 10;
    } else if (block.type === 'divider') {
      ensureSpace(12);
      doc.setDrawColor(203, 213, 225);
      doc.setLineWidth(0.5);
      doc.line(margin, y + 4, margin + maxWidth, y + 4);
      y += 10;
    }
  }

  const hasMdTable = blocks.some((b) => b.type === 'table');
  const exportRows = normalizeRowsForExport(rows, blocks);
  if (!hasMdTable && exportRows.length > 0) {
    const cols = Object.keys(exportRows[0]).slice(0, 7);
    autoTable(doc, {
      startY: y + 4,
      head: [cols],
      body: exportRows.slice(0, 50).map((r) => cols.map((c) => cleanTextForPdf(String(r[c] ?? '')))),
      margin: { left: margin, right: margin },
      styles: { fontSize: 7.5, cellPadding: 3 },
      headStyles: { fillColor: [0, 104, 55], textColor: 255 },
    });
    y = (doc.lastAutoTable?.finalY || y + 35) + 10;
  }

  const footerY = pageHeight - 24;
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  const footerText = cleanTextForPdf(
    `${KIPPRA_CONTACT_DETAILS.organization} | ${KIPPRA_CONTACT_DETAILS.addressLine1}, ${KIPPRA_CONTACT_DETAILS.addressLine2} | Email: ${KIPPRA_CONTACT_DETAILS.email}`
  );
  doc.text(doc.splitTextToSize(footerText, maxWidth)[0] || footerText, margin, footerY);

  const fileName = `${sanitizeFileSlug(title)}-${Date.now()}.pdf`;
  if (typeof document !== 'undefined' && typeof doc.save === 'function') {
    doc.save(fileName);
  }
  return { fileName, format: 'pdf', doc };
}

export async function buildWordDocumentBlob({
  title = 'KEDIS Verified Policy Analysis',
  content = '',
  rows = [],
  citations = [],
  onePage = false,
  docType = 'policy_brief',
  probabilityScore = null,
  generatedAt = null,
}) {
  const isBrief = Boolean(docType === 'policy_brief' || onePage || /POLICY MESSAGE/i.test(content));
  const parsed = isBrief ? parseStructuredPolicyBrief(content, title, { generatedAt }) : null;
  const resolvedTitle = isBrief
    ? enforceTitleWordLimit(cleanTextForPdf(parsed?.title || title), 12)
    : cleanTextForPdf(title);
  const timestampStr = cleanTextForPdf(parsed?.timestampStr || formatExactTimestamp(generatedAt || new Date()));

  const children = [];

  // Tier 1: Official KIPPRA Logo embedded cleanly
  try {
    let logoData;
    if (typeof Buffer !== 'undefined') {
      logoData = Buffer.from(KIPPRA_LOGO_RAW_BASE64, 'base64');
    } else {
      const byteChars = atob(KIPPRA_LOGO_RAW_BASE64);
      const byteNumbers = new Array(byteChars.length);
      for (let i = 0; i < byteChars.length; i++) {
        byteNumbers[i] = byteChars.charCodeAt(i);
      }
      logoData = new Uint8Array(byteNumbers);
    }
    children.push(
      new Paragraph({
        children: [
          new ImageRun({
            data: logoData,
            transformation: { width: 140, height: 76 },
          }),
        ],
        spacing: { after: 80 },
      })
    );
  } catch {
    // Graceful fallback
  }

  // Tier 2: Full Institutional Name below Logo
  children.push(
    new Paragraph({
      children: [
        new TextRun({
          text: KIPPRA_INSTITUTIONAL_FULL_NAME.toUpperCase(),
          bold: true,
          color: '006837',
          size: 20,
        }),
      ],
      spacing: { after: 80 },
    }),
    // Tier 3: Dynamic Document Title below Institution Name
    new Paragraph({
      children: [
        new TextRun({
          text: resolvedTitle,
          bold: true,
          color: '1E293B',
          size: 28,
        }),
      ],
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 100 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: isBrief
            ? `KIPPRA Policy Brief No. ${parsed?.briefNumber || ''}  |  Generated by KEDIS Alpha Economist Agent  |  Date & Time: ${timestampStr}  |  Content subject to approval`
            : `KIPPRA Policy Publication  |  Generated by KEDIS Alpha Economist Agent  |  Date & Time: ${timestampStr}`,
          color: '64748B',
          size: 18,
          italics: true,
        }),
      ],
      spacing: { after: 180 },
    })
  );

  if (probabilityScore !== null && probabilityScore !== undefined) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Target Achievement Probability: ', bold: true, color: '006837' }),
          new TextRun({ text: `${probabilityScore}%` }),
        ],
        spacing: { after: 140 },
      })
    );
  }

  if (isBrief && parsed?.policyMessageBullets?.length > 0) {
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        rows: [
          new TableRow({
            children: [
              new TableCell({
                shading: { fill: 'EDF7F0' },
                borders: {
                  top: { style: BorderStyle.SINGLE, size: 6, color: '006837' },
                  bottom: { style: BorderStyle.SINGLE, size: 6, color: '006837' },
                  left: { style: BorderStyle.SINGLE, size: 12, color: '006837' },
                  right: { style: BorderStyle.SINGLE, size: 6, color: '006837' },
                },
                children: [
                  new Paragraph({
                    children: [new TextRun({ text: 'POLICY MESSAGE', bold: true, color: '006837', size: 22 })],
                    spacing: { after: 80 },
                  }),
                  ...parsed.policyMessageBullets.map(
                    (b) =>
                      new Paragraph({
                        children: buildDocxParagraphsWithBold(b),
                        bullet: { level: 0 },
                        spacing: { after: 60 },
                      })
                  ),
                ],
              }),
            ],
          }),
        ],
      }),
      new Paragraph({ text: '', spacing: { after: 140 } })
    );
  }

  const blocksToDocxElements = (blocksToRender = [], { skipTables = false } = {}) => {
    const out = [];
    for (const block of blocksToRender) {
      if (skipTables && block.type === 'table') continue;
      if (block.type === 'callout') {
        const calloutParagraphs = block.lines
          .filter((l) => !/^(POLICY MESSAGE|The analysis|#)/i.test(l))
          .map(
            (l) =>
              new Paragraph({
                children: buildDocxParagraphsWithBold(l),
                spacing: { after: 60 },
              })
          );
        out.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                children: [
                  new TableCell({
                    shading: { fill: 'DCEEE1' },
                    borders: {
                      top: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                      bottom: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                      left: { style: BorderStyle.SINGLE, size: 8, color: '006837' },
                      right: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                    },
                    children: [
                      new Paragraph({
                        children: [new TextRun({ text: block.title, bold: true, color: '006837', size: 20 })],
                        spacing: { after: 80 },
                      }),
                      ...calloutParagraphs,
                    ],
                  }),
                ],
              }),
            ],
          }),
          new Paragraph({ text: '', spacing: { after: 120 } })
        );
      } else if (block.type === 'heading') {
        const isMajor = block.level <= 2;
        const headingLvl =
          isMajor ? HeadingLevel.HEADING_2 : block.level === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_4;
        out.push(
          new Paragraph({
            children: [new TextRun({ text: block.text, bold: true, color: isMajor ? '8B1E1E' : '0F172A' })],
            heading: headingLvl,
            spacing: { before: 140, after: 70 },
          })
        );
      } else if (block.type === 'paragraph') {
        const isCaption = /^Figure \d+:/i.test(block.text);
        out.push(
          new Paragraph({
            children: isCaption
              ? [new TextRun({ text: cleanTextForPdf(block.text), italics: true, color: '475569', size: 17 })]
              : buildDocxParagraphsWithBold(block.text),
            spacing: { after: 95 },
          })
        );
      } else if (block.type === 'list') {
        for (const item of block.items) {
          out.push(
            new Paragraph({
              children: buildDocxParagraphsWithBold(item),
              bullet: { level: 0 },
              spacing: { after: 60 },
            })
          );
        }
      } else if (block.type === 'table' && block.headers.length > 0) {
        out.push(buildDocxTable(block.headers, block.rows.slice(0, 100)));
        out.push(new Paragraph({ text: '', spacing: { after: 120 } }));
      }
    }
    return out;
  };

  let allRenderedBlocks = [];
  if (isBrief && parsed && (parsed.introSection || parsed.keyFindingsSection || parsed.recommendationsSection)) {
    const leftPaneBlocks = [];
    if (parsed.introSection) {
      leftPaneBlocks.push({ type: 'heading', level: 2, text: 'Introduction' });
      leftPaneBlocks.push(...parseMarkdownBlocks(parsed.introSection));
    }
    if (parsed.whyBody) {
      leftPaneBlocks.push({ type: 'heading', level: 2, text: cleanTextForPdf(parsed.whyHeading) });
      leftPaneBlocks.push(...parseMarkdownBlocks(parsed.whyBody));
    }

    const rightPaneBlocks = [];
    if (parsed.keyFindingsSection) {
      rightPaneBlocks.push({ type: 'heading', level: 2, text: 'Key Findings' });
      rightPaneBlocks.push(...parseMarkdownBlocks(parsed.keyFindingsSection));
    }
    const rightPostAnalysisBlocks = [];
    if (parsed.recommendationsSection) {
      rightPostAnalysisBlocks.push({ type: 'heading', level: 2, text: 'Conclusion / Policy Recommendations & Implications' });
      rightPostAnalysisBlocks.push(...parseMarkdownBlocks(parsed.recommendationsSection));
    }
    if (parsed.referencesSection) {
      rightPostAnalysisBlocks.push({ type: 'heading', level: 2, text: 'References' });
      rightPostAnalysisBlocks.push(...parseMarkdownBlocks(parsed.referencesSection));
    }

    const leftElements = [];
    const briefChartData = extractBriefChartData(rows, content, resolvedTitle);
    const chartPngBytes = buildBriefChartPngForDocx(briefChartData);
    let chartInserted = false;

    for (const blk of leftPaneBlocks) {
      if (blk.type === 'paragraph' && /^Figure \d+:/i.test(blk.text) && chartPngBytes && !chartInserted) {
        chartInserted = true;
        leftElements.push(
          new Paragraph({
            children: [
              new ImageRun({
                data: chartPngBytes,
                transformation: { width: 280, height: 110 },
              }),
            ],
            spacing: { before: 60, after: 40 },
          })
        );
      }
      leftElements.push(...blocksToDocxElements([blk], { skipTables: true }));
    }
    if (chartPngBytes && !chartInserted) {
      leftElements.push(
        new Paragraph({
          children: [
            new ImageRun({
              data: chartPngBytes,
              transformation: { width: 280, height: 110 },
            }),
          ],
          spacing: { before: 60, after: 40 },
        })
      );
    }

    const rightElements = [...blocksToDocxElements(rightPaneBlocks, { skipTables: true })];
    if (parsed.theAnalysisText) {
      rightElements.push(
        new Paragraph({
          shading: { fill: 'DCEEE1' },
          children: [
            new TextRun({ text: 'The analysis\n', bold: true, color: '006837', size: 20 }),
          ],
          spacing: { before: 100, after: 40 },
        }),
        new Paragraph({
          shading: { fill: 'DCEEE1' },
          children: [new TextRun({ text: cleanTextForPdf(parsed.theAnalysisText), italics: true, size: 18 })],
          spacing: { after: 120 },
        })
      );
    }
    rightElements.push(...blocksToDocxElements(rightPostAnalysisBlocks, { skipTables: true }));

    const noBorder = { style: BorderStyle.NONE, size: 0, color: 'FFFFFF' };
    const noBorders = { top: noBorder, bottom: noBorder, left: noBorder, right: noBorder };
    children.push(
      new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: { ...noBorders, insideHorizontal: noBorder, insideVertical: noBorder },
        rows: [
          new TableRow({
            children: [
              new TableCell({
                width: { size: 48, type: WidthType.PERCENTAGE },
                borders: noBorders,
                children: leftElements.length > 0 ? leftElements : [new Paragraph({ text: '' })],
              }),
              new TableCell({
                width: { size: 4, type: WidthType.PERCENTAGE },
                borders: noBorders,
                children: [new Paragraph({ text: '' })],
              }),
              new TableCell({
                width: { size: 48, type: WidthType.PERCENTAGE },
                borders: noBorders,
                children: rightElements.length > 0 ? rightElements : [new Paragraph({ text: '' })],
              }),
            ],
          }),
        ],
      }),
      new Paragraph({ text: '', spacing: { after: 140 } })
    );

    allRenderedBlocks = [...leftPaneBlocks, ...rightPaneBlocks, ...rightPostAnalysisBlocks];
  } else {
    const bodySource = isBrief && parsed ? parsed.cleanedBodyMarkdown : stripTemplateLeakage(content);
    allRenderedBlocks = parseMarkdownBlocks(bodySource);
    children.push(...blocksToDocxElements(allRenderedBlocks, { skipTables: isBrief }));
    if (isBrief && parsed?.theAnalysisText) {
      children.push(
        new Table({
          width: { size: 100, type: WidthType.PERCENTAGE },
          rows: [
            new TableRow({
              children: [
                new TableCell({
                  shading: { fill: 'DCEEE1' },
                  borders: {
                    top: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                    bottom: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                    left: { style: BorderStyle.SINGLE, size: 8, color: '006837' },
                    right: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                  },
                  children: [
                    new Paragraph({
                      children: [new TextRun({ text: 'The analysis', bold: true, color: '006837', size: 20 })],
                      spacing: { after: 60 },
                    }),
                    new Paragraph({
                      children: buildDocxParagraphsWithBold(parsed.theAnalysisText),
                      spacing: { after: 40 },
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
        new Paragraph({ text: '', spacing: { after: 140 } })
      );
    }
  }

  const blocks = allRenderedBlocks;

  const exportRows = normalizeRowsForExport(rows, blocks);
  if (!isBrief && !blocks.some((b) => b.type === 'table') && exportRows.length > 0) {
    const cols = Object.keys(exportRows[0]).slice(0, 8);
    children.push(
      new Paragraph({
        children: [new TextRun({ text: `Verified Data Records (${exportRows.length})`, bold: true, color: '006837' })],
        heading: HeadingLevel.HEADING_3,
        spacing: { before: 180, after: 80 },
      })
    );
    children.push(buildDocxTable(cols, exportRows.slice(0, 120)));
    children.push(new Paragraph({ text: '', spacing: { after: 140 } }));
  }

  // Twin Bottom Institutional Footer Table (About KIPPRA | Contact Us)
  children.push(
    new Table({
      width: { size: 100, type: WidthType.PERCENTAGE },
      rows: [
        new TableRow({
          children: [
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              borders: {
                top: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                bottom: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                left: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                right: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
              },
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: 'About KIPPRA Policy Briefs', bold: true, color: '006837', size: 18 })],
                  spacing: { after: 60 },
                }),
                new Paragraph({
                  children: [new TextRun({ text: POLICY_BRIEF_ABOUT_TEXT, size: 17 })],
                }),
              ],
            }),
            new TableCell({
              width: { size: 50, type: WidthType.PERCENTAGE },
              shading: { fill: 'E8F5E9' },
              borders: {
                top: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                bottom: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                left: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
                right: { style: BorderStyle.SINGLE, size: 2, color: '006837' },
              },
              children: [
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: 'For More Information Contact:', bold: true, color: '006837', size: 18 })],
                  spacing: { after: 40 },
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [new TextRun({ text: KIPPRA_CONTACT_DETAILS.organization, bold: true, size: 17 })],
                }),
                new Paragraph({
                  alignment: AlignmentType.CENTER,
                  children: [
                    new TextRun({
                      text: `${KIPPRA_CONTACT_DETAILS.addressLine1}, ${KIPPRA_CONTACT_DETAILS.addressLine2} | Tel: ${KIPPRA_CONTACT_DETAILS.tel} | Cell: ${KIPPRA_CONTACT_DETAILS.cell} | Email: ${KIPPRA_CONTACT_DETAILS.email} | Website: ${KIPPRA_CONTACT_DETAILS.website} | Twitter: ${KIPPRA_CONTACT_DETAILS.twitter}`,
                      size: 16,
                    }),
                  ],
                }),
              ],
            }),
          ],
        }),
      ],
    })
  );

  const doc = new Document({
    sections: [
      {
        properties: {},
        children,
      },
    ],
  });

  return Packer.toBlob(doc);
}

export async function exportToWord(options = {}) {
  const blob = await buildWordDocumentBlob(options);
  const fileName = `${sanitizeFileSlug(options.title)}-${options.onePage || options.docType === 'policy_brief' ? 'policy-brief-' : ''}${Date.now()}.docx`;
  if (typeof document !== 'undefined') {
    triggerBlobDownload(blob, fileName);
  }
  return { fileName, format: 'docx', size: blob.size };
}

export function exportToExcel({
  title = 'KEDIS Analytical Export',
  content = '',
  rows = [],
  citations = [],
}) {
  const wb = XLSX.utils.book_new();
  const blocks = parseMarkdownBlocks(content);
  const exportRows = normalizeRowsForExport(rows, blocks);

  if (exportRows.length > 0) {
    const wsData = XLSX.utils.json_to_sheet(exportRows);
    XLSX.utils.book_append_sheet(wb, wsData, 'Verified Data');
  }

  const summaryRows = [
    { Field: 'Institution', Value: KIPPRA_INSTITUTIONAL_FULL_NAME },
    { Field: 'Report Title', Value: cleanTextForPdf(title) },
    { Field: 'Generated At', Value: new Date().toISOString() },
    { Field: 'Citations', Value: citations.join(', ') || 'None' },
    { Field: 'Narrative Summary', Value: cleanTextForPdf(content).slice(0, 32000) },
  ];
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');

  const fileName = `${sanitizeFileSlug(title)}-${Date.now()}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return { fileName, format: 'excel' };
}

export function exportToCSV({ title = 'KEDIS Data Export', rows = [], content = '' }) {
  const blocks = parseMarkdownBlocks(content);
  const exportRows = normalizeRowsForExport(rows, blocks);

  let csvString = '';
  if (exportRows.length > 0) {
    const headers = Object.keys(exportRows[0]);
    const escapeCsv = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    csvString = [
      headers.map(escapeCsv).join(','),
      ...exportRows.map((r) => headers.map((h) => escapeCsv(r[h])).join(',')),
    ].join('\n');
  } else {
    csvString = `"Section","Content"\n"Report","${String(cleanTextForPdf(content)).replace(/"/g, '""')}"`;
  }

  const fileName = `${sanitizeFileSlug(title)}-${Date.now()}.csv`;
  triggerBlobDownload(new Blob([csvString], { type: 'text/csv;charset=utf-8;' }), fileName);
  return { fileName, format: 'csv' };
}

export function exportToTXT({ title = 'KEDIS Report', content = '', rows = [], citations = [] }) {
  const blocks = parseMarkdownBlocks(content);
  const parts = [
    KIPPRA_INSTITUTIONAL_FULL_NAME.toUpperCase(),
    cleanTextForPdf(title).toUpperCase(),
    '='.repeat(Math.min(title.length, 70)),
    `Generated: ${new Date().toLocaleString()}`,
    '',
    cleanTextForPdf(content),
  ];

  const exportRows = normalizeRowsForExport(rows, blocks);
  if (exportRows.length > 0 && !blocks.some((b) => b.type === 'table')) {
    parts.push('', 'DATA RECORDS:', ...exportRows.slice(0, 100).map((r) => JSON.stringify(r)));
  }

  if (citations.length > 0) {
    parts.push('', `Citations: ${citations.join(', ')}`);
  }

  const fileName = `${sanitizeFileSlug(title)}-${Date.now()}.txt`;
  triggerBlobDownload(new Blob([parts.join('\n')], { type: 'text/plain;charset=utf-8;' }), fileName);
  return { fileName, format: 'txt' };
}

/**
 * Universal export orchestrator with strict anti-echoing guard
 */
export async function exportArtifact(options = {}) {
  let finalOptions = { ...options };
  const isPolicyBrief = Boolean(
    finalOptions.onePage ||
    finalOptions.docType === 'policy_brief' ||
    /policy\s+brief/i.test(finalOptions.title || '')
  );

  if (isPolicyBrief) {
    const rawContent = finalOptions.content || '';
    const hasStructuredSections =
      /POLICY MESSAGE/i.test(rawContent) &&
      (/Introduction/i.test(rawContent) || /Key Findings/i.test(rawContent)) &&
      /(Recommendations|Conclusion|The analysis|Why address)/i.test(rawContent);

    if (!hasStructuredSections) {
      finalOptions.content = buildTemplateCompliantPolicyBrief({
        plan: finalOptions.plan || { rawQuery: finalOptions.title },
        workingMemory: {
          lastRecords: finalOptions.rows || [],
          lastCitations: finalOptions.citations || [],
          lastAssistantContent: rawContent,
        },
        options: finalOptions,
      });
      finalOptions.onePage = true;
      finalOptions.docType = 'policy_brief';
    }
  }

  const fmt = String(finalOptions.format || 'pdf').toLowerCase();
  if (fmt === 'word' || fmt === 'doc' || fmt === 'docx') return await exportToWord(finalOptions);
  if (fmt === 'excel' || fmt === 'xlsx' || fmt === 'xls') return exportToExcel(finalOptions);
  if (fmt === 'csv') return exportToCSV(finalOptions);
  if (fmt === 'txt' || fmt === 'text') return exportToTXT(finalOptions);
  return await exportToPDF(finalOptions);
}

export default {
  exportArtifact,
  buildWordDocumentBlob,
  exportToPDF,
  exportToWord,
  exportToExcel,
  exportToCSV,
  exportToTXT,
  cleanTextForPdf,
};
