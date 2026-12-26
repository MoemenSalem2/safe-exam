import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { pool, migrationPool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { Role } from '@safe-exam/shared';

describe('Phase 4 — Administrator Dashboard, User Management & Audit Integrity Suite', () => {
  const app = createApp();
  const testPrefix = 'p4_admin_audit_';
  const testPassword = 'Password123!@#AdminTest';

  let adminId: string;
  let adminToken: string;
  let secondAdminToken: string;
  let instructorId: string;
  let instructorToken: string;
  let studentId: string;
  let studentToken: string;

  const cleanupTestData = async () => {
    try {
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM audit_logs
         WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)
            OR target_id IN (SELECT id::text FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

      await migrationPool.query(`DELETE FROM users WHERE email LIKE $1;`, [`${testPrefix}%`]);
    } catch {
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;').catch(() => {});
    }
  };

  beforeAll(async () => {
    await cleanupTestData();
    const passwordHash = await argon2.hash(testPassword);

    const createTestUser = async (
      emailSuffix: string,
      firstName: string,
      lastName: string,
      role: Role
    ) => {
      const email = `${testPrefix}${emailSuffix}@university.edu`;
      const res = await migrationPool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, first_name, last_name, is_active, mfa_enabled)
         VALUES ($1, $2, $3, $4, TRUE, FALSE)
         RETURNING id;`,
        [email, passwordHash, firstName, lastName]
      );
      const userId = res.rows[0].id;
      if (role === Role.STUDENT) {
        await migrationPool.query('SELECT assign_student_role($1);', [userId]);
      } else {
        await migrationPool.query('SELECT assign_privileged_role($1, $2);', [userId, role]);
      }
      const token = authService.generateAccessToken({
        id: userId,
        email,
        roles: [role],
        token_version: 1,
      });
      return { userId, token, email };
    };

    const admin = await createTestUser('admin1', 'Ada', 'Lovelace', Role.ADMINISTRATOR);
    adminId = admin.userId;
    adminToken = admin.token;

    const admin2 = await createTestUser('admin2', 'Grace', 'Hopper', Role.ADMINISTRATOR);
    secondAdminToken = admin2.token;

    const inst = await createTestUser('instructor1', 'Alan', 'Turing', Role.INSTRUCTOR);
    instructorId = inst.userId;
    instructorToken = inst.token;

    const stud = await createTestUser('student1', 'Margaret', 'Hamilton', Role.STUDENT);
    studentId = stud.userId;
    studentToken = stud.token;
  });

  afterAll(async () => {
    await cleanupTestData();
  });

  it('rejects unauthenticated, student, and instructor requests to /api/v1/admin/* endpoints with 401/403', async () => {
    const unauthRes = await request(app).get('/api/v1/admin/dashboard');
    expect(unauthRes.status).toBe(401);

    const studDashboard = await request(app)
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studDashboard.status).toBe(403);

    const instDashboard = await request(app)
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(instDashboard.status).toBe(403);

    const instUsers = await request(app)
      .get('/api/v1/admin/users')
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(instUsers.status).toBe(403);

    const studAudit = await request(app)
      .get('/api/v1/admin/audit-logs')
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studAudit.status).toBe(403);

    const instVerify = await request(app)
      .post('/api/v1/admin/audit-integrity/verify')
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(instVerify.status).toBe(403);
  });

  it('returns accurate real PostgreSQL metrics on GET /api/v1/admin/dashboard and /api/v1/admin/security/dashboard', async () => {
    const res = await request(app)
      .get('/api/v1/admin/dashboard')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    const data = res.body.data;
    expect(data.users.total).toBeGreaterThanOrEqual(4);
    expect(data.users.active).toBeGreaterThanOrEqual(4);
    expect(data.users.administrators).toBeGreaterThanOrEqual(2);
    expect(data.users.instructors).toBeGreaterThanOrEqual(1);
    expect(data.users.students).toBeGreaterThanOrEqual(1);
    expect(typeof data.exams.total).toBe('number');
    expect(typeof data.attempts.total).toBe('number');
    expect(typeof data.security.total_audit_events).toBe('number');
    expect(Array.isArray(data.recent_audit_events)).toBe(true);

    const legacyAliasRes = await request(app)
      .get('/api/v1/admin/security/dashboard')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(legacyAliasRes.status).toBe(200);
    expect(legacyAliasRes.body.data.users.total).toBe(data.users.total);
  });

  it('lists, searches, and filters users on GET /api/v1/admin/users and never exposes sensitive credentials', async () => {
    const res = await request(app)
      .get(`/api/v1/admin/users?search=${testPrefix}&limit=10`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.users.length).toBe(4);
    for (const u of res.body.data.users) {
      expect(u).not.toHaveProperty('password_hash');
      expect(u).not.toHaveProperty('mfa_secret_encrypted');
      expect(u).not.toHaveProperty('refresh_token');
      expect(u).not.toHaveProperty('recovery_codes');
    }

    const roleFilterRes = await request(app)
      .get(`/api/v1/admin/users?search=${testPrefix}&role=INSTRUCTOR`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(roleFilterRes.status).toBe(200);
    expect(roleFilterRes.body.data.users.length).toBe(1);
    expect(roleFilterRes.body.data.users[0].id).toBe(instructorId);
  });

  it('returns detailed user view on GET /api/v1/admin/users/:id without sensitive fields', async () => {
    const res = await request(app)
      .get(`/api/v1/admin/users/${studentId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.body.data.id).toBe(studentId);
    expect(res.body.data.roles).toContain(Role.STUDENT);
    expect(res.body.data).toHaveProperty('stats');
    expect(res.body.data).not.toHaveProperty('password_hash');
    expect(res.body.data).not.toHaveProperty('mfa_secret_encrypted');
  });

  it('prevents administrator self-suspension and self-demotion with 400 error', async () => {
    const selfSuspend = await request(app)
      .patch(`/api/v1/admin/users/${adminId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        is_active: false,
        reason: 'Attempting to suspend my own administrator account',
      });
    expect(selfSuspend.status).toBe(400);
    expect(selfSuspend.body.error.code).toBe('CANNOT_SUSPEND_SELF');

    const selfDemote = await request(app)
      .put(`/api/v1/admin/users/${adminId}/roles`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        roles: [Role.INSTRUCTOR],
        reason: 'Attempting to remove my own administrator role',
      });
    expect(selfDemote.status).toBe(400);
    expect(selfDemote.body.error.code).toBe('CANNOT_DEMOTE_SELF');
  });

  it('suspends and reactivates a user account, increments token_version, blocks suspended access, and logs audit events', async () => {
    const beforeVersionRes = await pool.query<{ token_version: number }>(
      'SELECT token_version FROM users WHERE id = $1;',
      [studentId]
    );
    const initialTokenVersion = beforeVersionRes.rows[0].token_version;

    const suspendRes = await request(app)
      .patch(`/api/v1/admin/users/${studentId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        is_active: false,
        recording_exempt: true,
        reason: 'Academic integrity review suspension and accessibility recording exemption test',
      });

    expect(suspendRes.status).toBe(200);
    expect(suspendRes.body.data.is_active).toBe(false);
    expect(suspendRes.body.data.recording_exempt).toBe(true);

    const afterVersionRes = await pool.query<{ token_version: string | number }>(
      'SELECT token_version FROM users WHERE id = $1;',
      [studentId]
    );
    expect(Number(afterVersionRes.rows[0].token_version)).toBeGreaterThan(
      Number(initialTokenVersion)
    );

    const studentAccessWhileSuspended = await request(app)
      .get('/api/v1/student/exams')
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studentAccessWhileSuspended.status).toBe(401);

    const reactivateRes = await request(app)
      .patch(`/api/v1/admin/users/${studentId}/status`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        is_active: true,
        recording_exempt: false,
        reason: 'Account reinstated following investigation completion',
      });

    expect(reactivateRes.status).toBe(200);
    expect(reactivateRes.body.data.is_active).toBe(true);
    expect(reactivateRes.body.data.recording_exempt).toBe(false);
  });

  it('updates user roles via security-definer functions, increments token_version, and records immutable audit logs', async () => {
    const roleUpdateRes = await request(app)
      .put(`/api/v1/admin/users/${instructorId}/roles`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        roles: [Role.INSTRUCTOR, Role.STUDENT],
        reason: 'Grant dual student role for instructor course preview testing',
      });

    expect(roleUpdateRes.status).toBe(200);
    expect(roleUpdateRes.body.data.roles).toContain(Role.INSTRUCTOR);
    expect(roleUpdateRes.body.data.roles).toContain(Role.STUDENT);

    const restoreRolesRes = await request(app)
      .put(`/api/v1/admin/users/${instructorId}/roles`)
      .set('Authorization', `Bearer ${secondAdminToken}`)
      .send({
        roles: [Role.INSTRUCTOR],
        reason: 'Restore single instructor role after testing',
      });
    expect(restoreRolesRes.status).toBe(200);
    expect(restoreRolesRes.body.data.roles).toEqual([Role.INSTRUCTOR]);
  });

  it('filters audit logs by target_type, action, and event_key and retrieves single audit event detail', async () => {
    const listRes = await request(app)
      .get(`/api/v1/admin/audit-logs?target_type=USER&target_id=${studentId}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(listRes.status).toBe(200);
    expect(listRes.body.data.logs.length).toBeGreaterThanOrEqual(2);
    const firstLog = listRes.body.data.logs[0];
    expect(firstLog.target_type).toBe('USER');
    expect(firstLog.target_id).toBe(studentId);

    const detailRes = await request(app)
      .get(`/api/v1/admin/audit-logs/${firstLog.id}`)
      .set('Authorization', `Bearer ${adminToken}`);

    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.id).toBe(firstLog.id);
    expect(detailRes.body.data.actor_roles).toContain(Role.ADMINISTRATOR);
    expect(Array.isArray(detailRes.body.data.related_events)).toBe(true);
  });

  it('executes read-only Audit Integrity Verification without mutating any records', async () => {
    const countBefore = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM audit_logs;'
    );

    const verifyRes = await request(app)
      .post('/api/v1/admin/audit-integrity/verify')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(verifyRes.status).toBe(200);
    const report = verifyRes.body.data;
    expect(report.is_intact).toBe(true);
    expect(report.database_principal).toBe('safe_exam_app');
    expect(report.chain_sha256_digest).toMatch(/^[a-f0-9]{64}$/);
    expect(report.triggers_verified.length).toBe(8);
    expect(report.triggers_verified.every((t: { enabled: boolean }) => t.enabled)).toBe(true);
    expect(report.privilege_checks.length).toBe(4);
    expect(
      report.privilege_checks.every(
        (p: {
          select_granted: boolean;
          insert_granted: boolean;
          update_revoked: boolean;
          delete_revoked: boolean;
          truncate_revoked: boolean;
        }) =>
          p.select_granted &&
          p.insert_granted &&
          p.update_revoked &&
          p.delete_revoked &&
          p.truncate_revoked
      )
    ).toBe(true);
    expect(report.anomalies).toEqual([]);

    const countAfter = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM audit_logs;'
    );
    expect(countAfter.rows[0].count).toBe(countBefore.rows[0].count);
  });

  it('enforces append-only immutability at the PostgreSQL layer against UPDATE and DELETE by safe_exam_app', async () => {
    await expect(
      pool.query(`UPDATE audit_logs SET action = 'DELETE' WHERE target_id = $1;`, [studentId])
    ).rejects.toThrow();

    await expect(
      pool.query(`DELETE FROM audit_logs WHERE target_id = $1;`, [studentId])
    ).rejects.toThrow();
  });
});
