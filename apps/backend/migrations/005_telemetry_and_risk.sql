-- Migration 005: Behavioral Telemetry & Risk Scoring Subsystem
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.1 Database Schema Implementation & Integrity Validation
-- Tables: attempt_events, risk_assessments, risk_assessment_factors

-- 1. High-throughput Client Behavioral Telemetry Events
CREATE TABLE IF NOT EXISTS attempt_events (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
    client_event_id UUID NOT NULL,
    seq_num BIGINT NOT NULL,
    event_type VARCHAR(64) NOT NULL,
    question_id UUID REFERENCES questions(id) ON DELETE SET NULL,
    client_timestamp TIMESTAMPTZ NOT NULL,
    server_received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    duration_ms INTEGER,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT uq_attempt_events_attempt_client_event UNIQUE (attempt_id, client_event_id),
    CONSTRAINT chk_attempt_events_type CHECK (
        event_type IN (
            'WINDOW_BLUR', 'WINDOW_FOCUS', 'TAB_HIDDEN', 'TAB_VISIBLE',
            'CLIPBOARD_COPY', 'CLIPBOARD_PASTE', 'CLIPBOARD_CUT',
            'KEYBOARD_SHORTCUT', 'FACE_ABSENT', 'MULTIPLE_FACES',
            'HEARTBEAT', 'TELEMETRY_STREAM_GAP'
        )
    ),
    CONSTRAINT chk_attempt_events_duration CHECK (duration_ms IS NULL OR duration_ms >= 0)
);

CREATE INDEX IF NOT EXISTS idx_attempt_events_timeline ON attempt_events(attempt_id, server_received_at);
CREATE INDEX IF NOT EXISTS idx_attempt_events_type ON attempt_events(attempt_id, event_type);

-- 2. Consolidated Examination Behavioral Risk Assessments
CREATE TABLE IF NOT EXISTS risk_assessments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL UNIQUE REFERENCES exam_attempts(id) ON DELETE CASCADE,
    common_risk_score NUMERIC(5,2) NOT NULL,
    common_risk_band VARCHAR(16) NOT NULL,
    telemetry_completeness VARCHAR(16) NOT NULL DEFAULT 'COMPLETE',
    tab_score NUMERIC(5,2) NOT NULL,
    clipboard_score NUMERIC(5,2) NOT NULL,
    time_score NUMERIC(5,2) NOT NULL,
    camera_coverage VARCHAR(32) NOT NULL,
    camera_status VARCHAR(32) NOT NULL,
    camera_score NUMERIC(5,2),
    camera_risk_band VARCHAR(16),
    reference_composite_score NUMERIC(5,2),
    evaluation_summary JSONB NOT NULL,
    assessed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_risk_assessments_common_score CHECK (common_risk_score >= 0.00 AND common_risk_score <= 70.00),
    CONSTRAINT chk_risk_assessments_common_band CHECK (common_risk_band IN ('LOW', 'MEDIUM', 'HIGH')),
    CONSTRAINT chk_risk_assessments_completeness CHECK (telemetry_completeness IN ('COMPLETE', 'PARTIAL', 'UNAVAILABLE')),
    CONSTRAINT chk_risk_assessments_camera_cov CHECK (camera_coverage IN ('AVAILABLE', 'EXEMPT', 'UNAVAILABLE')),
    CONSTRAINT chk_risk_assessments_camera_status CHECK (camera_status IN ('MONITORED', 'NOT_MONITORED')),
    CONSTRAINT chk_risk_assessments_camera_score CHECK (camera_score IS NULL OR (camera_score >= 0.00 AND camera_score <= 30.00)),
    CONSTRAINT chk_risk_assessments_camera_monitored CHECK (camera_status = 'NOT_MONITORED' OR camera_score IS NOT NULL),
    CONSTRAINT chk_risk_assessments_composite CHECK (reference_composite_score IS NULL OR (reference_composite_score >= 0.00 AND reference_composite_score <= 100.00))
);

-- 3. Explainable Risk Attribution Factor Items
CREATE TABLE IF NOT EXISTS risk_assessment_factors (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    assessment_id UUID NOT NULL REFERENCES risk_assessments(id) ON DELETE CASCADE,
    category VARCHAR(32) NOT NULL,
    factor_key VARCHAR(64) NOT NULL,
    severity_multiplier NUMERIC(3,2) NOT NULL DEFAULT 1.00,
    points_added NUMERIC(5,2) NOT NULL,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    CONSTRAINT chk_risk_factors_category CHECK (category IN ('TAB_WINDOW', 'CLIPBOARD', 'FACE_PRESENCE', 'TIMING'))
);

CREATE INDEX IF NOT EXISTS idx_risk_factors_assessment ON risk_assessment_factors(assessment_id);
