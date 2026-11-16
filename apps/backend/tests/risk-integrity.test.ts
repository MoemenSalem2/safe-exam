import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'crypto';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';

describe('Behavioral Telemetry & Risk Scoring Data Integrity', () => {
  let studentId: string;
  let instructorId: string;
  let examId: string;
  let attemptId: string;

  const cleanupData = async () => {
    // Delete in reverse foreign-key dependency order using migrationPool
    await migrationPool.query(`
      DELETE FROM risk_assessment_factors 
      WHERE assessment_id IN (
        SELECT id FROM risk_assessments WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (
            SELECT id FROM users WHERE email LIKE 'test_risk_integrity_%'
          )
        )
      );
    `);
    await migrationPool.query(`
      DELETE FROM risk_assessments 
      WHERE attempt_id IN (
        SELECT id FROM exam_attempts WHERE student_id IN (
          SELECT id FROM users WHERE email LIKE 'test_risk_integrity_%'
        )
      );
    `);
    await migrationPool.query(`
      DELETE FROM attempt_events 
      WHERE attempt_id IN (
        SELECT id FROM exam_attempts WHERE student_id IN (
          SELECT id FROM users WHERE email LIKE 'test_risk_integrity_%'
        )
      );
    `);
    await migrationPool.query(`
      DELETE FROM exam_attempts 
      WHERE student_id IN (SELECT id FROM users WHERE email LIKE 'test_risk_integrity_%')
         OR exam_id IN (
           SELECT id FROM exams WHERE instructor_id IN (
             SELECT id FROM users WHERE email LIKE 'test_risk_integrity_%'
           )
         );
    `);
    await migrationPool.query(`
      DELETE FROM exams 
      WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE 'test_risk_integrity_%');
    `);
    await migrationPool.query("DELETE FROM users WHERE email LIKE 'test_risk_integrity_%'");
  };

  beforeAll(async () => {
    // Clean up test data
    await cleanupData();

    const instRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_risk_integrity_inst@example.com', 'argon2id_hash_placeholder', 'Risk', 'Instructor')
      RETURNING id;
    `);
    instructorId = instRes.rows[0].id;

    const stuRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_risk_integrity_student@example.com', 'argon2id_hash_placeholder', 'Risk', 'Student')
      RETURNING id;
    `);
    studentId = stuRes.rows[0].id;

    const examRes = await pool.query<{ id: string }>(
      `
      INSERT INTO exams (
        instructor_id, title, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES (
        $1, 'Risk Integrity Exam', 60, 50.00, 1,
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
        $1, $2, 1, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'Mozilla/5.0'
      ) RETURNING id;
    `,
      [examId, studentId]
    );
    attemptId = attRes.rows[0].id;
  });

  afterAll(async () => {
    try {
      await cleanupData();
    } finally {
      await closeDatabasePool();
    }
  });

  it('should enforce telemetry event type and duration check constraints', async () => {
    const clientEventId = crypto.randomUUID();

    // Valid event insert succeeds
    const validRes = await pool.query<{ id: string }>(
      `
      INSERT INTO attempt_events (
        attempt_id, client_event_id, seq_num, event_type, client_timestamp, duration_ms
      ) VALUES (
        $1, $2, 1, 'WINDOW_BLUR', NOW(), 1250
      ) RETURNING id;
    `,
      [attemptId, clientEventId]
    );
    expect(validRes.rows[0].id).toBeDefined();

    // Duplicate client_event_id for same attempt rejected
    let dupErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO attempt_events (
          attempt_id, client_event_id, seq_num, event_type, client_timestamp, duration_ms
        ) VALUES (
          $1, $2, 2, 'WINDOW_FOCUS', NOW(), 0
        );
      `,
        [attemptId, clientEventId]
      );
    } catch (err: unknown) {
      dupErr = err as { code?: string };
    }
    expect(dupErr?.code).toBe('23505'); // unique_violation

    // Invalid event type rejected
    let typeErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO attempt_events (
          attempt_id, client_event_id, seq_num, event_type, client_timestamp, duration_ms
        ) VALUES (
          $1, $2, 3, 'UNSUPPORTED_EVENT_TYPE', NOW(), 100
        );
      `,
        [attemptId, crypto.randomUUID()]
      );
    } catch (err: unknown) {
      typeErr = err as { code?: string };
    }
    expect(typeErr?.code).toBe('23514'); // check_violation

    // Negative duration rejected
    let durErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO attempt_events (
          attempt_id, client_event_id, seq_num, event_type, client_timestamp, duration_ms
        ) VALUES (
          $1, $2, 4, 'TAB_HIDDEN', NOW(), -500
        );
      `,
        [attemptId, crypto.randomUUID()]
      );
    } catch (err: unknown) {
      durErr = err as { code?: string };
    }
    expect(durErr?.code).toBe('23514'); // check_violation
  });

  it('should enforce common risk score bounds [0.00, 70.00] and risk bands', async () => {
    // Score > 70.00 rejected
    let overScoreErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO risk_assessments (
          attempt_id, common_risk_score, common_risk_band, telemetry_completeness,
          tab_score, clipboard_score, time_score, camera_coverage, camera_status,
          evaluation_summary
        ) VALUES (
          $1, 70.01, 'HIGH', 'COMPLETE',
          35.00, 20.00, 15.01, 'EXEMPT', 'NOT_MONITORED',
          '{}'::jsonb
        );
      `,
        [attemptId]
      );
    } catch (err: unknown) {
      overScoreErr = err as { code?: string };
    }
    expect(overScoreErr?.code).toBe('23514');

    // Invalid band rejected
    let bandErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO risk_assessments (
          attempt_id, common_risk_score, common_risk_band, telemetry_completeness,
          tab_score, clipboard_score, time_score, camera_coverage, camera_status,
          evaluation_summary
        ) VALUES (
          $1, 25.00, 'EXTREME', 'COMPLETE',
          15.00, 5.00, 5.00, 'EXEMPT', 'NOT_MONITORED',
          '{}'::jsonb
        );
      `,
        [attemptId]
      );
    } catch (err: unknown) {
      bandErr = err as { code?: string };
    }
    expect(bandErr?.code).toBe('23514');
  });

  it('should enforce camera score limits [0.00, 30.00] and monitored consistency', async () => {
    // Monitored status with camera_score = NULL must fail
    let nullCameraErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO risk_assessments (
          attempt_id, common_risk_score, common_risk_band, telemetry_completeness,
          tab_score, clipboard_score, time_score, camera_coverage, camera_status,
          camera_score, evaluation_summary
        ) VALUES (
          $1, 20.00, 'LOW', 'COMPLETE',
          10.00, 5.00, 5.00, 'AVAILABLE', 'MONITORED',
          NULL, '{}'::jsonb
        );
      `,
        [attemptId]
      );
    } catch (err: unknown) {
      nullCameraErr = err as { code?: string };
    }
    expect(nullCameraErr?.code).toBe('23514');

    // Camera score > 30.00 must fail
    let overCameraErr: { code?: string } | null = null;
    try {
      await pool.query(
        `
        INSERT INTO risk_assessments (
          attempt_id, common_risk_score, common_risk_band, telemetry_completeness,
          tab_score, clipboard_score, time_score, camera_coverage, camera_status,
          camera_score, evaluation_summary
        ) VALUES (
          $1, 20.00, 'LOW', 'COMPLETE',
          10.00, 5.00, 5.00, 'AVAILABLE', 'MONITORED',
          30.01, '{}'::jsonb
        );
      `,
        [attemptId]
      );
    } catch (err: unknown) {
      overCameraErr = err as { code?: string };
    }
    expect(overCameraErr?.code).toBe('23514');

    // Valid combined assessment succeeds
    const validAssessmentRes = await pool.query<{ id: string }>(
      `
      INSERT INTO risk_assessments (
        attempt_id, common_risk_score, common_risk_band, telemetry_completeness,
        tab_score, clipboard_score, time_score, camera_coverage, camera_status,
        camera_score, camera_risk_band, reference_composite_score, evaluation_summary
      ) VALUES (
        $1, 20.00, 'LOW', 'COMPLETE',
        10.00, 5.00, 5.00, 'AVAILABLE', 'MONITORED',
        15.00, 'LOW', 35.00, '{"note": "Normal behavior"}'::jsonb
      ) RETURNING id;
    `,
      [attemptId]
    );
    expect(validAssessmentRes.rows[0].id).toBeDefined();
  });
});
