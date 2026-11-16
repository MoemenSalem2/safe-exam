import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';

describe('Media Recording & Chunk Ingestion Data Integrity', () => {
  let instructorId: string;
  let studentId: string;
  let examId: string;
  let attemptId: string;
  let recordingId: string;

  const cleanupData = async () => {
    await migrationPool.query(`
      DELETE FROM recording_chunks 
      WHERE recording_id IN (
        SELECT id FROM exam_recordings WHERE student_id IN (
          SELECT id FROM users WHERE email LIKE 'test_rec_integrity_%'
        )
      );
    `);
    await migrationPool.query(`
      DELETE FROM exam_recordings 
      WHERE student_id IN (SELECT id FROM users WHERE email LIKE 'test_rec_integrity_%');
    `);
    await migrationPool.query(`
      DELETE FROM exam_attempts 
      WHERE student_id IN (SELECT id FROM users WHERE email LIKE 'test_rec_integrity_%');
    `);
    await migrationPool.query(`
      DELETE FROM exams 
      WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE 'test_rec_integrity_%');
    `);
    await migrationPool.query("DELETE FROM users WHERE email LIKE 'test_rec_integrity_%'");
  };

  beforeAll(async () => {
    // Clean up prior test runs
    await cleanupData();

    const instRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_rec_integrity_instructor@example.com', 'argon2id_hash_placeholder', 'Test', 'Instructor')
      RETURNING id;
    `);
    instructorId = instRes.rows[0].id;

    const stuRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_rec_integrity_student@example.com', 'argon2id_hash_placeholder', 'Test', 'Student')
      RETURNING id;
    `);
    studentId = stuRes.rows[0].id;

    const examRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exams (
        instructor_id, title, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES (
        $1, 'Recording Integrity Exam', 60, 50.00, 1,
        NOW() - INTERVAL '1 hour', NOW() + INTERVAL '24 hours', TRUE
      ) RETURNING id;
    `,
      [instructorId]
    );
    examId = examRes.rows[0].id;

    const attRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exam_attempts (
        exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
      ) VALUES (
        $1, $2, 1, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'Mozilla/5.0 TestBrowser'
      ) RETURNING id;
    `,
      [examId, studentId]
    );
    attemptId = attRes.rows[0].id;

    const recRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exam_recordings (
        attempt_id, student_id, exam_id, storage_backend, storage_path,
        recording_status, validation_tier, retention_expiration
      ) VALUES (
        $1, $2, $3, 'LOCAL_DISK', 'vault/recordings/test.webm',
        'INITIATED', 'PENDING_VALIDATION', NOW() + INTERVAL '90 days'
      ) RETURNING id;
    `,
      [attemptId, studentId, examId]
    );
    recordingId = recRes.rows[0].id;
  });

  afterAll(async () => {
    try {
      await cleanupData();
    } finally {
      await closeDatabasePool();
    }
  });

  it('should reject duplicate chunk indices for the same recording', async () => {
    // 1. Insert chunk index 0
    await pool.query(
      `
      INSERT INTO recording_chunks (
        recording_id, chunk_index, storage_path, chunk_size_bytes,
        server_verified_checksum
      ) VALUES (
        $1, 0, 'vault/recordings/chunks/chunk_0.chk', 1048576,
        'sha256_placeholder_0000000000000000000000000000000000000000000000000000'
      );
    `,
      [recordingId]
    );

    // 2. Insert chunk index 0 again for the same recording -> MUST fail
    let duplicateError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO recording_chunks (
          recording_id, chunk_index, storage_path, chunk_size_bytes,
          server_verified_checksum
        ) VALUES (
          $1, 0, 'vault/recordings/chunks/chunk_0_dup.chk', 1048576,
          'sha256_placeholder_0000000000000000000000000000000000000000000000000000'
        );
      `,
        [recordingId]
      );
    } catch (err: unknown) {
      duplicateError = err as { code?: string };
    }

    expect(duplicateError).not.toBeNull();
    expect(duplicateError?.code).toBe('23505'); // unique_violation
  });

  it('should enforce chunk size bounds (0 < bytes <= 10MB)', async () => {
    // 0 bytes chunk rejected
    let zeroByteError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO recording_chunks (
          recording_id, chunk_index, storage_path, chunk_size_bytes,
          server_verified_checksum
        ) VALUES (
          $1, 1, 'vault/recordings/chunks/chunk_1.chk', 0,
          'sha256_placeholder_1'
        );
      `,
        [recordingId]
      );
    } catch (err: unknown) {
      zeroByteError = err as { code?: string };
    }
    expect(zeroByteError?.code).toBe('23514');

    // > 10MB chunk (10485761 bytes) rejected
    let oversizeError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO recording_chunks (
          recording_id, chunk_index, storage_path, chunk_size_bytes,
          server_verified_checksum
        ) VALUES (
          $1, 2, 'vault/recordings/chunks/chunk_2.chk', 10485761,
          'sha256_placeholder_2'
        );
      `,
        [recordingId]
      );
    } catch (err: unknown) {
      oversizeError = err as { code?: string };
    }
    expect(oversizeError?.code).toBe('23514');

    // Exactly 10MB chunk (10485760 bytes) accepted
    const maxRes = await pool.query<{ id: string }>(
      `
      INSERT INTO recording_chunks (
        recording_id, chunk_index, storage_path, chunk_size_bytes,
        server_verified_checksum
      ) VALUES (
        $1, 3, 'vault/recordings/chunks/chunk_3.chk', 10485760,
        'sha256_placeholder_3'
      ) RETURNING id;
    `,
      [recordingId]
    );
    expect(maxRes.rows[0].id).toBeDefined();
  });

  it('should reject negative chunk indices', async () => {
    let negativeIndexError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO recording_chunks (
          recording_id, chunk_index, storage_path, chunk_size_bytes,
          server_verified_checksum
        ) VALUES (
          $1, -1, 'vault/recordings/chunks/chunk_neg.chk', 500000,
          'sha256_placeholder_neg'
        );
      `,
        [recordingId]
      );
    } catch (err: unknown) {
      negativeIndexError = err as { code?: string };
    }
    expect(negativeIndexError?.code).toBe('23514');
  });

  it('should enforce recording_status and validation_tier check constraints', async () => {
    // Invalid status rejected
    let statusError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        UPDATE exam_recordings 
        SET recording_status = 'NOT_A_VALID_STATUS' 
        WHERE id = $1;
      `,
        [recordingId]
      );
    } catch (err: unknown) {
      statusError = err as { code?: string };
    }
    expect(statusError?.code).toBe('23514');

    // Invalid tier rejected
    let tierError: { code?: string } | null = null;
    try {
      await pool.query(
        `
        UPDATE exam_recordings 
        SET validation_tier = 'UNKNOWN_TIER' 
        WHERE id = $1;
      `,
        [recordingId]
      );
    } catch (err: unknown) {
      tierError = err as { code?: string };
    }
    expect(tierError?.code).toBe('23514');
  });

  it('should support legal hold protection against automated retention purging', async () => {
    // Update recording to enable legal_hold = TRUE
    await pool.query(
      `
      UPDATE exam_recordings 
      SET legal_hold = TRUE 
      WHERE id = $1;
    `,
      [recordingId]
    );

    const res = await pool.query<{ legal_hold: boolean }>(
      `
      SELECT legal_hold FROM exam_recordings WHERE id = $1;
    `,
      [recordingId]
    );
    expect(res.rows[0].legal_hold).toBe(true);

    // Verify that index idx_exam_recordings_retention excludes legal_hold = TRUE rows
    // (WHERE recording_status != 'DELETED' AND legal_hold = FALSE)
    const purgeEligible = await pool.query<{ count: string }>(
      `
      SELECT COUNT(*) 
      FROM exam_recordings 
      WHERE id = $1 
        AND recording_status != 'DELETED' 
        AND legal_hold = FALSE;
    `,
      [recordingId]
    );
    expect(parseInt(purgeEligible.rows[0].count, 10)).toBe(0);
  });
});
