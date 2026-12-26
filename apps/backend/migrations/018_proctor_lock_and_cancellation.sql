-- Migration 018: Supervisor unlock code, violation lock state,
-- attempt cancellation with mandatory reason, and violation counter.
-- Non-destructive: preserves meeting_url and leaves recording_privacy_policies untouched.

ALTER TABLE exam_attempts
    DROP CONSTRAINT IF EXISTS chk_exam_attempts_status;

ALTER TABLE exam_attempts
    ADD CONSTRAINT chk_exam_attempts_status CHECK (
        (status)::text = ANY (
            ARRAY[
                'NOT_STARTED',
                'IN_PROGRESS',
                'PAUSED_TECHNICAL_INCIDENT',
                'LOCKED_PROCTOR_REVIEW',
                'CANCELLED_BY_PROCTOR',
                'SUBMITTED',
                'AUTO_SUBMITTED',
                'ABANDONED'
            ]::text[]
        )
    );

ALTER TABLE exams
    ADD COLUMN IF NOT EXISTS lock_on_violation BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS supervisor_unlock_code_hash TEXT;

ALTER TABLE exam_attempts
    ADD COLUMN IF NOT EXISTS lock_reason TEXT,
    ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS violation_count INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS cancellation_reason TEXT,
    ADD COLUMN IF NOT EXISTS cancelled_by UUID REFERENCES users(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conrelid = 'exam_attempts'::regclass
          AND conname = 'chk_exam_attempts_violation_count_nonneg'
    ) THEN
        ALTER TABLE exam_attempts
            ADD CONSTRAINT chk_exam_attempts_violation_count_nonneg
            CHECK (violation_count >= 0);
    END IF;
END
$$;
