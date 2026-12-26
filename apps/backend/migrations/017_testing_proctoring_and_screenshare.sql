-- Migration 017: Testing-only local detection controls, screen-share flags,
-- optional meeting link, and extended behavioral telemetry event types.
-- Does NOT modify recording_privacy_policies (privacy_gate_approved remains false).

ALTER TABLE attempt_events
    DROP CONSTRAINT IF EXISTS chk_attempt_events_type;

ALTER TABLE attempt_events
    ADD CONSTRAINT chk_attempt_events_type CHECK (
        (event_type)::text = ANY (
            ARRAY[
                'WINDOW_BLUR',
                'WINDOW_FOCUS',
                'TAB_HIDDEN',
                'TAB_VISIBLE',
                'FULLSCREEN_EXIT',
                'FULLSCREEN_ENTER',
                'AWAY_TIMEOUT_WARNING',
                'MULTI_MONITOR_DETECTED',
                'SCREEN_SHARE_STARTED',
                'SCREEN_SHARE_STOPPED',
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
            ]::text[]
        )
    );

ALTER TABLE exams
    ADD COLUMN IF NOT EXISTS meeting_url VARCHAR(500),
    ADD COLUMN IF NOT EXISTS away_warning_seconds INTEGER NOT NULL DEFAULT 20,
    ADD COLUMN IF NOT EXISTS enable_local_detection_test BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS require_screen_share BOOLEAN NOT NULL DEFAULT FALSE;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'exams'::regclass
          AND conname = 'chk_exams_away_warning_seconds'
    ) THEN
        ALTER TABLE exams
            ADD CONSTRAINT chk_exams_away_warning_seconds
            CHECK (away_warning_seconds BETWEEN 5 AND 300);
    END IF;
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'exams'::regclass
          AND conname = 'chk_exams_meeting_url_https'
    ) THEN
        ALTER TABLE exams
            ADD CONSTRAINT chk_exams_meeting_url_https
            CHECK (meeting_url IS NULL OR meeting_url ~ '^https://');
    END IF;
END
$$;
