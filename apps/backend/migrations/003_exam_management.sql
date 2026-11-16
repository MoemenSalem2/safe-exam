-- Migration 003: Examination Configuration & Question Management
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.1 Database Schema Implementation & Integrity Validation
-- Tables: exams, exam_assignments, questions, answer_options

-- 1. Examination Definitions and Scheduling
CREATE TABLE IF NOT EXISTS exams (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    instructor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    title VARCHAR(255) NOT NULL,
    description TEXT,
    duration_minutes INTEGER NOT NULL,
    passing_score NUMERIC(5,2) NOT NULL DEFAULT 50.00,
    max_attempts INTEGER NOT NULL DEFAULT 1,
    start_window TIMESTAMPTZ NOT NULL,
    end_window TIMESTAMPTZ NOT NULL,
    is_published BOOLEAN NOT NULL DEFAULT FALSE,
    require_recording BOOLEAN NOT NULL DEFAULT TRUE,
    require_face_detection BOOLEAN NOT NULL DEFAULT TRUE,
    access_version BIGINT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_exams_duration CHECK (duration_minutes >= 5 AND duration_minutes <= 360),
    CONSTRAINT chk_exams_passing_score CHECK (passing_score >= 0.00 AND passing_score <= 100.00),
    CONSTRAINT chk_exams_max_attempts CHECK (max_attempts >= 1 AND max_attempts <= 10),
    CONSTRAINT chk_exams_window CHECK (end_window > start_window)
);

CREATE INDEX IF NOT EXISTS idx_exams_instructor ON exams(instructor_id);
CREATE INDEX IF NOT EXISTS idx_exams_window ON exams(start_window, end_window) WHERE is_published = TRUE;

-- 2. Student Examination Enrollment
CREATE TABLE IF NOT EXISTS exam_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    student_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    assigned_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_exam_assignments UNIQUE (exam_id, student_id)
);

CREATE INDEX IF NOT EXISTS idx_exam_assignments_student ON exam_assignments(student_id);
CREATE INDEX IF NOT EXISTS idx_exam_assignments_exam ON exam_assignments(exam_id);

-- 3. Examination Questions
CREATE TABLE IF NOT EXISTS questions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
    question_order INTEGER NOT NULL,
    question_text TEXT NOT NULL,
    question_type VARCHAR(32) NOT NULL DEFAULT 'MULTIPLE_CHOICE',
    points NUMERIC(5,2) NOT NULL DEFAULT 1.00,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_questions_exam_order UNIQUE (exam_id, question_order),
    CONSTRAINT chk_questions_points CHECK (points > 0.00 AND points <= 100.00),
    CONSTRAINT chk_questions_type CHECK (question_type IN ('SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'))
);

CREATE INDEX IF NOT EXISTS idx_questions_exam ON questions(exam_id);

-- 4. Question Answer Options
CREATE TABLE IF NOT EXISTS answer_options (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    question_id UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
    option_order INTEGER NOT NULL,
    option_text TEXT NOT NULL,
    is_correct BOOLEAN NOT NULL DEFAULT FALSE,
    explanation TEXT,
    CONSTRAINT uq_answer_options_question_order UNIQUE (question_id, option_order)
);

CREATE INDEX IF NOT EXISTS idx_answer_options_question ON answer_options(question_id);
