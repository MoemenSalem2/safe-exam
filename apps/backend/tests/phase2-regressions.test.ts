import crypto from 'node:crypto';
import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool, migrationPool } from '../src/config/database.js';
import { redactRequestUrl } from '../src/middleware/requestLogger.js';
import { mediaService } from '../src/modules/media/media.service.js';
import { attemptService } from '../src/modules/attempt/attempt.service.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { securityService } from '../src/modules/security/security.service.js';
import { Role } from '@safe-exam/shared';

describe('Phase 2 Backend Regression Tests', () => {
  const app = createApp();
  const createdUserIds: string[] = [];
  const createdExamIds: string[] = [];

  afterAll(async () => {
    for (const examId of createdExamIds) {
      await migrationPool.query(`DELETE FROM exam_recordings WHERE exam_id = $1;`, [examId]);
      await migrationPool.query(`DELETE FROM exam_attempts WHERE exam_id = $1;`, [examId]);
      await migrationPool.query(`DELETE FROM exam_assignments WHERE exam_id = $1;`, [examId]);
      await migrationPool.query(`DELETE FROM exams WHERE id = $1;`, [examId]);
    }
    for (const userId of createdUserIds) {
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      try {
        await migrationPool.query(`DELETE FROM audit_logs WHERE actor_id = $1 OR target_id = $2;`, [
          userId,
          userId,
        ]);
      } finally {
        await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');
      }
      await migrationPool.query(`DELETE FROM user_roles WHERE user_id = $1;`, [userId]);
      await migrationPool.query(`DELETE FROM users WHERE id = $1;`, [userId]);
    }
  });

  it('A1: redactRequestUrl redacts sensitive query tokens and strips non-sensitive query strings', () => {
    expect(redactRequestUrl('/api/v1/recordings/abc/stream?token=supersecret&foo=bar')).toBe(
      '/api/v1/recordings/abc/stream?token=%5BREDACTED%5D&foo=bar'
    );
    expect(redactRequestUrl('/api/v1/exams?page=2&search=math')).toBe('/api/v1/exams');
    expect(redactRequestUrl('/api/v1/health')).toBe('/api/v1/health');
  });

  it('A5: GET /api/v1/health reports both database and redis status as connected', async () => {
    const res = await request(app).get('/api/v1/health');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(res.body.services).toEqual({
      database: 'connected',
      redis: 'connected',
    });
  });

  it('A7: mediaService.uploadChunk rejects chunk_index exceeding INT4 max with 400', async () => {
    await expect(
      mediaService.uploadChunk(
        crypto.randomUUID(),
        crypto.randomUUID(),
        2_147_483_648,
        Buffer.from([1, 2, 3])
      )
    ).rejects.toMatchObject({
      statusCode: 400,
      code: 'INVALID_CHUNK_INDEX',
    });
  });

  it('A8: purgeRecording rejects non-string or oversized reason payload with 400', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const adminRes = await migrationPool.query<{ id: string; token_version: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'dummy-hash-for-unit-test', 'Admin', 'Regress', TRUE)
       RETURNING id, token_version;`,
      [`admin-p2-${suffix}@test.local`]
    );
    const adminId = adminRes.rows[0].id;
    const tokenVersion = parseInt(adminRes.rows[0].token_version, 10);
    createdUserIds.push(adminId);
    await migrationPool.query(`SELECT assign_privileged_role($1, 'ADMINISTRATOR');`, [adminId]);

    const token = authService.generateAccessToken({
      id: adminId,
      email: `admin-p2-${suffix}@test.local`,
      roles: [Role.ADMINISTRATOR],
      token_version: tokenVersion,
    });

    const res = await request(app)
      .post(`/api/v1/admin/recordings/${crypto.randomUUID()}/purge`)
      .set('Authorization', `Bearer ${token}`)
      .send({ reason: 'x'.repeat(1001) });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');

    const meRes = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${token}`);
    expect(meRes.headers['cache-control']).toBe('no-store');
  });

  it('A7: stopRecordingSession rejects terminal DELETED recording with 409', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const instructorRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'dummy-hash-for-unit-test', 'Inst', 'Regress', TRUE)
       RETURNING id;`,
      [`inst-p2-${suffix}@test.local`]
    );
    const studentRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'dummy-hash-for-unit-test', 'Stud', 'Regress', TRUE)
       RETURNING id;`,
      [`stud-p2-${suffix}@test.local`]
    );
    const instructorId = instructorRes.rows[0].id;
    const studentId = studentRes.rows[0].id;
    createdUserIds.push(instructorId, studentId);
    await migrationPool.query(`SELECT assign_privileged_role($1, 'INSTRUCTOR');`, [instructorId]);
    await migrationPool.query(`SELECT assign_student_role($1);`, [studentId]);

    const examRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO exams (
         instructor_id, title, duration_minutes, passing_score, max_attempts,
         start_window, end_window, is_published, require_recording
       )
       VALUES ($1, $2, 60, 50, 1, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '2 hours', TRUE, FALSE)
       RETURNING id;`,
      [instructorId, `Phase2 Regression Exam ${suffix}`]
    );
    const examId = examRes.rows[0].id;
    createdExamIds.push(examId);

    await migrationPool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2);`,
      [examId, studentId]
    );

    const attemptRes = await pool.query<{ id: string }>(
      `INSERT INTO exam_attempts (
         exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
       )
       VALUES ($1, $2, 1, 'PAUSED_TECHNICAL_INCIDENT', NOW() - INTERVAL '5 minutes', NOW() + INTERVAL '55 minutes', '127.0.0.1'::inet, 'vitest')
       RETURNING id;`,
      [examId, studentId]
    );
    const attemptId = attemptRes.rows[0].id;

    // A7: Paused attempt must stay visible as active on student dashboard
    const exams = await attemptService.listStudentExams(studentId);
    const row = exams.find(e => e.id === examId);
    expect(row).toBeDefined();
    expect(row?.active_attempt_id).toBe(attemptId);
    expect(row?.active_attempt_status).toBe('PAUSED_TECHNICAL_INCIDENT');
    expect(row?.student_status).toBe('IN_PROGRESS');

    const recordingId = crypto.randomUUID();
    await migrationPool.query(
      `INSERT INTO exam_recordings (
         id, attempt_id, student_id, exam_id, storage_backend, storage_path,
         recording_status, validation_tier, is_playable, lease_expires_at,
         has_audio, has_video, mime_type, retention_expiration
       )
       VALUES (
         $1, $2, $3, $4, 'LOCAL_DISK', 'PURGED_PER_RETENTION_POLICY',
         'DELETED', 'AVAILABLE', FALSE, NOW() + INTERVAL '10 minutes',
         FALSE, TRUE, 'video/webm', NOW() + INTERVAL '90 days'
       );`,
      [recordingId, attemptId, studentId, examId]
    );

    await expect(
      mediaService.stopRecordingSession(studentId, recordingId, {
        total_chunks_expected: 1,
        duration_seconds: 10,
      })
    ).rejects.toMatchObject({
      statusCode: 409,
      code: 'RECORDING_SESSION_CLOSED',
    });
  });

  it('A6: updateUserRoles demotes an active admin cleanly via EXISTS ... FOR UPDATE OF u without PG 0A000 error', async () => {
    const suffix = crypto.randomUUID().slice(0, 8);
    const admin1Res = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'dummy-hash-for-unit-test', 'Admin', 'One', TRUE)
       RETURNING id;`,
      [`admin1-p2-${suffix}@test.local`]
    );
    const admin2Res = await migrationPool.query<{ id: string; token_version: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'dummy-hash-for-unit-test', 'Admin', 'Two', TRUE)
       RETURNING id, token_version;`,
      [`admin2-p2-${suffix}@test.local`]
    );
    const admin1Id = admin1Res.rows[0].id;
    const admin2Id = admin2Res.rows[0].id;
    const initialTokenVersion = parseInt(admin2Res.rows[0].token_version, 10);
    createdUserIds.push(admin1Id, admin2Id);
    await migrationPool.query(`SELECT assign_privileged_role($1, 'ADMINISTRATOR');`, [admin1Id]);
    await migrationPool.query(`SELECT assign_privileged_role($1, 'ADMINISTRATOR');`, [admin2Id]);

    const updated = await securityService.updateUserRoles(
      admin1Id,
      admin2Id,
      {
        roles: [Role.INSTRUCTOR],
        reason: 'Regression test: verify FOR UPDATE OF u executes without DISTINCT error',
      },
      '127.0.0.1'
    );

    expect(updated.roles).toEqual([Role.INSTRUCTOR]);

    const afterVer = await pool.query<{ token_version: string }>(
      `SELECT token_version FROM users WHERE id = $1;`,
      [admin2Id]
    );
    expect(parseInt(afterVer.rows[0].token_version, 10)).toBeGreaterThan(initialTokenVersion);
  });
});
