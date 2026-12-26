import { z } from 'zod';
import {
  AnswerGradingStatus,
  ExamAttemptStatus,
  ExamStatus,
  GradingStatus,
  QuestionType,
} from '../types/enums.js';
import type { AnswerOptionEntity } from './exam.schema.js';

/**
 * Save Manual Grade Draft Schema
 */
export const manualGradeDraftSchema = z.object({
  score: z.number().min(0, 'Awarded score must be 0 or greater'),
  feedback: z
    .string()
    .trim()
    .max(5000, 'Grader feedback exceeds 5000 characters')
    .optional()
    .nullable(),
});

export type ManualGradeDraftInput = z.infer<typeof manualGradeDraftSchema>;

/**
 * Finalize Manual Grade Schema
 */
export const manualGradeFinalizeSchema = z.object({
  score: z.number().min(0, 'Awarded score must be 0 or greater'),
  feedback: z
    .string()
    .trim()
    .max(5000, 'Grader feedback exceeds 5000 characters')
    .optional()
    .nullable(),
  confirm: z.boolean().default(true),
});

export type ManualGradeFinalizeInput = z.infer<typeof manualGradeFinalizeSchema>;

/**
 * Reopen Finalized Manual Grade Schema
 */
export const manualGradeReopenSchema = z.object({
  reason: z
    .string()
    .trim()
    .max(1000, 'Reopen reason cannot exceed 1000 characters')
    .optional()
    .nullable(),
});

export type ManualGradeReopenInput = z.infer<typeof manualGradeReopenSchema>;

/**
 * Publish Examination Results Schema
 */
export const publishResultsSchema = z.object({
  allow_solution_review: z.boolean().default(false),
  confirm: z.boolean().refine(value => value === true, {
    message: 'Explicit confirmation is required before publishing examination results',
  }),
});

export type PublishResultsInput = z.infer<typeof publishResultsSchema>;

/**
 * Post-Publication Grade Correction Schema
 */
export const gradeCorrectionSchema = z.object({
  score: z.number().min(0, 'Corrected score must be 0 or greater'),
  feedback: z
    .string()
    .trim()
    .max(5000, 'Grader feedback exceeds 5000 characters')
    .optional()
    .nullable(),
  reason: z
    .string()
    .trim()
    .min(5, 'A detailed correction reason of at least 5 characters is required')
    .max(2000, 'Correction reason cannot exceed 2000 characters'),
});

export type GradeCorrectionInput = z.infer<typeof gradeCorrectionSchema>;

/**
 * Gradebook Query Parameters Schema
 */
export const gradebookQuerySchema = z.object({
  search: z.string().trim().optional(),
  attempt_status: z
    .enum(['all', 'IN_PROGRESS', 'SUBMITTED', 'AUTO_SUBMITTED', 'ABANDONED'])
    .default('all'),
  grading_status: z
    .enum(['all', 'NOT_STARTED', 'AUTO_GRADED', 'PENDING_MANUAL', 'IN_PROGRESS', 'GRADED'])
    .default('all'),
  published: z.enum(['all', 'published', 'unpublished']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type GradebookQueryParams = z.infer<typeof gradebookQuerySchema>;

/**
 * Instructor Grading Dashboard Exam Summary
 */
export interface GradingDashboardExamSummary {
  id: string;
  title: string;
  status: ExamStatus;
  end_window: string;
  total_points: number;
  passing_score: number;
  submitted_attempts_count: number;
  auto_graded_count: number;
  pending_manual_count: number;
  in_progress_grading_count: number;
  graded_count: number;
  published_count: number;
  results_published_at: string | null;
  allow_solution_review: boolean;
}

/**
 * Instructor Grading Dashboard Overview
 */
export interface GradingDashboardOverview {
  total_submitted_attempts: number;
  pending_manual_attempts: number;
  ready_to_publish_attempts: number;
  published_attempts: number;
  exams: GradingDashboardExamSummary[];
}

/**
 * Exam Gradebook Attempt Row
 */
export interface ExamGradebookRow {
  attempt_id: string;
  exam_id: string;
  student_id: string;
  student_name: string;
  student_email: string;
  attempt_number: number;
  attempt_status: ExamAttemptStatus;
  started_at: string;
  submitted_at: string | null;
  max_possible_score: number;
  auto_graded_score: number;
  manual_graded_score: number;
  total_score: number;
  percentage_score: number;
  is_passed: boolean;
  grading_status: GradingStatus;
  is_result_published: boolean;
  result_published_at: string | null;
  pending_manual_questions: number;
  total_written_questions: number;
}

/**
 * Exam Gradebook Summary & Paginated Attempts
 */
export interface ExamGradebookResponse {
  exam: {
    id: string;
    title: string;
    status: ExamStatus;
    passing_score: number;
    total_points: number;
    allow_solution_review: boolean;
    results_published_at: string | null;
  };
  summary: {
    total_submitted: number;
    graded_count: number;
    pending_manual_count: number;
    published_count: number;
    average_score: number | null;
    average_percentage: number | null;
    pass_rate: number | null;
  };
  attempts: ExamGradebookRow[];
  total: number;
  page: number;
  limit: number;
}

/**
 * Instructor View of Individual Answer for Grading / Review
 */
export interface AttemptAnswerGradingDetail {
  answer_id: string | null;
  question_id: string;
  question_order: number;
  question_text: string;
  question_type: QuestionType;
  points: number;
  grading_rubric: string | null;
  response_instructions: string | null;
  max_answer_length: number | null;
  options: AnswerOptionEntity[];
  selected_options: string[];
  text_answer: string | null;
  saved_at: string | null;
  is_correct: boolean | null;
  awarded_points: number | null;
  grading_status: AnswerGradingStatus;
  grader_id: string | null;
  grader_name: string | null;
  grader_feedback: string | null;
  graded_at: string | null;
}

/**
 * Immutable Post-Publication Grade History Entry
 */
export interface AttemptGradeHistoryEntry {
  id: string;
  attempt_id: string;
  question_id: string | null;
  question_order: number | null;
  question_text: string | null;
  actor_id: string;
  actor_name: string;
  action_type: 'POST_PUBLICATION_CORRECTION' | 'RECALCULATION';
  previous_awarded_points: number | null;
  new_awarded_points: number | null;
  previous_total_score: number;
  new_total_score: number;
  previous_percentage: number;
  new_percentage: number;
  previous_is_passed: boolean;
  new_is_passed: boolean;
  reason: string;
  created_at: string;
}

/**
 * Instructor Attempt Grading Detail View
 */
export interface InstructorAttemptGradingDetail {
  attempt_id: string;
  exam_id: string;
  exam_title: string;
  passing_score: number;
  student_id: string;
  student_name: string;
  student_email: string;
  attempt_number: number;
  attempt_status: ExamAttemptStatus;
  started_at: string;
  expires_at: string;
  submitted_at: string | null;
  max_possible_score: number;
  auto_graded_score: number;
  manual_graded_score: number;
  total_score: number;
  percentage_score: number;
  is_passed: boolean;
  grading_status: GradingStatus;
  grading_completed_at: string | null;
  is_result_published: boolean;
  result_published_at: string | null;
  answers: AttemptAnswerGradingDetail[];
  history: AttemptGradeHistoryEntry[];
}

/**
 * Pre-Publication Summary for an Examination
 */
export interface PublicationReadinessSummary {
  exam_id: string;
  exam_title: string;
  total_submitted_attempts: number;
  graded_ready_count: number;
  already_published_count: number;
  blocked_pending_manual_count: number;
  in_progress_attempts_count: number;
  allow_solution_review: boolean;
  can_publish: boolean;
  blockers: string[];
  results_published_at: string | null;
}

/**
 * Result Publication Response
 */
export interface PublishResultsResponse {
  exam_id: string;
  published_attempt_count: number;
  already_published_count: number;
  blocked_attempt_count: number;
  allow_solution_review: boolean;
  results_published_at: string;
}

/**
 * Student Published Result Summary (List View)
 */
export interface StudentPublishedResultSummary {
  attempt_id: string;
  exam_id: string;
  exam_title: string;
  attempt_number: number;
  submitted_at: string;
  total_score: number;
  max_possible_score: number;
  percentage_score: number;
  passing_score: number;
  is_passed: boolean;
  grading_status: GradingStatus;
  result_published_at: string;
  allow_solution_review: boolean;
  has_written_feedback: boolean;
}

/**
 * Student Published Result Option (strictly suppresses is_correct & explanation unless allow_solution_review is true)
 */
export interface StudentPublishedResultOption {
  id: string;
  option_order: number;
  option_text: string;
  was_selected: boolean;
  is_correct?: boolean;
  explanation?: string | null;
}

/**
 * Student Published Result Question Breakdown (never exposes grading_rubric)
 */
export interface StudentPublishedResultQuestion {
  question_id: string;
  question_order: number;
  question_text: string;
  question_type: QuestionType;
  points: number;
  awarded_points: number;
  is_correct?: boolean | null;
  grading_status: AnswerGradingStatus;
  selected_options: string[];
  text_answer: string | null;
  grader_feedback: string | null;
  options: StudentPublishedResultOption[];
}

/**
 * Student Published Result Detail View
 */
export interface StudentPublishedResultDetail {
  attempt_id: string;
  exam_id: string;
  exam_title: string;
  description: string | null;
  attempt_number: number;
  started_at: string;
  submitted_at: string;
  total_score: number;
  max_possible_score: number;
  auto_graded_score: number;
  manual_graded_score: number;
  percentage_score: number;
  passing_score: number;
  is_passed: boolean;
  grading_status: GradingStatus;
  result_published_at: string;
  allow_solution_review: boolean;
  questions: StudentPublishedResultQuestion[];
}
