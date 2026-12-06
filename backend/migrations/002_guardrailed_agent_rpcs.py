"""
=============================================================================
KEDIS Migration 002: Guardrailed Agent Catalog & County Tier RPCs
=============================================================================
"""

from pathlib import Path

revision = "002_guardrailed_agent_rpcs"
down_revision = "001_initial_sovereign_schema"

SQL_PATH = Path(__file__).with_suffix(".sql")


def get_migration_sql() -> str:
    return SQL_PATH.read_text(encoding="utf-8")


def upgrade(op=None) -> None:
    sql = get_migration_sql()
    if op is not None:
        op.execute(sql)


def downgrade(op=None) -> None:
    drop_sql = """
    DROP FUNCTION IF EXISTS get_county_catalog_summary(TEXT, TEXT, TEXT, INT) CASCADE;
    DROP FUNCTION IF EXISTS search_metric_catalog_hybrid(TEXT, TEXT, TEXT, INT) CASCADE;
    """
    if op is not None:
        op.execute(drop_sql)
