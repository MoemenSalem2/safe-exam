import { PoolClient } from 'pg';
import {
  API_CONSTANTS,
  ExamAttemptStatus,
  HeartbeatResponse,
  IngestTelemetryBatchInput,
  RISK_SCORING_CONSTANTS,
  TelemetryEventType,
  TelemetryIngestResult,
} from '@safe-exam/shared';
import { pool } from '../../config/database.js';
import { AppError } from '../../middleware/errorHandler.js';
import { publishProctoringEvent } from '../proctoring/proctoring.ws.js';

export class TelemetryService {
  /**
   * Resolves a human-readable student identity or verifies attempt ownership + IN_PROGRESS state.
   */
  public async ingestEventsBatch(
    studentId: string,
    attemptId: string,
    input: IngestTelemetryBatchInput
  ): Promise<TelemetryIngestResult> {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const attemptRes = await client.query<{
        id: string;
        exam_id: string;
        student_id: string;
        status: ExamAttemptStatus;
        expires_at: Date;
        technical_recovery_deadline_at: Date | null;
      }>(
        `
        SELECT id, exam_id, student_id, status, expires_at, technical_recovery_deadline_at
        FROM exam_attempts
        WHERE id = $1
        FOR SHARE;
      `,
        [attemptId]
      );

      if (attemptRes.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
      }

      const attempt = attemptRes.rows[0];
      if (attempt.student_id !== studentId) {
        throw new AppError(403, 'FORBIDDEN', 'Access denied to this examination attempt');
      }

      if (
        attempt.status !== ExamAttemptStatus.IN_PROGRESS &&
        attempt.status !== ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT
      ) {
        throw new AppError(
          409,
          'ATTEMPT_CONCLUDED',
          `Cannot ingest telemetry for attempt with status ${attempt.status}`
        );
      }

      const now = new Date();
      const gracePeriodMs = API_DEADLINE_GRACE_MS();
      if (
        attempt.status === ExamAttemptStatus.IN_PROGRESS &&
        now.getTime() > new Date(attempt.expires_at).getTime() + gracePeriodMs
      ) {
        throw new AppError(
          409,
          'ATTEMPT_EXPIRED',
          'Attempt deadline has elapsed; telemetry stream closed.'
        );
      }
      if (
        attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT &&
        attempt.technical_recovery_deadline_at &&
        now.getTime() > new Date(attempt.technical_recovery_deadline_at).getTime() + gracePeriodMs
      ) {
        throw new AppError(
          409,
          'ATTEMPT_EXPIRED',
          'Technical recovery window has elapsed; telemetry stream closed.'
        );
      }

      // Verify any referenced question_ids belong to this examination
      const questionIds = Array.from(
        new Set(
          input.events
            .map(e => e.question_id)
            .filter((qid): qid is string => typeof qid === 'string' && qid.length > 0)
        )
      );

      if (questionIds.length > 0) {
        const qRes = await client.query<{ id: string }>(
          `
          SELECT id
          FROM questions
          WHERE exam_id = $1 AND id = ANY($2::uuid[]);
        `,
          [attempt.exam_id, questionIds]
        );

        const validIds = new Set(qRes.rows.map(r => r.id));
        const invalidId = questionIds.find(id => !validIds.has(id));
        if (invalidId) {
          throw new AppError(
            400,
            'INVALID_QUESTION_REFERENCE',
            `Question ${invalidId} does not belong to this examination`
          );
        }
      }

      let accepted = 0;
      let deduplicated = 0;

      for (const event of input.events) {
        const isClipboard =
          event.event_type === TelemetryEventType.CLIPBOARD_COPY ||
          event.event_type === TelemetryEventType.CLIPBOARD_PASTE ||
          event.event_type === TelemetryEventType.CLIPBOARD_CUT;

        // Defense-in-depth zero-payload guarantee for clipboard events
        const sanitizedMetadata = isClipboard
          ? event.metadata.target_element
            ? { target_element: event.metadata.target_element }
            : {}
          : event.metadata || {};

        const durationMs =
          event.duration_ms !== undefined && event.duration_ms !== null
            ? event.duration_ms
            : typeof event.metadata.duration_ms === 'number'
              ? event.metadata.duration_ms
              : typeof event.metadata.away_interval_ms === 'number'
                ? event.metadata.away_interval_ms
                : typeof event.metadata.dwell_ms === 'number'
                  ? event.metadata.dwell_ms
                  : null;

        const clientTimestamp = event.client_timestamp ? new Date(event.client_timestamp) : now;

        const insertRes = await client.query<{ id: string }>(
          `
          INSERT INTO attempt_events (
            attempt_id,
            client_event_id,
            seq_num,
            event_type,
            question_id,
            client_timestamp,
            server_received_at,
            duration_ms,
            metadata
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
          ON CONFLICT (attempt_id, client_event_id) DO NOTHING
          RETURNING id;
        `,
          [
            attemptId,
            event.client_event_id,
            event.seq_num,
            event.event_type,
            event.question_id || null,
            clientTimestamp,
            now,
            durationMs,
            JSON.stringify(sanitizedMetadata),
          ]
        );

        if (insertRes.rows.length > 0) {
          accepted++;
        } else {
          deduplicated++;
        }
      }

      await client.query('COMMIT');

      if (accepted > 0) {
        const eventTypes = input.events.map(e => e.event_type);
        void publishProctoringEvent(attempt.exam_id, {
          type: 'TELEMETRY_FLAG',
          exam_id: attempt.exam_id,
          attempt_id: attemptId,
          timestamp: now.toISOString(),
          payload: { accepted, event_types: eventTypes },
        });

        const directAlertTypes = new Set<TelemetryEventType>([
          TelemetryEventType.AWAY_TIMEOUT_WARNING,
          TelemetryEventType.MULTI_MONITOR_DETECTED,
          TelemetryEventType.SCREEN_SHARE_STARTED,
          TelemetryEventType.SCREEN_SHARE_STOPPED,
          TelemetryEventType.SCREEN_SHARE_BLOCKED,
          TelemetryEventType.LOOKING_AWAY,
        ]);
        for (const ev of input.events) {
          if (directAlertTypes.has(ev.event_type)) {
            void publishProctoringEvent(attempt.exam_id, {
              type: ev.event_type as
                | 'AWAY_TIMEOUT_WARNING'
                | 'MULTI_MONITOR_DETECTED'
                | 'SCREEN_SHARE_STARTED'
                | 'SCREEN_SHARE_STOPPED'
                | 'SCREEN_SHARE_BLOCKED'
                | 'LOOKING_AWAY',
              exam_id: attempt.exam_id,
              attempt_id: attemptId,
              timestamp: now.toISOString(),
              payload: { ...ev.metadata },
            });
          }
        }
      }

      return {
        attempt_id: attemptId,
        accepted,
        deduplicated,
        server_received_at: now.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Authoritative attempt heartbeat endpoint.
   * Records a server-verified HEARTBEAT telemetry event and returns authoritative remaining time.
   */
  public async recordHeartbeat(studentId: string, attemptId: string): Promise<HeartbeatResponse> {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const attemptRes = await client.query<{
        id: string;
        exam_id: string;
        student_id: string;
        status: ExamAttemptStatus;
        expires_at: Date;
        remaining_seconds_at_pause: number | null;
        technical_recovery_deadline_at: Date | null;
      }>(
        `
        SELECT id, exam_id, student_id, status, expires_at, remaining_seconds_at_pause, technical_recovery_deadline_at
        FROM exam_attempts
        WHERE id = $1
        FOR SHARE;
      `,
        [attemptId]
      );

      if (attemptRes.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
      }

      const attempt = attemptRes.rows[0];
      if (attempt.student_id !== studentId) {
        throw new AppError(403, 'FORBIDDEN', 'Access denied to this examination attempt');
      }

      if (
        attempt.status !== ExamAttemptStatus.IN_PROGRESS &&
        attempt.status !== ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT
      ) {
        throw new AppError(
          409,
          'ATTEMPT_CONCLUDED',
          `Heartbeat rejected because attempt is already ${attempt.status}`
        );
      }

      const now = new Date();
      const gracePeriodMs = API_DEADLINE_GRACE_MS();
      if (
        attempt.status === ExamAttemptStatus.IN_PROGRESS &&
        now.getTime() > new Date(attempt.expires_at).getTime() + gracePeriodMs
      ) {
        throw new AppError(
          409,
          'ATTEMPT_EXPIRED',
          'Attempt deadline has elapsed; heartbeat stopped.'
        );
      }
      if (
        attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT &&
        attempt.technical_recovery_deadline_at &&
        now.getTime() > new Date(attempt.technical_recovery_deadline_at).getTime() + gracePeriodMs
      ) {
        throw new AppError(
          409,
          'ATTEMPT_EXPIRED',
          'Technical recovery window has elapsed; heartbeat stopped.'
        );
      }

      const heartbeatReason =
        attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT
          ? 'PAUSED_TECHNICAL_RECOVERY_HEARTBEAT'
          : 'PERIODIC_HEARTBEAT';

      await client.query(
        `
        INSERT INTO attempt_events (
          attempt_id,
          client_event_id,
          seq_num,
          event_type,
          question_id,
          client_timestamp,
          server_received_at,
          duration_ms,
          metadata
        )
        VALUES (
          $1,
          gen_random_uuid(),
          COALESCE((SELECT MAX(seq_num) + 1 FROM attempt_events WHERE attempt_id = $1), 0),
          'HEARTBEAT',
          NULL,
          $2,
          $2,
          NULL,
          $3::jsonb
        );
      `,
        [attemptId, now, JSON.stringify({ reason: heartbeatReason })]
      );

      await client.query('COMMIT');

      const remainingSeconds =
        attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT
          ? Math.max(0, attempt.remaining_seconds_at_pause ?? 0)
          : Math.max(
              0,
              Math.floor((new Date(attempt.expires_at).getTime() - now.getTime()) / 1000)
            );

      void publishProctoringEvent(attempt.exam_id, {
        type: 'HEARTBEAT',
        exam_id: attempt.exam_id,
        attempt_id: attemptId,
        timestamp: now.toISOString(),
        payload: { remaining_seconds: remainingSeconds, status: attempt.status },
      });

      return {
        attempt_id: attemptId,
        server_time: now.toISOString(),
        expires_at: new Date(attempt.expires_at).toISOString(),
        remaining_seconds: remainingSeconds,
        status: attempt.status,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Server Watchdog called during answer autosaves.
   * Synthesizes a non-punitive TELEMETRY_STREAM_GAP marker (0 risk points) if >45s
   * have passed without telemetry activity while the student actively saves answers.
   */
  public async checkAndSynthesizeStreamGap(
    client: PoolClient,
    attemptId: string,
    startedAt: Date
  ): Promise<boolean> {
    const latestRes = await client.query<{
      last_event_at: Date | null;
      next_seq: string;
    }>(
      `
      SELECT
        MAX(server_received_at) AS last_event_at,
        COALESCE(MAX(seq_num) + 1, 0)::text AS next_seq
      FROM attempt_events
      WHERE attempt_id = $1;
    `,
      [attemptId]
    );

    const lastEventAt = latestRes.rows[0]?.last_event_at;
    const referenceDate =
      lastEventAt && lastEventAt.getTime() > startedAt.getTime() ? lastEventAt : startedAt;

    const gapMs = Date.now() - referenceDate.getTime();
    const thresholdMs = RISK_SCORING_CONSTANTS.HEARTBEAT_GAP_WATCHDOG_SECONDS * 1000;

    if (gapMs <= thresholdMs) {
      return false;
    }

    const nextSeq = parseInt(latestRes.rows[0]?.next_seq || '0', 10);

    await client.query(
      `
      INSERT INTO attempt_events (
        attempt_id,
        client_event_id,
        seq_num,
        event_type,
        question_id,
        client_timestamp,
        server_received_at,
        duration_ms,
        metadata
      )
      VALUES (
        $1,
        gen_random_uuid(),
        $2,
        'TELEMETRY_STREAM_GAP',
        NULL,
        NOW(),
        NOW(),
        $3,
        $4::jsonb
      );
    `,
      [
        attemptId,
        nextSeq,
        Math.round(gapMs),
        JSON.stringify({
          reason: 'HEARTBEAT_SILENCE_EXCEEDED_45S',
          gap_seconds: Math.round(gapMs / 1000),
          reference_timestamp: referenceDate.toISOString(),
        }),
      ]
    );

    return true;
  }
}

function API_DEADLINE_GRACE_MS(): number {
  return API_CONSTANTS.ATTEMPT_DEADLINE_GRACE_SECONDS * 1000;
}

export const telemetryService = new TelemetryService();
