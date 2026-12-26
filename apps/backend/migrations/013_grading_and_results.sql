-- Migration 013: Grading Engine, Written-Response Questions & Results Publication
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.6 Complete Grading and Results Management System
-- Owner: safe_exam_dev

-- ============================================================================
-- 1. Extend exams with Result Publication & Solution Review Policy
-- ============================================================================

ALTER TABLE public.exams
    ADD COLUMN IF NOT EXISTS allow_solution_review BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS results_published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS results_published_by UUID REFERENCES public.users(id) ON DELETE RESTRICT;

-- ============================================================================
-- 2. Extend questions to Support WRITTEN_RESPONSE & Instructor Rubric
-- ============================================================================

ALTER TABLE public.questions
    DROP CONSTRAINT IF EXISTS chk_questions_type,
    ADD CONSTRAINT chk_questions_type
        CHECK (question_type IN ('SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE', 'WRITTEN_RESPONSE'));

ALTER TABLE public.questions
    ADD COLUMN IF NOT EXISTS grading_rubric TEXT,
    ADD COLUMN IF NOT EXISTS max_answer_length INTEGER,
    ADD COLUMN IF NOT EXISTS response_instructions TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_questions_max_answer_length'
    ) THEN
        ALTER TABLE public.questions
            ADD CONSTRAINT chk_questions_max_answer_length
            CHECK (max_answer_length IS NULL OR (max_answer_length >= 50 AND max_answer_length <= 20000));
    END IF;
END
$$;

-- ============================================================================
-- 3. Extend attempt_answers for Written Text Responses & Answer-Level Grading
-- ============================================================================

ALTER TABLE public.attempt_answers
    ADD COLUMN IF NOT EXISTS text_answer TEXT,
    ADD COLUMN IF NOT EXISTS grading_status VARCHAR(32) NOT NULL DEFAULT 'PENDING',
    ADD COLUMN IF NOT EXISTS grader_id UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS grader_feedback TEXT,
    ADD COLUMN IF NOT EXISTS graded_at TIMESTAMPTZ;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_attempt_answers_grading_status'
    ) THEN
        ALTER TABLE public.attempt_answers
            ADD CONSTRAINT chk_attempt_answers_grading_status
            CHECK (grading_status IN ('PENDING', 'AUTO_GRADED', 'MANUAL_PENDING', 'MANUAL_DRAFT', 'GRADED'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_attempt_answers_awarded_nonnegative'
    ) THEN
        ALTER TABLE public.attempt_answers
            ADD CONSTRAINT chk_attempt_answers_awarded_nonnegative
            CHECK (awarded_points IS NULL OR awarded_points >= 0.00);
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_attempt_answers_grading_status
    ON public.attempt_answers(attempt_id, grading_status);

-- ============================================================================
-- 4. Extend exam_attempts for Grading Lifecycle & Result Publication
-- ============================================================================

ALTER TABLE public.exam_attempts
    ALTER COLUMN total_score TYPE NUMERIC(8,2);

ALTER TABLE public.exam_attempts
    ADD COLUMN IF NOT EXISTS max_possible_score NUMERIC(8,2),
    ADD COLUMN IF NOT EXISTS auto_graded_score NUMERIC(8,2),
    ADD COLUMN IF NOT EXISTS manual_graded_score NUMERIC(8,2),
    ADD COLUMN IF NOT EXISTS grading_status VARCHAR(32) NOT NULL DEFAULT 'NOT_STARTED',
    ADD COLUMN IF NOT EXISTS grading_completed_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS graded_by UUID REFERENCES public.users(id) ON DELETE RESTRICT,
    ADD COLUMN IF NOT EXISTS is_result_published BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS result_published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS result_published_by UUID REFERENCES public.users(id) ON DELETE RESTRICT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_exam_attempts_grading_status'
    ) THEN
        ALTER TABLE public.exam_attempts
            ADD CONSTRAINT chk_exam_attempts_grading_status
            CHECK (grading_status IN ('NOT_STARTED', 'AUTO_GRADED', 'PENDING_MANUAL', 'IN_PROGRESS', 'GRADED'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_exam_attempts_scores_nonnegative'
    ) THEN
        ALTER TABLE public.exam_attempts
            ADD CONSTRAINT chk_exam_attempts_scores_nonnegative
            CHECK (
                (total_score IS NULL OR total_score >= 0.00) AND
                (max_possible_score IS NULL OR max_possible_score >= 0.00) AND
                (auto_graded_score IS NULL OR auto_graded_score >= 0.00) AND
                (manual_graded_score IS NULL OR manual_graded_score >= 0.00)
            );
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'chk_exam_attempts_result_published'
    ) THEN
        ALTER TABLE public.exam_attempts
            ADD CONSTRAINT chk_exam_attempts_result_published
            CHECK (
                (is_result_published = FALSE AND result_published_at IS NULL) OR
                (is_result_published = TRUE AND result_published_at IS NOT NULL)
            );
    END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_exam_attempts_grading_status
    ON public.exam_attempts(exam_id, grading_status);

CREATE INDEX IF NOT EXISTS idx_exam_attempts_student_published
    ON public.exam_attempts(student_id, is_result_published)
    WHERE is_result_published = TRUE;

-- ============================================================================
-- 5. Immutable Post-Publication Grade History Table
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.attempt_grade_history (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL REFERENCES public.exam_attempts(id) ON DELETE RESTRICT,
    question_id UUID REFERENCES public.questions(id) ON DELETE RESTRICT,
    actor_id UUID NOT NULL REFERENCES public.users(id) ON DELETE RESTRICT,
    action_type VARCHAR(32) NOT NULL,
    previous_awarded_points NUMERIC(8,2),
    new_awarded_points NUMERIC(8,2),
    previous_total_score NUMERIC(8,2) NOT NULL,
    new_total_score NUMERIC(8,2) NOT NULL,
    previous_percentage NUMERIC(5,2) NOT NULL,
    new_percentage NUMERIC(5,2) NOT NULL,
    previous_is_passed BOOLEAN NOT NULL,
    new_is_passed BOOLEAN NOT NULL,
    reason TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_attempt_grade_history_action CHECK (action_type IN ('POST_PUBLICATION_CORRECTION', 'RECALCULATION')),
    CONSTRAINT chk_attempt_grade_history_reason CHECK (char_length(trim(reason)) >= 5),
    CONSTRAINT chk_attempt_grade_history_pct CHECK (
        previous_percentage >= 0.00 AND previous_percentage <= 100.00 AND
        new_percentage >= 0.00 AND new_percentage <= 100.00
    )
);

CREATE INDEX IF NOT EXISTS idx_attempt_grade_history_attempt
    ON public.attempt_grade_history(attempt_id, created_at DESC);

-- Attach append-only immutability triggers defined in Migration 008
CREATE OR REPLACE TRIGGER trg_protect_attempt_grade_history
    BEFORE UPDATE OR DELETE ON public.attempt_grade_history
    FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_tampering();

CREATE OR REPLACE TRIGGER trg_protect_truncate_attempt_grade_history
    BEFORE TRUNCATE ON public.attempt_grade_history
    FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_log_tampering();

-- ============================================================================
-- 6. Least-Privilege Runtime Grants (safe_exam_app)
-- ============================================================================

GRANT SELECT, INSERT, UPDATE, DELETE ON
    public.exams,
    public.questions,
    public.exam_attempts,
    public.attempt_answers
TO safe_exam_app;

GRANT SELECT, INSERT ON public.attempt_grade_history TO safe_exam_app;
REVOKE UPDATE, DELETE, TRUNCATE ON public.attempt_grade_history FROM safe_exam_app, PUBLIC;
REVOKE ALL ON public.attempt_grade_history FROM safe_exam_unprivileged;
