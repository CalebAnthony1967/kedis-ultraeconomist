"""
=============================================================================
KEDIS Module 7 Migration: Prompt & Agent Playground IDE
=============================================================================
Creates PostgreSQL schema tables:
  - prompt_registry_commits
  - playground_golden_datasets
  - playground_eval_runs
=============================================================================
"""

from pathlib import Path

revision = "004_prompt_agent_playground"
down_revision = "003_evaluators_automations_alerts"

SQL_PATH = Path(__file__).with_suffix(".sql")


def get_migration_sql() -> str:
    return SQL_PATH.read_text(encoding="utf-8")


def upgrade(op=None) -> None:
    sql = get_migration_sql()
    if op is not None:
        op.execute(sql)


def downgrade(op=None) -> None:
    drop_sql = """
    DROP TABLE IF EXISTS playground_eval_runs CASCADE;
    DROP TABLE IF EXISTS playground_golden_datasets CASCADE;
    DROP TABLE IF EXISTS prompt_registry_commits CASCADE;
    """
    if op is not None:
        op.execute(drop_sql)
