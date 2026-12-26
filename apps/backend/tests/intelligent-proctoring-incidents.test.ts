import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { randomUUID } from 'crypto';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { sweepExpiredAttempts } from '../src/modules/attempt/attempt.worker.js';
import {
  CameraDiagnosticState,
  ExamAttemptStatus,
  IncidentRecoveryStatus,
  IncidentResolutionAction,
  QuestionType,
  RISK_SCORING_CONSTANTS,
  Role,
  TelemetryEventType,
} from '@safe-exam/shared';

describe('Phase 6 — Intelligent Proctoring, Bounded Pause/Resume & Technical Incidents', () => {
  const app = createApp();
  const testPrefix = 'p6_inc_test_';
  const testPassword = 'Password123!@#Phase6Test';

  let instructorId: string;
  let instructorToken: string;
  let otherInstructorToken: string;
  let studentId: string;
  let studentToken: string;

  let cameraExamId: string;
  let cameraQuestionId: string;
  let cameraOptCorrectId: string;

  let noCameraExamId: string;
  let noCameraQuestionId: string;
  let noCameraOptCorrectId: string;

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
        `DELETE FROM technical_incidents WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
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
      await migrationPool.query(
        `DELETE FROM refresh_tokens WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(`DELETE FROM users WHERE email LIKE $1;`, [`${testPrefix}%`]);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('Phase 6 test cleanup error:', err);
    }
  };

  beforeAll(async () => {
    await cleanupTestData();

    const hash = await argon2.hash(testPassword);
    const createUser = async (email: string, first: string, last: string, roleName: Role) => {
      const res = await migrationPool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
         VALUES ($1, $2, $3, $4, TRUE, 1) RETURNING id;`,
        [email, hash, first, last]
      );
      const id = res.rows[0].id;
      if (roleName === Role.STUDENT) {
        await migrationPool.query(`SELECT assign_student_role($1);`, [id]);
      } else {
        await migrationPool.query(`SELECT assign_privileged_role($1, $2);`, [id, roleName]);
      }
      const token = authService.generateAccessToken({
        id,
        email,
        roles: [roleName],
        token_version: 1,
      });
      return { id, token };
    };

    const inst = await createUser(`${testPrefix}inst@safeexam.edu`, 'Inst', 'One', Role.INSTRUCTOR);
    instructorId = inst.id;
    instructorToken = inst.token;

    const inst2 = await createUser(
      `${testPrefix}other@safeexam.edu`,
      'Other',
      'Inst',
      Role.INSTRUCTOR
    );
    otherInstructorToken = inst2.token;

    const stu = await createUser(`${testPrefix}stu@safeexam.edu`, 'Stu', 'One', Role.STUDENT);
    studentId = stu.id;
    studentToken = stu.token;

    const now = Date.now();
    const startWindow = new Date(now - 60_000).toISOString();
    const endWindow = new Date(now + 3 * 3600_000).toISOString();

    // 1. Camera-required + fullscreen exam
    const exCam = await migrationPool.query<{ id: string }>(
      `INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published, require_recording, require_face_detection, require_fullscreen
      ) VALUES ($1, 'Phase 6 Proctored Exam', 'Camera + Fullscreen', 45, 50, 3, $2, $3, TRUE, TRUE, TRUE, TRUE)
      RETURNING id;`,
      [instructorId, startWindow, endWindow]
    );
    cameraExamId = exCam.rows[0].id;

    const qCam = await migrationPool.query<{ id: string }>(
      `INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
       VALUES ($1, 1, 'What enforces mutual exclusion?', $2, 10) RETURNING id;`,
      [cameraExamId, QuestionType.SINGLE_CHOICE]
    );
    cameraQuestionId = qCam.rows[0].id;
    const oCam1 = await migrationPool.query<{ id: string }>(
      `INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
       VALUES ($1, 1, 'Mutex lock', TRUE) RETURNING id;`,
      [cameraQuestionId]
    );
    cameraOptCorrectId = oCam1.rows[0].id;
    await migrationPool.query(
      `INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
       VALUES ($1, 2, 'Busy poll only', FALSE);`,
      [cameraQuestionId]
    );
    await migrationPool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2);`,
      [cameraExamId, studentId]
    );

    // 2. Non-camera exam
    const exNoCam = await migrationPool.query<{ id: string }>(
      `INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published, require_recording, require_face_detection, require_fullscreen
      ) VALUES ($1, 'Phase 6 Non-Camera Exam', 'No camera required', 30, 50, 2, $2, $3, TRUE, FALSE, FALSE, FALSE)
      RETURNING id;`,
      [instructorId, startWindow, endWindow]
    );
    noCameraExamId = exNoCam.rows[0].id;
    const qNo = await migrationPool.query<{ id: string }>(
      `INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
       VALUES ($1, 1, 'Select HTTP idempotent method.', $2, 10) RETURNING id;`,
      [noCameraExamId, QuestionType.SINGLE_CHOICE]
    );
    noCameraQuestionId = qNo.rows[0].id;
    const oNo1 = await migrationPool.query<{ id: string }>(
      `INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
       VALUES ($1, 1, 'PUT', TRUE) RETURNING id;`,
      [noCameraQuestionId]
    );
    noCameraOptCorrectId = oNo1.rows[0].id;
    await migrationPool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2);`,
      [noCameraExamId, studentId]
    );
  });

  afterAll(async () => {
    await cleanupTestData();
    await closeDatabasePool();
  });

  it('1. Rejects camera failure pause when camera is not required for the exam', async () => {
    const startRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: noCameraExamId });
    expect(startRes.status).toBe(201);
    const attemptId = startRes.body.data.id;

    const pauseRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/pause-technical`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        incident_type: 'CAMERA_TECHNICAL_FAILURE',
        camera_state: CameraDiagnosticState.CAMERA_DEVICE_NOT_FOUND,
        explanation: 'No camera detected on device.',
      });
    expect(pauseRes.status).toBe(400);
    expect(pauseRes.body.error.code).toBe('CAMERA_NOT_REQUIRED');

    // Student can continue answering and submit cleanly without blockage
    const saveRes = await request(app)
      .put(`/api/v1/attempts/${attemptId}/answers/${noCameraQuestionId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ selected_options: [noCameraOptCorrectId] });
    expect(saveRes.status).toBe(200);

    const submitRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ confirm: true });
    expect(submitRes.status).toBe(200);
    expect(submitRes.body.data.status).toBe(ExamAttemptStatus.SUBMITTED);
  });

  it('2. Preserves autosaved answers across pause/resume, pauses timer, assigns 0 penalty for technical failure, and logs instructor decisions', async () => {
    const startRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: cameraExamId });
    expect(startRes.status).toBe(201);
    const attemptId = startRes.body.data.id;

    // Autosave an answer before interruption
    const saveRes = await request(app)
      .put(`/api/v1/attempts/${attemptId}/answers/${cameraQuestionId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ selected_options: [cameraOptCorrectId] });
    expect(saveRes.status).toBe(200);

    // Emit camera diagnostic, fullscreen exit & prolonged interruption telemetry
    const nowMs = Date.now();
    const telRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/events`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        events: [
          {
            client_event_id: randomUUID(),
            seq_num: 1,
            event_type: TelemetryEventType.CAMERA_DIAGNOSTIC,
            client_timestamp: new Date(nowMs - 40_000).toISOString(),
            metadata: {
              event_source: 'camera_diagnostics',
              camera_state: CameraDiagnosticState.CAMERA_BLACK_OR_LOW_LIGHT,
              confidence: 0.95,
              sample_count: 4,
              luminance_mean: 4.5,
              variance: 1.2,
              reason: 'Sustained black frames',
            },
          },
          {
            client_event_id: randomUUID(),
            seq_num: 2,
            event_type: TelemetryEventType.FULLSCREEN_EXIT,
            client_timestamp: new Date(nowMs - 30_000).toISOString(),
            metadata: {
              event_source: 'fullscreenchange',
              fullscreen_active: false,
            },
          },
          {
            client_event_id: randomUUID(),
            seq_num: 3,
            event_type: TelemetryEventType.TAB_HIDDEN,
            client_timestamp: new Date(nowMs - 25_000).toISOString(),
            metadata: { event_source: 'visibilitychange', visibility_state: 'hidden' },
          },
          {
            client_event_id: randomUUID(),
            seq_num: 4,
            event_type: TelemetryEventType.TAB_VISIBLE,
            duration_ms: 18_000,
            client_timestamp: new Date(nowMs - 7_000).toISOString(),
            metadata: {
              event_source: 'visibilitychange',
              visibility_state: 'visible',
              duration_ms: 18_000,
              reason: 'PROLONGED_INTERRUPTION',
            },
          },
        ],
      });
    expect(telRes.status).toBe(202);
    expect(telRes.body.data.accepted).toBe(4);

    // Pause attempt for sustained camera failure
    const pauseRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/pause-technical`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        incident_type: 'CAMERA_TECHNICAL_FAILURE',
        camera_state: CameraDiagnosticState.CAMERA_BLACK_OR_LOW_LIGHT,
        confidence: 0.95,
        uncertainty_reason: 'Low luminance could indicate covered shutter or dark room.',
        explanation: 'Sustained black frames across 4 consecutive checks.',
        reconnection_attempts: 0,
      });
    expect(pauseRes.status).toBe(200);
    expect(pauseRes.body.data.status).toBe(ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT);
    expect(pauseRes.body.data.remaining_seconds_at_pause).toBeGreaterThan(2000);
    const incidentId = pauseRes.body.data.incident.id;

    // Heartbeat during pause returns frozen remaining_seconds cleanly
    const pausedHb = await request(app)
      .post(`/api/v1/attempts/${attemptId}/heartbeat`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({});
    expect(pausedHb.status).toBe(200);
    expect(pausedHb.body.data.status).toBe(ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT);
    expect(pausedHb.body.data.remaining_seconds).toBe(
      pauseRes.body.data.remaining_seconds_at_pause
    );

    // Resuming requires preflight verification + corroborating diagnostic metrics (never trusts bare boolean alone)
    const unverifiedResume = await request(app)
      .post(`/api/v1/attempts/${attemptId}/resume-technical`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        incident_id: incidentId,
        camera_state: CameraDiagnosticState.CAMERA_RECOVERED,
        reconnection_attempts: 1,
        preflight_verified: false,
      });
    expect(unverifiedResume.status).toBe(400);

    const bareBooleanResume = await request(app)
      .post(`/api/v1/attempts/${attemptId}/resume-technical`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        incident_id: incidentId,
        camera_state: CameraDiagnosticState.CAMERA_RECOVERED,
        reconnection_attempts: 1,
        preflight_verified: true,
      });
    expect(bareBooleanResume.status).toBe(400);
    expect(bareBooleanResume.body.error.code).toBe('DIAGNOSTIC_ATTESTATION_REQUIRED');

    // Resume cleanly with verified client frame & track attestation
    const resumeRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/resume-technical`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        incident_id: incidentId,
        camera_state: CameraDiagnosticState.CAMERA_RECOVERED,
        reconnection_attempts: 1,
        preflight_verified: true,
        diagnostic_attestation: {
          frame_width: 640,
          frame_height: 480,
          luminance_mean: 118,
          variance: 42,
          sample_count: 2,
          track_ready_state: 'live',
          track_muted: false,
          observed_at: new Date().toISOString(),
        },
      });
    expect(resumeRes.status).toBe(200);
    expect(resumeRes.body.data.status).toBe(ExamAttemptStatus.IN_PROGRESS);
    expect(resumeRes.body.data.remaining_seconds).toBe(
      pauseRes.body.data.remaining_seconds_at_pause
    );

    // Verify saved answers remain intact
    const reloadAttempt = await request(app)
      .get(`/api/v1/attempts/${attemptId}`)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(reloadAttempt.status).toBe(200);
    expect(reloadAttempt.body.data.saved_answers[cameraQuestionId]).toEqual([cameraOptCorrectId]);

    // Unauthorized instructor cannot inspect or resolve incidents (RBAC isolation)
    const crossResolve = await request(app)
      .post(`/api/v1/instructor/attempts/${attemptId}/technical-incidents/${incidentId}/resolve`)
      .set('Authorization', `Bearer ${otherInstructorToken}`)
      .send({
        action: IncidentResolutionAction.EXTEND_BOUNDED_TIME,
        extend_minutes: 10,
        notes: 'Unauthorized cross-instructor attempt',
      });
    expect(crossResolve.status).toBe(403);

    // Student cannot invoke instructor incident resolution
    const studentResolve = await request(app)
      .post(`/api/v1/instructor/attempts/${attemptId}/technical-incidents/${incidentId}/resolve`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        action: IncidentResolutionAction.EXTEND_BOUNDED_TIME,
        extend_minutes: 10,
        notes: 'Unauthorized student attempt',
      });
    expect(studentResolve.status).toBe(403);

    // Owning instructor extends bounded time (+5 min) -> audited in audit_logs
    const resolveRes = await request(app)
      .post(`/api/v1/instructor/attempts/${attemptId}/technical-incidents/${incidentId}/resolve`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        action: IncidentResolutionAction.EXTEND_BOUNDED_TIME,
        extend_minutes: 5,
        notes: 'Confirmed lighting interruption; granted 5 minute bounded extension.',
      });
    expect(resolveRes.status).toBe(200);
    expect(resolveRes.body.data.resolution_action).toBe(
      IncidentResolutionAction.EXTEND_BOUNDED_TIME
    );

    // Check investigation endpoint distinguishes technical failure (0 pts) vs prolonged interruption
    const invRes = await request(app)
      .get(`/api/v1/instructor/attempts/${attemptId}/investigation`)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(invRes.status).toBe(200);
    expect(invRes.body.data.technical_incidents.length).toBeGreaterThanOrEqual(1);
    const techFactor = invRes.body.data.risk_assessment.factors.find(
      (f: { factor_key: string }) => f.factor_key === 'CAMERA_TECHNICAL_DIAGNOSTIC_OBSERVED'
    );
    expect(techFactor).toBeDefined();
    expect(techFactor.points_added).toBe(0);
    const fsFactor = invRes.body.data.risk_assessment.factors.find(
      (f: { factor_key: string }) => f.factor_key === 'FULLSCREEN_EXIT_OBSERVED'
    );
    expect(fsFactor).toBeDefined();

    // Verify audit log persisted
    const auditRes = await pool.query<{ diff_payload: { event?: string; action?: string } }>(
      `SELECT diff_payload FROM audit_logs
       WHERE target_type = 'ATTEMPT' AND target_id = $1
         AND diff_payload->>'event' = 'TECHNICAL_INCIDENT_RESOLVED';`,
      [attemptId]
    );
    expect(auditRes.rows.length).toBe(1);
    expect(auditRes.rows[0].diff_payload.action).toBe(IncidentResolutionAction.EXTEND_BOUNDED_TIME);

    // Submit attempt cleanly
    const submitRes = await request(app)
      .post(`/api/v1/attempts/${attemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ confirm: true });
    expect(submitRes.status).toBe(200);
  });

  it('3. Enforces bounded technical recovery window via worker expiry sweep and blocks exceeding pause budget', async () => {
    const startRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: cameraExamId });
    expect(startRes.status).toBe(201);
    const attemptId = startRes.body.data.id;

    // Simulate student already used full MAX_TECHNICAL_PAUSE_SECONDS budget
    await migrationPool.query(`UPDATE exam_attempts SET total_paused_seconds = $1 WHERE id = $2;`, [
      RISK_SCORING_CONSTANTS.MAX_TECHNICAL_PAUSE_SECONDS,
      attemptId,
    ]);

    const overBudgetPause = await request(app)
      .post(`/api/v1/attempts/${attemptId}/pause-technical`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        incident_type: 'CAMERA_TECHNICAL_FAILURE',
        camera_state: CameraDiagnosticState.CAMERA_NO_FRAMES,
        explanation: 'Should reject over cumulative pause budget.',
      });
    expect(overBudgetPause.status).toBe(409);
    expect(overBudgetPause.body.error.code).toBe('TECHNICAL_PAUSE_LIMIT_EXCEEDED');

    // Now set within budget, pause normally, then expire technical_recovery_deadline_at and trigger worker sweep
    await migrationPool.query(`UPDATE exam_attempts SET total_paused_seconds = 0 WHERE id = $1;`, [
      attemptId,
    ]);

    const validPause = await request(app)
      .post(`/api/v1/attempts/${attemptId}/pause-technical`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        incident_type: 'CAMERA_TECHNICAL_FAILURE',
        camera_state: CameraDiagnosticState.CAMERA_TRACK_ENDED,
        explanation: 'Webcam USB disconnected during exam.',
      });
    expect(validPause.status).toBe(200);
    const incId = validPause.body.data.incident.id;

    // Backdate recovery deadline beyond 15s grace
    await migrationPool.query(
      `UPDATE exam_attempts
       SET technical_recovery_deadline_at = NOW() - INTERVAL '120 seconds'
       WHERE id = $1;`,
      [attemptId]
    );

    const swept = await sweepExpiredAttempts();
    expect(swept).toBeGreaterThanOrEqual(1);

    const afterAttempt = await migrationPool.query<{ status: ExamAttemptStatus }>(
      `SELECT status FROM exam_attempts WHERE id = $1;`,
      [attemptId]
    );
    expect(afterAttempt.rows[0].status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);

    const afterInc = await migrationPool.query<{ recovery_status: IncidentRecoveryStatus }>(
      `SELECT recovery_status FROM technical_incidents WHERE id = $1;`,
      [incId]
    );
    expect(afterInc.rows[0].recovery_status).toBe(IncidentRecoveryStatus.EXPIRED);
  });
});
