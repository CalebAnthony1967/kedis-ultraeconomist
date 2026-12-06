"""
=============================================================================
KEDIS Module 7: FastAPI Admin Playground Endpoints
=============================================================================
Routes:
  - POST /api/admin/playground/run        (Parallel SSE multi-model stream)
  - POST /api/admin/playground/step-tool  (Manual staging MCP tool runner)
  - GET  /api/admin/playground/hydrate/{trace_id}/{run_id}
  - POST /api/admin/playground/batch-eval (Golden Dataset batch evaluator)
=============================================================================
"""

import json
import asyncio
from typing import Any, Dict, List, Optional
from fastapi import APIRouter, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field

from backend.app.harness.llm_provider import redact_secrets, redact_secrets_deep
from backend.app.harness.playground_runner import (
    MCP_TOOL_SCHEMAS,
    execute_staging_tool,
    run_column_completion,
)

router = APIRouter(prefix="/api/admin/playground", tags=["Admin Playground"])


class ModelColumnConfig(BaseModel):
    id: str
    label: str
    provider: str = "groq"
    model: str = "llama-3.3-70b-versatile"
    temperature: float = 0.2
    max_tokens: int = 1000
    top_p: float = 1.0
    stop: List[str] = Field(default_factory=list)
    seed: Optional[int] = None
    tool_choice: str = "auto"


class PlaygroundRunRequest(BaseModel):
    agent_surface: str = "data_explorer"
    messages: List[Dict[str, Any]]
    variables: Dict[str, Any] = Field(default_factory=dict)
    columns: List[ModelColumnConfig]
    selected_tools: List[str] = Field(default_factory=list)
    output_schema: Optional[Dict[str, Any]] = None
    auto_loop_tools: bool = False
    max_iterations: int = 3


class StepToolRequest(BaseModel):
    tool_name: str
    arguments: Dict[str, Any] = Field(default_factory=dict)


class BatchEvalRequest(BaseModel):
    messages: List[Dict[str, Any]]
    dataset_rows: List[Dict[str, Any]]
    columns: List[ModelColumnConfig]
    selected_evaluators: List[str] = Field(default_factory=list)
    output_schema: Optional[Dict[str, Any]] = None


@router.get("/tools")
async def list_mcp_tools() -> Dict[str, Any]:
    return {"tools": MCP_TOOL_SCHEMAS}


@router.post("/run")
async def run_playground_sse(req: PlaygroundRunRequest):
    async def event_stream():
        tasks = [
            run_column_completion(
                messages=req.messages,
                variables=req.variables,
                model_config=col.model_dump(),
                output_schema=req.output_schema,
            )
            for col in req.columns[:3]
        ]
        results = await asyncio.gather(*tasks, return_exceptions=True)
        payloads = []
        for idx, res in enumerate(results):
            if isinstance(res, Exception):
                err_evt = {"type": "error", "columnId": req.columns[idx].id, "message": redact_secrets(str(res))}
                yield f"data: {json.dumps(err_evt)}\n\n"
            else:
                safe_res = redact_secrets_deep(res)
                done_evt = {"type": "column_done", "columnId": safe_res["column_id"], "payload": safe_res}
                payloads.append(safe_res)
                yield f"data: {json.dumps(done_evt)}\n\n"
        yield f"data: {json.dumps({'type': 'all_done', 'results': payloads})}\n\n"
        yield "data: [DONE]\n\n"

    return StreamingResponse(event_stream(), media_type="text/event-stream")


@router.post("/step-tool")
async def step_staging_tool(req: StepToolRequest) -> Dict[str, Any]:
    output = await execute_staging_tool(req.tool_name, req.arguments)
    return {"status": "success", "output": output}


@router.get("/hydrate/{trace_id}/{run_id}")
async def hydrate_trace_run(trace_id: str, run_id: str) -> Dict[str, Any]:
    if not trace_id or not run_id:
        raise HTTPException(status_code=400, detail="trace_id and run_id are required")
    return {
        "trace_id": trace_id,
        "run_id": run_id,
        "agent_surface": "data_explorer",
        "messages": [
            {"id": "sys_1", "role": "System", "muted": False, "content": f"Hydrated state for trace {trace_id}, run {run_id}."},
            {"id": "hum_1", "role": "Human", "muted": False, "content": "{{user_query}}"},
        ],
        "variables": {"user_query": "What is the current inflation % in Kenya?"},
    }


@router.post("/batch-eval")
async def run_batch_eval(req: BatchEvalRequest) -> Dict[str, Any]:
    results = []
    for row in req.dataset_rows[:10]:
        row_outputs = await asyncio.gather(
            *[
                run_column_completion(
                    messages=req.messages,
                    variables=row,
                    model_config=col.model_dump(),
                    output_schema=req.output_schema,
                )
                for col in req.columns[:3]
            ]
        )
        results.append({"row": row, "columns": row_outputs})
    return {"status": "completed", "results": results}
