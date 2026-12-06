"""
=============================================================================
KEDIS Unified Agent API Router (/api/v1/agent/*)
=============================================================================
Routes:
  - POST /api/v1/agent/stream   (SSE stream for Data Explorer & AlphaEconomist)
  - POST /api/v1/agent/resume   (Hash-bound HITL Gate 1/2/3 resumption)
  - POST /api/v1/agent/handoff  (Cross-surface Data Explorer <-> AlphaEconomist)

Framework-resilient: exposes pure async service handlers first and attaches
FastAPI `APIRouter` when `fastapi` & `pydantic` are installed.
=============================================================================
"""

from __future__ import annotations

import json
import logging
import uuid
from typing import Any, AsyncIterator, Dict, List, Optional

from backend.app.agents.alpha_economist.graph import alpha_economist_agent
from backend.app.agents.data_explorer.graph import data_explorer_agent
from backend.app.harness.hitl_gates import hitl_gates
from backend.app.harness.llm_provider import redact_secrets, redact_secrets_deep
from backend.app.harness.state import checkpointer

logger = logging.getLogger("KEDIS.API.AgentRouter")

VALID_SURFACES = frozenset({"data_explorer", "alpha_economist"})


def _normalize_surface(surface: Optional[str]) -> str:
    s = str(surface or "alpha_economist").strip().lower()
    return s if s in VALID_SURFACES else "alpha_economist"


def _select_graph(surface: str):
    return data_explorer_agent if surface == "data_explorer" else alpha_economist_agent


async def execute_agent_turn(
    payload: Dict[str, Any],
    user_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Executes one Data Explorer or AlphaEconomist turn safely with RBAC, working memory & middleware."""
    surface = _normalize_surface(payload.get("surface"))
    thread_id = str(payload.get("thread_id") or uuid.uuid4())
    query = str(payload.get("query") or payload.get("original_query") or "").strip()
    history = list(payload.get("history") or payload.get("messages") or [])

    if not query:
        raise ValueError("query is required.")

    prior_checkpoint = checkpointer.load_latest_checkpoint(thread_id) if payload.get("thread_id") else None
    prior_state = dict((prior_checkpoint or {}).get("state_jsonb") or {})

    ui_scope = {
        **dict(prior_state.get("ui_scope") or {}),
        **dict(payload.get("ui_scope") or {}),
        **dict(user_context or {}),
        "language": payload.get("language") or (payload.get("ui_scope") or {}).get("language") or prior_state.get("language") or "en",
        "attached_files": list(
            payload.get("attached_files")
            or (payload.get("ui_scope") or {}).get("attached_files")
            or (prior_state.get("ui_scope") or {}).get("attached_files")
            or []
        ),
    }

    messages = [*history, {"role": "user", "content": query}]
    effective_artifacts = list(payload.get("active_artifacts") or prior_state.get("active_artifacts") or [])
    effective_seed_records = list(payload.get("seed_records") or prior_state.get("retrieved_records") or [])
    effective_policy_chunks = list(payload.get("seed_policy_chunks") or prior_state.get("policy_chunks") or [])
    effective_citations = list(payload.get("citations") or prior_state.get("citations") or [])

    state_input: Dict[str, Any] = {
        "thread_id": thread_id,
        "surface": surface,
        "original_query": query,
        "messages": messages,
        "rolling_summary": str(payload.get("rolling_summary") or prior_state.get("rolling_summary") or ""),
        "language": ui_scope["language"],
        "department": ui_scope.get("department", prior_state.get("department", "Research")),
        "ui_scope": ui_scope,
        "active_artifacts": effective_artifacts,
        "citations": effective_citations,
        "seed_records": effective_seed_records,
        "seed_policy_chunks": effective_policy_chunks,
    }
    if "catalog_similarity" in payload:
        state_input["catalog_similarity"] = payload["catalog_similarity"]
    if "clarification_candidates" in payload:
        state_input["clarification_candidates"] = payload["clarification_candidates"]
    if "tier_conflict" in payload:
        state_input["tier_conflict"] = payload["tier_conflict"]

    graph = _select_graph(surface)
    result = await graph.run(state_input)
    result["status"] = "interrupted" if result.get("pending_approval") else "success"
    return result


async def stream_agent_sse(
    payload: Dict[str, Any],
    user_context: Optional[Dict[str, Any]] = None,
) -> AsyncIterator[str]:
    """Yields SSE-formatted frames for `/api/v1/agent/stream`."""
    try:
        result = redact_secrets_deep(await execute_agent_turn(payload, user_context=user_context))
        for step in result.get("verification_trace") or []:
            yield f"data: {json.dumps(redact_secrets_deep({'type': 'step', **step}), default=str)}\n\n"
        if result.get("route_taken"):
            yield f"data: {json.dumps(redact_secrets_deep({'type': 'route', 'route_taken': result['route_taken'], 'trace_label': result.get('trace_label')}), default=str)}\n\n"
        if result.get("pending_approval"):
            yield f"data: {json.dumps(redact_secrets_deep({'type': 'interrupt', 'pending_approval': result['pending_approval'], 'thread_id': result.get('thread_id'), 'checkpoint_id': result.get('checkpoint_id')}), default=str)}\n\n"
        yield f"data: {json.dumps({'type': 'done', 'payload': result}, default=str)}\n\n"
    except PermissionError as exc:
        yield f"data: {json.dumps({'type': 'blocked', 'message': redact_secrets(str(exc))})}\n\n"
    except ValueError as exc:
        yield f"data: {json.dumps({'type': 'error', 'message': redact_secrets(str(exc))})}\n\n"
    yield "data: [DONE]\n\n"


async def resume_agent_turn(
    payload: Dict[str, Any],
    user_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Resumes an interrupted Gate 1, Gate 2 (SHA-256 hash-bound), or Gate 3 checkpoint.
    Raises PermissionError on Gate 2 `action_hash` mismatch.
    """
    thread_id = str(payload.get("thread_id") or "").strip()
    checkpoint_id = str(payload.get("checkpoint_id") or "").strip()
    decision = str(payload.get("decision") or "approved").strip().lower()

    if not thread_id:
        raise ValueError("thread_id is required to resume.")

    saved = checkpointer.load_latest_checkpoint(thread_id, checkpoint_id or None)
    saved_state = dict((saved or {}).get("state_jsonb") or {})
    pending = dict(saved_state.get("pending_approval") or payload.get("pending_approval") or {})
    surface = _normalize_surface(payload.get("surface") or (saved or {}).get("surface") or saved_state.get("surface"))
    reviewer_role = str((user_context or {}).get("staff_role") or "staff").lower()

    gate_num = pending.get("gate") or (2 if payload.get("action_hash") or payload.get("operation_type") in hitl_gates.SENSITIVE_OPERATIONS else None)
    if gate_num == 2:
        submitted_hash = str(payload.get("action_hash") or pending.get("action_hash") or "")
        op_type = str(payload.get("operation_type") or pending.get("operation_type") or "ward_microdata_export")
        sql_query = str(payload.get("sql_query") if "sql_query" in payload else pending.get("sql_query") or "")
        row_count = int(payload.get("row_count") if "row_count" in payload else pending.get("row_count") or 0)
        params = dict(payload.get("parameters") if "parameters" in payload else pending.get("parameters") or {})
        effective_cp = checkpoint_id or str((saved or {}).get("checkpoint_id") or pending.get("checkpoint_id") or "")

        approval_rec = hitl_gates.verify_and_consume_approval(
            thread_id=thread_id,
            checkpoint_id=effective_cp,
            submitted_action_hash=submitted_hash,
            decision=decision,
            operation_type=op_type,
            sql_query=sql_query,
            row_count=row_count,
            parameters=params,
            reviewer_role=reviewer_role,
        )
        if approval_rec["decision"] == "rejected":
            return {
                "status": "cancelled",
                "thread_id": thread_id,
                "checkpoint_id": effective_cp,
                "surface": surface,
                "action_hash": approval_rec["action_hash"],
                "answer": "Execution cancelled at HITL Governance Gate 2.",
                "citations": [],
                "data": [],
            }

        resumed_state = {
            **saved_state,
            "thread_id": thread_id,
            "surface": surface,
            "pending_approval": None,
            "gate_2_approved": True,
            "hitl_resolved": True,
            "original_query": str(payload.get("rewritten_query") or saved_state.get("original_query") or params.get("query") or "Export verified data"),
            "seed_records": list(payload.get("seed_records") or saved_state.get("seed_records") or saved_state.get("retrieved_records") or []),
            "seed_policy_chunks": list(payload.get("seed_policy_chunks") or saved_state.get("policy_chunks") or []),
            "citations": list(payload.get("citations") or saved_state.get("citations") or []),
            "active_artifacts": list(payload.get("active_artifacts") or saved_state.get("active_artifacts") or []),
            "ui_scope": {**dict(saved_state.get("ui_scope") or {}), **dict(user_context or {})},
        }
        graph = _select_graph(surface)
        res = await graph.run(resumed_state)
        res["status"] = "interrupted" if res.get("pending_approval") else "success"
        res["resumed_from_hash"] = approval_rec["action_hash"]
        return res

    if decision in ("rejected", "reject", "cancel"):
        return {
            "status": "cancelled",
            "thread_id": thread_id,
            "checkpoint_id": checkpoint_id,
            "surface": surface,
            "answer": "Execution cancelled by analyst at HITL gate.",
            "citations": [],
            "data": [],
        }

    resumed_state = {
        **saved_state,
        "thread_id": thread_id,
        "surface": surface,
        "pending_approval": None,
        "hitl_resolved": True,
        "gate_3_resolved": True if gate_num == 3 or payload.get("method_choice") else bool(saved_state.get("gate_3_resolved")),
        "original_query": str(payload.get("rewritten_query") or saved_state.get("rewritten_query") or saved_state.get("original_query") or "Resume KEDIS analysis"),
        "seed_records": list(payload.get("seed_records") or saved_state.get("seed_records") or saved_state.get("retrieved_records") or []),
        "seed_policy_chunks": list(payload.get("seed_policy_chunks") or saved_state.get("policy_chunks") or []),
        "citations": list(payload.get("citations") or saved_state.get("citations") or []),
        "active_artifacts": list(payload.get("active_artifacts") or saved_state.get("active_artifacts") or []),
        "ui_scope": {**dict(saved_state.get("ui_scope") or {}), **dict(user_context or {})},
    }
    graph = _select_graph(surface)
    res = await graph.run(resumed_state)
    res["status"] = "interrupted" if res.get("pending_approval") else "success"
    return res


async def handoff_agent_surface(
    payload: Dict[str, Any],
    user_context: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """Cross-agent handoff between Data Explorer and AlphaEconomist preserving artifacts, records & citations."""
    thread_id = str(payload.get("thread_id") or "").strip()
    source_surface = _normalize_surface(payload.get("source_surface") or "data_explorer")
    target_surface = _normalize_surface(
        payload.get("target_surface")
        or ("alpha_economist" if source_surface == "data_explorer" else "data_explorer")
    )

    saved = checkpointer.load_latest_checkpoint(thread_id) if thread_id else None
    saved_state = dict((saved or {}).get("state_jsonb") or {})

    if source_surface == "data_explorer" and target_surface == "alpha_economist":
        handoff_ctx = data_explorer_agent.build_handoff_to_alpha_economist({**saved_state, **payload, "thread_id": thread_id or str(uuid.uuid4())})
        default_prompt = "Draft a policy brief synthesizing these verified empirical findings and Vision 2030 / MTP IV implications."
    else:
        handoff_ctx = alpha_economist_agent.build_handoff_to_data_explorer({**saved_state, **payload, "thread_id": thread_id or str(uuid.uuid4())})
        default_prompt = str(handoff_ctx.get("query") or "Analyze underlying National and County trends and run econometric diagnostics.")

    next_query = str(payload.get("query") or default_prompt).strip()
    merged_state: Dict[str, Any] = {
        **saved_state,
        "thread_id": handoff_ctx["thread_id"],
        "surface": target_surface,
        "original_query": next_query,
        "active_artifacts": list(handoff_ctx.get("active_artifacts") or payload.get("active_artifacts") or saved_state.get("active_artifacts") or []),
        "citations": list(handoff_ctx.get("citations") or payload.get("citations") or saved_state.get("citations") or []),
        "seed_records": list(payload.get("seed_records") or saved_state.get("seed_records") or saved_state.get("retrieved_records") or []),
        "seed_policy_chunks": list(payload.get("seed_policy_chunks") or saved_state.get("policy_chunks") or []),
        "messages": [*list(saved_state.get("messages") or []), {"role": "user", "content": next_query}],
        "ui_scope": {**dict(saved_state.get("ui_scope") or {}), **dict(user_context or {})},
    }
    graph = _select_graph(target_surface)
    res = await graph.run(merged_state)
    res["status"] = "interrupted" if res.get("pending_approval") else "success"
    res["handoff_from"] = source_surface
    res["handoff_context"] = handoff_ctx
    return res


try:
    from fastapi import APIRouter, HTTPException  # type: ignore
    from fastapi.responses import StreamingResponse  # type: ignore
    from pydantic import BaseModel, Field  # type: ignore

    class AgentStreamRequest(BaseModel):
        query: str
        surface: str = "alpha_economist"
        thread_id: Optional[str] = None
        language: str = "en"
        history: List[Dict[str, Any]] = Field(default_factory=list)
        rolling_summary: str = ""
        ui_scope: Dict[str, Any] = Field(default_factory=dict)
        attached_files: List[str] = Field(default_factory=list)
        seed_records: List[Dict[str, Any]] = Field(default_factory=list)
        seed_policy_chunks: List[Dict[str, Any]] = Field(default_factory=list)
        citations: List[Dict[str, Any]] = Field(default_factory=list)
        active_artifacts: List[str] = Field(default_factory=list)
        stream: bool = True

    class AgentResumeRequest(BaseModel):
        thread_id: str
        checkpoint_id: Optional[str] = None
        surface: Optional[str] = None
        decision: str = "approved"
        action_hash: Optional[str] = None
        operation_type: Optional[str] = None
        sql_query: Optional[str] = None
        row_count: Optional[int] = None
        parameters: Optional[Dict[str, Any]] = None
        rewritten_query: Optional[str] = None
        method_choice: Optional[str] = None

    class AgentHandoffRequest(BaseModel):
        thread_id: Optional[str] = None
        source_surface: str = "data_explorer"
        target_surface: str = "alpha_economist"
        query: Optional[str] = None
        active_artifacts: List[str] = Field(default_factory=list)
        citations: List[Dict[str, Any]] = Field(default_factory=list)
        seed_records: List[Dict[str, Any]] = Field(default_factory=list)
        seed_policy_chunks: List[Dict[str, Any]] = Field(default_factory=list)

    router = APIRouter(prefix="/api/v1/agent", tags=["Sovereign Agent"])

    @router.post("/stream")
    async def post_agent_stream(req: AgentStreamRequest):
        payload = req.model_dump()
        if req.stream:
            return StreamingResponse(stream_agent_sse(payload), media_type="text/event-stream")
        try:
            return await execute_agent_turn(payload)
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @router.post("/resume")
    async def post_agent_resume(req: AgentResumeRequest):
        try:
            return await resume_agent_turn(req.model_dump())
        except PermissionError as exc:
            raise HTTPException(status_code=403, detail=str(exc))
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

    @router.post("/handoff")
    async def post_agent_handoff(req: AgentHandoffRequest):
        try:
            return await handoff_agent_surface(req.model_dump())
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc))

except ImportError:  # pragma: no cover - optional when FastAPI is not yet installed in stdlib preview
    router = None