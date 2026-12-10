"""
=============================================================================
KEDIS 5-Way Semantic Intent & Knowledge Source Router + Route-Aware Scorer
=============================================================================
Prevents keyword traps (e.g., "what is your name?" -> SQL lookup -> 25% grounded)
by classifying every user turn BEFORE any SQL or vector query executes into one
of 5 canonical routes:
  1. CONVERSATIONAL_OR_IDENTITY  (zero DB/RAG queries; Reasoning / Identity)
  2. ECONOMIC_THEORY             (parametric macro/econometric theory)
  3. POLICY_RAG                  (KIPPRA Repository + Kenyan policy briefs)
  4. EMPIRICAL_SQL               (KEDIS indicators / PostGIS / Sandbox)
  5. HYBRID_SYNTHESIS            (Parallel POLICY_RAG + EMPIRICAL_SQL + Exports)
=============================================================================
"""

from __future__ import annotations

import logging
import re
from typing import Any, Dict, List, Optional

from backend.app.harness.llm_provider import llm_factory

logger = logging.getLogger("KEDIS.Harness.Router")

ROUTE_CONVERSATIONAL = "CONVERSATIONAL_OR_IDENTITY"
ROUTE_THEORY = "ECONOMIC_THEORY"
ROUTE_POLICY_RAG = "POLICY_RAG"
ROUTE_EMPIRICAL_SQL = "EMPIRICAL_SQL"
ROUTE_HYBRID = "HYBRID_SYNTHESIS"

VALID_ROUTES = frozenset({
    ROUTE_CONVERSATIONAL,
    ROUTE_THEORY,
    ROUTE_POLICY_RAG,
    ROUTE_EMPIRICAL_SQL,
    ROUTE_HYBRID,
})

ROUTE_TRACE_LABELS = {
    ROUTE_CONVERSATIONAL: "Reasoning / Identity",
    ROUTE_THEORY: "Economic Theory / Methodology",
    ROUTE_POLICY_RAG: "KIPPRA Policy RAG",
    ROUTE_EMPIRICAL_SQL: "Verified Empirical SQL",
    ROUTE_HYBRID: "Hybrid Policy + Empirical Synthesis",
}


class SemanticIntentRouter:
    IDENTITY_RE = re.compile(
        r"\b(what is your name|who are you|what are you|"
        r"(?:who built|who created|introduce)\s+(?:you|yourself|alphaeconomist|kedis)|"
        r"what can you do|how do you work|jina lako|wewe ni nani|"
        r"hi|hello|hey|habari|jambo|good morning|good afternoon|good evening|thank you|thanks|asante)\b",
        re.IGNORECASE,
    )

    THEORY_RE = re.compile(
        r"\b(phillips curve|okun'?s law|keynesian|monetarism|fiscal multiplier|taylor rule|"
        r"gini coefficient|herfindahl|fay[- ]herriot|small area estimation|difference[- ]in[- ]differences|"
        r"hausman test|stationarity|adf test|kpss|moran'?s i|getis[- ]ord|ols assumptions|"
        r"heteroskedasticity|what is (inflation|gdp|monetary policy|fiscal consolidation|stagflation))\b",
        re.IGNORECASE,
    )

    METHODOLOGY_EXPLAIN_RE = re.compile(
        r"\bhow\s+(?:do|did|have)\s+you\s+(?:analy[sz]e|compute|calculate|process|model|derive)\b",
        re.IGNORECASE,
    )

    POLICY_DOC_RE = re.compile(
        r"\b(policy\s+briefs?|vision\s+2030|mtp\s*(?:iv|4|iii|3)|beta|bottom[- ]up\s+economic|"
        r"kenya\s+economic\s+reports?|discussion\s+papers?|working\s+papers?|cidp|adp|"
        r"fiscal\s+strategy\s+papers?|budget\s+policy\s+statements?|bps|finance\s+act|"
        r"devolution\s+policy|public\s+policy\s+repository|statutory\s+mandate|parliamentary\s+act)\b",
        re.IGNORECASE,
    )

    POLICY_RAG_RE = re.compile(
        r"\b(policy\s+briefs?|kippra\b[^.?!\n]{0,40}\b(?:reports?|papers?|briefs?|publications?|documents?|stud(?:y|ies)|repository|research|recommendations?|frameworks?)|"
        r"vision\s+2030|mtp\s*(?:iv|4|iii|3)|beta|bottom[- ]up\s+economic|"
        r"kenya\s+economic\s+reports?|discussion\s+papers?|working\s+papers?|cidp|adp|"
        r"fiscal\s+strategy\s+papers?|budget\s+policy\s+statements?|bps|finance\s+act|"
        r"devolution\s+policy|public\s+policy\s+repository|statutory\s+mandate|parliamentary\s+act)\b",
        re.IGNORECASE,
    )

    EMPIRICAL_RE = re.compile(
        r"\b(rate|value|figure|percent|percentage|how many|how much|indicators?|trend|compare|"
        r"rank|table|chart|graph|map|choropleth|hotspot|regression|ols|panel|forecast|projection|"
        r"correlat\w*|pearson|elasticity|poverty|unemployment|employment|income|literacy|sanitation|immuniz\w*|"
        r"analy[sz]e|summary|statistics|data|output|megawatt|mw|capacity|coverage|attendance|births?|"
        r"cpi|inflation|gdp|debt|revenue|osr|mortality|enrolment|enrollment|completion|yield|county|ward|sub[- ]county|"
        r"20\d{2}|19\d{2})\b",
        re.IGNORECASE,
    )

    RAW_EXPORT_RE = re.compile(
        r"\bexport\b.*\b(pdf|word|docx|excel|xlsx|csv|txt)\b",
        re.IGNORECASE,
    )

    BRIEF_SYNTHESIS_RE = re.compile(
        r"\b(1[- ]?page brief|one[- ]?page|route to ps|principal secretary|draft .*brief|"
        r"implications|recommendations|align with)\b",
        re.IGNORECASE,
    )

    ALL_COUNTIES_LOWER = (
        "nairobi", "mombasa", "kisumu", "nakuru", "kiambu", "meru", "kilifi",
        "uasin gishu", "machakos", "kajiado", "turkana", "garissa", "mandera",
        "wajir", "kwale", "lamu", "tana river", "taita taveta", "nyeri", "kakamega",
        "bungoma", "busia", "siaya", "homa bay", "migori", "kisii", "nyamira",
        "kericho", "bomet", "nandi", "baringo", "laikipia", "narok", "murang'a",
        "muranga", "nyandarua", "kirinyaga", "embu", "kitui", "makueni",
        "tharaka-nithi", "tharaka nithi", "marsabit", "isiolo", "samburu",
        "trans nzoia", "elgeyo marakwet", "west pokot", "vihiga",
    )

    @classmethod
    def _has_county_mention(cls, lower: str) -> bool:
        normalized = re.sub(r"[/\-']+", " ", lower)
        normalized = re.sub(r"\s+", " ", normalized)
        for county in cls.ALL_COUNTIES_LOWER:
            county_norm = re.sub(r"[/\-']+", " ", county)
            if re.search(rf"\b{re.escape(county_norm)}\b", normalized):
                return True
        return False

    @classmethod
    def classify_deterministic(cls, query: str, attached_files: Optional[List[str]] = None) -> Dict[str, Any]:
        q = (query or "").strip()
        lower = q.lower()
        has_raw_export = bool(cls.RAW_EXPORT_RE.search(q))
        has_brief_synth = bool(cls.BRIEF_SYNTHESIS_RE.search(q))
        wants_export = has_raw_export or has_brief_synth

        if attached_files:
            return {
                "route": ROUTE_EMPIRICAL_SQL,
                "reason": "Sandbox attachment present in UI scope",
                "admin_tier": "Sandbox",
                "wants_export": wants_export,
            }

        q_emp_check = re.sub(r"\bvision\s+2030\b", "vision_framework", q, flags=re.IGNORECASE)
        has_county_mention = cls._has_county_mention(lower)
        has_location_info = bool(re.search(r"\b(location|located|headquarters|office|address|capital)\b", lower))
        has_policy_doc = bool(cls.POLICY_DOC_RE.search(q))
        has_policy = bool(cls.POLICY_RAG_RE.search(q))
        has_theory = bool(cls.THEORY_RE.search(q))
        is_pure_repo_search = bool(
            has_policy
            and re.search(r"\b(search|find|fetch|lookup|look up|list|show|get|what\s+does\s+kippra)\b", lower)
            and not re.search(
                r"\b(rate|value|figure|percent|percentage|trend|compare|regression|ols|panel|forecast|"
                r"correlation|chart|graph|map|19\d{2}|20\d{2}|county|ward|sub[- ]county)\b",
                q_emp_check,
                re.IGNORECASE,
            )
            and not has_county_mention
        )
        has_empirical = False if is_pure_repo_search else (
            bool(cls.EMPIRICAL_RE.search(q_emp_check))
            or (has_county_mention and not has_location_info and not has_theory and not cls.IDENTITY_RE.search(q))
        )

        # Rule 1: Conversational / Identity (never run SQL; allow "KIPPRA" institution mentions without doc requests)
        if cls.IDENTITY_RE.search(q) and not has_empirical and not has_policy_doc:
            return {
                "route": ROUTE_CONVERSATIONAL,
                "reason": "Conversational greeting or identity/capability query",
                "admin_tier": "None",
                "wants_export": False,
            }

        # Rule 1b: Methodology Explanation ("How do you analyze that data?")
        if cls.METHODOLOGY_EXPLAIN_RE.search(q) and not re.search(r"\b(19\d{2}|20\d{2})\b", lower):
            return {
                "route": ROUTE_THEORY,
                "reason": "Methodology and analytical workflow explanation inquiry",
                "admin_tier": "None",
                "wants_export": False,
            }

        # Rule 2: Hybrid Synthesis (combines policy frameworks/brief synthesis with empirical data; keep raw CSV/PDF exports on EMPIRICAL_SQL)
        if (has_policy and has_empirical) or (has_brief_synth and (has_empirical or has_policy)):
            return {
                "route": ROUTE_HYBRID,
                "reason": "Cross-domain synthesis combining empirical data and policy analysis/briefs",
                "admin_tier": cls._infer_tier(lower),
                "wants_export": wants_export,
            }

        # Rule 3: Economic Theory / Methodology (conceptual, no specific year/county series needed)
        if has_theory and not re.search(r"\b(19\d{2}|20\d{2}|mombasa|nairobi|kisumu|nakuru|county|ward|latest|current)\b", lower):
            return {
                "route": ROUTE_THEORY,
                "reason": "Conceptual economic theory or econometric methodology inquiry",
                "admin_tier": "None",
                "wants_export": False,
            }

        # Rule 4: Policy RAG
        if has_policy and not has_empirical:
            return {
                "route": ROUTE_POLICY_RAG,
                "reason": "Kenyan policy framework or KIPPRA Public Policy Repository query",
                "admin_tier": cls._infer_tier(lower),
                "wants_export": wants_export,
            }

        # Rule 5: Empirical SQL / Catalog / Analytics
        if has_empirical:
            return {
                "route": ROUTE_EMPIRICAL_SQL,
                "reason": "Empirical indicator, spatial, or econometric query",
                "admin_tier": cls._infer_tier(lower),
                "wants_export": wants_export,
            }

        # Informational, location, definitional or conceptual queries -> Theory / Reasoning rather than broken SQL keyword search
        if re.search(r"\b(where|who|whom|whose|why|what|which|how|is|are|can|could|define|explain|describe|tell me about|location|located|headquarters|office|address|capital)\b", lower):
            return {
                "route": ROUTE_THEORY,
                "reason": "Open-ended informational or conceptual question routed away from naive keyword SQL",
                "admin_tier": "None",
                "wants_export": False,
            }

        return {
            "route": ROUTE_THEORY if not has_empirical else ROUTE_EMPIRICAL_SQL,
            "reason": "General knowledge query" if not has_empirical else "Default verified catalog lookup",
            "admin_tier": "None" if not has_empirical else cls._infer_tier(lower),
            "wants_export": wants_export,
        }

    @classmethod
    def _infer_tier(cls, lower: str) -> str:
        if "ward" in lower:
            return "Ward"
        if "sub-county" in lower or "subcounty" in lower or "constituency" in lower:
            return "Sub-County"
        if "county" in lower or "counties" in lower or cls._has_county_mention(lower):
            return "County"
        return "National"

    async def route(
        self,
        query: str,
        rolling_summary: str = "",
        attached_files: Optional[List[str]] = None,
        use_llm_tiebreaker: bool = False,
    ) -> Dict[str, Any]:
        decision = self.classify_deterministic(query, attached_files=attached_files)

        if use_llm_tiebreaker and decision["route"] not in (ROUTE_CONVERSATIONAL,):
            try:
                prompt = (
                    f"Classify this Kenyan economic/policy user turn into one of: "
                    f"{', '.join(sorted(VALID_ROUTES))}.\n"
                    f"Summary: {rolling_summary[:400]}\nQuery: {query}\n"
                    'Respond JSON: {"route": "...", "reason": "..."}'
                )
                llm_res = await llm_factory.generate_json(prompt=prompt, role="planner", max_tokens=160)
                candidate = str(llm_res.get("route", "")).strip().upper()
                if candidate in VALID_ROUTES:
                    decision["route"] = candidate
                    decision["reason"] = llm_res.get("reason") or decision["reason"]
            except Exception:
                pass

        route_name = decision["route"]
        decision["trace_label"] = ROUTE_TRACE_LABELS[route_name]
        decision["show_grounding_badge"] = route_name not in (ROUTE_CONVERSATIONAL, ROUTE_THEORY)
        return decision


def compute_route_aware_grounding(
    route_taken: str,
    citations_count: int = 0,
    unverified_numbers_count: int = 0,
    total_numbers_count: int = 0,
    tier_integrity_ok: bool = True,
) -> Dict[str, Any]:
    """
    Never penalizes CONVERSATIONAL_OR_IDENTITY or ECONOMIC_THEORY turns with false 25% badges.
    Enforces strict claim-vs-citation scoring on EMPIRICAL_SQL, POLICY_RAG, and HYBRID_SYNTHESIS.
    """
    trace_label = ROUTE_TRACE_LABELS.get(route_taken, "Verified Empirical SQL")
    if route_taken in (ROUTE_CONVERSATIONAL, ROUTE_THEORY):
        return {
            "trace_label": trace_label,
            "show_grounding_badge": False,
            "confidence_score": None,
            "groundedness_score": None,
        }

    if citations_count == 0:
        score = 0.25 if route_taken == ROUTE_EMPIRICAL_SQL else 0.40
    else:
        ratio = 1.0 - (unverified_numbers_count / max(total_numbers_count, 1)) if total_numbers_count > 0 else 1.0
        score = max(0.35, min(0.99, ratio * (1.0 if tier_integrity_ok else 0.80)))

    rounded = round(float(score), 2)
    return {
        "trace_label": trace_label,
        "show_grounding_badge": True,
        "confidence_score": rounded,
        "groundedness_score": rounded,
    }


intent_router = SemanticIntentRouter()
