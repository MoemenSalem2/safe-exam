import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { closeRedis } from '../src/config/redis.js';
import { AttemptAutoSubmitWorker } from '../src/modules/attempt/attempt.worker.js';
import {
  AnswerGradingStatus,
  ExamAttemptStatus,
  GradingStatus,
  QuestionType,
  Role,
} from '@safe-exam/shared';

const app = createApp();

describe('Phase 3.6 — Grading and Results Management Integration Test Suite', () => {
  const testPrefix = 'p36_grade_';
  const testPassword = 'Password123!@#Phase36';

  const instructor1Email = `${testPrefix}inst1@safeexam.edu`;
  const instructor2Email = `${testPrefix}inst2@safeexam.edu`;
  const student1Email = `${testPrefix}stu1@safeexam.edu`;
  const student2Email = `${testPrefix}stu2@safeexam.edu`;

  let _instructor1Id: string;
  let _instructor2Id: string;
  let student1Id: string;
  let student2Id: string;

  let instructor1Token: string;
  let instructor2Token: string;
  let student1Token: string;
  let student2Token: string;

  let mixedExamId: string;
  let bankSourceExamId: string;
  let bankWrittenQId: string;

  let scQuestionId: string;
  let scCorrectOptId: string;
  let scWrongOptId: string;

  let tfQuestionId: string;
  let tfCorrectOptId: string;

  let mcQuestionId: string;
  let mcOptCorrect1Id: string;
  let _mcOptCorrect2Id: string;
  let mcOptWrong1Id: string;
  let mcOptWrong2Id: string;

  let writtenQuestionId: string;

  let student1AttemptId: string;
  let student2AttemptId: string;

  const cleanupData = async () => {
    try {
      await migrationPool.query('ALTER TABLE attempt_grade_history DISABLE TRIGGER ALL;');
      await migrationPool.query(`
        DELETE FROM attempt_grade_history
        WHERE attempt_id IN (
          SELECT id FROM exam_attempts
          WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
        );
      `);
      await migrationPool.query('ALTER TABLE attempt_grade_history ENABLE TRIGGER ALL;');

      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(`
        DELETE FROM audit_logs
        WHERE actor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
           OR target_id IN (
             SELECT id::text FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
           )
           OR target_id IN (
             SELECT id::text FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
           );
      `);
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

      await migrationPool.query(`
        DELETE FROM attempt_answers
        WHERE attempt_id IN (
          SELECT id FROM exam_attempts
          WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
        );
      `);

      await migrationPool.query(`
        DELETE FROM exam_attempts
        WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);

      await migrationPool.query(`
        DELETE FROM exam_assignments
        WHERE student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%')
           OR exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%'));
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
        DELETE FROM user_roles
        WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);

      await migrationPool.query(`
        DELETE FROM users
        WHERE email LIKE '${testPrefix}%';
      `);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error('Cleanup error in grading-and-results test:', err);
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

    const createUser = async (email: string, first: string, last: string, role?: Role) => {
      const res = await migrationPool.query<{ id: string }>(
        `
        INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
        VALUES ($1, $2, $3, $4, TRUE, 1)
        RETURNING id;
      `,
        [email, passwordHash, first, last]
      );
      const id = res.rows[0].id;
      if (role && role !== Role.STUDENT) {
        await migrationPool.query('SELECT assign_privileged_role($1, $2);', [id, role]);
      } else {
        await migrationPool.query('SELECT assign_student_role($1);', [id]);
      }
      return id;
    };

    _instructor1Id = await createUser(instructor1Email, 'Primary', 'Instructor', Role.INSTRUCTOR);
    _instructor2Id = await createUser(instructor2Email, 'Other', 'Instructor', Role.INSTRUCTOR);
    student1Id = await createUser(student1Email, 'Alice', 'Student');
    student2Id = await createUser(student2Email, 'Bob', 'Student');

    const loginUser = async (email: string): Promise<string> => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({ email, password: testPassword });
      expect(res.status).toBe(200);
      return res.body.access_token;
    };

    instructor1Token = await loginUser(instructor1Email);
    instructor2Token = await loginUser(instructor2Email);
    student1Token = await loginUser(student1Email);
    student2Token = await loginUser(student2Email);
  });

  afterAll(async () => {
    await cleanupData();
    await closeRedis();
    await closeDatabasePool();
  });

  describe('1. Written-Response Question Authoring & Bank Reuse', () => {
    it('Create draft exams and reject written question with answer options', async () => {
      const now = new Date();
      const startWindow = new Date(now.getTime() - 3600000).toISOString();
      const endWindow = new Date(now.getTime() + 86400000).toISOString();

      const createMixedRes = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Mixed Objective & Essay Midterm',
          description: 'Covers automated partial credit and manual written grading',
          duration_minutes: 45,
          passing_score: 50,
          max_attempts: 2,
          start_window: startWindow,
          end_window: endWindow,
          require_recording: false,
          require_face_detection: false,
        });
      expect(createMixedRes.status).toBe(201);
      mixedExamId = createMixedRes.body.id;

      const createBankSrcRes = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Question Bank Source Exam',
          duration_minutes: 30,
          passing_score: 50,
          max_attempts: 1,
          start_window: startWindow,
          end_window: endWindow,
          require_recording: false,
          require_face_detection: false,
        });
      expect(createBankSrcRes.status).toBe(201);
      bankSourceExamId = createBankSrcRes.body.id;

      const badWrittenRes = await request(app)
        .post(`/api/v1/exams/${mixedExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'Invalid written question with options',
          question_type: QuestionType.WRITTEN_RESPONSE,
          points: 10,
          options: [{ option_text: 'Should not exist', is_correct: true }],
        });
      expect(badWrittenRes.status).toBe(400);
    });

    it('Author objective questions + WRITTEN_RESPONSE with rubric and verify deep copy from question bank', async () => {
      // Q1: SINGLE_CHOICE (5 pts)
      const q1Res = await request(app)
        .post(`/api/v1/exams/${mixedExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'Which protocol operates at the Transport Layer?',
          question_type: QuestionType.SINGLE_CHOICE,
          points: 5,
          options: [
            { option_text: 'TCP', is_correct: true, explanation: 'TCP is L4 Transport.' },
            { option_text: 'ARP', is_correct: false, explanation: 'ARP resolves MACs.' },
          ],
        });
      expect(q1Res.status).toBe(201);
      scQuestionId = q1Res.body.id;
      scCorrectOptId = q1Res.body.options.find((o: { is_correct: boolean }) => o.is_correct).id;
      scWrongOptId = q1Res.body.options.find((o: { is_correct: boolean }) => !o.is_correct).id;

      // Q2: TRUE_FALSE (5 pts)
      const q2Res = await request(app)
        .post(`/api/v1/exams/${mixedExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'PostgreSQL ACID transactions provide serializable isolation levels.',
          question_type: QuestionType.TRUE_FALSE,
          points: 5,
          options: [
            { option_text: 'True', is_correct: true, explanation: 'Postgres supports SSI.' },
            { option_text: 'False', is_correct: false },
          ],
        });
      expect(q2Res.status).toBe(201);
      tfQuestionId = q2Res.body.id;
      tfCorrectOptId = q2Res.body.options.find((o: { is_correct: boolean }) => o.is_correct).id;

      // Q3: MULTIPLE_CHOICE (6 pts, 2 correct out of 4)
      const q3Res = await request(app)
        .post(`/api/v1/exams/${mixedExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'Select all ACID properties in database systems.',
          question_type: QuestionType.MULTIPLE_CHOICE,
          points: 6,
          options: [
            { option_text: 'Atomicity', is_correct: true, explanation: 'All or nothing.' },
            { option_text: 'Isolation', is_correct: true, explanation: 'Concurrency control.' },
            { option_text: 'Partitioning', is_correct: false },
            { option_text: 'Broadcasting', is_correct: false },
          ],
        });
      expect(q3Res.status).toBe(201);
      mcQuestionId = q3Res.body.id;
      const mcOpts = q3Res.body.options as Array<{ id: string; option_text: string }>;
      mcOptCorrect1Id = mcOpts.find(o => o.option_text === 'Atomicity')!.id;
      _mcOptCorrect2Id = mcOpts.find(o => o.option_text === 'Isolation')!.id;
      mcOptWrong1Id = mcOpts.find(o => o.option_text === 'Partitioning')!.id;
      mcOptWrong2Id = mcOpts.find(o => o.option_text === 'Broadcasting')!.id;

      // Q4 in bankSourceExamId: WRITTEN_RESPONSE (10 pts) -> import into mixedExamId
      const srcWrittenRes = await request(app)
        .post(`/api/v1/exams/${bankSourceExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'Explain how row-level FOR UPDATE locking prevents lost updates.',
          question_type: QuestionType.WRITTEN_RESPONSE,
          points: 10,
          options: [],
          max_answer_length: 200,
          response_instructions: 'Provide a concise 2-3 sentence explanation.',
          grading_rubric: 'Must mention pessimistic lock, serialization, and waiting transaction.',
        });
      expect(srcWrittenRes.status).toBe(201);
      expect(srcWrittenRes.body.grading_rubric).toContain('pessimistic lock');
      bankWrittenQId = srcWrittenRes.body.id;

      const importRes = await request(app)
        .post(`/api/v1/exams/${mixedExamId}/questions/import`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ question_ids: [bankWrittenQId] });
      expect(importRes.status).toBe(201);
      expect(importRes.body.imported).toHaveLength(1);
      writtenQuestionId = importRes.body.imported[0].id;
      expect(importRes.body.imported[0].id).not.toBe(bankWrittenQId);
      expect(importRes.body.imported[0].grading_rubric).toContain('pessimistic lock');
      expect(importRes.body.imported[0].max_answer_length).toBe(200);

      // Assign both students & publish exam
      const assignRes = await request(app)
        .post(`/api/v1/exams/${mixedExamId}/assignments`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ student_ids: [student1Id, student2Id] });
      expect(assignRes.status).toBe(200);

      const pubRes = await request(app)
        .post(`/api/v1/exams/${mixedExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({});
      expect(pubRes.status).toBe(200);
    });
  });

  describe('2. Student Attempt Taking, Written Autosave & Objective Auto-Grading', () => {
    it('Student 1 sees written instructions/length limit without rubric/keys, autosaves partial-credit & written answers, and submits', async () => {
      const startRes = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ exam_id: mixedExamId });
      expect(startRes.status).toBe(201);
      student1AttemptId = startRes.body.data.id;

      const rawJson = JSON.stringify(startRes.body.data);
      expect(rawJson).not.toContain('pessimistic lock');
      expect(rawJson).not.toContain('"grading_rubric"');
      expect(rawJson).not.toContain('"is_correct"');
      expect(rawJson).not.toContain('"explanation"');

      const wQ = startRes.body.data.questions.find(
        (q: { id: string }) => q.id === writtenQuestionId
      );
      expect(wQ.max_answer_length).toBe(200);
      expect(wQ.response_instructions).toContain('concise');

      // Type mismatch guards
      const textOnObj = await request(app)
        .put(`/api/v1/attempts/${student1AttemptId}/answers/${scQuestionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [], text_answer: 'Wrong field' });
      expect(textOnObj.status).toBe(400);

      const optsOnWritten = await request(app)
        .put(`/api/v1/attempts/${student1AttemptId}/answers/${writtenQuestionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [scCorrectOptId] });
      expect(optsOnWritten.status).toBe(400);

      // Over-max length guard (>200 chars)
      const tooLongRes = await request(app)
        .put(`/api/v1/attempts/${student1AttemptId}/answers/${writtenQuestionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [], text_answer: 'x'.repeat(201) });
      expect(tooLongRes.status).toBe(400);
      expect(tooLongRes.body.error.code).toBe('ANSWER_TOO_LONG');

      // Save objective answers:
      // SC correct -> 5.00
      await request(app)
        .put(`/api/v1/attempts/${student1AttemptId}/answers/${scQuestionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [scCorrectOptId] })
        .expect(200);

      // TF correct -> 5.00
      await request(app)
        .put(`/api/v1/attempts/${student1AttemptId}/answers/${tfQuestionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [tfCorrectOptId] })
        .expect(200);

      // MC partial credit: 1 correct, 0 incorrect out of 2 -> (1 - 0)/2 * 6 = 3.00
      await request(app)
        .put(`/api/v1/attempts/${student1AttemptId}/answers/${mcQuestionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [mcOptCorrect1Id] })
        .expect(200);

      // Written response
      await request(app)
        .put(`/api/v1/attempts/${student1AttemptId}/answers/${writtenQuestionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [],
          text_answer:
            'FOR UPDATE acquires a row lock until commit, forcing concurrent updates to serialize.',
        })
        .expect(200);

      // Recovery GET returns saved_text_answers
      const recRes = await request(app)
        .get(`/api/v1/attempts/${student1AttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(recRes.status).toBe(200);
      expect(recRes.body.data.saved_text_answers[writtenQuestionId]).toContain(
        'FOR UPDATE acquires a row lock'
      );

      // Submit
      const subRes = await request(app)
        .post(`/api/v1/attempts/${student1AttemptId}/submit`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ confirm: true });
      expect(subRes.status).toBe(200);
      expect(subRes.body.data.status).toBe(ExamAttemptStatus.SUBMITTED);
      expect(subRes.body.data.answered_count).toBe(4);
    });

    it('Student 2 MC floor at 0.00 (1 correct - 2 wrong) + Worker auto-submit immediate objective grading', async () => {
      const startRes = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student2Token}`)
        .send({ exam_id: mixedExamId });
      expect(startRes.status).toBe(201);
      student2AttemptId = startRes.body.data.id;

      // SC wrong -> 0.00
      await request(app)
        .put(`/api/v1/attempts/${student2AttemptId}/answers/${scQuestionId}`)
        .set('Authorization', `Bearer ${student2Token}`)
        .send({ selected_options: [scWrongOptId] })
        .expect(200);

      // TF unanswered -> 0.00
      // MC: 1 correct + 2 incorrect -> (1 - 2)/2 * 6 = -3.00 => floored at 0.00
      await request(app)
        .put(`/api/v1/attempts/${student2AttemptId}/answers/${mcQuestionId}`)
        .set('Authorization', `Bearer ${student2Token}`)
        .send({ selected_options: [mcOptCorrect1Id, mcOptWrong1Id, mcOptWrong2Id] })
        .expect(200);

      // Expire student2Attempt past +15s grace window and trigger background worker
      await pool.query(
        `
        UPDATE exam_attempts
        SET started_at = NOW() - INTERVAL '60 minutes',
            expires_at = NOW() - INTERVAL '25 seconds'
        WHERE id = $1;
      `,
        [student2AttemptId]
      );

      const worker = new AttemptAutoSubmitWorker();
      const swept = await worker.sweep();
      expect(swept).toBeGreaterThanOrEqual(1);

      // Verify PostgreSQL auto-graded scores for Student 1 and Student 2 immediately
      const s1DetailRes = await request(app)
        .get(`/api/v1/grading/attempts/${student1AttemptId}`)
        .set('Authorization', `Bearer ${instructor1Token}`);
      expect(s1DetailRes.status).toBe(200);
      expect(s1DetailRes.body.data.max_possible_score).toBe(26);
      expect(s1DetailRes.body.data.auto_graded_score).toBe(13); // 5 + 5 + 3
      expect(s1DetailRes.body.data.manual_graded_score).toBe(0);
      expect(s1DetailRes.body.data.total_score).toBe(13);
      expect(s1DetailRes.body.data.grading_status).toBe(GradingStatus.PENDING_MANUAL);

      const s2DetailRes = await request(app)
        .get(`/api/v1/grading/attempts/${student2AttemptId}`)
        .set('Authorization', `Bearer ${instructor1Token}`);
      expect(s2DetailRes.status).toBe(200);
      expect(s2DetailRes.body.data.attempt_status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
      expect(s2DetailRes.body.data.auto_graded_score).toBe(0); // floored at 0!
      expect(s2DetailRes.body.data.grading_status).toBe(GradingStatus.PENDING_MANUAL);

      // Recalculate idempotency check
      const recalcRes = await request(app)
        .post(`/api/v1/grading/attempts/${student1AttemptId}/recalculate`)
        .set('Authorization', `Bearer ${instructor1Token}`);
      expect(recalcRes.status).toBe(200);
      expect(recalcRes.body.data.auto_graded_score).toBe(13);
      expect(
        recalcRes.body.data.answers.find(
          (a: { question_id: string }) => a.question_id === writtenQuestionId
        ).text_answer
      ).toContain('FOR UPDATE');
    });
  });

  describe('3. Manual Grading Workflow, Reopen & Publication Gatekeepers', () => {
    it('Rejects invalid scores, saves draft cleanly, blocks premature publication, and supports finalize + reopen', async () => {
      // Score out of bounds -> 400
      const negativeRes = await request(app)
        .put(`/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/draft`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: -1, feedback: 'Invalid' });
      expect(negativeRes.status).toBe(400);

      const exceedRes = await request(app)
        .post(
          `/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/finalize`
        )
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: 10.5, confirm: true });
      expect(exceedRes.status).toBe(400);

      // Save Draft 7.5/10 -> attempt enters IN_PROGRESS grading status, official manual_graded_score stays 0
      const draftRes = await request(app)
        .put(`/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/draft`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: 7.5, feedback: 'Good start, mention deadlock avoidance.' });
      expect(draftRes.status).toBe(200);
      expect(draftRes.body.data.grading_status).toBe(GradingStatus.IN_PROGRESS);
      expect(draftRes.body.data.manual_graded_score).toBe(0);

      // Premature publication blocked while manual grading is incomplete
      const prematurePubRes = await request(app)
        .post(`/api/v1/grading/exams/${mixedExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ allow_solution_review: true, confirm: true });
      expect(prematurePubRes.status).toBe(409);
      expect(prematurePubRes.body.error.code).toBe('INCOMPLETE_GRADING');

      // Finalize Student 1 written score as 8.0/10 -> 13 + 8 = 21/26 = 80.77% (PASS)
      const fin1Res = await request(app)
        .post(
          `/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/finalize`
        )
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: 8, feedback: 'Clear locking explanation.', confirm: true });
      expect(fin1Res.status).toBe(200);
      expect(fin1Res.body.data.grading_status).toBe(GradingStatus.GRADED);
      expect(fin1Res.body.data.manual_graded_score).toBe(8);
      expect(fin1Res.body.data.total_score).toBe(21);
      expect(fin1Res.body.data.is_passed).toBe(true);

      // Silent overwrite on finalized item blocked
      const overwriteRes = await request(app)
        .post(
          `/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/finalize`
        )
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: 9, feedback: 'Silent overwrite', confirm: true });
      expect(overwriteRes.status).toBe(409);
      expect(overwriteRes.body.error.code).toBe('ANSWER_GRADE_FINALIZED');

      // Reopen, revise to 9.0/10, and finalize again
      const reopenRes = await request(app)
        .post(`/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/reopen`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ reason: 'Awarding extra point for serializability clarity' });
      expect(reopenRes.status).toBe(200);
      expect(reopenRes.body.data.grading_status).toBe(GradingStatus.IN_PROGRESS);
      expect(
        reopenRes.body.data.answers.find(
          (a: { question_id: string }) => a.question_id === writtenQuestionId
        ).grading_status
      ).toBe(AnswerGradingStatus.MANUAL_DRAFT);

      const refinalizeRes = await request(app)
        .post(
          `/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/finalize`
        )
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: 9, feedback: 'Revised: excellent locking detail.', confirm: true });
      expect(refinalizeRes.status).toBe(200);
      expect(refinalizeRes.body.data.total_score).toBe(22); // 13 + 9
      const auditEventsRes = await pool.query<{ event: string }>(
        `
        SELECT diff_payload->>'event' AS event
        FROM audit_logs
        WHERE target_id = $1
          AND diff_payload->>'event' IN ('MANUAL_GRADE_FINALIZED', 'MANUAL_GRADE_REOPENED');
      `,
        [student1AttemptId]
      );
      expect(auditEventsRes.rows).toHaveLength(3); // finalize + reopen + finalize

      // Finalize Student 2 blank written score (0/10) -> total 0/26 = 0% (FAIL)
      const fin2Res = await request(app)
        .post(
          `/api/v1/grading/attempts/${student2AttemptId}/questions/${writtenQuestionId}/finalize`
        )
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: 0, feedback: 'No response provided.', confirm: true });
      expect(fin2Res.status).toBe(200);
      expect(fin2Res.body.data.grading_status).toBe(GradingStatus.GRADED);
      expect(fin2Res.body.data.total_score).toBe(0);
      expect(fin2Res.body.data.is_passed).toBe(false);
    });

    it('Unpublished results remain inaccessible to students; explicit publication unlocks access and prevents duplicate publish', async () => {
      // Unpublished check
      const listBefore = await request(app)
        .get('/api/v1/student/results')
        .set('Authorization', `Bearer ${student1Token}`);
      expect(listBefore.status).toBe(200);
      expect(listBefore.body.data).toHaveLength(0);

      const directBefore = await request(app)
        .get(`/api/v1/student/results/${student1AttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(directBefore.status).toBe(403);
      expect(directBefore.body.error.code).toBe('RESULT_NOT_PUBLISHED');

      // RBAC checks
      const stuGradebookRes = await request(app)
        .get(`/api/v1/grading/exams/${mixedExamId}/gradebook`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(stuGradebookRes.status).toBe(403);

      const otherInstRes = await request(app)
        .get(`/api/v1/grading/exams/${mixedExamId}/gradebook`)
        .set('Authorization', `Bearer ${instructor2Token}`);
      expect(otherInstRes.status).toBe(403);

      // Gradebook pagination + search
      const gbRes = await request(app)
        .get(`/api/v1/grading/exams/${mixedExamId}/gradebook?search=Alice&page=1&limit=10`)
        .set('Authorization', `Bearer ${instructor1Token}`);
      expect(gbRes.status).toBe(200);
      expect(gbRes.body.data.summary.total_submitted).toBe(2);
      expect(gbRes.body.data.summary.graded_count).toBe(2);
      expect(gbRes.body.data.summary.average_score).toBe(11); // (22 + 0) / 2
      expect(gbRes.body.data.summary.pass_rate).toBe(50);
      expect(gbRes.body.data.attempts).toHaveLength(1);

      // Publish without confirm -> 400
      const noConfirmRes = await request(app)
        .post(`/api/v1/grading/exams/${mixedExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ allow_solution_review: false, confirm: false });
      expect(noConfirmRes.status).toBe(400);

      // Publish with allow_solution_review = false
      const pubRes = await request(app)
        .post(`/api/v1/grading/exams/${mixedExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ allow_solution_review: false, confirm: true });
      expect(pubRes.status).toBe(200);
      expect(pubRes.body.data.published_attempt_count).toBe(2);

      // Duplicate publish blocked
      const dupPubRes = await request(app)
        .post(`/api/v1/grading/exams/${mixedExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ allow_solution_review: false, confirm: true });
      expect(dupPubRes.status).toBe(409);
      expect(dupPubRes.body.error.code).toBe('RESULTS_ALREADY_PUBLISHED');
    });
  });

  describe('4. Published Student Results Security, Solution Toggle & Audited Corrections', () => {
    it('Published result respects allow_solution_review=false, suppresses rubric, and blocks cross-student access', async () => {
      const listAfter = await request(app)
        .get('/api/v1/student/results')
        .set('Authorization', `Bearer ${student1Token}`);
      expect(listAfter.status).toBe(200);
      expect(listAfter.body.data).toHaveLength(1);
      expect(listAfter.body.data[0].total_score).toBe(22);

      const detailRes = await request(app)
        .get(`/api/v1/student/results/${student1AttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(detailRes.status).toBe(200);
      expect(detailRes.body.data.total_score).toBe(22);
      expect(detailRes.body.data.allow_solution_review).toBe(false);

      const serialized = JSON.stringify(detailRes.body.data);
      expect(serialized).not.toContain('grading_rubric');
      expect(serialized).not.toContain('pessimistic lock');
      // Question & option keys and explanations must be withheld when allow_solution_review=false
      const scItem = detailRes.body.data.questions.find(
        (q: { question_id: string }) => q.question_id === scQuestionId
      );
      expect(scItem.is_correct).toBeUndefined();
      expect(scItem.options[0].is_correct).toBeUndefined();
      expect(scItem.options[0].explanation).toBeUndefined();

      // Cross-student access blocked
      const crossRes = await request(app)
        .get(`/api/v1/student/results/${student1AttemptId}`)
        .set('Authorization', `Bearer ${student2Token}`);
      expect(crossRes.status).toBe(403);
    });

    it('Post-publication correction requires reason, writes immutable history, updates score, and protects attempt_grade_history from tampering', async () => {
      // Normal manual finalize blocked once published
      const blockedReopen = await request(app)
        .post(`/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/reopen`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ reason: 'Try reopen after publish' });
      expect(blockedReopen.status).toBe(409);

      // Correction without reason rejected
      const badReason = await request(app)
        .post(
          `/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/correct`
        )
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: 10, reason: 'no' });
      expect(badReason.status).toBe(400);

      // Valid post-publication correction from 9 -> 10 (total 22 -> 23)
      const correctRes = await request(app)
        .post(
          `/api/v1/grading/attempts/${student1AttemptId}/questions/${writtenQuestionId}/correct`
        )
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          score: 10,
          feedback: 'Full credit awarded after regrade request.',
          reason: 'Regrade committee confirmed student mentioned lock serialization.',
        });
      expect(correctRes.status).toBe(200);
      expect(correctRes.body.data.total_score).toBe(23);
      const correctionEntry = correctRes.body.data.history[0];
      expect(correctionEntry.action_type).toBe('POST_PUBLICATION_CORRECTION');
      expect(correctionEntry.previous_awarded_points).toBe(9);
      expect(correctionEntry.new_awarded_points).toBe(10);
      expect(correctionEntry.previous_total_score).toBe(22);
      expect(correctionEntry.new_total_score).toBe(23);

      // Student immediately sees corrected total score
      const studentUpdatedRes = await request(app)
        .get(`/api/v1/student/results/${student1AttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(studentUpdatedRes.status).toBe(200);
      expect(studentUpdatedRes.body.data.total_score).toBe(23);

      // Verify OVERRIDE_GRADE audit log persisted
      const auditCheck = await pool.query<{ action: string }>(
        `SELECT action FROM audit_logs WHERE target_id = $1 AND action = 'OVERRIDE_GRADE';`,
        [student1AttemptId]
      );
      expect(auditCheck.rows.length).toBeGreaterThanOrEqual(1);

      // Verify safe_exam_app cannot UPDATE or DELETE attempt_grade_history
      await expect(
        pool.query(`UPDATE attempt_grade_history SET reason = 'Tampered' WHERE id = $1;`, [
          correctionEntry.id,
        ])
      ).rejects.toThrow();

      await expect(
        pool.query(`DELETE FROM attempt_grade_history WHERE id = $1;`, [correctionEntry.id])
      ).rejects.toThrow();
    });
  });

  describe('5. Phase 3.6.1 — Disclosure Policy & Post-Publication Security Acceptance', () => {
    it('Withholds answer keys across ALL student endpoints even when allow_solution_review=true until explicit publication, preserves manual grades across recalculation, enforces solution disclosure ownership, and prevents duplicate corrections', async () => {
      const now = new Date();
      const startWindow = new Date(now.getTime() - 3600000).toISOString();
      const endWindow = new Date(now.getTime() + 86400000).toISOString();

      // 1. Create exam explicitly with allow_solution_review = true from creation
      const examRes = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Phase 3.6.1 Solution Disclosure Security Exam',
          description:
            'Verifies strict pre-publication withholding and post-publication disclosure.',
          duration_minutes: 30,
          passing_score: 60,
          max_attempts: 1,
          start_window: startWindow,
          end_window: endWindow,
          require_recording: false,
          require_face_detection: false,
          allow_solution_review: true,
        });
      expect(examRes.status).toBe(201);
      const secExamId = examRes.body.id;

      // 2. Add objective + written questions with explanations & private rubric
      const objQRes = await request(app)
        .post(`/api/v1/exams/${secExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'Which SQL clause acquires row-level exclusive locks?',
          question_type: QuestionType.SINGLE_CHOICE,
          points: 10,
          options: [
            {
              option_text: 'FOR UPDATE',
              is_correct: true,
              explanation: 'FOR UPDATE locks selected rows until COMMIT.',
            },
            {
              option_text: 'GROUP BY',
              is_correct: false,
              explanation: 'GROUP BY only aggregates.',
            },
          ],
        });
      expect(objQRes.status).toBe(201);
      const objQId = objQRes.body.id;
      const objCorrectOptId = objQRes.body.options.find(
        (o: { is_correct: boolean }) => o.is_correct
      ).id;

      const wrQRes = await request(app)
        .post(`/api/v1/exams/${secExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'Summarize idempotent automatic grading.',
          question_type: QuestionType.WRITTEN_RESPONSE,
          points: 10,
          options: [],
          max_answer_length: 500,
          response_instructions: 'Mention repeatable outcome and answer preservation.',
          grading_rubric: 'SECRET_P361_RUBRIC: Award credit for determinism & immutability.',
        });
      expect(wrQRes.status).toBe(201);
      const wrQId = wrQRes.body.id;

      await request(app)
        .post(`/api/v1/exams/${secExamId}/assignments`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ student_ids: [student1Id] })
        .expect(200);

      await request(app)
        .post(`/api/v1/exams/${secExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({})
        .expect(200);

      // 3. Student 1 starts, answers, and submits
      const startRes = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ exam_id: secExamId });
      expect(startRes.status).toBe(201);
      const secAttemptId = startRes.body.data.id;

      await request(app)
        .put(`/api/v1/attempts/${secAttemptId}/answers/${objQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [objCorrectOptId] })
        .expect(200);

      await request(app)
        .put(`/api/v1/attempts/${secAttemptId}/answers/${wrQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [],
          text_answer: 'Deterministic scoring without mutating student responses.',
        })
        .expect(200);

      await request(app)
        .post(`/api/v1/attempts/${secAttemptId}/submit`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ confirm: true })
        .expect(200);

      // 4. Instructor finalizes all required manual grading BEFORE publication
      const finalizeRes = await request(app)
        .post(`/api/v1/grading/attempts/${secAttemptId}/questions/${wrQId}/finalize`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ score: 8.5, feedback: 'Precise explanation.', confirm: true });
      expect(finalizeRes.status).toBe(200);
      expect(finalizeRes.body.data.total_score).toBe(18.5);
      expect(finalizeRes.body.data.grading_status).toBe(GradingStatus.GRADED);

      // Verify objective recalculation preserves finalized manual grade & feedback
      const recalcCheck = await request(app)
        .post(`/api/v1/grading/attempts/${secAttemptId}/recalculate`)
        .set('Authorization', `Bearer ${instructor1Token}`);
      expect(recalcCheck.status).toBe(200);
      expect(recalcCheck.body.data.manual_graded_score).toBe(8.5);
      expect(recalcCheck.body.data.total_score).toBe(18.5);
      expect(recalcCheck.body.data.grading_status).toBe(GradingStatus.GRADED);

      // 5 & 6. BEFORE result publication, probe EVERY student-accessible endpoint
      const preStudentEndpoints = await Promise.all([
        request(app).get('/api/v1/student/exams').set('Authorization', `Bearer ${student1Token}`),
        request(app)
          .get(`/api/v1/student/exams/${secExamId}`)
          .set('Authorization', `Bearer ${student1Token}`),
        request(app)
          .get(`/api/v1/attempts/${secAttemptId}`)
          .set('Authorization', `Bearer ${student1Token}`),
        request(app)
          .get(`/api/v1/attempts/${secAttemptId}/receipt`)
          .set('Authorization', `Bearer ${student1Token}`),
        request(app).get('/api/v1/student/results').set('Authorization', `Bearer ${student1Token}`),
      ]);

      for (const epRes of preStudentEndpoints) {
        expect(epRes.status).toBe(200);
        const bodyText = JSON.stringify(epRes.body);
        expect(bodyText).not.toContain('"is_correct"');
        expect(bodyText).not.toContain('"explanation"');
        expect(bodyText).not.toContain('"grading_rubric"');
        expect(bodyText).not.toContain('SECRET_P361_RUBRIC');
        expect(bodyText).not.toContain('FOR UPDATE locks selected rows');
        expect(bodyText).not.toContain('Precise explanation.');
        expect(bodyText).not.toContain(secAttemptId + ',"total_score"');
      }
      const listedIds = (preStudentEndpoints[4].body.data as Array<{ attempt_id: string }>).map(
        r => r.attempt_id
      );
      expect(listedIds).not.toContain(secAttemptId);

      // Direct unpublished result detail rejected with 403 even though allow_solution_review=true
      const preDetailRes = await request(app)
        .get(`/api/v1/student/results/${secAttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(preDetailRes.status).toBe(403);
      expect(preDetailRes.body.error.code).toBe('RESULT_NOT_PUBLISHED');

      // Student cannot hit instructor preview or grading endpoints
      await request(app)
        .get(`/api/v1/exams/${secExamId}/preview`)
        .set('Authorization', `Bearer ${student1Token}`)
        .expect(403);
      await request(app)
        .get(`/api/v1/grading/attempts/${secAttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .expect(403);

      // 7. Publish results with allow_solution_review = true
      const pubRes = await request(app)
        .post(`/api/v1/grading/exams/${secExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ allow_solution_review: true, confirm: true });
      expect(pubRes.status).toBe(200);
      expect(pubRes.body.data.allow_solution_review).toBe(true);

      // 8. Owning Student 1 receives permitted solution disclosure, while grading_rubric stays hidden
      const postDetailRes = await request(app)
        .get(`/api/v1/student/results/${secAttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(postDetailRes.status).toBe(200);
      expect(postDetailRes.body.data.total_score).toBe(18.5);
      expect(postDetailRes.body.data.allow_solution_review).toBe(true);
      const postJson = JSON.stringify(postDetailRes.body.data);
      expect(postJson).not.toContain('"grading_rubric"');
      expect(postJson).not.toContain('SECRET_P361_RUBRIC');

      const objItem = postDetailRes.body.data.questions.find(
        (q: { question_id: string }) => q.question_id === objQId
      );
      expect(objItem.is_correct).toBe(true);
      expect(objItem.options[0].is_correct).toBe(true);
      expect(objItem.options[0].explanation).toBe('FOR UPDATE locks selected rows until COMMIT.');

      // 9. Different student CANNOT access published result
      await request(app)
        .get(`/api/v1/student/results/${secAttemptId}`)
        .set('Authorization', `Bearer ${student2Token}`)
        .expect(403);

      // 11 & 12. Repeated post-publication correction requests do not create duplicates
      const correctionPayload = {
        score: 9.0,
        feedback: 'Regrade added 0.5 for immutability point.',
        reason: 'Approved partial regrade review by instructor',
      };
      const firstCorr = await request(app)
        .post(`/api/v1/grading/attempts/${secAttemptId}/questions/${wrQId}/correct`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send(correctionPayload);
      expect(firstCorr.status).toBe(200);
      expect(firstCorr.body.data.total_score).toBe(19);
      expect(firstCorr.body.data.history).toHaveLength(1);

      // Identical replay returns idempotent 200 without duplicating history or audit rows
      const replayCorr = await request(app)
        .post(`/api/v1/grading/attempts/${secAttemptId}/questions/${wrQId}/correct`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send(correctionPayload);
      expect(replayCorr.status).toBe(200);
      expect(replayCorr.body.data.total_score).toBe(19);
      expect(replayCorr.body.data.history).toHaveLength(1);

      // Repeated unchanged score/feedback with a different reason rejected cleanly with 400 NO_GRADE_CHANGE
      const noopDiffReason = await request(app)
        .post(`/api/v1/grading/attempts/${secAttemptId}/questions/${wrQId}/correct`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          score: 9.0,
          feedback: 'Regrade added 0.5 for immutability point.',
          reason: 'Accidental double submission with different text',
        });
      expect(noopDiffReason.status).toBe(400);
      expect(noopDiffReason.body.error.code).toBe('NO_GRADE_CHANGE');

      // Confirm DB history still has exactly 1 row and audit_logs has exactly 1 OVERRIDE_GRADE row
      const histCount = await pool.query<{ id: string }>(
        `SELECT id FROM attempt_grade_history WHERE attempt_id = $1;`,
        [secAttemptId]
      );
      expect(histCount.rows).toHaveLength(1);

      const overrideAuditCount = await pool.query<{ id: string }>(
        `SELECT id FROM audit_logs WHERE target_id = $1 AND action = 'OVERRIDE_GRADE';`,
        [secAttemptId]
      );
      expect(overrideAuditCount.rows).toHaveLength(1);

      // Student published view reflects corrected 19.00 score immediately
      const studentAfterCorr = await request(app)
        .get(`/api/v1/student/results/${secAttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(studentAfterCorr.status).toBe(200);
      expect(studentAfterCorr.body.data.total_score).toBe(19);
    });
  });
});
