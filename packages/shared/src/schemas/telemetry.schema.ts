import { z } from 'zod';
import {
  CameraCoverage,
  CameraDiagnosticState,
  CameraStatus,
  ExamAttemptStatus,
  IncidentClassification,
  IncidentRecoveryStatus,
  IncidentResolutionAction,
  IntegrityDisposition,
  RiskBand,
  RiskFactorCategory,
  TelemetryCompleteness,
  TelemetryEventType,
} from '../types/enums.js';

export const INTEGRITY_RISK_DISCLAIMER =
  'This Behavioral Risk Index is an algorithmic anomaly indicator designed strictly for prioritization. It does not constitute proof of academic dishonesty and must not be used for automated disciplinary actions without human review of corroborating evidence.';

const CLIENT_INGESTABLE_EVENT_TYPES = [
  TelemetryEventType.WINDOW_BLUR,
  TelemetryEventType.WINDOW_FOCUS,
  TelemetryEventType.TAB_HIDDEN,
  TelemetryEventType.TAB_VISIBLE,
  TelemetryEventType.FULLSCREEN_EXIT,
  TelemetryEventType.FULLSCREEN_ENTER,
  TelemetryEventType.AWAY_TIMEOUT_WARNING,
  TelemetryEventType.MULTI_MONITOR_DETECTED,
  TelemetryEventType.SCREEN_SHARE_STARTED,
  TelemetryEventType.SCREEN_SHARE_STOPPED,
  TelemetryEventType.SCREEN_SHARE_BLOCKED,
  TelemetryEventType.LOOKING_AWAY,
  TelemetryEventType.CLIPBOARD_COPY,
  TelemetryEventType.CLIPBOARD_PASTE,
  TelemetryEventType.CLIPBOARD_CUT,
  TelemetryEventType.KEYBOARD_SHORTCUT,
  TelemetryEventType.FACE_ABSENT,
  TelemetryEventType.MULTIPLE_FACES,
  TelemetryEventType.PHONE_DETECTED,
  TelemetryEventType.CAMERA_DIAGNOSTIC,
  TelemetryEventType.TECHNICAL_INCIDENT,
  TelemetryEventType.HEARTBEAT,
] as const;

export const clientTelemetryEventTypeSchema = z.enum(CLIENT_INGESTABLE_EVENT_TYPES);

/**
 * Strictly allowlisted behavioral & on-device diagnostic telemetry metadata.
 * Raw clipboard text/content and raw video/audio media are forbidden by .strict().
 */
export const telemetryEventMetadataSchema = z
  .object({
    duration_ms: z.number().int().min(0).max(86_400_000).optional(),
    micro_blur: z.boolean().optional(),
    away_interval_ms: z.number().int().min(0).max(86_400_000).optional(),
    away_streak_count: z.number().int().min(0).max(10_000).optional(),
    target_element: z.enum(['stem', 'input']).optional(),
    shortcut: z.string().trim().min(1).max(64).optional(),
    blocked: z.boolean().optional(),
    question_index: z.number().int().min(0).max(1000).optional(),
    dwell_ms: z.number().int().min(0).max(86_400_000).optional(),
    reason: z.string().trim().min(1).max(160).optional(),
    event_source: z
      .enum([
        'visibilitychange',
        'blur',
        'focus',
        'fullscreenchange',
        'clipboard',
        'keyboard',
        'heartbeat',
        'camera_diagnostics',
        'on_device_vision',
        'technical_recovery',
        'display_capture',
        'screen_detection',
      ])
      .optional(),
    visibility_state: z.enum(['visible', 'hidden', 'prerender']).optional(),
    fullscreen_active: z.boolean().optional(),
    camera_state: z.nativeEnum(CameraDiagnosticState).optional(),
    confidence: z.number().min(0).max(1).optional(),
    uncertainty_reason: z.string().trim().min(1).max(160).optional(),
    sample_count: z.number().int().min(0).max(10_000).optional(),
    luminance_mean: z.number().min(0).max(255).optional(),
    variance: z.number().min(0).max(100_000).optional(),
    frame_width: z.number().int().min(0).max(8192).optional(),
    frame_height: z.number().int().min(0).max(8192).optional(),
    inconclusive: z.boolean().optional(),
    gaze_direction: z.enum(['LEFT', 'RIGHT', 'UP', 'DOWN']).optional(),
    incident_id: z.string().uuid().optional(),
    severity: z.enum(['LOW', 'MEDIUM', 'HIGH']).optional(),
    classification: z.nativeEnum(IncidentClassification).optional(),
    reconnection_attempt: z.number().int().min(0).max(1000).optional(),
  })
  .strict();

export type TelemetryEventMetadata = z.infer<typeof telemetryEventMetadataSchema>;

export const telemetryEventItemSchema = z
  .object({
    client_event_id: z.string().uuid('client_event_id must be a valid UUID'),
    seq_num: z.number().int().min(0, 'seq_num must be a non-negative integer'),
    event_type: clientTelemetryEventTypeSchema,
    question_id: z.string().uuid().optional().nullable(),
    client_timestamp: z
      .string()
      .refine(value => !Number.isNaN(Date.parse(value)), {
        message: 'client_timestamp must be a valid ISO timestamp',
      })
      .optional(),
    duration_ms: z.number().int().min(0).max(86_400_000).optional().nullable(),
    metadata: telemetryEventMetadataSchema.default({}),
  })
  .superRefine((event, ctx) => {
    const isClipboardEvent =
      event.event_type === TelemetryEventType.CLIPBOARD_COPY ||
      event.event_type === TelemetryEventType.CLIPBOARD_PASTE ||
      event.event_type === TelemetryEventType.CLIPBOARD_CUT;

    if (isClipboardEvent) {
      const forbiddenKeys = Object.keys(event.metadata).filter(
        k => k !== 'target_element' && k !== 'blocked'
      );
      if (forbiddenKeys.length > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['metadata'],
          message: `Clipboard events may only include 'target_element' and 'blocked' metadata; forbidden fields: ${forbiddenKeys.join(', ')}`,
        });
      }
    }
  });

export type TelemetryEventInput = z.infer<typeof telemetryEventItemSchema>;

export const ingestTelemetryBatchSchema = z.object({
  events: z
    .array(telemetryEventItemSchema)
    .min(1, 'At least one telemetry event is required')
    .max(50, 'Telemetry batch size cannot exceed 50 events'),
});

export type IngestTelemetryBatchInput = z.infer<typeof ingestTelemetryBatchSchema>;

export const instructorAttemptsQuerySchema = z.object({
  risk_tier: z.nativeEnum(RiskBand).optional(),
  search: z.string().trim().max(120).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type InstructorAttemptsQueryParams = z.infer<typeof instructorAttemptsQuerySchema>;

export const reviewIntegritySchema = z.object({
  disposition: z.nativeEnum(IntegrityDisposition),
  notes: z
    .string()
    .trim()
    .min(3, 'Review notes must be at least 3 characters')
    .max(2000, 'Review notes cannot exceed 2000 characters'),
});

export type ReviewIntegrityInput = z.infer<typeof reviewIntegritySchema>;

export interface TelemetryIngestResult {
  attempt_id: string;
  accepted: number;
  deduplicated: number;
  server_received_at: string;
}

export interface HeartbeatResponse {
  attempt_id: string;
  server_time: string;
  expires_at: string;
  remaining_seconds: number;
  status: ExamAttemptStatus;
}

export interface RiskFactorDetail {
  id?: string;
  category: RiskFactorCategory;
  factor_key: string;
  severity_multiplier: number;
  points_added: number;
  details: Record<string, unknown>;
}

export interface RiskEvaluationSummary {
  disclaimer: string;
  away_interval_count: number;
  away_duration_ms: number;
  micro_blur_count: number;
  clipboard_events_count: number;
  copy_blur_correlated_count: number;
  shortcut_count: number;
  rapid_answer_count: number;
  stream_gap_count: number;
  heartbeat_count: number;
  computed_at: string;
}

export interface RiskAssessmentSummary {
  id: string;
  attempt_id: string;
  common_risk_score: number;
  common_risk_band: RiskBand;
  telemetry_completeness: TelemetryCompleteness;
  tab_score: number;
  clipboard_score: number;
  time_score: number;
  camera_coverage: CameraCoverage;
  camera_status: CameraStatus;
  camera_score: number | null;
  camera_risk_band: RiskBand | null;
  reference_composite_score: number | null;
  evaluation_summary: RiskEvaluationSummary;
  calculated_at: string;
  factors: RiskFactorDetail[];
}

export interface InstructorExamAttemptIntegrityRow {
  attempt_id: string;
  exam_id: string;
  student_id: string;
  student_email: string;
  student_name: string;
  attempt_number: number;
  status: ExamAttemptStatus;
  started_at: string;
  submitted_at: string | null;
  common_risk_score: number;
  common_risk_band: RiskBand;
  telemetry_completeness: TelemetryCompleteness;
  camera_coverage: CameraCoverage;
  camera_status: CameraStatus;
  tab_score: number;
  clipboard_score: number;
  time_score: number;
  event_count: number;
  last_review_disposition: IntegrityDisposition | null;
  last_reviewed_at: string | null;
}

export interface InstructorExamIntegrityListResponse {
  exam_id: string;
  exam_title: string;
  disclaimer: string;
  summary: {
    total_attempts: number;
    high_risk_count: number;
    medium_risk_count: number;
    low_risk_count: number;
    reviewed_count: number;
  };
  attempts: InstructorExamAttemptIntegrityRow[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    total_pages: number;
  };
}

export interface InstructorExamIntegrityOverviewItem {
  exam_id: string;
  exam_title: string;
  status: string;
  total_attempts: number;
  high_risk_count: number;
  medium_risk_count: number;
  low_risk_count: number;
  reviewed_count: number;
  latest_activity_at: string | null;
}

export interface InstructorIntegrityOverviewResponse {
  disclaimer: string;
  exams: InstructorExamIntegrityOverviewItem[];
}

export interface AttemptTelemetryEventRecord {
  id: string;
  client_event_id: string;
  seq_num: number;
  event_type: TelemetryEventType;
  question_id: string | null;
  question_order: number | null;
  client_timestamp: string;
  server_received_at: string;
  duration_ms: number | null;
  metadata: Record<string, unknown>;
}

export interface IntegrityReviewAuditEntry {
  id: string;
  actor_id: string | null;
  actor_name: string | null;
  actor_email: string | null;
  disposition: IntegrityDisposition;
  notes: string;
  created_at: string;
}

export const pauseAttemptForIncidentSchema = z.object({
  incident_type: z.string().trim().min(2).max(64).default('CAMERA_TECHNICAL_FAILURE'),
  camera_state: z.nativeEnum(CameraDiagnosticState),
  confidence: z.number().min(0).max(1).optional(),
  uncertainty_reason: z.string().trim().max(160).optional(),
  explanation: z.string().trim().min(5).max(1000),
  reconnection_attempts: z.number().int().min(0).max(1000).default(0),
});

export type PauseAttemptForIncidentInput = z.infer<typeof pauseAttemptForIncidentSchema>;

export const cameraRecoveryAttestationSchema = z.object({
  frame_width: z.number().int().min(1).max(8192),
  frame_height: z.number().int().min(1).max(8192),
  luminance_mean: z.number().min(0).max(255),
  variance: z.number().min(0).max(100_000),
  sample_count: z.number().int().min(1).max(10_000).default(1),
  track_ready_state: z.enum(['live', 'ended']),
  track_muted: z.boolean(),
  observed_at: z
    .string()
    .refine(v => !Number.isNaN(Date.parse(v)), 'observed_at must be valid ISO timestamp'),
});

export type CameraRecoveryAttestation = z.infer<typeof cameraRecoveryAttestationSchema>;

export const resumeAttemptFromIncidentSchema = z.object({
  incident_id: z.string().uuid().optional(),
  camera_state: z.nativeEnum(CameraDiagnosticState).default(CameraDiagnosticState.CAMERA_RECOVERED),
  reconnection_attempts: z.number().int().min(0).max(1000).default(1),
  preflight_verified: z.boolean().default(false),
  diagnostic_attestation: cameraRecoveryAttestationSchema.optional(),
});

export type ResumeAttemptFromIncidentInput = z.infer<typeof resumeAttemptFromIncidentSchema>;

export const resolveTechnicalIncidentSchema = z
  .object({
    action: z.nativeEnum(IncidentResolutionAction),
    classification: z.nativeEnum(IncidentClassification).optional(),
    extend_minutes: z.number().int().min(1).max(30).optional(),
    notes: z
      .string()
      .trim()
      .min(3, 'Resolution notes must be at least 3 characters')
      .max(2000, 'Resolution notes cannot exceed 2000 characters'),
  })
  .superRefine((val, ctx) => {
    if (
      val.action === IncidentResolutionAction.EXTEND_BOUNDED_TIME &&
      (val.extend_minutes === undefined || val.extend_minutes < 1)
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['extend_minutes'],
        message: 'extend_minutes (1-30) is required when extending bounded time',
      });
    }
  });

export type ResolveTechnicalIncidentInput = z.infer<typeof resolveTechnicalIncidentSchema>;

export interface TechnicalIncidentRecord {
  id: string;
  attempt_id: string;
  incident_type: string;
  classification: IncidentClassification;
  severity: 'LOW' | 'MEDIUM' | 'HIGH';
  camera_state: CameraDiagnosticState | string | null;
  confidence: number | null;
  uncertainty_reason: string | null;
  explanation: string;
  reconnection_attempts: number;
  recovery_status: IncidentRecoveryStatus;
  paused_at: string | null;
  resumed_at: string | null;
  paused_seconds: number;
  resolution_action: IncidentResolutionAction | null;
  resolved_by: string | null;
  resolved_by_name?: string | null;
  resolution_notes: string | null;
  resolved_at: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
}

export interface PauseAttemptResponse {
  attempt_id: string;
  status: ExamAttemptStatus;
  paused_at: string;
  remaining_seconds_at_pause: number;
  technical_recovery_deadline_at: string;
  incident: TechnicalIncidentRecord;
}

export interface ResumeAttemptResponse {
  attempt_id: string;
  status: ExamAttemptStatus;
  resumed_at: string;
  expires_at: string;
  remaining_seconds: number;
  total_paused_seconds: number;
  incident_id: string | null;
}

export interface InstructorAttemptInvestigationDetail {
  attempt: {
    id: string;
    exam_id: string;
    exam_title: string;
    student_id: string;
    student_name: string;
    student_email: string;
    attempt_number: number;
    status: ExamAttemptStatus;
    started_at: string;
    expires_at: string;
    submitted_at: string | null;
    paused_at?: string | null;
    total_paused_seconds?: number;
    technical_recovery_deadline_at?: string | null;
    alternative_assessment_arranged?: boolean;
    total_score: number | null;
    percentage_score: number | null;
  };
  disclaimer: string;
  risk_assessment: RiskAssessmentSummary;
  events: AttemptTelemetryEventRecord[];
  reviews: IntegrityReviewAuditEntry[];
  technical_incidents?: TechnicalIncidentRecord[];
}
