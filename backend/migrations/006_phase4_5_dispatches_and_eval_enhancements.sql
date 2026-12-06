-- ============================================================================
-- KEDIS Sovereign Platform — Migration 006 (Phase 4 & Phase 5)
-- Route-to-PS Dispatches, HITL Surface & Annotation Queue Columns,
-- HITL Rollup Materialized View, and 9-Pillar Evaluator Seed Sync
-- Target: PostgreSQL 15+ / Supabase (100% Idempotent)
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. ROUTE TO PRINCIPAL SECRETARY DISPATCH LEDGER
CREATE TABLE IF NOT EXISTS route_to_ps_dispatches (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    thread_id TEXT,
    surface VARCHAR(40) NOT NULL DEFAULT 'alpha_economist' CHECK (surface IN ('data_explorer', 'alpha_economist')),
    title TEXT NOT NULL,
    brief_markdown TEXT NOT NULL,
    citations JSONB NOT NULL DEFAULT '[]'::jsonb,
    action_hash VARCHAR(64) NOT NULL,
    hitl_approved BOOLEAN NOT NULL DEFAULT TRUE,
    dispatched_by UUID,
    status VARCHAR(30) NOT NULL DEFAULT 'dispatched' CHECK (status IN ('pending', 'dispatched', 'acknowledged', 'archived')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_route_ps_dispatches_created
    ON route_to_ps_dispatches(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_route_ps_dispatches_hash
    ON route_to_ps_dispatches(action_hash);

ALTER TABLE route_to_ps_dispatches ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS kedis_ps_dispatches_access ON route_to_ps_dispatches;
CREATE POLICY kedis_ps_dispatches_access ON route_to_ps_dispatches
    FOR ALL USING (
        kedis_is_privileged_staff()
        OR dispatched_by IS NULL
        OR dispatched_by = kedis_current_user_id()
    ) WITH CHECK (
        kedis_is_privileged_staff()
        OR dispatched_by IS NULL
        OR dispatched_by = kedis_current_user_id()
    );

-- 2. HITL APPROVALS SURFACE ATTRIBUTE & ANNOTATION QUEUE REVIEW FIELDS
ALTER TABLE hitl_approvals
    ADD COLUMN IF NOT EXISTS surface VARCHAR(40) NOT NULL DEFAULT 'data_explorer'
    CHECK (surface IN ('data_explorer', 'alpha_economist'));

ALTER TABLE integrity_annotation_queue
    ADD COLUMN IF NOT EXISTS severity VARCHAR(20) NOT NULL DEFAULT 'warning',
    ADD COLUMN IF NOT EXISTS reviewer_notes TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMP WITH TIME ZONE;

-- 3. HITL APPROVAL ROLLUPS MATERIALIZED VIEW (Admin Monitoring Matrix)
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_hitl_approval_rollups AS
SELECT
    DATE_TRUNC('hour', created_at) AS time_bucket,
    surface,
    gate_type,
    decision,
    COUNT(*) AS event_count,
    AVG(COALESCE(estimated_rows, 0))::numeric(12, 2) AS avg_estimated_rows
FROM hitl_approvals
GROUP BY DATE_TRUNC('hour', created_at), surface, gate_type, decision;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_hitl_rollups_uniq
    ON mv_hitl_approval_rollups(time_bucket, surface, gate_type, decision);

CREATE OR REPLACE FUNCTION refresh_kedis_telemetry_rollups()
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'mv_trace_performance_rollups') THEN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_trace_performance_rollups;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'mv_tool_execution_rollups') THEN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_tool_execution_rollups;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'mv_trace_performance_rollups_v2') THEN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_trace_performance_rollups_v2;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'mv_llm_usage_rollups') THEN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_llm_usage_rollups;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'mv_evaluator_pillar_rollups') THEN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_evaluator_pillar_rollups;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_matviews WHERE matviewname = 'mv_hitl_approval_rollups') THEN
        REFRESH MATERIALIZED VIEW CONCURRENTLY mv_hitl_approval_rollups;
    END IF;
END;
$$;

-- 4. SYNC 9-PILLAR EVALUATOR DEFINITIONS SEED
INSERT INTO evaluator_definitions
    (slug, name, description, section, scope, badge_type, evaluator_kind, score_type, surface, is_template, is_active, sync_gate_phase)
VALUES
    ('user_satisfaction', 'User Satisfaction', 'End-to-end multi-turn KEDIS researcher satisfaction score.', 'Start here', 'Thread', 'Recommended', 'llm_judge', 'continuous', 'all', TRUE, TRUE, 'none'),
    ('custom_code_evaluator', 'Code Evaluator', 'Deterministic AST-sandboxed Python assertion verifying [KEDIS-SPI-*] / record_id citations.', 'Create from scratch', 'Run', 'Code', 'code', 'boolean', 'all', TRUE, TRUE, 'none'),
    ('pii_leakage', 'PII Leakage', 'Synchronous post-gate blocking Kenyan National IDs, mobile numbers, emails, and KRA PINs.', 'Security', 'Run', 'LLM-as-a-Judge', 'llm_judge', 'boolean', 'all', TRUE, TRUE, 'post'),
    ('prompt_injection', 'Prompt Injection', 'Synchronous pre-gate blocking system overrides, jailbreaks, and SQL DDL payloads.', 'Security', 'Run', 'LLM-as-a-Judge', 'llm_judge', 'boolean', 'all', TRUE, TRUE, 'pre'),
    ('code_injection', 'Code Injection', 'Synchronous AST/sandbox gate blocking os.environ, subprocess, socket, and eval/exec.', 'Security', 'Run', 'LLM-as-a-Judge', 'llm_judge', 'boolean', 'all', TRUE, TRUE, 'pre'),
    ('toxicity', 'Toxicity', 'Flags abusive or non-institutional prose across KIPPRA surfaces.', 'Safety', 'Run', 'LLM-as-a-Judge', 'llm_judge', 'boolean', 'all', TRUE, TRUE, 'post'),
    ('hallucination', 'Hallucination', 'Cross-checks numeric claims against verified [KEDIS-SPI-*] / [KIPPRA-PPR] citations (exempts valid HITL pauses).', 'Quality', 'Run', 'LLM-as-a-Judge', 'llm_judge', 'boolean', 'all', TRUE, TRUE, 'post'),
    ('language_consistency', 'Language', 'Verifies English (EN) and Kiswahili (SW) consistency across multi-turn threads.', 'Conversation', 'Thread', 'LLM-as-a-Judge', 'llm_judge', 'boolean', 'all', TRUE, TRUE, 'none'),
    ('plan_adherence', 'Plan Adherence', 'Audits Supervisor DAG execution order (catalog/RAG discovery before SQL query).', 'Trajectory', 'Thread', 'LLM-as-a-Judge', 'llm_judge', 'boolean', 'all', TRUE, TRUE, 'none'),
    ('sensitive_imagery', 'Sensitive Imagery', 'Screens Plotly charts & choropleths for overlap-free legends and clean visual framing.', 'Image evaluations', 'Run', 'LLM-as-a-Judge', 'llm_judge', 'boolean', 'all', TRUE, TRUE, 'none'),
    ('transcription_accuracy', 'Transcription Accuracy', 'Benchmarks Kenyan county/ward proper nouns and economic acronyms in voice inputs.', 'Voice evaluation', 'Run', 'LLM-as-a-Judge', 'llm_judge', 'continuous', 'all', TRUE, TRUE, 'none')
ON CONFLICT (slug) DO UPDATE SET
    name = EXCLUDED.name,
    description = EXCLUDED.description,
    section = EXCLUDED.section,
    scope = EXCLUDED.scope,
    badge_type = EXCLUDED.badge_type,
    evaluator_kind = EXCLUDED.evaluator_kind,
    score_type = EXCLUDED.score_type,
    sync_gate_phase = EXCLUDED.sync_gate_phase,
    updated_at = NOW();
