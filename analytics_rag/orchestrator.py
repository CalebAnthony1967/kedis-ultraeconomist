"""
=============================================================================
KEDIS AlphaEconomist Scoped Analytical RAG Orchestrator
=============================================================================
Connects:
  1. Epistemic Query Planner (`EPISTEMIC_PLANNER_SYSTEM_PROMPT` + deterministic fallback)
  2. Scoped Vector/Hybrid Retrieval (`ScopedIndicatorRetriever`)
  3. Hard Abstention Gate (explicit abstention + polite portal guidance when `matched_rows == 0` or out-of-scope)
  4. Deterministic Analytics (`run_deterministic_analytics`)
  5. Grounded AlphaEconomist Synthesis (`ALPHAECONOMIST_SYSTEM_PROMPT`)
=============================================================================
"""

from __future__ import annotations

import json
import re
from typing import Any, Callable, Dict, List, Optional

from prompts.system_prompts import (
    ALPHAECONOMIST_SYSTEM_PROMPT,
    EPISTEMIC_PLANNER_SYSTEM_PROMPT,
)

from .analytics import run_deterministic_analytics
from .retrieval import ScopedIndicatorRetriever

KENYA_COUNTY_CODES: Dict[str, str] = {
    "mombasa": "001", "kwale": "002", "kilifi": "003", "tana river": "004",
    "lamu": "005", "taita taveta": "006", "taita/taveta": "006", "garissa": "007",
    "wajir": "008", "mandera": "009", "marsabit": "010", "isiolo": "011",
    "meru": "012", "tharaka nithi": "013", "tharaka-nithi": "013", "embu": "014",
    "kitui": "015", "machakos": "016", "makueni": "017", "nyandarua": "018",
    "nyeri": "019", "kirinyaga": "020", "murang'a": "021", "muranga": "021",
    "kiambu": "022", "turkana": "023", "west pokot": "024", "samburu": "025",
    "trans nzoia": "026", "uasin gishu": "027", "elgeyo marakwet": "028",
    "elgeyo/marakwet": "028", "nandi": "029", "baringo": "030", "laikipia": "031",
    "nakuru": "032", "narok": "033", "kajiado": "034", "kericho": "035",
    "bomet": "036", "kakamega": "037", "vihiga": "038", "bungoma": "039",
    "busia": "040", "siaya": "041", "kisumu": "042", "homa bay": "043",
    "migori": "044", "kisii": "045", "nyamira": "046", "nairobi": "047",
}

DOC_TITLE_STRIP_PATTERNS = (
    r"\bkenya economic report\b",
    r"\beconomic survey\b",
    r"\bvision 2030\b",
    r"\bmtp\s*(?:iv|4|iii|3)\b",
    r"\bcidp\b",
    r"\bbudget policy statement\b",
)

OUT_OF_SCOPE_WEB_PATTERNS = (
    r"\b(latest news|breaking news|stock price|share price|crypto|bitcoin|weather forecast|live rate|exchange rate today|cbr today|mpc today)\b",
    r"\b(search the web|google search|browse the web|live web)\b",
)

OFFICIAL_PORTAL_GUIDANCE: List[Dict[str, str]] = [
    {
        "label": "KIPPRA Public Policy Repository",
        "url": "https://repository.kippra.or.ke/",
        "reason": "Search KIPPRA policy briefs, working papers, discussion papers, and Kenya Economic Reports.",
    },
    {
        "label": "KNBS Data Portals",
        "url": "https://www.knbs.or.ke/data-portals/",
        "reason": "Check official Kenya National Bureau of Statistics economic surveys, CPI releases, and county statistics.",
    },
    {
        "label": "Central Bank of Kenya (CBK)",
        "url": "https://www.centralbank.go.ke/",
        "reason": "Check Monetary Policy Committee (MPC) announcements, Central Bank Rate (CBR), and current FX/Treasury bulletins.",
    },
]


def _format_guidance_markdown(reason: str, links: Optional[List[Dict[str, str]]] = None) -> str:
    portals = links if links else OFFICIAL_PORTAL_GUIDANCE
    lines = [
        f"I am abstaining from giving a numerical answer because no matching non-hidden records in `public.indicators` "
        f"could be verified for this request ({reason}).",
        "",
        "KEDIS agents operate exclusively on KEDIS datasets and the KIPPRA Public Policy Repository without live open-web search. "
        "You can look up external or unindexed information directly through these official portals:",
    ]
    for item in portals:
        label = item.get("label") or "Official Portal"
        url = item.get("url") or "https://repository.kippra.or.ke/"
        why = item.get("reason") or ""
        suffix = f" — {why}" if why else ""
        lines.append(f"- [{label}]({url}){suffix}")
    return "\n".join(lines).strip()


def _deterministic_plan(
    query: str,
    working_memory: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    q = (query or "").strip()
    lower = q.lower()
    wm = working_memory or {}

    is_out_of_scope_web = any(re.search(pat, lower) for pat in OUT_OF_SCOPE_WEB_PATTERNS)

    matched_county: Optional[str] = None
    matched_code: Optional[str] = None
    for name in sorted(KENYA_COUNTY_CODES.keys(), key=len, reverse=True):
        if re.search(rf"\b{re.escape(name)}\b", lower):
            matched_county = name.title()
            matched_code = KENYA_COUNTY_CODES[name]
            break

    # Follow-up coreference inheritance if no explicit county/national pivot
    mentions_national = bool(re.search(r"\b(national|countrywide|nationwide|all of kenya|republic)\b", lower))
    if not matched_county and not mentions_national and re.search(r"\b(it|that|there|same county)\b", lower):
        if wm.get("county_name"):
            matched_county = wm["county_name"]
            matched_code = wm.get("county_code") or KENYA_COUNTY_CODES.get(str(matched_county).lower())

    mentions_county_plural = bool(re.search(r"\b(across counties|all counties|47 counties|compare counties|rank counties|by county)\b", lower))
    if matched_county or mentions_county_plural or re.search(r"\b(ward|sub-?county)\b", lower):
        dataset_scope = "all" if (mentions_national and (matched_county or mentions_county_plural)) else "county"
    elif mentions_national or "kenya" in lower:
        dataset_scope = "national"
    else:
        dataset_scope = "all"

    # Strict entity level ONLY when explicitly demanded
    strict_entity_level: Optional[str] = None
    if re.search(r"\b(?:only at|strictly at|exclusively at)?\s*ward[- ]?(?:level|tier)\s+only\b|\bonly\s+(?:at\s+)?(?:the\s+)?ward\s+level\b", lower):
        strict_entity_level = "Ward"
    elif re.search(r"\b(?:only at|strictly at|exclusively at)?\s*sub[- ]?county[- ]?(?:level|tier)\s+only\b|\bonly\s+(?:at\s+)?(?:the\s+)?sub[- ]?county\s+level\b", lower):
        strict_entity_level = "Sub-County"
    elif re.search(r"\b(?:only at|strictly at|exclusively at)?\s*county[- ]?(?:level|tier)\s+only\b|\bonly\s+(?:at\s+)?(?:the\s+)?county\s+level\b", lower):
        strict_entity_level = "County"
    elif re.search(r"\bonly\s+(?:at\s+)?(?:the\s+)?national\s+level\b|\bnational[- ]?tier\s+only\b", lower):
        strict_entity_level = "National"

    # Year range extraction
    years = [int(y) for y in re.findall(r"\b(20\d{2}|19\d{2})\b", lower)]
    year_from = min(years) if years else None
    year_to = max(years) if years else None

    # Analysis type
    if re.search(r"\b(ols|regression|econometric|correlat|pearson|elasticity|r-?squared|slope|p-?value|t-?stat)\b", lower):
        analysis_type = "econometric"
    elif re.search(r"\b(spatial|rank|ranking|inequality|iqr|spread|disparity|across counties|across wards|compare counties|vs national)\b", lower):
        analysis_type = "spatial"
    elif re.search(r"\b(mean|median|std|standard deviation|cagr|yoy|descriptive|statistics|trend|over time|trajectory)\b", lower):
        analysis_type = "descriptive"
    else:
        analysis_type = "summary"

    # Clean metric query (never embed county names, years, or document titles)
    cleaned = lower
    for pat in DOC_TITLE_STRIP_PATTERNS:
        cleaned = re.sub(pat, " ", cleaned)
    if matched_county:
        cleaned = re.sub(rf"\b{re.escape(matched_county.lower())}\b", " ", cleaned)
    cleaned = re.sub(r"\b(20\d{2}|19\d{2})\b", " ", cleaned)
    cleaned = re.sub(
        r"\b(what|is|the|in|for|of|and|or|compare|comparison|between|across|counties|county|national|kenya|show|me|give|run|perform|do|an|a|analysis|ols|regression|econometric|spatial|descriptive|statistics|stats|trend|only|at|level|tier|from|to)\b",
        " ",
        cleaned,
    )
    metric_query = re.sub(r"\s+", " ", cleaned).strip()
    if not metric_query and wm.get("metric_query"):
        metric_query = str(wm["metric_query"])

    return {
        "intent": "OUT_OF_SCOPE_WEB" if is_out_of_scope_web else "EMPIRICAL_SQL",
        "rewritten_query": q,
        "dataset_scope": dataset_scope,
        "county_name": matched_county,
        "county_code": matched_code,
        "strict_entity_level": strict_entity_level,
        "year_from": year_from,
        "year_to": year_to,
        "analysis_type": analysis_type,
        "metric_query": metric_query,
        "indicator_id": wm.get("indicator_id") if re.search(r"\b(it|that|same indicator)\b", lower) else None,
        "use_kedis_db": not is_out_of_scope_web,
        "use_kippra_repo": False,
        "use_verified_web": False,
        "requires_out_of_scope_guidance": is_out_of_scope_web,
        "guidance_links": OFFICIAL_PORTAL_GUIDANCE if is_out_of_scope_web else [],
    }


def _build_deterministic_answer(
    *,
    query: str,
    plan: Dict[str, Any],
    retrieval: Dict[str, Any],
    analytics: Dict[str, Any],
) -> str:
    indicators = retrieval.get("indicators") or []
    desc_list = (analytics.get("descriptive") or {}).get("indicators") or []
    lines: List[str] = []

    if desc_list:
        lead = desc_list[0]
        cit = f"[SPI: {lead.get('spi') or 'N/A'} | indicator_id: {lead.get('indicator_id')} | {lead.get('scope')}]"
        basis = "historical actual" if lead.get("series_basis") == "actual" else "target/projection"
        lines.append(
            f"**{lead['name']}** ({lead['scope']}): latest {basis} value is **{lead['latest_value']} {lead['unit']}** "
            f"in **{lead['latest_year']}** (n={lead['n_obs']}, mean={lead['mean']}, median={lead['median']}, std={lead['std']}) {cit}."
        )
        if lead.get("cagr_pct") is not None:
            lines.append(f"- **Historical Growth:** CAGR = **{lead['cagr_pct']}%** | YoY Change = **{lead['yoy_change']}**")
        proj = lead.get("projection_summary") or {}
        if proj.get("n_obs", 0) > 0:
            lines.append(
                f"- **Forward Projections / Targets (>= 2025):** {proj['n_obs']} point(s) through **{proj['latest_year']}** "
                f"(target = **{proj['latest_value']} {lead['unit']}**), reported separately from historical actuals."
            )

    for ind in indicators[1:4]:
        pts = ind.get("actual_points") or ind.get("series_points") or []
        if pts:
            last = pts[-1]
            lines.append(
                f"- **{ind['name']}** ({ind['scope_label']}): {last['value']} {ind['unit']} ({last['year']}, {last['series_type']}) {ind['citation']}"
            )

    spatial = analytics.get("spatial")
    if spatial and spatial.get("unit_count", 0) >= 2:
        sum_clause = (
            f"Sum = **{spatial['total_sum_across_units']}**, "
            if spatial.get("summable_across_units") and spatial.get("total_sum_across_units") is not None
            else ""
        )
        lines.append(
            f"\n**Spatial Dispersion ({spatial['unit_count']} units):** "
            f"{sum_clause}Spread = **{spatial['spread_max_minus_min']}**, IQR = **{spatial['iqr']}**, "
            f"Top/Bottom Ratio = **{spatial['top_to_bottom_ratio']}**."
        )

    econ = analytics.get("econometric")
    if econ and econ.get("status") == "ok":
        lines.append(
            f"\n**Econometric OLS ({econ['mode']}):** n={econ['n']}, "
            f"beta0={econ['intercept_beta0']}, beta1={econ['slope_beta1']}, "
            f"SE={econ['se_beta1']}, t={econ['t_stat_beta1']}, "
            f"R^2={econ['r_squared']}, r={econ['pearson_r']}.\n"
            f"*Caveat:* {econ['caveat']}"
        )

    return "\n".join(lines).strip() or f"Retrieved {len(indicators)} matching indicator(s) for '{query}'."


class AlphaEconomistRAGOrchestrator:
    """
    End-to-end orchestrator:
      Planner -> Scoped Retrieval -> Hard Abstention Gate -> Deterministic Analytics -> Grounded Synthesis
    """

    def __init__(
        self,
        *,
        retriever: ScopedIndicatorRetriever,
        llm_planner: Optional[Callable[[str, str], str]] = None,
        llm_synthesizer: Optional[Callable[[str, str], str]] = None,
    ) -> None:
        self.retriever = retriever
        self.llm_planner = llm_planner
        self.llm_synthesizer = llm_synthesizer

    def plan_query(
        self,
        query: str,
        *,
        history: Optional[List[Dict[str, Any]]] = None,
        working_memory: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        plan = _deterministic_plan(query, working_memory=working_memory)

        if self.llm_planner is not None:
            payload = {
                "query": query,
                "history": (history or [])[-6:],
                "working_memory": working_memory or {},
            }
            try:
                raw = self.llm_planner(EPISTEMIC_PLANNER_SYSTEM_PROMPT, json.dumps(payload))
                cleaned = re.sub(r"```json|```", "", raw or "", flags=re.IGNORECASE).strip()
                parsed = json.loads(cleaned)
                if isinstance(parsed, dict):
                    for key in (
                        "intent",
                        "rewritten_query",
                        "dataset_scope",
                        "county_name",
                        "county_code",
                        "strict_entity_level",
                        "year_from",
                        "year_to",
                        "analysis_type",
                        "metric_query",
                        "indicator_id",
                        "requires_out_of_scope_guidance",
                        "guidance_links",
                    ):
                        if key in parsed and parsed[key] is not None:
                            plan[key] = parsed[key]
                    if "strict_entity_level" in parsed and parsed["strict_entity_level"] is None:
                        plan["strict_entity_level"] = None
                    plan["use_verified_web"] = False
            except Exception:
                pass

        return plan

    def answer(
        self,
        query: str,
        *,
        history: Optional[List[Dict[str, Any]]] = None,
        working_memory: Optional[Dict[str, Any]] = None,
        dataset_scope: Optional[str] = None,
        county_name: Optional[str] = None,
        county_code: Optional[str] = None,
        strict_entity_level: Optional[str] = None,
        year_from: Optional[int] = None,
        year_to: Optional[int] = None,
        analysis_type: Optional[str] = None,
        national_benchmark: Optional[float] = None,
    ) -> Dict[str, Any]:
        plan = self.plan_query(query, history=history, working_memory=working_memory)

        if dataset_scope is not None:
            plan["dataset_scope"] = dataset_scope
        if county_name is not None:
            plan["county_name"] = county_name
        if county_code is not None:
            plan["county_code"] = county_code
        if strict_entity_level is not None:
            plan["strict_entity_level"] = strict_entity_level
        if year_from is not None:
            plan["year_from"] = year_from
        if year_to is not None:
            plan["year_to"] = year_to
        if analysis_type is not None:
            plan["analysis_type"] = analysis_type

        if plan.get("requires_out_of_scope_guidance") or plan.get("intent") == "OUT_OF_SCOPE_WEB":
            reason = "request requires live open-web search or external real-time feeds outside KEDIS and the KIPPRA Repository"
            return {
                "abstained": True,
                "abstain_reason": reason,
                "answer": _format_guidance_markdown(reason, plan.get("guidance_links")),
                "plan": plan,
                "matched_rows": 0,
                "indicators": [],
                "analytics": {},
                "citations": [],
                "guidance_links": plan.get("guidance_links") or OFFICIAL_PORTAL_GUIDANCE,
            }

        retrieval = self.retriever.retrieve(
            metric_query=str(plan.get("metric_query") or ""),
            dataset_scope=str(plan.get("dataset_scope") or "all"),
            county_name=plan.get("county_name"),
            county_code=plan.get("county_code"),
            strict_entity_level=plan.get("strict_entity_level"),
            indicator_id=plan.get("indicator_id"),
            year_from=plan.get("year_from"),
            year_to=plan.get("year_to"),
        )

        # Hard Abstention Gate
        if retrieval["matched_rows"] == 0:
            reason = str(retrieval.get("abstain_reason") or "zero matching rows")
            return {
                "abstained": True,
                "abstain_reason": reason,
                "answer": _format_guidance_markdown(reason, OFFICIAL_PORTAL_GUIDANCE),
                "plan": plan,
                "matched_rows": 0,
                "indicators": [],
                "analytics": {},
                "citations": [],
                "guidance_links": OFFICIAL_PORTAL_GUIDANCE,
            }

        indicators = retrieval["indicators"]
        analytics = run_deterministic_analytics(
            indicators,
            analysis_type=str(plan.get("analysis_type") or "summary"),
            national_benchmark=national_benchmark,
        )
        citations = [ind["citation"] for ind in indicators]

        answer_text: Optional[str] = None
        if self.llm_synthesizer is not None:
            synth_context = {
                "query": query,
                "plan": plan,
                "indicators": [
                    {
                        "indicator_id": i["indicator_id"],
                        "spi": i["spi"],
                        "name": i["name"],
                        "unit": i["unit"],
                        "scope": i["scope_label"],
                        "citation": i["citation"],
                        "series_points": i["series_points"],
                    }
                    for i in indicators
                ],
                "analytics": analytics,
            }
            try:
                candidate = self.llm_synthesizer(
                    ALPHAECONOMIST_SYSTEM_PROMPT,
                    json.dumps(synth_context, indent=2),
                )
                if candidate and candidate.strip():
                    answer_text = candidate.strip()
            except Exception:
                answer_text = None

        if not answer_text:
            answer_text = _build_deterministic_answer(
                query=query,
                plan=plan,
                retrieval=retrieval,
                analytics=analytics,
            )

        return {
            "abstained": False,
            "abstain_reason": None,
            "answer": answer_text,
            "plan": plan,
            "matched_rows": retrieval["matched_rows"],
            "indicators": indicators,
            "analytics": analytics,
            "citations": citations,
        }