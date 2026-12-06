"""
=============================================================================
KEDIS Migration 007: Indicators Hybrid Search & Multi-Tier County Resolution RPC
=============================================================================
"""

from pathlib import Path

revision = "007_indicators_hybrid_search_and_county_rpc"
down_revision = "006_phase4_5_dispatches_and_eval_enhancements"

SQL_PATH = Path(__file__).with_suffix(".sql")


def get_migration_sql() -> str:
    return SQL_PATH.read_text(encoding="utf-8")


def upgrade(op=None) -> None:
    sql = get_migration_sql()
    if op is not None:
        op.execute(sql)


def downgrade(op=None) -> None:
    drop_sql = """
    DROP FUNCTION IF EXISTS search_indicators_sovereign(TEXT, TEXT, TEXT, TEXT, INT, INT, INT) CASCADE;
    ALTER TABLE copilot_conversations
        DROP COLUMN IF EXISTS analysis,
        DROP COLUMN IF EXISTS retrieved_indicator_ids,
        DROP COLUMN IF EXISTS structured_context;
    """
    if op is not None:
        op.execute(drop_sql)
