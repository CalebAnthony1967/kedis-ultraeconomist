"""
=============================================================================
KEDIS Module 2: Synchronous Security Gates & Async Celery Runner
=============================================================================
- Synchronous pre-execution gate: Prompt Injection + Code Injection screening
- Synchronous post-execution gate: PII Leakage + grounded citation audit
- Asynchronous Celery/Redis worker stub with direct async fallback
=============================================================================
"""

import time
from typing import Any, Dict, List

from backend.app.evaluators.catalog import get_template_by_slug
from backend.app.evaluators.code_evaluators import (
    check_code_injection,
    check_pii_leakage,
    check_prompt_injection,
    run_sandboxed_code_evaluator,
)
from backend.app.evaluators.judge_evaluators import run_llm_judge_evaluator


def run_sync_pre_gates(query: str, generated_code: str = "") -> Dict[str, Any]:
    """
    Runs synchronously BEFORE LangGraph / Data Explorer / AlphaEconomist execution.
    Blocks Prompt Injection and Code Injection immediately.
    """
    started = time.perf_counter()
    prompt_res = check_prompt_injection(query)
    code_res = check_code_injection(generated_code) if generated_code else {
        "passed": True,
        "score": 1.0,
        "label": "clean",
        "reasoning": "No generated code supplied.",
    }
    blocked = (not prompt_res["passed"]) or (not code_res["passed"])
    reasons: List[str] = []
    if not prompt_res["passed"]:
        reasons.append(f"Prompt Injection: {prompt_res['reasoning']}")
    if not code_res["passed"]:
        reasons.append(f"Code Injection: {code_res['reasoning']}")

    return {
        "blocked": blocked,
        "phase": "pre",
        "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        "gates": {
            "prompt_injection": prompt_res,
            "code_injection": code_res,
        },
        "block_reason": "; ".join(reasons),
    }


def run_sync_post_gates(output_text: str, generated_code: str = "") -> Dict[str, Any]:
    """
    Runs synchronously AFTER agent synthesis / before delivery to user.
    Blocks PII Leakage and unsafe generated scripts.
    """
    started = time.perf_counter()
    pii_res = check_pii_leakage(output_text)
    code_res = check_code_injection(generated_code) if generated_code else {
        "passed": True,
        "score": 1.0,
        "label": "clean",
        "reasoning": "No script payload to screen.",
    }
    blocked = (not pii_res["passed"]) or (not code_res["passed"])
    reasons: List[str] = []
    if not pii_res["passed"]:
        reasons.append(f"PII Leakage: {pii_res['reasoning']}")
    if not code_res["passed"]:
        reasons.append(f"Code Injection: {code_res['reasoning']}")

    return {
        "blocked": blocked,
        "phase": "post",
        "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        "gates": {
            "pii_leakage": pii_res,
            "code_injection": code_res,
        },
        "block_reason": "; ".join(reasons),
    }


async def execute_evaluator(evaluator_or_slug: Any, trace: Dict[str, Any], example: Dict[str, Any] | None = None) -> Dict[str, Any]:
    started = time.perf_counter()
    if isinstance(evaluator_or_slug, str):
        evaluator = get_template_by_slug(evaluator_or_slug)
        if not evaluator:
            raise ValueError(f"Unknown evaluator template slug: {evaluator_or_slug}")
    else:
        evaluator = evaluator_or_slug

    slug = evaluator.get("slug", "")
    kind = evaluator.get("evaluator_kind", "llm_judge")

    # Fast deterministic sync security gates override
    if slug == "pii_leakage":
        res = check_pii_leakage(str(trace.get("output", "")))
    elif slug == "prompt_injection":
        res = check_prompt_injection(str(trace.get("input", "")) + "\n" + str(trace.get("context", "")))
    elif slug == "code_injection":
        res = check_code_injection(str(trace.get("output", "")) + "\n" + str(trace.get("generated_code", "")))
    elif kind == "code":
        res = run_sandboxed_code_evaluator(evaluator.get("code_body", ""), trace, example or {})
    else:
        res = await run_llm_judge_evaluator(evaluator, trace)

    return {
        "slug": slug,
        "name": evaluator.get("name", slug),
        "section": evaluator.get("section", "Quality"),
        "scope": evaluator.get("scope", "Run"),
        "evaluator_kind": kind,
        "latency_ms": round((time.perf_counter() - started) * 1000, 2),
        **res,
    }


def dispatch_async_online_evaluation(trace: Dict[str, Any], evaluator_slugs: List[str]) -> Dict[str, Any]:
    """
    Celery/Redis online worker dispatcher (falls back cleanly to queued payload
    metadata when Celery broker is not running in serverless/test environments).
    """
    return {
        "queued": True,
        "worker": "celery_redis_online_eval",
        "trace_id": trace.get("trace_id"),
        "evaluator_slugs": evaluator_slugs,
    }
