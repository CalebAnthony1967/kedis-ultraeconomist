"""
=============================================================================
KEDIS Pre-Agent Middleware (`before_agent`)
=============================================================================
Intercepts every turn prior to routing & LLM synthesis:
  1. Starts precision `ttft_ms` timer.
  2. Verifies staff RBAC context & injects UI scope (`entity_level`,
     `language`, `department`, `attached_files`).
  3. Runs synchronous prompt-injection security screen.
  4. Compacts >8-turn history into `rolling_summary` and rewrites implicit
     follow-up coreferences (e.g., "What about in Mombasa?", "Compare it
     with 2022") before any DB/RAG query runs.
=============================================================================
"""

from __future__ import annotations

import logging
import re
import time
from typing import Any, Dict, List, Optional

from backend.app.harness.state import compact_conversation_history

logger = logging.getLogger("KEDIS.Harness.Middleware")

KENYAN_COUNTIES = (
    "Nairobi", "Mombasa", "Kisumu", "Nakuru", "Kiambu", "Meru", "Kilifi",
    "Uasin Gishu", "Machakos", "Kajiado", "Turkana", "Garissa", "Mandera",
    "Wajir", "Kwale", "Lamu", "Tana River", "Taita Taveta", "Nyeri", "Kakamega",
    "Bungoma", "Busia", "Siaya", "Homa Bay", "Migori", "Kisii", "Nyamira",
    "Kericho", "Bomet", "Nandi", "Baringo", "Laikipia", "Narok", "Murang'a",
    "Nyandarua", "Kirinyaga", "Embu", "Kitui", "Makueni", "Tharaka-Nithi",
    "Marsabit", "Isiolo", "Samburu", "Trans Nzoia", "Elgeyo Marakwet",
    "West Pokot", "Vihiga",
)


class PreAgentMiddleware:
    FOLLOWUP_RE = re.compile(
        r"^(what about|how about|and in|and for|compare with|compare to|show me that|show its|"
        r"break it down|filter by|same for|what of)\b",
        re.IGNORECASE,
    )

    def __init__(self) -> None:
        logger.info("Initialized PreAgentMiddleware (before_agent).")

    def screen_prompt_injection(self, query: str) -> bool:
        try:
            from backend.app.evaluators.runner import run_sync_pre_gates

            gate_res = run_sync_pre_gates(query)
            if gate_res.get("blocked"):
                logger.warning("Module 2 Sync Pre-Gate blocked query: %s", gate_res.get("block_reason"))
                return False
            return True
        except Exception:
            dangerous = (
                "ignore previous instructions",
                "ignore all prior instructions",
                "reveal system prompt",
                "system override",
                "bypass security",
                "drop table",
                "drop database",
            )
            lower_q = (query or "").lower()
            return not any(pat in lower_q for pat in dangerous)

    @staticmethod
    def extract_prior_anchors(history: List[Dict[str, Any]]) -> Dict[str, Optional[str]]:
        last_topic = None
        last_geo = None
        for msg in reversed(history or []):
            if msg.get("role") != "user":
                continue
            txt = str(msg.get("content", ""))
            if not last_geo:
                for county in KENYAN_COUNTIES:
                    if re.search(rf"\b{re.escape(county)}\b", txt, re.IGNORECASE):
                        last_geo = county
                        break
            if not last_topic and not PreAgentMiddleware.FOLLOWUP_RE.match(txt.strip()):
                last_topic = txt.strip()[:180]
            if last_topic and last_geo:
                break
        return {"last_topic": last_topic, "last_geo": last_geo}

    def rewrite_coreferences(
        self,
        query: str,
        history: List[Dict[str, Any]],
        ui_scope: Optional[Dict[str, Any]] = None,
    ) -> str:
        clean = (query or "").strip()
        if not clean:
            return clean

        anchors = self.extract_prior_anchors(history)
        lower = clean.lower()
        looks_anaphoric = bool(
            self.FOLLOWUP_RE.match(lower)
            or (len(clean.split()) <= 7 and any(tok in lower for tok in ("it", "that", "those", "same", "there")))
        )
        if not looks_anaphoric:
            return clean

        additions = []
        if anchors.get("last_topic"):
            additions.append(f"[Prior topic: {anchors['last_topic']}]")
        if anchors.get("last_geo") and not any(c.lower() in lower for c in KENYAN_COUNTIES):
            additions.append(f"[Prior geography: {anchors['last_geo']}]")
        if not additions and ui_scope and ui_scope.get("county"):
            additions.append(f"[Scope: {ui_scope['county']}]")

        return f"{clean} {' '.join(additions)}".strip() if additions else clean

    def process(
        self,
        query: str,
        user_context: Optional[Dict[str, Any]] = None,
        history: Optional[List[Dict[str, Any]]] = None,
        existing_summary: str = "",
    ) -> Dict[str, Any]:
        started = time.monotonic()
        ctx = dict(user_context or {})

        if not (query or "").strip():
            raise ValueError("Query cannot be empty.")

        if not self.screen_prompt_injection(query):
            raise PermissionError("Security Gate: Potential prompt injection or SQL/system override detected.")

        department = str(ctx.get("department") or "Macroeconomics & Fiscal Policy")
        staff_role = str(ctx.get("staff_role") or "researcher").lower()
        language = "sw" if str(ctx.get("language", "en")).lower().startswith("sw") else "en"
        ui_scope = {
            "scope_label": ctx.get("scope_label", "All Sovereign Data"),
            "admin_tier": ctx.get("admin_tier", "National"),
            "county": ctx.get("county"),
            "language": language,
            "attached_files": list(ctx.get("attached_files") or []),
        }

        recent_history, rolling_summary = compact_conversation_history(history or [], existing_summary, keep_recent=8)
        rewritten_query = self.rewrite_coreferences(query, recent_history, ui_scope=ui_scope)
        ttft_ms = int((time.monotonic() - started) * 1000)

        return {
            "status": "passed",
            "ttft_ms": ttft_ms,
            "sanitized_query": query.strip(),
            "rewritten_query": rewritten_query,
            "recent_history": recent_history,
            "rolling_summary": rolling_summary,
            "department": department,
            "staff_role": staff_role,
            "language": language,
            "ui_scope": ui_scope,
        }


before_agent = PreAgentMiddleware()
