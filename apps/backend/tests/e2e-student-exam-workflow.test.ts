import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { sweepExpiredAttempts } from '../src/modules/attempt/attempt.worker.js';
import { Role, QuestionType, ExamAttemptStatus } from '@safe-exam/shared';

describe('SafeExam End-to-End Workflow: Full Instructor Exam Creation to Student Exam Taking & Submission Lifecycle', () => {
  const app = createApp();

  const testPrefix = 'e2e_flow_';
  const testPassword = 'Password123!@#Flow';

  let instructorId: string;
  let instructorToken: string;
  let studentId: string;
  let studentToken: string;

  let examId: string;
  let singleChoiceQId: string;
  let singleChoiceOpt1Id: string;
  let singleChoiceOpt2Id: string;
  let multiChoiceQId: string;
  let multiChoiceOpt1Id: string;
  let multiChoiceOpt2Id: string;
  let _multiChoiceOpt3Id: string;
  let trueFalseQId: string;
  let trueFalseOptTrueId: string;

  let activeAttemptId: string;

  const cleanupData = async () => {
    try {
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(`
        DELETE FROM audit_logs 
        WHERE actor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

      await migrationPool.query(`
        DELETE FROM attempt_answers
        WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
        );
      `);

      await migrationPool.query(`
        DELETE FROM exam_attempts
        WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);

      await migrationPool.query(`
        DELETE FROM exam_assignments
        WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);

      await migrationPool.query(`
        DELETE FROM answer_options
        WHERE question_id IN (
          SELECT id FROM questions WHERE exam_id IN (
            SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
          )
        );
      `);

      await migrationPool.query(`
        DELETE FROM questions
        WHERE exam_id IN (
          SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
        );
      `);

      await migrationPool.query(`
        DELETE FROM exams
        WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);

      await migrationPool.query(`
        DELETE FROM refresh_tokens 
        WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);

      await migrationPool.query(`
        DELETE FROM users
        WHERE email LIKE '${testPrefix}%';
      `);
    } catch (err) {
      console.error('Error during cleanupData:', err);
    }
  };

  beforeAll(async () => {
    await cleanupData();

    const passwordHash = await argon2.hash(testPassword, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });

    // 1. Create Instructor User
    const instResult = await migrationPool.query(
      `
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
      VALUES ($1, $2, $3, $4, true, 1)
      RETURNING id, email;
      `,
      [`${testPrefix}instructor@safeexam.edu`, passwordHash, 'Ada', 'Lovelace']
    );
    instructorId = instResult.rows[0].id;
    await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
      instructorId,
      Role.INSTRUCTOR,
    ]);

    // 2. Create Student User
    const stuResult = await migrationPool.query(
      `
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
      VALUES ($1, $2, $3, $4, true, 1)
      RETURNING id, email;
      `,
      [`${testPrefix}student@safeexam.edu`, passwordHash, 'Alan', 'Turing']
    );
    studentId = stuResult.rows[0].id;
    await migrationPool.query('SELECT assign_student_role($1);', [studentId]);

    // Generate JWT access tokens
    instructorToken = authService.generateAccessToken({
      id: instructorId,
      email: `${testPrefix}instructor@safeexam.edu`,
      roles: [Role.INSTRUCTOR],
      token_version: 1,
    });

    studentToken = authService.generateAccessToken({
      id: studentId,
      email: `${testPrefix}student@safeexam.edu`,
      roles: [Role.STUDENT],
      token_version: 1,
    });
  });

  afterAll(async () => {
    await cleanupData();
    await closeDatabasePool();
  });

  it('Stage 1 — Instructor creates exam, configures questions, assigns student, and publishes exam', async () => {
    // 1. Create Exam
    const createExamRes = await request(app)
      .post('/api/v1/exams')
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        title: 'E2E Advanced Distributed Systems Exam',
        description: 'End-to-end full examination validation covering consensus and replication.',
        duration_minutes: 60,
        passing_score: 50.0,
        max_attempts: 2,
        start_window: new Date(Date.now() - 3600000).toISOString(),
        end_window: new Date(Date.now() + 86400000).toISOString(),
        require_recording: false,
        require_face_detection: false,
      });

    expect(createExamRes.status).toBe(201);
    expect(createExamRes.body.id).toBeDefined();
    examId = createExamRes.body.id;

    // 2. Add Question 1 (Single Choice)
    const q1Res = await request(app)
      .post(`/api/v1/exams/${examId}/questions`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        question_text: 'Which consistency model provides linearizability?',
        question_type: QuestionType.SINGLE_CHOICE,
        points: 10,
        options: [
          {
            option_text: 'Strong Consistency with total order',
            is_correct: true,
            explanation: 'Linearizability implies real-time global ordering.',
          },
          {
            option_text: 'Eventual Consistency',
            is_correct: false,
            explanation: 'Eventual consistency allows stale reads.',
          },
        ],
      });

    expect(q1Res.status).toBe(201);
    singleChoiceQId = q1Res.body.id;
    singleChoiceOpt1Id = q1Res.body.options[0].id;
    singleChoiceOpt2Id = q1Res.body.options[1].id;

    // 3. Add Question 2 (Multiple Choice)
    const q2Res = await request(app)
      .post(`/api/v1/exams/${examId}/questions`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        question_text: 'Which protocols solve distributed consensus? (Select all that apply)',
        question_type: QuestionType.MULTIPLE_CHOICE,
        points: 10,
        options: [
          { option_text: 'Raft', is_correct: true, explanation: 'Raft is a consensus protocol.' },
          { option_text: 'Paxos', is_correct: true, explanation: 'Paxos is a consensus protocol.' },
          {
            option_text: 'TCP handshake',
            is_correct: false,
            explanation: 'TCP is a transport protocol.',
          },
        ],
      });

    expect(q2Res.status).toBe(201);
    multiChoiceQId = q2Res.body.id;
    multiChoiceOpt1Id = q2Res.body.options[0].id;
    multiChoiceOpt2Id = q2Res.body.options[1].id;
    _multiChoiceOpt3Id = q2Res.body.options[2].id;

    // 4. Add Question 3 (True/False)
    const q3Res = await request(app)
      .post(`/api/v1/exams/${examId}/questions`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        question_text:
          'In the CAP theorem, CA systems cannot exist in distributed partitionable networks.',
        question_type: QuestionType.TRUE_FALSE,
        points: 10,
        options: [
          { option_text: 'True', is_correct: true, explanation: 'Partitions must be tolerated.' },
          { option_text: 'False', is_correct: false, explanation: null },
        ],
      });

    expect(q3Res.status).toBe(201);
    trueFalseQId = q3Res.body.id;
    trueFalseOptTrueId = q3Res.body.options[0].id;

    // 5. Assign Student
    const assignRes = await request(app)
      .post(`/api/v1/exams/${examId}/assignments`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        student_ids: [studentId],
      });

    expect(assignRes.status).toBe(200);

    // 6. Publish Exam
    const publishRes = await request(app)
      .post(`/api/v1/exams/${examId}/publish`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send();

    expect(publishRes.status).toBe(200);
    expect(publishRes.body.is_published).toBe(true);
  });

  it('Stage 2 — Student discovers exam, checks pre-flight instructions, and starts attempt', async () => {
    // 1. Student lists exams
    const listRes = await request(app)
      .get('/api/v1/student/exams')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(listRes.status).toBe(200);
    const assignedExam = listRes.body.data.find((e: { id: string }) => e.id === examId);
    expect(assignedExam).toBeDefined();
    expect(assignedExam.student_status).toBe('AVAILABLE');
    expect(assignedExam.question_count).toBe(3);
    expect(assignedExam.total_marks).toBe(30);

    // 2. Student views instructions
    const instructionsRes = await request(app)
      .get(`/api/v1/student/exams/${examId}`)
      .set('Authorization', `Bearer ${studentToken}`);

    expect(instructionsRes.status).toBe(200);
    expect(instructionsRes.body.data.is_eligible).toBe(true);
    expect(instructionsRes.body.data.attempts_used).toBe(0);
    expect(instructionsRes.body.data.max_attempts).toBe(2);

    // 3. Student starts attempt
    const startRes = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: examId });

    expect(startRes.status).toBe(201);
    const attempt = startRes.body.data;
    expect(attempt.id).toBeDefined();
    expect(attempt.status).toBe(ExamAttemptStatus.IN_PROGRESS);
    expect(attempt.attempt_number).toBe(1);
    expect(attempt.questions).toHaveLength(3);
    activeAttemptId = attempt.id;

    // 4. Verify questions confidentiality
    for (const q of attempt.questions) {
      expect(q.is_correct).toBeUndefined();
      expect(q.explanation).toBeUndefined();
      for (const opt of q.options) {
        expect(opt.is_correct).toBeUndefined();
        expect(opt.explanation).toBeUndefined();
      }
    }
  });

  it('Stage 3 — Student saves answers, updates responses, and verifies persistence', async () => {
    // 1. Answer Question 1 (Single Choice)
    const ans1Res = await request(app)
      .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        selected_options: [singleChoiceOpt1Id],
        client_timestamp: new Date().toISOString(),
      });

    expect(ans1Res.status).toBe(200);
    expect(ans1Res.body.data.status).toBe('SAVED');
    expect(ans1Res.body.data.question_id).toBe(singleChoiceQId);

    // 2. Answer Question 2 (Multiple Choice)
    const ans2Res = await request(app)
      .put(`/api/v1/attempts/${activeAttemptId}/answers/${multiChoiceQId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        selected_options: [multiChoiceOpt1Id, multiChoiceOpt2Id],
        client_timestamp: new Date().toISOString(),
      });

    expect(ans2Res.status).toBe(200);
    expect(ans2Res.body.data.status).toBe('SAVED');
    expect(ans2Res.body.data.question_id).toBe(multiChoiceQId);

    // 3. Answer Question 3 (True/False)
    const ans3Res = await request(app)
      .put(`/api/v1/attempts/${activeAttemptId}/answers/${trueFalseQId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        selected_options: [trueFalseOptTrueId],
        client_timestamp: new Date().toISOString(),
      });

    expect(ans3Res.status).toBe(200);
    expect(ans3Res.body.data.status).toBe('SAVED');
    expect(ans3Res.body.data.question_id).toBe(trueFalseQId);

    // 4. Verify PostgreSQL persistence directly in attempt_answers
    const dbAnswers = await pool.query(
      `SELECT question_id, selected_options FROM attempt_answers WHERE attempt_id = $1 ORDER BY saved_at ASC;`,
      [activeAttemptId]
    );

    expect(dbAnswers.rows).toHaveLength(3);
  });

  it('Stage 4 — Student simulates browser refresh / reload and recovers session and saved answers', async () => {
    const recoveryRes = await request(app)
      .get(`/api/v1/attempts/${activeAttemptId}`)
      .set('Authorization', `Bearer ${studentToken}`);

    expect(recoveryRes.status).toBe(200);
    const recovered = recoveryRes.body.data;
    expect(recovered.id).toBe(activeAttemptId);
    expect(recovered.status).toBe(ExamAttemptStatus.IN_PROGRESS);
    expect(recovered.remaining_seconds).toBeGreaterThan(0);
    expect(recovered.saved_answers[singleChoiceQId]).toEqual([singleChoiceOpt1Id]);
    expect(recovered.saved_answers[multiChoiceQId]).toEqual(
      expect.arrayContaining([multiChoiceOpt1Id, multiChoiceOpt2Id])
    );
    expect(recovered.saved_answers[trueFalseQId]).toEqual([trueFalseOptTrueId]);

    // Change answer on Question 1
    const updateRes = await request(app)
      .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        selected_options: [singleChoiceOpt2Id],
        client_timestamp: new Date(Date.now() + 1000).toISOString(),
      });

    expect(updateRes.status).toBe(200);
    expect(updateRes.body.data.status).toBe('SAVED');
  });

  it('Stage 5 — Student submits examination, receives receipt, and verifies lock against modifications', async () => {
    // 1. Submit Attempt
    const submitRes = await request(app)
      .post(`/api/v1/attempts/${activeAttemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send();

    expect(submitRes.status).toBe(200);
    const receipt = submitRes.body.data;
    expect(receipt.attempt_id).toBe(activeAttemptId);
    expect(receipt.exam_id).toBe(examId);
    expect(receipt.status).toBe(ExamAttemptStatus.SUBMITTED);
    expect(receipt.answered_count).toBe(3);
    expect(receipt.total_questions).toBe(3);

    // 2. Fetch receipt endpoint directly
    const fetchReceiptRes = await request(app)
      .get(`/api/v1/attempts/${activeAttemptId}/receipt`)
      .set('Authorization', `Bearer ${studentToken}`);

    expect(fetchReceiptRes.status).toBe(200);
    expect(fetchReceiptRes.body.data.attempt_id).toBe(activeAttemptId);
    expect(fetchReceiptRes.body.data.status).toBe(ExamAttemptStatus.SUBMITTED);

    // 3. Duplicate submission is idempotent
    const duplicateSubmitRes = await request(app)
      .post(`/api/v1/attempts/${activeAttemptId}/submit`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send();

    expect(duplicateSubmitRes.status).toBe(200);
    expect(duplicateSubmitRes.body.data.status).toBe(ExamAttemptStatus.SUBMITTED);

    // 4. Post-submission answer modification is rejected with 400 ATTEMPT_CONCLUDED
    const postSubmitUpdateRes = await request(app)
      .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        selected_options: [singleChoiceOpt1Id],
        client_timestamp: new Date().toISOString(),
      });

    expect(postSubmitUpdateRes.status).toBe(400);
    expect(postSubmitUpdateRes.body.error.code).toBe('ATTEMPT_CONCLUDED');
  });

  it('Stage 6 — Student starts Attempt #2, reaches deadline expiration, and auto-submit worker finalizes it', async () => {
    // 1. Start Attempt #2
    const start2Res = await request(app)
      .post('/api/v1/attempts')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ exam_id: examId });

    expect(start2Res.status).toBe(201);
    const attempt2 = start2Res.body.data;
    expect(attempt2.attempt_number).toBe(2);
    expect(attempt2.status).toBe(ExamAttemptStatus.IN_PROGRESS);

    // 2. Student answers 1 question on Attempt #2
    await request(app)
      .put(`/api/v1/attempts/${attempt2.id}/answers/${singleChoiceQId}`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        selected_options: [singleChoiceOpt1Id],
        client_timestamp: new Date().toISOString(),
      });

    // 3. Artificially simulate time expiration past the uniform 15-second grace window
    await pool.query(
      `
      UPDATE exam_attempts
      SET started_at = NOW() - INTERVAL '15 minutes',
          expires_at = NOW() - INTERVAL '20 seconds'
      WHERE id = $1;
      `,
      [attempt2.id]
    );

    // 4. Trigger auto-submit background worker sweep
    const processedCount = await sweepExpiredAttempts();
    expect(processedCount).toBeGreaterThanOrEqual(1);

    // 5. Verify attempt status is now AUTO_SUBMITTED
    const checkAttempt = await pool.query(
      `SELECT status, submitted_at FROM exam_attempts WHERE id = $1;`,
      [attempt2.id]
    );

    expect(checkAttempt.rows[0].status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
    expect(checkAttempt.rows[0].submitted_at).not.toBeNull();

    // 6. Verify audit logs
    const auditLogs = await pool.query(
      `
      SELECT target_type, action, diff_payload 
      FROM audit_logs 
      WHERE target_id = $1::text 
      ORDER BY created_at ASC;
      `,
      [attempt2.id]
    );

    expect(auditLogs.rows.length).toBeGreaterThanOrEqual(2);
    expect(auditLogs.rows[0].target_type).toBe('ATTEMPT');
    expect(auditLogs.rows[0].action).toBe('CREATE');
    expect(auditLogs.rows[1].target_type).toBe('ATTEMPT');
    expect(auditLogs.rows[1].action).toBe('UPDATE');
    expect(auditLogs.rows[1].diff_payload.event).toBe('ATTEMPT_AUTO_SUBMITTED');
  });
});
