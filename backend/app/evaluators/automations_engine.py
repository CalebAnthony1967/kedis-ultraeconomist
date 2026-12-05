"""
=============================================================================
KEDIS Module 2: Online Automations, Annotation Queue Router & Alert Engine
=============================================================================
"""

import random
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional

from backend.app.evaluators.runner import execute_evaluator


def trace_matches_automation(trace: Dict[str, Any], rule: Dict[str, Any]) -> bool:
    if not rule.get("is_active", True):
        return False

    rule_surface = rule.get("surface", "all")
    trace_surface = trace.get("surface", "data_explorer")
    if rule_surface != "all" and rule_surface != trace_surface:
        return False

    rule_env = rule.get("environment", "production")
    trace_env = trace.get("environment", "production")
    if rule_env != "all" and rule_env != trace_env:
        return False

    status_filter = rule.get("status_filter") or []
    trace_status = trace.get("status", "success")
    if status_filter and trace_status not in status_filter:
        return False

    rule_tier = rule.get("admin_tier", "All")
    trace_tier = trace.get("admin_tier", "National")
    if rule_tier and rule_tier != "All" and rule_tier != trace_tier:
        return False

    # 100% override for thumbs-down or HITL Gate 3 runs
    override = rule.get("override_hitl_or_thumbs_down", True)
    is_priority = (trace.get("user_feedback") == "thumbs_down") or bool(trace.get("hitl_gate_3"))
    if override and is_priority:
        return True

    sampling_rate = int(rule.get("sampling_rate", 100))
    if sampling_rate >= 100:
        return True
    if sampling_rate <= 0:
        return False
    return random.randint(1, 100) <= sampling_rate


async def process_trace_automations(
    trace: Dict[str, Any],
    automations: List[Dict[str, Any]],
) -> Dict[str, Any]:
    executed: List[Dict[str, Any]] = []
    annotation_items: List[Dict[str, Any]] = []

    for rule in automations:
        if not trace_matches_automation(trace, rule):
            continue

        threshold = float(rule.get("fail_threshold", 0.7))
        for eval_slug in rule.get("evaluator_ids", []):
            result = await execute_evaluator(eval_slug, trace)
            executed.append({"rule_name": rule.get("name"), **result})
            below_threshold = (not result["passed"]) or (float(result["score"]) < threshold)
            if rule.get("queue_on_fail", True) and below_threshold:
                annotation_items.append(
                    {
                        "trace_id": trace.get("trace_id"),
                        "run_id": trace.get("run_id"),
                        "surface": trace.get("surface", "data_explorer"),
                        "reason": f"Automation '{rule.get('name')}' flagged {result['name']} (score={result['score']})",
                        "failing_evaluator": result["name"],
                        "score": result["score"],
                        "status": "pending",
                    }
                )

    return {
        "trace_id": trace.get("trace_id"),
        "executed": executed,
        "annotation_queue_items": annotation_items,
    }


def evaluate_alert_rules(
    alert_rules: List[Dict[str, Any]],
    recent_runs: List[Dict[str, Any]],
    recent_scores: List[Dict[str, Any]],
) -> List[Dict[str, Any]]:
    incidents: List[Dict[str, Any]] = []
    now_iso = datetime.now(timezone.utc).isoformat()

    for rule in alert_rules:
        if not rule.get("is_active", True):
            continue

        surface = rule.get("surface", "all")
        scoped_runs = [
            r for r in recent_runs
            if surface == "all" or r.get("surface", "data_explorer") == surface
        ]
        scoped_scores = [
            s for s in recent_scores
            if surface == "all" or s.get("surface", "data_explorer") == surface
        ]

        metric = rule.get("trigger_metric")
        threshold = float(rule.get("threshold_value", 0))
        triggered = False
        metric_value = 0.0
        affected_ids: List[str] = []
        message = ""

        if metric == "pass_rate_below" and scoped_scores:
            passed_cnt = sum(1 for s in scoped_scores if s.get("passed"))
            pass_rate_pct = (passed_cnt / len(scoped_scores)) * 100.0
            metric_value = round(pass_rate_pct, 2)
            if pass_rate_pct < threshold:
                triggered = True
                affected_ids = [str(s.get("trace_id")) for s in scoped_scores if not s.get("passed")][:10]
                message = f"Evaluator pass rate ({metric_value}%) dropped below {threshold}% threshold."

        elif metric == "security_violation_count":
            sec_fails = [
                s for s in scoped_scores
                if not s.get("passed") and s.get("pillar_name") in ("pii_leakage", "prompt_injection", "code_injection")
            ]
            metric_value = float(len(sec_fails))
            if metric_value >= threshold:
                triggered = True
                affected_ids = [str(s.get("trace_id")) for s in sec_fails][:10]
                message = f"Detected {int(metric_value)} security/PII violation(s) within monitoring window."

        elif metric == "trace_error_rate_above" and scoped_runs:
            err_runs = [r for r in scoped_runs if r.get("status") in ("error", "failed")]
            err_pct = (len(err_runs) / len(scoped_runs)) * 100.0
            metric_value = round(err_pct, 2)
            if err_pct > threshold:
                triggered = True
                affected_ids = [str(r.get("trace_id")) for r in err_runs][:10]
                message = f"Trace error rate ({metric_value}%) exceeded {threshold}% threshold."

        elif metric == "p99_latency_above" and scoped_runs:
            latencies = sorted(float(r.get("latency_ms", 0)) / 1000.0 for r in scoped_runs)
            idx = min(len(latencies) - 1, int(0.99 * (len(latencies) - 1)))
            p99_sec = round(latencies[idx], 2)
            metric_value = p99_sec
            if p99_sec > threshold:
                triggered = True
                affected_ids = [str(r.get("trace_id")) for r in scoped_runs if float(r.get("latency_ms", 0)) / 1000.0 > threshold][:10]
                message = f"P99 latency ({p99_sec}s) exceeded {threshold}s SLA."

        if triggered:
            incidents.append(
                {
                    "alert_id": rule.get("id"),
                    "rule_name": rule.get("name"),
                    "severity": "critical" if metric == "security_violation_count" else "warning",
                    "metric_value": metric_value,
                    "affected_trace_ids": affected_ids,
                    "message": message,
                    "channels": rule.get("channels_json", ["in_app"]),
                    "status": "open",
                    "triggered_at": now_iso,
                }
            )

    return incidents
