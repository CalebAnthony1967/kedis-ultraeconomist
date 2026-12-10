"""
=============================================================================
KEDIS Module 2 Migration: Evaluators, Automations & Alerts Suite
=============================================================================
Creates PostgreSQL schema tables:
  - evaluator_definitions
  - evaluation_automations
  - evaluation_alerts
  - alert_incidents
  - integrity_annotation_queue
=============================================================================
"""

from pathlib import Path

revision = "003_evaluators_automations_alerts"
down_revision = "002_guardrailed_agent_rpcs"

SQL_PATH = Path(__file__).with_suffix(".sql")


def get_migration_sql() -> str:
    return SQL_PATH.read_text(encoding="utf-8")


def upgrade(op=None) -> None:
    sql = get_migration_sql()
    if op is not None:
        op.execute(sql)


def downgrade(op=None) -> None:
    drop_sql = """
    DROP TABLE IF EXISTS integrity_annotation_queue CASCADE;
    DROP TABLE IF EXISTS alert_incidents CASCADE;
    DROP TABLE IF EXISTS evaluation_alerts CASCADE;
    DROP TABLE IF EXISTS evaluation_automations CASCADE;
    DROP TABLE IF EXISTS evaluator_definitions CASCADE;
    """
    if op is not None:
        op.execute(drop_sql)
