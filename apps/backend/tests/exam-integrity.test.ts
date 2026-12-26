import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';

describe('Examination Lifecycle & Multi-Attempt Concurrency Invariants', () => {
  let instructorId: string;
  let studentId1: string;
  let studentId2: string;
  let examId1: string;
  let examId2: string;

  const cleanupData = async () => {
    // Delete in reverse foreign-key dependency order using migrationPool (schema owner)
    await migrationPool.query(`
      DELETE FROM exam_attempts 
      WHERE student_id IN (SELECT id FROM users WHERE email LIKE 'test_exam_integrity_%')
         OR exam_id IN (
           SELECT id FROM exams WHERE instructor_id IN (
             SELECT id FROM users WHERE email LIKE 'test_exam_integrity_%'
           )
         );
    `);
    await migrationPool.query(`
      DELETE FROM exams 
      WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE 'test_exam_integrity_%');
    `);
    await migrationPool.query("DELETE FROM users WHERE email LIKE 'test_exam_integrity_%'");
  };

  beforeAll(async () => {
    await cleanupData();

    // Create test instructor
    const instRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_exam_integrity_instructor@example.com', 'argon2id_hash_placeholder', 'Test', 'Instructor')
      RETURNING id;
    `);
    instructorId = instRes.rows[0].id;

    // Create test student 1
    const stu1Res = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_exam_integrity_student1@example.com', 'argon2id_hash_placeholder', 'Test', 'Student1')
      RETURNING id;
    `);
    studentId1 = stu1Res.rows[0].id;

    // Create test student 2
    const stu2Res = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_exam_integrity_student2@example.com', 'argon2id_hash_placeholder', 'Test', 'Student2')
      RETURNING id;
    `);
    studentId2 = stu2Res.rows[0].id;

    // Create test exam 1
    const exam1Res = await pool.query<{ id: string }>(
      `
      INSERT INTO exams (
        instructor_id, title, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES (
        $1, 'Midterm Exam 1', 60, 50.00, 2,
        NOW() - INTERVAL '1 hour', NOW() + INTERVAL '24 hours', TRUE
      ) RETURNING id;
    `,
      [instructorId]
    );
    examId1 = exam1Res.rows[0].id;

    // Create test exam 2
    const exam2Res = await pool.query<{ id: string }>(
      `
      INSERT INTO exams (
        instructor_id, title, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES (
        $1, 'Midterm Exam 2', 45, 60.00, 2,
        NOW() - INTERVAL '1 hour', NOW() + INTERVAL '24 hours', TRUE
      ) RETURNING id;
    `,
      [instructorId]
    );
    examId2 = exam2Res.rows[0].id;
  });

  afterAll(async () => {
    try {
      await cleanupData();
    } finally {
      await closeDatabasePool();
    }
  });

  it('GENUINE CONCURRENCY: should serialize competing transactions on idx_one_active_attempt_per_student and reject the duplicate', async () => {
    const clientA = await pool.connect();
    const clientB = await pool.connect();

    try {
      // 1. Connection A begins a transaction
      await clientA.query('BEGIN');

      // 2. Connection B begins a transaction
      await clientB.query('BEGIN');

      // 3. Connection A inserts an IN_PROGRESS attempt for (examId1, studentId1)
      await clientA.query(
        `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES (
          $1, $2, 1, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'ClientA'
        );
      `,
        [examId1, studentId1]
      );

      // 4. Connection B attempts to insert an IN_PROGRESS attempt for the SAME student and exam.
      // In PostgreSQL, B will block waiting on A's uncommitted unique index tuple!
      let clientBFinished = false;
      let clientBError: { code?: string } | null = null;

      const clientBPromise = clientB
        .query(
          `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES (
          $1, $2, 2, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'ClientB'
        );
      `,
          [examId1, studentId1]
        )
        .then(() => {
          clientBFinished = true;
        })
        .catch((err: unknown) => {
          clientBError = err as { code?: string };
        });

      // Give event loop time to verify client B is genuinely blocked by the database
      await new Promise(resolve => setTimeout(resolve, 80));
      expect(clientBFinished).toBe(false);

      // 5. Connection A commits its transaction
      await clientA.query('COMMIT');

      // 6. Client B's query unblocks and MUST receive unique violation 23505
      await clientBPromise;
      expect(clientBError).not.toBeNull();
      expect(clientBError?.code).toBe('23505'); // unique_violation
      expect((clientBError as { constraint?: string })?.constraint).toBe(
        'idx_one_active_attempt_per_student'
      );

      await clientB.query('ROLLBACK');

      // 7. Verify exactly one active attempt exists
      const countRes = await pool.query<{ count: string }>(
        `
        SELECT COUNT(*) FROM exam_attempts 
        WHERE exam_id = $1 AND student_id = $2 AND status = 'IN_PROGRESS';
      `,
        [examId1, studentId1]
      );
      expect(parseInt(countRes.rows[0].count, 10)).toBe(1);
    } finally {
      try {
        await clientA.query('ROLLBACK');
      } catch {
        // ignore rollback errors on closed or already committed transactions
      }
      try {
        await clientB.query('ROLLBACK');
      } catch {
        // ignore rollback errors on closed or already committed transactions
      }
      clientA.release();
      clientB.release();
    }
  });

  it('GENUINE CONCURRENCY: should allow competing transaction to succeed if first transaction rolls back', async () => {
    const clientA = await pool.connect();
    const clientB = await pool.connect();

    try {
      await clientA.query('BEGIN');
      await clientB.query('BEGIN');

      // Client A inserts IN_PROGRESS attempt for studentId2
      await clientA.query(
        `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES (
          $1, $2, 1, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'ClientA'
        );
      `,
        [examId1, studentId2]
      );

      let clientBFinished = false;
      let clientBError: { code?: string } | null = null;

      const clientBPromise = clientB
        .query(
          `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES (
          $1, $2, 2, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'ClientB'
        );
      `,
          [examId1, studentId2]
        )
        .then(() => {
          clientBFinished = true;
        })
        .catch((err: unknown) => {
          clientBError = err as { code?: string };
        });

      // Verify B is blocked
      await new Promise(resolve => setTimeout(resolve, 80));
      expect(clientBFinished).toBe(false);

      // Client A rolls back!
      await clientA.query('ROLLBACK');

      // Client B unblocks and succeeds!
      await clientBPromise;
      expect(clientBError).toBeNull();
      expect(clientBFinished).toBe(true);

      await clientB.query('COMMIT');

      // Exactly one active attempt exists (Client B's attempt #2)
      const countRes = await pool.query<{ count: string }>(
        `
        SELECT COUNT(*) FROM exam_attempts 
        WHERE exam_id = $1 AND student_id = $2 AND status = 'IN_PROGRESS';
      `,
        [examId1, studentId2]
      );
      expect(parseInt(countRes.rows[0].count, 10)).toBe(1);
    } finally {
      try {
        await clientA.query('ROLLBACK');
      } catch {
        // ignore rollback errors on closed or already committed transactions
      }
      try {
        await clientB.query('ROLLBACK');
      } catch {
        // ignore rollback errors on closed or already committed transactions
      }
      clientA.release();
      clientB.release();
    }
  });

  it('should allow two concurrent active attempts for DIFFERENT exams for the same student', async () => {
    // Student 1 already has an active attempt on examId1.
    // Starting an active attempt on examId2 for student 1 MUST succeed.
    const diffExamRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exam_attempts (
        exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
      ) VALUES (
        $1, $2, 1, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '45 minutes', '127.0.0.1', 'MultiExam'
      ) RETURNING id;
    `,
      [examId2, studentId1]
    );

    expect(diffExamRes.rows[0].id).toBeDefined();

    // Verify student 1 has active attempts in both exams
    const activeRes = await pool.query<{ exam_id: string }>(
      `
      SELECT exam_id FROM exam_attempts 
      WHERE student_id = $1 AND status = 'IN_PROGRESS' 
      ORDER BY exam_id;
    `,
      [studentId1]
    );
    expect(activeRes.rows.length).toBe(2);
  });

  it('should preserve historical submitted attempts and allow subsequent retakes when attempt concludes', async () => {
    // 1. Submit attempt 1 on examId1 for student 1
    await pool.query(
      `
      UPDATE exam_attempts 
      SET status = 'SUBMITTED', submitted_at = NOW(), percentage_score = 75.00, is_passed = TRUE
      WHERE exam_id = $1 AND student_id = $2 AND status = 'IN_PROGRESS';
    `,
      [examId1, studentId1]
    );

    // 2. Verified historical submitted attempt remains in database
    const histRes = await pool.query<{ status: string; percentage_score: string }>(
      `
      SELECT status, percentage_score FROM exam_attempts 
      WHERE exam_id = $1 AND student_id = $2 AND attempt_number = 1;
    `,
      [examId1, studentId1]
    );
    expect(histRes.rows[0].status).toBe('SUBMITTED');
    expect(parseFloat(histRes.rows[0].percentage_score)).toBe(75.0);

    // 3. Initiating attempt #2 on examId1 for student 1 MUST now succeed (retake enabled by partial index)
    const retakeRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exam_attempts (
        exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
      ) VALUES (
        $1, $2, 2, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'RetakeBrowser'
      ) RETURNING id;
    `,
      [examId1, studentId1]
    );
    expect(retakeRes.rows[0].id).toBeDefined();

    // 4. Conclude attempt #2 as AUTO_SUBMITTED
    await pool.query(
      `
      UPDATE exam_attempts 
      SET status = 'AUTO_SUBMITTED', submitted_at = NOW(), percentage_score = 88.00, is_passed = TRUE
      WHERE id = $1;
    `,
      [retakeRes.rows[0].id]
    );

    // 5. Verify completed attempts do NOT remain in the partial unique index
    const activeInIndex = await pool.query<{ count: string }>(
      `
      SELECT COUNT(*) FROM exam_attempts 
      WHERE exam_id = $1 AND student_id = $2 AND status = 'IN_PROGRESS';
    `,
      [examId1, studentId1]
    );
    expect(parseInt(activeInIndex.rows[0].count, 10)).toBe(0);

    // Both historical attempts (1 and 2) are intact
    const totalAttempts = await pool.query<{ count: string }>(
      `
      SELECT COUNT(*) FROM exam_attempts 
      WHERE exam_id = $1 AND student_id = $2;
    `,
      [examId1, studentId1]
    );
    expect(parseInt(totalAttempts.rows[0].count, 10)).toBe(2);
  });

  it('should reject invalid attempt statuses via check constraint (23514)', async () => {
    let checkError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES (
          $1, $2, 99, 'ILLEGAL_STATUS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'Mozilla/5.0'
        );
      `,
        [examId1, studentId1]
      );
    } catch (err: unknown) {
      checkError = err as { code?: string };
    }

    expect(checkError).not.toBeNull();
    expect(checkError?.code).toBe('23514'); // check_violation
  });

  it('should enforce percentage score bounds [0.00, 100.00]', async () => {
    let negErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, percentage_score, started_at, expires_at, ip_address, user_agent
        ) VALUES (
          $1, $2, 10, 'SUBMITTED', -5.00, NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'Mozilla/5.0'
        );
      `,
        [examId1, studentId1]
      );
    } catch (err: unknown) {
      negErr = err as { code?: string };
    }
    expect(negErr?.code).toBe('23514');

    let overErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, percentage_score, started_at, expires_at, ip_address, user_agent
        ) VALUES (
          $1, $2, 11, 'SUBMITTED', 105.00, NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'Mozilla/5.0'
        );
      `,
        [examId1, studentId1]
      );
    } catch (err: unknown) {
      overErr = err as { code?: string };
    }
    expect(overErr?.code).toBe('23514');
  });

  it('should enforce exam scheduling window (end_window > start_window)', async () => {
    let windowError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO exams (
          instructor_id, title, duration_minutes, passing_score, max_attempts,
          start_window, end_window
        ) VALUES (
          $1, 'Invalid Window Exam', 30, 50.00, 1,
          NOW() + INTERVAL '2 hours', NOW() + INTERVAL '1 hour'
        );
      `,
        [instructorId]
      );
    } catch (err: unknown) {
      windowError = err as { code?: string };
    }

    expect(windowError).not.toBeNull();
    expect(windowError?.code).toBe('23514');
  });

  it('should enforce duration bounds [5, 360] and max attempts [1, 10]', async () => {
    let durError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO exams (
          instructor_id, title, duration_minutes, passing_score, max_attempts,
          start_window, end_window
        ) VALUES (
          $1, 'Too Short Exam', 4, 50.00, 1,
          NOW(), NOW() + INTERVAL '1 hour'
        );
      `,
        [instructorId]
      );
    } catch (err: unknown) {
      durError = err as { code?: string };
    }
    expect(durError?.code).toBe('23514');

    let attError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO exams (
          instructor_id, title, duration_minutes, passing_score, max_attempts,
          start_window, end_window
        ) VALUES (
          $1, 'Too Many Attempts Exam', 60, 50.00, 11,
          NOW(), NOW() + INTERVAL '1 hour'
        );
      `,
        [instructorId]
      );
    } catch (err: unknown) {
      attError = err as { code?: string };
    }
    expect(attError?.code).toBe('23514');
  });

  it('should verify index idx_one_active_attempt_per_student in catalog strictly matches frozen Phase 2 design', async () => {
    const res = await pool.query<{ indexname: string; indexdef: string }>(`
      SELECT indexname, indexdef FROM pg_indexes 
      WHERE tablename = 'exam_attempts' AND indexname = 'idx_one_active_attempt_per_student';
    `);
    expect(res.rows.length).toBe(1);
    expect(res.rows[0].indexname).toBe('idx_one_active_attempt_per_student');
    expect(res.rows[0].indexdef).toContain('exam_id, student_id');
    expect(res.rows[0].indexdef).toContain('IN_PROGRESS');
    expect(res.rows[0].indexdef).toContain('PAUSED_TECHNICAL_INCIDENT');
  });
});
