import { isIP } from 'node:net';
import { pool } from '../../config/database.js';
import argon2 from 'argon2';
import { AppError } from '../../middleware/errorHandler.js';
import {
  API_CONSTANTS,
  RISK_SCORING_CONSTANTS,
  ExamAttemptStatus,
  IncidentClassification,
  IncidentRecoveryStatus,
  QuestionType,
  SanitizedQuestion,
  ExamAttemptEntity,
  StudentExamSummary,
  StudentExamInstructions,
  SubmissionReceipt,
  AutosaveAnswerResponse,
  PauseAttemptForIncidentInput,
  ResumeAttemptFromIncidentInput,
  PauseAttemptResponse,
  ResumeAttemptResponse,
  TechnicalIncidentRecord,
} from '@safe-exam/shared';
import { gradingService } from '../grading/grading.service.js';
import { telemetryService } from '../telemetry/telemetry.service.js';
import { riskService } from '../risk/risk.service.js';
import { publishProctoringEvent } from '../proctoring/proctoring.ws.js';

export class AttemptService {
  private sanitizeIp(ip?: string): string {
    if (!ip) return '127.0.0.1';
    const trimmed = ip.trim();
    if (trimmed === '::1' || trimmed === '::ffff:127.0.0.1') return '127.0.0.1';
    const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
    return isIP(normalized) !== 0 ? normalized : '127.0.0.1';
  }

  /**
   * Helper to write structured audit logs using the safe_exam_app role
   */
  private async writeAuditLog(
    actorId: string,
    targetType: 'ATTEMPT' | 'EXAM' | 'QUESTION' | 'USER',
    targetId: string,
    action: 'CREATE' | 'UPDATE' | 'DELETE' | 'PUBLISH',
    diffPayload: Record<string, unknown>,
    ipAddress?: string,
    client: { query: (q: string, params: unknown[]) => Promise<{ rows: unknown[] }> } = pool
  ): Promise<void> {
    const validIp = this.sanitizeIp(ipAddress);
    await client.query(
      `
      INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
      VALUES ($1, $2, $3, $4, $5, $6::inet);
    `,
      [actorId, targetType, targetId, action, JSON.stringify(diffPayload), validIp]
    );
  }

  /**
   * Lists all examinations assigned to the student with computed status categories.
   */
  public async listStudentExams(studentId: string): Promise<StudentExamSummary[]> {
    const res = await pool.query<{
      id: string;
      title: string;
      description: string | null;
      duration_minutes: number;
      passing_score: string;
      max_attempts: number;
      start_window: Date;
      end_window: Date;
      question_count: string;
      total_marks: string | null;
      attempts_used: string;
      active_attempt_id: string | null;
      active_attempt_status: ExamAttemptStatus | null;
      active_attempt_expires_at: Date | null;
    }>(
      `
      SELECT 
        e.id,
        e.title,
        e.description,
        e.duration_minutes,
        e.passing_score,
        e.max_attempts,
        e.start_window,
        e.end_window,
        COUNT(DISTINCT q.id) AS question_count,
        COALESCE(SUM(q.points), 0.00) AS total_marks,
        (
          SELECT COUNT(*)::text 
          FROM exam_attempts ea_count 
          WHERE ea_count.exam_id = e.id AND ea_count.student_id = $1
        ) AS attempts_used,
        active_att.id AS active_attempt_id,
        active_att.status AS active_attempt_status,
        active_att.expires_at AS active_attempt_expires_at
      FROM exams e
      JOIN exam_assignments ea ON ea.exam_id = e.id AND ea.student_id = $1
      LEFT JOIN questions q ON q.exam_id = e.id
      LEFT JOIN LATERAL (
        SELECT id, status, expires_at
        FROM exam_attempts ea_act
        WHERE ea_act.exam_id = e.id 
          AND ea_act.student_id = $1 
          AND ea_act.status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT', 'LOCKED_PROCTOR_REVIEW')
        ORDER BY ea_act.started_at DESC
        LIMIT 1
      ) active_att ON true
      WHERE e.is_published = TRUE
      GROUP BY e.id, active_att.id, active_att.status, active_att.expires_at
      ORDER BY e.start_window ASC;
    `,
      [studentId]
    );

    const now = new Date();
    const gracePeriodMs = API_CONSTANTS.ATTEMPT_DEADLINE_GRACE_SECONDS * 1000;

    return res.rows.map(row => {
      const attemptsUsed = parseInt(row.attempts_used, 10);
      const maxAttempts = row.max_attempts;
      const startWindow = new Date(row.start_window);
      const endWindow = new Date(row.end_window);

      let activeAttemptId = row.active_attempt_id;
      let activeAttemptStatus = row.active_attempt_status;

      // Check if in-progress attempt has expired beyond the uniform 15s grace window
      if (
        activeAttemptId &&
        activeAttemptStatus === ExamAttemptStatus.IN_PROGRESS &&
        row.active_attempt_expires_at &&
        now.getTime() > new Date(row.active_attempt_expires_at).getTime() + gracePeriodMs
      ) {
        activeAttemptStatus = ExamAttemptStatus.AUTO_SUBMITTED;
        activeAttemptId = null; // No longer actively playable
      }

      let studentStatus: 'AVAILABLE' | 'UPCOMING' | 'IN_PROGRESS' | 'SUBMITTED' | 'COMPLETED';

      if (
        activeAttemptId &&
        (activeAttemptStatus === ExamAttemptStatus.IN_PROGRESS ||
          activeAttemptStatus === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT ||
          activeAttemptStatus === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW)
      ) {
        studentStatus = 'IN_PROGRESS';
      } else if (now < startWindow && attemptsUsed < maxAttempts) {
        studentStatus = 'UPCOMING';
      } else if (now >= startWindow && now < endWindow && attemptsUsed < maxAttempts) {
        studentStatus = 'AVAILABLE';
      } else if (attemptsUsed > 0 && (attemptsUsed >= maxAttempts || now >= endWindow)) {
        studentStatus = 'COMPLETED';
      } else if (attemptsUsed > 0) {
        studentStatus = 'SUBMITTED';
      } else {
        studentStatus = 'COMPLETED'; // Exam window closed without attempts
      }

      return {
        id: row.id,
        title: row.title,
        description: row.description,
        duration_minutes: row.duration_minutes,
        passing_score: parseFloat(row.passing_score),
        max_attempts: row.max_attempts,
        start_window: row.start_window.toISOString(),
        end_window: row.end_window.toISOString(),
        total_marks: parseFloat(row.total_marks || '0'),
        question_count: parseInt(row.question_count, 10),
        attempts_used: attemptsUsed,
        active_attempt_id: activeAttemptId,
        active_attempt_status: activeAttemptStatus,
        student_status: studentStatus,
      };
    });
  }

  /**
   * Retrieves examination instructions, pre-flight assessment, and eligibility check.
   */
  public async getStudentExamInstructions(
    studentId: string,
    examId: string
  ): Promise<StudentExamInstructions> {
    // 1. Verify enrollment and fetch published exam details
    const examRes = await pool.query<{
      id: string;
      title: string;
      description: string | null;
      duration_minutes: number;
      passing_score: string;
      max_attempts: number;
      start_window: Date;
      end_window: Date;
      is_published: boolean;
      require_recording: boolean;
      require_face_detection: boolean;
      require_fullscreen: boolean;
      meeting_url: string | null;
      away_warning_seconds: number;
      enable_local_detection_test: boolean;
      require_screen_share: boolean;
      lock_on_violation: boolean;
    }>(
      `
      SELECT e.id, e.title, e.description, e.duration_minutes, e.passing_score,
             e.max_attempts, e.start_window, e.end_window, e.is_published,
             e.require_recording, e.require_face_detection, e.require_fullscreen,
             e.meeting_url, e.away_warning_seconds, e.enable_local_detection_test,
             e.require_screen_share, e.lock_on_violation
      FROM exams e
      JOIN exam_assignments ea ON ea.exam_id = e.id AND ea.student_id = $2
      WHERE e.id = $1;
    `,
      [examId, studentId]
    );

    if (examRes.rows.length === 0) {
      throw new AppError(
        404,
        'EXAM_NOT_FOUND',
        'Examination not found or you are not enrolled in this examination'
      );
    }

    const exam = examRes.rows[0];

    if (!exam.is_published) {
      throw new AppError(
        404,
        'EXAM_NOT_PUBLISHED',
        'Examination has not been published by the instructor'
      );
    }

    // 2. Fetch question count, total marks, and distinct question types
    const questionsRes = await pool.query<{
      question_count: string;
      total_marks: string | null;
      question_types: string[];
    }>(
      `
      SELECT 
        COUNT(*)::text AS question_count,
        COALESCE(SUM(points), 0.00)::text AS total_marks,
        ARRAY_AGG(DISTINCT question_type) AS question_types
      FROM questions
      WHERE exam_id = $1;
    `,
      [examId]
    );

    const questionCount = parseInt(questionsRes.rows[0]?.question_count || '0', 10);
    const totalMarks = parseFloat(questionsRes.rows[0]?.total_marks || '0');
    const questionTypes = (questionsRes.rows[0]?.question_types || []) as QuestionType[];

    // 3. Count attempts used and check for active in-progress or paused attempt
    const attemptsRes = await pool.query<{
      attempts_used: string;
      active_attempt_id: string | null;
      active_attempt_status: ExamAttemptStatus | null;
      active_attempt_expires_at: Date | null;
      active_recovery_deadline_at: Date | null;
    }>(
      `
      SELECT 
        COUNT(*)::text AS attempts_used,
        (
          SELECT id 
          FROM exam_attempts 
          WHERE exam_id = $1 AND student_id = $2 AND status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT', 'LOCKED_PROCTOR_REVIEW')
          LIMIT 1
        ) AS active_attempt_id,
        (
          SELECT status 
          FROM exam_attempts 
          WHERE exam_id = $1 AND student_id = $2 AND status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT', 'LOCKED_PROCTOR_REVIEW')
          LIMIT 1
        ) AS active_attempt_status,
        (
          SELECT expires_at 
          FROM exam_attempts 
          WHERE exam_id = $1 AND student_id = $2 AND status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT', 'LOCKED_PROCTOR_REVIEW')
          LIMIT 1
        ) AS active_attempt_expires_at,
        (
          SELECT technical_recovery_deadline_at 
          FROM exam_attempts 
          WHERE exam_id = $1 AND student_id = $2 AND status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT', 'LOCKED_PROCTOR_REVIEW')
          LIMIT 1
        ) AS active_recovery_deadline_at
      FROM exam_attempts
      WHERE exam_id = $1 AND student_id = $2;
    `,
      [examId, studentId]
    );

    const attemptsUsed = parseInt(attemptsRes.rows[0]?.attempts_used || '0', 10);
    let activeAttemptId = attemptsRes.rows[0]?.active_attempt_id || null;
    const activeAttemptStatus = attemptsRes.rows[0]?.active_attempt_status || null;
    const activeExpiresAt = attemptsRes.rows[0]?.active_attempt_expires_at;
    const activeRecoveryDeadline = attemptsRes.rows[0]?.active_recovery_deadline_at;

    const now = new Date();
    const gracePeriodMs = API_CONSTANTS.ATTEMPT_DEADLINE_GRACE_SECONDS * 1000;

    if (
      activeAttemptId &&
      activeAttemptStatus === ExamAttemptStatus.IN_PROGRESS &&
      activeExpiresAt &&
      now.getTime() > new Date(activeExpiresAt).getTime() + gracePeriodMs
    ) {
      activeAttemptId = null;
    } else if (
      activeAttemptId &&
      activeAttemptStatus === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT &&
      activeRecoveryDeadline &&
      now.getTime() > new Date(activeRecoveryDeadline).getTime() + gracePeriodMs
    ) {
      activeAttemptId = null;
    }

    // 4. Calculate server-authoritative eligibility
    let isEligible = true;
    let ineligibilityReason: string | null = null;

    if (now < new Date(exam.start_window)) {
      isEligible = false;
      ineligibilityReason = 'Examination window has not started yet.';
    } else if (now >= new Date(exam.end_window)) {
      isEligible = false;
      ineligibilityReason = 'Examination window has closed.';
    } else if (attemptsUsed >= exam.max_attempts && !activeAttemptId) {
      isEligible = false;
      ineligibilityReason = `You have reached the maximum allowed attempts (${exam.max_attempts}).`;
    } else if (questionCount === 0) {
      isEligible = false;
      ineligibilityReason = 'Examination currently has no questions configured.';
    }

    return {
      id: exam.id,
      title: exam.title,
      description: exam.description,
      duration_minutes: exam.duration_minutes,
      passing_score: parseFloat(exam.passing_score),
      max_attempts: exam.max_attempts,
      start_window: exam.start_window.toISOString(),
      end_window: exam.end_window.toISOString(),
      total_marks: totalMarks,
      question_count: questionCount,
      attempts_used: attemptsUsed,
      is_eligible: isEligible,
      ineligibility_reason: ineligibilityReason,
      active_attempt_id: activeAttemptId,
      question_types: questionTypes,
      server_time: now.toISOString(),
      require_recording: exam.require_recording,
      require_face_detection: exam.require_face_detection,
      require_fullscreen: Boolean(exam.require_fullscreen),
      meeting_url: exam.meeting_url ?? null,
      away_warning_seconds: Number(exam.away_warning_seconds ?? 20),
      enable_local_detection_test: Boolean(exam.enable_local_detection_test),
      require_screen_share: Boolean(exam.require_screen_share),
      lock_on_violation: Boolean(exam.lock_on_violation),
    };
  }

  /**
   * Starts an examination attempt under server-authoritative clock.
   * If an active in-progress attempt already exists, returns it idempotently.
   */
  public async startAttempt(
    studentId: string,
    examId: string,
    ipAddress?: string,
    userAgent?: string
  ): Promise<ExamAttemptEntity> {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const now = new Date();

      // 1. Lock exam and verify assignment
      const examRes = await client.query<{
        id: string;
        title: string;
        description: string | null;
        duration_minutes: number;
        max_attempts: number;
        start_window: Date;
        end_window: Date;
        is_published: boolean;
      }>(
        `
        SELECT e.id, e.title, e.description, e.duration_minutes, e.max_attempts,
               e.start_window, e.end_window, e.is_published
        FROM exams e
        JOIN exam_assignments ea ON ea.exam_id = e.id AND ea.student_id = $2
        WHERE e.id = $1
        FOR SHARE;
      `,
        [examId, studentId]
      );

      if (examRes.rows.length === 0) {
        throw new AppError(
          403,
          'EXAM_NOT_ASSIGNED',
          'You are not enrolled in this examination or it does not exist'
        );
      }

      const exam = examRes.rows[0];

      if (!exam.is_published) {
        throw new AppError(400, 'EXAM_NOT_PUBLISHED', 'This examination has not been published');
      }

      // 2. Check time window
      if (now < new Date(exam.start_window)) {
        throw new AppError(
          400,
          'EXAM_NOT_STARTED',
          'Examination window has not started yet. Please check the schedule.'
        );
      }

      if (now >= new Date(exam.end_window)) {
        throw new AppError(
          400,
          'EXAM_CLOSED',
          'Examination window has closed. New attempts cannot be started.'
        );
      }

      // 3. Check for existing active or paused attempt (idempotency guard)
      const activeRes = await client.query<{
        id: string;
        attempt_number: number;
        status: ExamAttemptStatus;
        started_at: Date;
        expires_at: Date;
        paused_at: Date | null;
        technical_recovery_deadline_at: Date | null;
      }>(
        `
        SELECT id, attempt_number, status, started_at, expires_at, paused_at, technical_recovery_deadline_at
        FROM exam_attempts
        WHERE exam_id = $1 AND student_id = $2 AND status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT')
        FOR UPDATE;
      `,
        [examId, studentId]
      );

      if (activeRes.rows.length > 0) {
        const activeAttempt = activeRes.rows[0];
        const gracePeriodMs = API_CONSTANTS.ATTEMPT_DEADLINE_GRACE_SECONDS * 1000;
        const isExpiredInProgress =
          activeAttempt.status === ExamAttemptStatus.IN_PROGRESS &&
          now.getTime() > new Date(activeAttempt.expires_at).getTime() + gracePeriodMs;
        const isExpiredPause =
          activeAttempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT &&
          activeAttempt.technical_recovery_deadline_at !== null &&
          now.getTime() >
            new Date(activeAttempt.technical_recovery_deadline_at).getTime() + gracePeriodMs;

        if (isExpiredInProgress || isExpiredPause) {
          // Transition to AUTO_SUBMITTED
          await client.query(
            `
            UPDATE exam_attempts
            SET status = 'AUTO_SUBMITTED',
                submitted_at = CASE WHEN status = 'PAUSED_TECHNICAL_INCIDENT' THEN COALESCE(paused_at, NOW()) ELSE expires_at END,
                updated_at = NOW()
            WHERE id = $1;
          `,
            [activeAttempt.id]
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
              [activeAttempt.id]
            );
          }

          await this.writeAuditLog(
            studentId,
            'ATTEMPT',
            activeAttempt.id,
            'UPDATE',
            {
              event: 'ATTEMPT_AUTO_SUBMITTED',
              reason: isExpiredPause
                ? 'TECHNICAL_RECOVERY_EXPIRED_ON_START'
                : 'EXPIRED_ON_START_CHECK',
              expires_at: activeAttempt.expires_at,
            },
            ipAddress,
            client
          );

          await gradingService.gradeObjectiveAnswersInTransaction(client, activeAttempt.id);
          await riskService.computeAndPersistRiskAssessment(client, activeAttempt.id);
        } else {
          // Attempt is currently active or validly paused: return it idempotently!
          await client.query('COMMIT');
          client.release();
          return this.getAttempt(studentId, activeAttempt.id);
        }
      }

      // 4. Verify attempt allowance
      const countRes = await client.query<{ count: string }>(
        `
        SELECT COUNT(*)::text AS count
        FROM exam_attempts
        WHERE exam_id = $1 AND student_id = $2;
      `,
        [examId, studentId]
      );

      const attemptsCount = parseInt(countRes.rows[0].count, 10);
      if (attemptsCount >= exam.max_attempts) {
        throw new AppError(
          400,
          'MAX_ATTEMPTS_EXCEEDED',
          `Maximum attempt allowance (${exam.max_attempts}) reached for this examination`
        );
      }

      const nextAttemptNumber = attemptsCount + 1;

      // 5. Verify exam has questions
      const qCheckRes = await client.query<{ count: string }>(
        `
        SELECT COUNT(*)::text AS count
        FROM questions
        WHERE exam_id = $1;
      `,
        [examId]
      );

      if (parseInt(qCheckRes.rows[0].count, 10) === 0) {
        throw new AppError(
          400,
          'NO_QUESTIONS_CONFIGURED',
          'Examination does not have any questions configured'
        );
      }

      // 6. Calculate authoritative deadline: LEAST(now + duration_minutes, end_window)
      const durationMs = exam.duration_minutes * 60 * 1000;
      const durationDeadline = new Date(now.getTime() + durationMs);
      const endWindow = new Date(exam.end_window);
      const authoritativeExpiresAt = durationDeadline < endWindow ? durationDeadline : endWindow;

      // 7. Insert new attempt row
      const validIp = ipAddress && ipAddress.trim() !== '' ? ipAddress : '127.0.0.1';
      const validUserAgent = userAgent || 'Unknown Browser';

      const insertRes = await client.query<{
        id: string;
        started_at: Date;
        expires_at: Date;
        status: ExamAttemptStatus;
      }>(
        `
        INSERT INTO exam_attempts (
          exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
        ) VALUES ($1, $2, $3, 'IN_PROGRESS', $4, $5, $6::inet, $7)
        RETURNING id, started_at, expires_at, status;
      `,
        [examId, studentId, nextAttemptNumber, now, authoritativeExpiresAt, validIp, validUserAgent]
      );

      const newAttempt = insertRes.rows[0];

      // 8. Record audit log
      await this.writeAuditLog(
        studentId,
        'ATTEMPT',
        newAttempt.id,
        'CREATE',
        {
          event: 'ATTEMPT_STARTED',
          exam_id: examId,
          attempt_number: nextAttemptNumber,
          started_at: newAttempt.started_at,
          expires_at: newAttempt.expires_at,
        },
        validIp,
        client
      );

      await client.query('COMMIT');
      client.release();

      void publishProctoringEvent(examId, {
        type: 'ATTEMPT_STATUS',
        exam_id: examId,
        attempt_id: newAttempt.id,
        timestamp: new Date().toISOString(),
        payload: { status: newAttempt.status, event: 'ATTEMPT_STARTED' },
      });

      return this.getAttempt(studentId, newAttempt.id);
    } catch (err) {
      await client.query('ROLLBACK');
      client.release();
      throw err;
    }
  }

  /**
   * Retrieves an examination attempt with sanitized questions, saved answers, and server-authoritative clock.
   */
  public async getAttempt(studentId: string, attemptId: string): Promise<ExamAttemptEntity> {
    // 1. Fetch attempt and exam metadata
    const attemptRes = await pool.query<{
      id: string;
      exam_id: string;
      student_id: string;
      attempt_number: number;
      status: ExamAttemptStatus;
      started_at: Date;
      expires_at: Date;
      submitted_at: Date | null;
      paused_at: Date | null;
      remaining_seconds_at_pause: number | null;
      total_paused_seconds: number;
      pause_reason: string | null;
      technical_recovery_deadline_at: Date | null;
      alternative_assessment_arranged: boolean;
      title: string;
      description: string | null;
      duration_minutes: number;
      require_recording: boolean;
      require_face_detection: boolean;
      require_fullscreen: boolean;
      meeting_url: string | null;
      away_warning_seconds: number;
      enable_local_detection_test: boolean;
      require_screen_share: boolean;
      lock_on_violation: boolean;
      lock_reason: string | null;
      locked_at: Date | null;
      violation_count: number;
      cancellation_reason: string | null;
      cancelled_at: Date | null;
    }>(
      `
      SELECT 
        ea.id,
        ea.exam_id,
        ea.student_id,
        ea.attempt_number,
        ea.status,
        ea.started_at,
        ea.expires_at,
        ea.submitted_at,
        ea.paused_at,
        ea.remaining_seconds_at_pause,
        ea.total_paused_seconds,
        ea.pause_reason,
        ea.technical_recovery_deadline_at,
        ea.alternative_assessment_arranged,
        ea.lock_reason,
        ea.locked_at,
        ea.violation_count,
        ea.cancellation_reason,
        ea.cancelled_at,
        e.title,
        e.description,
        e.duration_minutes,
        e.require_recording,
        e.require_face_detection,
        e.require_fullscreen,
        e.meeting_url,
        e.away_warning_seconds,
        e.enable_local_detection_test,
        e.require_screen_share,
        e.lock_on_violation
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.id = $1;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const attempt = attemptRes.rows[0];

    // Ownership verification
    if (attempt.student_id !== studentId) {
      throw new AppError(403, 'FORBIDDEN', 'Access denied to this examination attempt');
    }

    const now = new Date();
    let currentStatus = attempt.status;
    let submittedAt = attempt.submitted_at;
    const gracePeriodMs = API_CONSTANTS.ATTEMPT_DEADLINE_GRACE_SECONDS * 1000;

    // Check if in-progress attempt has expired beyond the uniform 15-second grace window
    if (
      currentStatus === ExamAttemptStatus.IN_PROGRESS &&
      now.getTime() > new Date(attempt.expires_at).getTime() + gracePeriodMs
    ) {
      const expireClient = await pool.connect();
      try {
        await expireClient.query('BEGIN');
        const lockRes = await expireClient.query<{
          status: ExamAttemptStatus;
          submitted_at: Date | null;
          expires_at: Date;
        }>(
          `
          SELECT status, submitted_at, expires_at
          FROM exam_attempts
          WHERE id = $1
          FOR UPDATE;
        `,
          [attempt.id]
        );

        const lockedAttempt = lockRes.rows[0];
        if (
          lockedAttempt &&
          lockedAttempt.status === ExamAttemptStatus.IN_PROGRESS &&
          now.getTime() > new Date(lockedAttempt.expires_at).getTime() + gracePeriodMs
        ) {
          currentStatus = ExamAttemptStatus.AUTO_SUBMITTED;
          submittedAt = lockedAttempt.expires_at;

          await expireClient.query(
            `
            UPDATE exam_attempts
            SET status = 'AUTO_SUBMITTED',
                submitted_at = expires_at,
                updated_at = NOW()
            WHERE id = $1 AND status = 'IN_PROGRESS';
          `,
            [attempt.id]
          );

          await this.writeAuditLog(
            studentId,
            'ATTEMPT',
            attempt.id,
            'UPDATE',
            {
              event: 'ATTEMPT_AUTO_SUBMITTED',
              reason: 'EXPIRED_ON_READ',
              expires_at: lockedAttempt.expires_at,
            },
            undefined,
            expireClient
          );

          await gradingService.gradeObjectiveAnswersInTransaction(expireClient, attempt.id);
          await riskService.computeAndPersistRiskAssessment(expireClient, attempt.id);
        } else if (lockedAttempt) {
          currentStatus = lockedAttempt.status;
          submittedAt = lockedAttempt.submitted_at;
        }
        await expireClient.query('COMMIT');
      } catch (err) {
        await expireClient.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        expireClient.release();
      }
    }

    // Check if paused attempt exceeded bounded technical recovery deadline
    if (
      currentStatus === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT &&
      attempt.technical_recovery_deadline_at &&
      now.getTime() > new Date(attempt.technical_recovery_deadline_at).getTime() + gracePeriodMs
    ) {
      const expirePauseClient = await pool.connect();
      try {
        await expirePauseClient.query('BEGIN');
        const lockPauseRes = await expirePauseClient.query<{
          status: ExamAttemptStatus;
          paused_at: Date | null;
          submitted_at: Date | null;
          technical_recovery_deadline_at: Date | null;
        }>(
          `
          SELECT status, paused_at, submitted_at, technical_recovery_deadline_at
          FROM exam_attempts
          WHERE id = $1
          FOR UPDATE;
        `,
          [attempt.id]
        );
        const locked = lockPauseRes.rows[0];
        if (
          locked &&
          locked.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT &&
          locked.technical_recovery_deadline_at &&
          now.getTime() > new Date(locked.technical_recovery_deadline_at).getTime() + gracePeriodMs
        ) {
          currentStatus = ExamAttemptStatus.AUTO_SUBMITTED;
          submittedAt = locked.paused_at || now;
          await expirePauseClient.query(
            `
            UPDATE exam_attempts
            SET status = 'AUTO_SUBMITTED',
                submitted_at = $2,
                updated_at = NOW()
            WHERE id = $1 AND status = 'PAUSED_TECHNICAL_INCIDENT';
          `,
            [attempt.id, submittedAt]
          );
          await expirePauseClient.query(
            `
            UPDATE technical_incidents
            SET recovery_status = 'EXPIRED',
                resumed_at = COALESCE(resumed_at, NOW()),
                updated_at = NOW()
            WHERE attempt_id = $1 AND recovery_status IN ('OPEN', 'PAUSED');
          `,
            [attempt.id]
          );
          await this.writeAuditLog(
            studentId,
            'ATTEMPT',
            attempt.id,
            'UPDATE',
            {
              event: 'TECHNICAL_RECOVERY_WINDOW_EXPIRED',
              recovery_deadline_at: locked.technical_recovery_deadline_at,
            },
            undefined,
            expirePauseClient
          );
          await gradingService.gradeObjectiveAnswersInTransaction(expirePauseClient, attempt.id);
          await riskService.computeAndPersistRiskAssessment(expirePauseClient, attempt.id);
        } else if (locked) {
          currentStatus = locked.status;
          submittedAt = locked.submitted_at;
        }
        await expirePauseClient.query('COMMIT');
      } catch (err) {
        await expirePauseClient.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        expirePauseClient.release();
      }
    }

    // 2. Fetch sanitized questions and answer options (STRICTLY WITHHOLDING is_correct, explanation, grading_rubric)
    const questionsRes = await pool.query<{
      q_id: string;
      question_order: number;
      question_text: string;
      question_type: QuestionType;
      points: string;
      max_answer_length: number | null;
      response_instructions: string | null;
      opt_id: string | null;
      option_order: number | null;
      option_text: string | null;
    }>(
      `
      SELECT 
        q.id AS q_id,
        q.question_order,
        q.question_text,
        q.question_type,
        q.points,
        q.max_answer_length,
        q.response_instructions,
        ao.id AS opt_id,
        ao.option_order,
        ao.option_text
      FROM questions q
      LEFT JOIN answer_options ao ON ao.question_id = q.id
      WHERE q.exam_id = $1
      ORDER BY q.question_order ASC, ao.option_order ASC;
    `,
      [attempt.exam_id]
    );

    const questionsMap = new Map<string, SanitizedQuestion>();

    for (const row of questionsRes.rows) {
      if (!questionsMap.has(row.q_id)) {
        questionsMap.set(row.q_id, {
          id: row.q_id,
          question_order: row.question_order,
          question_text: row.question_text,
          question_type: row.question_type,
          points: parseFloat(row.points),
          max_answer_length: row.max_answer_length,
          response_instructions: row.response_instructions,
          options: [],
        });
      }

      if (row.opt_id) {
        questionsMap.get(row.q_id)!.options.push({
          id: row.opt_id,
          option_order: row.option_order || 1,
          option_text: row.option_text || '',
        });
      }
    }

    const sanitizedQuestions = Array.from(questionsMap.values());

    // 3. Fetch saved student answers and authoritative revisions
    const answersRes = await pool.query<{
      question_id: string;
      selected_options: string[];
      text_answer: string | null;
      version: number;
    }>(
      `
      SELECT question_id, selected_options, text_answer, version
      FROM attempt_answers
      WHERE attempt_id = $1;
    `,
      [attemptId]
    );

    const savedAnswers: Record<string, string[]> = {};
    const savedTextAnswers: Record<string, string> = {};
    const answerVersions: Record<string, number> = {};
    for (const ans of answersRes.rows) {
      savedAnswers[ans.question_id] = ans.selected_options || [];
      if (ans.text_answer !== null && ans.text_answer !== undefined) {
        savedTextAnswers[ans.question_id] = ans.text_answer;
      }
      answerVersions[ans.question_id] = ans.version || 1;
    }

    // 4. Calculate authoritative remaining seconds (frozen while PAUSED_TECHNICAL_INCIDENT)
    const remainingSeconds =
      currentStatus === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT
        ? Math.max(0, attempt.remaining_seconds_at_pause ?? 0)
        : currentStatus === ExamAttemptStatus.IN_PROGRESS
          ? Math.max(0, Math.floor((new Date(attempt.expires_at).getTime() - now.getTime()) / 1000))
          : 0;

    return {
      id: attempt.id,
      exam_id: attempt.exam_id,
      exam_title: attempt.title,
      description: attempt.description,
      student_id: attempt.student_id,
      attempt_number: attempt.attempt_number,
      status: currentStatus,
      started_at: attempt.started_at.toISOString(),
      expires_at: attempt.expires_at.toISOString(),
      submitted_at: submittedAt ? submittedAt.toISOString() : null,
      paused_at: attempt.paused_at ? attempt.paused_at.toISOString() : null,
      remaining_seconds_at_pause: attempt.remaining_seconds_at_pause,
      total_paused_seconds: attempt.total_paused_seconds ?? 0,
      pause_reason: attempt.pause_reason,
      technical_recovery_deadline_at: attempt.technical_recovery_deadline_at
        ? attempt.technical_recovery_deadline_at.toISOString()
        : null,
      alternative_assessment_arranged: Boolean(attempt.alternative_assessment_arranged),
      require_recording: attempt.require_recording,
      require_face_detection: attempt.require_face_detection,
      require_fullscreen: Boolean(attempt.require_fullscreen),
      meeting_url: attempt.meeting_url ?? null,
      away_warning_seconds: Number(attempt.away_warning_seconds ?? 20),
      enable_local_detection_test: Boolean(attempt.enable_local_detection_test),
      require_screen_share: Boolean(attempt.require_screen_share),
      lock_on_violation: Boolean(attempt.lock_on_violation),
      lock_reason: attempt.lock_reason ?? null,
      locked_at: attempt.locked_at ? attempt.locked_at.toISOString() : null,
      violation_count: Number(attempt.violation_count ?? 0),
      cancellation_reason: attempt.cancellation_reason ?? null,
      cancelled_at: attempt.cancelled_at ? attempt.cancelled_at.toISOString() : null,
      duration_minutes: attempt.duration_minutes,
      server_time: now.toISOString(),
      remaining_seconds: remainingSeconds,
      questions: sanitizedQuestions,
      saved_answers: savedAnswers,
      saved_text_answers: savedTextAnswers,
      answer_versions: answerVersions,
    };
  }

  /**
   * Autosaves a student's answer for a question with server-authoritative revision control.
   */
  public async autosaveAnswer(
    studentId: string,
    attemptId: string,
    questionId: string,
    selectedOptions: string[],
    expectedVersion?: number | null,
    clientTimestamp?: string | null,
    textAnswer?: string | null
  ): Promise<AutosaveAnswerResponse> {
    const client = await pool.connect();
    let committed = false;

    try {
      await client.query('BEGIN');

      const now = new Date();

      // 1. Lock attempt row and verify active status
      const attemptRes = await client.query<{
        id: string;
        exam_id: string;
        student_id: string;
        status: ExamAttemptStatus;
        started_at: Date;
        expires_at: Date;
      }>(
        `
        SELECT id, exam_id, student_id, status, started_at, expires_at
        FROM exam_attempts
        WHERE id = $1
        FOR UPDATE;
      `,
        [attemptId]
      );

      if (attemptRes.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found');
      }

      const attempt = attemptRes.rows[0];

      if (attempt.student_id !== studentId) {
        throw new AppError(403, 'FORBIDDEN', 'Access denied to this attempt');
      }

      if (
        attempt.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR ||
        attempt.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW
      ) {
        throw new AppError(
          409,
          attempt.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR
            ? 'ATTEMPT_CANCELLED'
            : 'ATTEMPT_LOCKED',
          `Cannot save answers on an attempt with status ${attempt.status}`
        );
      }

      if (attempt.status !== ExamAttemptStatus.IN_PROGRESS) {
        throw new AppError(
          400,
          'ATTEMPT_CONCLUDED',
          `Cannot save answers on an attempt with status ${attempt.status}`
        );
      }

      // 2. Enforce server-authoritative deadline (15 second network grace window)
      const gracePeriodMs = API_CONSTANTS.ATTEMPT_DEADLINE_GRACE_SECONDS * 1000;
      if (now.getTime() > new Date(attempt.expires_at).getTime() + gracePeriodMs) {
        // Conclude attempt as AUTO_SUBMITTED and persist atomically
        await client.query(
          `
          UPDATE exam_attempts
          SET status = 'AUTO_SUBMITTED',
              submitted_at = expires_at,
              updated_at = NOW()
          WHERE id = $1;
        `,
          [attempt.id]
        );

        await this.writeAuditLog(
          studentId,
          'ATTEMPT',
          attempt.id,
          'UPDATE',
          {
            event: 'ATTEMPT_AUTO_SUBMITTED',
            reason: 'EXPIRED_DURING_AUTOSAVE',
            expires_at: attempt.expires_at,
          },
          undefined,
          client
        );

        await gradingService.gradeObjectiveAnswersInTransaction(client, attempt.id);
        await riskService.computeAndPersistRiskAssessment(client, attempt.id);
        await client.query('COMMIT');
        committed = true;

        throw new AppError(
          403,
          'ATTEMPT_EXPIRED',
          'Examination time limit has elapsed. Attempt has been auto-submitted.'
        );
      }

      // 3. Verify question belongs to this exam
      const questionRes = await client.query<{
        id: string;
        question_type: QuestionType;
        max_answer_length: number | null;
      }>(
        `
        SELECT id, question_type, max_answer_length
        FROM questions
        WHERE id = $1 AND exam_id = $2;
      `,
        [questionId, attempt.exam_id]
      );

      if (questionRes.rows.length === 0) {
        throw new AppError(400, 'INVALID_QUESTION', 'Question does not belong to this examination');
      }

      const question = questionRes.rows[0];
      const isWritten = question.question_type === QuestionType.WRITTEN_RESPONSE;
      const normalizedTextAnswer = isWritten ? (textAnswer ?? '') : null;

      if (isWritten) {
        if (selectedOptions.length > 0) {
          throw new AppError(
            400,
            'INVALID_ANSWER_TYPE',
            'Written-response questions do not accept multiple-choice option selections'
          );
        }
        const maxLength = question.max_answer_length || 20000;
        if (normalizedTextAnswer !== null && normalizedTextAnswer.length > maxLength) {
          throw new AppError(
            400,
            'ANSWER_TOO_LONG',
            `Written answer exceeds the maximum allowed length of ${maxLength} characters`
          );
        }
      } else {
        if (textAnswer !== undefined && textAnswer !== null && textAnswer !== '') {
          throw new AppError(
            400,
            'INVALID_ANSWER_TYPE',
            'Objective questions do not accept written text responses'
          );
        }

        // 4. Validate selected options belong to this question
        if (selectedOptions.length > 0) {
          const optionsRes = await client.query<{ id: string }>(
            `
            SELECT id
            FROM answer_options
            WHERE question_id = $1 AND id = ANY($2::uuid[]);
          `,
            [questionId, selectedOptions]
          );

          if (optionsRes.rows.length !== selectedOptions.length) {
            throw new AppError(
              400,
              'INVALID_OPTIONS',
              'One or more selected option IDs are invalid for this question'
            );
          }

          // Validate choice cardinality according to question type
          if (
            (question.question_type === QuestionType.SINGLE_CHOICE ||
              question.question_type === QuestionType.TRUE_FALSE) &&
            selectedOptions.length > 1
          ) {
            throw new AppError(
              400,
              'INVALID_OPTION_COUNT',
              `${question.question_type} questions accept at most one option selection`
            );
          }
        }
      }

      // 5. Atomic Optimistic Concurrency & Revision Check with Row Lock
      const existingAnswerRes = await client.query<{
        id: string;
        version: number;
        selected_options: string[];
        text_answer: string | null;
        saved_at: Date;
      }>(
        `
        SELECT id, version, selected_options, text_answer, saved_at
        FROM attempt_answers
        WHERE attempt_id = $1 AND question_id = $2
        FOR UPDATE;
      `,
        [attemptId, questionId]
      );

      const areOptionsEqual = (a: string[], b: string[]) => {
        if (a.length !== b.length) return false;
        const setA = new Set(a);
        return b.every(opt => setA.has(opt));
      };

      let finalVersion: number;
      let finalSavedAt: Date;

      if (existingAnswerRes.rows.length > 0) {
        const existingRow = existingAnswerRes.rows[0];
        const currentVersion = existingRow.version;
        const currentOptions = (existingRow.selected_options as string[]) || [];
        const currentText = existingRow.text_answer ?? null;

        // Check expected_version
        if (expectedVersion !== undefined && expectedVersion !== null) {
          if (expectedVersion !== currentVersion) {
            const matchesIdempotentRetry = isWritten
              ? (normalizedTextAnswer ?? '') === (currentText ?? '')
              : areOptionsEqual(selectedOptions, currentOptions);

            if (matchesIdempotentRetry) {
              await client.query('COMMIT');
              committed = true;
              return {
                status: 'SAVED',
                question_id: questionId,
                version: currentVersion,
                saved_at: existingRow.saved_at.toISOString(),
                selected_options: selectedOptions,
                text_answer: normalizedTextAnswer,
              };
            }

            // Conflict detected: client's revision is stale
            throw new AppError(
              409,
              'ANSWER_VERSION_CONFLICT',
              'The answer revision is out of date. Please synchronize with the current version.',
              {
                question_id: questionId,
                current_version: currentVersion,
                current_selected_options: currentOptions,
                current_text_answer: currentText,
                saved_at: existingRow.saved_at.toISOString(),
              }
            );
          }
        }

        // Atomically update and increment version
        const updateRes = await client.query<{ version: number; saved_at: Date }>(
          `
          UPDATE attempt_answers
          SET selected_options = $1::jsonb,
              text_answer = $2,
              version = version + 1,
              saved_at = NOW(),
              client_timestamp = $3
          WHERE attempt_id = $4 AND question_id = $5 AND version = $6
          RETURNING version, saved_at;
        `,
          [
            JSON.stringify(selectedOptions),
            normalizedTextAnswer,
            clientTimestamp || now,
            attemptId,
            questionId,
            currentVersion,
          ]
        );

        if (updateRes.rows.length === 0) {
          throw new AppError(
            409,
            'ANSWER_VERSION_CONFLICT',
            'Concurrent modification detected while saving answer.',
            {
              question_id: questionId,
              current_version: currentVersion,
              current_selected_options: currentOptions,
              current_text_answer: currentText,
              saved_at: existingRow.saved_at.toISOString(),
            }
          );
        }

        finalVersion = updateRes.rows[0].version;
        finalSavedAt = updateRes.rows[0].saved_at;
      } else {
        // No existing answer: initial insert
        if (expectedVersion !== undefined && expectedVersion !== null && expectedVersion > 0) {
          throw new AppError(
            409,
            'ANSWER_VERSION_CONFLICT',
            'Answer record does not exist on server for the specified revision.',
            {
              question_id: questionId,
              current_version: 0,
              current_selected_options: [],
              current_text_answer: null,
              saved_at: now.toISOString(),
            }
          );
        }

        const insertRes = await client.query<{ version: number; saved_at: Date }>(
          `
          INSERT INTO attempt_answers (
            attempt_id, question_id, selected_options, text_answer, version, saved_at, client_timestamp
          ) VALUES ($1, $2, $3::jsonb, $4, 1, NOW(), $5)
          ON CONFLICT (attempt_id, question_id) DO NOTHING
          RETURNING version, saved_at;
        `,
          [
            attemptId,
            questionId,
            JSON.stringify(selectedOptions),
            normalizedTextAnswer,
            clientTimestamp || now,
          ]
        );

        if (insertRes.rows.length > 0) {
          finalVersion = insertRes.rows[0].version;
          finalSavedAt = insertRes.rows[0].saved_at;
        } else {
          // Concurrent insert occurred
          const refetchRes = await client.query<{
            version: number;
            selected_options: string[];
            text_answer: string | null;
            saved_at: Date;
          }>(
            `
            SELECT version, selected_options, text_answer, saved_at
            FROM attempt_answers
            WHERE attempt_id = $1 AND question_id = $2;
          `,
            [attemptId, questionId]
          );

          throw new AppError(
            409,
            'ANSWER_VERSION_CONFLICT',
            'Concurrent answer creation detected.',
            {
              question_id: questionId,
              current_version: refetchRes.rows[0]?.version || 1,
              current_selected_options: (refetchRes.rows[0]?.selected_options as string[]) || [],
              current_text_answer: refetchRes.rows[0]?.text_answer ?? null,
              saved_at: refetchRes.rows[0]?.saved_at.toISOString() || now.toISOString(),
            }
          );
        }
      }

      // Server-side Telemetry Watchdog: synthesize gap if >45s without heartbeat
      await telemetryService.checkAndSynthesizeStreamGap(client, attempt.id, attempt.started_at);

      await client.query('COMMIT');
      committed = true;

      return {
        status: 'SAVED',
        question_id: questionId,
        version: finalVersion,
        saved_at: finalSavedAt.toISOString(),
        selected_options: selectedOptions,
        text_answer: normalizedTextAnswer,
      };
    } catch (err) {
      if (!committed) {
        await client.query('ROLLBACK').catch(() => {});
      }
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Concludes and submits an examination attempt.
   * Completely idempotent: if already submitted, returns existing receipt.
   */
  public async submitAttempt(
    studentId: string,
    attemptId: string,
    ipAddress?: string
  ): Promise<SubmissionReceipt> {
    const client = await pool.connect();

    try {
      await client.query('BEGIN');

      const now = new Date();

      // 1. Lock attempt row
      const attemptRes = await client.query<{
        id: string;
        exam_id: string;
        student_id: string;
        attempt_number: number;
        status: ExamAttemptStatus;
        expires_at: Date;
        submitted_at: Date | null;
        exam_title: string;
      }>(
        `
        SELECT ea.id, ea.exam_id, ea.student_id, ea.attempt_number, ea.status,
               ea.expires_at, ea.submitted_at, e.title AS exam_title
        FROM exam_attempts ea
        JOIN exams e ON e.id = ea.exam_id
        WHERE ea.id = $1
        FOR UPDATE;
      `,
        [attemptId]
      );

      if (attemptRes.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found');
      }

      const attempt = attemptRes.rows[0];

      if (attempt.student_id !== studentId) {
        throw new AppError(403, 'FORBIDDEN', 'Access denied to this attempt');
      }

      // Idempotency: If already SUBMITTED or AUTO_SUBMITTED, return existing receipt
      if (
        attempt.status === ExamAttemptStatus.SUBMITTED ||
        attempt.status === ExamAttemptStatus.AUTO_SUBMITTED
      ) {
        await client.query('COMMIT');
        client.release();
        return this.getSubmissionReceipt(studentId, attemptId);
      }

      if (
        attempt.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR ||
        attempt.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW
      ) {
        throw new AppError(
          409,
          attempt.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR
            ? 'ATTEMPT_CANCELLED'
            : 'ATTEMPT_LOCKED',
          `Cannot submit an attempt with status ${attempt.status}`
        );
      }

      // Check deadline: if IN_PROGRESS and expired beyond 15s grace period, finalize as AUTO_SUBMITTED.
      // Paused attempts freeze their timer so they submit cleanly as SUBMITTED unless expired.
      const gracePeriodMs = API_CONSTANTS.ATTEMPT_DEADLINE_GRACE_SECONDS * 1000;
      let finalStatus: ExamAttemptStatus = ExamAttemptStatus.SUBMITTED;
      let finalSubmittedAt = now;

      if (
        attempt.status === ExamAttemptStatus.IN_PROGRESS &&
        now.getTime() > new Date(attempt.expires_at).getTime() + gracePeriodMs
      ) {
        finalStatus = ExamAttemptStatus.AUTO_SUBMITTED;
        finalSubmittedAt = attempt.expires_at;
      }

      if (attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT) {
        await client.query(
          `
          UPDATE technical_incidents
          SET recovery_status = 'DISMISSED',
              resumed_at = COALESCE(resumed_at, NOW()),
              resolution_notes = COALESCE(resolution_notes, 'Attempt submitted directly by student while paused.'),
              updated_at = NOW()
          WHERE attempt_id = $1 AND recovery_status IN ('OPEN', 'PAUSED');
        `,
          [attempt.id]
        );
      }

      // 2. Update status and submitted_at
      await client.query(
        `
        UPDATE exam_attempts
        SET status = $1,
            submitted_at = $2,
            updated_at = NOW()
        WHERE id = $3;
      `,
        [finalStatus, finalSubmittedAt, attempt.id]
      );

      // 3. Record audit log
      await this.writeAuditLog(
        studentId,
        'ATTEMPT',
        attempt.id,
        'UPDATE',
        {
          event:
            finalStatus === ExamAttemptStatus.SUBMITTED
              ? 'ATTEMPT_SUBMITTED'
              : 'ATTEMPT_AUTO_SUBMITTED',
          attempt_number: attempt.attempt_number,
          submitted_at: finalSubmittedAt,
          status: finalStatus,
        },
        ipAddress,
        client
      );

      // 4. Fetch counts for receipt before grading inserts empty answer placeholders
      const countsRes = await client.query<{
        answered_count: string;
        total_questions: string;
      }>(
        `
        SELECT 
          (
            SELECT COUNT(*)::text 
            FROM attempt_answers 
            WHERE attempt_id = $1
              AND (
                jsonb_array_length(selected_options) > 0
                OR NULLIF(BTRIM(COALESCE(text_answer, '')), '') IS NOT NULL
              )
          ) AS answered_count,
          (
            SELECT COUNT(*)::text 
            FROM questions 
            WHERE exam_id = $2
          ) AS total_questions;
      `,
        [attempt.id, attempt.exam_id]
      );

      // 5. Automatically grade objective questions, initialize written-response items, and compute risk atomically
      await gradingService.gradeObjectiveAnswersInTransaction(client, attempt.id);
      await riskService.computeAndPersistRiskAssessment(client, attempt.id);

      await client.query('COMMIT');
      client.release();

      void publishProctoringEvent(attempt.exam_id, {
        type: 'ATTEMPT_STATUS',
        exam_id: attempt.exam_id,
        attempt_id: attempt.id,
        timestamp: finalSubmittedAt.toISOString(),
        payload: {
          status: finalStatus,
          event:
            finalStatus === ExamAttemptStatus.SUBMITTED
              ? 'ATTEMPT_SUBMITTED'
              : 'ATTEMPT_AUTO_SUBMITTED',
        },
      });

      return {
        attempt_id: attempt.id,
        exam_id: attempt.exam_id,
        exam_title: attempt.exam_title,
        attempt_number: attempt.attempt_number,
        status: finalStatus,
        submitted_at: finalSubmittedAt.toISOString(),
        answered_count: parseInt(countsRes.rows[0].answered_count, 10),
        total_questions: parseInt(countsRes.rows[0].total_questions, 10),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      client.release();
      throw err;
    }
  }

  /**
   * Generates a submission receipt for a finalized attempt.
   */
  public async getSubmissionReceipt(
    studentId: string,
    attemptId: string
  ): Promise<SubmissionReceipt> {
    const res = await pool.query<{
      id: string;
      exam_id: string;
      student_id: string;
      attempt_number: number;
      status: ExamAttemptStatus;
      submitted_at: Date;
      exam_title: string;
      answered_count: string;
      total_questions: string;
    }>(
      `
      SELECT 
        ea.id,
        ea.exam_id,
        ea.student_id,
        ea.attempt_number,
        ea.status,
        COALESCE(ea.submitted_at, ea.expires_at) AS submitted_at,
        e.title AS exam_title,
        (
          SELECT COUNT(*)::text 
          FROM attempt_answers 
          WHERE attempt_id = ea.id
            AND (
              jsonb_array_length(selected_options) > 0
              OR NULLIF(BTRIM(COALESCE(text_answer, '')), '') IS NOT NULL
            )
        ) AS answered_count,
        (
          SELECT COUNT(*)::text 
          FROM questions 
          WHERE exam_id = e.id
        ) AS total_questions
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.id = $1;
    `,
      [attemptId]
    );

    if (res.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found');
    }

    const row = res.rows[0];

    if (row.student_id !== studentId) {
      throw new AppError(403, 'FORBIDDEN', 'Access denied to this attempt');
    }

    return {
      attempt_id: row.id,
      exam_id: row.exam_id,
      exam_title: row.exam_title,
      attempt_number: row.attempt_number,
      status: row.status,
      submitted_at: row.submitted_at.toISOString(),
      answered_count: parseInt(row.answered_count, 10),
      total_questions: parseInt(row.total_questions, 10),
    };
  }

  /**
   * Pauses an active exam attempt due to sustained technical failure on a camera-required exam.
   * Freezes server-authoritative remaining time within a strict bounded cumulative pause budget.
   */
  public async pauseAttemptForTechnicalIncident(
    studentId: string,
    attemptId: string,
    input: PauseAttemptForIncidentInput,
    ipAddress?: string
  ): Promise<PauseAttemptResponse> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const attemptRes = await client.query<{
        id: string;
        exam_id: string;
        student_id: string;
        status: ExamAttemptStatus;
        expires_at: Date;
        paused_at: Date | null;
        remaining_seconds_at_pause: number | null;
        total_paused_seconds: number;
        technical_recovery_deadline_at: Date | null;
        require_recording: boolean;
        require_face_detection: boolean;
      }>(
        `
        SELECT ea.id, ea.exam_id, ea.student_id, ea.status, ea.expires_at,
               ea.paused_at, ea.remaining_seconds_at_pause, ea.total_paused_seconds,
               ea.technical_recovery_deadline_at,
               e.require_recording, e.require_face_detection
        FROM exam_attempts ea
        JOIN exams e ON e.id = ea.exam_id
        WHERE ea.id = $1
        FOR UPDATE;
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

      if (!attempt.require_recording && !attempt.require_face_detection) {
        throw new AppError(
          400,
          'CAMERA_NOT_REQUIRED',
          'This examination does not require camera monitoring; technical camera failure does not pause or block completion.'
        );
      }

      const mapIncident = (row: {
        id: string;
        attempt_id: string;
        incident_type: string;
        classification: IncidentClassification;
        severity: 'LOW' | 'MEDIUM' | 'HIGH';
        camera_state: string | null;
        confidence: string | null;
        uncertainty_reason: string | null;
        explanation: string;
        reconnection_attempts: number;
        recovery_status: IncidentRecoveryStatus;
        paused_at: Date | null;
        resumed_at: Date | null;
        paused_seconds: number;
        resolution_action: TechnicalIncidentRecord['resolution_action'];
        resolved_by: string | null;
        resolution_notes: string | null;
        resolved_at: Date | null;
        metadata: Record<string, unknown>;
        created_at: Date;
      }): TechnicalIncidentRecord => ({
        id: row.id,
        attempt_id: row.attempt_id,
        incident_type: row.incident_type,
        classification: row.classification,
        severity: row.severity,
        camera_state: row.camera_state,
        confidence: row.confidence !== null ? parseFloat(row.confidence) : null,
        uncertainty_reason: row.uncertainty_reason,
        explanation: row.explanation,
        reconnection_attempts: row.reconnection_attempts,
        recovery_status: row.recovery_status,
        paused_at: row.paused_at ? row.paused_at.toISOString() : null,
        resumed_at: row.resumed_at ? row.resumed_at.toISOString() : null,
        paused_seconds: row.paused_seconds,
        resolution_action: row.resolution_action,
        resolved_by: row.resolved_by,
        resolution_notes: row.resolution_notes,
        resolved_at: row.resolved_at ? row.resolved_at.toISOString() : null,
        metadata: row.metadata || {},
        created_at: row.created_at.toISOString(),
      });

      // Idempotent return if already paused
      if (attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT) {
        const existingIncRes = await client.query<{
          id: string;
          attempt_id: string;
          incident_type: string;
          classification: IncidentClassification;
          severity: 'LOW' | 'MEDIUM' | 'HIGH';
          camera_state: string | null;
          confidence: string | null;
          uncertainty_reason: string | null;
          explanation: string;
          reconnection_attempts: number;
          recovery_status: IncidentRecoveryStatus;
          paused_at: Date | null;
          resumed_at: Date | null;
          paused_seconds: number;
          resolution_action: TechnicalIncidentRecord['resolution_action'];
          resolved_by: string | null;
          resolution_notes: string | null;
          resolved_at: Date | null;
          metadata: Record<string, unknown>;
          created_at: Date;
        }>(
          `
          UPDATE technical_incidents
          SET reconnection_attempts = GREATEST(reconnection_attempts, $2),
              updated_at = NOW()
          WHERE attempt_id = $1 AND recovery_status IN ('OPEN', 'PAUSED')
          RETURNING *;
        `,
          [attemptId, input.reconnection_attempts]
        );

        await client.query('COMMIT');
        if (
          existingIncRes.rows.length > 0 &&
          attempt.paused_at &&
          attempt.technical_recovery_deadline_at
        ) {
          return {
            attempt_id: attempt.id,
            status: attempt.status,
            paused_at: attempt.paused_at.toISOString(),
            remaining_seconds_at_pause: attempt.remaining_seconds_at_pause ?? 0,
            technical_recovery_deadline_at: attempt.technical_recovery_deadline_at.toISOString(),
            incident: mapIncident(existingIncRes.rows[0]),
          };
        }
      }

      if (
        attempt.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR ||
        attempt.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW
      ) {
        throw new AppError(
          409,
          attempt.status === ExamAttemptStatus.CANCELLED_BY_PROCTOR
            ? 'ATTEMPT_CANCELLED'
            : 'ATTEMPT_LOCKED',
          `Cannot save answers on an attempt with status ${attempt.status}`
        );
      }

      if (attempt.status !== ExamAttemptStatus.IN_PROGRESS) {
        throw new AppError(
          409,
          'ATTEMPT_NOT_PAUSABLE',
          `Cannot pause attempt with status ${attempt.status}`
        );
      }

      const maxPauseBudget = RISK_SCORING_CONSTANTS.MAX_TECHNICAL_PAUSE_SECONDS;
      if (attempt.total_paused_seconds >= maxPauseBudget) {
        throw new AppError(
          409,
          'TECHNICAL_PAUSE_LIMIT_EXCEEDED',
          `Maximum cumulative technical pause limit (${maxPauseBudget}s) exceeded; please request instructor assistance or alternative assessment.`
        );
      }

      const now = new Date();
      const remainingSecondsAtPause = Math.max(
        1,
        Math.floor((new Date(attempt.expires_at).getTime() - now.getTime()) / 1000)
      );
      const remainingPauseBudget = Math.max(60, maxPauseBudget - attempt.total_paused_seconds);
      const recoveryDeadline = new Date(now.getTime() + remainingPauseBudget * 1000);

      await client.query(
        `
        UPDATE exam_attempts
        SET status = 'PAUSED_TECHNICAL_INCIDENT',
            paused_at = $1,
            remaining_seconds_at_pause = $2,
            pause_reason = $3,
            technical_recovery_deadline_at = $4,
            updated_at = NOW()
        WHERE id = $5;
      `,
        [now, remainingSecondsAtPause, input.camera_state, recoveryDeadline, attemptId]
      );

      const incidentRes = await client.query<{
        id: string;
        attempt_id: string;
        incident_type: string;
        classification: IncidentClassification;
        severity: 'LOW' | 'MEDIUM' | 'HIGH';
        camera_state: string | null;
        confidence: string | null;
        uncertainty_reason: string | null;
        explanation: string;
        reconnection_attempts: number;
        recovery_status: IncidentRecoveryStatus;
        paused_at: Date | null;
        resumed_at: Date | null;
        paused_seconds: number;
        resolution_action: TechnicalIncidentRecord['resolution_action'];
        resolved_by: string | null;
        resolution_notes: string | null;
        resolved_at: Date | null;
        metadata: Record<string, unknown>;
        created_at: Date;
      }>(
        `
        INSERT INTO technical_incidents (
          attempt_id, incident_type, classification, severity, camera_state,
          confidence, uncertainty_reason, explanation, reconnection_attempts,
          recovery_status, paused_at, metadata
        )
        VALUES ($1, $2, 'CONFIRMED_TECHNICAL_FAILURE', 'MEDIUM', $3, $4, $5, $6, $7, 'PAUSED', $8, $9::jsonb)
        RETURNING *;
      `,
        [
          attemptId,
          input.incident_type,
          input.camera_state,
          input.confidence ?? null,
          input.uncertainty_reason || null,
          input.explanation,
          input.reconnection_attempts,
          now,
          JSON.stringify({ remaining_seconds_at_pause: remainingSecondsAtPause }),
        ]
      );

      const incidentRow = incidentRes.rows[0];

      await client.query(
        `
        INSERT INTO attempt_events (
          attempt_id, client_event_id, seq_num, event_type, question_id,
          client_timestamp, server_received_at, duration_ms, metadata
        )
        VALUES
          (
            $1, gen_random_uuid(),
            COALESCE((SELECT MAX(seq_num) + 1 FROM attempt_events WHERE attempt_id = $1), 0),
            'TECHNICAL_INCIDENT', NULL, $2, $2, NULL, $3::jsonb
          ),
          (
            $1, gen_random_uuid(),
            COALESCE((SELECT MAX(seq_num) + 2 FROM attempt_events WHERE attempt_id = $1), 1),
            'PAUSE_ATTEMPT', NULL, $2, $2, NULL, $4::jsonb
          );
      `,
        [
          attemptId,
          now,
          JSON.stringify({
            incident_id: incidentRow.id,
            camera_state: input.camera_state,
            classification: IncidentClassification.CONFIRMED_TECHNICAL_FAILURE,
            event_source: 'technical_recovery',
          }),
          JSON.stringify({
            incident_id: incidentRow.id,
            camera_state: input.camera_state,
            reason: input.explanation.slice(0, 140),
            event_source: 'technical_recovery',
          }),
        ]
      );

      await this.writeAuditLog(
        studentId,
        'ATTEMPT',
        attemptId,
        'UPDATE',
        {
          event: 'ATTEMPT_PAUSED_TECHNICAL_INCIDENT',
          incident_id: incidentRow.id,
          camera_state: input.camera_state,
          remaining_seconds_at_pause: remainingSecondsAtPause,
          recovery_deadline_at: recoveryDeadline.toISOString(),
        },
        ipAddress,
        client
      );

      await client.query('COMMIT');

      void publishProctoringEvent(attempt.exam_id, {
        type: 'TECHNICAL_INCIDENT',
        exam_id: attempt.exam_id,
        attempt_id: attemptId,
        timestamp: now.toISOString(),
        payload: {
          status: ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT,
          incident_id: incidentRow.id,
          camera_state: input.camera_state,
        },
      });

      return {
        attempt_id: attemptId,
        status: ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT,
        paused_at: now.toISOString(),
        remaining_seconds_at_pause: remainingSecondsAtPause,
        technical_recovery_deadline_at: recoveryDeadline.toISOString(),
        incident: mapIncident(incidentRow),
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Resumes a paused attempt after preflight / camera reconnection verification,
   * restoring server-authoritative remaining seconds without losing saved answers.
   */
  public async resumeAttemptFromTechnicalIncident(
    studentId: string,
    attemptId: string,
    input: ResumeAttemptFromIncidentInput,
    ipAddress?: string
  ): Promise<ResumeAttemptResponse> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const attemptRes = await client.query<{
        id: string;
        student_id: string;
        status: ExamAttemptStatus;
        expires_at: Date;
        paused_at: Date | null;
        remaining_seconds_at_pause: number | null;
        total_paused_seconds: number;
        technical_recovery_deadline_at: Date | null;
      }>(
        `
        SELECT id, student_id, status, expires_at, paused_at,
               remaining_seconds_at_pause, total_paused_seconds, technical_recovery_deadline_at
        FROM exam_attempts
        WHERE id = $1
        FOR UPDATE;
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

      const now = new Date();
      if (attempt.status === ExamAttemptStatus.IN_PROGRESS) {
        const remainingSeconds = Math.max(
          0,
          Math.floor((new Date(attempt.expires_at).getTime() - now.getTime()) / 1000)
        );
        await client.query('COMMIT');
        return {
          attempt_id: attempt.id,
          status: ExamAttemptStatus.IN_PROGRESS,
          resumed_at: now.toISOString(),
          expires_at: attempt.expires_at.toISOString(),
          remaining_seconds: remainingSeconds,
          total_paused_seconds: attempt.total_paused_seconds,
          incident_id: input.incident_id ?? null,
        };
      }

      if (attempt.status !== ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT) {
        throw new AppError(
          409,
          'ATTEMPT_NOT_PAUSED',
          `Cannot resume attempt with status ${attempt.status}`
        );
      }

      if (!input.preflight_verified) {
        throw new AppError(
          400,
          'PREFLIGHT_VERIFICATION_REQUIRED',
          'Camera reconnection preflight check must pass before resuming.'
        );
      }

      // Never trust a bare client boolean preflight_verified: require either structured healthy
      // frame/track metrics observed within the recovery window OR a recent CAMERA_RECOVERED
      // telemetry event persisted after paused_at.
      let verificationSource: string | null = null;
      const att = input.diagnostic_attestation;
      if (att) {
        const observedAgeMs = Math.abs(now.getTime() - new Date(att.observed_at).getTime());
        const healthyAttestation =
          att.track_ready_state === 'live' &&
          !att.track_muted &&
          att.frame_width > 0 &&
          att.frame_height > 0 &&
          att.luminance_mean >= RISK_SCORING_CONSTANTS.BLACK_FRAME_LUMINANCE_THRESHOLD &&
          att.variance >= RISK_SCORING_CONSTANTS.OBSCURED_VARIANCE_THRESHOLD &&
          observedAgeMs <= 120_000;
        if (!healthyAttestation) {
          throw new AppError(
            400,
            'DIAGNOSTIC_ATTESTATION_INVALID',
            'Submitted camera diagnostic metrics indicate camera is still unavailable, dark, obscured, or stale.'
          );
        }
        verificationSource = 'CLIENT_TELEMETRY_ATTESTATION';
      } else {
        const recentRecoveredRes = await client.query<{ id: string }>(
          `
          SELECT id
          FROM attempt_events
          WHERE attempt_id = $1
            AND event_type = 'CAMERA_DIAGNOSTIC'
            AND metadata->>'camera_state' = 'CAMERA_RECOVERED'
            AND server_received_at >= COALESCE($2::timestamptz, NOW() - INTERVAL '2 minutes')
          ORDER BY server_received_at DESC
          LIMIT 1;
        `,
          [attemptId, attempt.paused_at]
        );
        if (recentRecoveredRes.rows.length > 0) {
          verificationSource = 'RECENT_CAMERA_RECOVERED_TELEMETRY';
        }
      }

      if (!verificationSource) {
        throw new AppError(
          400,
          'DIAGNOSTIC_ATTESTATION_REQUIRED',
          'Client preflight_verified boolean cannot resume an attempt without corroborating healthy camera frame metrics or recent CAMERA_RECOVERED telemetry.'
        );
      }

      if (
        attempt.technical_recovery_deadline_at &&
        now.getTime() > new Date(attempt.technical_recovery_deadline_at).getTime()
      ) {
        throw new AppError(
          409,
          'RECOVERY_WINDOW_EXPIRED',
          'Technical recovery window has expired; instructor review or alternative assessment is required.'
        );
      }

      const pausedAt = attempt.paused_at ? new Date(attempt.paused_at) : now;
      const pausedSeconds = Math.max(0, Math.round((now.getTime() - pausedAt.getTime()) / 1000));
      const newTotalPausedSeconds = attempt.total_paused_seconds + pausedSeconds;
      const remainingSeconds = Math.max(1, attempt.remaining_seconds_at_pause ?? 0);
      const newExpiresAt = new Date(now.getTime() + remainingSeconds * 1000);

      await client.query(
        `
        UPDATE exam_attempts
        SET status = 'IN_PROGRESS',
            paused_at = NULL,
            remaining_seconds_at_pause = NULL,
            pause_reason = NULL,
            technical_recovery_deadline_at = NULL,
            total_paused_seconds = $1,
            expires_at = $2,
            updated_at = NOW()
        WHERE id = $3;
      `,
        [newTotalPausedSeconds, newExpiresAt, attemptId]
      );

      const updatedIncidentRes = await client.query<{ id: string }>(
        `
        UPDATE technical_incidents
        SET recovery_status = 'RECOVERED',
            resumed_at = $1,
            paused_seconds = $2,
            reconnection_attempts = GREATEST(reconnection_attempts, $3),
            updated_at = NOW()
        WHERE attempt_id = $4 AND recovery_status IN ('OPEN', 'PAUSED')
        RETURNING id;
      `,
        [now, pausedSeconds, input.reconnection_attempts, attemptId]
      );

      const resolvedIncidentId = updatedIncidentRes.rows[0]?.id ?? input.incident_id ?? null;

      await client.query(
        `
        INSERT INTO attempt_events (
          attempt_id, client_event_id, seq_num, event_type, question_id,
          client_timestamp, server_received_at, duration_ms, metadata
        )
        VALUES (
          $1, gen_random_uuid(),
          COALESCE((SELECT MAX(seq_num) + 1 FROM attempt_events WHERE attempt_id = $1), 0),
          'RESUME_ATTEMPT', NULL, $2, $2, $3, $4::jsonb
        );
      `,
        [
          attemptId,
          now,
          pausedSeconds * 1000,
          JSON.stringify({
            incident_id: resolvedIncidentId || undefined,
            camera_state: input.camera_state,
            reconnection_attempt: input.reconnection_attempts,
            event_source: 'technical_recovery',
          }),
        ]
      );

      await this.writeAuditLog(
        studentId,
        'ATTEMPT',
        attemptId,
        'UPDATE',
        {
          event: 'ATTEMPT_RESUMED_FROM_TECHNICAL_INCIDENT',
          incident_id: resolvedIncidentId,
          paused_seconds: pausedSeconds,
          restored_remaining_seconds: remainingSeconds,
          new_expires_at: newExpiresAt.toISOString(),
          verification_source: verificationSource,
          client_reported_only: true,
        },
        ipAddress,
        client
      );

      await client.query('COMMIT');

      return {
        attempt_id: attemptId,
        status: ExamAttemptStatus.IN_PROGRESS,
        resumed_at: now.toISOString(),
        expires_at: newExpiresAt.toISOString(),
        remaining_seconds: remainingSeconds,
        total_paused_seconds: newTotalPausedSeconds,
        incident_id: resolvedIncidentId,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async lockAttemptOnViolation(
    studentId: string,
    attemptId: string,
    input: { violation_type: string; reason: string },
    ipAddress?: string
  ): Promise<{
    attempt_id: string;
    status: ExamAttemptStatus;
    lock_reason: string;
    locked_at: string;
    violation_count: number;
    remaining_seconds_at_pause: number;
  }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const attRes = await client.query<{
        id: string;
        exam_id: string;
        student_id: string;
        status: ExamAttemptStatus;
        expires_at: Date;
        remaining_seconds_at_pause: number | null;
        violation_count: number;
        lock_on_violation: boolean;
      }>(
        `
        SELECT ea.id, ea.exam_id, ea.student_id, ea.status, ea.expires_at,
               ea.remaining_seconds_at_pause, ea.violation_count, e.lock_on_violation
        FROM exam_attempts ea
        JOIN exams e ON e.id = ea.exam_id
        WHERE ea.id = $1
        FOR UPDATE;
      `,
        [attemptId]
      );

      if (attRes.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
      }

      const attempt = attRes.rows[0];
      if (attempt.student_id !== studentId) {
        throw new AppError(403, 'FORBIDDEN', 'Access denied to this examination attempt');
      }
      if (!attempt.lock_on_violation) {
        throw new AppError(
          400,
          'VIOLATION_LOCK_DISABLED',
          'Violation lock is not enabled for this examination'
        );
      }

      const now = new Date();
      if (attempt.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW) {
        await client.query('COMMIT');
        return {
          attempt_id: attempt.id,
          status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
          lock_reason: input.reason,
          locked_at: now.toISOString(),
          violation_count: Number(attempt.violation_count),
          remaining_seconds_at_pause: Math.max(0, attempt.remaining_seconds_at_pause ?? 0),
        };
      }

      if (attempt.status !== ExamAttemptStatus.IN_PROGRESS) {
        throw new AppError(
          409,
          'ATTEMPT_NOT_LOCKABLE',
          `Cannot lock attempt with status ${attempt.status}`
        );
      }

      const remainingSeconds = Math.max(
        0,
        Math.floor((new Date(attempt.expires_at).getTime() - now.getTime()) / 1000)
      );
      const nextCount = Number(attempt.violation_count ?? 0) + 1;

      await client.query(
        `
        UPDATE exam_attempts
        SET status = 'LOCKED_PROCTOR_REVIEW',
            paused_at = $1,
            remaining_seconds_at_pause = $2,
            lock_reason = $3,
            locked_at = $1,
            violation_count = $4,
            updated_at = NOW()
        WHERE id = $5;
      `,
        [now, remainingSeconds, input.reason, nextCount, attemptId]
      );

      await this.writeAuditLog(
        studentId,
        'ATTEMPT',
        attemptId,
        'UPDATE',
        {
          event: 'ATTEMPT_LOCKED_PROCTOR_REVIEW',
          violation_type: input.violation_type,
          reason: input.reason,
          violation_count: nextCount,
          remaining_seconds_at_pause: remainingSeconds,
        },
        ipAddress,
        client
      );

      await client.query('COMMIT');

      void publishProctoringEvent(attempt.exam_id, {
        type: 'ATTEMPT_STATUS',
        exam_id: attempt.exam_id,
        attempt_id: attemptId,
        timestamp: now.toISOString(),
        payload: {
          status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
          event: 'ATTEMPT_LOCKED_PROCTOR_REVIEW',
          violation_type: input.violation_type,
          reason: input.reason,
          violation_count: nextCount,
        },
      });

      return {
        attempt_id: attemptId,
        status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
        lock_reason: input.reason,
        locked_at: now.toISOString(),
        violation_count: nextCount,
        remaining_seconds_at_pause: remainingSeconds,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async unlockAttemptWithCode(
    studentId: string,
    attemptId: string,
    unlockCode: string,
    ipAddress?: string
  ): Promise<{
    attempt_id: string;
    status: ExamAttemptStatus;
    expires_at: string;
    remaining_seconds: number;
  }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const attRes = await client.query<{
        id: string;
        exam_id: string;
        student_id: string;
        status: ExamAttemptStatus;
        remaining_seconds_at_pause: number | null;
        total_paused_seconds: number;
        paused_at: Date | null;
        supervisor_unlock_code_hash: string | null;
      }>(
        `
        SELECT ea.id, ea.exam_id, ea.student_id, ea.status,
               ea.remaining_seconds_at_pause, ea.total_paused_seconds, ea.paused_at,
               e.supervisor_unlock_code_hash
        FROM exam_attempts ea
        JOIN exams e ON e.id = ea.exam_id
        WHERE ea.id = $1
        FOR UPDATE;
      `,
        [attemptId]
      );

      if (attRes.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
      }

      const attempt = attRes.rows[0];
      if (attempt.student_id !== studentId) {
        throw new AppError(403, 'FORBIDDEN', 'Access denied to this examination attempt');
      }
      if (attempt.status !== ExamAttemptStatus.LOCKED_PROCTOR_REVIEW) {
        throw new AppError(
          409,
          'ATTEMPT_NOT_LOCKED',
          `Cannot unlock attempt with status ${attempt.status}`
        );
      }
      if (!attempt.supervisor_unlock_code_hash) {
        throw new AppError(
          403,
          'INVALID_UNLOCK_CODE',
          'Supervisor unlock code is not configured for this examination'
        );
      }

      const isValid = await argon2.verify(attempt.supervisor_unlock_code_hash, unlockCode.trim());
      if (!isValid) {
        throw new AppError(403, 'INVALID_UNLOCK_CODE', 'Invalid supervisor unlock code');
      }

      const now = new Date();
      const remainingSeconds = Math.max(0, attempt.remaining_seconds_at_pause ?? 0);
      const newExpiresAt = new Date(now.getTime() + remainingSeconds * 1000);
      const pausedDelta = attempt.paused_at
        ? Math.max(0, Math.floor((now.getTime() - new Date(attempt.paused_at).getTime()) / 1000))
        : 0;
      const newTotalPaused = Number(attempt.total_paused_seconds ?? 0) + pausedDelta;

      await client.query(
        `
        UPDATE exam_attempts
        SET status = 'IN_PROGRESS',
            expires_at = $1,
            paused_at = NULL,
            remaining_seconds_at_pause = NULL,
            total_paused_seconds = $2,
            lock_reason = NULL,
            locked_at = NULL,
            updated_at = NOW()
        WHERE id = $3;
      `,
        [newExpiresAt, newTotalPaused, attemptId]
      );

      await this.writeAuditLog(
        studentId,
        'ATTEMPT',
        attemptId,
        'UPDATE',
        {
          event: 'ATTEMPT_UNLOCKED_WITH_CODE',
          remaining_seconds: remainingSeconds,
          expires_at: newExpiresAt.toISOString(),
        },
        ipAddress,
        client
      );

      await client.query('COMMIT');

      void publishProctoringEvent(attempt.exam_id, {
        type: 'ATTEMPT_STATUS',
        exam_id: attempt.exam_id,
        attempt_id: attemptId,
        timestamp: now.toISOString(),
        payload: {
          status: ExamAttemptStatus.IN_PROGRESS,
          event: 'ATTEMPT_UNLOCKED_WITH_CODE',
          remaining_seconds: remainingSeconds,
        },
      });

      return {
        attempt_id: attemptId,
        status: ExamAttemptStatus.IN_PROGRESS,
        expires_at: newExpiresAt.toISOString(),
        remaining_seconds: remainingSeconds,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }
}

export const attemptService = new AttemptService();
