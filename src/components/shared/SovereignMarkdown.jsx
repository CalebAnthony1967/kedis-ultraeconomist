import React from 'react';
import ReactMarkdown from 'react-markdown';

function splitTableRow(line) {
  let trimmed = line.trim();
  if (trimmed.startsWith('|')) trimmed = trimmed.slice(1);
  if (trimmed.endsWith('|')) trimmed = trimmed.slice(0, -1);
  return trimmed.split('|').map((cell) => cell.trim());
}

function isTableSeparator(line) {
  const trimmed = line.trim();
  if (!trimmed.includes('-')) return false;
  const cells = splitTableRow(trimmed);
  return cells.length >= 2 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseMarkdownBlocks(text) {
  const lines = String(text || '').split('\n');
  const blocks = [];
  let textBuffer = [];
  let inCodeFence = false;

  const flushText = () => {
    if (textBuffer.length > 0) {
      blocks.push({ type: 'markdown', content: textBuffer.join('\n') });
      textBuffer = [];
    }
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim().startsWith('```')) {
      inCodeFence = !inCodeFence;
      textBuffer.push(line);
      i += 1;
      continue;
    }

    if (
      !inCodeFence &&
      line.includes('|') &&
      i + 1 < lines.length &&
      isTableSeparator(lines[i + 1])
    ) {
      flushText();
      const headers = splitTableRow(line);
      i += 2; // skip header & separator
      const rows = [];
      while (i < lines.length && lines[i].trim().includes('|') && lines[i].trim() !== '') {
        rows.push(splitTableRow(lines[i]));
        i += 1;
      }
      blocks.push({ type: 'table', headers, rows });
      continue;
    }

    textBuffer.push(line);
    i += 1;
  }

  flushText();
  return blocks;
}

const MARKDOWN_COMPONENTS = {
  h1: ({ children }) => (
    <h1 className="text-base font-bold font-heading text-foreground mt-3 mb-1.5 first:mt-0">
      {children}
    </h1>
  ),
  h2: ({ children }) => (
    <h2 className="text-[15px] font-semibold font-heading text-foreground mt-3.5 mb-1.5 first:mt-0">
      {children}
    </h2>
  ),
  h3: ({ children }) => (
    <h3 className="text-sm font-semibold font-heading text-foreground mt-3 mb-1 first:mt-0">
      {children}
    </h3>
  ),
  h4: ({ children }) => (
    <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mt-2.5 mb-1">
      {children}
    </h4>
  ),
  p: ({ children }) => (
    <p className="my-1.5 leading-relaxed text-foreground/90 first:mt-0 last:mb-0">
      {children}
    </p>
  ),
  ul: ({ children }) => (
    <ul className="my-2 pl-5 list-disc space-y-1.5 marker:text-primary/70">
      {children}
    </ul>
  ),
  ol: ({ children }) => (
    <ol className="my-2 pl-5 list-decimal space-y-1.5 marker:font-medium marker:text-foreground/70">
      {children}
    </ol>
  ),
  li: ({ children }) => (
    <li className="leading-relaxed pl-0.5">{children}</li>
  ),
  strong: ({ children }) => (
    <strong className="font-semibold text-foreground">{children}</strong>
  ),
  em: ({ children }) => (
    <em className="italic text-muted-foreground">{children}</em>
  ),
  blockquote: ({ children }) => (
    <blockquote className="my-2.5 border-l-2 border-primary/40 bg-slate-50/70 pl-3 py-1.5 text-slate-700 rounded-r-md">
      {children}
    </blockquote>
  ),
  code: ({ inline, children, ...props }) => {
    const text = String(children || '');
    const isBlock = !inline && text.includes('\n');
    if (isBlock) {
      return (
        <pre className="my-2.5 overflow-x-auto rounded-lg border border-border bg-slate-900 p-3 text-xs font-mono text-slate-100">
          <code {...props}>{children}</code>
        </pre>
      );
    }
    return (
      <code className="font-mono text-[12px] bg-secondary/80 text-foreground px-1.5 py-0.5 rounded">
        {children}
      </code>
    );
  },
  hr: () => <hr className="my-3 border-border/70" />,
  a: ({ href, children }) => (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="text-primary underline underline-offset-2 hover:text-primary/80"
    >
      {children}
    </a>
  ),
};

export default function SovereignMarkdown({ content, className = '' }) {
  const blocks = parseMarkdownBlocks(content);

  return (
    <div className={`space-y-2.5 text-sm leading-relaxed text-foreground/90 ${className}`}>
      {blocks.map((block, idx) => {
        if (block.type === 'table') {
          return (
            <div
              key={idx}
              className="my-2.5 overflow-x-auto rounded-xl border border-border bg-background shadow-2xs"
            >
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-border bg-slate-50/90 text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                    {block.headers.map((header, hIdx) => (
                      <th key={hIdx} className="px-3.5 py-2.5 whitespace-nowrap">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border/70">
                  {block.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-slate-50/60 transition-colors">
                      {block.headers.map((_, cIdx) => {
                        const cell = row[cIdx] ?? '—';
                        const isNumericOrCode =
                          /^[-+]?[\d,.]+%?(\*{1,3})?$/.test(
                            cell.replace(/\s*(Per cent|%|KES|USD|Million|Billion|yrs?)/gi, '').trim()
                          ) ||
                          /^(< )?0\.\d+\*{0,3}$/.test(cell.trim()) ||
                          /KEDIS-SPI/i.test(cell);
                        return (
                          <td
                            key={cIdx}
                            className={`px-3.5 py-2 align-top ${
                              isNumericOrCode ? 'font-mono tabular-nums text-slate-800' : 'text-slate-700'
                            }`}
                          >
                            {cell}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }

        return (
          <ReactMarkdown key={idx} components={MARKDOWN_COMPONENTS}>
            {block.content}
          </ReactMarkdown>
        );
      })}
    </div>
  );
}
