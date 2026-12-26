import { z } from 'zod';
import { ExamStatus, Role } from '../types/enums.js';

export const AUDIT_TARGET_TYPES = ['EXAM', 'USER', 'QUESTION', 'ATTEMPT'] as const;
export type AuditTargetType = (typeof AUDIT_TARGET_TYPES)[number];

export const AUDIT_ACTION_TYPES = [
  'CREATE',
  'UPDATE',
  'DELETE',
  'PUBLISH',
  'OVERRIDE_GRADE',
] as const;
export type AuditActionType = (typeof AUDIT_ACTION_TYPES)[number];

export const adminUserListQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  role: z.nativeEnum(Role).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED']).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type AdminUserListQueryParams = z.infer<typeof adminUserListQuerySchema>;

export const adminUpdateUserStatusSchema = z.object({
  is_active: z.boolean(),
  recording_exempt: z.boolean().optional(),
  reason: z
    .string()
    .trim()
    .min(3, 'A reason of at least 3 characters is required for account status changes')
    .max(1000, 'Reason cannot exceed 1000 characters'),
});

export type AdminUpdateUserStatusInput = z.infer<typeof adminUpdateUserStatusSchema>;

export const adminUpdateUserRolesSchema = z.object({
  roles: z
    .array(z.nativeEnum(Role))
    .min(1, 'At least one role must be assigned to the account')
    .max(4),
  reason: z
    .string()
    .trim()
    .min(3, 'A reason of at least 3 characters is required for role modifications')
    .max(1000, 'Reason cannot exceed 1000 characters'),
});

export type AdminUpdateUserRolesInput = z.infer<typeof adminUpdateUserRolesSchema>;

export const adminAuditQuerySchema = z.object({
  search: z.string().trim().max(120).optional(),
  actor_id: z.string().uuid().optional(),
  target_type: z.enum(AUDIT_TARGET_TYPES).optional(),
  target_id: z.string().trim().max(128).optional(),
  action: z.enum(AUDIT_ACTION_TYPES).optional(),
  event_key: z.string().trim().max(120).optional(),
  start_date: z
    .string()
    .refine(v => !Number.isNaN(Date.parse(v)), { message: 'Invalid start_date timestamp' })
    .optional(),
  end_date: z
    .string()
    .refine(v => !Number.isNaN(Date.parse(v)), { message: 'Invalid end_date timestamp' })
    .optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export type AdminAuditQueryParams = z.infer<typeof adminAuditQuerySchema>;

export interface AuditLogRecord {
  id: string;
  actor_id: string;
  actor_email: string | null;
  actor_name: string | null;
  target_type: AuditTargetType;
  target_id: string;
  action: AuditActionType;
  event_key: string | null;
  diff_payload: Record<string, unknown>;
  ip_address: string;
  created_at: string;
}

export interface AuditLogDetail extends AuditLogRecord {
  actor_roles: Role[];
  target_summary: Record<string, unknown> | null;
  related_events: AuditLogRecord[];
}

export interface AdminAuditListResponse {
  logs: AuditLogRecord[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    total_pages: number;
  };
}

export interface AuditTriggerCheck {
  table_name: string;
  trigger_name: string;
  enabled: boolean;
}

export interface AuditPrivilegeCheck {
  table_name: string;
  select_granted: boolean;
  insert_granted: boolean;
  update_revoked: boolean;
  delete_revoked: boolean;
  truncate_revoked: boolean;
}

export interface AuditIntegrityVerificationReport {
  verified_at: string;
  is_intact: boolean;
  database_principal: string;
  chain_sha256_digest: string;
  counts: {
    audit_logs: number;
    attempt_grade_history: number;
    video_playback_audits: number;
    recording_cleanup_audits: number;
  };
  latest_event_at: string | null;
  triggers_verified: AuditTriggerCheck[];
  privilege_checks: AuditPrivilegeCheck[];
  anomalies: string[];
}

export interface AdminUserSummary {
  id: string;
  email: string;
  first_name: string;
  last_name: string;
  is_active: boolean;
  mfa_enabled: boolean;
  recording_exempt: boolean;
  roles: Role[];
  created_at: string;
  updated_at: string;
}

export interface AdminUserDetail extends AdminUserSummary {
  stats: {
    assigned_exams_count: number;
    attempts_count: number;
    authored_exams_count: number;
    active_sessions_count: number;
  };
  recent_audit_events: AuditLogRecord[];
}

export interface AdminUserListResponse {
  users: AdminUserSummary[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    total_pages: number;
  };
}

export interface AdminRecentExamSummary {
  id: string;
  title: string;
  instructor_name: string;
  instructor_email: string;
  status: ExamStatus;
  assigned_count: number;
  attempt_count: number;
  created_at: string;
}

export interface AdminDashboardOverview {
  users: {
    total: number;
    students: number;
    instructors: number;
    administrators: number;
    integrity_officers: number;
    active: number;
    suspended: number;
    mfa_enabled: number;
    recording_exempt: number;
  };
  exams: {
    total: number;
    draft: number;
    published: number;
    closed: number;
  };
  attempts: {
    total: number;
    in_progress: number;
    submitted: number;
    auto_submitted: number;
    results_published: number;
  };
  security: {
    total_audit_events: number;
    total_grade_history_events: number;
    total_playback_audit_events: number;
    total_cleanup_audit_events: number;
    high_risk_attempts: number;
    active_recordings: number;
    legal_hold_recordings: number;
  };
  recent_exams: AdminRecentExamSummary[];
  recent_audit_events: AuditLogRecord[];
}
