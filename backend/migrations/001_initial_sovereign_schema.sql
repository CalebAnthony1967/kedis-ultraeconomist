-- ============================================================================
-- KEDIS Sovereign Deep Agent & Admin Control Plane — Phase 1 Migration
-- Target: PostgreSQL + PostGIS + pgvector (Supabase)
-- ============================================================================

-- Enable required extensions
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "postgis";
CREATE EXTENSION IF NOT EXISTS "vector";

-- 1. METRIC CATALOG & SEMANTIC LAYER
CREATE TABLE IF NOT EXISTS metric_catalog (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    indicator_code VARCHAR(100) UNIQUE NOT NULL,
    name VARCHAR(255) NOT NULL,
    domain VARCHAR(100) NOT NULL,
    subdomain VARCHAR(100),
    unit VARCHAR(50) NOT NULL CHECK (unit IN ('Number', 'Percentage', 'Rate', 'Currency', 'Index')),
    valid_aggregation VARCHAR(50) NOT NULL CHECK (valid_aggregation IN ('SUM', 'WEIGHTED_AVG', 'NONE', 'AVERAGE')),
    numerator_col VARCHAR(100),
    denominator_col VARCHAR(100),
    source_agency VARCHAR(150) NOT NULL,
    temporal_coverage VARCHAR(50) DEFAULT '2013-2024',
    methodology_text TEXT,
    methodology_embedding VECTOR(384), -- pgvector for methodology RAG
    is_active BOOLEAN DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Index for pgvector similarity search
CREATE INDEX IF NOT EXISTS idx_metric_catalog_embedding ON metric_catalog 
USING ivfflat (methodology_embedding vector_cosine_ops) WITH (lists = 100);

-- 2. AGENT THREADS (Multi-turn research conversations)
CREATE TABLE IF NOT EXISTS agent_threads (
    thread_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    surface VARCHAR(50) NOT NULL CHECK (surface IN ('data_explorer', 'alpha_economist')),
    user_id UUID,
    department VARCHAR(100),
    metadata_jsonb JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_threads_surface ON agent_threads(surface);
CREATE INDEX IF NOT EXISTS idx_agent_threads_metadata ON agent_threads USING gin (metadata_jsonb);

-- 3. AGENT RUNS (Granular trace & span telemetry)
CREATE TABLE IF NOT EXISTS agent_runs (
    run_id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    thread_id UUID REFERENCES agent_threads(thread_id) ON DELETE CASCADE,
    trace_id UUID NOT NULL,
    depth INT NOT NULL DEFAULT 0,
    run_type VARCHAR(50) NOT NULL CHECK (run_type IN ('chain', 'llm', 'tool', 'retriever', 'middleware')),
    status VARCHAR(30) NOT NULL CHECK (status IN ('success', 'error', 'interrupted', 'cancelled', 'pending')),
    ttft_ms INT DEFAULT 0,
    latency_ms INT DEFAULT 0,
    input_tokens INT DEFAULT 0,
    output_tokens INT DEFAULT 0,
    compute_cost NUMERIC(10, 6) DEFAULT 0.000000,
    inputs_json JSONB DEFAULT '{}'::jsonb,
    outputs_json JSONB DEFAULT '{}'::jsonb,
    error_payload TEXT,
    metadata_jsonb JSONB DEFAULT '{}'::jsonb,
    user_feedback VARCHAR(20) CHECK (user_feedback IN ('thumbs_up', 'thumbs_down', 'neutral')),
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_agent_runs_trace ON agent_runs(trace_id);
CREATE INDEX IF NOT EXISTS idx_agent_runs_status ON agent_runs(status);
CREATE INDEX IF NOT EXISTS idx_agent_runs_type ON agent_runs(run_type);
CREATE INDEX IF NOT EXISTS idx_agent_runs_metadata ON agent_runs USING gin (metadata_jsonb);

-- 4. EVALUATOR SCORES (9 Operational Pillars)
CREATE TABLE IF NOT EXISTS evaluator_scores (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    run_id UUID REFERENCES agent_runs(run_id) ON DELETE CASCADE,
    trace_id UUID NOT NULL,
    pillar_name VARCHAR(100) NOT NULL, -- e.g., 'hallucination', 'prompt_injection', 'pii_leakage', 'trajectory_accuracy'
    score NUMERIC(5, 4) NOT NULL, -- 0.0000 to 1.0000
    evaluator_type VARCHAR(50) NOT NULL CHECK (evaluator_type IN ('deterministic_code', 'llm_as_a_judge', 'security_gate')),
    passed BOOLEAN NOT NULL,
    details_json JSONB DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_evaluator_scores_pillar ON evaluator_scores(pillar_name);
CREATE INDEX IF NOT EXISTS idx_evaluator_scores_passed ON evaluator_scores(passed);

-- 5. LEAST-PRIVILEGE ROLE & RLS SECURITY
DO $$
BEGIN
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'kedis_agent_ro') THEN
        CREATE ROLE kedis_agent_ro NOLOGIN;
    END IF;
END
$$;

GRANT USAGE ON SCHEMA public TO kedis_agent_ro;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO kedis_agent_ro;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO kedis_agent_ro;

-- Enable Row-Level Security
ALTER TABLE agent_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE agent_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluator_scores ENABLE ROW LEVEL SECURITY;

CREATE POLICY staff_isolation_threads ON agent_threads 
    USING (true); -- scoped to staff RBAC in application layer

CREATE POLICY staff_isolation_runs ON agent_runs 
    USING (true);

CREATE POLICY staff_isolation_evals ON evaluator_scores 
    USING (true);

-- 6. MATERIALIZED VIEWS FOR ROLLUPS (P50 & P99 Analytics)
CREATE MATERIALIZED VIEW IF NOT EXISTS mv_trace_performance_rollups AS
SELECT 
    DATE_TRUNC('hour', created_at) AS time_bucket,
    status,
    COUNT(*) AS total_traces,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY latency_ms)::numeric, 2) AS p50_latency_ms,
    ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY latency_ms)::numeric, 2) AS p99_latency_ms,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY ttft_ms)::numeric, 2) AS p50_ttft_ms,
    ROUND(PERCENTILE_CONT(0.99) WITHIN GROUP (ORDER BY ttft_ms)::numeric, 2) AS p99_ttft_ms,
    SUM(compute_cost) AS total_cost,
    SUM(input_tokens) AS total_input_tokens,
    SUM(output_tokens) AS total_output_tokens
FROM agent_runs
WHERE depth = 0
GROUP BY DATE_TRUNC('hour', created_at), status;

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_trace_perf ON mv_trace_performance_rollups(time_bucket, status);

CREATE MATERIALIZED VIEW IF NOT EXISTS mv_tool_execution_rollups AS
SELECT 
    DATE_TRUNC('hour', created_at) AS time_bucket,
    metadata_jsonb->>'tool_name' AS tool_name,
    COUNT(*) AS execution_count,
    ROUND(PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY latency_ms)::numeric, 2) AS p50_latency_ms,
    SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END)::numeric / COUNT(*) AS error_rate
FROM agent_runs
WHERE run_type = 'tool'
GROUP BY DATE_TRUNC('hour', created_at), metadata_jsonb->>'tool_name';

CREATE UNIQUE INDEX IF NOT EXISTS idx_mv_tool_perf ON mv_tool_execution_rollups(time_bucket, tool_name);
