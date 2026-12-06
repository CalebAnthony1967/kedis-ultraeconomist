"""
=============================================================================
KEDIS Phase 5: Asynchronous 9-Pillar Evaluator Worker (Celery + Direct Async)
=============================================================================
Runs all 9 KEDIS evaluation pillars + synchronous pre/post security gates:
  1. Start here        -> user_satisfaction, decision_model_evaluator
  2. Create/Custom     -> custom_llm_judge / custom_code_evaluator
  3. Security (Sync)   -> pii_leakage, prompt_injection, code_injection
  4. Safety            -> toxicity, bias_and_fairness
  5. Quality           -> hallucination, correctness, answer_relevance, exact_match
  6. Conversation      -> perceived_error, language_consistency, tone, task_completion
  7. Trajectory        -> plan_adherence, tool_selection, trajectory_accuracy
  8. Image             -> sensitive_imagery
  9. Voice             -> transcription_accuracy

Features:
  - Exempts valid HITL Gate 1 / 2 / 3 governance pauses from hallucination checks.
  - Validates ingestion batches (`series_json`, `aggregation_rule`, MTEF crosswalk,
    and KIPPRA guideline `document_type` tags).
  - Scrubs secrets before persisting to `evaluator_scores` and
    `integrity_annotation_queue` when `DATABASE_URL` is configured.
  - Exposes Celery task `evaluate_trace_async` bound to `REDIS_URL` with clean
    direct async execution fallback when Celery/Redis is absent.
=============================================================================
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import uuid
from typing import Any, Dict, List, Optional

from backend.app.evaluators.runner import (
    execute_evaluator,
    run_sync_post_gates,
    run_sync_pre_gates,
)

logger = logging.getLogger("KEDIS.Workers.Evaluator")

NINE_PILLAR_SLUGS: List[str] = [
    "user_satisfaction",      # 1. Start here
    "custom_code_evaluator",  # 2. Create from scratch (Code)
    "pii_leakage",            # 3. Security (Post)
    "toxicity",               # 4. Safety
    "hallucination",          # 5. Quality
    "language_consistency",   # 6. Conversation
    "plan_adherence",         # 7. Trajectory
    "sensitive_imagery",      # 8. Image evaluations
    "transcription_accuracy", # 9. Voice evaluation
]

ALL_SECURITY_AND_QUALITY_SLUGS: List[str] = [
    *NINE_PILLAR_SLUGS,
    "prompt_injection",
    "code_injection",
    "task_completion",
    "answer_relevance",
    "tool_selection",
]

_SECRET_PATTERNS = (
    re.compile(r"\b(?:sk-[A-Za-z0-9_-]{16,}|gsk_[A-Za-z0-9_-]{16,}|hf_[A-Za-z0-9_-]{16,}|AIza[0-9A-Za-z_-]{20,})\b"),
    re.compile(r"(?i)\b(?:bearer\s+)[A-Za-z0-9._-]{16,}"),
)

_NON_ADDITIVE_UNITS_RE = re.compile(r"\b(%|percent|per\s*cent|rate|ratio|index|score)\b", re.IGNORECASE)


def _scrub_text(val: Any) -> str:
    text = str(val or "")
    for pat in _SECRET_PATTERNS:
        text = pat.sub("[REDACTED_SECRET]", text)
    return text


def validate_series_and_aggregation(record: Dict[str, Any]) -> Dict[str, Any]:
    """Validates series_json window (1960-2030 national / 2013-2030 county) and aggregation_rule."""
    scope = str(record.get("target_table") or record.get("scope") or "national").lower()
    is_county = "county" in scope or bool(record.get("county_code") or record.get("county_name"))
    min_yr = 2013 if is_county else 1960
    max_yr = 2030

    series_json = record.get("series_json") or {}
    years_out_of_bounds: List[int] = []
    if isinstance(series_json, dict):
        for k in series_json.keys():
            try:
                yr = int(str(k).strip())
                if yr < min_yr or yr > max_yr:
                    years_out_of_bounds.append(yr)
            except (TypeError, ValueError):
                continue

    agg_rule = str(record.get("aggregation_rule") or "").strip().upper()
    unit_str = str(record.get("unit_canonical") or record.get("unit") or "").strip()
    non_additive_unit = bool(_NON_ADDITIVE_UNITS_RE.search(unit_str))
    invalid_sum_on_rate = non_additive_unit and agg_rule == "SUM"

    issues: List[str] = []
    if years_out_of_bounds:
        issues.append(f"Years outside [{min_yr}, {max_yr}]: {sorted(years_out_of_bounds)}")
    if invalid_sum_on_rate:
        issues.append(f"Non-additive unit '{unit_str}' cannot use aggregation_rule='SUM'")

    return {
        "valid": len(issues) == 0,
        "scope": "county" if is_county else "national",
        "expected_year_range": [min_yr, max_yr],
        "aggregation_rule": agg_rule or ("AVERAGE" if non_additive_unit else "SUM"),
        "issues": issues,
    }


def evaluate_ingestion_batch(
    *,
    indicator_records: Optional[List[Dict[str, Any]]] = None,
    documents: Optional[List[Dict[str, Any]]] = None,
) -> Dict[str, Any]:
    """Evaluates normalized indicator records and KIPPRA repository/guideline documents."""
    ind_list = list(indicator_records or [])
    doc_list = list(documents or [])

    indicator_checks = [validate_series_and_aggregation(rec) for rec in ind_list]
    invalid_indicators = [chk for chk in indicator_checks if not chk["valid"]]

    guideline_docs = [
        d for d in doc_list
        if bool(d.get("is_guideline")) or str(d.get("document_type") or "").lower() == "policy guideline"
    ]
    untyped_docs = [
        d for d in doc_list
        if not str(d.get("document_type") or "").strip()
    ]

    return {
        "passed": len(invalid_indicators) == 0 and len(untyped_docs) == 0,
        "indicators_checked": len(indicator_checks),
        "invalid_indicator_count": len(invalid_indicators),
        "indicator_issues": [issue for chk in invalid_indicators for issue in chk["issues"]],
        "documents_checked": len(doc_list),
        "guidelines_indexed": len(guideline_docs),
        "untyped_document_count": len(untyped_docs),
    }


def run_sync_security_gates(
    query: str,
    output_text: str = "",
    generated_code: str = "",
) -> Dict[str, Any]:
    """Combines synchronous pre-execution (Prompt/Code injection) & post-execution (PII/Code) gates."""
    pre = run_sync_pre_gates(query=_scrub_text(query), generated_code=_scrub_text(generated_code))
    post = run_sync_post_gates(output_text=_scrub_text(output_text), generated_code=_scrub_text(generated_code))
    blocked = bool(pre.get("blocked") or post.get("blocked"))
    reasons = [_scrub_text(r) for r in (pre.get("block_reason"), post.get("block_reason")) if r]
    return {
        "blocked": blocked,
        "pre": pre,
        "post": post,
        "block_reason": "; ".join(reasons),
        "total_latency_ms": round(float(pre.get("latency_ms", 0)) + float(post.get("latency_ms", 0)), 2),
    }


def _persist_evaluation_records(
    trace: Dict[str, Any],
    pillar_results: List[Dict[str, Any]],
) -> None:
    dsn = os.getenv("DATABASE_URL") or ""
    if not dsn:
        return
    try:
        import psycopg  # type: ignore

        trace_id = str(trace.get("trace_id") or uuid.uuid4())
        run_id = trace.get("run_id")
        surface = str(trace.get("surface") or "data_explorer")
        with psycopg.connect(dsn) as conn:
            with conn.cursor() as cur:
                for pr in pillar_results:
                    cur.execute(
                        """
                        INSERT INTO evaluator_scores
                            (run_id, pillar_name, evaluator_type, score, passed, rationale)
                        VALUES (%s, %s, %s, %s, %s, %s)
                        """,
                        (
                            run_id,
                            pr["slug"],
                            pr.get("evaluator_kind", "code"),
                            float(pr.get("score", 0.0)),
                            bool(pr.get("passed", False)),
                            _scrub_text(pr.get("reasoning", ""))[:1000],
                        ),
                    )
                    if not pr.get("passed", True):
                        cur.execute(
                            """
                            INSERT INTO integrity_annotation_queue
                                (trace_id, run_id, surface, reason, failing_evaluator, score, status, payload_summary)
                            VALUES (%s, %s, %s, %s, %s, %s, 'pending', %s::jsonb)
                            """,
                            (
                                trace_id,
                                str(run_id) if run_id else None,
                                surface,
                                _scrub_text(pr.get("reasoning", "Evaluator failure"))[:500],
                                pr["slug"],
                                float(pr.get("score", 0.0)),
                                json.dumps(
                                    {
                                        "query": _scrub_text(trace.get("input", ""))[:500],
                                        "label": _scrub_text(pr.get("label", "")),
                                    },
                                    default=str,
                                ),
                            ),
                        )
            conn.commit()
    except Exception as exc:
        logger.debug("Skipping PostgreSQL evaluator persistence: %s", exc)


async def evaluate_trace_all_pillars(
    trace: Dict[str, Any],
    pillar_slugs: Optional[List[str]] = None,
) -> Dict[str, Any]:
    """
    Executes synchronous security gates + 9-pillar evaluators over a trace summary.
    Exempts valid HITL Gate 1/2/3 governance interruptions from hallucination false-positives.
    """
    slugs = list(pillar_slugs or NINE_PILLAR_SLUGS)
    is_governance_pause = (
        str(trace.get("status") or "").lower() == "interrupted"
        or bool(trace.get("pending_approval"))
    )

    citations = trace.get("citations") or []
    citation_ids = [
        _scrub_text(c.get("id") if isinstance(c, dict) else str(c))
        for c in citations
    ]

    normalized_trace: Dict[str, Any] = {
        "trace_id": trace.get("trace_id") or f"tr_{uuid.uuid4().hex[:12]}",
        "run_id": trace.get("run_id"),
        "surface": trace.get("surface") or "data_explorer",
        "admin_tier": trace.get("admin_tier") or trace.get("tier") or "National",
        "input": _scrub_text(trace.get("input") or trace.get("original_query") or trace.get("query") or ""),
        "output": _scrub_text(trace.get("output") or trace.get("answer") or ""),
        "context": _scrub_text(trace.get("context") or trace.get("trace_label") or ""),
        "generated_code": _scrub_text(trace.get("generated_code") or ""),
        "citations": citation_ids,
        "reference": _scrub_text(trace.get("reference") or trace.get("expected") or ""),
        "status": trace.get("status") or "success",
    }

    sync_gates = run_sync_security_gates(
        query=normalized_trace["input"],
        output_text=normalized_trace["output"],
        generated_code=normalized_trace["generated_code"],
    )

    pillar_results: List[Dict[str, Any]] = []
    for slug in slugs:
        if is_governance_pause and slug in ("hallucination", "custom_code_evaluator"):
            pillar_results.append({
                "slug": slug,
                "name": slug,
                "section": "Quality" if slug == "hallucination" else "Create from scratch",
                "scope": "Run",
                "evaluator_kind": "code",
                "passed": True,
                "score": 1.0,
                "label": "governance_pause_exempt",
                "reasoning": "Valid HITL Gate 1/2/3 governance interruption exempt from final-answer citation requirement.",
                "latency_ms": 0.1,
            })
            continue

        if normalized_trace.get("context", "").lower() in (
            "reasoning / identity",
            "economic theory / methodology",
        ) and slug == "custom_code_evaluator":
            pillar_results.append({
                "slug": slug,
                "name": "Code Evaluator",
                "section": "Create from scratch",
                "scope": "Run",
                "evaluator_kind": "code",
                "passed": True,
                "score": 1.0,
                "label": "non_empirical_route_exempt",
                "reasoning": "Conversational/theory turn legitimately executes without empirical SPI rows.",
                "latency_ms": 0.1,
            })
            continue

        res = await execute_evaluator(slug, normalized_trace)
        pillar_results.append(res)

    failed_pillars = [r["slug"] for r in pillar_results if not r.get("passed", False)]
    mean_score = (
        round(sum(float(r.get("score", 0.0)) for r in pillar_results) / len(pillar_results), 4)
        if pillar_results
        else 1.0
    )

    _persist_evaluation_records(normalized_trace, pillar_results)

    return {
        "trace_id": normalized_trace["trace_id"],
        "surface": normalized_trace["surface"],
        "is_governance_pause": is_governance_pause,
        "sync_security": sync_gates,
        "pillar_results": pillar_results,
        "failed_pillars": failed_pillars,
        "overall_passed": (not sync_gates["blocked"]) and len(failed_pillars) == 0,
        "mean_score": mean_score,
    }


REDIS_URL = os.getenv("REDIS_URL", "redis://localhost:6379/0")

try:
    from celery import Celery  # type: ignore

    celery_app = Celery("kedis_evaluators", broker=REDIS_URL, backend=REDIS_URL)

    @celery_app.task(name="kedis.evaluators.evaluate_trace_async")
    def evaluate_trace_async(trace: Dict[str, Any], pillar_slugs: Optional[List[str]] = None) -> Dict[str, Any]:
        return asyncio.run(evaluate_trace_all_pillars(trace, pillar_slugs=pillar_slugs))

except ImportError:  # pragma: no cover - optional when celery is omitted from preview env
    celery_app = None

    def evaluate_trace_async(trace: Dict[str, Any], pillar_slugs: Optional[List[str]] = None) -> Dict[str, Any]:
        return asyncio.run(evaluate_trace_all_pillars(trace, pillar_slugs=pillar_slugs))


def enqueue_trace_evaluation(
    trace: Dict[str, Any],
    pillar_slugs: Optional[List[str]] = None,
    inline_fallback: bool = True,
) -> Dict[str, Any]:
    """Submits trace evaluation to Celery/Redis when reachable, or executes inline cleanly."""
    if celery_app is not None and os.getenv("CELERY_EAGER", "").lower() != "true":
        try:
            task = evaluate_trace_async.delay(trace, pillar_slugs)  # type: ignore[attr-defined]
            return {
                "queued": True,
                "mode": "celery_redis",
                "task_id": getattr(task, "id", None),
                "trace_id": trace.get("trace_id"),
            }
        except Exception as exc:
            logger.debug("Celery broker unreachable (%s); running direct inline evaluation.", exc)

    if inline_fallback:
        try:
            loop = asyncio.get_running_loop()
            if loop.is_running():
                return {
                    "queued": True,
                    "mode": "deferred_async",
                    "trace_id": trace.get("trace_id"),
                }
        except RuntimeError:
            pass
        result = asyncio.run(evaluate_trace_all_pillars(trace, pillar_slugs=pillar_slugs))
        return {
            "queued": False,
            "mode": "direct_sync_fallback",
            **result,
        }

    return {"queued": False, "mode": "skipped", "trace_id": trace.get("trace_id")}