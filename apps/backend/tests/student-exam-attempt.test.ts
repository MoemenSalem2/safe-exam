import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { sweepExpiredAttempts } from '../src/modules/attempt/attempt.worker.js';
import { Role, QuestionType, ExamAttemptStatus } from '@safe-exam/shared';

describe('Phase 3.5 — Student Examination Attempt Management Integration Test Suite', () => {
  const app = createApp();

  const testPrefix = 'p35_test_';
  const testPassword = 'Password123!@#Test';

  let instructorId: string;
  let instructorToken: string;

  let student1Id: string;
  let student1Token: string;

  let student2Id: string;
  let student2Token: string;

  let publishedExamId: string;
  let draftExamId: string;
  let closedExamId: string;
  let singleChoiceQId: string;
  let singleChoiceOpt1Id: string;
  let singleChoiceOpt2Id: string;
  let multiChoiceQId: string;
  let multiChoiceOpt1Id: string;
  let multiChoiceOpt2Id: string;
  let trueFalseQId: string;
  let _trueFalseOptTrueId: string;
  let trueFalseOptFalseId: string;

  const cleanupTestData = async () => {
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
      // eslint-disable-next-line no-console
      console.error('Cleanup error:', err);
    }
  };

  const createTestUser = async (email: string, role: Role, firstName: string, lastName: string) => {
    const passwordHash = await argon2.hash(testPassword, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });

    const userRes = await migrationPool.query<{ id: string; email: string }>(
      `
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
      VALUES ($1, $2, $3, $4, TRUE, 1)
      RETURNING id, email;
    `,
      [email, passwordHash, firstName, lastName]
    );

    const userId = userRes.rows[0].id;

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

    return { id: userId, email, token };
  };

  beforeAll(async () => {
    await cleanupTestData();

    // 1. Create Instructor
    const inst = await createTestUser(
      `${testPrefix}prof@university.edu`,
      Role.INSTRUCTOR,
      'Edsger',
      'Dijkstra'
    );
    instructorId = inst.id;
    instructorToken = inst.token;

    // 2. Create Student 1 & Student 2
    const s1 = await createTestUser(
      `${testPrefix}student1@student.edu`,
      Role.STUDENT,
      'Donald',
      'Knuth'
    );
    student1Id = s1.id;
    student1Token = s1.token;

    const s2 = await createTestUser(
      `${testPrefix}student2@student.edu`,
      Role.STUDENT,
      'Leslie',
      'Lamport'
    );
    student2Id = s2.id;
    student2Token = s2.token;

    // 3. Create Published Examination
    const now = new Date();
    const startWindow = new Date(now.getTime() - 3600000); // 1 hour ago
    const endWindow = new Date(now.getTime() + 86400000); // 24 hours in future

    const pubExamRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES ($1, 'Algorithms Final Assessment', 'Comprehensive algorithms test', 60, 50.00, 2, $2, $3, TRUE)
      RETURNING id;
    `,
      [instructorId, startWindow, endWindow]
    );
    publishedExamId = pubExamRes.rows[0].id;

    // 4. Create Draft Examination
    const draftExamRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES ($1, 'Unpublished Draft Exam', 'Not ready for students', 45, 50.00, 1, $2, $3, FALSE)
      RETURNING id;
    `,
      [instructorId, startWindow, endWindow]
    );
    draftExamId = draftExamRes.rows[0].id;

    // 5. Create Closed Examination
    const closedStart = new Date(now.getTime() - 7200000); // 2 hours ago
    const closedEnd = new Date(now.getTime() - 3600000); // 1 hour ago
    const closedExamRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES ($1, 'Expired Final Exam', 'Past window', 30, 50.00, 1, $2, $3, TRUE)
      RETURNING id;
    `,
      [instructorId, closedStart, closedEnd]
    );
    closedExamId = closedExamRes.rows[0].id;

    // 6. Assign Student 1 to Published and Closed exams; Student 2 is NOT assigned to Published exam
    await pool.query(
      `
      INSERT INTO exam_assignments (exam_id, student_id)
      VALUES ($1, $2), ($3, $2);
    `,
      [publishedExamId, student1Id, closedExamId]
    );

    // 7. Add Questions to Published Exam
    // Question 1: SINGLE_CHOICE
    const q1Res = await pool.query<{ id: string }>(
      `
      INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
      VALUES ($1, 1, 'What is the time complexity of binary search?', 'SINGLE_CHOICE', 5.00)
      RETURNING id;
    `,
      [publishedExamId]
    );
    singleChoiceQId = q1Res.rows[0].id;

    const opt1Res = await pool.query<{ id: string }>(
      `
      INSERT INTO answer_options (question_id, option_order, option_text, is_correct, explanation)
      VALUES 
        ($1, 1, 'O(log n)', TRUE, 'Binary search halves the search space each step.'),
        ($1, 2, 'O(n)', FALSE, 'Linear search is O(n).')
      RETURNING id;
    `,
      [singleChoiceQId]
    );
    singleChoiceOpt1Id = opt1Res.rows[0].id;
    singleChoiceOpt2Id = opt1Res.rows[1].id;

    // Question 2: MULTIPLE_CHOICE
    const q2Res = await pool.query<{ id: string }>(
      `
      INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
      VALUES ($1, 2, 'Which of the following are NP-complete problems?', 'MULTIPLE_CHOICE', 10.00)
      RETURNING id;
    `,
      [publishedExamId]
    );
    multiChoiceQId = q2Res.rows[0].id;

    const opt2Res = await pool.query<{ id: string }>(
      `
      INSERT INTO answer_options (question_id, option_order, option_text, is_correct, explanation)
      VALUES 
        ($1, 1, 'Travelling Salesperson Problem', TRUE, 'Classic NP-complete optimization problem.'),
        ($1, 2, 'Boolean Satisfiability (3-SAT)', TRUE, 'Cook-Levin theorem proved 3-SAT is NP-complete.'),
        ($1, 3, 'Merge Sort', FALSE, 'Merge sort is in P: O(n log n).')
      RETURNING id;
    `,
      [multiChoiceQId]
    );
    multiChoiceOpt1Id = opt2Res.rows[0].id;
    multiChoiceOpt2Id = opt2Res.rows[1].id;

    // Question 3: TRUE_FALSE
    const q3Res = await pool.query<{ id: string }>(
      `
      INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
      VALUES ($1, 3, 'Dijkstra algorithm handles negative edge weights correctly.', 'TRUE_FALSE', 5.00)
      RETURNING id;
    `,
      [publishedExamId]
    );
    trueFalseQId = q3Res.rows[0].id;

    const opt3Res = await pool.query<{ id: string }>(
      `
      INSERT INTO answer_options (question_id, option_order, option_text, is_correct, explanation)
      VALUES 
        ($1, 1, 'True', FALSE, 'Dijkstra fails with negative edge weights; use Bellman-Ford.'),
        ($1, 2, 'False', TRUE, 'Correct: negative edges require Bellman-Ford or SPFA.')
      RETURNING id;
    `,
      [trueFalseQId]
    );
    _trueFalseOptTrueId = opt3Res.rows[0].id;
    trueFalseOptFalseId = opt3Res.rows[1].id;
  });

  afterAll(async () => {
    await cleanupTestData();
    await closeDatabasePool();
  });

  describe('1. Student Examination Listing & Instructions (/api/v1/student/exams)', () => {
    it('GET /api/v1/student/exams: assigned student can view their assigned exams', async () => {
      const res = await request(app)
        .get('/api/v1/student/exams')
        .set('Authorization', `Bearer ${student1Token}`);

      expect(res.status).toBe(200);
      expect(Array.isArray(res.body.data)).toBe(true);

      const published = res.body.data.find((e: { id: string }) => e.id === publishedExamId);
      expect(published).toBeDefined();
      expect(published.title).toBe('Algorithms Final Assessment');
      expect(published.total_marks).toBe(20);
      expect(published.question_count).toBe(3);
      expect(published.student_status).toBe('AVAILABLE');
      expect(published.attempts_used).toBe(0);

      // Verify draft exam is NOT present in student list
      const draft = res.body.data.find((e: { id: string }) => e.id === draftExamId);
      expect(draft).toBeUndefined();
    });

    it('GET /api/v1/student/exams: unassigned student does NOT see exam in their list', async () => {
      const res = await request(app)
        .get('/api/v1/student/exams')
        .set('Authorization', `Bearer ${student2Token}`);

      expect(res.status).toBe(200);
      const published = res.body.data.find((e: { id: string }) => e.id === publishedExamId);
      expect(published).toBeUndefined();
    });

    it('GET /api/v1/student/exams/:id: retrieves instructions and eligibility for assigned student', async () => {
      const res = await request(app)
        .get(`/api/v1/student/exams/${publishedExamId}`)
        .set('Authorization', `Bearer ${student1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.data.id).toBe(publishedExamId);
      expect(res.body.data.title).toBe('Algorithms Final Assessment');
      expect(res.body.data.is_eligible).toBe(true);
      expect(res.body.data.ineligibility_reason).toBeNull();
      expect(res.body.data.total_marks).toBe(20);
      expect(res.body.data.question_count).toBe(3);
      expect(res.body.data.question_types).toContain(QuestionType.SINGLE_CHOICE);
      expect(res.body.data.question_types).toContain(QuestionType.MULTIPLE_CHOICE);
      expect(res.body.data.question_types).toContain(QuestionType.TRUE_FALSE);
      expect(res.body.data).toHaveProperty('server_time');
    });

    it('GET /api/v1/student/exams/:id: rejects unassigned student with 404', async () => {
      const res = await request(app)
        .get(`/api/v1/student/exams/${publishedExamId}`)
        .set('Authorization', `Bearer ${student2Token}`);

      expect(res.status).toBe(404);
      expect(res.body.error.code).toBe('EXAM_NOT_FOUND');
    });

    it('GET /api/v1/student/exams/:id: reports ineligibility for closed exam', async () => {
      const res = await request(app)
        .get(`/api/v1/student/exams/${closedExamId}`)
        .set('Authorization', `Bearer ${student1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.data.is_eligible).toBe(false);
      expect(res.body.data.ineligibility_reason).toContain('closed');
    });

    it('Non-student (instructor) is rejected with 403 FORBIDDEN on student routes', async () => {
      const res = await request(app)
        .get('/api/v1/student/exams')
        .set('Authorization', `Bearer ${instructorToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('2. Examination Attempt Initialization & Idempotency (/api/v1/attempts)', () => {
    let createdAttemptId: string;

    it('POST /api/v1/attempts: rejects unassigned student with 403 EXAM_NOT_ASSIGNED', async () => {
      const res = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student2Token}`)
        .send({ exam_id: publishedExamId });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('EXAM_NOT_ASSIGNED');
    });

    it('POST /api/v1/attempts: rejects attempt on closed exam with 400 EXAM_CLOSED', async () => {
      const res = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ exam_id: closedExamId });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('EXAM_CLOSED');
    });

    it('POST /api/v1/attempts: successfully starts attempt under authoritative server clock', async () => {
      const res = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ exam_id: publishedExamId });

      expect(res.status).toBe(201);
      const attempt = res.body.data;
      expect(attempt).toHaveProperty('id');
      expect(attempt.exam_id).toBe(publishedExamId);
      expect(attempt.student_id).toBe(student1Id);
      expect(attempt.attempt_number).toBe(1);
      expect(attempt.status).toBe(ExamAttemptStatus.IN_PROGRESS);
      expect(attempt).toHaveProperty('started_at');
      expect(attempt).toHaveProperty('expires_at');
      expect(attempt).toHaveProperty('server_time');
      expect(attempt.remaining_seconds).toBeGreaterThan(0);
      expect(attempt.questions).toHaveLength(3);

      createdAttemptId = attempt.id;
    });

    it('Question Confidentiality: student attempt payload strictly withholds answer keys & explanations', async () => {
      const res = await request(app)
        .get(`/api/v1/attempts/${createdAttemptId}`)
        .set('Authorization', `Bearer ${student1Token}`);

      expect(res.status).toBe(200);
      const payloadStr = JSON.stringify(res.body.data);

      // Verify that correct answer flags and explanations never leak
      expect(payloadStr).not.toContain('is_correct');
      expect(payloadStr).not.toContain('explanation');
      expect(payloadStr).not.toContain('Binary search halves');
      expect(payloadStr).not.toContain('Cook-Levin theorem');
    });

    it('POST /api/v1/attempts: duplicate start request returns existing active attempt idempotently', async () => {
      const res = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ exam_id: publishedExamId });

      // Returns 200 or 201 with the exact same active attempt ID
      expect(res.body.data.id).toBe(createdAttemptId);
      expect(res.body.data.attempt_number).toBe(1);
      expect(res.body.data.status).toBe(ExamAttemptStatus.IN_PROGRESS);
    });

    it('GET /api/v1/attempts/:id: unauthorized student cannot access another student attempt', async () => {
      const res = await request(app)
        .get(`/api/v1/attempts/${createdAttemptId}`)
        .set('Authorization', `Bearer ${student2Token}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('3. Answer Autosave & Concurrency Integrity', () => {
    let activeAttemptId: string;

    beforeAll(async () => {
      // Fetch current active attempt
      const res = await request(app)
        .get(`/api/v1/student/exams/${publishedExamId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      activeAttemptId = res.body.data.active_attempt_id;
    });

    it('PUT /api/v1/attempts/:id/answers/:questionId: autosaves SINGLE_CHOICE answer', async () => {
      const res = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [singleChoiceOpt1Id],
          client_timestamp: new Date().toISOString(),
        });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('SAVED');
      expect(res.body.data.question_id).toBe(singleChoiceQId);

      // Verify in PostgreSQL
      const dbRes = await pool.query<{ selected_options: string[] }>(
        `
        SELECT selected_options FROM attempt_answers
        WHERE attempt_id = $1 AND question_id = $2;
      `,
        [activeAttemptId, singleChoiceQId]
      );
      expect(dbRes.rows).toHaveLength(1);
      expect(dbRes.rows[0].selected_options).toEqual([singleChoiceOpt1Id]);
    });

    it('PUT /api/v1/attempts/:id/answers/:questionId: autosaves MULTIPLE_CHOICE answer', async () => {
      const res = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${multiChoiceQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [multiChoiceOpt1Id, multiChoiceOpt2Id],
          client_timestamp: new Date().toISOString(),
        });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('SAVED');

      const dbRes = await pool.query<{ selected_options: string[] }>(
        `
        SELECT selected_options FROM attempt_answers
        WHERE attempt_id = $1 AND question_id = $2;
      `,
        [activeAttemptId, multiChoiceQId]
      );
      expect(dbRes.rows[0].selected_options).toEqual([multiChoiceOpt1Id, multiChoiceOpt2Id]);
    });

    it('PUT /api/v1/attempts/:id/answers/:questionId: autosaves TRUE_FALSE answer', async () => {
      const res = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${trueFalseQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [trueFalseOptFalseId],
          client_timestamp: new Date().toISOString(),
        });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe('SAVED');
    });

    it('PUT /api/v1/attempts/:id/answers/:questionId: updates an existing saved answer', async () => {
      const res = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [singleChoiceOpt2Id],
          client_timestamp: new Date(Date.now() + 5000).toISOString(),
        });

      expect(res.status).toBe(200);

      const dbRes = await pool.query<{ selected_options: string[] }>(
        `
        SELECT selected_options FROM attempt_answers
        WHERE attempt_id = $1 AND question_id = $2;
      `,
        [activeAttemptId, singleChoiceQId]
      );
      expect(dbRes.rows[0].selected_options).toEqual([singleChoiceOpt2Id]);
    });

    it('Concurrency & Ordering: enforces server-authoritative revision control (expected_version)', async () => {
      // Current answer in DB is version 2 with [singleChoiceOpt2Id]
      // 1. Updating with current version 2 succeeds and increments version to 3
      const validUpdateRes = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [singleChoiceOpt1Id],
          expected_version: 2,
        });

      expect(validUpdateRes.status).toBe(200);
      expect(validUpdateRes.body.data.version).toBe(3);

      // 2. A stale request with expected_version: 2 (when current is 3) with different options is rejected with 409
      const staleRes = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [singleChoiceOpt2Id],
          expected_version: 2,
        });

      expect(staleRes.status).toBe(409);
      expect(staleRes.body.error.code).toBe('ANSWER_VERSION_CONFLICT');
      expect(staleRes.body.error.details.current_version).toBe(3);

      // 3. Verify the database answer was preserved and NOT overwritten by the stale payload
      const dbRes = await pool.query<{ selected_options: string[]; version: number }>(
        `
        SELECT selected_options, version FROM attempt_answers
        WHERE attempt_id = $1 AND question_id = $2;
      `,
        [activeAttemptId, singleChoiceQId]
      );
      expect(dbRes.rows[0].selected_options).toEqual([singleChoiceOpt1Id]);
      expect(dbRes.rows[0].version).toBe(3);

      // 4. Idempotent retry: stale expected_version (e.g. dropped network response) but matching options succeeds idempotently
      const idempotentRes = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [singleChoiceOpt1Id],
          expected_version: 2,
        });

      expect(idempotentRes.status).toBe(200);
      expect(idempotentRes.body.data.version).toBe(3);
    });

    it('Rejects invalid option IDs not belonging to the question', async () => {
      const res = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [multiChoiceOpt1Id], // Belongs to question 2, not question 1
          client_timestamp: new Date().toISOString(),
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('INVALID_OPTIONS');
    });

    it('Rejects unauthorized student modifying another student answer', async () => {
      const res = await request(app)
        .put(`/api/v1/attempts/${activeAttemptId}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student2Token}`)
        .send({
          selected_options: [singleChoiceOpt1Id],
          client_timestamp: new Date().toISOString(),
        });

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
    });
  });

  describe('4. Attempt Recovery & Browser Reload Simulation', () => {
    it('GET /api/v1/attempts/:id: recovers attempt with all saved answers and accurate remaining time', async () => {
      const resAssigned = await request(app)
        .get(`/api/v1/student/exams/${publishedExamId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      const activeId = resAssigned.body.data.active_attempt_id;

      const res = await request(app)
        .get(`/api/v1/attempts/${activeId}`)
        .set('Authorization', `Bearer ${student1Token}`);

      expect(res.status).toBe(200);
      const attempt = res.body.data;
      expect(attempt.id).toBe(activeId);
      expect(attempt.status).toBe(ExamAttemptStatus.IN_PROGRESS);
      expect(attempt.remaining_seconds).toBeGreaterThan(0);

      // Check saved answers map is properly populated
      expect(attempt.saved_answers).toHaveProperty(singleChoiceQId);
      expect(attempt.saved_answers[singleChoiceQId]).toEqual([singleChoiceOpt1Id]);
      expect(attempt.saved_answers).toHaveProperty(multiChoiceQId);
      expect(attempt.saved_answers[multiChoiceQId]).toEqual([multiChoiceOpt1Id, multiChoiceOpt2Id]);
      expect(attempt.saved_answers).toHaveProperty(trueFalseQId);
      expect(attempt.saved_answers[trueFalseQId]).toEqual([trueFalseOptFalseId]);
    });
  });

  describe('5. Manual Submission & Finalization (/api/v1/attempts/:id/submit)', () => {
    let attemptToSubmit: string;

    beforeAll(async () => {
      const resAssigned = await request(app)
        .get(`/api/v1/student/exams/${publishedExamId}`)
        .set('Authorization', `Bearer ${student1Token}`);
      attemptToSubmit = resAssigned.body.data.active_attempt_id;
    });

    it('POST /api/v1/attempts/:id/submit: successfully submits attempt and returns receipt', async () => {
      const res = await request(app)
        .post(`/api/v1/attempts/${attemptToSubmit}/submit`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ confirm: true });

      expect(res.status).toBe(200);
      const receipt = res.body.data;
      expect(receipt.attempt_id).toBe(attemptToSubmit);
      expect(receipt.exam_id).toBe(publishedExamId);
      expect(receipt.status).toBe(ExamAttemptStatus.SUBMITTED);
      expect(receipt.answered_count).toBe(3);
      expect(receipt.total_questions).toBe(3);
      expect(receipt).toHaveProperty('submitted_at');

      // Verify PostgreSQL state
      const dbRes = await pool.query<{ status: string; submitted_at: Date }>(
        `
        SELECT status, submitted_at FROM exam_attempts WHERE id = $1;
      `,
        [attemptToSubmit]
      );
      expect(dbRes.rows[0].status).toBe(ExamAttemptStatus.SUBMITTED);
      expect(dbRes.rows[0].submitted_at).not.toBeNull();
    });

    it('Idempotent Submission: repeating submit returns the same receipt without error', async () => {
      const res = await request(app)
        .post(`/api/v1/attempts/${attemptToSubmit}/submit`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ confirm: true });

      expect(res.status).toBe(200);
      expect(res.body.data.attempt_id).toBe(attemptToSubmit);
      expect(res.body.data.status).toBe(ExamAttemptStatus.SUBMITTED);
    });

    it('GET /api/v1/attempts/:id/receipt: retrieves official submission receipt', async () => {
      const res = await request(app)
        .get(`/api/v1/attempts/${attemptToSubmit}/receipt`)
        .set('Authorization', `Bearer ${student1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.data.attempt_id).toBe(attemptToSubmit);
      expect(res.body.data.status).toBe(ExamAttemptStatus.SUBMITTED);
    });

    it('Immutability: cannot save answers after submission', async () => {
      const res = await request(app)
        .put(`/api/v1/attempts/${attemptToSubmit}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({
          selected_options: [singleChoiceOpt2Id],
          client_timestamp: new Date().toISOString(),
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('ATTEMPT_CONCLUDED');
    });
  });

  describe('6. Second Attempt Allowance & Max Attempts Enforced', () => {
    let secondAttemptId: string;

    it('Student can start attempt #2 when max_attempts = 2', async () => {
      const res = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ exam_id: publishedExamId });

      expect(res.status).toBe(201);
      expect(res.body.data.attempt_number).toBe(2);
      expect(res.body.data.status).toBe(ExamAttemptStatus.IN_PROGRESS);
      secondAttemptId = res.body.data.id;
    });

    it('Submits attempt #2', async () => {
      const res = await request(app)
        .post(`/api/v1/attempts/${secondAttemptId}/submit`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ confirm: true });

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe(ExamAttemptStatus.SUBMITTED);
    });

    it('Rejects attempt #3 when max_attempts = 2 with MAX_ATTEMPTS_EXCEEDED', async () => {
      const res = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ exam_id: publishedExamId });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('MAX_ATTEMPTS_EXCEEDED');
    });

    it('Student dashboard reports COMPLETED when all attempts are exhausted', async () => {
      const res = await request(app)
        .get('/api/v1/student/exams')
        .set('Authorization', `Bearer ${student1Token}`);

      const exam = res.body.data.find((e: { id: string }) => e.id === publishedExamId);
      expect(exam.attempts_used).toBe(2);
      expect(exam.student_status).toBe('COMPLETED');
    });
  });

  describe('7. Server-Side Automatic Expiration & Auto-Submit Worker', () => {
    let expiredAttemptId: string;
    let workerExamId: string;
    let workerQuestionId: string;
    let workerOptId: string;

    beforeAll(async () => {
      // Create a dedicated exam for student 2 with 10 max attempts
      const now = new Date();
      const examRes = await pool.query<{ id: string }>(
        `
        INSERT INTO exams (
          instructor_id, title, description, duration_minutes, passing_score, max_attempts,
          start_window, end_window, is_published
        ) VALUES ($1, 'Worker Auto-Submit Test Exam', 'Tests automatic expiration', 10, 50.00, 10, $2, $3, TRUE)
        RETURNING id;
      `,
        [instructorId, new Date(now.getTime() - 3600000), new Date(now.getTime() + 86400000)]
      );
      workerExamId = examRes.rows[0].id;

      // Assign student 2
      await pool.query(
        `
        INSERT INTO exam_assignments (exam_id, student_id)
        VALUES ($1, $2);
      `,
        [workerExamId, student2Id]
      );

      // Add a question and options
      const qRes = await pool.query<{ id: string }>(
        `
        INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
        VALUES ($1, 1, 'Auto-submit question?', 'TRUE_FALSE', 10.00)
        RETURNING id;
      `,
        [workerExamId]
      );
      workerQuestionId = qRes.rows[0].id;

      const optRes = await pool.query<{ id: string }>(
        `
        INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
        VALUES ($1, 1, 'True', TRUE), ($1, 2, 'False', FALSE)
        RETURNING id;
      `,
        [workerQuestionId]
      );
      workerOptId = optRes.rows[0].id;

      // Start attempt for student 2
      const startRes = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student2Token}`)
        .send({ exam_id: workerExamId });

      expiredAttemptId = startRes.body.data.id;

      // Manually set started_at and expires_at past the 15-second grace window (20 seconds ago) to simulate natural expiration
      await pool.query(
        `
        UPDATE exam_attempts
        SET started_at = NOW() - INTERVAL '10 minutes',
            expires_at = NOW() - INTERVAL '20 seconds'
        WHERE id = $1;
      `,
        [expiredAttemptId]
      );
    });

    it('sweepExpiredAttempts: background worker discovers expired attempt and marks AUTO_SUBMITTED', async () => {
      // Execute the sweep directly
      const count = await sweepExpiredAttempts();
      expect(count).toBeGreaterThanOrEqual(1);

      // Verify PostgreSQL state
      const dbRes = await pool.query<{ status: string; submitted_at: Date }>(
        `
        SELECT status, submitted_at FROM exam_attempts WHERE id = $1;
      `,
        [expiredAttemptId]
      );

      expect(dbRes.rows[0].status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
      expect(dbRes.rows[0].submitted_at).not.toBeNull();
    });

    it('Subsequent sweep on already finalized attempts is idempotent', async () => {
      const secondSweepCount = await sweepExpiredAttempts();
      // Should find 0 additional attempts for this test
      expect(secondSweepCount).toBe(0);
    });

    it('Auto-submitted attempt cannot accept new answer saves', async () => {
      const res = await request(app)
        .put(`/api/v1/attempts/${expiredAttemptId}/answers/${singleChoiceQId}`)
        .set('Authorization', `Bearer ${student2Token}`)
        .send({
          selected_options: [singleChoiceOpt1Id],
          client_timestamp: new Date().toISOString(),
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('ATTEMPT_CONCLUDED');
    });

    it('GET /api/v1/attempts/:id on auto-submitted attempt returns status AUTO_SUBMITTED', async () => {
      const res = await request(app)
        .get(`/api/v1/attempts/${expiredAttemptId}`)
        .set('Authorization', `Bearer ${student2Token}`);

      expect(res.status).toBe(200);
      expect(res.body.data.status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
      expect(res.body.data.remaining_seconds).toBe(0);
    });

    it('Deadline grace consistency: inside +15s grace window stays IN_PROGRESS across getAttempt/autosave/worker/submit', async () => {
      // Seed a fresh IN_PROGRESS attempt expired only 5 seconds ago (inside 15s grace window)
      const insertRes = await pool.query<{ id: string }>(
        `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES (
          $1, $2, 2, 'IN_PROGRESS', NOW() - INTERVAL '20 minutes', NOW() - INTERVAL '5 seconds', '127.0.0.1'::inet, 'GraceTest'
        )
        RETURNING id;
      `,
        [workerExamId, student2Id]
      );
      const graceAttemptId = insertRes.rows[0].id;

      // Worker sweep must NOT auto-submit while inside grace
      const sweepCount = await sweepExpiredAttempts();
      expect(sweepCount).toBe(0);

      // GET attempt must remain IN_PROGRESS (with remaining_seconds: 0)
      const getRes = await request(app)
        .get(`/api/v1/attempts/${graceAttemptId}`)
        .set('Authorization', `Bearer ${student2Token}`);
      expect(getRes.status).toBe(200);
      expect(getRes.body.data.status).toBe(ExamAttemptStatus.IN_PROGRESS);
      expect(getRes.body.data.remaining_seconds).toBe(0);

      // Final in-flight autosave inside grace must succeed
      const saveRes = await request(app)
        .put(`/api/v1/attempts/${graceAttemptId}/answers/${workerQuestionId}`)
        .set('Authorization', `Bearer ${student2Token}`)
        .send({ selected_options: [workerOptId] });
      expect(saveRes.status).toBe(200);

      // Manual submission inside grace must finalize as SUBMITTED
      const submitRes = await request(app)
        .post(`/api/v1/attempts/${graceAttemptId}/submit`)
        .set('Authorization', `Bearer ${student2Token}`)
        .send({ confirm: true });
      expect(submitRes.status).toBe(200);
      expect(submitRes.body.data.status).toBe(ExamAttemptStatus.SUBMITTED);
    });
  });
});
