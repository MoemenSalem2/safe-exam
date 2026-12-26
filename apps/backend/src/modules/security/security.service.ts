import { createHash } from 'crypto';
import { isIP } from 'node:net';
import {
  AdminAuditListResponse,
  AdminAuditQueryParams,
  AdminDashboardOverview,
  AdminUpdateUserRolesInput,
  AdminUpdateUserStatusInput,
  AdminUserDetail,
  AdminUserListQueryParams,
  AdminUserListResponse,
  AdminUserSummary,
  AuditActionType,
  AuditIntegrityVerificationReport,
  AuditLogDetail,
  AuditLogRecord,
  AuditPrivilegeCheck,
  AuditTargetType,
  AuditTriggerCheck,
  ExamStatus,
  Role,
} from '@safe-exam/shared';
import { pool, migrationPool } from '../../config/database.js';
import { AppError } from '../../middleware/errorHandler.js';
import { serializeCsv } from '../../services/csv.util.js';

const PROTECTED_AUDIT_TABLES = [
  'audit_logs',
  'attempt_grade_history',
  'video_playback_audits',
  'recording_cleanup_audits',
] as const;

const EXPECTED_AUDIT_TRIGGERS: Array<{ table: string; trigger: string }> = [
  { table: 'audit_logs', trigger: 'trg_protect_audit_logs' },
  { table: 'audit_logs', trigger: 'trg_protect_truncate_audit_logs' },
  { table: 'attempt_grade_history', trigger: 'trg_protect_attempt_grade_history' },
  { table: 'attempt_grade_history', trigger: 'trg_protect_truncate_attempt_grade_history' },
  { table: 'video_playback_audits', trigger: 'trg_protect_video_playback_audits' },
  { table: 'video_playback_audits', trigger: 'trg_protect_truncate_video_audits' },
  { table: 'recording_cleanup_audits', trigger: 'trg_protect_recording_cleanup_audits' },
  { table: 'recording_cleanup_audits', trigger: 'trg_protect_truncate_cleanup_audits' },
];

function sanitizeIp(ip?: string): string {
  if (!ip) return '127.0.0.1';
  const trimmed = ip.trim();
  if (trimmed === '::1' || trimmed === '::ffff:127.0.0.1') return '127.0.0.1';
  const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return isIP(normalized) !== 0 ? normalized : '127.0.0.1';
}

function computeExamStatus(isPublished: boolean, endWindow: Date): ExamStatus {
  if (!isPublished) return ExamStatus.DRAFT;
  if (new Date() > endWindow) return ExamStatus.CLOSED;
  return ExamStatus.PUBLISHED;
}

function mapAuditRow(row: {
  id: string;
  actor_id: string;
  actor_email: string | null;
  first_name: string | null;
  last_name: string | null;
  target_type: AuditTargetType;
  target_id: string;
  action: AuditActionType;
  diff_payload: Record<string, unknown> | null;
  ip_address: string;
  created_at: Date;
}): AuditLogRecord {
  const payload = row.diff_payload || {};
  const eventKey = typeof payload.event === 'string' ? payload.event : null;
  const actorName =
    row.first_name || row.last_name
      ? `${row.first_name || ''} ${row.last_name || ''}`.trim()
      : null;

  return {
    id: row.id,
    actor_id: row.actor_id,
    actor_email: row.actor_email,
    actor_name: actorName,
    target_type: row.target_type,
    target_id: row.target_id,
    action: row.action,
    event_key: eventKey,
    diff_payload: payload,
    ip_address: String(row.ip_address || '127.0.0.1'),
    created_at: row.created_at.toISOString(),
  };
}

export class SecurityService {
  public async getDashboardOverview(): Promise<AdminDashboardOverview> {
    const userStatsRes = await pool.query<{
      total: string;
      active: string;
      suspended: string;
      mfa_enabled: string;
      recording_exempt: string;
      students: string;
      instructors: string;
      administrators: string;
      integrity_officers: string;
    }>(`
      SELECT
        COUNT(DISTINCT u.id)::text AS total,
        COUNT(DISTINCT CASE WHEN u.is_active = TRUE THEN u.id END)::text AS active,
        COUNT(DISTINCT CASE WHEN u.is_active = FALSE THEN u.id END)::text AS suspended,
        COUNT(DISTINCT CASE WHEN u.mfa_enabled = TRUE THEN u.id END)::text AS mfa_enabled,
        COUNT(DISTINCT CASE WHEN u.recording_exempt = TRUE THEN u.id END)::text AS recording_exempt,
        COUNT(DISTINCT CASE WHEN r.name = 'STUDENT' THEN u.id END)::text AS students,
        COUNT(DISTINCT CASE WHEN r.name = 'INSTRUCTOR' THEN u.id END)::text AS instructors,
        COUNT(DISTINCT CASE WHEN r.name = 'ADMINISTRATOR' THEN u.id END)::text AS administrators,
        COUNT(DISTINCT CASE WHEN r.name = 'INTEGRITY_OFFICER' THEN u.id END)::text AS integrity_officers
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id;
    `);

    const examStatsRes = await pool.query<{
      total: string;
      draft: string;
      published: string;
      closed: string;
    }>(`
      SELECT
        COUNT(*)::text AS total,
        COUNT(CASE WHEN is_published = FALSE THEN 1 END)::text AS draft,
        COUNT(CASE WHEN is_published = TRUE AND end_window >= NOW() THEN 1 END)::text AS published,
        COUNT(CASE WHEN is_published = TRUE AND end_window < NOW() THEN 1 END)::text AS closed
      FROM exams;
    `);

    const attemptStatsRes = await pool.query<{
      total: string;
      in_progress: string;
      submitted: string;
      auto_submitted: string;
      results_published: string;
    }>(`
      SELECT
        COUNT(*)::text AS total,
        COUNT(CASE WHEN status = 'IN_PROGRESS' THEN 1 END)::text AS in_progress,
        COUNT(CASE WHEN status = 'SUBMITTED' THEN 1 END)::text AS submitted,
        COUNT(CASE WHEN status = 'AUTO_SUBMITTED' THEN 1 END)::text AS auto_submitted,
        COUNT(CASE WHEN is_result_published = TRUE THEN 1 END)::text AS results_published
      FROM exam_attempts;
    `);

    const securityStatsRes = await pool.query<{
      total_audit_events: string;
      total_grade_history_events: string;
      total_playback_audit_events: string;
      total_cleanup_audit_events: string;
      high_risk_attempts: string;
      active_recordings: string;
      legal_hold_recordings: string;
    }>(`
      SELECT
        (SELECT COUNT(*)::text FROM audit_logs) AS total_audit_events,
        (SELECT COUNT(*)::text FROM attempt_grade_history) AS total_grade_history_events,
        (SELECT COUNT(*)::text FROM video_playback_audits) AS total_playback_audit_events,
        (SELECT COUNT(*)::text FROM recording_cleanup_audits) AS total_cleanup_audit_events,
        (SELECT COUNT(*)::text FROM risk_assessments WHERE common_risk_band = 'HIGH') AS high_risk_attempts,
        (SELECT COUNT(*)::text FROM exam_recordings WHERE recording_status != 'DELETED') AS active_recordings,
        (SELECT COUNT(*)::text FROM exam_recordings WHERE legal_hold = TRUE) AS legal_hold_recordings;
    `);

    const recentExamsRes = await pool.query<{
      id: string;
      title: string;
      is_published: boolean;
      end_window: Date;
      created_at: Date;
      first_name: string;
      last_name: string;
      email: string;
      assigned_count: string;
      attempt_count: string;
    }>(`
      SELECT
        e.id,
        e.title,
        e.is_published,
        e.end_window,
        e.created_at,
        u.first_name,
        u.last_name,
        u.email,
        (SELECT COUNT(*)::text FROM exam_assignments ea WHERE ea.exam_id = e.id) AS assigned_count,
        (SELECT COUNT(*)::text FROM exam_attempts att WHERE att.exam_id = e.id) AS attempt_count
      FROM exams e
      JOIN users u ON u.id = e.instructor_id
      ORDER BY e.created_at DESC
      LIMIT 8;
    `);

    const recentAuditRes = await pool.query<{
      id: string;
      actor_id: string;
      actor_email: string | null;
      first_name: string | null;
      last_name: string | null;
      target_type: AuditTargetType;
      target_id: string;
      action: AuditActionType;
      diff_payload: Record<string, unknown> | null;
      ip_address: string;
      created_at: Date;
    }>(`
      SELECT
        al.id,
        al.actor_id,
        u.email AS actor_email,
        u.first_name,
        u.last_name,
        al.target_type,
        al.target_id,
        al.action,
        al.diff_payload,
        al.ip_address::text AS ip_address,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_id
      ORDER BY al.created_at DESC
      LIMIT 10;
    `);

    const uRow = userStatsRes.rows[0];
    const eRow = examStatsRes.rows[0];
    const aRow = attemptStatsRes.rows[0];
    const sRow = securityStatsRes.rows[0];

    return {
      users: {
        total: parseInt(uRow.total, 10),
        students: parseInt(uRow.students, 10),
        instructors: parseInt(uRow.instructors, 10),
        administrators: parseInt(uRow.administrators, 10),
        integrity_officers: parseInt(uRow.integrity_officers, 10),
        active: parseInt(uRow.active, 10),
        suspended: parseInt(uRow.suspended, 10),
        mfa_enabled: parseInt(uRow.mfa_enabled, 10),
        recording_exempt: parseInt(uRow.recording_exempt, 10),
      },
      exams: {
        total: parseInt(eRow.total, 10),
        draft: parseInt(eRow.draft, 10),
        published: parseInt(eRow.published, 10),
        closed: parseInt(eRow.closed, 10),
      },
      attempts: {
        total: parseInt(aRow.total, 10),
        in_progress: parseInt(aRow.in_progress, 10),
        submitted: parseInt(aRow.submitted, 10),
        auto_submitted: parseInt(aRow.auto_submitted, 10),
        results_published: parseInt(aRow.results_published, 10),
      },
      security: {
        total_audit_events: parseInt(sRow.total_audit_events, 10),
        total_grade_history_events: parseInt(sRow.total_grade_history_events, 10),
        total_playback_audit_events: parseInt(sRow.total_playback_audit_events, 10),
        total_cleanup_audit_events: parseInt(sRow.total_cleanup_audit_events, 10),
        high_risk_attempts: parseInt(sRow.high_risk_attempts, 10),
        active_recordings: parseInt(sRow.active_recordings, 10),
        legal_hold_recordings: parseInt(sRow.legal_hold_recordings, 10),
      },
      recent_exams: recentExamsRes.rows.map(r => ({
        id: r.id,
        title: r.title,
        instructor_name: `${r.first_name} ${r.last_name}`.trim(),
        instructor_email: r.email,
        status: computeExamStatus(r.is_published, r.end_window),
        assigned_count: parseInt(r.assigned_count, 10),
        attempt_count: parseInt(r.attempt_count, 10),
        created_at: r.created_at.toISOString(),
      })),
      recent_audit_events: recentAuditRes.rows.map(mapAuditRow),
    };
  }

  public async listUsers(query: AdminUserListQueryParams): Promise<AdminUserListResponse> {
    const params: unknown[] = [];
    const whereClauses: string[] = [];

    if (query.search && query.search.trim().length > 0) {
      params.push(`%${query.search.trim()}%`);
      whereClauses.push(
        `(u.email ILIKE $${params.length} OR CONCAT(u.first_name, ' ', u.last_name) ILIKE $${params.length})`
      );
    }

    if (query.status === 'ACTIVE') {
      whereClauses.push('u.is_active = TRUE');
    } else if (query.status === 'SUSPENDED') {
      whereClauses.push('u.is_active = FALSE');
    }

    if (query.role) {
      params.push(query.role);
      whereClauses.push(`
        EXISTS (
          SELECT 1 FROM user_roles ur_filter
          JOIN roles r_filter ON r_filter.id = ur_filter.role_id
          WHERE ur_filter.user_id = u.id AND r_filter.name = $${params.length}
        )
      `);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const countRes = await pool.query<{ total: string }>(
      `SELECT COUNT(*)::text AS total FROM users u ${whereSql};`,
      params
    );
    const total = parseInt(countRes.rows[0]?.total || '0', 10);
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const offset = (query.page - 1) * query.limit;

    const usersRes = await pool.query<{
      id: string;
      email: string;
      first_name: string;
      last_name: string;
      is_active: boolean;
      mfa_enabled: boolean;
      recording_exempt: boolean;
      created_at: Date;
      updated_at: Date;
      roles: Role[];
    }>(
      `
      SELECT
        u.id,
        u.email,
        u.first_name,
        u.last_name,
        u.is_active,
        u.mfa_enabled,
        u.recording_exempt,
        u.created_at,
        u.updated_at,
        COALESCE(
          ARRAY_REMOVE(ARRAY_AGG(r.name ORDER BY r.id), NULL),
          ARRAY[]::varchar[]
        ) AS roles
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id
      ${whereSql}
      GROUP BY u.id
      ORDER BY u.created_at DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2};
    `,
      [...params, query.limit, offset]
    );

    const users: AdminUserSummary[] = usersRes.rows.map(u => ({
      id: u.id,
      email: u.email,
      first_name: u.first_name,
      last_name: u.last_name,
      is_active: u.is_active,
      mfa_enabled: u.mfa_enabled,
      recording_exempt: u.recording_exempt,
      roles: u.roles || [],
      created_at: u.created_at.toISOString(),
      updated_at: u.updated_at.toISOString(),
    }));

    return {
      users,
      pagination: {
        total,
        page: query.page,
        limit: query.limit,
        total_pages: totalPages,
      },
    };
  }

  public async getUserDetail(userId: string): Promise<AdminUserDetail> {
    const userRes = await pool.query<{
      id: string;
      email: string;
      first_name: string;
      last_name: string;
      is_active: boolean;
      mfa_enabled: boolean;
      recording_exempt: boolean;
      created_at: Date;
      updated_at: Date;
      roles: Role[];
    }>(
      `
      SELECT
        u.id,
        u.email,
        u.first_name,
        u.last_name,
        u.is_active,
        u.mfa_enabled,
        u.recording_exempt,
        u.created_at,
        u.updated_at,
        COALESCE(
          ARRAY_REMOVE(ARRAY_AGG(r.name ORDER BY r.id), NULL),
          ARRAY[]::varchar[]
        ) AS roles
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id
      WHERE u.id = $1
      GROUP BY u.id;
    `,
      [userId]
    );

    if (userRes.rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'User account not found');
    }

    const u = userRes.rows[0];

    const statsRes = await pool.query<{
      assigned_exams_count: string;
      attempts_count: string;
      authored_exams_count: string;
      active_sessions_count: string;
    }>(
      `
      SELECT
        (SELECT COUNT(*)::text FROM exam_assignments WHERE student_id = $1) AS assigned_exams_count,
        (SELECT COUNT(*)::text FROM exam_attempts WHERE student_id = $1) AS attempts_count,
        (SELECT COUNT(*)::text FROM exams WHERE instructor_id = $1) AS authored_exams_count,
        (SELECT COUNT(*)::text FROM refresh_tokens WHERE user_id = $1 AND is_revoked = FALSE AND expires_at > NOW()) AS active_sessions_count;
    `,
      [userId]
    );

    const auditRes = await pool.query<{
      id: string;
      actor_id: string;
      actor_email: string | null;
      first_name: string | null;
      last_name: string | null;
      target_type: AuditTargetType;
      target_id: string;
      action: AuditActionType;
      diff_payload: Record<string, unknown> | null;
      ip_address: string;
      created_at: Date;
    }>(
      `
      SELECT
        al.id,
        al.actor_id,
        actor.email AS actor_email,
        actor.first_name,
        actor.last_name,
        al.target_type,
        al.target_id,
        al.action,
        al.diff_payload,
        al.ip_address::text AS ip_address,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users actor ON actor.id = al.actor_id
      WHERE al.actor_id = $1 OR (al.target_type = 'USER' AND al.target_id = $2)
      ORDER BY al.created_at DESC
      LIMIT 25;
    `,
      [userId, userId]
    );

    const s = statsRes.rows[0];

    return {
      id: u.id,
      email: u.email,
      first_name: u.first_name,
      last_name: u.last_name,
      is_active: u.is_active,
      mfa_enabled: u.mfa_enabled,
      recording_exempt: u.recording_exempt,
      roles: u.roles || [],
      created_at: u.created_at.toISOString(),
      updated_at: u.updated_at.toISOString(),
      stats: {
        assigned_exams_count: parseInt(s.assigned_exams_count, 10),
        attempts_count: parseInt(s.attempts_count, 10),
        authored_exams_count: parseInt(s.authored_exams_count, 10),
        active_sessions_count: parseInt(s.active_sessions_count, 10),
      },
      recent_audit_events: auditRes.rows.map(mapAuditRow),
    };
  }

  public async updateUserStatus(
    actorId: string,
    targetUserId: string,
    input: AdminUpdateUserStatusInput,
    ipAddress?: string
  ): Promise<AdminUserDetail> {
    if (actorId === targetUserId && !input.is_active) {
      throw new AppError(
        400,
        'CANNOT_SUSPEND_SELF',
        'Administrators cannot suspend their own active account'
      );
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const userRes = await client.query<{
        id: string;
        is_active: boolean;
        recording_exempt: boolean;
        password_hash: string | null;
      }>(
        `SELECT id, is_active, recording_exempt, password_hash FROM users WHERE id = $1 FOR UPDATE;`,
        [targetUserId]
      );

      if (userRes.rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'Target user account not found');
      }

      const current = userRes.rows[0];

      // Prevent activating an erased account that has a NULL password_hash (chk_users_active_password)
      if (input.is_active && !current.password_hash) {
        throw new AppError(
          400,
          'CREDENTIALS_ERASED',
          'Cannot re-activate an account whose password credentials have been permanently erased'
        );
      }

      // Prevent suspending the last active administrator
      if (current.is_active && !input.is_active) {
        const isTargetAdminRes = await client.query<{ is_admin: boolean }>(
          `
          SELECT EXISTS (
            SELECT 1 FROM user_roles ur
            JOIN roles r ON r.id = ur.role_id
            WHERE ur.user_id = $1 AND r.name = 'ADMINISTRATOR'
          ) AS is_admin;
        `,
          [targetUserId]
        );

        if (isTargetAdminRes.rows[0]?.is_admin) {
          const activeAdminsRes = await client.query<{ count: string }>(`
            SELECT COUNT(DISTINCT u.id)::text AS count
            FROM users u
            JOIN user_roles ur ON ur.user_id = u.id
            JOIN roles r ON r.id = ur.role_id
            WHERE r.name = 'ADMINISTRATOR' AND u.is_active = TRUE;
          `);
          if (parseInt(activeAdminsRes.rows[0]?.count || '0', 10) <= 1) {
            throw new AppError(
              400,
              'LAST_ADMIN_PROTECTION',
              'Cannot suspend the last active administrator account'
            );
          }
        }
      }

      const nextRecordingExempt =
        input.recording_exempt !== undefined ? input.recording_exempt : current.recording_exempt;

      await client.query(
        `
        UPDATE users
        SET is_active = $1,
            recording_exempt = $2,
            token_version = token_version + 1,
            updated_at = NOW()
        WHERE id = $3;
      `,
        [input.is_active, nextRecordingExempt, targetUserId]
      );

      if (!input.is_active) {
        await client.query(
          `UPDATE refresh_tokens SET is_revoked = TRUE WHERE user_id = $1 AND is_revoked = FALSE;`,
          [targetUserId]
        );
      }

      const eventName =
        current.is_active !== input.is_active
          ? input.is_active
            ? 'USER_ACCOUNT_ACTIVATED'
            : 'USER_ACCOUNT_SUSPENDED'
          : 'USER_ACCOMMODATION_UPDATED';

      await client.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'USER', $2, 'UPDATE', $3::jsonb, $4::inet);
      `,
        [
          actorId,
          targetUserId,
          JSON.stringify({
            event: eventName,
            previous_is_active: current.is_active,
            new_is_active: input.is_active,
            previous_recording_exempt: current.recording_exempt,
            new_recording_exempt: nextRecordingExempt,
            reason: input.reason,
          }),
          sanitizeIp(ipAddress),
        ]
      );

      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    return this.getUserDetail(targetUserId);
  }

  public async updateUserRoles(
    actorId: string,
    targetUserId: string,
    input: AdminUpdateUserRolesInput,
    ipAddress?: string
  ): Promise<AdminUserDetail> {
    const uniqueRoles = Array.from(new Set(input.roles));

    if (actorId === targetUserId && !uniqueRoles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(
        400,
        'CANNOT_DEMOTE_SELF',
        'Administrators cannot remove the ADMINISTRATOR role from their own account'
      );
    }

    // Single transaction on migrationPool (schema owner) keeps role changes,
    // last-admin row locking, session revocation, and audit logging atomic.
    const privClient = await migrationPool.connect();
    try {
      await privClient.query('BEGIN');

      const lockedUserRes = await privClient.query<{ id: string; is_active: boolean }>(
        `SELECT id, is_active FROM users WHERE id = $1 FOR UPDATE;`,
        [targetUserId]
      );
      if (lockedUserRes.rows.length === 0) {
        throw new AppError(404, 'USER_NOT_FOUND', 'Target user account not found');
      }

      const currentRolesRes = await privClient.query<{ name: Role }>(
        `
        SELECT r.name
        FROM user_roles ur
        JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = $1
        ORDER BY r.id;
      `,
        [targetUserId]
      );
      const currentRoles = currentRolesRes.rows.map(r => r.name);

      // Protect the last active administrator from losing the ADMINISTRATOR role
      if (
        currentRoles.includes(Role.ADMINISTRATOR) &&
        !uniqueRoles.includes(Role.ADMINISTRATOR) &&
        lockedUserRes.rows[0].is_active
      ) {
        const activeAdminsRes = await privClient.query<{ id: string }>(`
          SELECT u.id
          FROM users u
          WHERE u.is_active = TRUE
            AND EXISTS (
              SELECT 1
              FROM user_roles ur
              JOIN roles r ON r.id = ur.role_id
              WHERE ur.user_id = u.id AND r.name = 'ADMINISTRATOR'
            )
          ORDER BY u.id
          FOR UPDATE OF u;
        `);
        if (activeAdminsRes.rows.length <= 1) {
          throw new AppError(
            400,
            'LAST_ADMIN_PROTECTION',
            'Cannot remove the ADMINISTRATOR role from the last active administrator'
          );
        }
      }

      for (const role of uniqueRoles) {
        if (role === Role.STUDENT) {
          await privClient.query('SELECT assign_student_role($1);', [targetUserId]);
        } else {
          await privClient.query('SELECT assign_privileged_role($1, $2);', [targetUserId, role]);
        }
      }

      const rolesToRemove = currentRoles.filter(r => !uniqueRoles.includes(r));
      if (rolesToRemove.length > 0) {
        await privClient.query(
          `
          DELETE FROM user_roles
          WHERE user_id = $1
            AND role_id IN (SELECT id FROM roles WHERE name = ANY($2::varchar[]));
        `,
          [targetUserId, rolesToRemove]
        );
      }

      await privClient.query(
        `UPDATE users SET token_version = token_version + 1, updated_at = NOW() WHERE id = $1;`,
        [targetUserId]
      );
      await privClient.query(
        `UPDATE refresh_tokens SET is_revoked = TRUE WHERE user_id = $1 AND is_revoked = FALSE;`,
        [targetUserId]
      );
      await privClient.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'USER', $2, 'UPDATE', $3::jsonb, $4::inet);
      `,
        [
          actorId,
          targetUserId,
          JSON.stringify({
            event: 'USER_ROLES_UPDATED',
            previous_roles: currentRoles,
            new_roles: uniqueRoles,
            reason: input.reason,
          }),
          sanitizeIp(ipAddress),
        ]
      );

      await privClient.query('COMMIT');
    } catch (err) {
      await privClient.query('ROLLBACK').catch(rollbackErr => {
        // eslint-disable-next-line no-console
        console.error('Failed to rollback role update transaction:', rollbackErr);
      });
      throw err;
    } finally {
      privClient.release();
    }

    return this.getUserDetail(targetUserId);
  }

  public async listAuditLogs(query: AdminAuditQueryParams): Promise<AdminAuditListResponse> {
    const params: unknown[] = [];
    const whereClauses: string[] = [];

    if (query.actor_id) {
      params.push(query.actor_id);
      whereClauses.push(`al.actor_id = $${params.length}`);
    }

    if (query.target_type) {
      params.push(query.target_type);
      whereClauses.push(`al.target_type = $${params.length}`);
    }

    if (query.target_id && query.target_id.trim().length > 0) {
      params.push(query.target_id.trim());
      whereClauses.push(`al.target_id = $${params.length}`);
    }

    if (query.action) {
      params.push(query.action);
      whereClauses.push(`al.action = $${params.length}`);
    }

    if (query.event_key && query.event_key.trim().length > 0) {
      params.push(`%${query.event_key.trim()}%`);
      whereClauses.push(`COALESCE(al.diff_payload->>'event', '') ILIKE $${params.length}`);
    }

    if (query.start_date) {
      params.push(new Date(query.start_date));
      whereClauses.push(`al.created_at >= $${params.length}`);
    }

    if (query.end_date) {
      params.push(new Date(query.end_date));
      whereClauses.push(`al.created_at <= $${params.length}`);
    }

    if (query.search && query.search.trim().length > 0) {
      params.push(`%${query.search.trim()}%`);
      whereClauses.push(
        `(u.email ILIKE $${params.length} OR CONCAT(u.first_name, ' ', u.last_name) ILIKE $${params.length} OR al.target_id ILIKE $${params.length} OR COALESCE(al.diff_payload->>'event', '') ILIKE $${params.length})`
      );
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    const countRes = await pool.query<{ total: string }>(
      `
      SELECT COUNT(*)::text AS total
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_id
      ${whereSql};
    `,
      params
    );
    const total = parseInt(countRes.rows[0]?.total || '0', 10);
    const totalPages = Math.max(1, Math.ceil(total / query.limit));
    const offset = (query.page - 1) * query.limit;

    const logsRes = await pool.query<{
      id: string;
      actor_id: string;
      actor_email: string | null;
      first_name: string | null;
      last_name: string | null;
      target_type: AuditTargetType;
      target_id: string;
      action: AuditActionType;
      diff_payload: Record<string, unknown> | null;
      ip_address: string;
      created_at: Date;
    }>(
      `
      SELECT
        al.id,
        al.actor_id,
        u.email AS actor_email,
        u.first_name,
        u.last_name,
        al.target_type,
        al.target_id,
        al.action,
        al.diff_payload,
        al.ip_address::text AS ip_address,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_id
      ${whereSql}
      ORDER BY al.created_at DESC, al.id DESC
      LIMIT $${params.length + 1} OFFSET $${params.length + 2};
    `,
      [...params, query.limit, offset]
    );

    return {
      logs: logsRes.rows.map(mapAuditRow),
      pagination: {
        total,
        page: query.page,
        limit: query.limit,
        total_pages: totalPages,
      },
    };
  }

  public async exportAuditLogsCsv(query: AdminAuditQueryParams): Promise<string> {
    const params: unknown[] = [];
    const whereClauses: string[] = [];

    if (query.actor_id) {
      params.push(query.actor_id);
      whereClauses.push(`al.actor_id = $${params.length}`);
    }

    if (query.target_type) {
      params.push(query.target_type);
      whereClauses.push(`al.target_type = $${params.length}`);
    }

    if (query.target_id && query.target_id.trim().length > 0) {
      params.push(query.target_id.trim());
      whereClauses.push(`al.target_id = $${params.length}`);
    }

    if (query.action) {
      params.push(query.action);
      whereClauses.push(`al.action = $${params.length}`);
    }

    if (query.event_key && query.event_key.trim().length > 0) {
      params.push(`%${query.event_key.trim()}%`);
      whereClauses.push(`COALESCE(al.diff_payload->>'event', '') ILIKE $${params.length}`);
    }

    if (query.start_date) {
      params.push(new Date(query.start_date));
      whereClauses.push(`al.created_at >= $${params.length}`);
    }

    if (query.end_date) {
      params.push(new Date(query.end_date));
      whereClauses.push(`al.created_at <= $${params.length}`);
    }

    if (query.search && query.search.trim().length > 0) {
      params.push(`%${query.search.trim()}%`);
      whereClauses.push(
        `(u.email ILIKE $${params.length} OR CONCAT(u.first_name, ' ', u.last_name) ILIKE $${params.length} OR al.target_id ILIKE $${params.length} OR COALESCE(al.diff_payload->>'event', '') ILIKE $${params.length})`
      );
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

    // Omit diff_payload to avoid exporting raw sensitive metadata in spreadsheets.
    const logsRes = await pool.query<{
      id: string;
      actor_email: string | null;
      target_type: AuditTargetType;
      target_id: string;
      action: AuditActionType;
      event_key: string | null;
      ip_address: string;
      created_at: Date;
    }>(
      `
      SELECT
        al.id,
        u.email AS actor_email,
        al.target_type,
        al.target_id,
        al.action,
        al.diff_payload->>'event' AS event_key,
        al.ip_address::text AS ip_address,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_id
      ${whereSql}
      ORDER BY al.created_at DESC, al.id DESC
      LIMIT 5000;
    `,
      params
    );

    const headers = [
      'id',
      'created_at',
      'actor_email',
      'target_type',
      'target_id',
      'action',
      'event_key',
      'ip_address',
    ] as const;

    const rows = logsRes.rows.map(r => [
      r.id,
      r.created_at.toISOString(),
      r.actor_email || '',
      r.target_type,
      r.target_id,
      r.action,
      r.event_key || '',
      r.ip_address,
    ]);

    return serializeCsv(headers, rows);
  }

  public async getAuditLogDetail(auditId: string): Promise<AuditLogDetail> {
    const res = await pool.query<{
      id: string;
      actor_id: string;
      actor_email: string | null;
      first_name: string | null;
      last_name: string | null;
      target_type: AuditTargetType;
      target_id: string;
      action: AuditActionType;
      diff_payload: Record<string, unknown> | null;
      ip_address: string;
      created_at: Date;
    }>(
      `
      SELECT
        al.id,
        al.actor_id,
        u.email AS actor_email,
        u.first_name,
        u.last_name,
        al.target_type,
        al.target_id,
        al.action,
        al.diff_payload,
        al.ip_address::text AS ip_address,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_id
      WHERE al.id = $1;
    `,
      [auditId]
    );

    if (res.rows.length === 0) {
      throw new AppError(404, 'AUDIT_LOG_NOT_FOUND', 'Audit event record not found');
    }

    const baseRecord = mapAuditRow(res.rows[0]);

    const rolesRes = await pool.query<{ name: Role }>(
      `
      SELECT r.name
      FROM user_roles ur
      JOIN roles r ON r.id = ur.role_id
      WHERE ur.user_id = $1
      ORDER BY r.id;
    `,
      [baseRecord.actor_id]
    );

    let targetSummary: Record<string, unknown> | null = null;
    const isUuidTarget = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      baseRecord.target_id
    );

    if (isUuidTarget) {
      if (baseRecord.target_type === 'USER') {
        const tUser = await pool.query<{
          email: string;
          first_name: string;
          last_name: string;
          is_active: boolean;
        }>(`SELECT email, first_name, last_name, is_active FROM users WHERE id = $1;`, [
          baseRecord.target_id,
        ]);
        if (tUser.rows.length > 0) {
          targetSummary = {
            email: tUser.rows[0].email,
            name: `${tUser.rows[0].first_name} ${tUser.rows[0].last_name}`.trim(),
            is_active: tUser.rows[0].is_active,
          };
        }
      } else if (baseRecord.target_type === 'EXAM') {
        const tExam = await pool.query<{ title: string; is_published: boolean }>(
          `SELECT title, is_published FROM exams WHERE id = $1;`,
          [baseRecord.target_id]
        );
        if (tExam.rows.length > 0) {
          targetSummary = {
            title: tExam.rows[0].title,
            is_published: tExam.rows[0].is_published,
          };
        }
      } else if (baseRecord.target_type === 'ATTEMPT') {
        const tAtt = await pool.query<{
          status: string;
          attempt_number: number;
          exam_title: string;
          student_email: string;
        }>(
          `
          SELECT ea.status, ea.attempt_number, e.title AS exam_title, u.email AS student_email
          FROM exam_attempts ea
          JOIN exams e ON e.id = ea.exam_id
          JOIN users u ON u.id = ea.student_id
          WHERE ea.id = $1;
        `,
          [baseRecord.target_id]
        );
        if (tAtt.rows.length > 0) {
          targetSummary = {
            exam_title: tAtt.rows[0].exam_title,
            student_email: tAtt.rows[0].student_email,
            attempt_number: tAtt.rows[0].attempt_number,
            status: tAtt.rows[0].status,
          };
        }
      }
    }

    const relatedRes = await pool.query<{
      id: string;
      actor_id: string;
      actor_email: string | null;
      first_name: string | null;
      last_name: string | null;
      target_type: AuditTargetType;
      target_id: string;
      action: AuditActionType;
      diff_payload: Record<string, unknown> | null;
      ip_address: string;
      created_at: Date;
    }>(
      `
      SELECT
        al.id,
        al.actor_id,
        u.email AS actor_email,
        u.first_name,
        u.last_name,
        al.target_type,
        al.target_id,
        al.action,
        al.diff_payload,
        al.ip_address::text AS ip_address,
        al.created_at
      FROM audit_logs al
      LEFT JOIN users u ON u.id = al.actor_id
      WHERE al.target_type = $1 AND al.target_id = $2 AND al.id != $3
      ORDER BY al.created_at DESC
      LIMIT 15;
    `,
      [baseRecord.target_type, baseRecord.target_id, baseRecord.id]
    );

    return {
      ...baseRecord,
      actor_roles: rolesRes.rows.map(r => r.name),
      target_summary: targetSummary,
      related_events: relatedRes.rows.map(mapAuditRow),
    };
  }

  /**
   * Non-destructive, read-only audit integrity verification.
   * Inspects database immutability triggers, runtime role privilege restrictions,
   * and computes a cryptographic SHA-256 chain digest across audit records.
   */
  public async verifyAuditIntegrity(): Promise<AuditIntegrityVerificationReport> {
    const anomalies: string[] = [];

    const principalRes = await pool.query<{ current_user: string }>('SELECT current_user;');
    const databasePrincipal = principalRes.rows[0]?.current_user || 'unknown';

    const countsRes = await pool.query<{
      audit_logs: string;
      attempt_grade_history: string;
      video_playback_audits: string;
      recording_cleanup_audits: string;
      latest_event_at: Date | null;
    }>(`
      SELECT
        (SELECT COUNT(*)::text FROM audit_logs) AS audit_logs,
        (SELECT COUNT(*)::text FROM attempt_grade_history) AS attempt_grade_history,
        (SELECT COUNT(*)::text FROM video_playback_audits) AS video_playback_audits,
        (SELECT COUNT(*)::text FROM recording_cleanup_audits) AS recording_cleanup_audits,
        (SELECT MAX(created_at) FROM audit_logs) AS latest_event_at;
    `);
    const cRow = countsRes.rows[0];

    // 1. Verify append-only immutability triggers are active on all 4 audit tables
    const trigRes = await pool.query<{
      table_name: string;
      trigger_name: string;
      tgenabled: string;
    }>(
      `
      SELECT
        c.relname AS table_name,
        t.tgname AS trigger_name,
        t.tgenabled::text AS tgenabled
      FROM pg_trigger t
      JOIN pg_class c ON t.tgrelid = c.oid
      JOIN pg_namespace n ON c.relnamespace = n.oid
      WHERE n.nspname = 'public'
        AND NOT t.tgisinternal
        AND c.relname = ANY($1::varchar[])
      ORDER BY c.relname, t.tgname;
    `,
      [Array.from(PROTECTED_AUDIT_TABLES)]
    );

    const triggerMap = new Map<string, string>();
    for (const r of trigRes.rows) {
      triggerMap.set(`${r.table_name}:${r.trigger_name}`, r.tgenabled);
    }

    const triggersVerified: AuditTriggerCheck[] = [];
    for (const expected of EXPECTED_AUDIT_TRIGGERS) {
      const state = triggerMap.get(`${expected.table}:${expected.trigger}`);
      const enabled = state === 'O' || state === 'A';
      triggersVerified.push({
        table_name: expected.table,
        trigger_name: expected.trigger,
        enabled,
      });
      if (!enabled) {
        anomalies.push(
          `Immutability trigger ${expected.trigger} on ${expected.table} is missing or disabled.`
        );
      }
    }

    // 2. Verify runtime role least-privilege constraints (SELECT/INSERT only; UPDATE/DELETE/TRUNCATE revoked)
    const grantsRes = await pool.query<{
      table_name: string;
      privilege_type: string;
    }>(
      `
      SELECT table_name, privilege_type
      FROM information_schema.role_table_grants
      WHERE table_schema = 'public'
        AND grantee = 'safe_exam_app'
        AND table_name = ANY($1::varchar[]);
    `,
      [Array.from(PROTECTED_AUDIT_TABLES)]
    );

    const privilegeChecks: AuditPrivilegeCheck[] = [];
    for (const table of PROTECTED_AUDIT_TABLES) {
      const privs = new Set(
        grantsRes.rows.filter(r => r.table_name === table).map(r => r.privilege_type.toUpperCase())
      );
      const selectGranted = privs.has('SELECT');
      const insertGranted = privs.has('INSERT');
      const updateRevoked = !privs.has('UPDATE');
      const deleteRevoked = !privs.has('DELETE');
      const truncateRevoked = !privs.has('TRUNCATE');

      privilegeChecks.push({
        table_name: table,
        select_granted: selectGranted,
        insert_granted: insertGranted,
        update_revoked: updateRevoked,
        delete_revoked: deleteRevoked,
        truncate_revoked: truncateRevoked,
      });

      if (!selectGranted || !insertGranted) {
        anomalies.push(`Runtime role safe_exam_app is missing SELECT or INSERT on ${table}.`);
      }
      if (!updateRevoked || !deleteRevoked || !truncateRevoked) {
        anomalies.push(
          `Runtime role safe_exam_app holds prohibited mutation privileges on ${table}.`
        );
      }
    }

    // 3. Compute deterministic SHA-256 chain digest via cursor-paginated batches
    const BATCH_SIZE = 1000;
    const hasher = createHash('sha256');
    let previousHash = 'GENESIS_SAFE_EXAM_AUDIT_CHAIN';
    let processedCount = 0;
    let lastCreatedAt: string | null = null;
    let lastId: string | null = null;

    let hasMore = true;
    while (hasMore) {
      const batchRes: {
        rows: Array<{
          id: string;
          actor_id: string;
          target_type: string;
          target_id: string;
          action: string;
          diff_text: string;
          epoch_ms: string;
          cursor_ts: string;
        }>;
      } =
        lastCreatedAt === null || lastId === null
          ? await pool.query(
              `
              SELECT
                id::text,
                actor_id::text,
                target_type,
                target_id,
                action,
                diff_payload::text AS diff_text,
                EXTRACT(EPOCH FROM created_at)::text AS epoch_ms,
                created_at::text AS cursor_ts
              FROM audit_logs
              ORDER BY created_at ASC, id ASC
              LIMIT $1;
            `,
              [BATCH_SIZE]
            )
          : await pool.query(
              `
              SELECT
                id::text,
                actor_id::text,
                target_type,
                target_id,
                action,
                diff_payload::text AS diff_text,
                EXTRACT(EPOCH FROM created_at)::text AS epoch_ms,
                created_at::text AS cursor_ts
              FROM audit_logs
              WHERE (created_at, id) > ($1::timestamptz, $2::uuid)
              ORDER BY created_at ASC, id ASC
              LIMIT $3;
            `,
              [lastCreatedAt, lastId, BATCH_SIZE]
            );

      if (batchRes.rows.length === 0) {
        break;
      }

      for (const row of batchRes.rows) {
        const recordHash = createHash('sha256')
          .update(
            `${previousHash}|${row.id}|${row.actor_id}|${row.target_type}|${row.target_id}|${row.action}|${row.epoch_ms}|${row.diff_text}`
          )
          .digest('hex');
        previousHash = recordHash;
        hasher.update(recordHash);
        processedCount++;
      }

      const lastRow = batchRes.rows[batchRes.rows.length - 1];
      lastCreatedAt = lastRow.cursor_ts;
      lastId = lastRow.id;

      hasMore = batchRes.rows.length === BATCH_SIZE;
    }

    const chainDigest =
      processedCount > 0
        ? hasher.digest('hex')
        : createHash('sha256').update(previousHash).digest('hex');

    return {
      verified_at: new Date().toISOString(),
      is_intact: anomalies.length === 0,
      database_principal: databasePrincipal,
      chain_sha256_digest: chainDigest,
      counts: {
        audit_logs: parseInt(cRow.audit_logs, 10),
        attempt_grade_history: parseInt(cRow.attempt_grade_history, 10),
        video_playback_audits: parseInt(cRow.video_playback_audits, 10),
        recording_cleanup_audits: parseInt(cRow.recording_cleanup_audits, 10),
      },
      latest_event_at: cRow.latest_event_at ? cRow.latest_event_at.toISOString() : null,
      triggers_verified: triggersVerified,
      privilege_checks: privilegeChecks,
      anomalies,
    };
  }
}

export const securityService = new SecurityService();
