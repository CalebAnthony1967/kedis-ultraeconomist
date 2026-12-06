"""
=============================================================================
AlphaEconomist Institutional GPT Agent Graph (4-Stage Frontier Architecture)
=============================================================================
Implements the complete 4-Stage Frontier Architecture:
  - Stage 1 (`before_agent`): Context assembly, institutional voice (EN/SW),
    8-turn memory + rolling summary + Coreference Query Rewriter + workingMemory.
  - Stage 2 (5-Way Semantic Router):
      1. CONVERSATIONAL_OR_IDENTITY  -> Zero DB/RAG calls; no 25% penalty.
      2. ECONOMIC_THEORY             -> Institutional economic theory contextualized to Kenya.
      3. POLICY_RAG                  -> Tier 1 `kippra_repo_chunks` hybrid RAG +
                                        Tier 2 `mcp-kippra-repo` fallback (< 0.72).
      4. EMPIRICAL_SQL               -> Delegates to DataExplorerAgentGraph; auto-cascades
                                        to POLICY_RAG when 0 SQL indicators match!
      5. HYBRID_SYNTHESIS            -> Parallel POLICY_RAG + EMPIRICAL_SQL + `kippra_policy_analysis`
                                        with dual `[KEDIS-SPI-*]` & `[KIPPRA-PPR: ...]` citations.
  - Stage 3: Intelligent Clarification, KIPPRA Guideline Injection & Cascade Fallback.
  - Stage 4: Route-Aware Verification Trace Scorer & Cross-Agent Handoff
    (`Analyze Deeper in Data Explorer`).
=============================================================================
"""

from __future__ import annotations

import logging
import re
import uuid
from typing import Any, Dict, List, Optional

from backend.app.agents.data_explorer.graph import DataExplorerAgentGraph
from backend.app.harness.hitl_gates import hitl_gates
from backend.app.harness.llm_provider import llm_factory
from backend.app.harness.middleware import before_agent
from backend.app.harness.router import (
    ROUTE_CONVERSATIONAL,
    ROUTE_EMPIRICAL_SQL,
    ROUTE_HYBRID,
    ROUTE_POLICY_RAG,
    ROUTE_THEORY,
    compute_route_aware_grounding,
    intent_router,
)
from backend.app.harness.state import KEDISAgentState, checkpointer
from backend.app.mcp_servers import load_mcp_module
from backend.app.skills import load_skill_bundle

logger = logging.getLogger("KEDIS.Agents.AlphaEconomist")

POLICY_DOCUMENT_REQUEST_RE = re.compile(
    r"\b(policy\s+briefs?|working\s+papers?|formal\s+reports?|executive\s+briefs?|policy\s+notes?|briefing\s+notes?|ministerial\s+briefs?)\b",
    re.IGNORECASE,
)


class AlphaEconomistAgentGraph:
    INSTITUTIONAL_CONSTITUTION = (
        "You are AlphaEconomist, the senior Institutional Economist and Policy Advisor at KIPPRA "
        "(Kenya Institute for Public Policy Research and Analysis). "
        "Maintain an objective, non-partisan analytical voice aligned with Kenya Vision 2030, MTP IV, and BETA. "
        "Answer direct questions concisely first without dumping raw tables by default. "
        "Strictly distinguish empirical KEDIS observations ([SPI: ... | indicator_id: ...]) and KIPPRA Repository evidence "
        "([KIPPRA-PPR: Title (Year), p. Page | handle]) from general economic theory, and abstain transparently "
        "when verified records do not exist."
    )

    def __init__(self, db_client: Any = None, live_repo_client: Any = None) -> None:
        self.data_explorer = DataExplorerAgentGraph(db_client=db_client)
        self.pg_mcp = self.data_explorer.pg_mcp
        self.repo_mcp = live_repo_client or load_mcp_module("mcp-kippra-repo.py").KIPPRARepoMCP()
        self.doc_mcp = self.data_explorer.doc_mcp
        logger.info("Initialized AlphaEconomistAgentGraph (4-Stage Frontier Architecture).")

    @staticmethod
    def build_handoff_to_data_explorer(state: KEDISAgentState) -> Dict[str, Any]:
        return {
            "source_surface": "alpha_economist",
            "target_surface": "data_explorer",
            "action_label": "Analyze Deeper in Data Explorer",
            "thread_id": state.get("thread_id"),
            "working_memory": dict(state.get("working_memory") or state.get("workingMemory") or {}),
            "active_artifacts": list(state.get("active_artifacts") or []),
            "citations": list(state.get("citations") or []),
            "query": state.get("rewritten_query") or state.get("original_query"),
        }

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
    def _wants_kippra_guidelines(query: str) -> bool:
        return bool(POLICY_DOCUMENT_REQUEST_RE.search(query or ""))

    async def _retrieve_kippra_guidelines(self, query: str) -> List[Dict[str, Any]]:
        """Retrieves KIPPRA policy brief, working paper, or formal report style guidelines."""
        guideline_query = f"KIPPRA policy brief working paper report structure style guidelines {query}".strip()
        try:
            embedding = await llm_factory.generate_embedding(guideline_query)
            chunks = await self.pg_mcp.search_kippra_repository_chunks(
                query=guideline_query,
                query_embedding=embedding,
                limit=4,
            )
            if chunks:
                return chunks
        except Exception:
            pass

        try:
            live_res = await self.repo_mcp.search_kippra_repository(query=guideline_query, limit=3)
            return list(live_res.get("results") or [])
        except Exception:
            return []

    @staticmethod
    def _clean_repo_query(query: str) -> str:
        cleaned = re.sub(
            r"\b(search|find|fetch|lookup|look\s+up|show|get|list|kippra|public\s+policy\s+repository|"
            r"repository|policy\s+briefs?|working\s+papers?|discussion\s+papers?|publications?|documents?|on|for|about|the)\b",
            " ",
            str(query or ""),
            flags=re.IGNORECASE,
        )
        cleaned = re.sub(r"\s+", " ", cleaned).strip()
        return cleaned if len(cleaned) >= 3 else str(query or "").strip()

    async def _run_policy_rag(
        self,
        query: str,
        seed_policy_chunks: Optional[List[Dict[str, Any]]] = None,
    ) -> Dict[str, Any]:
        """Tier 1 Local Hybrid RAG (`kippra_repo_chunks`) -> Tier 2 Live `mcp-kippra-repo` Fallback."""
        chunks: List[Dict[str, Any]] = list(seed_policy_chunks or [])
        top_score = max(
            (float(c.get("vector_score") or c.get("rrf_score") or 0.0) for c in chunks),
            default=0.0,
        )
        used_live_fallback = False
        repo_query = self._clean_repo_query(query)

        if not chunks:
            embedding = await llm_factory.generate_embedding(repo_query)
            chunks = await self.pg_mcp.search_kippra_repository_chunks(
                query=repo_query,
                query_embedding=embedding,
                limit=6,
            )
            top_score = max(
                (float(c.get("vector_score") or c.get("rrf_score") or 0.0) for c in chunks),
                default=0.0,
            )

        wants_latest = bool(re.search(r"\b(latest|recent|new|2025|2026|repository)\b", query, re.IGNORECASE))
        if not chunks or top_score < 0.72 or wants_latest:
            live_res = await self.repo_mcp.search_kippra_repository(query=repo_query, limit=4)
            live_items = live_res.get("results", [])
            if live_items:
                used_live_fallback = True
                for item in live_items:
                    chunks.append({
                        "title": item.get("title"),
                        "publication_year": item.get("publication_year"),
                        "page_number": 1,
                        "handle_uri": item.get("handle_uri"),
                        "chunk_text": item.get("abstract_fenced"),
                        "citation": item.get("citation"),
                        "source_tier": "live_dspace_mcp",
                    })

        citations = []
        for c in chunks[:8]:
            title = c.get("title") or "KIPPRA Publication"
            yr = c.get("publication_year") or "n.d."
            pg = c.get("page_number") or 1
            handle = c.get("handle_uri") or "https://repository.kippra.or.ke/"
            cit = c.get("citation") or f"[KIPPRA-PPR: {title} ({yr}), p. {pg} | {handle}]"
            citations.append({
                "type": "kippra_ppr",
                "id": cit,
                "title": title,
                "year": yr,
                "handle": handle,
            })

        return {
            "chunks": chunks,
            "citations": citations,
            "used_live_fallback": used_live_fallback,
            "top_score": top_score,
        }

    async def run(self, state: Dict[str, Any]) -> Dict[str, Any]:
        thread_id = str(state.get("thread_id") or uuid.uuid4())
        messages = list(state.get("messages") or [])
        seed_records = list(state.get("seed_records") or [])
        seed_citations = list(state.get("citations") or [])
        active_artifacts = list(state.get("active_artifacts") or [])
        working_memory = self._normalize_working_memory(state)

        raw_query = str(
            state.get("original_query")
            or (messages[-1].get("content") if messages else "")
            or "Provide macro overview"
        )

        # Stage 1: before_agent Middleware (TTFT, RBAC, injection check, coreference rewrite)
        mw = before_agent.process(
            query=raw_query,
            user_context={
                **(state.get("ui_scope") or {}),
                "department": (state.get("ui_scope") or {}).get("department")
                or state.get("department", "Policy Research"),
                "language": (state.get("ui_scope") or {}).get("language")
                or state.get("language", "en"),
                "working_memory": working_memory,
            },
            history=messages[:-1] if len(messages) > 1 else [],
            existing_summary=str(state.get("rolling_summary") or ""),
        )
        rewritten = mw["rewritten_query"]
        lang = mw["language"]
        needs_guidelines = self._wants_kippra_guidelines(raw_query) or self._wants_kippra_guidelines(rewritten)

        # Stage 2: 5-Way Semantic Intent & Knowledge Router
        route_info = await intent_router.route(
            rewritten,
            rolling_summary=mw["rolling_summary"],
            attached_files=mw["ui_scope"].get("attached_files"),
        )
        route_taken = route_info["route"]
        trace: List[Dict[str, Any]] = [
            {
                "stage": "middleware",
                "label": f"before_agent ({lang.upper()}, {mw['department']})",
                "status": "completed",
            },
            {
                "stage": "router",
                "label": f"Router: {route_taken} ({route_info['trace_label']})",
                "status": "completed",
            },
        ]

        # Route 1: CONVERSATIONAL_OR_IDENTITY (Zero DB/RAG calls)
        if route_taken == ROUTE_CONVERSATIONAL:
            answer = (
                "Jambo — mimi ni **AlphaEconomist**, mshauri wa sera za kiuchumi wa KIPPRA aliyeunganishwa na hazina ya takwimu za **KEDIS** na **KIPPRA Public Policy Repository**."
                if lang == "sw"
                else "Hello — I am **AlphaEconomist**, KIPPRA's sovereign Institutional Economist & Policy Advisor, connected to **KEDIS** empirical indicators and the **KIPPRA Public Policy Repository**."
            )
            scoring = compute_route_aware_grounding(ROUTE_CONVERSATIONAL)
            out_state: KEDISAgentState = {
                **state,
                "thread_id": thread_id,
                "surface": "alpha_economist",
                "admin_tier": route_info.get("admin_tier", "None"),
                "original_query": raw_query,
                "rewritten_query": rewritten,
                "working_memory": working_memory,
                "seed_records": seed_records,
                "active_artifacts": active_artifacts,
                "rolling_summary": mw["rolling_summary"],
                "route_taken": ROUTE_CONVERSATIONAL,
                "trace_label": scoring["trace_label"],
                "show_grounding_badge": False,
                "confidence_score": None,
                "groundedness_score": None,
                "citations": [],
                "answer": answer,
                "verification_trace": trace,
                "suggested_questions": [
                    "What is the latest national CPI inflation rate in Kenya?",
                    "Summarize recent KIPPRA policy briefs on fiscal sustainability",
                    "What indicators are available in Mombasa County?",
                ],
                "ttft_ms": mw["ttft_ms"],
                "messages": [
                    *mw["recent_history"],
                    {"role": "assistant", "content": answer, "trace_label": scoring["trace_label"]},
                ],
            }
            out_state["checkpoint_id"] = checkpointer.save_checkpoint(thread_id, "alpha_economist", out_state)
            return out_state

        # Route 2: ECONOMIC_THEORY
        if route_taken == ROUTE_THEORY:
            theory_prompt = (
                f"{self.INSTITUTIONAL_CONSTITUTION}\n"
                f"Answer this economic theory or methodology question concisely in {lang.upper()}, "
                "explicitly contextualizing how it applies to Kenya's economy and KIPPRA research.\n"
                f"Question: {rewritten}"
            )
            llm_ans = await llm_factory.generate_completion(
                prompt=theory_prompt,
                system_prompt=self.INSTITUTIONAL_CONSTITUTION,
                role="economist",
            )
            if llm_ans.startswith("[KEDIS Sovereign Fallback]"):
                llm_ans = (
                    f"**Economic Theory & Methodology Note:** Regarding *{raw_query}*, KIPPRA evaluates these "
                    "structural relationships within Kenya's dual-tier fiscal and monetary architecture (CBK inflation targeting, "
                    "National Treasury medium-term expenditure frameworks, and county-level panel heterogeneity)."
                )
            scoring = compute_route_aware_grounding(ROUTE_THEORY)
            out_state = {
                **state,
                "thread_id": thread_id,
                "surface": "alpha_economist",
                "admin_tier": route_info.get("admin_tier", "None"),
                "original_query": raw_query,
                "rewritten_query": rewritten,
                "working_memory": working_memory,
                "seed_records": seed_records,
                "active_artifacts": active_artifacts,
                "rolling_summary": mw["rolling_summary"],
                "route_taken": ROUTE_THEORY,
                "trace_label": scoring["trace_label"],
                "show_grounding_badge": False,
                "confidence_score": None,
                "groundedness_score": None,
                "citations": [],
                "answer": llm_ans,
                "verification_trace": trace,
                "suggested_questions": [
                    "Show verified KEDIS empirical indicators for this topic",
                    "Search KIPPRA Policy Briefs on this methodology",
                ],
                "ttft_ms": mw["ttft_ms"],
                "messages": [
                    *mw["recent_history"],
                    {"role": "assistant", "content": llm_ans, "trace_label": scoring["trace_label"]},
                ],
            }
            out_state["checkpoint_id"] = checkpointer.save_checkpoint(thread_id, "alpha_economist", out_state)
            return out_state

        # Route 3: POLICY_RAG
        if route_taken == ROUTE_POLICY_RAG:
            if needs_guidelines:
                load_skill_bundle("kippra_policy_analysis")
            rag = await self._run_policy_rag(rewritten, seed_policy_chunks=state.get("seed_policy_chunks"))
            guidelines = await self._retrieve_kippra_guidelines(rewritten) if needs_guidelines else []
            trace.append({
                "stage": "policy_rag",
                "label": f"Policy RAG: {len(rag['chunks'])} chunk(s){' + Live DSpace MCP' if rag['used_live_fallback'] else ''}",
                "status": "completed",
            })
            if needs_guidelines:
                trace.append({
                    "stage": "guidelines",
                    "label": f"KIPPRA Guidelines injected ({len(guidelines)} reference chunk(s))",
                    "status": "completed",
                })
            cits = rag["citations"]
            if rag["chunks"]:
                top = rag["chunks"][0]
                cit_str = cits[0]["id"] if cits else "[KIPPRA-PPR]"
                if needs_guidelines:
                    answer = (
                        f"### KIPPRA Policy Brief / Report Outline ({cit_str})\n\n"
                        f"**1. Policy Context & Evidence:** **{top.get('title', 'KIPPRA Publication')}** frames key priorities "
                        f"aligned with Vision 2030 and MTP IV ({cit_str}).\n\n"
                        f"**2. Key Findings:** {str(top.get('chunk_text', ''))[:360]}\n\n"
                        f"**3. Actionable Policy Recommendations:** Sequence implementation with target ministries/counties, "
                        "clear institutional ownership, and measurable M&E indicators."
                    )
                else:
                    answer = (
                        f"Based on **KIPPRA Public Policy Repository** evidence ({cit_str}), "
                        f"**{top.get('title', 'KIPPRA Publication')}** highlights policy priorities aligned with Vision 2030 and MTP IV.\n\n"
                        f"Excerpt: {str(top.get('chunk_text', ''))[:400]}"
                    )
            else:
                answer = "No matching KIPPRA Policy Repository documents were found locally or via live repository search."

            scoring = compute_route_aware_grounding(ROUTE_POLICY_RAG, citations_count=len(cits))
            out_state = {
                **state,
                "thread_id": thread_id,
                "surface": "alpha_economist",
                "admin_tier": route_info.get("admin_tier", "National"),
                "original_query": raw_query,
                "rewritten_query": rewritten,
                "working_memory": working_memory,
                "seed_records": seed_records,
                "active_artifacts": active_artifacts,
                "rolling_summary": mw["rolling_summary"],
                "route_taken": ROUTE_POLICY_RAG,
                "trace_label": scoring["trace_label"],
                "show_grounding_badge": True,
                "confidence_score": scoring["confidence_score"],
                "groundedness_score": scoring["groundedness_score"],
                "policy_chunks": rag["chunks"],
                "kippra_guidelines": guidelines,
                "citations": cits,
                "answer": answer,
                "verification_trace": trace,
                "suggested_questions": [
                    "Draft a 1-Page Executive Policy Brief from these findings",
                    "Cross-check with latest KEDIS empirical indicators",
                ],
                "ttft_ms": mw["ttft_ms"],
                "messages": [
                    *mw["recent_history"],
                    {"role": "assistant", "content": answer, "trace_label": scoring["trace_label"]},
                ],
            }
            out_state["handoff_context"] = self.build_handoff_to_data_explorer(out_state)
            out_state["checkpoint_id"] = checkpointer.save_checkpoint(thread_id, "alpha_economist", out_state)
            return out_state

        # Route 4 (EMPIRICAL_SQL) & Route 5 (HYBRID_SYNTHESIS)
        wants_route_ps = bool(re.search(r"\b(route to ps|principal secretary)\b", raw_query, re.IGNORECASE))
        if wants_route_ps and not state.get("gate_2_approved"):
            cp_id = f"cp_{uuid.uuid4().hex[:16]}"
            gate2 = hitl_gates.gate_2_data_governance(
                thread_id=thread_id,
                checkpoint_id=cp_id,
                operation_type="route_to_ps",
                sql_query="DISSEMINATION:ROUTE_TO_PS",
                row_count=len(seed_records),
                parameters={"query": raw_query},
            )
            if gate2.get("status") == "interrupted":
                interrupted_state = {
                    **state,
                    "thread_id": thread_id,
                    "checkpoint_id": cp_id,
                    "surface": "alpha_economist",
                    "admin_tier": route_info.get("admin_tier", "National"),
                    "working_memory": working_memory,
                    "seed_records": seed_records,
                    "active_artifacts": active_artifacts,
                    "route_taken": route_taken,
                    "answer": gate2["prompt"],
                    "pending_approval": gate2,
                    "verification_trace": trace,
                    "ttft_ms": mw["ttft_ms"],
                }
                checkpointer.save_checkpoint(thread_id, "alpha_economist", interrupted_state, checkpoint_id=cp_id)
                return interrupted_state

        # Run Data Explorer graph for verified empirical rows, forwarding workingMemory, seed_records & artifacts
        explorer_state = await self.data_explorer.run({
            **state,
            "thread_id": thread_id,
            "original_query": raw_query,
            "working_memory": working_memory,
            "workingMemory": working_memory,
            "seed_records": seed_records,
            "citations": seed_citations,
            "active_artifacts": active_artifacts,
        })
        if explorer_state.get("pending_approval"):
            return {
                **explorer_state,
                "surface": "alpha_economist",
                "working_memory": working_memory,
                "active_artifacts": active_artifacts,
            }

        emp_records = explorer_state.get("retrieved_records") or []
        emp_citations = explorer_state.get("citations") or []

        # Honest Abstention / No Match when 0 empirical rows match (zero silent Policy RAG substitution)
        if route_taken == ROUTE_EMPIRICAL_SQL and not emp_records:
            trace.append({
                "stage": "empirical_abstention",
                "label": "EMPIRICAL_SQL returned 0 rows -> honest abstention (no_match)",
                "status": "completed",
            })
            ans = (
                f"No matching empirical records were found in KEDIS sovereign tables (`national_indicators` / `county_indicators`) for your query: \"{rewritten}\". "
                "Please verify the indicator name, year, or county entity, or query the KIPPRA Public Policy Repository directly."
            )
            out_state = {
                **explorer_state,
                "surface": "alpha_economist",
                "status": "no_match",
                "admin_tier": explorer_state.get("admin_tier", route_info.get("admin_tier", "National")),
                "working_memory": working_memory,
                "active_artifacts": active_artifacts,
                "route_taken": ROUTE_EMPIRICAL_SQL,
                "trace_label": "Verified Empirical SQL (No Match)",
                "show_grounding_badge": True,
                "confidence_score": 0.30,
                "groundedness_score": 0.30,
                "retrieved_records": [],
                "citations": emp_citations,
                "answer": ans,
                "verification_trace": trace,
            }
            out_state["checkpoint_id"] = checkpointer.save_checkpoint(thread_id, "alpha_economist", out_state)
            return out_state

        # Route 5 (or policy brief/report request): HYBRID_SYNTHESIS combines EMPIRICAL_SQL + POLICY_RAG + KIPPRA Policy Skill + Guidelines
        rag_cits: List[Dict[str, Any]] = []
        policy_chunks: List[Dict[str, Any]] = []
        guidelines: List[Dict[str, Any]] = []
        if route_taken == ROUTE_HYBRID or needs_guidelines:
            load_skill_bundle("kippra_policy_analysis")
            rag = await self._run_policy_rag(rewritten, seed_policy_chunks=state.get("seed_policy_chunks"))
            policy_chunks = rag["chunks"]
            rag_cits = rag["citations"]
            if needs_guidelines:
                guidelines = await self._retrieve_kippra_guidelines(rewritten)
            trace.append({
                "stage": "hybrid_synthesis",
                "label": (
                    f"Parallel synthesis: {len(emp_records)} empirical row(s) + {len(policy_chunks)} KIPPRA repo chunk(s)"
                    + (f" + {len(guidelines)} guideline ref(s)" if needs_guidelines else "")
                ),
                "status": "completed",
            })

        all_citations = [*emp_citations, *rag_cits]
        scoring = compute_route_aware_grounding(route_taken, citations_count=len(all_citations))

        answer_parts = [explorer_state.get("answer", "")]
        if policy_chunks:
            answer_parts.append(
                f"**Policy Context ({rag_cits[0]['id'] if rag_cits else 'KIPPRA-PPR'}):** "
                f"{policy_chunks[0].get('title', 'KIPPRA Brief')} — aligns quantitative findings with Vision 2030 / MTP IV."
            )
        if needs_guidelines:
            answer_parts.append(
                "**KIPPRA Policy Format Guide:** Structure with (1) Executive Summary & Context, (2) Empirical Evidence, "
                "(3) Policy Implications, and (4) Concrete Recommendations with responsible institutions."
            )
        final_answer = "\n\n".join(p for p in answer_parts if p).strip()

        resolved_working_memory = (
            explorer_state.get("working_memory")
            if explorer_state.get("status") != "no_match" and explorer_state.get("working_memory")
            else working_memory
        )
        out_state = {
            **explorer_state,
            "surface": "alpha_economist",
            "admin_tier": explorer_state.get("admin_tier", route_info.get("admin_tier", "National")),
            "working_memory": resolved_working_memory,
            "active_artifacts": active_artifacts,
            "route_taken": route_taken,
            "trace_label": scoring["trace_label"],
            "show_grounding_badge": scoring["show_grounding_badge"],
            "confidence_score": scoring["confidence_score"],
            "groundedness_score": scoring["groundedness_score"],
            "policy_chunks": policy_chunks,
            "kippra_guidelines": guidelines,
            "citations": all_citations,
            "answer": final_answer,
            "verification_trace": [*trace, *(explorer_state.get("verification_trace") or [])],
            "suggested_questions": [
                "Analyze Deeper in Data Explorer",
                "Export 1-Page Executive Policy Brief (PDF)",
                "Route to PS for Ministerial Review",
            ],
        }
        out_state["handoff_context"] = self.build_handoff_to_data_explorer(out_state)
        out_state["checkpoint_id"] = checkpointer.save_checkpoint(thread_id, "alpha_economist", out_state)
        return out_state


alpha_economist_agent = AlphaEconomistAgentGraph()