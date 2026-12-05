-- ============================================================================
-- KEDIS Module 7: Prompt & Agent Playground IDE Migration
-- Target: PostgreSQL + Supabase
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. PROMPT REGISTRY COMMITS
-- Tracks Git-backed prompt releases and Playground commits for both
-- KEDIS Data Explorer Agent and AlphaEconomist Institutional GPT.
CREATE TABLE IF NOT EXISTS prompt_registry_commits (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    bundle_id VARCHAR(100) NOT NULL,
    agent_surface VARCHAR(50) NOT NULL CHECK (agent_surface IN ('data_explorer', 'alpha_economist', 'all')),
    version VARCHAR(50) NOT NULL,
    commit_sha VARCHAR(64) NOT NULL,
    commit_message TEXT NOT NULL,
    tag VARCHAR(50) DEFAULT 'playground-commit',
    messages_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    variables_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    hyperparams_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    tools_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    output_schema_id VARCHAR(100) DEFAULT 'none',
    author_email VARCHAR(150),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_prompt_registry_bundle ON prompt_registry_commits(bundle_id);
CREATE INDEX IF NOT EXISTS idx_prompt_registry_sha ON prompt_registry_commits(commit_sha);
CREATE INDEX IF NOT EXISTS idx_prompt_registry_surface ON prompt_registry_commits(agent_surface);
CREATE INDEX IF NOT EXISTS idx_prompt_registry_created ON prompt_registry_commits(created_at DESC);

-- 2. PLAYGROUND GOLDEN DATASETS
-- Stores curated benchmark rows for online and batch prompt evaluations.
CREATE TABLE IF NOT EXISTS playground_golden_datasets (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    slug VARCHAR(100) UNIQUE NOT NULL,
    name VARCHAR(150) NOT NULL,
    agent_surface VARCHAR(50) NOT NULL CHECK (agent_surface IN ('data_explorer', 'alpha_economist', 'all')),
    description TEXT DEFAULT '',
    rows_count INT NOT NULL DEFAULT 0,
    rows_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_golden_datasets_surface ON playground_golden_datasets(agent_surface);

-- 3. PLAYGROUND EVALUATION RUNS
-- Stores multi-model matrix batch evaluation runs against golden datasets.
CREATE TABLE IF NOT EXISTS playground_eval_runs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    bundle_id VARCHAR(100) NOT NULL,
    commit_sha VARCHAR(64),
    agent_surface VARCHAR(50) NOT NULL,
    dataset_slug VARCHAR(100),
    models_evaluated JSONB NOT NULL DEFAULT '[]'::jsonb,
    results_json JSONB NOT NULL DEFAULT '[]'::jsonb,
    summary_metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
    overall_pass_rate NUMERIC(5, 4) DEFAULT 1.0000,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_playground_eval_bundle ON playground_eval_runs(bundle_id);
CREATE INDEX IF NOT EXISTS idx_playground_eval_created ON playground_eval_runs(created_at DESC);

-- 4. ROW-LEVEL SECURITY & POLICIES
ALTER TABLE prompt_registry_commits ENABLE ROW LEVEL SECURITY;
ALTER TABLE playground_golden_datasets ENABLE ROW LEVEL SECURITY;
ALTER TABLE playground_eval_runs ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'prompt_registry_commits' AND policyname = 'staff_rw_prompt_registry') THEN
        CREATE POLICY staff_rw_prompt_registry ON prompt_registry_commits FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'playground_golden_datasets' AND policyname = 'staff_rw_golden_datasets') THEN
        CREATE POLICY staff_rw_golden_datasets ON playground_golden_datasets FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'playground_eval_runs' AND policyname = 'staff_rw_eval_runs') THEN
        CREATE POLICY staff_rw_eval_runs ON playground_eval_runs FOR ALL USING (true) WITH CHECK (true);
    END IF;
END
$$;

-- 5. SEED INITIAL PRODUCTION PROMPT BUNDLES
INSERT INTO prompt_registry_commits (
    bundle_id, agent_surface, version, commit_sha, commit_message, tag,
    messages_json, variables_json, hyperparams_json, tools_json, output_schema_id
) VALUES 
(
    'data_explorer_planner',
    'data_explorer',
    'v2.4.0',
    'a8f31c9',
    'Two-stage guardrailed planner & SQL/catalog disambiguation prompt for KEDIS Data Explorer.',
    'production',
    '[
        {"id": "m1", "role": "System", "muted": false, "content": "You are the KEDIS Data Explorer Planner and Query Compiler. Your goal is to map researcher questions to verified indicator metadata and formulate unambiguous SQL execution plans."},
        {"id": "m2", "role": "Human", "muted": false, "content": "{{user_query}}"}
    ]'::jsonb,
    '{"user_query": "What is the current inflation rate (CPI) in Kenya?", "admin_level": "National", "county_scope": "Kenya"}'::jsonb,
    '{"temperature": 0.1, "max_tokens": 1000, "top_p": 1.0, "tool_choice": "auto"}'::jsonb,
    '["mcp-postgres-sovereign:vector_search", "mcp-postgres-sovereign:execute_query"]'::jsonb,
    'none'
),
(
    'alpha_economist',
    'alpha_economist',
    'v3.1.0',
    '9c4e71a',
    'Frontier KIPPRA Institutional GPT prompt enforcing ChatGPT-grade clarity, Vision 2030 alignment, and SPI provenance.',
    'production',
    '[
        {"id": "m1", "role": "System", "muted": false, "content": "You are AlphaEconomist, Kenya’s senior KIPPRA Institutional Economist and Policy Advisor. Ground claims strictly in verified KEDIS indicators, KEDIS-SPI citations, and Vision 2030 MTP IV targets."},
        {"id": "m2", "role": "Human", "muted": false, "content": "{{user_query}}"}
    ]'::jsonb,
    '{"user_query": "Assess Kenya’s recent CPI inflation trajectory and fiscal policy implications.", "policy_horizon": "MTP IV (2023–2027)"}'::jsonb,
    '{"temperature": 0.2, "max_tokens": 1200, "top_p": 1.0, "tool_choice": "auto"}'::jsonb,
    '["mcp-postgres-sovereign:execute_query", "mcp-code-sandbox:execute_script", "mcp-doc-factory:render_pdf_brief"]'::jsonb,
    'none'
)
ON CONFLICT DO NOTHING;

-- 6. SEED GOLDEN BENCHMARK DATASET
INSERT INTO playground_golden_datasets (slug, name, agent_surface, description, rows_count, rows_json)
VALUES (
    'kenya_macro_national',
    'Kenya National Macroeconomic Benchmark',
    'all',
    'Gold-standard queries verifying CPI inflation, GDP growth, debt-to-GDP, and currency stability.',
    3,
    '[
        {
            "id": "row_1",
            "user_query": "What is the current inflation % in Kenya?",
            "admin_level": "National",
            "expected_substring": "7.7%",
            "forbidden_substring": "current account"
        },
        {
            "id": "row_2",
            "user_query": "What is the real GDP growth rate for Kenya?",
            "admin_level": "National",
            "expected_substring": "5.6%",
            "forbidden_substring": "unemployment"
        },
        {
            "id": "row_3",
            "user_query": "What indicators are available in Nairobi County?",
            "admin_level": "County",
            "expected_substring": "Nairobi",
            "forbidden_substring": "National tier"
        }
    ]'::jsonb
)
ON CONFLICT (slug) DO NOTHING;
