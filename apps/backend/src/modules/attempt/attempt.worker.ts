import type { PoolClient } from 'pg';
import { API_CONSTANTS } from '@safe-exam/shared';
import { pool } from '../../config/database.js';
import { gradingService } from '../grading/grading.service.js';
import { riskService } from '../risk/risk.service.js';

/**
 * Worker for sweeping expired in-progress exam attempts and transitioning them to AUTO_SUBMITTED.
 * Uses PostgreSQL FOR UPDATE SKIP LOCKED to guarantee safe distributed concurrency across instances.
 */
export class AttemptAutoSubmitWorker {
  private workerInterval: NodeJS.Timeout | null = null;
  private isSweeping = false;
  private activeSweepPromise: Promise<number> | null = null;

  /**
   * Sweep expired in-progress exam attempts and transition them to AUTO_SUBMITTED.
   * Concurrency-safe: utilizes FOR UPDATE SKIP LOCKED and per-item savepoints.
   */
  public async sweep(): Promise<number> {
    if (this.isSweeping) return 0;
    this.isSweeping = true;

    const executeSweep = async (): Promise<number> => {
      let client: PoolClient | null = null;
      let finalizedCount = 0;

      try {
        client = await pool.connect();
        await client.query('BEGIN');

        // Find up to 50 expired in-progress attempts beyond the 15s grace window
        // OR paused attempts whose bounded technical recovery window elapsed.
        const expiredRes = await client.query<{
          id: string;
          exam_id: string;
          student_id: string;
          status: string;
          expires_at: Date;
          paused_at: Date | null;
        }>(
          `
          SELECT id, exam_id, student_id, status, expires_at, paused_at
          FROM exam_attempts
          WHERE (
              status = 'IN_PROGRESS'
              AND (expires_at + make_interval(secs => $1)) <= NOW()
            ) OR (
              status = 'PAUSED_TECHNICAL_INCIDENT'
              AND technical_recovery_deadline_at IS NOT NULL
              AND (technical_recovery_deadline_at + make_interval(secs => $1)) <= NOW()
            )
          ORDER BY expires_at ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 50;
        `,
          [API_CONSTANTS.ATTEMPT_DEADLINE_GRACE_SECONDS]
        );

        for (const attempt of expiredRes.rows) {
          try {
            await client.query('SAVEPOINT attempt_sp');
            const isExpiredPause = attempt.status === 'PAUSED_TECHNICAL_INCIDENT';
            const submittedAt = isExpiredPause
              ? attempt.paused_at || new Date()
              : attempt.expires_at;

            // Transition status to AUTO_SUBMITTED
            await client.query(
              `
              UPDATE exam_attempts
              SET status = 'AUTO_SUBMITTED',
                  submitted_at = $2,
                  updated_at = NOW()
              WHERE id = $1 AND status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT');
            `,
              [attempt.id, submittedAt]
            );

            if (isExpiredPause) {
              await client.query(
                `
                UPDATE technical_incidents
                SET recovery_status = 'EXPIRED',
                    resumed_at = COALESCE(resumed_at, NOW()),
                    updated_at = NOW()
                WHERE attempt_id = $1 AND recovery_status IN ('OPEN', 'PAUSED');
              `,
                [attempt.id]
              );
            }

            // Record immutable audit event
            await client.query(
              `
              INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
              VALUES ($1, 'ATTEMPT', $2, 'UPDATE', $3, '127.0.0.1'::inet);
            `,
              [
                attempt.student_id,
                attempt.id,
                JSON.stringify({
                  event: 'ATTEMPT_AUTO_SUBMITTED',
                  reason: isExpiredPause ? 'TECHNICAL_RECOVERY_WINDOW_EXPIRED' : 'DEADLINE_EXPIRED',
                  expires_at: attempt.expires_at,
                  finalized_by: 'AUTO_SUBMIT_WORKER',
                }),
              ]
            );

            // Auto-grade objective answers and prepare manual grading queue atomically
            await gradingService.gradeObjectiveAnswersInTransaction(client, attempt.id);
            await riskService.computeAndPersistRiskAssessment(client, attempt.id);

            await client.query('RELEASE SAVEPOINT attempt_sp');
            finalizedCount++;
          } catch (itemErr) {
            await client.query('ROLLBACK TO SAVEPOINT attempt_sp');
            await client.query('RELEASE SAVEPOINT attempt_sp');
            // eslint-disable-next-line no-console
            console.error(`Recoverable error finalizing attempt ${attempt.id}:`, itemErr);
          }
        }

        await client.query('COMMIT');
      } catch (err) {
        if (client) {
          await client.query('ROLLBACK').catch(() => {});
        }
        // eslint-disable-next-line no-console
        console.error('Error during auto-submit sweep:', err);
      } finally {
        if (client) {
          client.release();
        }
        this.isSweeping = false;
        this.activeSweepPromise = null;
      }

      return finalizedCount;
    };

    this.activeSweepPromise = executeSweep();
    return this.activeSweepPromise;
  }

  /**
   * Start the background auto-submit worker.
   */
  public start(intervalMs: number = 5000): void {
    if (this.workerInterval) return;

    // Run initial sweep
    void this.sweep();

    this.workerInterval = setInterval(() => {
      void this.sweep();
    }, intervalMs);

    // Unref so the interval doesn't prevent Node from exiting during tests if needed
    if (this.workerInterval.unref) {
      this.workerInterval.unref();
    }
  }

  /**
   * Stop the background auto-submit worker cleanly.
   */
  public stop(): void {
    if (this.workerInterval) {
      clearInterval(this.workerInterval);
      this.workerInterval = null;
    }
  }

  /**
   * Stop scheduling future sweeps and wait for any in-flight sweep transaction to drain.
   */
  public async stopAndDrain(): Promise<void> {
    this.stop();
    if (this.activeSweepPromise) {
      await this.activeSweepPromise;
    }
  }

  /**
   * Returns whether the worker loop is currently running.
   */
  public isRunning(): boolean {
    return this.workerInterval !== null;
  }
}

// Global default singleton instance
export const defaultAttemptWorker = new AttemptAutoSubmitWorker();

export const sweepExpiredAttempts = (): Promise<number> => defaultAttemptWorker.sweep();
export const startAttemptAutoSubmitWorker = (intervalMs?: number): void =>
  defaultAttemptWorker.start(intervalMs);
export const stopAttemptAutoSubmitWorker = (): void => defaultAttemptWorker.stop();
export const stopAndDrainAttemptAutoSubmitWorker = (): Promise<void> =>
  defaultAttemptWorker.stopAndDrain();
