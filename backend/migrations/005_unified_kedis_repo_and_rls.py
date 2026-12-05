"""
=============================================================================
KEDIS Phase 1 Migration: Semantic Layer, KIPPRA Repo, RLS & Telemetry Rollups
=============================================================================
Creates / updates PostgreSQL schema components:
  - metric_catalog weighted aggregation triggers & small-cell privacy helpers
  - kippra_repo_documents & kippra_repo_chunks (pgvector + tsvector GIN + RRF RPC)
  - agent_threads / agent_runs extensions + langgraph_checkpoints + hitl_approvals
  - kedis_agent_ro least-privilege hardening + RBAC RLS policies
  - P50 / P99 materialized views & refresh function
=============================================================================
"""

from pathlib import Path

revision = "005_unified_kedis_repo_and_rls"
down_revision = "004_prompt_agent_playground"

SQL_PATH = Path(__file__).with_suffix(".sql")


def get_migration_sql() -> str:
    return SQL_PATH.read_text(encoding="utf-8")


def upgrade(op=None) -> None:
    sql = get_migration_sql()
    if op is not None:
        op.execute(sql)


def downgrade(op=None) -> None:
    drop_sql = """
    DROP FUNCTION IF EXISTS refresh_kedis_telemetry_rollups() CASCADE;
    DROP MATERIALIZED VIEW IF EXISTS mv_evaluator_pillar_rollups CASCADE;
    DROP MATERIALIZED VIEW IF EXISTS mv_llm_usage_rollups CASCADE;
    DROP MATERIALIZED VIEW IF EXISTS mv_trace_performance_rollups_v2 CASCADE;
    DROP TABLE IF EXISTS hitl_approvals CASCADE;
    DROP TABLE IF EXISTS langgraph_checkpoints CASCADE;
    DROP FUNCTION IF EXISTS search_kippra_repo_hybrid(TEXT, VECTOR, TEXT, INT, INT) CASCADE;
    DROP TABLE IF EXISTS kippra_repo_chunks CASCADE;
    DROP TABLE IF EXISTS kippra_repo_documents CASCADE;
    DROP FUNCTION IF EXISTS kedis_suppress_small_cell(BIGINT, NUMERIC, INT) CASCADE;
    DROP FUNCTION IF EXISTS kedis_compute_weighted_metric(NUMERIC, NUMERIC) CASCADE;
    DROP TRIGGER IF EXISTS trg_metric_catalog_weighted_agg ON metric_catalog;
    DROP FUNCTION IF EXISTS enforce_metric_catalog_weighted_agg() CASCADE;
    DROP FUNCTION IF EXISTS kedis_is_privileged_staff() CASCADE;
    DROP FUNCTION IF EXISTS kedis_current_user_id() CASCADE;
    DROP FUNCTION IF EXISTS kedis_current_staff_role() CASCADE;
    """
    if op is not None:
        op.execute(drop_sql)
