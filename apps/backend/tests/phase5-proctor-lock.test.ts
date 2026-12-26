import crypto from 'node:crypto';
import { describe, it, expect, afterAll } from 'vitest';
import request from 'supertest';
import { ExamAttemptStatus, Role, TelemetryEventType } from '@safe-exam/shared';
import { createApp } from '../src/app.js';
import { pool, migrationPool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';

describe('Phase 5A Supervisor Unlock Code, Violation Lock, Cancellation & Activity Report', () => {
  const app = createApp();
  const createdUserIds: string[] = [];

  afterAll(async () => {
    for (const userId of createdUserIds) {
      await migrationPool.query(
        `DELETE FROM attempt_events WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id = $1));`,
        [userId]
      );
      await migrationPool.query(
        `DELETE FROM exam_attempts WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id = $1);`,
        [userId]
      );
      await migrationPool.query(
        `DELETE FROM exam_assignments WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id = $1);`,
        [userId]
      );
      await migrationPool.query(`DELETE FROM exams WHERE instructor_id = $1;`, [userId]);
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

  async function createUser(prefix: string, role: Role) {
    const suffix = crypto.randomUUID().slice(0, 8);
    const email = `${prefix}-${suffix}@test.local`;
    const res = await migrationPool.query<{ id: string; token_version: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, 'dummy-hash', $2, 'Phase5', TRUE)
       RETURNING id, token_version;`,
      [email, prefix]
    );
    const id = res.rows[0].id;
    createdUserIds.push(id);
    if (role === Role.STUDENT) {
      await migrationPool.query(`SELECT assign_student_role($1);`, [id]);
    } else {
      await migrationPool.query(`SELECT assign_privileged_role($1, $2);`, [id, role]);
    }
    const token = authService.generateAccessToken({
      id,
      email,
      roles: [role],
      token_version: parseInt(res.rows[0].token_version, 10),
    });
    return { id, email, token };
  }

  it('hashes unlock code with Argon2id, supports lock/code-unlock/remote-unlock/cancel, guards RBAC, and exports formula-safe activity report CSV', async () => {
    const instructor = await createUser('p5-inst', Role.INSTRUCTOR);
    const otherInstructor = await createUser('p5-inst2', Role.INSTRUCTOR);
    const student = await createUser('p5-stud', Role.STUDENT);
    await migrationPool.query(`UPDATE users SET first_name = '=SUM(1+1)' WHERE id = $1;`, [
      student.id,
    ]);

    const start = new Date(Date.now() - 5 * 60 * 1000).toISOString();
    const end = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();
    const unlockCode = 'PROCTOR-7742';

    const examRes = await request(app)
      .post('/api/v1/exams')
      .set('Authorization', `Bearer ${instructor.token}`)
      .send({
        title: 'Phase 5 Lockable Exam',
        duration_minutes: 60,
        start_window: start,
        end_window: end,
        require_recording: false,
        require_face_detection: true,
        lock_on_violation: true,
        supervisor_unlock_code: unlockCode,
      });

    expect(examRes.status).toBe(201);
    const examId = examRes.body.id as string;
    expect(examRes.body.lock_on_violation).toBe(true);
    expect(examRes.body.has_unlock_code).toBe(true);
    expect(JSON.stringify(examRes.body)).not.toContain(unlockCode);
    expect(examRes.body.supervisor_unlock_code_hash).toBeUndefined();

    // Verify stored hash is Argon2id in PostgreSQL
    const dbHash = await migrationPool.query<{ supervisor_unlock_code_hash: string }>(
      `SELECT supervisor_unlock_code_hash FROM exams WHERE id = $1;`,
      [examId]
    );
    expect(dbHash.rows[0].supervisor_unlock_code_hash).toMatch(/^\$argon2id\$/);

    // GET exam must also never leak plaintext or hash
    const getExamRes = await request(app)
      .get(`/api/v1/exams/${examId}`)
      .set('Authorization', `Bearer ${instructor.token}`);
    expect(getExamRes.status).toBe(200);
    expect(getExamRes.body.has_unlock_code).toBe(true);
    expect(JSON.stringify(getExamRes.body)).not.toContain(unlockCode);
    expect(JSON.stringify(getExamRes.body)).not.toContain('$argon2id$');

    await migrationPool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2);`,
      [examId, student.id]
    );
    await migrationPool.query(`UPDATE exams SET is_published = TRUE WHERE id = $1;`, [examId]);

    const qRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
       VALUES ($1, 1, 'Explain RBAC.', 'WRITTEN_RESPONSE', 5)
       RETURNING id;`,
      [examId]
    );
    const questionId = qRes.rows[0].id;

    const attRes = await pool.query<{ id: string }>(
      `INSERT INTO exam_attempts (
         exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
       )
       VALUES ($1, $2, 1, 'IN_PROGRESS', NOW() - INTERVAL '1 minute', NOW() + INTERVAL '59 minutes', '127.0.0.1'::inet, 'vitest')
       RETURNING id;`,
      [examId, student.id]
    );
    const attemptId = attRes.rows[0].id;

    // Ingest telemetry including a formula-injection payload string in reason
    await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({
        events: [
          {
            client_event_id: crypto.randomUUID(),
            seq_num: 1,
            event_type: TelemetryEventType.PHONE_DETECTED,
            metadata: { reason: '=SUM(1+1) phone detected' },
          },
          {
            client_event_id: crypto.randomUUID(),
            seq_num: 2,
            event_type: TelemetryEventType.FULLSCREEN_EXIT,
            metadata: { reason: 'exited fullscreen' },
          },
          {
            client_event_id: crypto.randomUUID(),
            seq_num: 3,
            event_type: TelemetryEventType.TAB_HIDDEN,
            metadata: { away_interval_ms: 12000 },
          },
        ],
      });

    // Lock attempt on violation
    const lockRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/lock-violation`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({ violation_type: 'PHONE_DETECTED', reason: 'Phone detected on camera' });
    expect(lockRes.status).toBe(200);
    expect(lockRes.body.data.status).toBe(ExamAttemptStatus.LOCKED_PROCTOR_REVIEW);
    expect(lockRes.body.data.violation_count).toBe(1);

    // Locked attempt blocks autosave & submit with 409
    const lockedSave = await request(app)
      .put(`/api/v1/attempts/${attemptId}/answers/${questionId}`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({ selected_options: [], text_answer: 'blocked', expected_version: 0 });
    expect(lockedSave.status).toBe(409);

    const lockedSubmit = await request(app)
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({});
    expect(lockedSubmit.status).toBe(409);

    // Wrong unlock code -> 403
    const wrongCode = await request(app)
      .post(`/api/v1/attempts/${attemptId}/unlock-proctor`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({ unlock_code: 'WRONG-9999' });
    expect(wrongCode.status).toBe(403);
    expect(wrongCode.body.error.code).toBe('INVALID_UNLOCK_CODE');

    // Correct unlock code -> 200 restores IN_PROGRESS
    const rightCode = await request(app)
      .post(`/api/v1/attempts/${attemptId}/unlock-proctor`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({ unlock_code: unlockCode });
    expect(rightCode.status).toBe(200);
    expect(rightCode.body.data.status).toBe(ExamAttemptStatus.IN_PROGRESS);
    expect(rightCode.body.data.remaining_seconds).toBeGreaterThan(0);

    // Lock again -> test cross-instructor denial & remote supervisor unlock
    const lock2 = await request(app)
      .post(`/api/v1/attempts/${attemptId}/lock-violation`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({ violation_type: 'FULLSCREEN_EXIT', reason: 'Repeated fullscreen exit' });
    expect(lock2.status).toBe(200);
    expect(lock2.body.data.violation_count).toBe(2);

    const crossUnlock = await request(app)
      .post(`/api/v1/instructor/attempts/${attemptId}/proctor-unlock`)
      .set('Authorization', `Bearer ${otherInstructor.token}`);
    expect(crossUnlock.status).toBe(403);

    const crossCancel = await request(app)
      .post(`/api/v1/instructor/attempts/${attemptId}/cancel`)
      .set('Authorization', `Bearer ${otherInstructor.token}`)
      .send({ reason: 'Unauthorized attempt to cancel' });
    expect(crossCancel.status).toBe(403);

    const remoteUnlock = await request(app)
      .post(`/api/v1/instructor/attempts/${attemptId}/proctor-unlock`)
      .set('Authorization', `Bearer ${instructor.token}`);
    expect(remoteUnlock.status).toBe(200);
    expect(remoteUnlock.body.data.status).toBe(ExamAttemptStatus.IN_PROGRESS);

    // Cancel attempt with mandatory reason -> blocks autosave & submit (409)
    const cancelRes = await request(app)
      .post(`/api/v1/instructor/attempts/${attemptId}/cancel`)
      .set('Authorization', `Bearer ${instructor.token}`)
      .send({ reason: 'Confirmed repeated policy violation during live monitoring' });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.body.data.status).toBe(ExamAttemptStatus.CANCELLED_BY_PROCTOR);

    const cancelSave = await request(app)
      .put(`/api/v1/attempts/${attemptId}/answers/${questionId}`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({ selected_options: [], text_answer: 'after cancel', expected_version: 0 });
    expect(cancelSave.status).toBe(409);

    const cancelSubmit = await request(app)
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${student.token}`)
      .send({});
    expect(cancelSubmit.status).toBe(409);

    // Full activity report JSON & formula-safe CSV
    const reportRes = await request(app)
      .get(`/api/v1/instructor/attempts/${attemptId}/activity-report`)
      .set('Authorization', `Bearer ${instructor.token}`);
    expect(reportRes.status).toBe(200);
    expect(reportRes.body.data.status).toBe(ExamAttemptStatus.CANCELLED_BY_PROCTOR);
    expect(reportRes.body.data.violation_count).toBe(2);
    expect(reportRes.body.data.counts.phone_detected).toBe(1);
    expect(reportRes.body.data.counts.fullscreen_exits).toBe(1);
    expect(reportRes.body.data.counts.tab_switches).toBe(1);
    expect(reportRes.body.data.counts.total_away_seconds).toBe(12);
    expect(reportRes.body.data.timeline.length).toBeGreaterThanOrEqual(3);

    const csvRes = await request(app)
      .get(`/api/v1/instructor/attempts/${attemptId}/activity-report.csv`)
      .set('Authorization', `Bearer ${instructor.token}`);
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.headers['cache-control']).toBe('no-store');
    expect(csvRes.headers['x-content-type-options']).toBe('nosniff');
    expect(csvRes.text).toContain('attempt_id,student_name,student_email');
    expect(csvRes.text).toContain("'=SUM(1+1) Phase5");
    expect(csvRes.text).toContain('PHONE_DETECTED (=SUM(1+1) phone detected)');
  });
});
