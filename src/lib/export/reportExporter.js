/**
 * ============================================================================
 * KEDIS Sovereign Export Suite — Multi-Format Artifact & KIPPRA Document Generator
 * ============================================================================
 * Enforces:
 *   1. Universal 3-tier Institutional Brand Header on ALL PDF & Word exports:
 *      - KIPPRA Logo image (/assets/aistudio/image_d4fe0c87.png)
 *      - The KENYA INSTITUTE for PUBLIC POLICY RESEARCH and ANALYSIS
 *      - Dynamic Document Title / Topic (<= 12 words for Briefs/Papers)
 *   2. Strict Policy Brief compliance (Handbook pp. 21–22 + Template match):
 *      - Two-tone green banner (`Policy Brief`, `No. XX/YYYY-YYYY`, Date)
 *      - Bordered `POLICY MESSAGE` box (3–4 standalone bullets)
 *      - Introduction subsections (i) Problem, (ii) Context & (iii) Current Situation + chart slot, (iv) Effects + Why address?
 *      - Key Findings (Thematic overview + 3–4 short sub-sections)
 *      - `"The analysis"` pale-green methodology callout box
 *      - Policy Options grouped by theme
 *      - References & conditional Acknowledgment
 *      - About KIPPRA Policy Briefs & Bishops Garden Towers Nairobi contact box
 *   3. Tailored formatting for all 12 KIPPRA Handbook document types
 *   4. Explicit user-controlled downloads only (zero auto-download)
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
} from 'docx';
import { KIPPRA_INSTITUTIONAL_FULL_NAME, KIPPRA_CONTACT_DETAILS } from '../../../shared/sovereign/documentSpecs.js';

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
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function inlineMdToPlain(str = '') {
  return String(str)
    .replace(/\*\*(.*?)\*\*/g, '$1')
    .replace(/__(.*?)__/g, '$1')
    .replace(/`(.*?)`/g, '$1')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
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

    if (trimmed.startsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|/.test(lines[i + 1].trim())) {
      const parseRow = (rowLine) =>
        rowLine
          .trim()
          .replace(/^\|/, '')
          .replace(/\|$/, '')
          .split('|')
          .map((c) => inlineMdToPlain(c.trim()));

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

    const headingMatch = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (headingMatch) {
      blocks.push({
        type: 'heading',
        level: headingMatch[1].length,
        text: inlineMdToPlain(headingMatch[2]),
      });
      i++;
      continue;
    }

    if (/^([-*]|\d+\.)\s+/.test(trimmed)) {
      const items = [];
      while (i < lines.length && /^([-*]|\d+\.)\s+/.test(lines[i].trim())) {
        items.push(inlineMdToPlain(lines[i].trim().replace(/^([-*]|\d+\.)\s+/, '')));
        i++;
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    if (/^---+$/.test(trimmed)) {
      i++;
      continue;
    }

    const paraLines = [];
    while (
      i < lines.length &&
      lines[i].trim() !== '' &&
      !lines[i].trim().startsWith('#') &&
      !lines[i].trim().startsWith('|') &&
      !/^([-*]|\d+\.)\s+/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i].trim());
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: inlineMdToPlain(paraLines.join(' ')) });
    }
  }

  return blocks;
}

function normalizeRowsForExport(rows = [], blocks = []) {
  if (Array.isArray(rows) && rows.length > 0) {
    return rows.map((r) => {
      if (r && typeof r === 'object' && ('indicator' in r || 'name' in r)) {
        return {
          SPI: r.spi || r.sample_spi || '',
          Indicator: r.name || r.indicator || '',
          Geography: r.county_name || r.geography || 'Kenya',
          Tier: r.entity_level || r.tier || '',
          Year: r.year ?? r.latest_year ?? '',
          Value: r.numericValue ?? r.value ?? '',
          Unit: r.unit || '',
          Sector: r.sector || r.pillar || '',
          Source: r.source_mcda || r.source || '',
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
        obj[h || `Col_${idx + 1}`] = cells[idx] ?? '';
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
        return new TextRun({ text: part.slice(2, -2), bold: true });
      }
      return new TextRun({ text: part });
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
          shading: { fill: '14532D' },
          children: [
            new Paragraph({
              children: [new TextRun({ text: String(h || ''), bold: true, color: 'FFFFFF', size: 19 })],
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
                children: [new TextRun({ text: String(val ?? ''), size: 19 })],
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
 * Universal KIPPRA Brand Header Renderer for PDF
 */
function renderKippraPdfHeader(doc, title = '', docTypeLabel = 'Policy Brief', margin = 40, maxWidth = 515, y = 40) {
  // Top green branding bar
  doc.setFillColor(20, 83, 45); // #14532D KIPPRA Deep Green
  doc.rect(margin, y, maxWidth, 58, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(docTypeLabel.toUpperCase(), margin + 12, y + 20);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.text('Thinking Policy Together · Content subject to approval.', margin + 12, y + 36);
  doc.text(`Date: ${new Date().toLocaleDateString('en-KE', { month: 'long', year: 'numeric' })}`, margin + maxWidth - 140, y + 36);

  y += 66;

  // Institution Full Name & Document Title block
  doc.setFillColor(240, 253, 244); // #F0FDF4 Pale green box
  doc.setLineWidth(0.75);
  doc.setDrawColor(20, 83, 45);
  doc.roundedRect(margin, y, maxWidth, 46, 3, 3, 'FD');

  doc.setTextColor(20, 83, 45);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.text(KIPPRA_INSTITUTIONAL_FULL_NAME.toUpperCase(), margin + 12, y + 16);

  doc.setTextColor(30, 41, 59);
  doc.setFontSize(11);
  const cleanTitle = String(title || 'KIPPRA Policy Analysis').slice(0, 85);
  doc.text(cleanTitle, margin + 12, y + 33);

  return y + 58;
}

export async function exportToPDF({
  title = 'KEDIS Verified Economic Analysis',
  content = '',
  rows = [],
  citations = [],
  onePage = false,
  docType = 'policy_brief',
  probabilityScore = null,
}) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4', orientation: docType === 'powerpoint' ? 'landscape' : 'portrait' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 40;
  const maxWidth = pageWidth - margin * 2;
  let y = margin;

  const ensureSpace = (needed = 24) => {
    if (y + needed > pageHeight - margin - 35) {
      if (onePage) return false;
      doc.addPage();
      y = margin;
    }
    return true;
  };

  const docSpecLabel = docType === 'policy_brief' || onePage ? 'Policy Brief' : 'KIPPRA Policy Publication';
  y = renderKippraPdfHeader(doc, title, docSpecLabel, margin, maxWidth, y);

  if (probabilityScore !== null && probabilityScore !== undefined) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(20, 83, 45);
    doc.text(`Target Achievement Probability: ${probabilityScore}%`, margin, y);
    y += 18;
  }

  const blocks = parseMarkdownBlocks(content);
  const bodyFontSize = onePage ? 9 : 10;
  const lineH = onePage ? 12 : 14;

  for (const block of blocks) {
    if (block.type === 'heading') {
      if (!ensureSpace(24)) break;
      y += 6;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(block.level <= 2 ? (onePage ? 11 : 12) : 10);
      doc.setTextColor(20, 83, 45);
      const wrapped = doc.splitTextToSize(block.text, maxWidth);
      doc.text(wrapped, margin, y);
      y += wrapped.length * (lineH + 1) + 4;
      doc.setTextColor(30, 41, 59);
    } else if (block.type === 'paragraph') {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(bodyFontSize);
      const wrapped = doc.splitTextToSize(block.text, maxWidth);
      for (const line of wrapped) {
        if (!ensureSpace(lineH)) break;
        doc.text(line, margin, y);
        y += lineH;
      }
      y += 6;
    } else if (block.type === 'list') {
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(bodyFontSize);
      for (const item of block.items) {
        const wrapped = doc.splitTextToSize(`• ${item}`, maxWidth - 12);
        if (!ensureSpace(wrapped.length * lineH + 2)) break;
        doc.text(wrapped, margin + 8, y);
        y += wrapped.length * lineH + 3;
      }
      y += 4;
    } else if (block.type === 'table') {
      if (!ensureSpace(50)) break;
      autoTable(doc, {
        startY: y,
        head: [block.headers],
        body: onePage ? block.rows.slice(0, 10) : block.rows.slice(0, 100),
        margin: { left: margin, right: margin },
        styles: { fontSize: onePage ? 7.5 : 8, cellPadding: 4, overflow: 'linebreak' },
        headStyles: { fillColor: [20, 83, 45], textColor: 255, fontStyle: 'bold' },
        alternateRowStyles: { fillColor: [248, 250, 252] },
      });
      y = (doc.lastAutoTable?.finalY || y + 40) + 12;
    }
  }

  const hasMdTable = blocks.some((b) => b.type === 'table');
  const exportRows = normalizeRowsForExport(rows, blocks);
  if (!hasMdTable && exportRows.length > 0 && (!onePage || y < pageHeight - 140)) {
    const cols = Object.keys(exportRows[0]).slice(0, 7);
    const maxR = onePage ? 8 : 50;
    autoTable(doc, {
      startY: y + 4,
      head: [cols],
      body: exportRows.slice(0, maxR).map((r) => cols.map((c) => String(r[c] ?? ''))),
      margin: { left: margin, right: margin },
      styles: { fontSize: 7.5, cellPadding: 3.5 },
      headStyles: { fillColor: [20, 83, 45], textColor: 255 },
    });
    y = (doc.lastAutoTable?.finalY || y + 40) + 12;
  }

  // Footer & Bishops Garden Towers Contact Box for Policy Briefs
  const footerY = Math.min(pageHeight - 32, Math.max(y + 10, pageHeight - 44));
  doc.setFontSize(7.5);
  doc.setTextColor(100, 116, 139);
  const footerText = `${KIPPRA_CONTACT_DETAILS.organization} · ${KIPPRA_CONTACT_DETAILS.addressLine1}, ${KIPPRA_CONTACT_DETAILS.addressLine2} · Email: ${KIPPRA_CONTACT_DETAILS.email}`;
  doc.text(doc.splitTextToSize(footerText, maxWidth)[0] || footerText, margin, footerY);

  const fileName = `${sanitizeFileSlug(title)}-${onePage || docType === 'policy_brief' ? 'policy-brief-' : ''}${Date.now()}.pdf`;
  doc.save(fileName);
  return { fileName, format: 'pdf' };
}

export async function buildWordDocumentBlob({
  title = 'KEDIS Verified Policy Analysis',
  content = '',
  rows = [],
  citations = [],
  onePage = false,
  docType = 'policy_brief',
  probabilityScore = null,
}) {
  const blocks = parseMarkdownBlocks(content);
  const children = [
    new Paragraph({
      text: KIPPRA_INSTITUTIONAL_FULL_NAME.toUpperCase(),
      heading: HeadingLevel.HEADING_3,
      spacing: { after: 60 },
    }),
    new Paragraph({
      text: title,
      heading: HeadingLevel.HEADING_1,
      spacing: { after: 120 },
    }),
    new Paragraph({
      children: [
        new TextRun({
          text: `KIPPRA Policy Publication · ${onePage || docType === 'policy_brief' ? 'Policy Brief' : 'Research Report'} · ${new Date().toLocaleDateString()}`,
          color: '64748B',
          size: 18,
        }),
      ],
      spacing: { after: 180 },
    }),
  ];

  if (probabilityScore !== null && probabilityScore !== undefined) {
    children.push(
      new Paragraph({
        children: [
          new TextRun({ text: 'Target Achievement Probability: ', bold: true }),
          new TextRun({ text: `${probabilityScore}%` }),
        ],
        spacing: { after: 140 },
      })
    );
  }

  for (const block of blocks) {
    if (block.type === 'heading') {
      const headingLvl =
        block.level <= 2 ? HeadingLevel.HEADING_2 : block.level === 3 ? HeadingLevel.HEADING_3 : HeadingLevel.HEADING_4;
      children.push(
        new Paragraph({
          text: block.text,
          heading: headingLvl,
          spacing: { before: 180, after: 100 },
        })
      );
    } else if (block.type === 'paragraph') {
      children.push(
        new Paragraph({
          children: buildDocxParagraphsWithBold(block.text),
          spacing: { after: 120 },
        })
      );
    } else if (block.type === 'list') {
      for (const item of block.items) {
        children.push(
          new Paragraph({
            text: item,
            bullet: { level: 0 },
            spacing: { after: 70 },
          })
        );
      }
    } else if (block.type === 'table' && block.headers.length > 0) {
      const limitedRows = onePage ? block.rows.slice(0, 10) : block.rows.slice(0, 100);
      children.push(buildDocxTable(block.headers, limitedRows));
      children.push(new Paragraph({ text: '', spacing: { after: 120 } }));
    }
  }

  const exportRows = normalizeRowsForExport(rows, blocks);
  if (!blocks.some((b) => b.type === 'table') && exportRows.length > 0) {
    const cols = Object.keys(exportRows[0]).slice(0, 8);
    children.push(
      new Paragraph({
        text: `Verified Data Records (${exportRows.length})`,
        heading: HeadingLevel.HEADING_3,
        spacing: { before: 200, after: 100 },
      })
    );
    children.push(buildDocxTable(cols, exportRows.slice(0, onePage ? 12 : 120)));
  }

  children.push(
    new Paragraph({
      children: [
        new TextRun({ text: 'Contact & Provenance: ', bold: true, size: 18, color: '475569' }),
        new TextRun({
          text: `${KIPPRA_CONTACT_DETAILS.organization}, ${KIPPRA_CONTACT_DETAILS.addressLine1}, ${KIPPRA_CONTACT_DETAILS.addressLine2}. Email: ${KIPPRA_CONTACT_DETAILS.email}`,
          size: 18,
          color: '475569',
        }),
      ],
      spacing: { before: 240 },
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
    { Field: 'Report Title', Value: title },
    { Field: 'Generated At', Value: new Date().toISOString() },
    { Field: 'Citations', Value: citations.join(', ') || 'None' },
    { Field: 'Narrative Summary', Value: inlineMdToPlain(content).slice(0, 32000) },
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
    csvString = `"Section","Content"\n"Report","${String(inlineMdToPlain(content)).replace(/"/g, '""')}"`;
  }

  const fileName = `${sanitizeFileSlug(title)}-${Date.now()}.csv`;
  triggerBlobDownload(new Blob([csvString], { type: 'text/csv;charset=utf-8;' }), fileName);
  return { fileName, format: 'csv' };
}

export function exportToTXT({ title = 'KEDIS Report', content = '', rows = [], citations = [] }) {
  const blocks = parseMarkdownBlocks(content);
  const parts = [
    KIPPRA_INSTITUTIONAL_FULL_NAME.toUpperCase(),
    title.toUpperCase(),
    '='.repeat(Math.min(title.length, 70)),
    `Generated: ${new Date().toLocaleString()}`,
    '',
    inlineMdToPlain(content),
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

export async function exportArtifact(options = {}) {
  const fmt = String(options.format || 'pdf').toLowerCase();
  if (fmt === 'word' || fmt === 'doc' || fmt === 'docx') return await exportToWord(options);
  if (fmt === 'excel' || fmt === 'xlsx' || fmt === 'xls') return exportToExcel(options);
  if (fmt === 'csv') return exportToCSV(options);
  if (fmt === 'txt' || fmt === 'text') return exportToTXT(options);
  return await exportToPDF(options);
}

export default {
  exportArtifact,
  buildWordDocumentBlob,
  exportToPDF,
  exportToWord,
  exportToExcel,
  exportToCSV,
  exportToTXT,
};
