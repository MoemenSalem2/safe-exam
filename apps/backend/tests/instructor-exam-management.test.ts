import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { Role, QuestionType, ExamStatus } from '@safe-exam/shared';

describe('Instructor Examination Management System Integration Suite', { timeout: 30000 }, () => {
  const app = createApp();
  const testPrefix = 'exam_mgmt_test_';
  const testPassword = 'InstructorPassword2026!@#';

  let instructor1Id: string;
  let instructor1Token: string;

  let _instructor2Id: string;
  let instructor2Token: string;

  let student1Id: string;
  let student1Token: string;

  let student2Id: string;

  let _adminId: string;
  let adminToken: string;

  let testDraftExamId: string;
  let testQuestionId: string;

  const cleanupTestData = async () => {
    try {
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(`
        DELETE FROM audit_logs 
        WHERE actor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

      await migrationPool.query(`
        DELETE FROM exam_assignments 
        WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%'))
           OR student_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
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
        WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%'));
      `);

      await migrationPool.query(`
        DELETE FROM exams 
        WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
      `);

      await migrationPool.query(`
        DELETE FROM user_roles 
        WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testPrefix}%');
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

    // 1. Create Instructor 1
    const inst1 = await createTestUser(
      `${testPrefix}instructor1@university.edu`,
      Role.INSTRUCTOR,
      'Alan',
      'Turing'
    );
    instructor1Id = inst1.id;
    instructor1Token = inst1.token;

    // 2. Create Instructor 2 (for authorization isolation tests)
    const inst2 = await createTestUser(
      `${testPrefix}instructor2@university.edu`,
      Role.INSTRUCTOR,
      'Ada',
      'Lovelace'
    );
    _instructor2Id = inst2.id;
    instructor2Token = inst2.token;

    // 3. Create Student 1
    const stu1 = await createTestUser(
      `${testPrefix}student1@student.university.edu`,
      Role.STUDENT,
      'Grace',
      'Hopper'
    );
    student1Id = stu1.id;
    student1Token = stu1.token;

    // 4. Create Student 2
    const stu2 = await createTestUser(
      `${testPrefix}student2@student.university.edu`,
      Role.STUDENT,
      'Claude',
      'Shannon'
    );
    student2Id = stu2.id;

    // 5. Create Administrator
    const adm = await createTestUser(
      `${testPrefix}admin@university.edu`,
      Role.ADMINISTRATOR,
      'Admin',
      'Supervisor'
    );
    _adminId = adm.id;
    adminToken = adm.token;
  });

  afterAll(async () => {
    await cleanupTestData();
    await closeDatabasePool();
  });

  describe('1. Examination Creation, Querying & Draft Lifecycle', () => {
    it('POST /api/v1/exams: successfully creates a draft examination under instructor ownership', async () => {
      const now = new Date();
      const startWindow = new Date(now.getTime() + 3600 * 1000).toISOString();
      const endWindow = new Date(now.getTime() + 86400 * 1000).toISOString();

      const res = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Advanced Computer Networks Midterm',
          description:
            'Covers transport layer protocols, congestion control, and routing algorithms.',
          duration_minutes: 90,
          passing_score: 60.0,
          max_attempts: 2,
          start_window: startWindow,
          end_window: endWindow,
          require_recording: true,
          require_face_detection: true,
        });

      expect(res.status).toBe(201);
      expect(res.body.id).toBeDefined();
      expect(res.body.title).toBe('Advanced Computer Networks Midterm');
      expect(res.body.instructor_id).toBe(instructor1Id);
      expect(res.body.is_published).toBe(false);
      expect(res.body.status).toBe(ExamStatus.DRAFT);
      expect(res.body.duration_minutes).toBe(90);
      expect(res.body.passing_score).toBe(60.0);
      expect(res.body.max_attempts).toBe(2);

      testDraftExamId = res.body.id;

      // Verify DB persistence under runtime pool
      const dbRes = await pool.query<{ title: string; is_published: boolean }>(
        'SELECT title, is_published FROM exams WHERE id = $1;',
        [testDraftExamId]
      );
      expect(dbRes.rows.length).toBe(1);
      expect(dbRes.rows[0].title).toBe('Advanced Computer Networks Midterm');
      expect(dbRes.rows[0].is_published).toBe(false);

      // Verify immutable audit log
      const auditRes = await pool.query<{ action: string; target_type: string }>(
        'SELECT action, target_type FROM audit_logs WHERE target_id = $1 AND action = $2;',
        [testDraftExamId, 'CREATE']
      );
      expect(auditRes.rows.length).toBe(1);
      expect(auditRes.rows[0].target_type).toBe('EXAM');
    });

    it('POST /api/v1/exams: rejects invalid scheduling (end_window before start_window) with 400', async () => {
      const now = new Date();
      const startWindow = new Date(now.getTime() + 86400 * 1000).toISOString();
      const endWindow = new Date(now.getTime() + 3600 * 1000).toISOString(); // Earlier than start

      const res = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Invalid Schedule Exam',
          duration_minutes: 60,
          passing_score: 50.0,
          start_window: startWindow,
          end_window: endWindow,
        });

      expect(res.status).toBe(400);
      expect(res.body.error).toBeDefined();
    });

    it('POST /api/v1/exams: rejects invalid duration (< 5 or > 360 minutes) with 400', async () => {
      const now = new Date();
      const res = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Too Short Exam',
          duration_minutes: 2, // Minimum is 5
          passing_score: 50.0,
          start_window: new Date(now.getTime() + 1000).toISOString(),
          end_window: new Date(now.getTime() + 10000).toISOString(),
        });

      expect(res.status).toBe(400);
    });

    it('GET /api/v1/exams: lists exams with status filtering, search, and pagination', async () => {
      const res = await request(app)
        .get('/api/v1/exams?status=all&limit=10')
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.exams).toBeInstanceOf(Array);
      expect(res.body.stats).toBeDefined();
      expect(res.body.stats.draft_count).toBeGreaterThanOrEqual(1);
      expect(res.body.pagination).toBeDefined();

      const found = res.body.exams.find((e: { id: string }) => e.id === testDraftExamId);
      expect(found).toBeDefined();
      expect(found.title).toBe('Advanced Computer Networks Midterm');
    });

    it('GET /api/v1/exams/dashboard: returns metrics and recent activity for instructor', async () => {
      const res = await request(app)
        .get('/api/v1/exams/dashboard')
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.total).toBeGreaterThanOrEqual(1);
      expect(res.body.draft_count).toBeGreaterThanOrEqual(1);
      expect(res.body.recent_exams).toBeInstanceOf(Array);
    });

    it('GET /api/v1/exams/:id: retrieves single exam with full details', async () => {
      const res = await request(app)
        .get(`/api/v1/exams/${testDraftExamId}`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.id).toBe(testDraftExamId);
      expect(res.body.questions).toBeInstanceOf(Array);
      expect(res.body.total_points).toBe(0);
    });

    it('PUT /api/v1/exams/:id: updates draft examination attributes and increments access_version', async () => {
      const res = await request(app)
        .put(`/api/v1/exams/${testDraftExamId}`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Updated Computer Networks Midterm (CS420)',
          duration_minutes: 120,
          passing_score: 65.0,
        });

      expect(res.status).toBe(200);
      expect(res.body.title).toBe('Updated Computer Networks Midterm (CS420)');
      expect(res.body.duration_minutes).toBe(120);
      expect(res.body.passing_score).toBe(65.0);
      expect(res.body.access_version).toBe(2);
    });
  });

  describe('2. Question Management (Single Choice, Multiple Choice, True/False, Reorder)', () => {
    it('POST /api/v1/exams/:id/questions: creates a Single-Choice question with exactly 1 correct answer', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text:
            'Which transport layer protocol provides reliable, ordered data stream delivery?',
          question_type: QuestionType.SINGLE_CHOICE,
          points: 5.0,
          options: [
            { option_text: 'Transmission Control Protocol (TCP)', is_correct: true },
            { option_text: 'User Datagram Protocol (UDP)', is_correct: false },
            { option_text: 'Internet Control Message Protocol (ICMP)', is_correct: false },
            { option_text: 'Address Resolution Protocol (ARP)', is_correct: false },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.id).toBeDefined();
      expect(res.body.question_text).toContain('transport layer protocol');
      expect(res.body.question_type).toBe(QuestionType.SINGLE_CHOICE);
      expect(res.body.points).toBe(5.0);
      expect(res.body.question_order).toBe(1);
      expect(res.body.options.length).toBe(4);

      testQuestionId = res.body.id;
    });

    it('POST /api/v1/exams/:id/questions: rejects Single-Choice question with multiple correct answers', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'Invalid Single Choice question prompt',
          question_type: QuestionType.SINGLE_CHOICE,
          points: 2.0,
          options: [
            { option_text: 'Correct Choice A', is_correct: true },
            { option_text: 'Correct Choice B', is_correct: true },
            { option_text: 'Incorrect Choice C', is_correct: false },
          ],
        });

      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body.error.details || res.body.error.message)).toContain(
        'Single choice'
      );
    });

    it('POST /api/v1/exams/:id/questions: creates a Multiple-Choice question with multiple correct answers', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text:
            'Which of the following are valid application layer protocols? (Select all that apply)',
          question_type: QuestionType.MULTIPLE_CHOICE,
          points: 10.0,
          options: [
            { option_text: 'HTTP', is_correct: true },
            { option_text: 'DNS', is_correct: true },
            { option_text: 'IP', is_correct: false },
            { option_text: 'Ethernet', is_correct: false },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.question_type).toBe(QuestionType.MULTIPLE_CHOICE);
      expect(res.body.question_order).toBe(2);
      expect(res.body.options.filter((o: { is_correct: boolean }) => o.is_correct).length).toBe(2);
    });

    it('POST /api/v1/exams/:id/questions: creates a True/False question', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'UDP guarantees delivery and packet sequence preservation.',
          question_type: QuestionType.TRUE_FALSE,
          points: 3.0,
          options: [
            { option_text: 'True', is_correct: false },
            {
              option_text: 'False',
              is_correct: true,
              explanation: 'UDP is connectionless and best-effort.',
            },
          ],
        });

      expect(res.status).toBe(201);
      expect(res.body.question_type).toBe(QuestionType.TRUE_FALSE);
      expect(res.body.question_order).toBe(3);
    });

    it('PUT /api/v1/exams/:id/questions/:qid: updates question text, points, and replaces options', async () => {
      const res = await request(app)
        .put(`/api/v1/exams/${testDraftExamId}/questions/${testQuestionId}`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text:
            'Which transport layer protocol provides connection-oriented, reliable delivery?',
          question_type: QuestionType.SINGLE_CHOICE,
          points: 6.0,
          options: [
            { option_text: 'TCP (Transmission Control Protocol)', is_correct: true },
            { option_text: 'UDP', is_correct: false },
            { option_text: 'SCTP', is_correct: false },
          ],
        });

      expect(res.status).toBe(200);
      expect(res.body.points).toBe(6.0);
      expect(res.body.options.length).toBe(3);
    });

    it('PUT /api/v1/exams/:id/questions/reorder: reorders questions sequentially without uniqueness collision', async () => {
      // Current orders: q1 = order 1, q2 = order 2, q3 = order 3
      // Invert order of first two
      const examRes = await request(app)
        .get(`/api/v1/exams/${testDraftExamId}`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      const qs = examRes.body.questions;
      expect(qs.length).toBe(3);

      const reorderPayload = [
        { id: qs[0].id, order: 2 },
        { id: qs[1].id, order: 1 },
        { id: qs[2].id, order: 3 },
      ];

      const res = await request(app)
        .put(`/api/v1/exams/${testDraftExamId}/questions/reorder`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ question_orders: reorderPayload });

      expect(res.status).toBe(200);
      const reordered = res.body.questions;
      const q1Now = reordered.find((q: { id: string }) => q.id === qs[0].id);
      const q2Now = reordered.find((q: { id: string }) => q.id === qs[1].id);
      expect(q1Now.question_order).toBe(2);
      expect(q2Now.question_order).toBe(1);
    });
  });

  describe('3. Question Bank & Question Reuse', () => {
    let secondExamId: string;

    it('GET /api/v1/exams/questions/bank: retrieves authored questions across exams for reuse', async () => {
      const res = await request(app)
        .get('/api/v1/exams/questions/bank')
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.questions).toBeInstanceOf(Array);
      expect(res.body.questions.length).toBeGreaterThanOrEqual(3);
      expect(res.body.questions[0].source_exam_title).toBeDefined();
    });

    it('POST /api/v1/exams/:id/questions/import: deep copies questions into another exam without side effects', async () => {
      // 1. Create second draft exam
      const now = new Date();
      const examRes = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Computer Networks Retake Examination',
          duration_minutes: 60,
          passing_score: 50.0,
          start_window: new Date(now.getTime() + 100000).toISOString(),
          end_window: new Date(now.getTime() + 200000).toISOString(),
        });
      expect(examRes.status).toBe(201);
      secondExamId = examRes.body.id;

      // 2. Import question from first exam into second exam
      const importRes = await request(app)
        .post(`/api/v1/exams/${secondExamId}/questions/import`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ question_ids: [testQuestionId] });

      expect(importRes.status).toBe(201);
      expect(importRes.body.imported.length).toBe(1);

      const importedQ = importRes.body.imported[0];
      expect(importedQ.id).not.toBe(testQuestionId); // New independent UUID
      expect(importedQ.exam_id).toBe(secondExamId);
      expect(importedQ.question_text).toContain('transport layer protocol');
      expect(importedQ.options.length).toBe(3);

      // Verify original question in first exam is completely unmodified
      const originalCheck = await pool.query<{ id: string; exam_id: string }>(
        'SELECT id, exam_id FROM questions WHERE id = $1;',
        [testQuestionId]
      );
      expect(originalCheck.rows.length).toBe(1);
      expect(originalCheck.rows[0].exam_id).toBe(testDraftExamId);
    });

    it('DELETE /api/v1/exams/:id/questions/:qid: deletes question from second exam without affecting first exam', async () => {
      const secondExamDetails = await request(app)
        .get(`/api/v1/exams/${secondExamId}`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      const qToDelete = secondExamDetails.body.questions[0].id;

      const delRes = await request(app)
        .delete(`/api/v1/exams/${secondExamId}/questions/${qToDelete}`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(delRes.status).toBe(200);

      // Verify second exam has 0 questions
      const checkSecond = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM questions WHERE exam_id = $1;',
        [secondExamId]
      );
      expect(checkSecond.rows[0].count).toBe('0');

      // Verify first exam still has all its questions
      const checkFirst = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM questions WHERE exam_id = $1;',
        [testDraftExamId]
      );
      expect(checkFirst.rows[0].count).toBe('3');
    });
  });

  describe('4. Student Assignment & Management', () => {
    it('GET /api/v1/exams/students: searches eligible students by keyword', async () => {
      const res = await request(app)
        .get(`/api/v1/exams/students?search=${testPrefix}`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.students).toBeInstanceOf(Array);
      expect(res.body.students.length).toBe(2); // Student 1 and Student 2
      expect(res.body.students[0].email).toContain(testPrefix);
    });

    it('POST /api/v1/exams/:id/assignments: assigns students in bulk and handles duplicates idempotently', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/assignments`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ student_ids: [student1Id, student2Id] });

      expect(res.status).toBe(200);
      expect(res.body.assigned_count).toBe(2);
      expect(res.body.total_assigned).toBe(2);

      // Duplicate assignment request
      const dupRes = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/assignments`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ student_ids: [student1Id] });

      expect(dupRes.status).toBe(200);
      expect(dupRes.body.assigned_count).toBe(0); // Ignored duplicate
      expect(dupRes.body.total_assigned).toBe(2);
    });

    it('GET /api/v1/exams/:id/assignments: lists all enrolled students', async () => {
      const res = await request(app)
        .get(`/api/v1/exams/${testDraftExamId}/assignments`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.assignments.length).toBe(2);
      expect(res.body.assignments[0].email).toBeDefined();
    });

    it('DELETE /api/v1/exams/:id/assignments/:studentId: unenrolls student from examination', async () => {
      const res = await request(app)
        .delete(`/api/v1/exams/${testDraftExamId}/assignments/${student2Id}`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);

      // Verify 1 remaining assignment
      const dbCheck = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM exam_assignments WHERE exam_id = $1;',
        [testDraftExamId]
      );
      expect(dbCheck.rows[0].count).toBe('1');
    });
  });

  describe('5. Examination Preview (Read-Only Verification)', () => {
    it('GET /api/v1/exams/:id/preview: returns full exam preview without creating attempts in DB', async () => {
      const initialAttemptsRes = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM exam_attempts WHERE exam_id = $1;',
        [testDraftExamId]
      );
      const initialAttempts = parseInt(initialAttemptsRes.rows[0].count, 10);

      const res = await request(app)
        .get(`/api/v1/exams/${testDraftExamId}/preview`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.id).toBe(testDraftExamId);
      expect(res.body.questions.length).toBe(3);
      expect(res.body.total_points).toBeGreaterThan(0);

      // Verify NO exam attempt was recorded
      const finalAttemptsRes = await pool.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM exam_attempts WHERE exam_id = $1;',
        [testDraftExamId]
      );
      expect(parseInt(finalAttemptsRes.rows[0].count, 10)).toBe(initialAttempts);
    });
  });

  describe('6. Publishing, Lifecycle Freezing & Closing', () => {
    it('POST /api/v1/exams/:id/publish: publishes examination, increments version, and writes audit event', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.is_published).toBe(true);

      // Verify DB state
      const dbRes = await pool.query<{ is_published: boolean }>(
        'SELECT is_published FROM exams WHERE id = $1;',
        [testDraftExamId]
      );
      expect(dbRes.rows[0].is_published).toBe(true);

      // Verify audit log for PUBLISH
      const auditRes = await pool.query<{ action: string }>(
        'SELECT action FROM audit_logs WHERE target_id = $1 AND action = $2;',
        [testDraftExamId, 'PUBLISH']
      );
      expect(auditRes.rows.length).toBe(1);
    });

    it('LIFECYCLE FREEZE: rejects PUT /api/v1/exams/:id on published exam with 409 EXAM_LOCKED', async () => {
      const res = await request(app)
        .put(`/api/v1/exams/${testDraftExamId}`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({ title: 'Illegal Modification of Published Exam' });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EXAM_LOCKED');
    });

    it('LIFECYCLE FREEZE: rejects adding questions to published exam with 409 EXAM_LOCKED', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/questions`)
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          question_text: 'Illegal new question',
          question_type: QuestionType.SINGLE_CHOICE,
          points: 5.0,
          options: [
            { option_text: 'A', is_correct: true },
            { option_text: 'B', is_correct: false },
          ],
        });

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EXAM_LOCKED');
    });

    it('LIFECYCLE FREEZE: rejects deleting published exam with 409 EXAM_LOCKED', async () => {
      const res = await request(app)
        .delete(`/api/v1/exams/${testDraftExamId}`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('EXAM_LOCKED');
    });

    it('POST /api/v1/exams/:id/publish: rejects duplicate publishing with 409 ALREADY_PUBLISHED', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/publish`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(409);
      expect(res.body.error.code).toBe('ALREADY_PUBLISHED');
    });

    it('POST /api/v1/exams/:id/close: successfully closes an active published examination', async () => {
      const res = await request(app)
        .post(`/api/v1/exams/${testDraftExamId}/close`)
        .set('Authorization', `Bearer ${instructor1Token}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe(ExamStatus.CLOSED);

      // Verify in DB end_window <= NOW()
      const dbRes = await pool.query<{ end_window: Date }>(
        'SELECT end_window FROM exams WHERE id = $1;',
        [testDraftExamId]
      );
      expect(new Date(dbRes.rows[0].end_window).getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    });
  });

  describe('7. Security, Authorization & Ownership Invariants', () => {
    it('AUTHZ: rejects student access to instructor management endpoints with 403 FORBIDDEN', async () => {
      // 1. Student trying to list exams
      const listRes = await request(app)
        .get('/api/v1/exams')
        .set('Authorization', `Bearer ${student1Token}`);
      expect(listRes.status).toBe(403);

      // 2. Student trying to create exam
      const createRes = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ title: 'Student Attempted Exam' });
      expect(createRes.status).toBe(403);

      // 3. Student trying to preview exam
      const prevRes = await request(app)
        .get(`/api/v1/exams/${testDraftExamId}/preview`)
        .set('Authorization', `Bearer ${student1Token}`);
      expect(prevRes.status).toBe(403);
    });

    it('ISOLATION: Instructor 2 cannot view or modify Instructor 1 examination', async () => {
      // Create a private draft under Instructor 1
      const now = new Date();
      const createRes = await request(app)
        .post('/api/v1/exams')
        .set('Authorization', `Bearer ${instructor1Token}`)
        .send({
          title: 'Private Draft Exam Instructor 1',
          duration_minutes: 60,
          passing_score: 50.0,
          start_window: new Date(now.getTime() + 100000).toISOString(),
          end_window: new Date(now.getTime() + 200000).toISOString(),
        });
      const privateExamId = createRes.body.id;

      // Instructor 2 attempts GET
      const getRes = await request(app)
        .get(`/api/v1/exams/${privateExamId}`)
        .set('Authorization', `Bearer ${instructor2Token}`);
      expect(getRes.status).toBe(403);

      // Instructor 2 attempts PUT
      const putRes = await request(app)
        .put(`/api/v1/exams/${privateExamId}`)
        .set('Authorization', `Bearer ${instructor2Token}`)
        .send({ title: 'Hijacked Title' });
      expect(putRes.status).toBe(403);

      // Instructor 2 attempts DELETE
      const delRes = await request(app)
        .delete(`/api/v1/exams/${privateExamId}`)
        .set('Authorization', `Bearer ${instructor2Token}`);
      expect(delRes.status).toBe(403);
    });

    it('ADMIN PRIVILEGE: Administrator can inspect and manage examinations across instructors', async () => {
      const res = await request(app)
        .get(`/api/v1/exams/${testDraftExamId}`)
        .set('Authorization', `Bearer ${adminToken}`);

      expect(res.status).toBe(200);
      expect(res.body.id).toBe(testDraftExamId);
    });

    it('AUTHENTICATION: rejects requests missing Authorization header with 401 UNAUTHORIZED', async () => {
      const res = await request(app).get('/api/v1/exams');
      expect(res.status).toBe(401);
    });

    it('UUID VALIDATION: rejects malformed UUID path parameters with 400 VALIDATION_ERROR instead of 500', async () => {
      const badExam = await request(app)
        .get('/api/v1/exams/not-a-uuid')
        .set('Authorization', `Bearer ${instructor1Token}`);
      expect(badExam.status).toBe(400);
      expect(badExam.body.error.code).toBe('VALIDATION_ERROR');

      const badPublish = await request(app)
        .post('/api/v1/exams/undefined/publish')
        .set('Authorization', `Bearer ${instructor1Token}`);
      expect(badPublish.status).toBe(400);
      expect(badPublish.body.error.code).toBe('VALIDATION_ERROR');

      const badStudentExam = await request(app)
        .get('/api/v1/student/exams/not-a-uuid')
        .set('Authorization', `Bearer ${student1Token}`);
      expect(badStudentExam.status).toBe(400);
      expect(badStudentExam.body.error.code).toBe('VALIDATION_ERROR');
    });
  });
});
