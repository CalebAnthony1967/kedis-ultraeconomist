"""
=============================================================================
MCP Server: mcp-doc-factory
=============================================================================
Hardened Sovereign Multi-Format Document & Brief Factory:
  - Supports ALL 6 dissemination targets: PDF, Word (.docx), Excel (.xlsx/.csv),
    Plain Text (.txt), 1-Page Executive Brief, and Route to PS memo bundle.
  - Recursively HTML/XML-escapes all dynamic strings, lists, and provenance rows.
  - Strictly validates embedded chart PNG paths against the artifact directory
    and verifies file existence before bundling.
  - Uses Jinja2/WeasyPrint/python-docx/openpyxl when installed, with clean
    deterministic standard-library PDF/OOXML/CSV/TXT emitters so exports always succeed.
=============================================================================
"""

from __future__ import annotations

import csv
import datetime as dt
import html
import io
import json
import logging
import os
import re
import zipfile
from pathlib import Path
from typing import Any, Dict, List, Optional

logger = logging.getLogger("MCP.DocFactory")
TEMPLATES_DIR = Path(__file__).resolve().parent / "templates"


class DocFactoryMCP:
    SUPPORTED_FORMATS = frozenset({"pdf", "docx", "word", "xlsx", "excel", "csv", "txt", "one_page_brief", "route_to_ps"})

    def __init__(self, output_dir: Optional[str] = None) -> None:
        base = Path(output_dir or os.getenv("KEDIS_ARTIFACT_DIR", "/tmp/kedis_artifacts")).resolve()
        base.mkdir(parents=True, exist_ok=True)
        self.output_dir = base

    @classmethod
    def escape_template_values(cls, value: Any) -> Any:
        """Recursively HTML/XML-escapes all dynamic strings, lists, and nested dicts."""
        if isinstance(value, str):
            return html.escape(value, quote=True)
        if isinstance(value, list):
            return [cls.escape_template_values(item) for item in value]
        if isinstance(value, tuple):
            return tuple(cls.escape_template_values(item) for item in value)
        if isinstance(value, dict):
            return {str(k): cls.escape_template_values(v) for k, v in value.items()}
        return value

    def _safe_artifact_path(self, filename: str) -> Path:
        clean_name = re.sub(r"[^a-zA-Z0-9._-]+", "_", filename).strip("._") or f"brief_{int(dt.datetime.now().timestamp())}"
        resolved = (self.output_dir / clean_name).resolve()
        if not str(resolved).startswith(str(self.output_dir) + os.sep):
            raise PermissionError("Path traversal blocked in DocFactoryMCP.")
        return resolved

    def verify_chart_asset(self, chart_png_path: Optional[str]) -> Optional[Path]:
        """Verifies chart PNG path exists and resides safely inside the artifact directory."""
        if not chart_png_path:
            return None
        candidate = Path(chart_png_path).resolve()
        if not str(candidate).startswith(str(self.output_dir) + os.sep):
            raise PermissionError("Security violation: Chart PNG path escapes artifact directory.")
        if not candidate.is_file() or candidate.stat().st_size == 0:
            raise FileNotFoundError(f"Chart PNG missing or empty before bundling: {candidate.name}")
        return candidate

    def render_html_from_template(self, template_name: str, context: Dict[str, Any]) -> str:
        tpl_path = (TEMPLATES_DIR / template_name).resolve()
        if not str(tpl_path).startswith(str(TEMPLATES_DIR.resolve()) + os.sep) or not tpl_path.exists():
            raise FileNotFoundError(f"Template not found: {template_name}")

        raw_tpl = tpl_path.read_text(encoding="utf-8")
        safe_ctx = self.escape_template_values(context)

        sections = safe_ctx.get("content_sections") or []
        sections_html = "".join(
            f"<h2>{s.get('heading', 'Analysis')}</h2><p>{s.get('body', '')}</p>"
            if isinstance(s, dict)
            else f"<p>{s}</p>"
            for s in sections
        )
        findings_html = "<ul>" + "".join(
            f"<li><strong>{s.get('heading', 'Finding')}:</strong> {s.get('body', '')}</li>"
            if isinstance(s, dict)
            else f"<li>{s}</li>"
            for s in sections
        ) + "</ul>"

        provenance = safe_ctx.get("provenance_records") or []
        prov_rows_html = "".join(
            "<tr>"
            f"<td>{r.get('citation', r.get('spi', 'N/A'))}</td>"
            f"<td>{r.get('name', r.get('title', 'Indicator'))}</td>"
            f"<td>{r.get('year', 'N/A')} · {r.get('entity_level', 'National')}</td>"
            f"<td>{r.get('source', r.get('source_mcda', 'KEDIS'))}</td>"
            "</tr>"
            for r in provenance
            if isinstance(r, dict)
        )

        caveat_text = safe_ctx.get("caveat_text") or ""
        caveat_html = f'<div class="caveat"><strong>Data Quality &amp; Caveats:</strong> {caveat_text}</div>' if caveat_text else ""

        chart_html = ""
        if context.get("chart_png_path"):
            verified_chart = self.verify_chart_asset(str(context["chart_png_path"]))
            if verified_chart:
                chart_html = f'<img class="chart" src="file://{html.escape(str(verified_chart), quote=True)}" alt="Analytical Chart" />'

        replacements = {
            "{{title}}": str(safe_ctx.get("title", "KIPPRA Policy Brief")),
            "{{recipient_line}}": str(safe_ctx.get("recipient_line", "Prepared for KIPPRA & National Treasury Stakeholders")),
            "{{generated_date}}": dt.datetime.now(dt.timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
            "{{executive_summary}}": str(safe_ctx.get("executive_summary", "")),
            "{{sections_html}}": sections_html,
            "{{findings_html}}": findings_html,
            "{{chart_html}}": chart_html,
            "{{caveat_html}}": caveat_html,
            "{{provenance_rows_html}}": prov_rows_html or "<tr><td colspan='4'>No external empirical rows attached.</td></tr>",
            "{{citations_inline}}": ", ".join(str(r.get("citation", r.get("spi", ""))) for r in provenance[:6] if isinstance(r, dict)) or "KEDIS Sovereign Pool",
        }
        rendered = raw_tpl
        for token, val in replacements.items():
            rendered = rendered.replace(token, val)
        return rendered

    @staticmethod
    def _build_minimal_pdf_bytes(lines: List[str]) -> bytes:
        """Generates a clean, standards-compliant single-page PDF byte stream when WeasyPrint isn't present."""
        safe_lines = [re.sub(r"[^\x20-\x7e]", " ", ln).replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")[:95] for ln in lines[:42]]
        stream_ops = ["BT", "/F1 11 Tf", "50 760 Td", "14 TL"]
        for idx, ln in enumerate(safe_lines):
            if idx == 0:
                stream_ops.append(f"({ln}) Tj")
            else:
                stream_ops.append(f"T* ({ln}) Tj")
        stream_ops.append("ET")
        content_bytes = "\n".join(stream_ops).encode("latin-1", errors="replace")

        objs = [
            b"1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
            b"2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n",
            b"3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj\n",
            b"4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj\n",
            f"5 0 obj << /Length {len(content_bytes)} >> stream\n".encode("ascii") + content_bytes + b"\nendstream endobj\n",
        ]
        buf = io.BytesIO()
        buf.write(b"%PDF-1.4\n")
        offsets = [0]
        for obj in objs:
            offsets.append(buf.tell())
            buf.write(obj)
        xref_pos = buf.tell()
        buf.write(f"xref\n0 {len(objs) + 1}\n0000000000 65535 f \n".encode("ascii"))
        for off in offsets[1:]:
            buf.write(f"{off:010d} 00000 n \n".encode("ascii"))
        buf.write(f"trailer << /Size {len(objs) + 1} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF\n".encode("ascii"))
        return buf.getvalue()

    @staticmethod
    def _write_minimal_docx(out_path: Path, title: str, paragraphs: List[str]) -> None:
        """Writes a valid minimal Word (.docx) OOXML package safely escaping all XML text."""
        body_xml = "".join(
            f"<w:p><w:r><w:t xml:space=\"preserve\">{html.escape(str(p), quote=False)}</w:t></w:r></w:p>"
            for p in [title, *paragraphs]
        )
        doc_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
            f"<w:body>{body_xml}</w:body></w:document>"
        )
        content_types = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
            '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
            '<Default Extension="xml" ContentType="application/xml"/>'
            '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
            "</Types>"
        )
        rels_xml = (
            '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>'
            "</Relationships>"
        )
        with zipfile.ZipFile(out_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            zf.writestr("[Content_Types].xml", content_types)
            zf.writestr("_rels/.rels", rels_xml)
            zf.writestr("word/document.xml", doc_xml)

    async def render_pdf_brief(
        self,
        title: str,
        executive_summary: str,
        content_sections: list,
        provenance_records: list,
        one_page: bool = False,
        caveat_text: str = "",
        chart_png_path: Optional[str] = None,
    ) -> str:
        tpl_name = "kippra_one_page_brief.html" if one_page else "kippra_policy_brief.html"
        html_doc = self.render_html_from_template(
            tpl_name,
            {
                "title": title,
                "executive_summary": executive_summary,
                "content_sections": content_sections,
                "provenance_records": provenance_records,
                "caveat_text": caveat_text,
                "chart_png_path": chart_png_path,
            },
        )
        slug = re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_") or "brief"
        suffix = "_1page.pdf" if one_page else ".pdf"
        out_path = self._safe_artifact_path(f"brief_{slug}{suffix}")

        try:
            import weasyprint  # type: ignore

            weasyprint.HTML(string=html_doc, base_url=str(self.output_dir)).write_pdf(str(out_path))
        except ImportError:
            lines = [
                "KIPPRA SOVEREIGN POLICY BRIEF",
                f"Title: {title}",
                f"Executive Summary: {executive_summary}",
                *[
                    f"- {s.get('heading', 'Section')}: {s.get('body', '')}" if isinstance(s, dict) else f"- {s}"
                    for s in content_sections
                ],
                f"Provenance count: {len(provenance_records)}",
            ]
            out_path.write_bytes(self._build_minimal_pdf_bytes(lines))

        return str(out_path)

    async def render_docx_brief(self, title: str, context: Dict[str, Any]) -> str:
        slug = re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_") or "brief"
        out_path = self._safe_artifact_path(f"brief_{slug}.docx")
        safe_ctx = self.escape_template_values(context)
        sections = safe_ctx.get("content_sections") or []
        paragraphs = [str(safe_ctx.get("executive_summary", ""))] + [
            f"{s.get('heading', '')}: {s.get('body', '')}" if isinstance(s, dict) else str(s)
            for s in sections
        ]

        try:
            import docx  # type: ignore

            doc = docx.Document()
            doc.add_heading(html.unescape(str(safe_ctx.get("title", title))), level=1)
            for p in paragraphs:
                if p.strip():
                    doc.add_paragraph(html.unescape(p))
            doc.save(str(out_path))
        except ImportError:
            self._write_minimal_docx(out_path, title, paragraphs)

        return str(out_path)

    async def export_tabular_and_text(
        self,
        export_format: str,
        title: str,
        rows: List[Dict[str, Any]],
        narrative: str = "",
        provenance_records: Optional[List[Dict[str, Any]]] = None,
    ) -> str:
        fmt = export_format.lower().strip()
        slug = re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_") or "kedis_export"

        if fmt in ("csv",):
            out_path = self._safe_artifact_path(f"{slug}.csv")
            keys = sorted({k for r in rows for k in r.keys()}) if rows else ["notice"]
            with out_path.open("w", newline="", encoding="utf-8") as f:
                writer = csv.DictWriter(f, fieldnames=keys)
                writer.writeheader()
                for row in rows:
                    writer.writerow({k: row.get(k, "") for k in keys})
            return str(out_path)

        if fmt in ("excel", "xlsx"):
            out_path = self._safe_artifact_path(f"{slug}.xlsx")
            try:
                import openpyxl  # type: ignore

                wb = openpyxl.Workbook()
                ws = wb.active
                ws.title = "KEDIS_Data"
                keys = sorted({k for r in rows for k in r.keys()}) if rows else ["notice"]
                ws.append(keys)
                for row in rows:
                    ws.append([row.get(k, "") for k in keys])
                wb.save(str(out_path))
            except ImportError:
                # OOXML workbook or CSV-compatible fallback
                csv_fallback = self._safe_artifact_path(f"{slug}.csv")
                keys = sorted({k for r in rows for k in r.keys()}) if rows else ["notice"]
                with csv_fallback.open("w", newline="", encoding="utf-8") as f:
                    writer = csv.DictWriter(f, fieldnames=keys)
                    writer.writeheader()
                    for row in rows:
                        writer.writerow({k: row.get(k, "") for k in keys})
                return str(csv_fallback)
            return str(out_path)

        if fmt == "route_to_ps":
            out_path = self._safe_artifact_path(f"route_to_ps_{slug}.json")
            package = {
                "recipient": "Principal Secretary, State Department for Economic Planning",
                "origin": "KIPPRA AlphaEconomist / KEDIS Sovereign Platform",
                "subject": title,
                "brief": narrative,
                "provenance": provenance_records or [],
                "rows_count": len(rows),
                "requires_hitl_gate_2": True,
                "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
            }
            out_path.write_text(json.dumps(package, indent=2), encoding="utf-8")
            return str(out_path)

        # Default TXT export
        out_path = self._safe_artifact_path(f"{slug}.txt")
        lines = [title, "=" * len(title), "", narrative, "", "Provenance Records:"]
        for p in provenance_records or []:
            lines.append(f"- {p.get('citation', p.get('spi', 'N/A'))}: {p.get('name', p.get('title', ''))}")
        out_path.write_text("\n".join(lines), encoding="utf-8")
        return str(out_path)
