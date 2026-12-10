"""
=============================================================================
KEDIS Sovereign LangGraph State, PostgresSaver & Ephemeral Artifact Store
=============================================================================
Provides:
  - `KEDISAgentState`: Unified multi-agent state across Data Explorer &
    AlphaEconomist Institutional GPT.
  - `PostgresSaverCheckpointer`: Thread-scoped state & rolling-summary
    persistence backed by `langgraph_checkpoints` / `agent_threads` in
    PostgreSQL (with graceful in-memory fallback for offline verification).
  - `ArtifactStore`: Ephemeral MinIO / local artifact store keeping large
    `.parquet` / GeoJSON payloads out of Cloud LLM prompts.
=============================================================================
"""

from __future__ import annotations

import datetime as dt
import json
import logging
import os
import tempfile
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional, TypedDict

logger = logging.getLogger("KEDIS.Harness.State")


class KEDISAgentState(TypedDict, total=False):
    thread_id: str
    checkpoint_id: str
    parent_checkpoint_id: Optional[str]
    surface: str  # 'data_explorer' | 'alpha_economist'
    user_id: Optional[str]
    department: str
    language: str  # 'en' | 'sw'
    ui_scope: Dict[str, Any]
    messages: List[Dict[str, Any]]
    rolling_summary: str
    original_query: str
    rewritten_query: str
    route_taken: str  # CONVERSATIONAL_OR_IDENTITY | ECONOMIC_THEORY | POLICY_RAG | EMPIRICAL_SQL | HYBRID_SYNTHESIS
    trace_label: str
    show_grounding_badge: bool
    plan_dag: List[Dict[str, Any]]
    active_artifacts: List[str]
    retrieved_records: List[Dict[str, Any]]
    policy_chunks: List[Dict[str, Any]]
    citations: List[Dict[str, Any]]
    analytics: Dict[str, Any]
    chart_spec: Optional[Dict[str, Any]]
    caveat_box: Optional[str]
    answer: str
    confidence_score: Optional[float]
    groundedness_score: Optional[float]
    pending_approval: Optional[Dict[str, Any]]
    diagnostic_flags: Dict[str, Any]
    verification_trace: List[Dict[str, Any]]
    suggested_questions: List[str]
    handoff_context: Optional[Dict[str, Any]]
    ttft_ms: int


def compact_conversation_history(
    messages: List[Dict[str, Any]],
    existing_summary: str = "",
    keep_recent: int = 8,
) -> tuple[List[Dict[str, Any]], str]:
    """Keeps the last 8 raw turns and folds older turns into a concise rolling summary."""
    msgs = list(messages or [])
    if len(msgs) <= keep_recent:
        return msgs, existing_summary

    older = msgs[:-keep_recent]
    recent = msgs[-keep_recent:]
    snippets = []
    if existing_summary:
        snippets.append(existing_summary.strip())
    for m in older:
        role = m.get("role", "user")
        text = str(m.get("content", "")).replace("\n", " ").strip()[:160]
        if text:
            snippets.append(f"{role}: {text}")

    combined = " | ".join(snippets)
    if len(combined) > 1600:
        combined = combined[-1600:]
    return recent, combined


class PostgresSaverCheckpointer:
    """
    Durable checkpoint persistence for LangGraph threads (`langgraph_checkpoints`).
    Uses `psycopg` when DATABASE_URL is configured and reachable, seamlessly backed
    by an in-process store for unit tests and local preview.
    """

    def __init__(self, dsn: Optional[str] = None) -> None:
        self.dsn = dsn or os.getenv("DATABASE_URL") or ""
        self._memory_store: Dict[str, List[Dict[str, Any]]] = {}

    def save_checkpoint(
        self,
        thread_id: str,
        surface: str,
        state: KEDISAgentState,
        checkpoint_id: Optional[str] = None,
        parent_checkpoint_id: Optional[str] = None,
        checkpoint_ns: str = "default",
    ) -> str:
        cp_id = checkpoint_id or f"cp_{uuid.uuid4().hex[:16]}"
        record = {
            "thread_id": thread_id,
            "checkpoint_ns": checkpoint_ns,
            "checkpoint_id": cp_id,
            "parent_checkpoint_id": parent_checkpoint_id,
            "surface": surface,
            "state_jsonb": state,
            "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        }
        self._memory_store.setdefault(thread_id, []).append(record)

        if self.dsn:
            try:
                import psycopg  # type: ignore

                with psycopg.connect(self.dsn) as conn:
                    with conn.cursor() as cur:
                        cur.execute(
                            """
                            INSERT INTO langgraph_checkpoints
                                (thread_id, checkpoint_ns, checkpoint_id, parent_checkpoint_id, surface, state_jsonb)
                            VALUES (%s, %s, %s, %s, %s, %s::jsonb)
                            ON CONFLICT (thread_id, checkpoint_ns, checkpoint_id)
                            DO UPDATE SET state_jsonb = EXCLUDED.state_jsonb
                            """,
                            (
                                thread_id,
                                checkpoint_ns,
                                cp_id,
                                parent_checkpoint_id,
                                surface,
                                json.dumps(state, default=str),
                            ),
                        )
                        cur.execute(
                            """
                            UPDATE agent_threads
                            SET rolling_summary = %s,
                                active_artifacts = %s::jsonb,
                                updated_at = NOW()
                            WHERE thread_id = %s
                            """,
                            (
                                state.get("rolling_summary", ""),
                                json.dumps(state.get("active_artifacts", []), default=str),
                                thread_id,
                            ),
                        )
                    conn.commit()
            except Exception as exc:
                logger.debug("PostgresSaver DB write skipped (in-memory checkpoint active): %s", exc)

        return cp_id

    def load_latest_checkpoint(self, thread_id: str, checkpoint_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
        history = self._memory_store.get(thread_id, [])
        if checkpoint_id:
            for item in reversed(history):
                if item["checkpoint_id"] == checkpoint_id:
                    return item
        if history:
            return history[-1]

        if self.dsn:
            try:
                import psycopg  # type: ignore
                from psycopg.rows import dict_row  # type: ignore

                with psycopg.connect(self.dsn, row_factory=dict_row) as conn:
                    with conn.cursor() as cur:
                        if checkpoint_id:
                            cur.execute(
                                "SELECT * FROM langgraph_checkpoints WHERE thread_id = %s AND checkpoint_id = %s LIMIT 1",
                                (thread_id, checkpoint_id),
                            )
                        else:
                            cur.execute(
                                "SELECT * FROM langgraph_checkpoints WHERE thread_id = %s ORDER BY created_at DESC LIMIT 1",
                                (thread_id,),
                            )
                        return cur.fetchone()
            except Exception as exc:
                logger.debug("PostgresSaver DB read skipped: %s", exc)
        return None


class ArtifactStore:
    """Manages MinIO / local ephemeral artifact storage so Cloud LLM context never bloats."""

    def __init__(self) -> None:
        self.bucket = os.getenv("MINIO_BUCKET", "kedis-sovereign-artifacts")
        self.local_root = Path(os.getenv("KEDIS_ARTIFACT_DIR", Path(tempfile.gettempdir()) / "kedis_artifacts")).resolve()
        self.local_root.mkdir(parents=True, exist_ok=True)
        self._mem_artifacts: Dict[str, bytes] = {}

    def store_artifact(self, artifact_id: str, data: bytes, mime_type: str = "application/octet-stream") -> str:
        safe_id = "".join(c if c.isalnum() or c in ("-", "_", ".") else "_" for c in artifact_id)
        self._mem_artifacts[safe_id] = data
        target = (self.local_root / safe_id).resolve()
        if str(target).startswith(str(self.local_root) + os.sep):
            target.write_bytes(data)
        return f"minio://{self.bucket}/{safe_id}"

    def retrieve_artifact(self, artifact_id: str) -> bytes:
        safe_id = "".join(c if c.isalnum() or c in ("-", "_", ".") else "_" for c in artifact_id.split("/")[-1])
        if safe_id in self._mem_artifacts:
            return self._mem_artifacts[safe_id]
        target = (self.local_root / safe_id).resolve()
        if str(target).startswith(str(self.local_root) + os.sep) and target.is_file():
            return target.read_bytes()
        return b""


checkpointer = PostgresSaverCheckpointer()
artifact_store = ArtifactStore()
