-- Migration 014: Intelligent Proctoring, Camera Diagnostics & Bounded Technical Incident Pause
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 6 Intelligent Proctoring & Technical Incident Management
-- Tables: exams (alter), exam_attempts (alter), attempt_events (alter), technical_incidents

-- 1. Optional fullscreen requirement per examination (opt-in, backward compatible)
ALTER TABLE exams
    ADD COLUMN IF NOT EXISTS require_fullscreen BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Bounded technical-incident pause & recovery columns on exam_attempts
ALTER TABLE exam_attempts
    ADD COLUMN IF NOT EXISTS paused_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS remaining_seconds_at_pause INTEGER,
    ADD COLUMN IF NOT EXISTS total_paused_seconds INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS pause_reason VARCHAR(64),
    ADD COLUMN IF NOT EXISTS technical_recovery_deadline_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS alternative_assessment_arranged BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE exam_attempts
    DROP CONSTRAINT IF EXISTS chk_exam_attempts_status,
    ADD CONSTRAINT chk_exam_attempts_status CHECK (
        status IN (
            'NOT_STARTED',
            'IN_PROGRESS',
            'PAUSED_TECHNICAL_INCIDENT',
            'SUBMITTED',
            'AUTO_SUBMITTED',
            'ABANDONED'
        )
    );

ALTER TABLE exam_attempts
    DROP CONSTRAINT IF EXISTS chk_exam_attempts_remaining_pause,
    ADD CONSTRAINT chk_exam_attempts_remaining_pause CHECK (
        remaining_seconds_at_pause IS NULL OR remaining_seconds_at_pause >= 0
    );

ALTER TABLE exam_attempts
    DROP CONSTRAINT IF EXISTS chk_exam_attempts_total_paused,
    ADD CONSTRAINT chk_exam_attempts_total_paused CHECK (total_paused_seconds >= 0);

-- Preserve single active or paused attempt invariant per student per exam
DROP INDEX IF EXISTS idx_one_active_attempt_per_student;
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_attempt_per_student
ON exam_attempts(exam_id, student_id)
WHERE status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT');

-- 3. Expanded structured telemetry event allowlist (no raw media ever stored)
ALTER TABLE attempt_events
    DROP CONSTRAINT IF EXISTS chk_attempt_events_type,
    ADD CONSTRAINT chk_attempt_events_type CHECK (
        event_type IN (
            'WINDOW_BLUR',
            'WINDOW_FOCUS',
            'TAB_HIDDEN',
            'TAB_VISIBLE',
            'FULLSCREEN_EXIT',
            'FULLSCREEN_ENTER',
            'CLIPBOARD_COPY',
            'CLIPBOARD_PASTE',
            'CLIPBOARD_CUT',
            'KEYBOARD_SHORTCUT',
            'FACE_ABSENT',
            'MULTIPLE_FACES',
            'PHONE_DETECTED',
            'CAMERA_DIAGNOSTIC',
            'TECHNICAL_INCIDENT',
            'PAUSE_ATTEMPT',
            'RESUME_ATTEMPT',
            'HEARTBEAT',
            'TELEMETRY_STREAM_GAP'
        )
    );

-- 4. Technical Incidents & Recovery Lifecycle Table
CREATE TABLE IF NOT EXISTS technical_incidents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
    incident_type VARCHAR(64) NOT NULL,
    classification VARCHAR(32) NOT NULL DEFAULT 'INCONCLUSIVE',
    severity VARCHAR(16) NOT NULL DEFAULT 'MEDIUM',
    camera_state VARCHAR(48),
    confidence NUMERIC(4,3),
    uncertainty_reason VARCHAR(160),
    explanation TEXT NOT NULL,
    reconnection_attempts INTEGER NOT NULL DEFAULT 0,
    recovery_status VARCHAR(32) NOT NULL DEFAULT 'OPEN',
    paused_at TIMESTAMPTZ,
    resumed_at TIMESTAMPTZ,
    paused_seconds INTEGER NOT NULL DEFAULT 0,
    resolution_action VARCHAR(48),
    resolved_by UUID REFERENCES users(id) ON DELETE SET NULL,
    resolution_notes TEXT,
    resolved_at TIMESTAMPTZ,
    metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_tech_incidents_classification CHECK (
        classification IN ('BEHAVIORAL_ANOMALY', 'CONFIRMED_TECHNICAL_FAILURE', 'INCONCLUSIVE')
    ),
    CONSTRAINT chk_tech_incidents_severity CHECK (
        severity IN ('LOW', 'MEDIUM', 'HIGH')
    ),
    CONSTRAINT chk_tech_incidents_recovery_status CHECK (
        recovery_status IN (
            'OPEN',
            'PAUSED',
            'RECOVERED',
            'EXPIRED',
            'ALTERNATIVE_ARRANGED',
            'DISMISSED'
        )
    ),
    CONSTRAINT chk_tech_incidents_resolution_action CHECK (
        resolution_action IS NULL OR resolution_action IN (
            'RESUME_ATTEMPT',
            'EXTEND_BOUNDED_TIME',
            'ARRANGE_ALTERNATIVE',
            'MARK_INCONCLUSIVE'
        )
    ),
    CONSTRAINT chk_tech_incidents_confidence CHECK (
        confidence IS NULL OR (confidence >= 0.000 AND confidence <= 1.000)
    ),
    CONSTRAINT chk_tech_incidents_paused_seconds CHECK (paused_seconds >= 0),
    CONSTRAINT chk_tech_incidents_reconnect_attempts CHECK (reconnection_attempts >= 0)
);

CREATE INDEX IF NOT EXISTS idx_tech_incidents_attempt
    ON technical_incidents(attempt_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_tech_incidents_recovery
    ON technical_incidents(recovery_status);

-- 5. Least-privilege grants matching Migration 008 role separation
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_app') THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON technical_incidents TO safe_exam_app;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_unprivileged') THEN
        REVOKE ALL ON technical_incidents FROM safe_exam_unprivileged;
    END IF;
END
$$;
