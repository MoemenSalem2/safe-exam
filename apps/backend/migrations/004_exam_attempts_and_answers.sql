-- Migration 004: Examination Execution, State Machine & Grading
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.1 Database Schema Implementation & Integrity Validation
-- Tables: exam_attempts, attempt_answers

-- 1. Student Examination Attempts
CREATE TABLE IF NOT EXISTS exam_attempts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE RESTRICT,
    student_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    attempt_number INTEGER NOT NULL DEFAULT 1,
    status VARCHAR(32) NOT NULL DEFAULT 'IN_PROGRESS',
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    submitted_at TIMESTAMPTZ,
    total_score NUMERIC(5,2),
    percentage_score NUMERIC(5,2),
    is_passed BOOLEAN,
    ip_address INET NOT NULL,
    user_agent TEXT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_exam_attempts_attempt_number UNIQUE (exam_id, student_id, attempt_number),
    CONSTRAINT chk_exam_attempts_status CHECK (status IN ('NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'AUTO_SUBMITTED', 'ABANDONED')),
    CONSTRAINT chk_exam_attempts_expiry CHECK (expires_at >= started_at),
    CONSTRAINT chk_exam_attempts_percentage CHECK (percentage_score IS NULL OR (percentage_score >= 0.00 AND percentage_score <= 100.00))
);

-- Crucial Partial Unique Index: Guarantees at most ONE active attempt per student per exam
CREATE UNIQUE INDEX IF NOT EXISTS idx_one_active_attempt_per_student 
ON exam_attempts(exam_id, student_id) 
WHERE status = 'IN_PROGRESS';

CREATE INDEX IF NOT EXISTS idx_exam_attempts_student ON exam_attempts(student_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_exam ON exam_attempts(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_attempts_status ON exam_attempts(status);

-- 2. Autosaved Student Question Answers
CREATE TABLE IF NOT EXISTS attempt_answers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE,
    question_id UUID NOT NULL REFERENCES questions(id) ON DELETE RESTRICT,
    selected_options JSONB NOT NULL DEFAULT '[]'::jsonb,
    is_correct BOOLEAN,
    awarded_points NUMERIC(5,2) DEFAULT 0.00,
    saved_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    client_timestamp TIMESTAMPTZ,
    CONSTRAINT uq_attempt_answers_attempt_question UNIQUE (attempt_id, question_id)
);

CREATE INDEX IF NOT EXISTS idx_attempt_answers_lookup ON attempt_answers(attempt_id, question_id);
