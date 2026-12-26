import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { escapeCsvCell, serializeCsv } from '../src/services/csv.util.js';
import { Role } from '@safe-exam/shared';

describe('Wave 2 CSV Exports & Bulk Imports Suite', { timeout: 30000 }, () => {
  const app = createApp();
  const prefix = 'wave2_csv_test_';
  const password = 'Wave2CsvPassword2026!@#';

  let adminId: string;
  let adminToken: string;
  let instructorId: string;
  let instructorToken: string;
  let otherInstructorId: string;
  let otherInstructorToken: string;
  let student1Id: string;
  let student1Email: string;
  let student1Token: string;
  let student2Id: string;
  let student2Email: string;

  let draftExamId: string;
  let publishedExamId: string;

  const cleanup = async () => {
    try {
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${prefix}%`]
      );
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM attempt_answers WHERE attempt_id IN (SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1));`,
        [`${prefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${prefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_assignments WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1)) OR student_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${prefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM answer_options WHERE question_id IN (SELECT id FROM questions WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1)));`,
        [`${prefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM questions WHERE exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1));`,
        [`${prefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${prefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM user_roles WHERE user_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${prefix}%`]
      );
      await migrationPool.query(`DELETE FROM users WHERE email LIKE $1;`, [`${prefix}%`]);
    } catch {
      // Ignore cleanup errors if test setup aborted early.
    }
  };

  async function createUser(
    email: string,
    role: Role,
    firstName: string,
    lastName: string
  ): Promise<{ id: string; token: string }> {
    const hash = await argon2.hash(password, {
      type: argon2.argon2id,
      memoryCost: 65536,
      timeCost: 3,
      parallelism: 4,
    });
    const res = await migrationPool.query<{ id: string; token_version: string }>(
      `INSERT INTO users (email, password_hash, first_name, last_name, is_active)
       VALUES ($1, $2, $3, $4, TRUE)
       RETURNING id, token_version::text;`,
      [email, hash, firstName, lastName]
    );
    const id = res.rows[0].id;
    const tokenVersion = parseInt(res.rows[0].token_version, 10);
    await migrationPool.query(
      `INSERT INTO user_roles (user_id, role_id)
       SELECT $1, id FROM roles WHERE name = $2;`,
      [id, role]
    );
    const token = authService.generateAccessToken({
      id,
      email,
      roles: [role],
      token_version: tokenVersion,
    });
    return { id, token };
  }

  beforeAll(async () => {
    await cleanup();

    const admin = await createUser(`${prefix}admin@test.local`, Role.ADMINISTRATOR, 'Admin', 'Csv');
    adminId = admin.id;
    adminToken = admin.token;

    const inst = await createUser(
      `${prefix}inst1@test.local`,
      Role.INSTRUCTOR,
      'Owner',
      'Instructor'
    );
    instructorId = inst.id;
    instructorToken = inst.token;

    const otherInst = await createUser(
      `${prefix}inst2@test.local`,
      Role.INSTRUCTOR,
      'Other',
      'Instructor'
    );
    otherInstructorId = otherInst.id;
    otherInstructorToken = otherInst.token;

    student1Email = `${prefix}student1@test.local`;
    const s1 = await createUser(student1Email, Role.STUDENT, '=SUM(1+1)', '+cmd');
    student1Id = s1.id;
    student1Token = s1.token;

    student2Email = `${prefix}student2@test.local`;
    const s2 = await createUser(student2Email, Role.STUDENT, '@alert', '-1+1');
    student2Id = s2.id;

    const start = new Date(Date.now() - 60_000).toISOString();
    const end = new Date(Date.now() + 3600_000).toISOString();

    const draftRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO exams (instructor_id, title, duration_minutes, passing_score, max_attempts, start_window, end_window, is_published)
       VALUES ($1, 'Wave 2 Draft Exam', 30, 50, 1, $2, $3, FALSE)
       RETURNING id;`,
      [instructorId, start, end]
    );
    draftExamId = draftRes.rows[0].id;

    const pubRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO exams (instructor_id, title, duration_minutes, passing_score, max_attempts, start_window, end_window, is_published)
       VALUES ($1, 'Wave 2 Published Exam', 30, 50, 1, $2, $3, TRUE)
       RETURNING id;`,
      [instructorId, start, end]
    );
    publishedExamId = pubRes.rows[0].id;

    await migrationPool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2), ($3, $2);`,
      [draftExamId, student1Id, publishedExamId]
    );

    await migrationPool.query(
      `INSERT INTO exam_attempts (
         exam_id, student_id, attempt_number, status, started_at, expires_at, submitted_at,
         auto_graded_score, manual_graded_score, total_score, max_possible_score,
         percentage_score, is_passed, grading_status, is_result_published,
         result_published_at, result_published_by, ip_address, user_agent
       ) VALUES ($1, $2, 1, 'SUBMITTED', NOW() - interval '10 min', NOW() + interval '20 min', NOW(), 8, 2, 10, 10, 100, TRUE, 'GRADED', TRUE, NOW(), $3, '127.0.0.1'::inet, 'vitest-wave2-csv');`,
      [publishedExamId, student1Id, instructorId]
    );

    await migrationPool.query(
      `INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
       VALUES ($1, 'EXAM', $2, 'CREATE', $3, '127.0.0.1'::inet);`,
      [
        adminId,
        publishedExamId,
        JSON.stringify({ event: '=FORMULA_EVENT', secret_token: 'MUST_NOT_APPEAR' }),
      ]
    );
  });

  afterAll(async () => {
    await cleanup();
    await closeDatabasePool();
  });

  it('neutralizes spreadsheet formula injection in CSV serializer', () => {
    expect(escapeCsvCell('=SUM(1+1)')).toBe("'=SUM(1+1)");
    expect(escapeCsvCell('+cmd')).toBe("'+cmd");
    expect(escapeCsvCell('@alert')).toBe("'@alert");
    expect(escapeCsvCell('-1+1')).toBe("'-1+1");
    const serialized = serializeCsv(['a', 'b'], [['=1+1', 'safe,value']]);
    expect(serialized).toBe('a,b\r\n\'=1+1,"safe,value"');
  });

  it('enforces RBAC on CSV exports and bulk imports', async () => {
    const s1Gradebook = await request(app)
      .get(`/api/v1/exams/${publishedExamId}/gradebook/export.csv`)
      .set('Authorization', `Bearer ${student1Token}`);
    expect(s1Gradebook.status).toBe(403);

    const otherInstGradebook = await request(app)
      .get(`/api/v1/exams/${publishedExamId}/gradebook/export.csv`)
      .set('Authorization', `Bearer ${otherInstructorToken}`);
    expect(otherInstGradebook.status).toBe(403);

    const instAudit = await request(app)
      .get('/api/v1/admin/audit-logs/export.csv')
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(instAudit.status).toBe(403);

    const otherInstImportQ = await request(app)
      .post(`/api/v1/exams/${draftExamId}/questions/import?dryRun=true`)
      .set('Authorization', `Bearer ${otherInstructorToken}`)
      .send({ format: 'json', content: '[]' });
    expect(otherInstImportQ.status).toBe(403);

    const otherInstImportR = await request(app)
      .post(`/api/v1/exams/${draftExamId}/enrollments/import?dryRun=true`)
      .set('Authorization', `Bearer ${otherInstructorToken}`)
      .send({ format: 'json', content: '[]' });
    expect(otherInstImportR.status).toBe(403);

    expect(otherInstructorId).toBeTruthy();
  });

  it('exports gradebook CSV with security headers and escaped formula cells', async () => {
    const res = await request(app)
      .get(`/api/v1/exams/${publishedExamId}/gradebook/export.csv`)
      .set('Authorization', `Bearer ${instructorToken}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toContain('attachment; filename="gradebook-');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');

    const lines = res.text.trim().split('\r\n');
    expect(lines[0]).toBe(
      'student_name,student_email,attempt_number,status,objective_score,manual_score,total_score,max_score,percentage,passed,submitted_at,result_published'
    );
    expect(lines[1]).toContain("'=SUM(1+1) +cmd");
    expect(lines[1]).toContain(student1Email);
    expect(lines[1]).toContain(',10,10,100,true,');
  });

  it('exports audit logs CSV with filters, escaped event keys, and omits diff_payload secrets', async () => {
    const res = await request(app)
      .get('/api/v1/admin/audit-logs/export.csv')
      .query({ actor_id: adminId, action: 'CREATE' })
      .set('Authorization', `Bearer ${adminToken}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/csv');
    expect(res.headers['content-disposition']).toBe('attachment; filename="audit-logs.csv"');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');

    expect(res.text).toContain(
      'id,created_at,actor_email,target_type,target_id,action,event_key,ip_address'
    );
    expect(res.text).toContain("'=FORMULA_EVENT");
    expect(res.text).not.toContain('MUST_NOT_APPEAR');
  });

  it('handles question bulk import dry-run, atomic rollback on error, all 4 types commit, and published 409', async () => {
    const validCsv = [
      'type,prompt,points,options_json,correct_json,instructions,max_answer_length,rubric',
      'SINGLE_CHOICE,Capital of France?,2,"[""Paris"",""Berlin""]","[0]",,,',
      'MULTIPLE_CHOICE,Select primes,3,"[""2"",""3"",""4""]","[""2"",""3""]",,,',
      'TRUE_FALSE,Earth is round?,1,"[""True"",""False""]","[0]",,,',
      'WRITTEN_RESPONSE,Explain ACID.,5,,,Write clearly,500,Check all four properties',
    ].join('\n');

    const dryRunRes = await request(app)
      .post(`/api/v1/exams/${draftExamId}/questions/import?dryRun=true`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({ format: 'csv', content: validCsv });
    expect(dryRunRes.status).toBe(200);
    expect(dryRunRes.body.total_rows).toBe(4);
    expect(dryRunRes.body.imported_count).toBe(0);
    expect(dryRunRes.body.errors).toEqual([]);

    const badJson = JSON.stringify([
      {
        question_type: 'SINGLE_CHOICE',
        question_text: 'Valid row',
        points: 1,
        options: [
          { option_text: 'A', is_correct: true },
          { option_text: 'B', is_correct: false },
        ],
      },
      {
        question_type: 'TRUE_FALSE',
        question_text: 'Invalid TF missing options',
        points: 1,
        options: [],
      },
    ]);
    const badRes = await request(app)
      .post(`/api/v1/exams/${draftExamId}/questions/import?dryRun=false`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({ format: 'json', content: badJson });
    expect(badRes.status).toBe(200);
    expect(badRes.body.imported_count).toBe(0);
    expect(badRes.body.errors.length).toBe(1);
    expect(badRes.body.errors[0].row).toBe(2);

    const afterBadCount = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM questions WHERE exam_id = $1;',
      [draftExamId]
    );
    expect(afterBadCount.rows[0].count).toBe('0');

    const commitRes = await request(app)
      .post(`/api/v1/exams/${draftExamId}/questions/import?dryRun=false`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({ format: 'csv', content: validCsv });
    expect(commitRes.status).toBe(200);
    expect(commitRes.body.total_rows).toBe(4);
    expect(commitRes.body.imported_count).toBe(4);
    expect(commitRes.body.errors).toEqual([]);

    const afterCommitCount = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM questions WHERE exam_id = $1;',
      [draftExamId]
    );
    expect(afterCommitCount.rows[0].count).toBe('4');

    const pubRes = await request(app)
      .post(`/api/v1/exams/${publishedExamId}/questions/import?dryRun=false`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({ format: 'csv', content: validCsv });
    expect(pubRes.status).toBe(409);
  });

  it('handles roster bulk import matching active students, skipping enrolled/dupes, and reporting unknown/non-students', async () => {
    const csvRoster = [
      'email',
      student1Email,
      student2Email,
      student2Email.toUpperCase(),
      `${prefix}inst2@test.local`,
      `${prefix}unknown@test.local`,
    ].join('\n');

    const dryRun = await request(app)
      .post(`/api/v1/exams/${draftExamId}/enrollments/import?dryRun=true`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({ format: 'csv', content: csvRoster });

    expect(dryRun.status).toBe(200);
    expect(dryRun.body.total_rows).toBe(5);
    expect(dryRun.body.imported_count).toBe(0);
    expect(dryRun.body.errors.length).toBe(2);

    const commit = await request(app)
      .post(`/api/v1/exams/${draftExamId}/enrollments/import?dryRun=false`)
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({ format: 'csv', content: csvRoster });

    expect(commit.status).toBe(200);
    expect(commit.body.total_rows).toBe(5);
    expect(commit.body.imported_count).toBe(1);
    expect(commit.body.skipped_count).toBe(2);
    expect(commit.body.errors.length).toBe(2);

    const enrolled = await pool.query<{ student_id: string }>(
      'SELECT student_id FROM exam_assignments WHERE exam_id = $1 AND student_id = $2;',
      [draftExamId, student2Id]
    );
    expect(enrolled.rows.length).toBe(1);
  });
});
