/**
 * ============================================================================
 * KEDIS Document ETL — Real Browser/Node PDF & Word Text Extractor
 * ============================================================================
 * Replaces raw binary UTF-8 decoding with genuine page-aware PDF extraction
 * (`pdfjs-dist`) and table-preserving Word extraction (`mammoth`), producing
 * clean structured text blocks ready for structural KIPPRA RAG chunking.
 * ============================================================================
 */

let pdfWorkerConfigured = false;

async function getPdfJs() {
  const pdfjsLib = await import('pdfjs-dist');
  if (!pdfWorkerConfigured && pdfjsLib?.GlobalWorkerOptions) {
    try {
      if (typeof window !== 'undefined') {
        const workerMod = await import('pdfjs-dist/build/pdf.worker.min.mjs?url');
        pdfjsLib.GlobalWorkerOptions.workerSrc = workerMod.default;
      }
    } catch {
      // Fallback: pdfjs runs without worker or with default worker path in Node/test
    }
    pdfWorkerConfigured = true;
  }
  return pdfjsLib;
}

function groupPdfItemsIntoLines(items = []) {
  const positioned = items
    .map((item) => {
      const str = String(item?.str || '');
      const tx = Array.isArray(item?.transform) ? item.transform : [1, 0, 0, 1, 0, 0];
      return {
        str,
        x: Number(tx[4] || 0),
        y: Number(tx[5] || 0),
        hasEOL: Boolean(item?.hasEOL),
      };
    })
    .filter((i) => i.str.trim().length > 0 || i.hasEOL);

  if (positioned.length === 0) return [];

  // Sort top-to-bottom (descending PDF y), left-to-right (ascending x)
  positioned.sort((a, b) => {
    if (Math.abs(a.y - b.y) > 3.5) return b.y - a.y;
    return a.x - b.x;
  });

  const lines = [];
  let currentLine = [];
  let currentY = null;

  for (const item of positioned) {
    if (currentY === null || Math.abs(item.y - currentY) <= 3.5) {
      currentLine.push(item);
      if (currentY === null) currentY = item.y;
    } else {
      const joined = currentLine
        .sort((a, b) => a.x - b.x)
        .map((it) => it.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (joined) lines.push(joined);
      currentLine = [item];
      currentY = item.y;
    }
    if (item.hasEOL && currentLine.length > 0) {
      const joined = currentLine
        .sort((a, b) => a.x - b.x)
        .map((it) => it.str)
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (joined) lines.push(joined);
      currentLine = [];
      currentY = null;
    }
  }

  if (currentLine.length > 0) {
    const joined = currentLine
      .sort((a, b) => a.x - b.x)
      .map((it) => it.str)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (joined) lines.push(joined);
  }

  return lines;
}

function htmlToStructuredMarkdown(html = '') {
  if (!html) return '';
  if (typeof DOMParser === 'undefined') {
    return html
      .replace(/<h([1-4])[^>]*>(.*?)<\/h\1>/gis, (_, lvl, txt) => `\n\n${'#'.repeat(Number(lvl))} ${txt.replace(/<[^>]+>/g, ' ').trim()}\n`)
      .replace(/<li[^>]*>(.*?)<\/li>/gis, (_, txt) => `\n- ${txt.replace(/<[^>]+>/g, ' ').trim()}`)
      .replace(/<\/tr>/gis, '\n')
      .replace(/<t[dh][^>]*>(.*?)<\/t[dh]>/gis, (_, txt) => `| ${txt.replace(/<[^>]+>/g, ' ').trim()} `)
      .replace(/<\/p>/gis, '\n\n')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  const doc = new DOMParser().parseFromString(html, 'text/html');
  const parts = [];

  const serializeNode = (node) => {
    if (!node) return;
    if (node.nodeType === 3) {
      const txt = node.textContent?.replace(/\s+/g, ' ') || '';
      if (txt.trim()) parts.push(txt.trim());
      return;
    }
    if (node.nodeType !== 1) return;
    const tag = node.tagName.toLowerCase();

    if (/^h[1-4]$/.test(tag)) {
      const lvl = Number(tag[1]);
      const txt = node.textContent?.replace(/\s+/g, ' ').trim();
      if (txt) parts.push(`\n${'#'.repeat(lvl)} ${txt}\n`);
      return;
    }

    if (tag === 'table') {
      const rows = Array.from(node.querySelectorAll('tr')).map((tr) =>
        Array.from(tr.querySelectorAll('th, td')).map((cell) =>
          (cell.textContent || '').replace(/\s+/g, ' ').replace(/\|/g, '/').trim()
        )
      );
      if (rows.length > 0 && rows[0].length > 0) {
        const header = rows[0];
        const sep = header.map(() => ':---');
        const mdRows = [
          `| ${header.join(' | ')} |`,
          `| ${sep.join(' | ')} |`,
          ...rows.slice(1).map((r) => `| ${header.map((_, idx) => r[idx] || '').join(' | ')} |`),
        ];
        parts.push(`\n${mdRows.join('\n')}\n`);
      }
      return;
    }

    if (tag === 'ul' || tag === 'ol') {
      const items = Array.from(node.querySelectorAll(':scope > li')).map((li, idx) => {
        const txt = li.textContent?.replace(/\s+/g, ' ').trim();
        return tag === 'ol' ? `${idx + 1}. ${txt}` : `- ${txt}`;
      });
      if (items.length > 0) parts.push(`\n${items.join('\n')}\n`);
      return;
    }

    if (tag === 'p' || tag === 'div' || tag === 'section') {
      const hasBlockChildren = Array.from(node.children || []).some((ch) =>
        /^(table|ul|ol|h[1-4]|p|div|section)$/i.test(ch.tagName)
      );
      if (hasBlockChildren) {
        Array.from(node.childNodes).forEach(serializeNode);
      } else {
        const txt = node.textContent?.replace(/\s+/g, ' ').trim();
        if (txt) parts.push(txt);
      }
      return;
    }

    Array.from(node.childNodes).forEach(serializeNode);
  };

  Array.from(doc.body?.childNodes || []).forEach(serializeNode);
  return parts.join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Extracts structured `{ pages: [{ pageNumber, text }], fullText, pageCount, extractionMethod }`
 * from `.pdf`, `.docx`, `.md`, or `.txt` files.
 */
export async function extractStructuredDocumentText(file, { maxPages = 250 } = {}) {
  if (!file) throw new Error('No document file supplied.');
  const name = String(file.name || 'document.txt');
  const ext = name.split('.').pop()?.toLowerCase() || 'txt';

  if (ext === 'md' || ext === 'txt') {
    const text = typeof file.text === 'function'
      ? await file.text()
      : new TextDecoder('utf-8').decode(await file.arrayBuffer());
    const clean = String(text || '').replace(/\r\n/g, '\n').trim();
    return {
      pages: clean ? [{ pageNumber: 1, text: clean }] : [],
      fullText: clean,
      pageCount: 1,
      extractionMethod: `plain_${ext}`,
    };
  }

  if (ext === 'docx') {
    const mammothMod = await import('mammoth');
    const mammoth = mammothMod.default || mammothMod;
    const arrayBuffer = await file.arrayBuffer();
    const [htmlRes, rawRes] = await Promise.all([
      mammoth.convertToHtml({ arrayBuffer }).catch(() => ({ value: '' })),
      mammoth.extractRawText({ arrayBuffer }).catch(() => ({ value: '' })),
    ]);
    const structured = htmlToStructuredMarkdown(htmlRes?.value || '');
    const fallbackRaw = String(rawRes?.value || '').trim();
    const text = structured.length >= Math.min(80, fallbackRaw.length) ? structured : fallbackRaw;
    return {
      pages: text ? [{ pageNumber: 1, text }] : [],
      fullText: text,
      pageCount: 1,
      extractionMethod: 'mammoth_docx',
    };
  }

  if (ext === 'pdf') {
    const pdfjsLib = await getPdfJs();
    const arrayBuffer = await file.arrayBuffer();
    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer),
      useSystemFont: true,
    });
    const pdf = await loadingTask.promise;
    const totalPages = Number(pdf.numPages || 0);
    const pagesToRead = Math.min(totalPages, maxPages);
    const pages = [];

    for (let p = 1; p <= pagesToRead; p++) {
      const page = await pdf.getPage(p);
      const content = await page.getTextContent();
      const lines = groupPdfItemsIntoLines(content?.items || []);
      const pageText = lines.join('\n').trim();
      if (pageText) {
        pages.push({ pageNumber: p, text: pageText });
      }
    }

    return {
      pages,
      fullText: pages.map((pg) => pg.text).join('\n\n'),
      pageCount: totalPages,
      extractionMethod: 'pdfjs_page_text',
    };
  }

  throw new Error(`Unsupported document format ".${ext}". Upload PDF (.pdf), Word (.docx), Markdown (.md), or Text (.txt).`);
}

export default { extractStructuredDocumentText };
