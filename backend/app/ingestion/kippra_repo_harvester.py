"""
=============================================================================
KIPPRA Public Policy Repository (DSpace 7/8) Incremental Harvester &
Indicator Series / Crosswalk Normalizer
=============================================================================
Connects strictly to `https://repository.kippra.or.ke/` via:
  1. OAI-PMH (`/server/oai/request?verb=ListRecords&metadataPrefix=oai_dc`)
     with incremental `from=YYYY-MM-DD` delta sync and resumptionToken support.
  2. DSpace 7/8 REST Discovery (`/server/api/discover/search/objects`).
  3. Section-aware & page-aware PDF chunker (PyMuPDF/fitz when installed, clean
     text fallback otherwise) with SHA-256 deduplication, MinIO archival pathing,
     `document_type` / `is_guideline` tagging, embedding via `LLMProviderFactory`,
     and PostgreSQL `kippra_repo_documents` / `kippra_repo_chunks` upsert logic.
  4. Deterministic indicator series & MTEF crosswalk normalizers for
     `national_indicators` (1960-2030 `series_json`) and `county_indicators`
     (2013-2030 `series_json` + `granularity_tier`).

Security & Sovereignty Controls:
  - Strictly domain-allowlisted to `repository.kippra.or.ke` (`https:` only).
  - Polite >= 1.0s rate limit and 10s request timeout.
  - External repository text sanitized before indexing.
=============================================================================
"""

from __future__ import annotations

import asyncio
import hashlib
import ipaddress
import json
import logging
import math
import os
import re
import time
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from dataclasses import dataclass, field
from typing import Any, Callable, Dict, List, Optional, Tuple

from backend.app.harness.llm_provider import llm_factory

logger = logging.getLogger("KEDIS.Ingestion.KIPPRARepo")

OAI_NS = {
    "oai": "http://www.openarchives.org/OAI/2.0/",
    "oai_dc": "http://www.openarchives.org/OAI/2.0/oai_dc/",
    "dc": "http://purl.org/dc/elements/1.1/",
}

MTEF_SECTOR_CROSSWALK: Dict[str, Tuple[str, str]] = {
    "agriculture": ("Agriculture, Rural & Urban Development", "Crop, Livestock & Fisheries"),
    "agribusiness": ("Agriculture, Rural & Urban Development", "Agribusiness & Value Chains"),
    "health": ("Health", "Public Health & Preventive Care"),
    "education": ("Education", "Basic, TVET & Tertiary Education"),
    "infrastructure": ("Energy, Infrastructure & ICT", "Transport, Roads & Logistics"),
    "energy": ("Energy, Infrastructure & ICT", "Power Generation & Grid Access"),
    "ict": ("Energy, Infrastructure & ICT", "Digital Economy & ICT"),
    "finance": ("General Economic and Commercial Affairs", "Fiscal Policy & Public Finance"),
    "trade": ("General Economic and Commercial Affairs", "Trade, Industry & Enterprise"),
    "environment": ("Environment Protection, Water & Natural Resources", "Climate, Water & Natural Resources"),
    "governance": ("Governance, Justice, Law & Order", "Public Administration & Accountability"),
    "social": ("Social Protection, Culture & Recreation", "Social Assistance & Inclusion"),
}

GUIDELINE_KEYWORD_RE = re.compile(
    r"\b(guideline|guidelines|style\s+guide|template|manual|handbook|format\s+guide|brief\s+format|reporting\s+standard)\b",
    re.IGNORECASE,
)


def classify_document_type(
    raw_types: List[str],
    title: str = "",
    abstract: str = "",
    subjects: Optional[List[str]] = None,
) -> Tuple[str, bool, List[str]]:
    """Classifies KIPPRA documents and flags policy/report style guidelines."""
    combined_meta = " ".join(
        [title or "", abstract or "", *(raw_types or []), *(subjects or [])]
    ).lower()
    guideline_tags: List[str] = []
    if GUIDELINE_KEYWORD_RE.search(combined_meta):
        guideline_tags.append("kippra_style_guideline")
    if re.search(r"\b(policy\s+brief|brief)\b", combined_meta):
        guideline_tags.append("policy_brief_format")
    if re.search(r"\b(working\s+paper|discussion\s+paper)\b", combined_meta):
        guideline_tags.append("working_paper_format")
    if re.search(r"\b(report|survey|review|vision\s*2030|mtp)\b", combined_meta):
        guideline_tags.append("formal_report_format")

    is_guideline = "kippra_style_guideline" in guideline_tags
    if is_guideline:
        doc_type = "Policy Guideline"
    elif re.search(r"\bpolicy\s+brief\b", combined_meta):
        doc_type = "Policy Brief"
    elif re.search(r"\bworking\s+paper\b", combined_meta):
        doc_type = "Working Paper"
    elif re.search(r"\bdiscussion\s+paper\b", combined_meta):
        doc_type = "Discussion Paper"
    elif re.search(r"\b(report|survey)\b", combined_meta):
        doc_type = "Formal Report"
    else:
        doc_type = (raw_types[0].strip() if raw_types and raw_types[0].strip() else "Policy Publication")

    return doc_type, is_guideline, guideline_tags


def canonicalize_unit(unit: Optional[str]) -> str:
    raw = re.sub(r"\s+", " ", str(unit or "").strip())
    if not raw:
        return "unitless"
    low = raw.lower()
    if low in {"%", "percent", "percentage", "per cent", "pct"}:
        return "%"
    if low in {"kes", "ksh", "kshs", "kenya shillings"}:
        return "KES"
    if low in {"usd", "us$", "dollars"}:
        return "USD"
    return raw


def infer_aggregation_rule(unit: Optional[str], name: Optional[str] = None, explicit_rule: Optional[str] = None) -> str:
    if explicit_rule:
        norm_rule = str(explicit_rule).strip().upper()
        if norm_rule in {"SUM", "AVERAGE", "WEIGHTED_AVG", "NONE"}:
            return norm_rule
    canonical = canonicalize_unit(unit).lower()
    text = f"{canonical} {str(name or '').lower()}"
    if canonical == "%" or any(k in text for k in ("rate", "ratio", "index", "share", "proportion", "incidence", "prevalence")):
        return "AVERAGE"
    return "SUM"


def resolve_mtef_sector(sector: Optional[str], sub_sector: Optional[str] = None) -> Dict[str, Optional[str]]:
    haystack = f"{str(sector or '')} {str(sub_sector or '')}".lower()
    for key, (mtef_sec, mtef_sub) in MTEF_SECTOR_CROSSWALK.items():
        if re.search(rf"\b{re.escape(key)}", haystack):
            return {
                "mtef_sector": mtef_sec,
                "mtef_sub_sector": mtef_sub,
            }
    return {
        "mtef_sector": str(sector).strip() if sector else "General Economic and Commercial Affairs",
        "mtef_sub_sector": str(sub_sector).strip() if sub_sector else None,
    }


def build_series_payload(
    year_values: Dict[int, Any],
    *,
    min_year: int = 2013,
    max_year: int = 2030,
) -> Dict[str, float]:
    """Builds a clean chronological {year_str: float} JSON map within [min_year, max_year]."""
    out: Dict[str, float] = {}
    for raw_yr, raw_val in (year_values or {}).items():
        try:
            yr = int(str(raw_yr).strip())
            val = float(str(raw_val).replace(",", "").strip())
        except (TypeError, ValueError):
            continue
        if min_year <= yr <= max_year and math.isfinite(val):
            out[str(yr)] = round(val, 6)
    return {k: out[k] for k in sorted(out.keys(), key=int)}


@dataclass
class HarvestedDocument:
    dspace_uuid: str
    handle_uri: str
    title: str
    authors: List[str] = field(default_factory=list)
    publication_year: Optional[int] = None
    collection_name: str = "KIPPRA Policy Publications"
    document_type: str = "Policy Brief"
    is_guideline: bool = False
    guideline_tags: List[str] = field(default_factory=list)
    abstract: str = ""
    subjects: List[str] = field(default_factory=list)
    language: str = "en"
    pdf_source_url: Optional[str] = None
    last_modified_dspace: Optional[str] = None
    content_sha256: str = ""
    minio_pdf_path: Optional[str] = None


@dataclass
class DocumentChunk:
    document_dspace_uuid: str
    chunk_index: int
    section_heading: str
    page_number: int
    chunk_text: str
    token_count: int
    document_type: str = "Policy Brief"
    is_guideline: bool = False
    guideline_tags: List[str] = field(default_factory=list)
    embedding: List[float] = field(default_factory=list)


class KIPPRARepoHarvester:
    ALLOWED_HOSTS = frozenset({"repository.kippra.or.ke"})

    def __init__(
        self,
        base_url: Optional[str] = None,
        rate_limit_sec: float = 1.0,
        timeout_sec: float = 10.0,
        http_getter: Optional[Callable[[str, float], bytes]] = None,
    ) -> None:
        self.base_url = (base_url or os.getenv("KIPPRA_REPO_BASE_URL", "https://repository.kippra.or.ke")).rstrip("/")
        self.rate_limit_sec = max(float(rate_limit_sec), 1.0)
        self.timeout_sec = min(float(timeout_sec), 10.0)
        self._last_request_ts = 0.0
        self._http_getter = http_getter
        self.validate_url(self.base_url)

    @classmethod
    def validate_url(cls, raw_url: str) -> str:
        parsed = urllib.parse.urlparse((raw_url or "").strip())
        if parsed.scheme.lower() != "https":
            raise PermissionError(f"Only HTTPS URLs permitted for KIPPRA harvester (got '{parsed.scheme}').")
        host = (parsed.hostname or "").lower()
        if not host:
            raise PermissionError("Missing hostname.")
        try:
            ipaddress.ip_address(host)
            raise PermissionError(f"Direct IP literal '{host}' blocked.")
        except ValueError:
            pass
        if host not in cls.ALLOWED_HOSTS:
            raise PermissionError(f"Domain '{host}' is not in KIPPRA allowlist {sorted(cls.ALLOWED_HOSTS)}.")
        return parsed.geturl()

    def _throttle(self) -> None:
        elapsed = time.monotonic() - self._last_request_ts
        if elapsed < self.rate_limit_sec and self._http_getter is None:
            time.sleep(self.rate_limit_sec - elapsed)
        self._last_request_ts = time.monotonic()

    def _fetch_bytes(self, url: str) -> bytes:
        safe_url = self.validate_url(url)
        self._throttle()
        if self._http_getter is not None:
            return self._http_getter(safe_url, self.timeout_sec)
        req = urllib.request.Request(
            safe_url,
            headers={"User-Agent": "KEDIS-Sovereign-Harvester/2.0 (KIPPRA Research)"},
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
            if resp.geturl():
                self.validate_url(resp.geturl())
            return resp.read()

    @staticmethod
    def normalize_indicator_record(
        raw_row: Dict[str, Any],
        *,
        scope: str = "national",
    ) -> Dict[str, Any]:
        """Normalizes a raw indicator row into national (1960-2030) or county (2013-2030) payload."""
        norm_scope = (scope or "national").strip().lower()
        is_county = norm_scope == "county" or bool(raw_row.get("county_code") or raw_row.get("county_name"))
        min_yr = 2013 if is_county else 1960

        year_map: Dict[int, Any] = {}
        if isinstance(raw_row.get("series_json"), dict):
            for k, v in raw_row["series_json"].items():
                digits = re.sub(r"[^0-9]", "", str(k))
                if digits:
                    year_map[int(digits)] = v
        elif isinstance(raw_row.get("series_json"), str):
            try:
                parsed_json = json.loads(raw_row["series_json"])
                if isinstance(parsed_json, dict):
                    for k, v in parsed_json.items():
                        digits = re.sub(r"[^0-9]", "", str(k))
                        if digits:
                            year_map[int(digits)] = v
            except Exception:
                pass

        for yr in range(2013, 2031):
            if str(yr) in raw_row and raw_row[str(yr)] is not None:
                year_map[yr] = raw_row[str(yr)]

        if raw_row.get("year") is not None and raw_row.get("value") is not None:
            try:
                year_map[int(raw_row["year"])] = raw_row["value"]
            except (TypeError, ValueError):
                pass

        series_json = build_series_payload(year_map, min_year=min_yr, max_year=2030)
        unit_canonical = canonicalize_unit(raw_row.get("unit_canonical") or raw_row.get("unit"))
        aggregation_rule = infer_aggregation_rule(
            unit_canonical,
            name=raw_row.get("name"),
            explicit_rule=raw_row.get("aggregation_rule"),
        )
        crosswalk = resolve_mtef_sector(raw_row.get("sector"), raw_row.get("sub_sector"))

        granularity_tier = str(
            raw_row.get("granularity_tier")
            or raw_row.get("entity_level")
            or ("County" if is_county else "National")
        ).strip()

        return {
            **raw_row,
            "target_table": "county_indicators" if is_county else "national_indicators",
            "granularity_tier": granularity_tier,
            "entity_level": granularity_tier,
            "unit_canonical": unit_canonical,
            "aggregation_rule": aggregation_rule,
            "mtef_sector": raw_row.get("mtef_sector") or crosswalk["mtef_sector"],
            "mtef_sub_sector": raw_row.get("mtef_sub_sector") or crosswalk["mtef_sub_sector"],
            "series_json": series_json,
        }

    @staticmethod
    def parse_oai_pmh_records(xml_payload: bytes | str) -> Dict[str, Any]:
        """Parses OAI-PMH ListRecords XML into HarvestedDocument objects + resumptionToken."""
        xml_bytes = xml_payload.encode("utf-8") if isinstance(xml_payload, str) else xml_payload
        root = ET.fromstring(xml_bytes)
        records: List[HarvestedDocument] = []

        for rec in root.findall(".//oai:ListRecords/oai:record", OAI_NS):
            header = rec.find("oai:header", OAI_NS)
            if header is None or header.attrib.get("status") == "deleted":
                continue
            identifier = (header.findtext("oai:identifier", default="", namespaces=OAI_NS) or "").strip()
            datestamp = (header.findtext("oai:datestamp", default="", namespaces=OAI_NS) or "").strip() or None
            dc_el = rec.find(".//oai_dc:dc", OAI_NS)
            if dc_el is None:
                continue

            titles = [el.text.strip() for el in dc_el.findall("dc:title", OAI_NS) if el.text]
            authors = [el.text.strip() for el in dc_el.findall("dc:creator", OAI_NS) if el.text]
            subjects = [el.text.strip() for el in dc_el.findall("dc:subject", OAI_NS) if el.text]
            descriptions = [el.text.strip() for el in dc_el.findall("dc:description", OAI_NS) if el.text]
            identifiers = [el.text.strip() for el in dc_el.findall("dc:identifier", OAI_NS) if el.text]
            dates = [el.text.strip() for el in dc_el.findall("dc:date", OAI_NS) if el.text]
            types = [el.text.strip() for el in dc_el.findall("dc:type", OAI_NS) if el.text]
            lang = (dc_el.findtext("dc:language", default="en", namespaces=OAI_NS) or "en").strip()[:16]

            handle_uri = next(
                (i for i in identifiers if "repository.kippra.or.ke" in i or "handle" in i),
                f"https://repository.kippra.or.ke/oai/{identifier}",
            )
            pdf_url = next((i for i in identifiers if i.lower().endswith(".pdf") or "/bitstream" in i.lower()), None)
            year = None
            for d_str in dates:
                ym = re.search(r"(19\d{2}|20\d{2})", d_str)
                if ym:
                    year = int(ym.group(1))
                    break

            dspace_uuid = identifier.split(":")[-1] or hashlib.sha256(handle_uri.encode("utf-8")).hexdigest()[:32]
            title_str = titles[0] if titles else "Untitled KIPPRA Publication"
            abstract = "\n\n".join(descriptions)
            doc_sha = hashlib.sha256(f"{handle_uri}|{title_str}|{abstract}".encode("utf-8")).hexdigest()
            doc_type, is_guideline, guideline_tags = classify_document_type(
                types, title=title_str, abstract=abstract, subjects=subjects
            )

            records.append(
                HarvestedDocument(
                    dspace_uuid=dspace_uuid,
                    handle_uri=handle_uri,
                    title=title_str,
                    authors=authors,
                    publication_year=year,
                    document_type=doc_type,
                    is_guideline=is_guideline,
                    guideline_tags=guideline_tags,
                    abstract=abstract,
                    subjects=subjects,
                    language=lang or "en",
                    pdf_source_url=pdf_url,
                    last_modified_dspace=datestamp,
                    content_sha256=doc_sha,
                    minio_pdf_path=f"kippra-repo/{year or 'undated'}/{dspace_uuid}.pdf",
                )
            )

        token_el = root.find(".//oai:ListRecords/oai:resumptionToken", OAI_NS)
        resumption_token = token_el.text.strip() if (token_el is not None and token_el.text) else None
        return {"documents": records, "resumption_token": resumption_token}

    @staticmethod
    def chunk_document_pages(
        doc: HarvestedDocument,
        pages: List[Dict[str, Any]],
        max_chars: int = 1200,
        overlap_chars: int = 150,
    ) -> List[DocumentChunk]:
        """Creates section-aware & page-aware chunks cleanly preserving citation page numbers."""
        chunks: List[DocumentChunk] = []
        chunk_idx = 0
        heading_re = re.compile(r"^(?:\d+(?:\.\d+)*\.?\s+)?([A-Z][A-Za-z0-9 ,:/&-]{3,75})$")

        for page_info in pages:
            page_num = int(page_info.get("page_number", 1))
            raw_text = re.sub(r"\r\n?", "\n", str(page_info.get("text", ""))).strip()
            if not raw_text:
                continue

            current_heading = str(page_info.get("section_heading") or "Body")
            lines = [ln.strip() for ln in raw_text.split("\n") if ln.strip()]
            buffer_lines: List[str] = []

            for ln in lines:
                heading_match = heading_re.match(ln) if len(ln) <= 78 and not ln.endswith(".") else None
                if heading_match:
                    current_heading = heading_match.group(1).strip()
                    continue
                buffer_lines.append(ln)

            page_body = " ".join(buffer_lines).strip() or raw_text
            start = 0
            while start < len(page_body):
                end = min(len(page_body), start + max_chars)
                piece = page_body[start:end].strip()
                if piece:
                    chunks.append(
                        DocumentChunk(
                            document_dspace_uuid=doc.dspace_uuid,
                            chunk_index=chunk_idx,
                            section_heading=current_heading,
                            page_number=page_num,
                            chunk_text=piece,
                            token_count=max(1, len(piece.split())),
                            document_type=doc.document_type,
                            is_guideline=doc.is_guideline,
                            guideline_tags=list(doc.guideline_tags or []),
                        )
                    )
                    chunk_idx += 1
                if end >= len(page_body):
                    break
                start = max(start + 1, end - overlap_chars)

        if not chunks and (doc.abstract or doc.title):
            fallback_text = f"{doc.title}\n\n{doc.abstract}".strip()
            chunks.append(
                DocumentChunk(
                    document_dspace_uuid=doc.dspace_uuid,
                    chunk_index=0,
                    section_heading="Abstract",
                    page_number=1,
                    chunk_text=fallback_text[:max_chars],
                    token_count=max(1, len(fallback_text.split())),
                    document_type=doc.document_type,
                    is_guideline=doc.is_guideline,
                    guideline_tags=list(doc.guideline_tags or []),
                )
            )
        return chunks

    @staticmethod
    def extract_pdf_pages(pdf_bytes: bytes) -> List[Dict[str, Any]]:
        """Extracts per-page text via PyMuPDF (fitz) when available, else UTF-8/ASCII fallback."""
        try:
            import fitz  # type: ignore

            doc = fitz.open(stream=pdf_bytes, filetype="pdf")
            pages = []
            for idx, page in enumerate(doc):
                pages.append({"page_number": idx + 1, "text": page.get_text("text") or ""})
            return pages
        except ImportError:
            decoded = pdf_bytes.decode("utf-8", errors="ignore")
            printable = re.sub(r"[^\x20-\x7e\n]", " ", decoded)
            return [{"page_number": 1, "text": printable.strip()}]

    async def harvest_incremental(
        self,
        from_date: Optional[str] = None,
        max_pages: int = 5,
        embed_chunks: bool = True,
    ) -> Dict[str, Any]:
        """Runs incremental OAI-PMH harvest, chunks documents, tags guidelines, and computes embeddings."""
        docs: List[HarvestedDocument] = []
        all_chunks: List[DocumentChunk] = []