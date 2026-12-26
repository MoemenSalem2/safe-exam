import { z } from 'zod';
import { MediaValidationStatus, RecordingStatus } from '../types/enums.js';

export const RECORDING_STUDENT_NOTICE_TEXT =
  'When enabled by institutional Data Protection Officer (DPO) approval, this examination records webcam video and microphone audio in 10-second chunks solely for human academic integrity review. No facial recognition, emotion analysis, voice biometrics, or automated disciplinary decisions are performed.';

export const createRecordingSessionSchema = z.object({
  attempt_id: z.string().uuid('attempt_id must be a valid UUID'),
  student_acknowledged_notice: z.boolean(),
  has_video: z.boolean().default(true),
  has_audio: z.boolean().default(true),
  mime_type: z.string().trim().min(3).max(64).default('video/webm'),
  video_codec: z.string().trim().max(32).default('vp8'),
  audio_codec: z.string().trim().max(32).default('opus'),
});

export type CreateRecordingSessionInput = z.infer<typeof createRecordingSessionSchema>;

export const stopRecordingSessionSchema = z.object({
  total_chunks_expected: z.number().int().min(0).max(10000),
  final_chunk_index: z.number().int().min(-1).max(10000),
  duration_seconds: z.number().int().min(0).max(86400).optional().default(0),
  stopped_at: z.string().optional(),
  capture_stop_reason: z
    .enum(['STUDENT_SUBMIT', 'TIME_EXPIRED', 'USER_STOP', 'STREAM_ENDED'])
    .default('STUDENT_SUBMIT'),
});

export type StopRecordingSessionInput = z.infer<typeof stopRecordingSessionSchema>;

export const toggleLegalHoldSchema = z.object({
  legal_hold: z.boolean(),
  reason: z
    .string()
    .trim()
    .min(5, 'Legal hold justification must be at least 5 characters')
    .max(1000),
});

export type ToggleLegalHoldInput = z.infer<typeof toggleLegalHoldSchema>;

export const quarantineRecordingSchema = z.object({
  action: z.literal('QUARANTINE').default('QUARANTINE'),
  reason: z
    .string()
    .trim()
    .min(5, 'Quarantine justification must be at least 5 characters')
    .max(1000),
});

export type QuarantineRecordingInput = z.infer<typeof quarantineRecordingSchema>;

export const grantRecordingAccessSchema = z.object({
  user_id: z.string().uuid('Target user_id must be a valid UUID'),
  permission: z.enum(['STREAM', 'DOWNLOAD']),
  expires_in_minutes: z.coerce.number().int().min(5).max(10080).default(60),
  reason: z
    .string()
    .trim()
    .min(5, 'Access grant justification must be at least 5 characters')
    .max(1000),
});

export type GrantRecordingAccessInput = z.infer<typeof grantRecordingAccessSchema>;

export const revokeRecordingAccessSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(5, 'Access revocation reason must be at least 5 characters')
    .max(1000),
});

export type RevokeRecordingAccessInput = z.infer<typeof revokeRecordingAccessSchema>;

export const updateRetentionPolicySchema = z.object({
  privacy_gate_approved: z.boolean(),
  system_retention_days: z.number().int().min(1).max(3650),
  min_retention_days: z.number().int().min(1).max(3650),
  max_retention_days: z.number().int().min(1).max(3650),
  lawful_basis_reference: z.string().trim().max(200).optional().nullable(),
  dpia_reference: z.string().trim().max(200).optional().nullable(),
  audio_capture_permitted: z.boolean().default(true),
  reason: z.string().trim().min(5, 'Policy update reason must be at least 5 characters').max(1000),
});

export type UpdateRetentionPolicyInput = z.infer<typeof updateRetentionPolicySchema>;

export interface RequiredDpoDecisionItem {
  id: string;
  title: string;
  description: string;
  resolved: boolean;
}

export interface RecordingPrivacyPolicyStatus {
  privacy_gate_approved: boolean;
  local_testing_detection_enabled?: boolean;
  status_code: 'DISABLED_PENDING_DPO_APPROVAL' | 'APPROVED_ACTIVE';
  status_message: string;
  lawful_basis_reference: string | null;
  dpia_reference: string | null;
  audio_capture_permitted: boolean;
  system_retention_days: number;
  min_retention_days: number;
  max_retention_days: number;
  required_dpo_decisions: RequiredDpoDecisionItem[];
  student_notice_text: string;
  updated_at: string | null;
}

export interface RecordingChunkRecord {
  id: string;
  recording_id: string;
  chunk_index: number;
  chunk_size_bytes: number;
  client_declared_checksum: string | null;
  server_verified_checksum: string;
  uploaded_at: string;
}

export interface VideoPlaybackAuditRecord {
  id: string;
  recording_id: string;
  user_id: string;
  user_email: string | null;
  user_name: string | null;
  action:
    | 'METADATA_VIEW'
    | 'STREAM_INITIALIZED'
    | 'STREAM_REVOKED'
    | 'DOWNLOAD_ATTEMPT'
    | 'DOWNLOAD_SUCCESS'
    | 'QUARANTINE_OVERRIDE'
    | 'RETENTION_CHANGE';
  result: 'SUCCESS' | 'DENIED' | 'ERROR';
  ip_address: string;
  user_agent: string;
  session_token_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface RecordingCleanupAuditRecord {
  id: string;
  recording_id: string | null;
  storage_path: string;
  chunk_index: number | null;
  reason: 'ORPHAN_STAGING_EXPIRED' | 'ABANDONED_SESSION_PURGED' | 'RETENTION_SCHEDULED_PURGE';
  reclaimed_bytes: number;
  deleted_at: string;
}

export interface RecordingAccessGrantRecord {
  id: string;
  recording_id: string;
  user_id: string;
  user_email: string | null;
  user_name: string | null;
  permission: 'STREAM' | 'DOWNLOAD';
  granted_by: string;
  granted_at: string;
  expires_at: string;
  is_revoked: boolean;
  revoked_at: string | null;
  revocation_reason: string | null;
}

export interface ExamRecordingSummary {
  id: string;
  attempt_id: string;
  student_id: string;
  student_name: string;
  student_email: string;
  exam_id: string;
  exam_title: string;
  storage_backend: string;
  recording_status: RecordingStatus;
  validation_tier: MediaValidationStatus;
  is_playable: boolean;
  lease_expires_at: string;
  total_chunks_expected: number | null;
  chunk_count: number;
  has_audio: boolean;
  has_video: boolean;
  mime_type: string;
  video_codec: string | null;
  audio_codec: string | null;
  duration_seconds: number;
  file_size_bytes: number;
  composite_sha256: string | null;
  retention_expiration: string;
  legal_hold: boolean;
  created_at: string;
  updated_at: string;
}

export interface ExamRecordingDetail extends ExamRecordingSummary {
  chunks: RecordingChunkRecord[];
  playback_audits: VideoPlaybackAuditRecord[];
  cleanup_audits: RecordingCleanupAuditRecord[];
  access_grants: RecordingAccessGrantRecord[];
  policy_status: RecordingPrivacyPolicyStatus;
}

export interface ChunkUploadResult {
  recording_id: string;
  chunk_index: number;
  chunk_size_bytes: number;
  server_verified_checksum: string;
  status: 'COMMITTED' | 'DUPLICATE_IDEMPOTENT';
  diagnostic_checksum_mismatch: boolean;
}

export interface StopRecordingResult {
  recording_id: string;
  recording_status: RecordingStatus;
  validation_tier: MediaValidationStatus;
  is_playable: boolean;
  chunks_received: number;
  total_chunks_expected: number;
  file_size_bytes: number;
  composite_sha256: string | null;
}

export interface PlaybackSessionResponse {
  recording_id: string;
  playback_token: string;
  expires_in: number;
  stream_url: string;
  mime_type: string;
  duration_seconds: number;
  file_size_bytes: number;
}
