"""
=============================================================================
KEDIS Phase 1 Verification Suite
=============================================================================
Validates:
  1. Complete unbroken Alembic revision chain (001 -> 002 -> 003 -> 004 -> 005).
  2. Every required Phase 1 schema artifact is present and SQL-balanced:
     - metric_catalog + weighted aggregation trigger + small-cell suppression
     - kippra_repo_documents & kippra_repo_chunks (pgvector + tsvector GIN + RRF RPC)
     - agent_threads, agent_runs, evaluator_scores, langgraph_checkpoints, hitl_approvals
     - kedis_agent_ro least-privilege hardening + RBAC PostgreSQL RLS policies
     - P50 / P99 materialized views & concurrent refresh function
  3. Dual-mode LLM & sovereign config invariants in .env.example & docker-compose.yml.
=============================================================================
"""

import importlib.util
import re
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS_DIR = ROOT / "backend" / "migrations"


def _load_module(path: Path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    module = importlib.util.module_from_spec(spec)
    assert spec and spec.loader
    spec.loader.exec_module(module)
    return module


class Phase1MigrationsTests(unittest.TestCase):
    def test_alembic_revision_chain_is_complete(self):
        expected_chain = [
            ("001_initial_sovereign_schema.py", None),
            ("002_guardrailed_agent_rpcs.py", "001_initial_sovereign_schema"),
            ("003_evaluators_automations_alerts.py", "002_guardrailed_agent_rpcs"),
            ("004_prompt_agent_playground.py", "003_evaluators_automations_alerts"),
            ("005_unified_kedis_repo_and_rls.py", "004_prompt_agent_playground"),
        ]
        self.assertTrue((ROOT / "backend" / "alembic.ini").exists())
        self.assertTrue((MIGRATIONS_DIR / "env.py").exists())

        for filename, expected_down in expected_chain:
            mod = _load_module(MIGRATIONS_DIR / filename)
            self.assertEqual(mod.revision, filename.replace(".py", ""))
            self.assertEqual(mod.down_revision, expected_down)
            sql_text = mod.get_migration_sql()
            self.assertGreater(len(sql_text.strip()), 200)
            self.assertEqual(sql_text.count("$$") % 2, 0, f"Unbalanced $$ block in {filename}")

    def test_phase1_schema_objects_present(self):
        sql_001 = (MIGRATIONS_DIR / "001_initial_sovereign_schema.sql").read_text(encoding="utf-8")
        sql_005 = (MIGRATIONS_DIR / "005_unified_kedis_repo_and_rls.sql").read_text(encoding="utf-8")
        combined = sql_001 + "\n" + sql_005

        required_objects = [
            "CREATE TABLE IF NOT EXISTS metric_catalog",
            "enforce_metric_catalog_weighted_agg",
            "kedis_compute_weighted_metric",
            "kedis_suppress_small_cell",
            "CREATE TABLE IF NOT EXISTS kippra_repo_documents",
            "CREATE TABLE IF NOT EXISTS kippra_repo_chunks",
            "USING gin (search_tsv)",
            "search_kippra_repo_hybrid",
            "CREATE TABLE IF NOT EXISTS agent_threads",
            "CREATE TABLE IF NOT EXISTS agent_runs",
            "CREATE TABLE IF NOT EXISTS evaluator_scores",
            "CREATE TABLE IF NOT EXISTS langgraph_checkpoints",
            "CREATE TABLE IF NOT EXISTS hitl_approvals",
            "UNIQUE (thread_id, checkpoint_id, action_hash)",
            "kedis_agent_ro",
            "default_transaction_read_only = on",
            "ENABLE ROW LEVEL SECURITY",
            "mv_trace_performance_rollups_v2",
            "mv_llm_usage_rollups",
            "mv_evaluator_pillar_rollups",
            "PERCENTILE_CONT(0.50)",
            "PERCENTILE_CONT(0.99)",
            "refresh_kedis_telemetry_rollups",
        ]
        for token in required_objects:
            self.assertIn(token, combined, f"Missing required Phase 1 SQL object/clause: {token}")

        # Verify permissive USING (true) policies from 001/002 are explicitly replaced in 005
        self.assertIn("DROP POLICY IF EXISTS staff_isolation_threads ON agent_threads", sql_005)
        self.assertIn("DROP POLICY IF EXISTS staff_read_write_runs ON agent_runs", sql_005)
        self.assertIn("DROP POLICY IF EXISTS staff_read_write_evals ON evaluator_scores", sql_005)
        non_comment_sql_005 = "\n".join(
            line for line in sql_005.splitlines() if not line.lstrip().startswith("--")
        )
        self.assertNotIn("USING (true)", non_comment_sql_005)

    def test_dual_mode_env_and_docker_compose_invariants(self):
        env_example = (ROOT / ".env.example").read_text(encoding="utf-8")
        compose = (ROOT / "docker-compose.yml").read_text(encoding="utf-8")

        self.assertIn('LLM_MODE="cloud"', env_example)
        self.assertIn("# [LOCAL_LLM_PIPELINE - UNCOMMENT WHEN LOCAL INFERENCE SERVER IS READY]", env_example)
        self.assertIn("# LOCAL_VLLM_BASE_URL=", env_example)
        self.assertIn("# LOCAL_OPENVINO_BASE_URL=", env_example)
        # Ensure no literal secrets leaked into .env.example
        self.assertFalse(re.search(r"ghp_[A-Za-z0-9]{10,}|sk-[A-Za-z0-9]{20,}", env_example))

        self.assertIn("# [LOCAL_LLM_PIPELINE - UNCOMMENT WHEN LOCAL INFERENCE SERVER IS READY]", compose)
        self.assertIn("# vllm:", compose)
        self.assertIn("# openvino:", compose)


if __name__ == "__main__":
    unittest.main()
