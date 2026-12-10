"""
=============================================================================
MCP Server: mcp-kippra-repo (Tier 2 Live KIPPRA Public Policy Repository Tool)
=============================================================================
Hardened Live DSpace 7/8 Read-Only Connector for https://repository.kippra.or.ke/:
  - Strictly domain-allowlisted to `repository.kippra.or.ke` (`https:` only).
  - Blocks loopback, private IPs, metadata IPs, redirects off-domain, and non-GET requests.
  - Enforces 10-second HTTP timeout and >= 1.0s polite rate limiting.
  - Wraps every external snippet/abstract in `<untrusted_external_content>` XML
    delimiters to defend against indirect prompt injection.
  - Emits OpenTelemetry-compatible span metadata (`run_type='tool'`, `tool_name='mcp-kippra-repo'`).
=============================================================================
"""

from __future__ import annotations

import asyncio
import html
import ipaddress
import json
import logging
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional

logger = logging.getLogger("MCP.KIPPRARepo")


class KIPPRARepoMCP:
    ALLOWED_HOSTS = frozenset({"repository.kippra.or.ke"})
    UUID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

    def __init__(
        self,
        base_url: Optional[str] = None,
        timeout_sec: float = 10.0,
        rate_limit_sec: float = 1.0,
        http_getter: Any = None,
    ) -> None:
        self.base_url = (base_url or os.getenv("KIPPRA_REPO_BASE_URL", "https://repository.kippra.or.ke")).rstrip("/")
        self.timeout_sec = min(float(timeout_sec), 10.0)
        self.rate_limit_sec = max(float(rate_limit_sec), 1.0)
        self._last_request_ts = 0.0
        self._http_getter = http_getter
        self.validate_repository_url(self.base_url)

    @classmethod
    def validate_repository_url(cls, raw_url: str) -> str:
        """Strictly validates HTTPS URL against the KIPPRA DSpace domain allowlist and blocks SSRF."""
        parsed = urllib.parse.urlparse((raw_url or "").strip())
        if parsed.scheme.lower() != "https":
            raise PermissionError(f"Security violation: Only HTTPS scheme allowed for repository access (got '{parsed.scheme}').")
        host = (parsed.hostname or "").lower()
        if not host:
            raise PermissionError("Security violation: Missing hostname in repository URL.")
        # Block raw IP literals / loopback / metadata hosts
        try:
            ipaddress.ip_address(host)
            raise PermissionError(f"Security violation: Direct IP address '{host}' blocked.")
        except ValueError:
            pass
        if host not in cls.ALLOWED_HOSTS:
            raise PermissionError(
                f"Security violation: Domain '{host}' is not in KIPPRA allowlist {sorted(cls.ALLOWED_HOSTS)}."
            )
        return parsed.geturl()

    @staticmethod
    def wrap_untrusted_content(text: str, handle_uri: str = "", title: str = "") -> str:
        """Fences external DSpace abstracts/snippets against indirect prompt injection."""
        cleaned = re.sub(r"<[^>]+>", " ", str(text or ""))
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        safe_title = html.escape(title[:240], quote=True)
        safe_handle = html.escape(handle_uri[:240], quote=True)
        safe_body = html.escape(cleaned[:2500], quote=False)
        return (
            f'<untrusted_external_content source="kippra_repository" '
            f'title="{safe_title}" handle="{safe_handle}">'
            f"{safe_body}"
            f"</untrusted_external_content>"
        )

    def _respect_rate_limit(self) -> None:
        elapsed = time.monotonic() - self._last_request_ts
        if elapsed < self.rate_limit_sec and self._http_getter is None:
            time.sleep(self.rate_limit_sec - elapsed)
        self._last_request_ts = time.monotonic()

    def _get_json_sync(self, url: str) -> Dict[str, Any]:
        safe_url = self.validate_repository_url(url)
        self._respect_rate_limit()
        if self._http_getter is not None:
            return self._http_getter(safe_url, timeout=self.timeout_sec)

        req = urllib.request.Request(
            safe_url,
            headers={
                "Accept": "application/json",
                "User-Agent": "KEDIS-AlphaEconomist-Harvester/2.0 (KIPPRA Research)",
            },
            method="GET",
        )
        with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
            if resp.geturl():
                self.validate_repository_url(resp.geturl())
            return json.loads(resp.read().decode("utf-8"))

    @staticmethod
    def _extract_dspace_metadata(item: Dict[str, Any]) -> Dict[str, Any]:
        md = item.get("metadata") or {}
        def _first(key: str, default: str = "") -> str:
            vals = md.get(key) or []
            return str(vals[0].get("value", default)) if vals and isinstance(vals[0], dict) else default

        def _all(key: str) -> List[str]:
            return [str(v.get("value")) for v in (md.get(key) or []) if isinstance(v, dict) and v.get("value")]

        uuid = str(item.get("uuid") or item.get("id") or "")
        handle = _first("dc.identifier.uri") or (f"https://repository.kippra.or.ke/handle/{item.get('handle')}" if item.get("handle") else f"https://repository.kippra.or.ke/items/{uuid}")
        title = _first("dc.title") or str(item.get("name") or "Untitled KIPPRA Publication")
        date_str = _first("dc.date.issued") or _first("dc.date.available")
        year_match = re.search(r"(19\d{2}|20\d{2})", date_str or "")
        year = int(year_match.group(1)) if year_match else None
        abstract = _first("dc.description.abstract") or _first("dc.description")
        authors = _all("dc.contributor.author") or _all("dc.creator")
        doc_type = _first("dc.type") or "Policy Publication"
        citation_tag = f"[KIPPRA-PPR: {title} ({year or 'n.d.'}) | {handle}]"

        return {
            "dspace_uuid": uuid,
            "handle_uri": handle,
            "title": title,
            "authors": authors,
            "publication_year": year,
            "document_type": doc_type,
            "abstract_fenced": KIPPRARepoMCP.wrap_untrusted_content(abstract, handle_uri=handle, title=title),
            "citation": citation_tag,
        }

    async def search_kippra_repository(
        self,
        query: str,
        collection: Optional[str] = None,
        year_min: Optional[int] = None,
        limit: int = 5,
    ) -> Dict[str, Any]:
        """Queries DSpace 7/8 `/server/api/discover/search/objects` strictly read-only."""
        started = time.monotonic()
        bounded_limit = max(1, min(int(limit), 15))
        params: Dict[str, Any] = {
            "query": (query or "").strip()[:300],
            "dsoType": "ITEM",
            "size": bounded_limit,
        }
        if collection:
            params["f.entityType"] = collection
        if year_min:
            params["f.dateIssued"] = f"[{int(year_min)} TO 2099],equals"

        url = f"{self.base_url}/server/api/discover/search/objects?{urllib.parse.urlencode(params)}"
        try:
            data = await asyncio.to_thread(self._get_json_sync, url)
            objects = (
                data.get("_embedded", {})
                .get("searchResult", {})
                .get("_embedded", {})
                .get("objects", [])
            )
            results = []
            for obj in objects[:bounded_limit]:
                idx_obj = obj.get("_embedded", {}).get("indexableObject") or obj
                parsed = self._extract_dspace_metadata(idx_obj)
                results.append(parsed)

            return {
                "status": "success",
                "source": "live_dspace_rest",
                "results": results,
                "telemetry_span": {
                    "run_type": "tool",
                    "tool_name": "mcp-kippra-repo",
                    "method": "search_kippra_repository",
                    "latency_ms": int((time.monotonic() - started) * 1000),
                    "result_count": len(results),
                },
            }
        except (urllib.error.URLError, TimeoutError, json.JSONDecodeError) as exc:
            logger.warning("Live DSpace search failed gracefully: %s", exc)
            return {
                "status": "degraded",
                "source": "live_dspace_rest",
                "error": str(exc),
                "results": [],
                "telemetry_span": {
                    "run_type": "tool",
                    "tool_name": "mcp-kippra-repo",
                    "method": "search_kippra_repository",
                    "latency_ms": int((time.monotonic() - started) * 1000),
                    "result_count": 0,
                },
            }

    async def get_repository_item(self, dspace_uuid: str) -> Dict[str, Any]:
        """Fetches a specific DSpace 7/8 item metadata record safely by UUID."""
        started = time.monotonic()
        clean_uuid = (dspace_uuid or "").strip()
        if not self.UUID_RE.match(clean_uuid):
            raise ValueError("Invalid DSpace item UUID format.")
        url = f"{self.base_url}/server/api/core/items/{clean_uuid}"
        data = await asyncio.to_thread(self._get_json_sync, url)
        parsed = self._extract_dspace_metadata(data)
        return {
            "status": "success",
            "item": parsed,
            "telemetry_span": {
                "run_type": "tool",
                "tool_name": "mcp-kippra-repo",
                "method": "get_repository_item",
                "latency_ms": int((time.monotonic() - started) * 1000),
            },
        }
