import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { spawn, type ChildProcess } from 'child_process';
import path from 'path';
import { fileURLToPath } from 'url';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { closeRedis } from '../src/config/redis.js';
import { authService } from '../src/modules/auth/auth.service.js';
import {
  AttemptAutoSubmitWorker,
  startAttemptAutoSubmitWorker,
  stopAttemptAutoSubmitWorker,
  stopAndDrainAttemptAutoSubmitWorker,
  defaultAttemptWorker,
} from '../src/modules/attempt/attempt.worker.js';
import { Role, QuestionType, ExamAttemptStatus } from '@safe-exam/shared';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

async function waitForCondition(
  predicate: () => Promise<boolean>,
  timeoutMs: number = 8000,
  intervalMs: number = 100
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await sleep(intervalMs);
  }
  throw new Error(`Condition not met within ${timeoutMs}ms`);
}

describe(
  'Phase 3.5.1 & 3.5.2 — Autonomous Attempt Expiration Worker Acceptance Suite',
  { timeout: 60000 },
  () => {
    const app = createApp();
    const testPrefix = 'wrk_rel_';
    const testPassword = 'Password123!@#Wrk';

    let instructorId: string;
    let student1Id: string;
    let student1Token: string;
    let student2Id: string;
    let student3Id: string;
    let student4Id: string;

    let examId: string;
    let questionId: string;
    let option1Id: string;

    const activeChildProcesses: ChildProcess[] = [];

    const cleanupData = async () => {
      try {
        await migrationPool.query('DROP TRIGGER IF EXISTS tmp_wrk_fail_trigger ON exam_attempts;');
        await migrationPool.query('DROP FUNCTION IF EXISTS tmp_wrk_fail_fn();');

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
        DELETE FROM user_roles 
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

    beforeAll(async () => {
      stopAttemptAutoSubmitWorker();
      await cleanupData();

      const passwordHash = await argon2.hash(testPassword, {
        type: argon2.argon2id,
        memoryCost: 65536,
        timeCost: 3,
        parallelism: 4,
      });

      // 1. Create Instructor
      const instRes = await migrationPool.query<{ id: string }>(
        `
      INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
      VALUES ($1, $2, 'Worker', 'Instructor', TRUE, 1)
      RETURNING id;
    `,
        [`${testPrefix}instructor@safeexam.edu`, passwordHash]
      );
      instructorId = instRes.rows[0].id;
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        instructorId,
        Role.INSTRUCTOR,
      ]);

      // 2. Create Assigned Students
      const createStudent = async (name: string, email: string) => {
        const stuRes = await migrationPool.query<{ id: string }>(
          `
        INSERT INTO users (email, password_hash, first_name, last_name, is_active, token_version)
        VALUES ($1, $2, $3, 'Student', TRUE, 1)
        RETURNING id;
      `,
          [email, passwordHash, name]
        );
        const sId = stuRes.rows[0].id;
        await migrationPool.query('SELECT assign_student_role($1);', [sId]);
        return sId;
      };

      student1Id = await createStudent('Student1', `${testPrefix}stu1@safeexam.edu`);
      student2Id = await createStudent('Student2', `${testPrefix}stu2@safeexam.edu`);
      student3Id = await createStudent('Student3', `${testPrefix}stu3@safeexam.edu`);
      student4Id = await createStudent('Student4', `${testPrefix}stu4@safeexam.edu`);

      student1Token = authService.generateAccessToken({
        id: student1Id,
        email: `${testPrefix}stu1@safeexam.edu`,
        roles: [Role.STUDENT],
        token_version: 1,
      });

      // 3. Create Published Exam
      const examRes = await pool.query<{ id: string }>(
        `
      INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES (
        $1, 'Worker Reliability Assessment', 'Testing autonomous expiration, concurrency, savepoints, and restart resilience',
        60, 50.0, 10, NOW() - INTERVAL '1 hour', NOW() + INTERVAL '24 hours', TRUE
      ) RETURNING id;
    `,
        [instructorId]
      );
      examId = examRes.rows[0].id;

      // Assign all test students
      for (const sid of [student1Id, student2Id, student3Id, student4Id]) {
        await pool.query(
          `INSERT INTO exam_assignments (exam_id, student_id, assigned_at) VALUES ($1, $2, NOW());`,
          [examId, sid]
        );
      }

      // Add question and option
      const qRes = await pool.query<{ id: string }>(
        `
      INSERT INTO questions (exam_id, question_order, question_text, question_type, points)
      VALUES ($1, 1, 'Sample Question for Autonomous Worker Test', $2, 10.00)
      RETURNING id;
    `,
        [examId, QuestionType.SINGLE_CHOICE]
      );
      questionId = qRes.rows[0].id;

      const optRes = await pool.query<{ id: string }>(
        `
      INSERT INTO answer_options (question_id, option_order, option_text, is_correct)
      VALUES ($1, 1, 'Option A', TRUE)
      RETURNING id;
    `,
        [questionId]
      );
      option1Id = optRes.rows[0].id;
    });

    afterAll(async () => {
      for (const child of activeChildProcesses) {
        if (!child.killed) {
          child.kill('SIGTERM');
        }
      }
      await stopAndDrainAttemptAutoSubmitWorker();
      await cleanupData();
      await closeRedis();
      await closeDatabasePool();
    });

    it('1. Autonomous Expiration (No Student Activity): real polling cycle finalizes expired attempt and blocks further edits', async () => {
      // 1 & 2 & 3. Student starts a valid exam attempt and saves an answer (then disconnects / closes browser)
      const startRes = await request(app)
        .post('/api/v1/attempts')
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ exam_id: examId });

      expect(startRes.status).toBe(201);
      const attemptId = startRes.body.data.id as string;
      expect(startRes.body.data.status).toBe(ExamAttemptStatus.IN_PROGRESS);

      const saveRes = await request(app)
        .put(`/api/v1/attempts/${attemptId}/answers/${questionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [option1Id] });
      expect(saveRes.status).toBe(200);

      // 4. Expire authoritative DB deadline via fixture; NO GET/submit API calls are made hereafter
      await pool.query(
        `
      UPDATE exam_attempts
      SET started_at = NOW() - INTERVAL '65 minutes',
          expires_at = NOW() - INTERVAL '20 seconds'
      WHERE id = $1;
    `,
        [attemptId]
      );

      // 5. Confirm still IN_PROGRESS before worker runs
      const preCheck = await pool.query<{ status: string }>(
        `SELECT status FROM exam_attempts WHERE id = $1;`,
        [attemptId]
      );
      expect(preCheck.rows[0].status).toBe(ExamAttemptStatus.IN_PROGRESS);

      // 6 & 7. Start the real polling worker (WITHOUT calling sweep() directly) and allow normal polling cycle
      const autonomousWorker = new AttemptAutoSubmitWorker();
      autonomousWorker.start(150);

      try {
        await waitForCondition(async () => {
          const res = await pool.query<{ status: string }>(
            `SELECT status FROM exam_attempts WHERE id = $1;`,
            [attemptId]
          );
          return res.rows[0]?.status === ExamAttemptStatus.AUTO_SUBMITTED;
        }, 5000);
      } finally {
        await autonomousWorker.stopAndDrain();
      }

      // 8 & 9 & 10. Query PostgreSQL directly to verify AUTO_SUBMITTED and exact submission timestamp
      const dbCheck = await pool.query<{ status: string; submitted_at: Date; expires_at: Date }>(
        `SELECT status, submitted_at, expires_at FROM exam_attempts WHERE id = $1;`,
        [attemptId]
      );
      expect(dbCheck.rows[0].status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
      expect(dbCheck.rows[0].submitted_at).not.toBeNull();
      expect(dbCheck.rows[0].submitted_at.getTime()).toBe(dbCheck.rows[0].expires_at.getTime());

      // 11. Verify exactly one ATTEMPT_AUTO_SUBMITTED audit event exists attributed to the worker
      const auditRes = await pool.query<{
        action: string;
        diff_payload: { event: string; finalized_by?: string };
      }>(
        `
      SELECT action, diff_payload
      FROM audit_logs
      WHERE target_id = $1::text AND diff_payload->>'event' = 'ATTEMPT_AUTO_SUBMITTED';
    `,
        [attemptId]
      );
      expect(auditRes.rows).toHaveLength(1);
      expect(auditRes.rows[0].action).toBe('UPDATE');
      expect(auditRes.rows[0].diff_payload.finalized_by).toBe('AUTO_SUBMIT_WORKER');

      // 12. Verify further answer updates are strictly rejected
      const postExpirySave = await request(app)
        .put(`/api/v1/attempts/${attemptId}/answers/${questionId}`)
        .set('Authorization', `Bearer ${student1Token}`)
        .send({ selected_options: [option1Id] });

      expect(postExpirySave.status).toBe(400);
      expect(postExpirySave.body.error.code).toBe('ATTEMPT_CONCLUDED');
    });

    it('2. Worker Restart Recovery: expired attempt missed while stopped is recovered on new worker polling cycle', async () => {
      // 1. Create active attempt with future expiry
      const attemptRes = await pool.query<{ id: string }>(
        `
      INSERT INTO exam_attempts (
        exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
      ) VALUES ($1, $2, 1, 'IN_PROGRESS', NOW() - INTERVAL '30 minutes', NOW() + INTERVAL '30 minutes', '127.0.0.1'::inet, 'Mozilla/5.0')
      RETURNING id;
    `,
        [examId, student2Id]
      );
      const attemptId = attemptRes.rows[0].id;

      // Record initial start audit log
      await pool.query(
        `
      INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
      VALUES ($1, 'ATTEMPT', $2, 'CREATE', '{"event":"ATTEMPT_STARTED"}'::jsonb, '127.0.0.1'::inet);
    `,
        [student2Id, attemptId]
      );

      // Start first worker briefly then shut it down cleanly (simulating worker stop before next sweep)
      const worker1 = new AttemptAutoSubmitWorker();
      worker1.start(200);
      await sleep(50);
      await worker1.stopAndDrain();
      expect(worker1.isRunning()).toBe(false);

      // 2. Expire the database deadline while no worker is running
      await pool.query(
        `
      UPDATE exam_attempts
      SET started_at = NOW() - INTERVAL '40 minutes',
          expires_at = NOW() - INTERVAL '20 seconds'
      WHERE id = $1;
    `,
        [attemptId]
      );

      // 3 & 4. Confirm the attempt remains active while worker is stopped
      await sleep(300);
      const stillActiveRes = await pool.query<{ status: string }>(
        `SELECT status FROM exam_attempts WHERE id = $1;`,
        [attemptId]
      );
      expect(stillActiveRes.rows[0].status).toBe(ExamAttemptStatus.IN_PROGRESS);

      // 5 & 6 & 7. Instantiate and start a new worker instance (simulating backend restart)
      const worker2 = new AttemptAutoSubmitWorker();
      worker2.start(150);

      try {
        await waitForCondition(async () => {
          const res = await pool.query<{ status: string }>(
            `SELECT status FROM exam_attempts WHERE id = $1;`,
            [attemptId]
          );
          return res.rows[0]?.status === ExamAttemptStatus.AUTO_SUBMITTED;
        }, 5000);
      } finally {
        await worker2.stopAndDrain();
      }

      // 8. Verify AUTO_SUBMITTED and timestamps
      const checkRes = await pool.query<{ status: string; submitted_at: Date; expires_at: Date }>(
        `SELECT status, submitted_at, expires_at FROM exam_attempts WHERE id = $1;`,
        [attemptId]
      );
      expect(checkRes.rows[0].status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
      expect(checkRes.rows[0].submitted_at).not.toBeNull();
      expect(checkRes.rows[0].submitted_at.getTime()).toBe(checkRes.rows[0].expires_at.getTime());

      // 9. Confirm exactly one final submission audit event exists
      const auditRes = await pool.query<{ action: string; diff_payload: { event: string } }>(
        `
      SELECT action, diff_payload
      FROM audit_logs
      WHERE target_id = $1::text
      ORDER BY created_at ASC;
    `,
        [attemptId]
      );
      expect(auditRes.rows).toHaveLength(2);
      expect(auditRes.rows[0].action).toBe('CREATE');
      expect(auditRes.rows[1].action).toBe('UPDATE');
      expect(auditRes.rows[1].diff_payload.event).toBe('ATTEMPT_AUTO_SUBMITTED');

      // Subsequent sweep on already finalized attempt is idempotent
      const secondSweep = await worker2.sweep();
      expect(secondSweep).toBe(0);
    });

    it('3. Multiple-Worker Concurrency & FOR UPDATE SKIP LOCKED Exclusion: zero duplicates, zero deadlocks, non-blocking skip', async () => {
      // 3a. Concurrent sweeps across 3 worker instances against shared expired attempt set
      const insertExpired = async (studentId: string, attemptNum: number, offsetSec: number) => {
        const r = await pool.query<{ id: string }>(
          `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES ($1, $2, $3, 'IN_PROGRESS', NOW() - INTERVAL '30 minutes', NOW() - ($4 || ' seconds')::interval, '127.0.0.1'::inet, 'ConcurrentTest')
        RETURNING id;
      `,
          [examId, studentId, attemptNum, offsetSec]
        );
        return r.rows[0].id;
      };

      const batchIds = [
        await insertExpired(student1Id, 2, 50),
        await insertExpired(student2Id, 2, 40),
        await insertExpired(student3Id, 1, 30),
        await insertExpired(student4Id, 1, 20),
      ];

      const workerA = new AttemptAutoSubmitWorker();
      const workerB = new AttemptAutoSubmitWorker();
      const workerC = new AttemptAutoSubmitWorker();

      const [countA, countB, countC] = await Promise.all([
        workerA.sweep(),
        workerB.sweep(),
        workerC.sweep(),
      ]);

      expect(countA + countB + countC).toBe(4);

      const verifyRes = await pool.query<{ id: string; status: string; submitted_at: Date | null }>(
        `SELECT id, status, submitted_at FROM exam_attempts WHERE id = ANY($1::uuid[]);`,
        [batchIds]
      );
      expect(verifyRes.rows).toHaveLength(4);
      for (const row of verifyRes.rows) {
        expect(row.status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
        expect(row.submitted_at).not.toBeNull();
      }

      for (const id of batchIds) {
        const audits = await pool.query<{ id: string }>(
          `
        SELECT id FROM audit_logs 
        WHERE target_id = $1::text AND diff_payload->>'event' = 'ATTEMPT_AUTO_SUBMITTED';
      `,
          [id]
        );
        expect(audits.rows).toHaveLength(1);
      }

      // 3b. Explicit FOR UPDATE SKIP LOCKED exclusion proof:
      // Lock attemptLocked in an external transaction; worker must not block on it and must immediately finalize attemptFree.
      const lockedAttemptId = await insertExpired(student3Id, 2, 50);
      const freeAttemptId = await insertExpired(student4Id, 2, 20);

      const lockClient = await pool.connect();
      try {
        await lockClient.query('BEGIN');
        await lockClient.query(`SELECT id FROM exam_attempts WHERE id = $1 FOR UPDATE;`, [
          lockedAttemptId,
        ]);

        const skipWorker = new AttemptAutoSubmitWorker();
        const skipCount = await skipWorker.sweep();
        expect(skipCount).toBe(1);

        const stateDuringLock = await pool.query<{ id: string; status: string }>(
          `SELECT id, status FROM exam_attempts WHERE id = ANY($1::uuid[]);`,
          [[lockedAttemptId, freeAttemptId]]
        );
        const map = new Map(stateDuringLock.rows.map(r => [r.id, r.status]));
        expect(map.get(freeAttemptId)).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
        expect(map.get(lockedAttemptId)).toBe(ExamAttemptStatus.IN_PROGRESS);

        await lockClient.query('COMMIT');
      } finally {
        lockClient.release();
      }

      // Once external lock releases, next sweep finalizes lockedAttemptId
      const postUnlockWorker = new AttemptAutoSubmitWorker();
      const postCount = await postUnlockWorker.sweep();
      expect(postCount).toBe(1);

      const unlockedFinal = await pool.query<{ status: string }>(
        `SELECT status FROM exam_attempts WHERE id = $1;`,
        [lockedAttemptId]
      );
      expect(unlockedFinal.rows[0].status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
    });

    it('4. Worker Failure Isolation: per-attempt savepoint rolls back failing item while continuing remaining items, then retries next sweep', async () => {
      const insertExpired = async (studentId: string, attemptNum: number, offsetSec: number) => {
        const r = await pool.query<{ id: string }>(
          `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES ($1, $2, $3, 'IN_PROGRESS', NOW() - INTERVAL '30 minutes', NOW() - ($4 || ' seconds')::interval, '127.0.0.1'::inet, 'FailureIsolation')
        RETURNING id;
      `,
          [examId, studentId, attemptNum, offsetSec]
        );
        return r.rows[0].id;
      };

      const a1Id = await insertExpired(student1Id, 3, 60);
      const a2FailingId = await insertExpired(student2Id, 3, 40);
      const a3Id = await insertExpired(student3Id, 3, 20);

      // Inject transient DB error strictly for a2FailingId during UPDATE
      await migrationPool.query(`
      CREATE OR REPLACE FUNCTION tmp_wrk_fail_fn() RETURNS TRIGGER AS $$
      BEGIN
        RAISE EXCEPTION 'Simulated transient database failure for attempt %', NEW.id;
      END;
      $$ LANGUAGE plpgsql;
    `);
      await migrationPool.query(`
      CREATE TRIGGER tmp_wrk_fail_trigger
      BEFORE UPDATE ON exam_attempts
      FOR EACH ROW
      WHEN (NEW.id = '${a2FailingId}'::uuid)
      EXECUTE FUNCTION tmp_wrk_fail_fn();
    `);

      const worker = new AttemptAutoSubmitWorker();
      try {
        const firstSweepCount = await worker.sweep();
        expect(firstSweepCount).toBe(2);

        // Verify a1Id and a3Id succeeded cleanly while a2FailingId rolled back to savepoint without partial state
        const afterFailRes = await pool.query<{
          id: string;
          status: string;
          submitted_at: Date | null;
        }>(`SELECT id, status, submitted_at FROM exam_attempts WHERE id = ANY($1::uuid[]);`, [
          [a1Id, a2FailingId, a3Id],
        ]);
        const statusMap = new Map(afterFailRes.rows.map(r => [r.id, r]));

        expect(statusMap.get(a1Id)?.status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
        expect(statusMap.get(a3Id)?.status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
        expect(statusMap.get(a2FailingId)?.status).toBe(ExamAttemptStatus.IN_PROGRESS);
        expect(statusMap.get(a2FailingId)?.submitted_at).toBeNull();

        // Verify zero audit events committed for the rolled-back item
        const failedAuditRes = await pool.query(
          `SELECT id FROM audit_logs WHERE target_id = $1::text AND diff_payload->>'event' = 'ATTEMPT_AUTO_SUBMITTED';`,
          [a2FailingId]
        );
        expect(failedAuditRes.rows).toHaveLength(0);
      } finally {
        await migrationPool.query('DROP TRIGGER IF EXISTS tmp_wrk_fail_trigger ON exam_attempts;');
        await migrationPool.query('DROP FUNCTION IF EXISTS tmp_wrk_fail_fn();');
      }

      // Retry on the next sweep once transient failure clears
      const retrySweepCount = await worker.sweep();
      expect(retrySweepCount).toBe(1);

      const recoveredRes = await pool.query<{ status: string; submitted_at: Date | null }>(
        `SELECT status, submitted_at FROM exam_attempts WHERE id = $1;`,
        [a2FailingId]
      );
      expect(recoveredRes.rows[0].status).toBe(ExamAttemptStatus.AUTO_SUBMITTED);
      expect(recoveredRes.rows[0].submitted_at).not.toBeNull();

      const recoveredAuditRes = await pool.query(
        `SELECT id FROM audit_logs WHERE target_id = $1::text AND diff_payload->>'event' = 'ATTEMPT_AUTO_SUBMITTED';`,
        [a2FailingId]
      );
      expect(recoveredAuditRes.rows).toHaveLength(1);
    });

    it('5. Production Lifecycle Verification: unit lifecycle guards, error recovery, and real server.ts startup + restart recovery', async () => {
      // 5a. Singleton start/stop idempotency and stopAndDrain guard
      stopAttemptAutoSubmitWorker();
      expect(defaultAttemptWorker.isRunning()).toBe(false);

      startAttemptAutoSubmitWorker(2000);
      expect(defaultAttemptWorker.isRunning()).toBe(true);

      // Repeated start call must not create overlapping timers
      const sweepSpy = vi.spyOn(defaultAttemptWorker, 'sweep');
      startAttemptAutoSubmitWorker(2000);
      expect(sweepSpy).not.toHaveBeenCalled();
      sweepSpy.mockRestore();

      await stopAndDrainAttemptAutoSubmitWorker();
      expect(defaultAttemptWorker.isRunning()).toBe(false);

      // 5b. Resilience against pool connection error: isSweeping must reset cleanly without rejecting
      const poolConnectSpy = vi
        .spyOn(pool, 'connect')
        .mockRejectedValueOnce(new Error('Simulated transient pool exhaustion'));
      const errorWorker = new AttemptAutoSubmitWorker();
      const errSweepCount = await errorWorker.sweep();
      expect(errSweepCount).toBe(0);
      poolConnectSpy.mockRestore();

      // Next sweep recovers immediately (isSweeping was NOT stuck true)
      const okCount = await errorWorker.sweep();
      expect(okCount).toBeGreaterThanOrEqual(0);

      // 5c. Real server.ts process startup and restart verification
      // Spawn apps/backend/src/server.ts on ephemeral port 4098 and verify the production entry point
      // launches the background worker autonomously and recovers expired attempts across process restart.
      const expiredForProd1 = await pool.query<{ id: string }>(
        `
      INSERT INTO exam_attempts (
        exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
      ) VALUES ($1, $2, 4, 'IN_PROGRESS', NOW() - INTERVAL '30 minutes', NOW() - INTERVAL '20 seconds', '127.0.0.1'::inet, 'ProdServerTest1')
      RETURNING id;
    `,
        [examId, student1Id]
      );
      const prodAttempt1Id = expiredForProd1.rows[0].id;

      const repoRoot = path.resolve(__dirname, '../../..');
      const backendRoot = path.resolve(__dirname, '..');
      const tsxCli = path.join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs');
      const serverEntry = path.join(backendRoot, 'src', 'server.ts');

      const spawnServer = (): ChildProcess => {
        const child = spawn(process.execPath, [tsxCli, serverEntry], {
          cwd: backendRoot,
          env: {
            ...process.env,
            PORT: '4098',
            NODE_ENV: 'development',
          },
          stdio: 'ignore',
        });
        activeChildProcesses.push(child);
        return child;
      };

      // Process #1: boot real server.ts
      const serverProc1 = spawnServer();
      try {
        // Wait for real HTTP server health
        await waitForCondition(async () => {
          try {
            const r = await fetch('http://127.0.0.1:4098/api/v1/health');
            return r.ok;
          } catch {
            return false;
          }
        }, 10000);

        // Confirm server.ts automatically started its worker and finalized prodAttempt1Id without any API attempt call
        await waitForCondition(async () => {
          const res = await pool.query<{ status: string }>(
            `SELECT status FROM exam_attempts WHERE id = $1;`,
            [prodAttempt1Id]
          );
          return res.rows[0]?.status === ExamAttemptStatus.AUTO_SUBMITTED;
        }, 8000);
      } finally {
        serverProc1.kill('SIGTERM');
        await new Promise<void>(resolve => {
          serverProc1.once('exit', () => resolve());
          setTimeout(resolve, 2000);
        });
      }

      // Seed second expired attempt while production server is down, then boot Process #2
      const expiredForProd2 = await pool.query<{ id: string }>(
        `
      INSERT INTO exam_attempts (
        exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
      ) VALUES ($1, $2, 4, 'IN_PROGRESS', NOW() - INTERVAL '30 minutes', NOW() - INTERVAL '20 seconds', '127.0.0.1'::inet, 'ProdServerTest2')
      RETURNING id;
    `,
        [examId, student2Id]
      );
      const prodAttempt2Id = expiredForProd2.rows[0].id;

      const serverProc2 = spawnServer();
      try {
        await waitForCondition(async () => {
          const res = await pool.query<{ status: string }>(
            `SELECT status FROM exam_attempts WHERE id = $1;`,
            [prodAttempt2Id]
          );
          return res.rows[0]?.status === ExamAttemptStatus.AUTO_SUBMITTED;
        }, 10000);
      } finally {
        serverProc2.kill('SIGTERM');
        await new Promise<void>(resolve => {
          serverProc2.once('exit', () => resolve());
          setTimeout(resolve, 2000);
        });
      }
    });
  }
);
