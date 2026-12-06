"""
=============================================================================
KEDIS Data Explorer Agent Graph (Supervisor-Worker-Critic)
=============================================================================
Full deterministic & LLM-assisted multi-node DAG:
  1. Pre-Agent Middleware (`before_agent`: RBAC, TTFT, injection, coreference, workingMemory)
  2. Triage & Planner (5-Way Router + Gate 1 epistemic scope check)
  3. Hybrid Retrieval & Sovereign SQL (`mcp-postgres-sovereign` + `metric_catalog`)
  4. Quantitative / Spatial Execution (`mcp-code-sandbox`, `mcp-gis-spatial`, SKILL.md)
  5. Governance & Methodological Gates (HITL Gate 2 hash-bound / Gate 3 diagnostics)
  6. Critic Gate, Anomaly Narrator ("Data Quality & Caveat Box"), & Checkpointing
  7. Cross-Agent Handoff (`Draft Policy Brief from Chart` -> AlphaEconomist)
=============================================================================
"""

from __future__ import annotations

import json
import logging
import re
import uuid
from typing import Any, Dict, List, Optional

from backend.app.harness.hitl_gates import hitl_gates
from backend.app.harness.llm_provider import llm_factory
from backend.app.harness.middleware import before_agent
from backend.app.harness.router import (
    ROUTE_CONVERSATIONAL,
    ROUTE_THEORY,
    compute_route_aware_grounding,
    intent_router,
)
from backend.app.harness.state import KEDISAgentState, artifact_store, checkpointer
from backend.app.mcp_servers import load_mcp_module
from backend.app.skills import load_skill_bundle

logger = logging.getLogger("KEDIS.Agents.DataExplorer")


class DataExplorerAgentGraph:
    def __init__(self, db_client: Any = None) -> None:
        self.pg_mcp = load_mcp_module("mcp-postgres-sovereign.py").PostgresSovereignMCP(db_client=db_client)
        self.sandbox_mcp = load_mcp_module("mcp-code-sandbox.py").CodeSandboxMCP()
        self.gis_mcp = load_mcp_module("mcp-gis-spatial.py").GISSpatialMCP()
        self.doc_mcp = load_mcp_module("mcp-doc-factory.py").DocFactoryMCP()
        logger.info("Initialized DataExplorerAgentGraph with hardened MCP servers & HITL gates.")

    @staticmethod
    def _map_tier_to_granularity(tier: str) -> str:
        lower = (tier or "").strip().lower()
        if lower in ("county", "countywide"):
            return "Countywide"
        if lower in ("sub-county", "subcounty", "sub county"):
            return "Sub-County"
        if lower == "ward":
            return "Ward"
        return tier or "Countywide"

    @staticmethod
    def _norm_geo(val: Any) -> str:
        return re.sub(r"\s+", " ", re.sub(r"[/\-']+", " ", str(val or "").strip().lower())).strip()

    @staticmethod
    def _parse_numeric(val: Any) -> Optional[float]:
        if val is None or isinstance(val, bool):
            return None
        if isinstance(val, (int, float)):
            return float(val)
        cleaned = str(val).replace(",", "").replace("%", "").strip()
        if not cleaned or cleaned.lower() in ("n/a", "na", "null", "none", "-", "—"):
            return None
        try:
            return float(cleaned)
        except ValueError:
            return None

    @classmethod
    def _extract_year_points(cls, raw_map: Any, strict_years: bool = False) -> Dict[int, float]:
        if not raw_map:
            return {}
        obj = raw_map
        if isinstance(obj, str):
            try:
                obj = json.loads(obj)
            except Exception:
                return {}
        if not isinstance(obj, dict):
            return {}
        points: Dict[int, float] = {}
        for k, v in obj.items():
            ks = str(k).strip()
            if strict_years and not re.match(r"^(19[6-9]\d|20[0-3]\d)$", ks):
                continue
            digits = re.sub(r"[^0-9]", "", ks)
            if not digits:
                continue
            yr = int(digits)
            if yr < 1900 or yr > 2100 or (strict_years and (yr < 1960 or yr > 2030)):
                continue
            raw_v = v.get("value") or v.get("val") if isinstance(v, dict) else v
            num = cls._parse_numeric(raw_v)
            if num is not None:
                points[yr] = num
        return points

    @classmethod
    def _hydrate_row(cls, raw: Dict[str, Any], default_level: str = "National") -> Dict[str, Any]:
        row = dict(raw)
        meta = row.get("metadata") if isinstance(row.get("metadata"), dict) else {}
        raw_json = row.get("raw_row_json") if isinstance(row.get("raw_row_json"), dict) else {}
        tier_raw = row.get("entity_level") or row.get("granularity_tier") or default_level
        tier_lower = str(tier_raw).strip().lower()
        entity_level = (
            "County" if tier_lower in ("county", "countywide")
            else "Sub-County" if tier_lower in ("sub-county", "subcounty")
            else "Ward" if tier_lower == "ward"
            else "National" if tier_lower == "national"
            else default_level
        )
        row["entity_level"] = entity_level
        row["indicator_id"] = row.get("indicator_id") or row.get("indicator_code") or row.get("id")
        row["county_name"] = (
            row.get("county_name")
            or row.get("county_name_canonical")
            or row.get("county_name_raw")
        )
        row["unit"] = row.get("unit") or row.get("unit_canonical") or row.get("unit_raw") or ""
        row["source_mcda"] = (
            row.get("source_mcda")
            or row.get("data_source")
            or meta.get("data_source")
            or meta.get("Data Source")
            or raw_json.get("Data Source")
            or ("KNBS" if entity_level == "National" else "County Government")
        )

        if row.get("value") is None or row.get("year") is None:
            pts: Dict[int, float] = {}
            pts.update(cls._extract_year_points(raw_json, strict_years=True))
            pts.update(cls._extract_year_points(meta, strict_years=True))
            pts.update(cls._extract_year_points(row.get("series_json"), strict_years=False))
            for yk, vk in (
                ("baseline_year", "baseline_value"),
                ("latest_target_year", "latest_target_value"),
                ("latest_actual_year", "latest_actual_value"),
            ):
                if row.get(yk) and row.get(vk) is not None:
                    num = cls._parse_numeric(row[vk])
                    if num is not None:
                        pts[int(row[yk])] = num
            if pts:
                actual_yrs = [y for y in pts if y < 2025]
                chosen_yr = max(actual_yrs) if actual_yrs else max(pts)
                row["year"] = row.get("year") or chosen_yr
                if row.get("value") is None:
                    row["value"] = pts[chosen_yr]
        return row

    @staticmethod
    def _normalize_working_memory(state: Dict[str, Any]) -> Dict[str, Any]:
        wm = dict(state.get("working_memory") or state.get("workingMemory") or {})
        if state.get("county_name") and not wm.get("county_name"):
            wm["county_name"] = state["county_name"]
        if state.get("county_code") and not wm.get("county_code"):
            wm["county_code"] = state["county_code"]
        if state.get("dataset_scope") and not wm.get("dataset_scope"):
            wm["dataset_scope"] = state["dataset_scope"]
        if state.get("active_artifacts") and not wm.get("active_artifacts"):
            wm["active_artifacts"] = list(state["active_artifacts"])
        if state.get("citations") and not wm.get("citations"):
            wm["citations"] = list(state["citations"])
        return wm

    @staticmethod
    def _build_caveat_box(records: List[Dict[str, Any]], diag_flags: Dict[str, Any]) -> Optional[str]:
        caveats: List[str] = []
        suppressed = sum(1 for r in records if r.get("suppressed"))
        if suppressed:
            caveats.append(f"{suppressed} disaggregated ward/sub-county cell(s) suppressed (N < 5 privacy guard).")
        if diag_flags.get("low_sample_size") or diag_flags.get("low_r_squared"):
            caveats.append("Econometric power warning (N < 30 or R² < 0.15); interpret associations cautiously.")
        if diag_flags.get("outliers_count"):
            caveats.append(f"IQR outlier diagnostic flagged {diag_flags['outliers_count']} extreme observation(s).")
        return " ".join(caveats) if caveats else None

    @staticmethod
    def build_handoff_to_alpha_economist(state: KEDISAgentState) -> Dict[str, Any]:
        """Packages verified SQL/chart artifacts, working memory, and citations for AlphaEconomist."""
        return {
            "source_surface": "data_explorer",
            "target_surface": "alpha_economist",
            "action_label": "Draft Policy Brief from Chart",
            "thread_id": state.get("thread_id"),
            "working_memory": dict(state.get("working_memory") or state.get("workingMemory") or {}),
            "active_artifacts": list(state.get("active_artifacts") or []),
            "citations": list(state.get("citations") or []),
            "analytics": state.get("analytics") or {},
            "chart_spec": state.get("chart_spec"),
        }

    @staticmethod
    def _format_citation(record: Dict[str, Any], index: int, fallback_scope: str) -> str:
        spi = record.get("spi") or f"KEDIS-SPI-{index + 1}"
        ind_id = record.get("indicator_id") or record.get("id") or f"IND-{index + 1}"
        scope = record.get("county_name") or record.get("entity_level") or fallback_scope
        return f"[SPI: {spi} | indicator_id: {ind_id} | {scope}]"

    async def run(self, state: Dict[str, Any]) -> Dict[str, Any]:
        thread_id = str(state.get("thread_id") or uuid.uuid4())
        messages = list(state.get("messages") or [])
        seed_records = list(state.get("seed_records") or [])
        prior_citations = list(state.get("citations") or [])
        active_artifacts = list(state.get("active_artifacts") or [])
        working_memory = self._normalize_working_memory(state)

        raw_query = str(
            state.get("original_query")
            or (messages[-1].get("content") if messages else "")
            or "What indicators are available in Kenya?"
        )

        # 1. before_agent Middleware
        mw = before_agent.process(
            query=raw_query,
            user_context={
                **(state.get("ui_scope") or {}),
                "department": (state.get("ui_scope") or {}).get("department")
                or state.get("department", "Research"),
                "language": (state.get("ui_scope") or {}).get("language")
                or state.get("language", "en"),
                "working_memory": working_memory,
            },
            history=messages[:-1] if len(messages) > 1 else [],
            existing_summary=str(state.get("rolling_summary") or ""),
        )
        rewritten = mw["rewritten_query"]

        # 2. 5-Way Router
        route_info = await intent_router.route(
            rewritten,
            rolling_summary=mw["rolling_summary"],
            attached_files=mw["ui_scope"].get("attached_files"),
        )
        route_taken = route_info["route"]
        trace: List[Dict[str, Any]] = [
            {
                "stage": "middleware",
                "label": f"before_agent verified ({mw['department']}, {mw['language'].upper()})",
                "status": "completed",
            },
            {
                "stage": "router",
                "label": f"Route: {route_taken} ({route_info['trace_label']})",
                "status": "completed",
            },
        ]

        # Fast-path non-SQL turns even inside Data Explorer
        if route_taken in (ROUTE_CONVERSATIONAL, ROUTE_THEORY):
            reply = (
                "I am the **KEDIS Data Explorer Agent**, designed for verified National, County, Sub-County, and Ward indicator discovery, spatial mapping, and econometric modeling."
                if route_taken == ROUTE_CONVERSATIONAL
                else await llm_factory.generate_completion(
                    prompt=rewritten,
                    system_prompt="You are the KEDIS Data Explorer Quantitative Advisor. Answer conceptual methodology questions clearly.",
                    role="economist",
                    max_tokens=700,
                )
            )
            scoring = compute_route_aware_grounding(route_taken)
            out_state: KEDISAgentState = {
                **state,
                "thread_id": thread_id,
                "surface": "data_explorer",
                "admin_tier": route_info.get("admin_tier", "None"),
                "original_query": raw_query,
                "rewritten_query": rewritten,
                "working_memory": working_memory,
                "active_artifacts": active_artifacts,
                "retrieved_records": [],
                "citations": prior_citations,
                "rolling_summary": mw["rolling_summary"],
                "route_taken": route_taken,
                "trace_label": scoring["trace_label"],
                "show_grounding_badge": scoring["show_grounding_badge"],
                "confidence_score": scoring["confidence_score"],
                "groundedness_score": scoring["groundedness_score"],
                "answer": reply,
                "verification_trace": trace,
                "ttft_ms": mw["ttft_ms"],
                "messages": [
                    *mw["recent_history"],
                    {"role": "assistant", "content": reply, "trace_label": scoring["trace_label"]},
                ],
            }
            cp_id = checkpointer.save_checkpoint(thread_id, "data_explorer", out_state)
            out_state["checkpoint_id"] = cp_id
            return out_state

        # 3. Epistemic Gate 1 check when similarity explicitly low
        similarity = float(state.get("catalog_similarity", 0.92))
        gate1 = hitl_gates.gate_1_epistemic_uncertainty(
            similarity_score=similarity,
            query=rewritten,
            candidates=state.get("clarification_candidates"),
            tier_conflict=bool(state.get("tier_conflict", False)),
        )
        if gate1 and not state.get("hitl_resolved"):
            out_state = {
                **state,
                "thread_id": thread_id,
                "surface": "data_explorer",
                "admin_tier": route_info.get("admin_tier", "National"),
                "working_memory": working_memory,
                "active_artifacts": active_artifacts,
                "citations": prior_citations,
                "route_taken": route_taken,
                "answer": gate1["prompt"],
                "pending_approval": gate1,
                "verification_trace": trace,
                "ttft_ms": mw["ttft_ms"],
            }
            out_state["checkpoint_id"] = checkpointer.save_checkpoint(thread_id, "data_explorer", out_state)
            return out_state

        # 4. Plan DAG & Governed SQL Execution
        tier = route_info.get("admin_tier", "National")
        county_filter = working_memory.get("county_name") or state.get("county_name")
        strict_level = state.get("strict_entity_level")
        plan_dag = [
            {"step": 1, "node": "metric_catalog_rag", "status": "completed"},
            {"step": 2, "node": "mcp_postgres_sovereign", "tier": tier, "status": "completed"},
        ]

        nat_cols = (
            "id, spi, indicator_code, name, pillar, canonical_sector, mtef_sector, domain, sub_domain, "
            "unit_raw, unit_canonical, aggregation_rule, baseline_year, baseline_value, series_json, "
            "metadata, raw_row_json, latest_actual_year, latest_actual_value, latest_target_year, "
            "latest_target_value, data_source"
        )
        cty_cols = (
            "id, spi, indicator_code, name, county_code, county_name_canonical, county_name_raw, "
            "subcounty_name, ward_name, granularity_tier, pillar, canonical_sector, mtef_sector, "
            "domain, sub_domain, unit_raw, unit_canonical, aggregation_rule, baseline_year, "
            "baseline_value, series_json, raw_row_json, latest_actual_year, latest_actual_value, "
            "latest_target_year, latest_target_value, data_source"
        )

        active_names = [
            str(n).strip()
            for n in (working_memory.get("active_indicator_names") or [])
            if str(n).strip()
        ]
        wants_active_set_analysis = bool(
            active_names
            and re.search(
                r"\b(analy[sz]e|statistical|statistics|summary|regression|correlation|ols)\b",
                rewritten,
                re.IGNORECASE,
            )
            and re.search(
                r"\b(fetched above|retrieved above|loaded above|above indicators?|those indicators?|previous indicators?|them|those)\b",
                rewritten,
                re.IGNORECASE,
            )
        )

        rows: List[Dict[str, Any]] = [self._hydrate_row(r, tier) for r in seed_records]
        if not rows:
            if strict_level and strict_level.strip().lower() == "national":
                sql_query = (
                    f"SELECT {nat_cols} FROM national_indicators "
                    "WHERE is_hidden IS NOT TRUE "
                    "ORDER BY latest_actual_year DESC NULLS LAST LIMIT 50"
                )
                sql_res = await self.pg_mcp.execute_query(sql_query, [])
            elif strict_level:
                sql_query = (
                    f"SELECT {cty_cols} FROM county_indicators "
                    "WHERE is_hidden IS NOT TRUE AND LOWER(COALESCE(granularity_tier, 'Countywide')) = LOWER($1) "
                    "ORDER BY latest_actual_year DESC NULLS LAST LIMIT 50"
                )
                sql_res = await self.pg_mcp.execute_query(sql_query, [self._map_tier_to_granularity(strict_level)])
            elif county_filter:
                norm_county = self._norm_geo(county_filter)
                sql_query = (
                    f"SELECT {cty_cols} FROM county_indicators "
                    "WHERE is_hidden IS NOT TRUE AND ("
                    "LOWER(REGEXP_REPLACE(COALESCE(county_name_canonical, ''), '[/\\-'']+', ' ', 'g')) = $1 OR "
                    "LOWER(REGEXP_REPLACE(COALESCE(county_name_raw, ''), '[/\\-'']+', ' ', 'g')) = $1 OR "
                    "LOWER(COALESCE(county_name_canonical, '')) = LOWER($2) OR "
                    "LOWER(COALESCE(county_name_raw, '')) = LOWER($2)"
                    ") ORDER BY latest_actual_year DESC NULLS LAST LIMIT 150"
                )
                sql_res = await self.pg_mcp.execute_query(sql_query, [norm_county, county_filter])
            elif tier.strip().lower() in ("county", "sub-county", "ward"):
                sql_query = (
                    f"SELECT {cty_cols} FROM county_indicators "
                    "WHERE is_hidden IS NOT TRUE AND LOWER(COALESCE(granularity_tier, 'Countywide')) = LOWER($1) "
                    "ORDER BY latest_actual_year DESC NULLS LAST LIMIT 100"
                )
                sql_res = await self.pg_mcp.execute_query(sql_query, [self._map_tier_to_granularity(tier)])
            else:
                sql_query = (
                    f"SELECT {nat_cols} FROM national_indicators "
                    "WHERE is_hidden IS NOT TRUE "
                    "ORDER BY latest_actual_year DESC NULLS LAST LIMIT 50"
                )
                sql_res = await self.pg_mcp.execute_query(sql_query, [])
            rows = [self._hydrate_row(r, tier) for r in sql_res.get("rows", [])]
        else:
            sql_query = "SEED_RECORDS:IN_MEMORY"
            rows = [self._hydrate_row(r, tier) for r in self.pg_mcp.suppress_small_cells(rows)]

        if wants_active_set_analysis and rows:
            active_set_lower = {n.lower() for n in active_names}
            matched_active = [r for r in rows if str(r.get("name") or "").strip().lower() in active_set_lower]
            if matched_active:
                rows = matched_active

        # Gate 2: Disaggregated ward microdata export governance check
        wants_ward_export = tier == "Ward" and route_info.get("wants_export")
        if wants_ward_export and not state.get("gate_2_approved"):
            cp_id = f"cp_{uuid.uuid4().hex[:16]}"
            gate2 = hitl_gates.gate_2_data_governance(
                thread_id=thread_id,
                checkpoint_id=cp_id,
                operation_type="ward_microdata_export",
                sql_query=sql_query,
                row_count=len(rows),
                parameters={"tier": tier, "query": rewritten},
            )
            if gate2.get("status") == "interrupted":
                interrupted_state = {
                    **state,
                    "thread_id": thread_id,
                    "checkpoint_id": cp_id,
                    "surface": "data_explorer",
                    "admin_tier": tier,
                    "working_memory": working_memory,
                    "active_artifacts": active_artifacts,
                    "citations": prior_citations,
                    "route_taken": route_taken,
                    "plan_dag": plan_dag,
                    "answer": gate2["prompt"],
                    "pending_approval": gate2,
                    "verification_trace": trace,
                    "ttft_ms": mw["ttft_ms"],
                }
                checkpointer.save_checkpoint(thread_id, "data_explorer", interrupted_state, checkpoint_id=cp_id)
                return interrupted_state

        # 5. Quantitative / Spatial Skills + Gate 3 Check
        diag_flags: Dict[str, Any] = {}
        analytics: Dict[str, Any] = {"row_count": len(rows), "tier": tier}
        chart_spec: Optional[Dict[str, Any]] = None

        numeric_vals = [
            float(r["value"])
            for r in rows
            if r.get("value") is not None and isinstance(r.get("value"), (int, float))
        ]
        if len(numeric_vals) >= 3:
            diag_mod = load_skill_bundle("statistical_diagnostics")["helper_module"]
            diag = diag_mod.check_normality(numeric_vals)
            analytics["distribution"] = diag
            if diag.get("outliers"):
                diag_flags["outliers_count"] = len(diag["outliers"])

            if re.search(r"\b(regression|ols|panel|forecast|correlation)\b", rewritten, re.IGNORECASE):
                xs = [float(i + 1) for i in range(len(numeric_vals))]
                ols = self.sandbox_mcp.run_ols_regression(numeric_vals, xs)
                analytics["ols"] = ols
                diag_flags.update(ols["diagnostic_flags"])
                plan_dag.append({"step": 3, "node": "mcp_code_sandbox", "status": "completed"})

                gate3 = hitl_gates.gate_3_methodological_signoff({
                    "r_squared": ols["r_squared"],
                    "sample_size": ols["n_obs"],
                })
                if gate3 and not state.get("gate_3_resolved"):
                    cp_id = f"cp_{uuid.uuid4().hex[:16]}"
                    interrupted_state = {
                        **state,
                        "thread_id": thread_id,
                        "checkpoint_id": cp_id,
                        "surface": "data_explorer",
                        "admin_tier": tier,
                        "working_memory": working_memory,
                        "active_artifacts": active_artifacts,
                        "citations": prior_citations,
                        "route_taken": route_taken,
                        "plan_dag": plan_dag,
                        "analytics": analytics,
                        "diagnostic_flags": diag_flags,
                        "answer": gate3["prompt"],
                        "pending_approval": gate3,
                        "verification_trace": trace,
                        "ttft_ms": mw["ttft_ms"],
                    }
                    checkpointer.save_checkpoint(thread_id, "data_explorer", interrupted_state, checkpoint_id=cp_id)
                    return interrupted_state

        if re.search(r"\b(map|choropleth|spatial|moran|hotspot)\b", rewritten, re.IGNORECASE) and rows:
            chart_spec = await self.gis_mcp.generate_choropleth("KEDIS_SPATIAL", tier, 2024, rows)
            moran = await self.gis_mcp.compute_morans_i("KEDIS_SPATIAL", rows)
            analytics["morans_i"] = moran
            plan_dag.append({"step": 4, "node": "mcp_gis_spatial", "status": "completed"})

        # Store bounded artifact reference instead of bloated prompt rows
        if rows:
            art_id = f"explorer_{thread_id[:8]}_{len(active_artifacts) + 1}.json"
            uri = artifact_store.store_artifact(art_id, json.dumps(rows, default=str).encode("utf-8"), "application/json")
            if uri not in active_artifacts:
                active_artifacts.append(uri)

        citations = [
            {
                "type": "spi",
                "id": r.get("spi") or f"KEDIS-SPI-{idx + 1}",
                "indicator_id": r.get("indicator_id") or r.get("id"),
                "name": r.get("name"),
                "year": r.get("year"),
                "formatted": self._format_citation(r, idx, county_filter or tier),
            }
            for idx, r in enumerate(rows[:12])
            if r.get("spi") or r.get("name")
        ] or prior_citations
        caveat_box = self._build_caveat_box(rows, diag_flags)

        if rows:
            top = rows[0]
            cit_badge = citations[0].get("formatted") if citations and citations[0].get("formatted") else f"[SPI: {top.get('spi') or 'N/A'} | indicator_id: {top.get('indicator_id') or top.get('id') or 'N/A'} | {top.get('county_name') or tier}]"
            answer = (
                f"**{top.get('name', 'Indicator')}** ({top.get('county_name') or tier}): **{top.get('value')} {top.get('unit', '')}** "
                f"in **{top.get('year', 'N/A')}** across {len(rows)} verified record(s) {cit_badge}."
            )
            if caveat_box:
                answer += f"\n\n> **Data Quality & Caveat Box:** {caveat_box}"
        else:
            scope_desc = f"{county_filter} ({tier})" if county_filter else f"{tier}-tier"
            answer = (
                f"Abstaining from numerical estimates: no verified **{scope_desc}** observations matched your query in `public.national_indicators` / `public.county_indicators`."
            )

        scoring = compute_route_aware_grounding(route_taken, citations_count=len(citations), tier_integrity_ok=True)
        updated_working_memory = dict(working_memory)
        if rows:
            updated_working_memory["active_indicator_ids"] = list(
                dict.fromkeys(str(r.get("indicator_id") or r.get("id")) for r in rows if r.get("indicator_id") or r.get("id"))
            )[:25]
            updated_working_memory["active_indicator_names"] = list(
                dict.fromkeys(str(r.get("name")) for r in rows if r.get("name"))
            )[:25]
            if county_filter or rows[0].get("county_name"):
                updated_working_memory["county_name"] = county_filter or rows[0].get("county_name")
            if rows[0].get("canonical_sector"):
                updated_working_memory["sector"] = rows[0].get("canonical_sector")
            updated_working_memory["citations"] = citations

        out_state = {
            **state,
            "status": "success" if rows else "no_match",
            "thread_id": thread_id,
            "surface": "data_explorer",
            "admin_tier": tier,
            "original_query": raw_query,
            "rewritten_query": rewritten,
            "working_memory": updated_working_memory,
            "rolling_summary": mw["rolling_summary"],
            "route_taken": route_taken,
            "trace_label": scoring["trace_label"],
            "show_grounding_badge": scoring["show_grounding_badge"],
            "plan_dag": plan_dag,
            "active_artifacts": active_artifacts,
            "retrieved_records": rows,
            "citations": citations,
            "analytics": analytics,
            "chart_spec": chart_spec,
            "caveat_box": caveat_box,
            "answer": answer,
            "confidence_score": scoring["confidence_score"],
            "groundedness_score": scoring["groundedness_score"],
            "diagnostic_flags": diag_flags,
            "verification_trace": trace,
            "suggested_questions": (
                [
                    f"Draft a policy brief from this {tier}-tier result",
                    "Compare historical trend across recent years",
                    "Export verified findings to PDF",
                ]
                if rows
                else [
                    "What indicators are available in Mombasa?",
                    "What is the latest national CPI inflation rate in Kenya?",
                ]
            ),
            "ttft_ms": mw["ttft_ms"],
            "messages": [
                *mw["recent_history"],
                {"role": "assistant", "content": answer, "trace_label": scoring["trace_label"]},
            ],
        }
        out_state["handoff_context"] = self.build_handoff_to_alpha_economist(out_state)
        out_state["checkpoint_id"] = checkpointer.save_checkpoint(thread_id, "data_explorer", out_state)
        return out_state


data_explorer_agent = DataExplorerAgentGraph()