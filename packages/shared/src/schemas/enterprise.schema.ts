import { z } from 'zod';
import { passwordSchema } from './auth.schema.js';

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email('Invalid email address format').max(255),
});

export type ForgotPasswordInput = z.infer<typeof forgotPasswordSchema>;

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(32, 'Invalid reset token').max(256, 'Invalid reset token'),
  new_password: passwordSchema,
});

export type ResetPasswordInput = z.infer<typeof resetPasswordSchema>;

export const ssoConfigResponseSchema = z.object({
  enabled: z.boolean(),
  provider_name: z.string(),
  login_url: z.string().nullable(),
});

export type SsoConfigResponse = z.infer<typeof ssoConfigResponseSchema>;

export const csvImportRowErrorSchema = z.object({
  row: z.number().int().positive(),
  reason: z.string(),
});

export type CsvImportRowError = z.infer<typeof csvImportRowErrorSchema>;

export const csvImportResultSchema = z.object({
  total_rows: z.number().int().nonnegative(),
  imported_count: z.number().int().nonnegative(),
  skipped_count: z.number().int().nonnegative(),
  errors: z.array(csvImportRowErrorSchema),
});

export type CsvImportResult = z.infer<typeof csvImportResultSchema>;

export const wsProctoringEventTypeSchema = z.enum([
  'HEARTBEAT',
  'ATTEMPT_STATUS',
  'RISK_UPDATED',
  'TECHNICAL_INCIDENT',
  'TELEMETRY_FLAG',
  'PROCTOR_CONNECTED',
  'AWAY_TIMEOUT_WARNING',
  'MULTI_MONITOR_DETECTED',
  'SCREEN_SHARE_STARTED',
  'SCREEN_SHARE_STOPPED',
  'SCREEN_SHARE_BLOCKED',
  'LOOKING_AWAY',
  'SUPERVISOR_JOIN_REQUEST',
  'WEBRTC_OFFER',
  'WEBRTC_ANSWER',
  'WEBRTC_ICE',
]);

export type WsProctoringEventType = z.infer<typeof wsProctoringEventTypeSchema>;

export const wsProctoringEventSchema = z.object({
  type: wsProctoringEventTypeSchema,
  exam_id: z.string().uuid().optional(),
  attempt_id: z.string().uuid().optional(),
  timestamp: z.string(),
  payload: z.record(z.string(), z.unknown()),
});

export type WsProctoringEvent = z.infer<typeof wsProctoringEventSchema>;

export const wsSignalingTypeSchema = z.enum([
  'SUPERVISOR_JOIN_REQUEST',
  'WEBRTC_OFFER',
  'WEBRTC_ANSWER',
  'WEBRTC_ICE',
  'SCREEN_SHARE_STARTED',
  'SCREEN_SHARE_STOPPED',
]);

export type WsSignalingType = z.infer<typeof wsSignalingTypeSchema>;

export const wsSignalingPayloadSchema = z
  .object({
    sdp: z.string().max(32_768).optional(),
    sdp_type: z.enum(['offer', 'answer']).optional(),
    candidate: z.string().max(4096).optional(),
    sdp_mid: z.string().max(128).nullable().optional(),
    sdp_m_line_index: z.number().int().min(0).max(32).nullable().optional(),
    reason: z.string().trim().max(160).optional(),
  })
  .strict();

export const wsSignalingMessageSchema = z.object({
  type: wsSignalingTypeSchema,
  attempt_id: z.string().uuid().optional(),
  payload: wsSignalingPayloadSchema.default({}),
});

export type WsSignalingMessage = z.infer<typeof wsSignalingMessageSchema>;
