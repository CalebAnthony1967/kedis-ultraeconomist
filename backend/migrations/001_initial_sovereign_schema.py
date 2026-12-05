"""
=============================================================================
KEDIS Migration 001: Initial Sovereign Schema, Catalog, Telemetry & Rollups
=============================================================================
"""

from pathlib import Path

revision = "001_initial_sovereign_schema"
down_revision = None

SQL_PATH = Path(__file__).with_suffix(".sql")


def get_migration_sql() -> str:
    return SQL_PATH.read_text(encoding="utf-8")


def upgrade(op=None) -> None:
    sql = get_migration_sql()
    if op is not None:
        op.execute(sql)


def downgrade(op=None) -> None:
    drop_sql = """
    DROP MATERIALIZED VIEW IF EXISTS mv_tool_execution_rollups CASCADE;
    DROP MATERIALIZED VIEW IF EXISTS mv_trace_performance_rollups CASCADE;
    DROP TABLE IF EXISTS evaluator_scores CASCADE;
    DROP TABLE IF EXISTS agent_runs CASCADE;
    DROP TABLE IF EXISTS agent_threads CASCADE;
    DROP TABLE IF EXISTS metric_catalog CASCADE;
    """
    if op is not None:
        op.execute(drop_sql)
