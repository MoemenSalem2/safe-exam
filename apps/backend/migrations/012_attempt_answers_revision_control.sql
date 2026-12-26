-- Migration 012: Student Attempt Answers Revision Control & Concurrency Hardening
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.5.1 Final Acceptance & Security Corrections
-- Owner: safe_exam_dev

-- ============================================================================
-- 1. Add Optimistic Concurrency Revision Column to attempt_answers
-- ============================================================================

ALTER TABLE public.attempt_answers
    ADD COLUMN IF NOT EXISTS version INTEGER NOT NULL DEFAULT 1;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_attempt_answers_version'
    ) THEN
        ALTER TABLE public.attempt_answers
            ADD CONSTRAINT chk_attempt_answers_version
            CHECK (version >= 1);
    END IF;
END
$$;

-- Grant permissions explicitly to safe_exam_app
GRANT SELECT, INSERT, UPDATE, DELETE ON public.attempt_answers TO safe_exam_app;
