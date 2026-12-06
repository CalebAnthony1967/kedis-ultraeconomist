"""
=============================================================================
KEDIS Phase 4 & 5 Migration: Route-to-PS Dispatches & Evaluator Enhancements
=============================================================================
Adds / updates PostgreSQL schema components:
  - route_to_ps_dispatches ledger + RBAC RLS policies
  - hitl_approvals.surface column
  - integrity_annotation_queue.severity, reviewer_notes, and reviewed_at
  - mv_hitl_approval_rollups materialized view + safe refresh function
  - 9-pillar evaluator_definitions canonical seed synchronization
=============================================================================
"""

from pathlib import Path

revision = "006_phase4_5_dispatches_and_eval_enhancements"
down_revision = "005_unified_kedis_repo_and_rls"

SQL_PATH = Path(__file__).with_suffix(".sql")


def get_migration_sql() -> str:
    return SQL_PATH.read_text(encoding="utf-8")


def upgrade(op=None) -> None:
    sql = get_migration_sql()
    if op is not None:
        op.execute(sql)


def downgrade(op=None) -> None:
    drop_sql = """
    DROP MATERIALIZED VIEW IF EXISTS mv_hitl_approval_rollups CASCADE;
    DROP TABLE IF EXISTS route_to_ps_dispatches CASCADE;
    ALTER TABLE integrity_annotation_queue
        DROP COLUMN IF EXISTS reviewed_at,
        DROP COLUMN IF EXISTS reviewer_notes,
        DROP COLUMN IF EXISTS severity;
    ALTER TABLE hitl_approvals
        DROP COLUMN IF EXISTS surface;
    """
    if op is not None:
        op.execute(drop_sql)
