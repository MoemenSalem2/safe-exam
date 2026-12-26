import { z } from 'zod';
import { QuestionType, ExamStatus } from '../types/enums.js';

/**
 * Answer Option Schema
 */
export const answerOptionSchema = z.object({
  id: z.string().uuid().optional(),
  option_order: z.number().int().min(1).optional(),
  option_text: z
    .string()
    .trim()
    .min(1, 'Option text is required')
    .max(1000, 'Option text too long'),
  is_correct: z.boolean().default(false),
  explanation: z.string().trim().max(2000, 'Explanation too long').optional().nullable(),
});

export type AnswerOptionInput = z.infer<typeof answerOptionSchema>;

/**
 * Create Question Schema with validation rules for each question type
 */
export const createQuestionSchema = z
  .object({
    question_text: z
      .string()
      .trim()
      .min(1, 'Question text is required')
      .max(5000, 'Question text exceeds 5000 characters'),
    question_type: z.nativeEnum(QuestionType),
    points: z
      .number()
      .positive('Points must be greater than 0')
      .max(100, 'Points cannot exceed 100')
      .default(1.0),
    question_order: z.number().int().min(1).optional(),
    options: z
      .array(answerOptionSchema)
      .max(10, 'A maximum of 10 answer options are permitted')
      .default([]),
    grading_rubric: z
      .string()
      .trim()
      .max(5000, 'Grading rubric exceeds 5000 characters')
      .optional()
      .nullable(),
    max_answer_length: z
      .number()
      .int('Maximum answer length must be a whole number')
      .min(50, 'Maximum answer length must be at least 50 characters')
      .max(20000, 'Maximum answer length cannot exceed 20000 characters')
      .optional()
      .nullable(),
    response_instructions: z
      .string()
      .trim()
      .max(2000, 'Response instructions exceed 2000 characters')
      .optional()
      .nullable(),
  })
  .superRefine((data, ctx) => {
    if (data.question_type === QuestionType.WRITTEN_RESPONSE) {
      if (data.options.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Written-response questions must not define answer options',
          path: ['options'],
        });
      }
      return;
    }

    if (data.options.length < 2) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'At least two answer options are required',
        path: ['options'],
      });
      return;
    }

    const correctOptions = data.options.filter(o => o.is_correct);

    if (data.question_type === QuestionType.SINGLE_CHOICE) {
      if (correctOptions.length !== 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Single choice questions must have exactly one correct answer',
          path: ['options'],
        });
      }
    } else if (data.question_type === QuestionType.TRUE_FALSE) {
      if (data.options.length !== 2) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'True/False questions must have exactly two options',
          path: ['options'],
        });
      }
      if (correctOptions.length !== 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'True/False questions must have exactly one correct answer',
          path: ['options'],
        });
      }
    } else if (data.question_type === QuestionType.MULTIPLE_CHOICE) {
      if (correctOptions.length < 1) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: 'Multiple choice questions must have at least one correct answer',
          path: ['options'],
        });
      }
    }
  });

export type CreateQuestionInput = z.infer<typeof createQuestionSchema>;

/**
 * Update Question Schema
 */
export const updateQuestionSchema = createQuestionSchema;
export type UpdateQuestionInput = z.infer<typeof updateQuestionSchema>;

/**
 * Reorder Questions Schema
 */
export const reorderQuestionsSchema = z.object({
  question_orders: z
    .array(
      z.object({
        id: z.string().uuid('Invalid question ID format'),
        order: z.number().int().min(1, 'Order must be a positive integer'),
      })
    )
    .min(1, 'At least one question ordering must be provided')
    .max(200, 'Cannot reorder more than 200 questions at once'),
});

export type ReorderQuestionsInput = z.infer<typeof reorderQuestionsSchema>;

/**
 * Import Questions from Bank Schema
 */
export const importQuestionsSchema = z.object({
  question_ids: z
    .array(z.string().uuid('Invalid question ID format'))
    .min(1, 'Select at least one question to import')
    .max(100, 'Cannot import more than 100 questions at once'),
});

export type ImportQuestionsInput = z.infer<typeof importQuestionsSchema>;

/**
 * Create Examination Schema
 */
export const meetingUrlSchema = z
  .string()
  .trim()
  .max(500, 'Meeting URL cannot exceed 500 characters')
  .refine(val => {
    try {
      const parsed = new URL(val);
      return parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'Meeting URL must use https:// scheme')
  .optional()
  .nullable();

export const supervisorUnlockCodeSchema = z
  .string()
  .trim()
  .min(4, 'Supervisor unlock code must be at least 4 characters')
  .max(32, 'Supervisor unlock code cannot exceed 32 characters')
  .optional()
  .nullable();

export const createExamSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(3, 'Examination title must be at least 3 characters')
      .max(255, 'Examination title cannot exceed 255 characters'),
    description: z
      .string()
      .trim()
      .max(5000, 'Description cannot exceed 5000 characters')
      .optional()
      .nullable(),
    duration_minutes: z
      .number()
      .int('Duration must be a whole number of minutes')
      .min(5, 'Duration must be at least 5 minutes')
      .max(360, 'Duration cannot exceed 360 minutes (6 hours)'),
    passing_score: z
      .number()
      .min(0, 'Passing score must be at least 0%')
      .max(100, 'Passing score cannot exceed 100%')
      .default(50.0),
    max_attempts: z
      .number()
      .int('Max attempts must be an integer')
      .min(1, 'Must allow at least 1 attempt')
      .max(10, 'Cannot exceed 10 attempts')
      .default(1),
    start_window: z
      .string()
      .datetime({ message: 'Start window must be a valid ISO 8601 timestamp' }),
    end_window: z.string().datetime({ message: 'End window must be a valid ISO 8601 timestamp' }),
    require_recording: z.boolean().default(true),
    require_face_detection: z.boolean().default(true),
    require_fullscreen: z.boolean().optional(),
    allow_solution_review: z.boolean().optional(),
    meeting_url: meetingUrlSchema,
    away_warning_seconds: z.number().int().min(5).max(300).default(20),
    enable_local_detection_test: z.boolean().default(false),
    require_screen_share: z.boolean().default(false),
    lock_on_violation: z.boolean().default(false),
    supervisor_unlock_code: supervisorUnlockCodeSchema,
  })
  .refine(
    data => {
      const start = new Date(data.start_window);
      const end = new Date(data.end_window);
      return end.getTime() > start.getTime();
    },
    {
      message: 'End window must be chronologically after start window',
      path: ['end_window'],
    }
  );

export type CreateExamInput = z.infer<typeof createExamSchema>;

/**
 * Update Examination Schema (allows partial updates)
 */
export const updateExamSchema = z
  .object({
    title: z
      .string()
      .trim()
      .min(3, 'Examination title must be at least 3 characters')
      .max(255, 'Examination title cannot exceed 255 characters')
      .optional(),
    description: z
      .string()
      .trim()
      .max(5000, 'Description cannot exceed 5000 characters')
      .optional()
      .nullable(),
    duration_minutes: z
      .number()
      .int('Duration must be a whole number of minutes')
      .min(5, 'Duration must be at least 5 minutes')
      .max(360, 'Duration cannot exceed 360 minutes (6 hours)')
      .optional(),
    passing_score: z
      .number()
      .min(0, 'Passing score must be at least 0%')
      .max(100, 'Passing score cannot exceed 100%')
      .optional(),
    max_attempts: z
      .number()
      .int('Max attempts must be an integer')
      .min(1, 'Must allow at least 1 attempt')
      .max(10, 'Cannot exceed 10 attempts')
      .optional(),
    start_window: z
      .string()
      .datetime({ message: 'Start window must be a valid ISO 8601 timestamp' })
      .optional(),
    end_window: z
      .string()
      .datetime({ message: 'End window must be a valid ISO 8601 timestamp' })
      .optional(),
    require_recording: z.boolean().optional(),
    require_face_detection: z.boolean().optional(),
    require_fullscreen: z.boolean().optional(),
    allow_solution_review: z.boolean().optional(),
    meeting_url: meetingUrlSchema,
    away_warning_seconds: z.number().int().min(5).max(300).optional(),
    enable_local_detection_test: z.boolean().optional(),
    require_screen_share: z.boolean().optional(),
    lock_on_violation: z.boolean().optional(),
    supervisor_unlock_code: supervisorUnlockCodeSchema,
  })
  .refine(
    data => {
      if (data.start_window && data.end_window) {
        return new Date(data.end_window).getTime() > new Date(data.start_window).getTime();
      }
      return true;
    },
    {
      message: 'End window must be chronologically after start window',
      path: ['end_window'],
    }
  );

export type UpdateExamInput = z.infer<typeof updateExamSchema>;

/**
 * Student Assignment Schema
 */
export const assignStudentsSchema = z.object({
  student_ids: z
    .array(z.string().uuid('Invalid student ID format'))
    .min(1, 'Select at least one student to assign')
    .max(500, 'Cannot assign more than 500 students in a single request'),
});

export type AssignStudentsInput = z.infer<typeof assignStudentsSchema>;

/**
 * Examination List Query Schema
 */
export const examQuerySchema = z.object({
  search: z.string().optional(),
  status: z.enum(['all', 'DRAFT', 'PUBLISHED', 'CLOSED']).default('all'),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(10),
});

export type ExamQueryParams = z.infer<typeof examQuerySchema>;

/**
 * Full Exam Entity Model
 */
export interface ExamEntity {
  id: string;
  instructor_id: string;
  instructor_name?: string;
  title: string;
  description: string | null;
  duration_minutes: number;
  passing_score: number;
  max_attempts: number;
  start_window: string;
  end_window: string;
  is_published: boolean;
  status: ExamStatus;
  require_recording: boolean;
  require_face_detection: boolean;
  require_fullscreen?: boolean;
  allow_solution_review?: boolean;
  meeting_url?: string | null;
  away_warning_seconds?: number;
  enable_local_detection_test?: boolean;
  require_screen_share?: boolean;
  lock_on_violation?: boolean;
  has_unlock_code?: boolean;
  results_published_at?: string | null;
  results_published_by?: string | null;
  access_version: number;
  created_at: string;
  updated_at: string;
  question_count?: number;
  total_points?: number;
  assigned_students_count?: number;
  questions?: QuestionEntity[];
}

/**
 * Full Question Entity Model
 */
export interface QuestionEntity {
  id: string;
  exam_id: string;
  question_order: number;
  question_text: string;
  question_type: QuestionType;
  points: number;
  grading_rubric?: string | null;
  max_answer_length?: number | null;
  response_instructions?: string | null;
  created_at: string;
  options: AnswerOptionEntity[];
}

/**
 * Full Answer Option Entity Model
 */
export interface AnswerOptionEntity {
  id: string;
  question_id: string;
  option_order: number;
  option_text: string;
  is_correct: boolean;
  explanation: string | null;
}

/**
 * Student Assignment Entity Model
 */
export interface ExamAssignmentEntity {
  id: string;
  exam_id: string;
  student_id: string;
  assigned_at: string;
  email: string;
  first_name: string;
  last_name: string;
}

/**
 * Eligible Student Entity Model
 */
export interface EligibleStudent {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
}

/**
 * Examination Dashboard Stats
 */
export interface ExamDashboardStats {
  total: number;
  draft_count: number;
  published_count: number;
  closed_count: number;
  recent_exams: ExamEntity[];
}
