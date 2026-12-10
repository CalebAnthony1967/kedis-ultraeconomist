-- ============================================================================
-- KEDIS Module 2: Evaluators, Automations & Alerts Suite Migration
-- Target: PostgreSQL + Supabase
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- 1. EVALUATOR DEFINITIONS (32 Templates + Custom Judges / Code / Decision Models)
CREATE TABLE IF NOT EXISTS evaluator_definitions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    slug VARCHAR(120) UNIQUE NOT NULL,
    name VARCHAR(150) NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    section VARCHAR(80) NOT NULL,
    scope VARCHAR(20) NOT NULL CHECK (scope IN ('Thread', 'Run')),
    badge_type VARCHAR(40) NOT NULL CHECK (badge_type IN ('Recommended', 'New', 'LLM-as-a-Judge', 'Code')),
    evaluator_kind VARCHAR(30) NOT NULL CHECK (evaluator_kind IN ('llm_judge', 'code', 'decision_model')),
    score_type VARCHAR(30) NOT NULL DEFAULT 'boolean' CHECK (score_type IN ('boolean', 'continuous', 'categorical')),
    surface VARCHAR(40) NOT NULL DEFAULT 'all' CHECK (surface IN ('data_explorer', 'alpha_economist', 'all')),
    is_template BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sync_gate_phase VARCHAR(20) NOT NULL DEFAULT 'none' CHECK (sync_gate_phase IN ('none', 'pre', 'post')),
    judge_system_prompt TEXT DEFAULT '',
    judge_user_prompt TEXT DEFAULT '',
    code_body TEXT DEFAULT '',
    decision_categories JSONB DEFAULT '[]'::jsonb,
    pass_rate NUMERIC(5, 4) DEFAULT 1.0000,
    run_count INT DEFAULT 0,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_evaluator_defs_section ON evaluator_definitions(section);
CREATE INDEX IF NOT EXISTS idx_evaluator_defs_active ON evaluator_definitions(is_active);
CREATE INDEX IF NOT EXISTS idx_evaluator_defs_surface ON evaluator_definitions(surface);

-- 2. ONLINE EVALUATION AUTOMATIONS
CREATE TABLE IF NOT EXISTS evaluation_automations (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(160) NOT NULL,
    surface VARCHAR(40) NOT NULL DEFAULT 'all' CHECK (surface IN ('data_explorer', 'alpha_economist', 'all')),
    environment VARCHAR(30) NOT NULL DEFAULT 'production' CHECK (environment IN ('production', 'staging', 'all')),
    status_filter JSONB NOT NULL DEFAULT '["success", "interrupted", "error"]'::jsonb,
    admin_tier VARCHAR(40) DEFAULT 'All',
    sampling_rate INT NOT NULL DEFAULT 25 CHECK (sampling_rate >= 1 AND sampling_rate <= 100),
    override_hitl_or_thumbs_down BOOLEAN NOT NULL DEFAULT TRUE,
    evaluator_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    queue_on_fail BOOLEAN NOT NULL DEFAULT TRUE,
    fail_threshold NUMERIC(5, 4) NOT NULL DEFAULT 0.7000,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    triggered_count INT NOT NULL DEFAULT 0,
    last_run_at TIMESTAMP WITH TIME ZONE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 3. ALERT RULES
CREATE TABLE IF NOT EXISTS evaluation_alerts (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    name VARCHAR(160) NOT NULL,
    trigger_metric VARCHAR(60) NOT NULL CHECK (trigger_metric IN (
        'pass_rate_below',
        'security_violation_count',
        'trace_error_rate_above',
        'p99_latency_above'
    )),
    threshold_value NUMERIC(10, 4) NOT NULL,
    window_minutes INT NOT NULL DEFAULT 60 CHECK (window_minutes IN (15, 60, 1440)),
    surface VARCHAR(40) NOT NULL DEFAULT 'all' CHECK (surface IN ('data_explorer', 'alpha_economist', 'all')),
    channels_json JSONB NOT NULL DEFAULT '["in_app"]'::jsonb,
    webhook_url TEXT DEFAULT '',
    email_recipients TEXT DEFAULT '',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- 4. ALERT INCIDENTS LOG
CREATE TABLE IF NOT EXISTS alert_incidents (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    alert_id UUID REFERENCES evaluation_alerts(id) ON DELETE SET NULL,
    rule_name VARCHAR(160) NOT NULL,
    severity VARCHAR(20) NOT NULL DEFAULT 'warning' CHECK (severity IN ('critical', 'warning', 'info')),
    metric_value NUMERIC(10, 4) NOT NULL DEFAULT 0,
    affected_trace_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
    message TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'acknowledged', 'resolved')),
    triggered_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    acknowledged_at TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_alert_incidents_status ON alert_incidents(status);
CREATE INDEX IF NOT EXISTS idx_alert_incidents_triggered ON alert_incidents(triggered_at DESC);

-- 5. INTEGRITY WORKBENCH ANNOTATION QUEUE (Target for failing automated traces)
CREATE TABLE IF NOT EXISTS integrity_annotation_queue (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    trace_id TEXT NOT NULL,
    run_id TEXT,
    surface VARCHAR(40) NOT NULL DEFAULT 'data_explorer',
    reason TEXT NOT NULL,
    failing_evaluator VARCHAR(150) NOT NULL,
    score NUMERIC(5, 4) NOT NULL DEFAULT 0,
    status VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'reviewed', 'dismissed')),
    payload_summary JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- RLS Policies
ALTER TABLE evaluator_definitions ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluation_automations ENABLE ROW LEVEL SECURITY;
ALTER TABLE evaluation_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE alert_incidents ENABLE ROW LEVEL SECURITY;
ALTER TABLE integrity_annotation_queue ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'evaluator_definitions' AND policyname = 'staff_rw_evaluator_defs') THEN
        CREATE POLICY staff_rw_evaluator_defs ON evaluator_definitions FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'evaluation_automations' AND policyname = 'staff_rw_eval_automations') THEN
        CREATE POLICY staff_rw_eval_automations ON evaluation_automations FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'evaluation_alerts' AND policyname = 'staff_rw_eval_alerts') THEN
        CREATE POLICY staff_rw_eval_alerts ON evaluation_alerts FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'alert_incidents' AND policyname = 'staff_rw_alert_incidents') THEN
        CREATE POLICY staff_rw_alert_incidents ON alert_incidents FOR ALL USING (true) WITH CHECK (true);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE tablename = 'integrity_annotation_queue' AND policyname = 'staff_rw_annotation_queue') THEN
        CREATE POLICY staff_rw_annotation_queue ON integrity_annotation_queue FOR ALL USING (true) WITH CHECK (true);
    END IF;
END
$$;
