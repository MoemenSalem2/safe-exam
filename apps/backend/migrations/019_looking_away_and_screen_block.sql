-- Migration 019: Add LOOKING_AWAY (head-pose) and SCREEN_SHARE_BLOCKED telemetry events
-- Non-destructive: preserves all existing attempt_events rows and CHECK values.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conrelid = 'attempt_events'::regclass
      AND conname = 'chk_attempt_events_type'
  ) THEN
    ALTER TABLE attempt_events DROP CONSTRAINT chk_attempt_events_type;
  END IF;

  ALTER TABLE attempt_events
    ADD CONSTRAINT chk_attempt_events_type CHECK (
      event_type IN (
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
        'SCREEN_SHARE_BLOCKED',
        'LOOKING_AWAY',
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
END $$;
