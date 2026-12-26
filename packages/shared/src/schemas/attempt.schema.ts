import { z } from 'zod';
import { QuestionType, ExamAttemptStatus } from '../types/enums.js';

/**
 * Start Attempt Schema
 */
export const startAttemptSchema = z.object({
  exam_id: z.string().uuid('Invalid exam ID format'),
});

export type StartAttemptInput = z.infer<typeof startAttemptSchema>;

/**
 * Autosave Answer Schema
 */
export const autosaveAnswerSchema = z.object({
  selected_options: z
    .array(z.string().uuid('Invalid option ID format'))
    .max(10, 'Cannot select more than 10 options')
    .default([]),
  text_answer: z.string().max(20000, 'Answer text exceeds 20000 characters').optional().nullable(),
  expected_version: z.number().int().min(0).optional().nullable(),
  client_timestamp: z.string().datetime().optional().nullable(),
});

export type AutosaveAnswerInput = z.infer<typeof autosaveAnswerSchema>;

/**
 * Submit Attempt Schema
 */
export const submitAttemptSchema = z.object({
  confirm: z.boolean().default(true),
});

export type SubmitAttemptInput = z.infer<typeof submitAttemptSchema>;

/**
 * Sanitized Answer Option (strictly withholding is_correct and explanation)
 */
export interface SanitizedAnswerOption {
  id: string;
  option_order: number;
  option_text: string;
}

/**
 * Sanitized Question Entity for Student Assessment
 */
export interface SanitizedQuestion {
  id: string;
  question_order: number;
  question_text: string;
  question_type: QuestionType;
  points: number;
  max_answer_length?: number | null;
  response_instructions?: string | null;
  options: SanitizedAnswerOption[];
}

/**
 * Attempt Answer Entity Model
 */
export interface AttemptAnswerEntity {
  id?: string;
  attempt_id?: string;
  question_id: string;
  selected_options: string[];
  text_answer?: string | null;
  version: number;
  saved_at: string;
  client_timestamp?: string | null;
}

/**
 * Autosave Answer Success Response
 */
export interface AutosaveAnswerResponse {
  status: 'SAVED';
  question_id: string;
  version: number;
  saved_at: string;
  selected_options: string[];
  text_answer?: string | null;
}

/**
 * Answer Version Conflict Details (HTTP 409)
 */
export interface AnswerVersionConflictDetails {
  question_id: string;
  current_version: number;
  current_selected_options: string[];
  current_text_answer?: string | null;
  saved_at: string;
}

/**
 * Full Exam Attempt Entity Model
 */
export interface ExamAttemptEntity {
  id: string;
  exam_id: string;
  exam_title: string;
  description?: string | null;
  student_id: string;
  attempt_number: number;
  status: ExamAttemptStatus;
  started_at: string;
  expires_at: string;
  submitted_at: string | null;
  duration_minutes: number;
  server_time: string;
  remaining_seconds: number;
  paused_at?: string | null;
  remaining_seconds_at_pause?: number | null;
  total_paused_seconds?: number;
  pause_reason?: string | null;
  technical_recovery_deadline_at?: string | null;
  alternative_assessment_arranged?: boolean;
  require_recording?: boolean;
  require_face_detection?: boolean;
  require_fullscreen?: boolean;
  meeting_url?: string | null;
  away_warning_seconds?: number;
  enable_local_detection_test?: boolean;
  require_screen_share?: boolean;
  lock_on_violation?: boolean;
  lock_reason?: string | null;
  locked_at?: string | null;
  violation_count?: number;
  cancellation_reason?: string | null;
  cancelled_at?: string | null;
  questions: SanitizedQuestion[];
  saved_answers: Record<string, string[]>;
  saved_text_answers?: Record<string, string>;
  answer_versions: Record<string, number>;
}

/**
 * Student Examination Summary for Dashboard List
 */
export interface StudentExamSummary {
  id: string;
  title: string;
  description: string | null;
  duration_minutes: number;
  passing_score: number;
  max_attempts: number;
  start_window: string;
  end_window: string;
  total_marks: number;
  question_count: number;
  attempts_used: number;
  active_attempt_id: string | null;
  active_attempt_status: ExamAttemptStatus | null;
  student_status: 'AVAILABLE' | 'UPCOMING' | 'IN_PROGRESS' | 'SUBMITTED' | 'COMPLETED';
}

/**
 * Student Examination Instructions & Pre-Flight Assessment
 */
export interface StudentExamInstructions {
  id: string;
  title: string;
  description: string | null;
  duration_minutes: number;
  passing_score: number;
  max_attempts: number;
  start_window: string;
  end_window: string;
  total_marks: number;
  question_count: number;
  attempts_used: number;
  is_eligible: boolean;
  ineligibility_reason: string | null;
  active_attempt_id: string | null;
  question_types: QuestionType[];
  server_time: string;
  require_recording?: boolean;
  require_face_detection?: boolean;
  require_fullscreen?: boolean;
  meeting_url?: string | null;
  away_warning_seconds?: number;
  enable_local_detection_test?: boolean;
  require_screen_share?: boolean;
  lock_on_violation?: boolean;
}

export const lockViolationSchema = z.object({
  violation_type: z.string().trim().min(2).max(64),
  reason: z.string().trim().min(3, 'Violation reason must be at least 3 characters').max(500),
});

export type LockViolationInput = z.infer<typeof lockViolationSchema>;

export const unlockProctorSchema = z.object({
  unlock_code: z.string().trim().min(4).max(32),
});

export type UnlockProctorInput = z.infer<typeof unlockProctorSchema>;

export const cancelAttemptSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(5, 'Cancellation reason must be at least 5 characters')
    .max(1000, 'Cancellation reason cannot exceed 1000 characters'),
});

export type CancelAttemptInput = z.infer<typeof cancelAttemptSchema>;

export interface AttemptActivityReport {
  attempt_id: string;
  exam_id: string;
  exam_title: string;
  student_id: string;
  student_name: string;
  student_email: string;
  status: ExamAttemptStatus;
  started_at: string;
  submitted_at: string | null;
  lock_reason: string | null;
  locked_at: string | null;
  cancellation_reason: string | null;
  cancelled_at: string | null;
  violation_count: number;
  counts: {
    phone_detected: number;
    face_absent: number;
    multiple_faces: number;
    tab_switches: number;
    total_away_seconds: number;
    fullscreen_exits: number;
    clipboard_events: number;
    keyboard_shortcuts: number;
    screen_share_events: number;
    screen_share_blocked?: number;
    looking_away?: number;
    multi_monitor_events: number;
    away_timeout_warnings: number;
  };
  browser_scope_note: string;
  timeline: Array<{
    seq_num: number;
    event_type: string;
    timestamp: string;
    duration_ms: number | null;
    summary: string;
  }>;
}

/**
 * Official Submission Receipt
 */
export interface SubmissionReceipt {
  attempt_id: string;
  exam_id: string;
  exam_title: string;
  attempt_number: number;
  status: ExamAttemptStatus;
  submitted_at: string;
  answered_count: number;
  total_questions: number;
}
