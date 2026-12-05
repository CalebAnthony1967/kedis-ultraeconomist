"""
=============================================================================
KEDIS Deterministic HITL Interrupt Gates (Gates 1, 2, 3)
=============================================================================
- Integrates `langgraph.types.interrupt` when running inside a LangGraph runtime,
  with structured interrupt payload compatibility outside compiled graphs.
- Idempotent checkpoints keyed by `(thread_id, checkpoint_id, action_hash)`.
- Cryptographic SHA-256 approval-to-execution binding for Gate 2: any change
  to SQL text, row count, or parameters invalidates prior approval.
=============================================================================
"""

from __future__ import annotations

import datetime as dt
import hashlib
import json
import logging
import os
from typing import Any, Dict, Optional

logger = logging.getLogger("KEDIS.Harness.HITLGates")

try:
    from langgraph.types import interrupt as langgraph_interrupt  # type: ignore
except ImportError:  # pragma: no cover - optional when langgraph package not yet installed
    langgraph_interrupt = None


class HITLGates:
    SENSITIVE_OPERATIONS = frozenset({
        "ward_microdata_export",
        "mice_imputation",
        "spatial_imputation",
        "route_to_ps",
    })

    def __init__(self, dsn: Optional[str] = None) -> None:
        self.dsn = dsn or os.getenv("DATABASE_URL") or ""
        # Idempotency cache keyed by (thread_id, checkpoint_id, action_hash)
        self._approval_cache: Dict[tuple[str, str, str], Dict[str, Any]] = {}

    @staticmethod
    def compute_action_hash(payload: Dict[str, Any]) -> str:
        """Creates deterministic SHA-256 digest of SQL query, row count, and parameters."""
        encoded = json.dumps(payload, sort_keys=True, default=str).encode("utf-8")
        return hashlib.sha256(encoded).hexdigest()

    @staticmethod
    def maybe_trigger_langgraph_interrupt(payload: Dict[str, Any], inside_langgraph: bool = False) -> Dict[str, Any]:
        if inside_langgraph and langgraph_interrupt is not None:
            return langgraph_interrupt(payload)
        return payload

    def gate_1_epistemic_uncertainty(
        self,
        similarity_score: float,
        query: str,
        candidates: Optional[list] = None,
        tier_conflict: bool = False,
    ) -> Optional[Dict[str, Any]]:
        """Gate 1: Triggered when similarity < 0.78 or administrative tiers conflict."""
        if similarity_score < 0.78 or tier_conflict:
            logger.info("HITL Gate 1 Triggered (similarity=%.2f, tier_conflict=%s).", similarity_score, tier_conflict)
            return {
                "gate": 1,
                "gate_type": "gate_1_scope",
                "type": "epistemic_uncertainty",
                "similarity_score": round(float(similarity_score), 3),
                "options": candidates or [],
                "prompt": (
                    f"Ambiguous scope for '{query}' (similarity={similarity_score:.2f} < 0.78). "
                    "Select an indicator or confirm the administrative baseline."
                ),
                "status": "interrupted",
            }
        return None

    def gate_2_data_governance(
        self,
        thread_id: str,
        checkpoint_id: str,
        operation_type: str,
        sql_query: str,
        row_count: int,
        parameters: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """Gate 2: Hash-bound governance sign-off for ward microdata export, imputation, or Route to PS."""
        params = dict(parameters or {})
        payload = {
            "operation": operation_type,
            "sql": sql_query.strip(),
            "rows": int(row_count),
            "params": params,
        }
        action_hash = self.compute_action_hash(payload)
        key = (thread_id, checkpoint_id, action_hash)

        cached = self._approval_cache.get(key)
        if cached and cached.get("decision") == "approved":
            return {
                "gate": 2,
                "gate_type": "gate_2_governance",
                "action_hash": action_hash,
                "status": "approved",
                "idempotent_hit": True,
                "approved_at": cached.get("decided_at"),
            }

        pending = {
            "gate": 2,
            "gate_type": "gate_2_governance",
            "type": "sensitive_action_governance",
            "thread_id": thread_id,
            "checkpoint_id": checkpoint_id,
            "operation_type": operation_type,
            "action_hash": action_hash,
            "sql_query": sql_query.strip(),
            "row_count": int(row_count),
            "parameters": params,
            "actions": ["Approve", "Edit Parameters", "Reject"],
            "prompt": (
                f"Governance Gate 2: '{operation_type}' touches {row_count} record(s). "
                "Approve exact SQL/parameters, edit parameters, or reject."
            ),
            "status": "interrupted",
        }
        self._approval_cache[key] = {
            **pending,
            "decision": "pending",
            "decided_at": None,
        }
        self._persist_hitl_record(pending, decision="pending")
        return pending

    def verify_and_consume_approval(
        self,
        thread_id: str,
        checkpoint_id: str,
        submitted_action_hash: str,
        decision: str,
        operation_type: str,
        sql_query: str,
        row_count: int,
        parameters: Optional[Dict[str, Any]] = None,
        reviewer_role: str = "staff",
    ) -> Dict[str, Any]:
        """
        Verifies cryptographic hash binding before resuming sensitive execution.
        Rejects automatically if SQL, row count, or parameters mutated after preview!
        """
        expected_hash = self.compute_action_hash({
            "operation": operation_type,
            "sql": sql_query.strip(),
            "rows": int(row_count),
            "params": dict(parameters or {}),
        })
        if submitted_action_hash != expected_hash:
            raise PermissionError(
                "HITL Gate 2 Security Violation: Execution payload changed after governance preview (action_hash mismatch)."
            )

        norm_decision = decision.strip().lower()
        if norm_decision not in ("approved", "approve", "edited", "edit", "rejected", "reject"):
            raise ValueError(f"Invalid HITL decision: {decision}")

        mapped = (
            "approved" if norm_decision in ("approved", "approve")
            else "edited" if norm_decision in ("edited", "edit")
            else "rejected"
        )
        key = (thread_id, checkpoint_id, expected_hash)
        record = {
            "thread_id": thread_id,
            "checkpoint_id": checkpoint_id,
            "action_hash": expected_hash,
            "gate_type": "gate_2_governance",
            "decision": mapped,
            "reviewer_role": reviewer_role,
            "sql_query": sql_query.strip(),
            "row_count": int(row_count),
            "parameters": dict(parameters or {}),
            "decided_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        }
        self._approval_cache[key] = record
        self._persist_hitl_record(record, decision=mapped)
        return record

    def gate_3_methodological_signoff(self, diagnostic_results: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """Gate 3: Triggered when R2 < 0.15, N < 30, or heteroskedasticity fails."""
        r2 = float(diagnostic_results.get("r_squared", 1.0))
        sample_size = int(diagnostic_results.get("sample_size", 100))
        has_heteroskedasticity = bool(diagnostic_results.get("heteroskedasticity_detected", False))

        if r2 < 0.15 or sample_size < 30 or has_heteroskedasticity:
            logger.info("HITL Gate 3 Triggered (R2=%.3f, N=%d, het=%s).", r2, sample_size, has_heteroskedasticity)
            return {
                "gate": 3,
                "gate_type": "gate_3_methodology",
                "type": "methodological_signoff",
                "diagnostics": {
                    "r_squared": r2,
                    "sample_size": sample_size,
                    "heteroskedasticity_detected": has_heteroskedasticity,
                },
                "options": [
                    {"id": "fay_herriot_sae", "label": "Use Small Area Estimation (Fay-Herriot)"},
                    {"id": "descriptive_only", "label": "Restrict to Descriptive Statistics & Caveats"},
                ],
                "prompt": (
                    f"Econometric diagnostics flagged low statistical power or variance issues "
                    f"(R2={r2:.2f}, N={sample_size}). Choose Small Area Estimation (Fay-Herriot) or descriptive statistics."
                ),
                "status": "interrupted",
            }
        return None

    def _persist_hitl_record(self, payload: Dict[str, Any], decision: str) -> None:
        if not self.dsn:
            return
        try:
            import psycopg  # type: ignore

            with psycopg.connect(self.dsn) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        INSERT INTO hitl_approvals
                            (thread_id, checkpoint_id, action_hash, gate_type, decision, sql_preview, estimated_rows, edited_parameters)
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s::jsonb)
                        ON CONFLICT (thread_id, checkpoint_id, action_hash)
                        DO UPDATE SET decision = EXCLUDED.decision, decided_at = NOW()
                        """,
                        (
                            payload["thread_id"],
                            payload["checkpoint_id"],
                            payload["action_hash"],
                            payload.get("gate_type", "gate_2_governance"),
                            decision,
                            payload.get("sql_query", ""),
                            int(payload.get("row_count", 0)),
                            json.dumps(payload.get("parameters", {}), default=str),
                        ),
                    )
                conn.commit()
        except Exception as exc:
            logger.debug("HITL approval DB write skipped: %s", exc)


hitl_gates = HITLGates()
