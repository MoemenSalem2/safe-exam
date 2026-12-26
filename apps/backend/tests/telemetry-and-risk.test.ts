import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { randomUUID } from 'crypto';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import {
  CameraCoverage,
  CameraStatus,
  ExamAttemptStatus,
  INTEGRITY_RISK_DISCLAIMER,
  IntegrityDisposition,
  QuestionType,
  RiskBand,
  Role,
  TelemetryCompleteness,
  TelemetryEventType,
} from '@safe-exam/shared';

describe('Phase 3.7 — Behavioral Telemetry Ingestion, Watchdog & Risk Engine Integration Suite', () => {
  const app = createApp();
  const testPrefix = 'p37_tel_test_';
  const testPassword = 'Password123!@#TelTest';

  let instructorId: string;
  let instructorToken: string;
  let otherInstructorId: string;
  let otherInstructorToken: string;
  let studentId: string;
  let studentToken: string;
  let otherStudentId: string;
  let otherStudentToken: string;

  let examId: string;
  let shortQuestionId: string;
  let shortOptCorrectId: string;
  let longQuestionId: string;
  let longOptCorrectId: string;
  let foreignQuestionId: string;

  const cleanupTestData = async () => {
    try {
      await migrationPool.query('ALTER TABLE attempt_grade_history DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM attempt_grade_history WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query('ALTER TABLE attempt_grade_history ENABLE TRIGGER ALL;');

      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1)
          OR target_id IN (SELECT id::text FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1))
          OR target_id IN (SELECT id::text FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1));`,
        [`${testPrefix}%`]
      );
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

      await migrationPool.query(
        `DELETE FROM risk_assessment_factors WHERE assessment_id IN (
          SELECT ra.id FROM risk_assessments ra
          JOIN exam_attempts ea ON ea.id = ra.attempt_id
          WHERE ea.student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM risk_assessments WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM attempt_events WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM attempt_answers WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_assignments WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
          OR exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1));`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM answer_options WHERE question_id IN (
          SELECT q.id FROM questions q JOIN exams e ON e.id = q.exam_id
          WHERE e.instructor_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM questions WHERE exam_id IN (
          SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(`DELETE FROM users WHERE email LIKE $1;`, [`${testPrefix}%`]);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('Cleanup error:', err);
    }
  };

  const createTestUser = async (suffix: string, roles: Role[]) => {
    const email = `${testPrefix}${suffix}@safeexam.local`;
    const hash = await argon2.hash(testPassword);
    const res = await migrationPool.query<{ id: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
       VALUES ($1, $2, $3, $4, TRUE, 1) RETURNING id;`,
      [email, hash, suffix, 'TestUser']
    );
    const userId = res.rows[0].id;
    for (const r of roles) {
      if (r === Role.STUDENT) {
        await migrationPool.query('SELECT assign_student_role($1);', [userId]);
      } else {
        await migrationPool.query('SELECT assign_privileged_role($1, $2);', [userId, r]);
      }
    }
    const token = authService.generateAccessToken({
      id: userId,
      email,
      roles,
      token_version: 1,
    });
    return { userId, token };
  };

  beforeAll(async () => {
    await cleanupTestData();

    const inst = await createTestUser('instructor1', [Role.INSTRUCTOR]);
    instructorId = inst.userId;
    instructorToken = inst.token;

    const otherInst = await createTestUser('instructor2', [Role.INSTRUCTOR]);
    otherInstructorId = otherInst.userId;
    otherInstructorToken = otherInst.token;

    const stud1 = await createTestUser('student1', [Role.STUDENT]);
    studentId = stud1.userId;
    studentToken = stud1.token;

    const stud2 = await createTestUser('student2', [Role.STUDENT]);
    otherStudentId = stud2.userId;
    otherStudentToken = stud2.token;

    // Create published exam with >= 10 attempts allowed for unit/integration scenarios
    const now = new Date();
    const startWin = new Date(now.getTime() - 60_000).toISOString();
    const endWin = new Date(now.getTime() + 3_600_000).toISOString();

    const examRes = await pool.query<{ id: string }>(
      `INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES ($1, 'P37 Behavioral Monitoring Exam', 'Telemetry integration test exam', 60, 50, 10, $2, $3, false)
      RETURNING id;`,
      [instructorId, startWin, endWin]
    );
    examId = examRes.rows[0].id;

    // Short MCQ question
    const q1Res = await pool.query<{ id: string }>(
      `INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
       VALUES ($1, 1, 'What is 2 + 2?', $2, 5.00) RETURNING id;`,
      [examId, QuestionType.SINGLE_CHOICE]
    );
    shortQuestionId = q1Res.rows[0].id;
    const opt1Res = await pool.query<{ id: string }>(
      `INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
       VALUES ($1, 1, '4', true) RETURNING id;`,
      [shortQuestionId]
    );
    shortOptCorrectId = opt1Res.rows[0].id;
    await pool.query(
      `INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
       VALUES ($1, 2, '5', false);`,
      [shortQuestionId]
    );

    // Long prompt (>=55 words) for rapid-answer detection
    const longPrompt = Array.from({ length: 58 }, (_, idx) => `word${idx}`).join(' ');
    const q2Res = await pool.query<{ id: string }>(
      `INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
       VALUES ($1, 2, $2, $3, 5.00) RETURNING id;`,
      [examId, longPrompt, QuestionType.SINGLE_CHOICE]
    );
    longQuestionId = q2Res.rows[0].id;
    const opt2Res = await pool.query<{ id: string }>(
      `INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
       VALUES ($1, 1, 'Correct long choice', true) RETURNING id;`,
      [longQuestionId]
    );
    longOptCorrectId = opt2Res.rows[0].id;

    // Second exam owned by otherInstructor to generate a foreign question_id
    const foreignExamRes = await pool.query<{ id: string }>(
      `INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES ($1, 'Foreign Exam', 'For foreign question validation', 30, 50, 1, $2, $3, false)
      RETURNING id;`,
      [otherInstructorId, startWin, endWin]
    );
    const fqRes = await pool.query<{ id: string }>(
      `INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
       VALUES ($1, 1, 'Foreign question?', $2, 5.00) RETURNING id;`,
      [foreignExamRes.rows[0].id, QuestionType.SINGLE_CHOICE]
    );
    foreignQuestionId = fqRes.rows[0].id;

    // Publish primary exam & assign both students
    await pool.query(`UPDATE exams SET is_published = true WHERE id = $1;`, [examId]);
    await pool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2), ($1, $3);`,
      [examId, studentId, otherStudentId]
    );
  });

  afterAll(async () => {
    await cleanupTestData();
    await closeDatabasePool();
  });

  it('1. Ingests valid batches, enforces idempotent deduplication, rejects zero-payload violations & foreign references', async () => {
    const startRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: examId });
    expect(startRes.status).toBe(201);
    const attemptId = startRes.body.data.id;

    // Raw text payload on clipboard event MUST be rejected cleanly
    const badClipboardRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        events: [
          {
            client_event_id: randomUUID(),
            seq_num: 0,
            event_type: TelemetryEventType.CLIPBOARD_COPY,
            metadata: { target_element: 'stem', copied_text: 'LEAKED_TEXT' },
          },
        ],
      });
    expect(badClipboardRes.status).toBe(400);

    // Foreign question_id MUST be rejected
    const badQuestionRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        events: [
          {
            client_event_id: randomUUID(),
            seq_num: 0,
            event_type: TelemetryEventType.WINDOW_BLUR,
            question_id: foreignQuestionId,
          },
        ],
      });
    expect(badQuestionRes.status).toBe(400);
    expect(badQuestionRes.body.error.code).toBe('INVALID_QUESTION_REFERENCE');

    // Non-owner student MUST receive 403 FORBIDDEN
    const wrongStudentRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${otherStudentToken}`)
      .send({
        events: [
          {
            client_event_id: randomUUID(),
            seq_num: 0,
            event_type: TelemetryEventType.WINDOW_BLUR,
          },
        ],
      });
    expect(wrongStudentRes.status).toBe(403);

    // Instructor MUST receive 403 FORBIDDEN on student telemetry endpoints
    const instructorIngestRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        events: [
          {
            client_event_id: randomUUID(),
            seq_num: 0,
            event_type: TelemetryEventType.WINDOW_BLUR,
          },
        ],
      });
    expect(instructorIngestRes.status).toBe(403);

    // Valid batch ingestion & idempotent deduplication
    const eventId1 = randomUUID();
    const eventId2 = randomUUID();
    const batchPayload = {
      events: [
        {
          client_event_id: eventId1,
          seq_num: 1,
          event_type: TelemetryEventType.CLIPBOARD_COPY,
          question_id: shortQuestionId,
          client_timestamp: new Date(Date.now() - 3000).toISOString(),
          metadata: { target_element: 'stem' },
        },
        {
          client_event_id: eventId2,
          seq_num: 2,
          event_type: TelemetryEventType.KEYBOARD_SHORTCUT,
          question_id: shortQuestionId,
          client_timestamp: new Date(Date.now() - 2500).toISOString(),
          metadata: { shortcut: 'Ctrl+C' },
        },
      ],
    };

    const firstIngest = await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send(batchPayload);
    expect(firstIngest.status).toBe(202);
    expect(firstIngest.body.data.accepted).toBe(2);
    expect(firstIngest.body.data.deduplicated).toBe(0);

    const replayIngest = await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send(batchPayload);
    expect(replayIngest.status).toBe(202);
    expect(replayIngest.body.data.accepted).toBe(0);
    expect(replayIngest.body.data.deduplicated).toBe(2);

    // Heartbeat endpoint returns remaining_seconds and logs HEARTBEAT
    const hbRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/heartbeat`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({});
    expect(hbRes.status).toBe(200);
    expect(hbRes.body.data.status).toBe(ExamAttemptStatus.IN_PROGRESS);
    expect(typeof hbRes.body.data.remaining_seconds).toBe('number');

    // Submit and verify concluded attempts reject subsequent telemetry with 409 ATTEMPT_CONCLUDED
    const submitRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({});
    expect(submitRes.status).toBe(200);

    const postSubmitRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        events: [
          {
            client_event_id: randomUUID(),
            seq_num: 9,
            event_type: TelemetryEventType.WINDOW_BLUR,
          },
        ],
      });
    expect(postSubmitRes.status).toBe(409);
    expect(postSubmitRes.body.error.code).toBe('ATTEMPT_CONCLUDED');
  });

  it('2. Server Watchdog synthesizes non-punitive TELEMETRY_STREAM_GAP (>45s silence) on answer autosave', async () => {
    const startRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: examId });
    expect(startRes.status).toBe(201);
    const attemptId = startRes.body.data.id;

    // Backdate started_at by 60 seconds with zero heartbeats to simulate silent telemetry gap
    await migrationPool.query(
      `UPDATE exam_attempts SET started_at = NOW() - INTERVAL '60 seconds' WHERE id = $1;`,
      [attemptId]
    );

    const saveRes = await request(app)
      .put(`/api/v1/attempts/${attemptId}/answers/${shortQuestionId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ selected_options: [shortOptCorrectId] });
    expect(saveRes.status).toBe(200);

    await request(app)
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({});

    const invRes = await request(app)
      .get(`/api/v1/instructor/attempts/${attemptId}/investigation`)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(invRes.status).toBe(200);
    const inv = invRes.body.data;
    const gapEvents = inv.events.filter(
      (e: { event_type: string }) => e.event_type === TelemetryEventType.TELEMETRY_STREAM_GAP
    );
    expect(gapEvents.length).toBe(1);
    // Stream gap adds 0 penalty points!
    expect(inv.risk_assessment.common_risk_score).toBe(0);
    expect(inv.risk_assessment.common_risk_band).toBe(RiskBand.LOW);
    expect(inv.risk_assessment.evaluation_summary.stream_gap_count).toBe(1);
  });

  it('3. Risk Engine enforces interval union merging, <1s micro-blur 0.2x, <=10s copy-blur 1.5x, rapid answer, caps & decoupled camera', async () => {
    // 3a. Overlapping WINDOW_BLUR + TAB_HIDDEN (10s union) vs Single BLUR (10s)
    const aOverlapRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: examId });
    const aOverlapId = aOverlapRes.body.data.id;

    const aSingleRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${otherStudentToken}`)
      .send({ exam_id: examId });
    const aSingleId = aSingleRes.body.data.id;

    const t0 = Date.now() - 25_000;
    await request(app)
      .post(`/api/v1/attempts/${aOverlapId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        events: [
          {
            client_event_id: randomUUID(),
            seq_num: 1,
            event_type: TelemetryEventType.WINDOW_BLUR,
            client_timestamp: new Date(t0).toISOString(),
          },
          {
            client_event_id: randomUUID(),
            seq_num: 2,
            event_type: TelemetryEventType.TAB_HIDDEN,
            client_timestamp: new Date(t0 + 1000).toISOString(),
          },
          {
            client_event_id: randomUUID(),
            seq_num: 3,
            event_type: TelemetryEventType.WINDOW_FOCUS,
            client_timestamp: new Date(t0 + 9000).toISOString(),
          },
          {
            client_event_id: randomUUID(),
            seq_num: 4,
            event_type: TelemetryEventType.TAB_VISIBLE,
            client_timestamp: new Date(t0 + 10_000).toISOString(),
          },
        ],
      });

    await request(app)
      .post(`/api/v1/attempts/${aSingleId}/events`)
      .set('Authorization', `Bearer ${otherStudentToken}`)
      .send({
        events: [
          {
            client_event_id: randomUUID(),
            seq_num: 1,
            event_type: TelemetryEventType.WINDOW_BLUR,
            client_timestamp: new Date(t0).toISOString(),
          },
          {
            client_event_id: randomUUID(),
            seq_num: 2,
            event_type: TelemetryEventType.WINDOW_FOCUS,
            client_timestamp: new Date(t0 + 10_000).toISOString(),
          },
        ],
      });

    await request(app)
      .post(`/api/v1/attempts/${aOverlapId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({});
    await request(app)
      .post(`/api/v1/attempts/${aSingleId}/submit`)
      .set('Authorization', `Bearer ${otherStudentToken}`)
      .send({});

    const overlapInv = await request(app)
      .get(`/api/v1/instructor/attempts/${aOverlapId}/investigation`)
      .set('Authorization', `Bearer ${instructorToken}`);
    const singleInv = await request(app)
      .get(`/api/v1/instructor/attempts/${aSingleId}/investigation`)
      .set('Authorization', `Bearer ${instructorToken}`);

    expect(overlapInv.body.data.risk_assessment.tab_score).toBe(
      singleInv.body.data.risk_assessment.tab_score
    );
    expect(overlapInv.body.data.risk_assessment.evaluation_summary.away_interval_count).toBe(1);
    expect(overlapInv.body.data.risk_assessment.camera_status).toBe(CameraStatus.NOT_MONITORED);
    expect(overlapInv.body.data.risk_assessment.camera_coverage).toBe(CameraCoverage.UNAVAILABLE);
    expect(overlapInv.body.data.risk_assessment.camera_score).toBeNull();
    expect(overlapInv.body.data.risk_assessment.reference_composite_score).toBeNull();

    // 3b. Micro-blur (<1000ms = 0.80 pts) + Copy->Blur coupling (1.5x) + Rapid Answer + Caps
    const highRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: examId });
    const highId = highRes.body.data.id;

    // Answer long question with rapid dwell telemetry (<3000ms)
    await request(app)
      .put(`/api/v1/attempts/${highId}/answers/${longQuestionId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ selected_options: [longOptCorrectId] });

    const baseTs = Date.now() - 120_000;
    const highEvents = [
      // Micro blur (400ms)
      {
        client_event_id: randomUUID(),
        seq_num: 1,
        event_type: TelemetryEventType.WINDOW_BLUR,
        client_timestamp: new Date(baseTs).toISOString(),
      },
      {
        client_event_id: randomUUID(),
        seq_num: 2,
        event_type: TelemetryEventType.WINDOW_FOCUS,
        client_timestamp: new Date(baseTs + 400).toISOString(),
      },
      // Heartbeat carrying rapid dwell metadata on >=58-word question
      {
        client_event_id: randomUUID(),
        seq_num: 3,
        event_type: TelemetryEventType.HEARTBEAT,
        question_id: longQuestionId,
        client_timestamp: new Date(baseTs + 1500).toISOString(),
        metadata: { dwell_ms: 1200 },
      },
      // Repeat copy -> blur (5s later) -> focus (5s later) -> paste bursts across 8 cycles
      ...Array.from({ length: 8 }, (_, idx) => {
        const offset = baseTs + 10_000 + idx * 12_000;
        return [
          {
            client_event_id: randomUUID(),
            seq_num: 10 + idx * 4,
            event_type: TelemetryEventType.CLIPBOARD_COPY,
            question_id: shortQuestionId,
            client_timestamp: new Date(offset).toISOString(),
            metadata: { target_element: 'stem' as const },
          },
          {
            client_event_id: randomUUID(),
            seq_num: 11 + idx * 4,
            event_type: TelemetryEventType.WINDOW_BLUR,
            client_timestamp: new Date(offset + 2000).toISOString(),
          },
          {
            client_event_id: randomUUID(),
            seq_num: 12 + idx * 4,
            event_type: TelemetryEventType.WINDOW_FOCUS,
            client_timestamp: new Date(offset + 7000).toISOString(),
          },
          {
            client_event_id: randomUUID(),
            seq_num: 13 + idx * 4,
            event_type: TelemetryEventType.CLIPBOARD_PASTE,
            question_id: shortQuestionId,
            client_timestamp: new Date(offset + 8000).toISOString(),
            metadata: { target_element: 'input' as const },
          },
        ];
      }).flat(),
    ];

    await request(app)
      .post(`/api/v1/attempts/${highId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ events: highEvents });

    await request(app)
      .post(`/api/v1/attempts/${highId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({});

    const highInvRes = await request(app)
      .get(`/api/v1/instructor/attempts/${highId}/investigation`)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(highInvRes.status).toBe(200);
    const highRisk = highInvRes.body.data.risk_assessment;

    expect(highRisk.tab_score).toBeLessThanOrEqual(35);
    expect(highRisk.clipboard_score).toBeLessThanOrEqual(20);
    expect(highRisk.time_score).toBeLessThanOrEqual(15);
    expect(highRisk.time_score).toBeGreaterThan(0); // rapid answer flagged
    expect(highRisk.common_risk_score).toBeGreaterThanOrEqual(49);
    expect(highRisk.common_risk_score).toBeLessThanOrEqual(70);
    expect(highRisk.common_risk_band).toBe(RiskBand.HIGH);
    expect(highRisk.telemetry_completeness).toBe(TelemetryCompleteness.COMPLETE);
    expect(highRisk.evaluation_summary.copy_blur_correlated_count).toBeGreaterThanOrEqual(8);
    expect(highRisk.evaluation_summary.micro_blur_count).toBe(1);
    expect(highInvRes.body.data.disclaimer).toBe(INTEGRITY_RISK_DISCLAIMER);

    // 4. Instructor RBAC + Audited Human Review does not mutate academic score
    const beforeAttemptRes = await pool.query<{ total_score: string | null }>(
      `SELECT total_score FROM exam_attempts WHERE id = $1;`,
      [highId]
    );
    const originalScore = beforeAttemptRes.rows[0].total_score;

    // Cross-instructor access MUST fail 403
    const crossListRes = await request(app)
      .get(`/api/v1/instructor/exams/${examId}/attempts`)
      .set('Authorization', `Bearer ${otherInstructorToken}`);
    expect(crossListRes.status).toBe(403);

    const crossInvRes = await request(app)
      .get(`/api/v1/instructor/attempts/${highId}/investigation`)
      .set('Authorization', `Bearer ${otherInstructorToken}`);
    expect(crossInvRes.status).toBe(403);

    // Student MUST fail 403 on instructor review routes
    const studentReviewRes = await request(app)
      .get(`/api/v1/instructor/exams/${examId}/attempts`)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studentReviewRes.status).toBe(403);

    // Owning instructor filters HIGH tier attempts
    const highListRes = await request(app)
      .get(`/api/v1/instructor/exams/${examId}/attempts?risk_tier=HIGH`)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(highListRes.status).toBe(200);
    expect(
      highListRes.body.data.attempts.some((a: { attempt_id: string }) => a.attempt_id === highId)
    ).toBe(true);

    // Record audited human review note
    const reviewRes = await request(app)
      .post(`/api/v1/instructor/attempts/${highId}/integrity-review`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        disposition: IntegrityDisposition.NEEDS_FOLLOWUP,
        notes:
          'Multiple sustained away switches coupled with copy-paste activity; schedule oral check.',
      });
    expect(reviewRes.status).toBe(201);
    expect(reviewRes.body.data.disposition).toBe(IntegrityDisposition.NEEDS_FOLLOWUP);

    // Verify score untouched after integrity review!
    const afterAttemptRes = await pool.query<{ total_score: string | null }>(
      `SELECT total_score FROM exam_attempts WHERE id = $1;`,
      [highId]
    );
    expect(afterAttemptRes.rows[0].total_score).toBe(originalScore);
  });

  it('4. Security & Privacy Hardening: defeats forged client_timestamp micro-blur spoofing, enforces audit immutability, and rate limits telemetry bursts', async () => {
    const startRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: examId });
    expect(startRes.status).toBe(201);
    const attemptId = startRes.body.data.id;

    // 4a. Forged client_timestamp spoofing:
    // Student sends WINDOW_BLUR, server receives it 30s before WINDOW_FOCUS,
    // but student forges client_timestamp on WINDOW_FOCUS to be only 200ms after WINDOW_BLUR
    // to try to get the 0.2x micro-blur discount (0.80 pts) instead of a full away interval (>= 4.0 pts).
    const blurEventId = randomUUID();
    const focusEventId = randomUUID();
    const forgedBlurTime = new Date(Date.now() - 40_000).toISOString();
    const forgedFocusTime = new Date(Date.now() - 39_800).toISOString(); // claims only 200ms away!

    await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        events: [
          {
            client_event_id: blurEventId,
            seq_num: 1,
            event_type: TelemetryEventType.WINDOW_BLUR,
            client_timestamp: forgedBlurTime,
          },
        ],
      });

    // Backdate server_received_at of the blur by 30 seconds to simulate a 30-second server-observed gap
    await migrationPool.query(
      `UPDATE attempt_events SET server_received_at = NOW() - INTERVAL '30 seconds'
       WHERE attempt_id = $1 AND client_event_id = $2;`,
      [attemptId, blurEventId]
    );

    await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        events: [
          {
            client_event_id: focusEventId,
            seq_num: 2,
            event_type: TelemetryEventType.WINDOW_FOCUS,
            client_timestamp: forgedFocusTime,
          },
        ],
      });

    await request(app)
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({});

    const invRes = await request(app)
      .get(`/api/v1/instructor/attempts/${attemptId}/investigation`)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(invRes.status).toBe(200);
    const risk = invRes.body.data.risk_assessment;
    // Must NOT be classified as a micro-blur! Server delta floor enforces >= 20s away duration.
    expect(risk.evaluation_summary.micro_blur_count).toBe(0);
    expect(risk.evaluation_summary.away_duration_ms).toBeGreaterThanOrEqual(19_000);
    expect(risk.tab_score).toBeGreaterThanOrEqual(4.0);

    // 4b. Audit-log immutability & anti-fabrication on integrity reviews:
    // Attempting to pass a forged actor_id in the request body must be ignored;
    // and attempting to UPDATE or DELETE the recorded review in audit_logs via runtime pool must fail.
    const reviewRes = await request(app)
      .post(`/api/v1/instructor/attempts/${attemptId}/integrity-review`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        actor_id: otherInstructorId,
        disposition: IntegrityDisposition.CLEARED,
        notes: 'Verified timestamp floor defense during security acceptance audit.',
      });
    expect(reviewRes.status).toBe(201);
    expect(reviewRes.body.data.actor_id).toBe(instructorId);
    const reviewAuditId = reviewRes.body.data.id;

    await expect(
      pool.query(
        `UPDATE audit_logs SET diff_payload = '{"disposition":"REVIEWED"}'::jsonb WHERE id = $1;`,
        [reviewAuditId]
      )
    ).rejects.toThrow();

    await expect(
      pool.query(`DELETE FROM audit_logs WHERE id = $1;`, [reviewAuditId])
    ).rejects.toThrow();

    // 4c. Rate limit enforcement when ENABLE_TEST_RATE_LIMIT is active
    const rlAttemptRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${otherStudentToken}`)
      .send({ exam_id: examId });
    expect(rlAttemptRes.status).toBe(201);
    const rlAttemptId = rlAttemptRes.body.data.id;

    process.env.ENABLE_TEST_RATE_LIMIT = 'true';
    try {
      let lastStatus = 200;
      for (let i = 0; i < 125; i++) {
        const res = await request(app)
          .post(`/api/v1/attempts/${rlAttemptId}/heartbeat`)
          .set('Authorization', `Bearer ${otherStudentToken}`)
          .send({});
        lastStatus = res.status;
        if (lastStatus === 429) {
          expect(res.body.error.code).toBe('TOO_MANY_REQUESTS');
          break;
        }
      }
      expect(lastStatus).toBe(429);
    } finally {
      delete process.env.ENABLE_TEST_RATE_LIMIT;
    }
  });
});
