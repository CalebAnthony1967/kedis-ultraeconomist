"""
=============================================================================
KEDIS Module 2: FastAPI Admin Evaluators, Automations & Alerts Endpoints
=============================================================================
Routes:
  - GET  /api/admin/evaluators/catalog      (Exact 9 sections & 32 templates)
  - GET  /api/admin/evaluators              (List active evaluators, automations, alerts)
  - POST /api/admin/evaluators              (Create custom Evaluator or Decision Model)
  - POST /api/admin/evaluators/test-preview (Live test-on-trace preview)
  - POST /api/admin/evaluators/automations  (Create online evaluation rule)
  - POST /api/admin/evaluators/alerts       (Create governance/drift alert rule)
=============================================================================
"""

import uuid
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from backend.app.evaluators.catalog import EVALUATOR_SECTIONS, EVALUATOR_TEMPLATES
from backend.app.evaluators.runner import execute_evaluator
from backend.app.evaluators.automations_engine import evaluate_alert_rules, process_trace_automations

router = APIRouter(prefix="/api/admin/evaluators", tags=["Admin Evaluators"])


class EvaluatorCreateRequest(BaseModel):
    slug: Optional[str] = None
    name: str
    description: str = ""
    section: str = "Create from scratch"
    scope: str = "Run"
    badge_type: str = "LLM-as-a-Judge"
    evaluator_kind: str = "llm_judge"
    score_type: str = "boolean"
    surface: str = "all"
    sync_gate_phase: str = "none"
    judge_system_prompt: str = ""
    judge_user_prompt: str = ""
    code_body: str = ""
    decision_categories: List[str] = Field(default_factory=list)


class TestPreviewRequest(BaseModel):
    evaluator: Dict[str, Any]
    trace: Dict[str, Any]
    example: Dict[str, Any] = Field(default_factory=dict)


class AutomationCreateRequest(BaseModel):
    name: str
    surface: str = "all"
    environment: str = "production"
    status_filter: List[str] = Field(default_factory=lambda: ["success", "interrupted", "error"])
    admin_tier: str = "All"
    sampling_rate: int = 25
    override_hitl_or_thumbs_down: bool = True
    evaluator_ids: List[str] = Field(default_factory=list)
    queue_on_fail: bool = True
    fail_threshold: float = 0.7


class AlertCreateRequest(BaseModel):
    name: str
    trigger_metric: str
    threshold_value: float
    window_minutes: int = 60
    surface: str = "all"
    channels_json: List[str] = Field(default_factory=lambda: ["in_app"])
    webhook_url: str = ""
    email_recipients: str = ""


_STATE: Dict[str, List[Dict[str, Any]]] = {
    "evaluators": [
        {**t, "id": str(uuid.uuid4()), "is_active": True, "pass_rate": 0.96, "run_count": 42}
        for t in EVALUATOR_TEMPLATES[:7]
    ],
    "automations": [],
    "alerts": [],
    "incidents": [],
}


@router.get("/catalog")
async def get_evaluator_catalog() -> Dict[str, Any]:
    return {"sections": EVALUATOR_SECTIONS, "templates": EVALUATOR_TEMPLATES}


@router.get("")
async def get_evaluators_suite_state() -> Dict[str, Any]:
    return {
        "sections": EVALUATOR_SECTIONS,
        "templates": EVALUATOR_TEMPLATES,
        **_STATE,
    }


@router.post("")
async def create_evaluator(req: EvaluatorCreateRequest) -> Dict[str, Any]:
    item = req.model_dump()
    item["id"] = str(uuid.uuid4())
    item["slug"] = item["slug"] or f"custom_{item['id'][:8]}"
    item["is_active"] = True
    item["pass_rate"] = 1.0
    item["run_count"] = 0
    _STATE["evaluators"].insert(0, item)
    return {"status": "created", "evaluator": item}


@router.post("/test-preview")
async def test_evaluator_preview(req: TestPreviewRequest) -> Dict[str, Any]:
    try:
        result = await execute_evaluator(req.evaluator, req.trace, req.example)
        return {"status": "completed", "result": result}
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc))


@router.post("/automations")
async def create_automation(req: AutomationCreateRequest) -> Dict[str, Any]:
    item = req.model_dump()
    item["id"] = str(uuid.uuid4())
    item["is_active"] = True
    item["triggered_count"] = 0
    _STATE["automations"].insert(0, item)
    return {"status": "created", "automation": item}


@router.post("/automations/sweep")
async def sweep_trace(trace: Dict[str, Any]) -> Dict[str, Any]:
    return await process_trace_automations(trace, _STATE["automations"])


@router.post("/alerts")
async def create_alert(req: AlertCreateRequest) -> Dict[str, Any]:
    item = req.model_dump()
    item["id"] = str(uuid.uuid4())
    item["is_active"] = True
    _STATE["alerts"].insert(0, item)
    return {"status": "created", "alert": item}


@router.post("/alerts/evaluate")
async def trigger_alert_evaluation(payload: Dict[str, Any]) -> Dict[str, Any]:
    incidents = evaluate_alert_rules(
        _STATE["alerts"],
        payload.get("recent_runs", []),
        payload.get("recent_scores", []),
    )
    _STATE["incidents"] = incidents + _STATE["incidents"]
    return {"incidents": incidents}
