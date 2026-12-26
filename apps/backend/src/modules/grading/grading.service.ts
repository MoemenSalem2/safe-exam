import type { PoolClient } from 'pg';
import { pool } from '../../config/database.js';
import { AppError } from '../../middleware/errorHandler.js';
import { serializeCsv } from '../../services/csv.util.js';
import {
  AnswerGradingStatus,
  ExamAttemptStatus,
  ExamStatus,
  GradingStatus,
  QuestionType,
  type AnswerOptionEntity,
  type AttemptAnswerGradingDetail,
  type AttemptGradeHistoryEntry,
  type ExamGradebookResponse,
  type ExamGradebookRow,
  type GradebookQueryParams,
  type GradeCorrectionInput,
  type GradingDashboardExamSummary,
  type GradingDashboardOverview,
  type InstructorAttemptGradingDetail,
  type ManualGradeDraftInput,
  type ManualGradeFinalizeInput,
  type ManualGradeReopenInput,
  type PublicationReadinessSummary,
  type PublishResultsInput,
  type PublishResultsResponse,
  type StudentPublishedResultDetail,
  type StudentPublishedResultOption,
  type StudentPublishedResultQuestion,
  type StudentPublishedResultSummary,
} from '@safe-exam/shared';

function roundScore(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function normalizeUuidInput(id: string): string {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!uuidRegex.test(id)) {
    throw new AppError(400, 'VALIDATION_ERROR', 'Invalid identifier format');
  }
  return id;
}

export class GradingService {
  private computeExamStatus(isPublished: boolean, _startWindow: Date, endWindow: Date): ExamStatus {
    if (!isPublished) return ExamStatus.DRAFT;
    if (new Date() > new Date(endWindow)) return ExamStatus.CLOSED;
    return ExamStatus.PUBLISHED;
  }

  private async writeAuditLog(
    client: PoolClient,
    actorId: string,
    targetType: 'EXAM' | 'USER' | 'QUESTION' | 'ATTEMPT',
    targetId: string,
    action: 'CREATE' | 'UPDATE' | 'DELETE' | 'PUBLISH' | 'OVERRIDE_GRADE',
    diffPayload: Record<string, unknown>,
    ipAddress = '127.0.0.1'
  ): Promise<void> {
    const validIp =
      ipAddress === '::1' || !ipAddress ? '127.0.0.1' : ipAddress.replace('::ffff:', '');
    await client.query(
      `
      INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
      VALUES ($1, $2, $3, $4, $5, $6::inet);
    `,
      [actorId, targetType, targetId, action, JSON.stringify(diffPayload), validIp]
    );
  }

  private async verifyExamOwnership(
    client: PoolClient,
    examId: string,
    userId: string,
    isAdmin: boolean
  ): Promise<{
    id: string;
    instructor_id: string;
    title: string;
    passing_score: string;
    is_published: boolean;
    start_window: Date;
    end_window: Date;
    allow_solution_review: boolean;
    results_published_at: Date | null;
  }> {
    normalizeUuidInput(examId);
    const res = await client.query<{
      id: string;
      instructor_id: string;
      title: string;
      passing_score: string;
      is_published: boolean;
      start_window: Date;
      end_window: Date;
      allow_solution_review: boolean;
      results_published_at: Date | null;
    }>(
      `
      SELECT id, instructor_id, title, passing_score, is_published, start_window, end_window,
             allow_solution_review, results_published_at
      FROM exams
      WHERE id = $1;
    `,
      [examId]
    );

    if (res.rows.length === 0) {
      throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found');
    }

    const exam = res.rows[0];
    if (!isAdmin && exam.instructor_id !== userId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to access grading for this examination'
      );
    }

    return exam;
  }

  /**
   * Automatically grades all objective questions for a concluded attempt within an active
   * PostgreSQL transaction, prepares WRITTEN_RESPONSE items for manual grading, and recomputes
   * authoritative attempt totals and grading_status idempotently.
   */
  public async gradeObjectiveAnswersInTransaction(
    client: PoolClient,
    attemptId: string
  ): Promise<void> {
    const attemptRes = await client.query<{
      id: string;
      exam_id: string;
      status: ExamAttemptStatus;
      grading_status: GradingStatus;
      passing_score: string;
    }>(
      `
      SELECT ea.id, ea.exam_id, ea.status, ea.grading_status, e.passing_score
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.id = $1
      FOR UPDATE OF ea;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const attempt = attemptRes.rows[0];

    if (
      attempt.status !== ExamAttemptStatus.SUBMITTED &&
      attempt.status !== ExamAttemptStatus.AUTO_SUBMITTED
    ) {
      throw new AppError(
        400,
        'ATTEMPT_NOT_SUBMITTED',
        'Only submitted or auto-submitted attempts can be graded'
      );
    }

    const questionsRes = await client.query<{
      id: string;
      question_type: QuestionType;
      points: string;
    }>(
      `
      SELECT id, question_type, points
      FROM questions
      WHERE exam_id = $1
      ORDER BY question_order ASC;
    `,
      [attempt.exam_id]
    );

    const questionIds = questionsRes.rows.map(q => q.id);
    const correctOptionsMap = new Map<string, Set<string>>();

    if (questionIds.length > 0) {
      const optionsRes = await client.query<{
        id: string;
        question_id: string;
        is_correct: boolean;
      }>(
        `
        SELECT id, question_id, is_correct
        FROM answer_options
        WHERE question_id = ANY($1::uuid[]) AND is_correct = TRUE;
      `,
        [questionIds]
      );

      for (const opt of optionsRes.rows) {
        const set = correctOptionsMap.get(opt.question_id) || new Set<string>();
        set.add(opt.id);
        correctOptionsMap.set(opt.question_id, set);
      }
    }

    const existingAnswersRes = await client.query<{
      id: string;
      question_id: string;
      selected_options: string[];
      text_answer: string | null;
      grading_status: AnswerGradingStatus;
    }>(
      `
      SELECT id, question_id, selected_options, text_answer, grading_status
      FROM attempt_answers
      WHERE attempt_id = $1
      FOR UPDATE;
    `,
      [attemptId]
    );

    const answerMap = new Map(existingAnswersRes.rows.map(a => [a.question_id, a]));

    for (const q of questionsRes.rows) {
      const maxPoints = roundScore(parseFloat(q.points));
      const existing = answerMap.get(q.id);

      if (q.question_type === QuestionType.WRITTEN_RESPONSE) {
        if (!existing) {
          await client.query(
            `
            INSERT INTO attempt_answers (
              attempt_id, question_id, selected_options, text_answer,
              is_correct, awarded_points, grading_status, version, saved_at
            )
            VALUES ($1, $2, '[]'::jsonb, NULL, NULL, NULL, 'MANUAL_PENDING', 1, NOW())
            ON CONFLICT (attempt_id, question_id) DO NOTHING;
          `,
            [attemptId, q.id]
          );
        } else if (existing.grading_status === AnswerGradingStatus.PENDING) {
          await client.query(
            `
            UPDATE attempt_answers
            SET grading_status = 'MANUAL_PENDING'
            WHERE id = $1;
          `,
            [existing.id]
          );
        }
        continue;
      }

      // Objective question scoring (SINGLE_CHOICE, TRUE_FALSE, MULTIPLE_CHOICE)
      const correctSet = correctOptionsMap.get(q.id) || new Set<string>();
      const rawSelected = Array.isArray(existing?.selected_options)
        ? existing.selected_options
        : [];
      const uniqueSelected = Array.from(new Set(rawSelected));

      let awarded = 0;
      let isCorrect = false;

      if (
        q.question_type === QuestionType.SINGLE_CHOICE ||
        q.question_type === QuestionType.TRUE_FALSE
      ) {
        if (
          uniqueSelected.length === 1 &&
          correctSet.size === 1 &&
          correctSet.has(uniqueSelected[0])
        ) {
          isCorrect = true;
          awarded = maxPoints;
        }
      } else if (q.question_type === QuestionType.MULTIPLE_CHOICE) {
        const totalCorrect = correctSet.size;
        if (totalCorrect > 0) {
          let selectedCorrect = 0;
          let selectedIncorrect = 0;
          for (const optId of uniqueSelected) {
            if (correctSet.has(optId)) {
              selectedCorrect++;
            } else {
              selectedIncorrect++;
            }
          }
          const rawScore = ((selectedCorrect - selectedIncorrect) / totalCorrect) * maxPoints;
          awarded = roundScore(Math.max(0, Math.min(maxPoints, rawScore)));
          isCorrect = selectedCorrect === totalCorrect && selectedIncorrect === 0;
        }
      }

      if (existing) {
        await client.query(
          `
          UPDATE attempt_answers
          SET is_correct = $1,
              awarded_points = $2,
              grading_status = 'AUTO_GRADED',
              graded_at = NOW()
          WHERE id = $3;
        `,
          [isCorrect, awarded, existing.id]
        );
      } else {
        await client.query(
          `
          INSERT INTO attempt_answers (
            attempt_id, question_id, selected_options, text_answer,
            is_correct, awarded_points, grading_status, graded_at, version, saved_at
          )
          VALUES ($1, $2, '[]'::jsonb, NULL, $3, $4, 'AUTO_GRADED', NOW(), 1, NOW())
          ON CONFLICT (attempt_id, question_id)
          DO UPDATE SET
            is_correct = EXCLUDED.is_correct,
            awarded_points = EXCLUDED.awarded_points,
            grading_status = 'AUTO_GRADED',
            graded_at = NOW();
        `,
          [attemptId, q.id, isCorrect, awarded]
        );
      }
    }

    await this.recomputeAttemptTotals(client, attemptId);
  }

  /**
   * Recomputes max_possible_score, auto_graded_score, manual_graded_score, total_score,
   * percentage_score, is_passed, and grading_status from persisted questions + attempt_answers.
   */
  public async recomputeAttemptTotals(
    client: PoolClient,
    attemptId: string,
    gradedByUserId?: string
  ): Promise<{
    maxPossible: number;
    autoScore: number;
    manualScore: number;
    totalScore: number;
    percentageScore: number;
    isPassed: boolean;
    gradingStatus: GradingStatus;
  }> {
    const attemptRes = await client.query<{
      id: string;
      exam_id: string;
      passing_score: string;
      graded_by: string | null;
    }>(
      `
      SELECT ea.id, ea.exam_id, e.passing_score, ea.graded_by
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.id = $1
      FOR UPDATE OF ea;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Attempt not found');
    }

    const attempt = attemptRes.rows[0];
    const passingScore = parseFloat(attempt.passing_score);

    const rowsRes = await client.query<{
      question_type: QuestionType;
      points: string;
      answer_grading_status: AnswerGradingStatus | null;
      awarded_points: string | null;
    }>(
      `
      SELECT
        q.question_type,
        q.points,
        aa.grading_status AS answer_grading_status,
        aa.awarded_points
      FROM questions q
      LEFT JOIN attempt_answers aa
        ON aa.question_id = q.id AND aa.attempt_id = $1
      WHERE q.exam_id = $2;
    `,
      [attemptId, attempt.exam_id]
    );

    let maxPossible = 0;
    let autoScore = 0;
    let manualScore = 0;
    let writtenTotal = 0;
    let writtenGraded = 0;
    let writtenDraftOrGraded = 0;

    for (const row of rowsRes.rows) {
      const qPoints = roundScore(parseFloat(row.points));
      maxPossible += qPoints;

      if (row.question_type === QuestionType.WRITTEN_RESPONSE) {
        writtenTotal++;
        if (row.answer_grading_status === AnswerGradingStatus.GRADED) {
          writtenGraded++;
          writtenDraftOrGraded++;
          if (row.awarded_points !== null) {
            manualScore += parseFloat(row.awarded_points);
          }
        } else if (row.answer_grading_status === AnswerGradingStatus.MANUAL_DRAFT) {
          writtenDraftOrGraded++;
        }
      } else {
        if (row.awarded_points !== null) {
          autoScore += parseFloat(row.awarded_points);
        }
      }
    }

    maxPossible = roundScore(maxPossible);
    autoScore = roundScore(autoScore);
    manualScore = roundScore(manualScore);
    const totalScore = roundScore(autoScore + manualScore);
    const percentageScore = maxPossible > 0 ? roundScore((totalScore / maxPossible) * 100) : 0;
    const isPassed = percentageScore >= passingScore;

    let nextGradingStatus: GradingStatus;
    let setCompletedAtSql = 'NULL';

    if (writtenTotal === 0) {
      nextGradingStatus = GradingStatus.AUTO_GRADED;
      setCompletedAtSql = 'COALESCE(grading_completed_at, NOW())';
    } else if (writtenGraded === writtenTotal) {
      nextGradingStatus = GradingStatus.GRADED;
      setCompletedAtSql = 'COALESCE(grading_completed_at, NOW())';
    } else if (writtenDraftOrGraded > 0) {
      nextGradingStatus = GradingStatus.IN_PROGRESS;
      setCompletedAtSql = 'NULL';
    } else {
      nextGradingStatus = GradingStatus.PENDING_MANUAL;
      setCompletedAtSql = 'NULL';
    }

    const nextGradedBy =
      nextGradingStatus === GradingStatus.GRADED
        ? gradedByUserId || attempt.graded_by
        : attempt.graded_by;

    await client.query(
      `
      UPDATE exam_attempts
      SET max_possible_score = $1,
          auto_graded_score = $2,
          manual_graded_score = $3,
          total_score = $4,
          percentage_score = $5,
          is_passed = $6,
          grading_status = $7,
          grading_completed_at = ${setCompletedAtSql},
          graded_by = $8,
          updated_at = NOW()
      WHERE id = $9;
    `,
      [
        maxPossible,
        autoScore,
        manualScore,
        totalScore,
        percentageScore,
        isPassed,
        nextGradingStatus,
        nextGradedBy,
        attemptId,
      ]
    );

    return {
      maxPossible,
      autoScore,
      manualScore,
      totalScore,
      percentageScore,
      isPassed,
      gradingStatus: nextGradingStatus,
    };
  }

  /**
   * Instructor Grading Dashboard Overview across owned exams.
   */
  public async getGradingDashboard(
    userId: string,
    isAdmin: boolean
  ): Promise<GradingDashboardOverview> {
    const ownerFilter = isAdmin ? '' : 'WHERE e.instructor_id = $1';
    const params = isAdmin ? [] : [userId];

    const res = await pool.query<{
      id: string;
      title: string;
      is_published: boolean;
      start_window: Date;
      end_window: Date;
      passing_score: string;
      allow_solution_review: boolean;
      results_published_at: Date | null;
      total_points: string;
      submitted_attempts_count: string;
      auto_graded_count: string;
      pending_manual_count: string;
      in_progress_grading_count: string;
      graded_count: string;
      published_count: string;
    }>(
      `
      SELECT
        e.id,
        e.title,
        e.is_published,
        e.start_window,
        e.end_window,
        e.passing_score,
        e.allow_solution_review,
        e.results_published_at,
        COALESCE(qagg.total_points, 0)::text AS total_points,
        COUNT(ea.id) FILTER (WHERE ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED'))::text AS submitted_attempts_count,
        COUNT(ea.id) FILTER (WHERE ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND ea.grading_status = 'AUTO_GRADED')::text AS auto_graded_count,
        COUNT(ea.id) FILTER (WHERE ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND ea.grading_status = 'PENDING_MANUAL')::text AS pending_manual_count,
        COUNT(ea.id) FILTER (WHERE ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND ea.grading_status = 'IN_PROGRESS')::text AS in_progress_grading_count,
        COUNT(ea.id) FILTER (WHERE ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND ea.grading_status = 'GRADED')::text AS graded_count,
        COUNT(ea.id) FILTER (WHERE ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED') AND ea.is_result_published = TRUE)::text AS published_count
      FROM exams e
      LEFT JOIN (
        SELECT exam_id, COALESCE(SUM(points), 0) AS total_points
        FROM questions
        GROUP BY exam_id
      ) qagg ON qagg.exam_id = e.id
      LEFT JOIN exam_attempts ea ON ea.exam_id = e.id
      ${ownerFilter}
      GROUP BY e.id, qagg.total_points
      ORDER BY pending_manual_count DESC, e.end_window DESC;
    `,
      params
    );

    let totalSubmittedAttempts = 0;
    let pendingManualAttempts = 0;
    let readyToPublishAttempts = 0;
    let publishedAttempts = 0;

    const exams: GradingDashboardExamSummary[] = res.rows.map(r => {
      const submittedCount = parseInt(r.submitted_attempts_count, 10);
      const autoGradedCount = parseInt(r.auto_graded_count, 10);
      const pendingManualCount = parseInt(r.pending_manual_count, 10);
      const inProgressCount = parseInt(r.in_progress_grading_count, 10);
      const gradedCount = parseInt(r.graded_count, 10);
      const publishedCount = parseInt(r.published_count, 10);

      totalSubmittedAttempts += submittedCount;
      pendingManualAttempts += pendingManualCount + inProgressCount;
      const readyUnpublished = Math.max(0, autoGradedCount + gradedCount - publishedCount);
      readyToPublishAttempts += readyUnpublished;
      publishedAttempts += publishedCount;

      return {
        id: r.id,
        title: r.title,
        status: this.computeExamStatus(r.is_published, r.start_window, r.end_window),
        end_window: r.end_window.toISOString(),
        total_points: roundScore(parseFloat(r.total_points)),
        passing_score: parseFloat(r.passing_score),
        submitted_attempts_count: submittedCount,
        auto_graded_count: autoGradedCount,
        pending_manual_count: pendingManualCount,
        in_progress_grading_count: inProgressCount,
        graded_count: gradedCount,
        published_count: publishedCount,
        results_published_at: r.results_published_at ? r.results_published_at.toISOString() : null,
        allow_solution_review: r.allow_solution_review,
      };
    });

    return {
      total_submitted_attempts: totalSubmittedAttempts,
      pending_manual_attempts: pendingManualAttempts,
      ready_to_publish_attempts: readyToPublishAttempts,
      published_attempts: publishedAttempts,
      exams,
    };
  }

  /**
   * Exam Gradebook with summary statistics, filtering, and pagination.
   */
  public async getExamGradebook(
    examId: string,
    userId: string,
    isAdmin: boolean,
    query: GradebookQueryParams
  ): Promise<ExamGradebookResponse> {
    const client = await pool.connect();
    try {
      const exam = await this.verifyExamOwnership(client, examId, userId, isAdmin);

      const totalsRes = await client.query<{
        total_points: string;
        total_written_questions: string;
      }>(
        `
        SELECT
          COALESCE(SUM(points), 0)::text AS total_points,
          COUNT(*) FILTER (WHERE question_type = 'WRITTEN_RESPONSE')::text AS total_written_questions
        FROM questions
        WHERE exam_id = $1;
      `,
        [examId]
      );

      const examTotalPoints = roundScore(parseFloat(totalsRes.rows[0]?.total_points || '0'));
      const totalWrittenQuestions = parseInt(totalsRes.rows[0]?.total_written_questions || '0', 10);

      const summaryRes = await client.query<{
        total_submitted: string;
        graded_count: string;
        pending_manual_count: string;
        published_count: string;
        average_score: string | null;
        average_percentage: string | null;
        pass_rate: string | null;
      }>(
        `
        SELECT
          COUNT(*)::text AS total_submitted,
          COUNT(*) FILTER (WHERE grading_status IN ('AUTO_GRADED', 'GRADED'))::text AS graded_count,
          COUNT(*) FILTER (WHERE grading_status IN ('PENDING_MANUAL', 'IN_PROGRESS', 'NOT_STARTED'))::text AS pending_manual_count,
          COUNT(*) FILTER (WHERE is_result_published = TRUE)::text AS published_count,
          ROUND(AVG(total_score) FILTER (WHERE total_score IS NOT NULL), 2)::text AS average_score,
          ROUND(AVG(percentage_score) FILTER (WHERE percentage_score IS NOT NULL), 2)::text AS average_percentage,
          ROUND(
            (COUNT(*) FILTER (WHERE is_passed = TRUE)::numeric / NULLIF(COUNT(*) FILTER (WHERE is_passed IS NOT NULL), 0)) * 100,
            2
          )::text AS pass_rate
        FROM exam_attempts
        WHERE exam_id = $1 AND status IN ('SUBMITTED', 'AUTO_SUBMITTED');
      `,
        [examId]
      );

      const whereClauses = [`ea.exam_id = $1`, `ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED')`];
      const params: unknown[] = [examId];
      let pIdx = 2;

      if (query.search && query.search.trim() !== '') {
        whereClauses.push(
          `(CONCAT(u.first_name, ' ', u.last_name) ILIKE $${pIdx} OR u.email ILIKE $${pIdx})`
        );
        params.push(`%${query.search.trim()}%`);
        pIdx++;
      }

      if (query.attempt_status && query.attempt_status !== 'all') {
        whereClauses.push(`ea.status = $${pIdx++}`);
        params.push(query.attempt_status);
      }

      if (query.grading_status && query.grading_status !== 'all') {
        whereClauses.push(`ea.grading_status = $${pIdx++}`);
        params.push(query.grading_status);
      }

      if (query.published === 'published') {
        whereClauses.push(`ea.is_result_published = TRUE`);
      } else if (query.published === 'unpublished') {
        whereClauses.push(`ea.is_result_published = FALSE`);
      }

      const whereSql = whereClauses.join(' AND ');
      const countRes = await client.query<{ total: string }>(
        `
        SELECT COUNT(*)::text AS total
        FROM exam_attempts ea
        JOIN users u ON u.id = ea.student_id
        WHERE ${whereSql};
      `,
        params
      );
      const total = parseInt(countRes.rows[0]?.total || '0', 10);

      const offset = (query.page - 1) * query.limit;
      const rowsRes = await client.query<{
        attempt_id: string;
        exam_id: string;
        student_id: string;
        student_name: string;
        student_email: string;
        attempt_number: number;
        attempt_status: ExamAttemptStatus;
        started_at: Date;
        submitted_at: Date | null;
        max_possible_score: string | null;
        auto_graded_score: string | null;
        manual_graded_score: string | null;
        total_score: string | null;
        percentage_score: string | null;
        is_passed: boolean | null;
        grading_status: GradingStatus;
        is_result_published: boolean;
        result_published_at: Date | null;
        pending_manual_questions: string;
      }>(
        `
        SELECT
          ea.id AS attempt_id,
          ea.exam_id,
          ea.student_id,
          CONCAT(u.first_name, ' ', u.last_name) AS student_name,
          u.email AS student_email,
          ea.attempt_number,
          ea.status AS attempt_status,
          ea.started_at,
          ea.submitted_at,
          ea.max_possible_score,
          ea.auto_graded_score,
          ea.manual_graded_score,
          ea.total_score,
          ea.percentage_score,
          ea.is_passed,
          ea.grading_status,
          ea.is_result_published,
          ea.result_published_at,
          (
            SELECT COUNT(*)::text
            FROM questions q
            LEFT JOIN attempt_answers aa ON aa.question_id = q.id AND aa.attempt_id = ea.id
            WHERE q.exam_id = ea.exam_id
              AND q.question_type = 'WRITTEN_RESPONSE'
              AND COALESCE(aa.grading_status, 'MANUAL_PENDING') != 'GRADED'
          ) AS pending_manual_questions
        FROM exam_attempts ea
        JOIN users u ON u.id = ea.student_id
        WHERE ${whereSql}
        ORDER BY
          CASE WHEN ea.grading_status IN ('PENDING_MANUAL', 'IN_PROGRESS') THEN 0 ELSE 1 END,
          ea.submitted_at DESC NULLS LAST
        LIMIT $${pIdx} OFFSET $${pIdx + 1};
      `,
        [...params, query.limit, offset]
      );

      const sRow = summaryRes.rows[0];

      const attempts: ExamGradebookRow[] = rowsRes.rows.map(r => ({
        attempt_id: r.attempt_id,
        exam_id: r.exam_id,
        student_id: r.student_id,
        student_name: r.student_name.trim(),
        student_email: r.student_email,
        attempt_number: r.attempt_number,
        attempt_status: r.attempt_status,
        started_at: r.started_at.toISOString(),
        submitted_at: r.submitted_at ? r.submitted_at.toISOString() : null,
        max_possible_score:
          r.max_possible_score !== null ? parseFloat(r.max_possible_score) : examTotalPoints,
        auto_graded_score: r.auto_graded_score !== null ? parseFloat(r.auto_graded_score) : 0,
        manual_graded_score: r.manual_graded_score !== null ? parseFloat(r.manual_graded_score) : 0,
        total_score: r.total_score !== null ? parseFloat(r.total_score) : 0,
        percentage_score: r.percentage_score !== null ? parseFloat(r.percentage_score) : 0,
        is_passed: Boolean(r.is_passed),
        grading_status: r.grading_status,
        is_result_published: r.is_result_published,
        result_published_at: r.result_published_at ? r.result_published_at.toISOString() : null,
        pending_manual_questions: parseInt(r.pending_manual_questions, 10),
        total_written_questions: totalWrittenQuestions,
      }));

      return {
        exam: {
          id: exam.id,
          title: exam.title,
          status: this.computeExamStatus(exam.is_published, exam.start_window, exam.end_window),
          passing_score: parseFloat(exam.passing_score),
          total_points: examTotalPoints,
          allow_solution_review: exam.allow_solution_review,
          results_published_at: exam.results_published_at
            ? exam.results_published_at.toISOString()
            : null,
        },
        summary: {
          total_submitted: parseInt(sRow?.total_submitted || '0', 10),
          graded_count: parseInt(sRow?.graded_count || '0', 10),
          pending_manual_count: parseInt(sRow?.pending_manual_count || '0', 10),
          published_count: parseInt(sRow?.published_count || '0', 10),
          average_score:
            sRow?.average_score !== null && sRow?.average_score !== undefined
              ? parseFloat(sRow.average_score)
              : null,
          average_percentage:
            sRow?.average_percentage !== null && sRow?.average_percentage !== undefined
              ? parseFloat(sRow.average_percentage)
              : null,
          pass_rate:
            sRow?.pass_rate !== null && sRow?.pass_rate !== undefined
              ? parseFloat(sRow.pass_rate)
              : null,
        },
        attempts,
        total,
        page: query.page,
        limit: query.limit,
      };
    } finally {
      client.release();
    }
  }

  private async fetchAttemptGradingDetail(
    client: PoolClient,
    attemptId: string,
    userId: string,
    isAdmin: boolean
  ): Promise<InstructorAttemptGradingDetail> {
    normalizeUuidInput(attemptId);
    const attemptRes = await client.query<{
      attempt_id: string;
      exam_id: string;
      exam_title: string;
      instructor_id: string;
      passing_score: string;
      student_id: string;
      student_name: string;
      student_email: string;
      attempt_number: number;
      attempt_status: ExamAttemptStatus;
      started_at: Date;
      expires_at: Date;
      submitted_at: Date | null;
      max_possible_score: string | null;
      auto_graded_score: string | null;
      manual_graded_score: string | null;
      total_score: string | null;
      percentage_score: string | null;
      is_passed: boolean | null;
      grading_status: GradingStatus;
      grading_completed_at: Date | null;
      is_result_published: boolean;
      result_published_at: Date | null;
    }>(
      `
      SELECT
        ea.id AS attempt_id,
        ea.exam_id,
        e.title AS exam_title,
        e.instructor_id,
        e.passing_score,
        ea.student_id,
        CONCAT(u.first_name, ' ', u.last_name) AS student_name,
        u.email AS student_email,
        ea.attempt_number,
        ea.status AS attempt_status,
        ea.started_at,
        ea.expires_at,
        ea.submitted_at,
        ea.max_possible_score,
        ea.auto_graded_score,
        ea.manual_graded_score,
        ea.total_score,
        ea.percentage_score,
        ea.is_passed,
        ea.grading_status,
        ea.grading_completed_at,
        ea.is_result_published,
        ea.result_published_at
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      JOIN users u ON u.id = ea.student_id
      WHERE ea.id = $1;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const row = attemptRes.rows[0];
    if (!isAdmin && row.instructor_id !== userId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to grade this examination attempt'
      );
    }

    const questionsRes = await client.query<{
      answer_id: string | null;
      question_id: string;
      question_order: number;
      question_text: string;
      question_type: QuestionType;
      points: string;
      grading_rubric: string | null;
      response_instructions: string | null;
      max_answer_length: number | null;
      selected_options: string[] | null;
      text_answer: string | null;
      saved_at: Date | null;
      is_correct: boolean | null;
      awarded_points: string | null;
      grading_status: AnswerGradingStatus | null;
      grader_id: string | null;
      grader_name: string | null;
      grader_feedback: string | null;
      graded_at: Date | null;
    }>(
      `
      SELECT
        aa.id AS answer_id,
        q.id AS question_id,
        q.question_order,
        q.question_text,
        q.question_type,
        q.points,
        q.grading_rubric,
        q.response_instructions,
        q.max_answer_length,
        aa.selected_options,
        aa.text_answer,
        aa.saved_at,
        aa.is_correct,
        aa.awarded_points,
        aa.grading_status,
        aa.grader_id,
        CASE WHEN g.id IS NOT NULL THEN CONCAT(g.first_name, ' ', g.last_name) ELSE NULL END AS grader_name,
        aa.grader_feedback,
        aa.graded_at
      FROM questions q
      LEFT JOIN attempt_answers aa ON aa.question_id = q.id AND aa.attempt_id = $1
      LEFT JOIN users g ON g.id = aa.grader_id
      WHERE q.exam_id = $2
      ORDER BY q.question_order ASC;
    `,
      [attemptId, row.exam_id]
    );

    const questionIds = questionsRes.rows.map(q => q.question_id);
    const optionsMap = new Map<string, AnswerOptionEntity[]>();

    if (questionIds.length > 0) {
      const optionsRes = await client.query<{
        id: string;
        question_id: string;
        option_order: number;
        option_text: string;
        is_correct: boolean;
        explanation: string | null;
      }>(
        `
        SELECT id, question_id, option_order, option_text, is_correct, explanation
        FROM answer_options
        WHERE question_id = ANY($1::uuid[])
        ORDER BY option_order ASC;
      `,
        [questionIds]
      );

      for (const opt of optionsRes.rows) {
        const list = optionsMap.get(opt.question_id) || [];
        list.push(opt);
        optionsMap.set(opt.question_id, list);
      }
    }

    const answers: AttemptAnswerGradingDetail[] = questionsRes.rows.map(q => ({
      answer_id: q.answer_id,
      question_id: q.question_id,
      question_order: q.question_order,
      question_text: q.question_text,
      question_type: q.question_type,
      points: roundScore(parseFloat(q.points)),
      grading_rubric: q.grading_rubric,
      response_instructions: q.response_instructions,
      max_answer_length: q.max_answer_length,
      options: optionsMap.get(q.question_id) || [],
      selected_options: Array.isArray(q.selected_options) ? q.selected_options : [],
      text_answer: q.text_answer,
      saved_at: q.saved_at ? q.saved_at.toISOString() : null,
      is_correct: q.is_correct,
      awarded_points: q.awarded_points !== null ? parseFloat(q.awarded_points) : null,
      grading_status:
        q.grading_status ||
        (q.question_type === QuestionType.WRITTEN_RESPONSE
          ? AnswerGradingStatus.MANUAL_PENDING
          : AnswerGradingStatus.PENDING),
      grader_id: q.grader_id,
      grader_name: q.grader_name ? q.grader_name.trim() : null,
      grader_feedback: q.grader_feedback,
      graded_at: q.graded_at ? q.graded_at.toISOString() : null,
    }));

    const historyRes = await client.query<{
      id: string;
      attempt_id: string;
      question_id: string | null;
      question_order: number | null;
      question_text: string | null;
      actor_id: string;
      actor_name: string;
      action_type: 'POST_PUBLICATION_CORRECTION' | 'RECALCULATION';
      previous_awarded_points: string | null;
      new_awarded_points: string | null;
      previous_total_score: string;
      new_total_score: string;
      previous_percentage: string;
      new_percentage: string;
      previous_is_passed: boolean;
      new_is_passed: boolean;
      reason: string;
      created_at: Date;
    }>(
      `
      SELECT
        h.id,
        h.attempt_id,
        h.question_id,
        q.question_order,
        q.question_text,
        h.actor_id,
        CONCAT(u.first_name, ' ', u.last_name) AS actor_name,
        h.action_type,
        h.previous_awarded_points,
        h.new_awarded_points,
        h.previous_total_score,
        h.new_total_score,
        h.previous_percentage,
        h.new_percentage,
        h.previous_is_passed,
        h.new_is_passed,
        h.reason,
        h.created_at
      FROM attempt_grade_history h
      LEFT JOIN questions q ON q.id = h.question_id
      JOIN users u ON u.id = h.actor_id
      WHERE h.attempt_id = $1
      ORDER BY h.created_at DESC;
    `,
      [attemptId]
    );

    const history: AttemptGradeHistoryEntry[] = historyRes.rows.map(h => ({
      id: h.id,
      attempt_id: h.attempt_id,
      question_id: h.question_id,
      question_order: h.question_order,
      question_text: h.question_text,
      actor_id: h.actor_id,
      actor_name: h.actor_name.trim(),
      action_type: h.action_type,
      previous_awarded_points:
        h.previous_awarded_points !== null ? parseFloat(h.previous_awarded_points) : null,
      new_awarded_points: h.new_awarded_points !== null ? parseFloat(h.new_awarded_points) : null,
      previous_total_score: parseFloat(h.previous_total_score),
      new_total_score: parseFloat(h.new_total_score),
      previous_percentage: parseFloat(h.previous_percentage),
      new_percentage: parseFloat(h.new_percentage),
      previous_is_passed: h.previous_is_passed,
      new_is_passed: h.new_is_passed,
      reason: h.reason,
      created_at: h.created_at.toISOString(),
    }));

    const fallbackMax = roundScore(answers.reduce((acc, a) => acc + a.points, 0));

    return {
      attempt_id: row.attempt_id,
      exam_id: row.exam_id,
      exam_title: row.exam_title,
      passing_score: parseFloat(row.passing_score),
      student_id: row.student_id,
      student_name: row.student_name.trim(),
      student_email: row.student_email,
      attempt_number: row.attempt_number,
      attempt_status: row.attempt_status,
      started_at: row.started_at.toISOString(),
      expires_at: row.expires_at.toISOString(),
      submitted_at: row.submitted_at ? row.submitted_at.toISOString() : null,
      max_possible_score:
        row.max_possible_score !== null ? parseFloat(row.max_possible_score) : fallbackMax,
      auto_graded_score: row.auto_graded_score !== null ? parseFloat(row.auto_graded_score) : 0,
      manual_graded_score:
        row.manual_graded_score !== null ? parseFloat(row.manual_graded_score) : 0,
      total_score: row.total_score !== null ? parseFloat(row.total_score) : 0,
      percentage_score: row.percentage_score !== null ? parseFloat(row.percentage_score) : 0,
      is_passed: Boolean(row.is_passed),
      grading_status: row.grading_status,
      grading_completed_at: row.grading_completed_at
        ? row.grading_completed_at.toISOString()
        : null,
      is_result_published: row.is_result_published,
      result_published_at: row.result_published_at ? row.result_published_at.toISOString() : null,
      answers,
      history,
    };
  }

  public async getAttemptGradingDetail(
    attemptId: string,
    userId: string,
    isAdmin: boolean
  ): Promise<InstructorAttemptGradingDetail> {
    const client = await pool.connect();
    try {
      return await this.fetchAttemptGradingDetail(client, attemptId, userId, isAdmin);
    } finally {
      client.release();
    }
  }

  public async recalculateAttemptObjectiveGrades(
    attemptId: string,
    userId: string,
    isAdmin: boolean,
    ip = '127.0.0.1'
  ): Promise<InstructorAttemptGradingDetail> {
    normalizeUuidInput(attemptId);
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const checkRes = await client.query<{
        id: string;
        instructor_id: string;
        status: ExamAttemptStatus;
        is_result_published: boolean;
      }>(
        `
        SELECT ea.id, e.instructor_id, ea.status, ea.is_result_published
        FROM exam_attempts ea
        JOIN exams e ON e.id = ea.exam_id
        WHERE ea.id = $1
        FOR UPDATE OF ea;
      `,
        [attemptId]
      );

      if (checkRes.rows.length === 0) {
        throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
      }

      const row = checkRes.rows[0];
      if (!isAdmin && row.instructor_id !== userId) {
        throw new AppError(403, 'FORBIDDEN', 'You do not have permission to grade this attempt');
      }

      if (
        row.status !== ExamAttemptStatus.SUBMITTED &&
        row.status !== ExamAttemptStatus.AUTO_SUBMITTED
      ) {
        throw new AppError(
          400,
          'ATTEMPT_NOT_SUBMITTED',
          'Objective grading requires a submitted or auto-submitted attempt'
        );
      }

      if (row.is_result_published) {
        throw new AppError(
          409,
          'RESULTS_ALREADY_PUBLISHED',
          'Published attempts cannot be silently recalculated; use post-publication grade correction'
        );
      }

      await this.gradeObjectiveAnswersInTransaction(client, attemptId);

      await this.writeAuditLog(
        client,
        userId,
        'ATTEMPT',
        attemptId,
        'UPDATE',
        { event: 'OBJECTIVE_GRADES_RECALCULATED' },
        ip
      );

      const detail = await this.fetchAttemptGradingDetail(client, attemptId, userId, isAdmin);
      await client.query('COMMIT');
      return detail;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  private async ensureAttemptQuestionForManualAction(
    client: PoolClient,
    attemptId: string,
    questionId: string,
    userId: string,
    isAdmin: boolean
  ): Promise<{
    attempt: {
      id: string;
      exam_id: string;
      instructor_id: string;
      status: ExamAttemptStatus;
      is_result_published: boolean;
    };
    question: {
      id: string;
      question_type: QuestionType;
      points: number;
    };
    answer: {
      id: string;
      awarded_points: string | null;
      grader_feedback: string | null;
      grading_status: AnswerGradingStatus;
    };
  }> {
    normalizeUuidInput(attemptId);
    normalizeUuidInput(questionId);

    const attemptRes = await client.query<{
      id: string;
      exam_id: string;
      instructor_id: string;
      status: ExamAttemptStatus;
      is_result_published: boolean;
    }>(
      `
      SELECT ea.id, ea.exam_id, e.instructor_id, ea.status, ea.is_result_published
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.id = $1
      FOR UPDATE OF ea;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const attempt = attemptRes.rows[0];
    if (!isAdmin && attempt.instructor_id !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to grade this attempt');
    }

    if (
      attempt.status !== ExamAttemptStatus.SUBMITTED &&
      attempt.status !== ExamAttemptStatus.AUTO_SUBMITTED
    ) {
      throw new AppError(
        400,
        'ATTEMPT_NOT_SUBMITTED',
        'Grades can only be recorded after an attempt is submitted'
      );
    }

    const qRes = await client.query<{
      id: string;
      question_type: QuestionType;
      points: string;
    }>(
      `
      SELECT id, question_type, points
      FROM questions
      WHERE id = $1 AND exam_id = $2;
    `,
      [questionId, attempt.exam_id]
    );

    if (qRes.rows.length === 0) {
      throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question does not belong to this examination');
    }

    const question = {
      id: qRes.rows[0].id,
      question_type: qRes.rows[0].question_type,
      points: roundScore(parseFloat(qRes.rows[0].points)),
    };

    const existingRes = await client.query<{
      id: string;
      awarded_points: string | null;
      grader_feedback: string | null;
      grading_status: AnswerGradingStatus;
    }>(
      `
      SELECT id, awarded_points, grader_feedback, grading_status
      FROM attempt_answers
      WHERE attempt_id = $1 AND question_id = $2
      FOR UPDATE;
    `,
      [attemptId, questionId]
    );

    let answer = existingRes.rows[0];
    if (!answer) {
      const initialStatus =
        question.question_type === QuestionType.WRITTEN_RESPONSE
          ? AnswerGradingStatus.MANUAL_PENDING
          : AnswerGradingStatus.PENDING;

      const inserted = await client.query<{
        id: string;
        awarded_points: string | null;
        grader_feedback: string | null;
        grading_status: AnswerGradingStatus;
      }>(
        `
        INSERT INTO attempt_answers (
          attempt_id, question_id, selected_options, text_answer,
          grading_status, version, saved_at
        )
        VALUES ($1, $2, '[]'::jsonb, NULL, $3, 1, NOW())
        RETURNING id, awarded_points, grader_feedback, grading_status;
      `,
        [attemptId, questionId, initialStatus]
      );
      answer = inserted.rows[0];
    }

    return { attempt, question, answer };
  }

  public async saveManualGradeDraft(
    attemptId: string,
    questionId: string,
    userId: string,
    isAdmin: boolean,
    input: ManualGradeDraftInput,
    ip = '127.0.0.1'
  ): Promise<InstructorAttemptGradingDetail> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { attempt, question, answer } = await this.ensureAttemptQuestionForManualAction(
        client,
        attemptId,
        questionId,
        userId,
        isAdmin
      );

      if (attempt.is_result_published) {
        throw new AppError(
          409,
          'RESULTS_ALREADY_PUBLISHED',
          'Results are already published. Use the audited grade correction workflow.'
        );
      }

      if (question.question_type !== QuestionType.WRITTEN_RESPONSE) {
        throw new AppError(
          400,
          'NOT_WRITTEN_QUESTION',
          'Manual draft grading applies only to written-response questions'
        );
      }

      if (answer.grading_status === AnswerGradingStatus.GRADED) {
        throw new AppError(
          409,
          'ANSWER_GRADE_FINALIZED',
          'This answer grade is already finalized. Reopen it before saving draft edits.'
        );
      }

      const normalizedScore = roundScore(input.score);
      if (normalizedScore < 0 || normalizedScore > question.points) {
        throw new AppError(
          400,
          'INVALID_SCORE',
          `Awarded score (${normalizedScore}) must be between 0 and ${question.points}`
        );
      }

      await client.query(
        `
        UPDATE attempt_answers
        SET awarded_points = $1,
            grader_feedback = $2,
            grader_id = $3,
            grading_status = 'MANUAL_DRAFT',
            graded_at = NOW()
        WHERE id = $4;
      `,
        [normalizedScore, input.feedback || null, userId, answer.id]
      );

      await this.recomputeAttemptTotals(client, attemptId);

      await this.writeAuditLog(
        client,
        userId,
        'ATTEMPT',
        attemptId,
        'UPDATE',
        {
          event: 'MANUAL_GRADE_DRAFT_SAVED',
          question_id: questionId,
          draft_score: normalizedScore,
        },
        ip
      );

      const detail = await this.fetchAttemptGradingDetail(client, attemptId, userId, isAdmin);
      await client.query('COMMIT');
      return detail;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async finalizeManualGrade(
    attemptId: string,
    questionId: string,
    userId: string,
    isAdmin: boolean,
    input: ManualGradeFinalizeInput,
    ip = '127.0.0.1'
  ): Promise<InstructorAttemptGradingDetail> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { attempt, question, answer } = await this.ensureAttemptQuestionForManualAction(
        client,
        attemptId,
        questionId,
        userId,
        isAdmin
      );

      if (attempt.is_result_published) {
        throw new AppError(
          409,
          'RESULTS_ALREADY_PUBLISHED',
          'Results are already published. Use the audited post-publication correction endpoint.'
        );
      }

      if (question.question_type !== QuestionType.WRITTEN_RESPONSE) {
        throw new AppError(
          400,
          'NOT_WRITTEN_QUESTION',
          'Manual grading finalization applies only to written-response questions'
        );
      }

      if (answer.grading_status === AnswerGradingStatus.GRADED) {
        throw new AppError(
          409,
          'ANSWER_GRADE_FINALIZED',
          'This answer grade is already finalized. Reopen it before recording a revised score.'
        );
      }

      const normalizedScore = roundScore(input.score);
      if (normalizedScore < 0 || normalizedScore > question.points) {
        throw new AppError(
          400,
          'INVALID_SCORE',
          `Awarded score (${normalizedScore}) must be between 0 and ${question.points}`
        );
      }

      const prevScore = answer.awarded_points !== null ? parseFloat(answer.awarded_points) : null;
      const nextFeedback = input.feedback !== undefined ? input.feedback || null : null;
      const isFullPoints = normalizedScore >= question.points;

      await client.query(
        `
        UPDATE attempt_answers
        SET awarded_points = $1,
            is_correct = $2,
            grader_feedback = $3,
            grader_id = $4,
            grading_status = 'GRADED',
            graded_at = NOW()
        WHERE id = $5;
      `,
        [normalizedScore, isFullPoints, nextFeedback, userId, answer.id]
      );

      await this.recomputeAttemptTotals(client, attemptId, userId);

      await this.writeAuditLog(
        client,
        userId,
        'ATTEMPT',
        attemptId,
        'UPDATE',
        {
          event: 'MANUAL_GRADE_FINALIZED',
          question_id: questionId,
          previous_score: prevScore,
          new_score: normalizedScore,
        },
        ip
      );

      const detail = await this.fetchAttemptGradingDetail(client, attemptId, userId, isAdmin);
      await client.query('COMMIT');
      return detail;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async reopenManualGrade(
    attemptId: string,
    questionId: string,
    userId: string,
    isAdmin: boolean,
    input: ManualGradeReopenInput,
    ip = '127.0.0.1'
  ): Promise<InstructorAttemptGradingDetail> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { attempt, question, answer } = await this.ensureAttemptQuestionForManualAction(
        client,
        attemptId,
        questionId,
        userId,
        isAdmin
      );

      if (attempt.is_result_published) {
        throw new AppError(
          409,
          'RESULTS_ALREADY_PUBLISHED',
          'Published attempt grades cannot be reopened; use post-publication grade correction'
        );
      }

      if (question.question_type !== QuestionType.WRITTEN_RESPONSE) {
        throw new AppError(
          400,
          'NOT_WRITTEN_QUESTION',
          'Only written-response grades can be reopened'
        );
      }

      if (answer.grading_status !== AnswerGradingStatus.GRADED) {
        throw new AppError(
          400,
          'GRADE_NOT_FINALIZED',
          'Only a finalized manual grade can be reopened'
        );
      }

      const reason =
        input.reason && input.reason.trim() !== ''
          ? input.reason.trim()
          : 'Reopened for reassessment';

      await client.query(
        `
        UPDATE attempt_answers
        SET grading_status = 'MANUAL_DRAFT',
            grader_id = $1,
            graded_at = NOW()
        WHERE id = $2;
      `,
        [userId, answer.id]
      );

      await this.recomputeAttemptTotals(client, attemptId);

      await this.writeAuditLog(
        client,
        userId,
        'ATTEMPT',
        attemptId,
        'UPDATE',
        {
          event: 'MANUAL_GRADE_REOPENED',
          question_id: questionId,
          reason,
        },
        ip
      );

      const detail = await this.fetchAttemptGradingDetail(client, attemptId, userId, isAdmin);
      await client.query('COMMIT');
      return detail;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async getPublicationSummary(
    examId: string,
    userId: string,
    isAdmin: boolean
  ): Promise<PublicationReadinessSummary> {
    const client = await pool.connect();
    try {
      const exam = await this.verifyExamOwnership(client, examId, userId, isAdmin);

      const countsRes = await client.query<{
        total_submitted_attempts: string;
        graded_ready_count: string;
        already_published_count: string;
        blocked_pending_manual_count: string;
        in_progress_attempts_count: string;
      }>(
        `
        SELECT
          COUNT(*) FILTER (WHERE status IN ('SUBMITTED', 'AUTO_SUBMITTED'))::text AS total_submitted_attempts,
          COUNT(*) FILTER (
            WHERE status IN ('SUBMITTED', 'AUTO_SUBMITTED')
              AND grading_status IN ('AUTO_GRADED', 'GRADED')
              AND is_result_published = FALSE
          )::text AS graded_ready_count,
          COUNT(*) FILTER (
            WHERE status IN ('SUBMITTED', 'AUTO_SUBMITTED')
              AND is_result_published = TRUE
          )::text AS already_published_count,
          COUNT(*) FILTER (
            WHERE status IN ('SUBMITTED', 'AUTO_SUBMITTED')
              AND grading_status NOT IN ('AUTO_GRADED', 'GRADED')
          )::text AS blocked_pending_manual_count,
          COUNT(*) FILTER (WHERE status = 'IN_PROGRESS')::text AS in_progress_attempts_count
        FROM exam_attempts
        WHERE exam_id = $1;
      `,
        [examId]
      );

      const c = countsRes.rows[0];
      const totalSubmitted = parseInt(c.total_submitted_attempts, 10);
      const gradedReady = parseInt(c.graded_ready_count, 10);
      const alreadyPublished = parseInt(c.already_published_count, 10);
      const blockedPendingManual = parseInt(c.blocked_pending_manual_count, 10);
      const inProgress = parseInt(c.in_progress_attempts_count, 10);

      const blockers: string[] = [];
      if (totalSubmitted === 0) {
        blockers.push('No submitted or auto-submitted attempts exist for this examination.');
      }
      if (blockedPendingManual > 0) {
        blockers.push(
          `${blockedPendingManual} submitted attempt(s) still have pending manual grading items.`
        );
      }
      if (
        totalSubmitted > 0 &&
        gradedReady === 0 &&
        blockedPendingManual === 0 &&
        alreadyPublished > 0
      ) {
        blockers.push('All submitted attempts already have published results.');
      }

      const canPublish = totalSubmitted > 0 && blockedPendingManual === 0 && gradedReady > 0;

      return {
        exam_id: exam.id,
        exam_title: exam.title,
        total_submitted_attempts: totalSubmitted,
        graded_ready_count: gradedReady,
        already_published_count: alreadyPublished,
        blocked_pending_manual_count: blockedPendingManual,
        in_progress_attempts_count: inProgress,
        allow_solution_review: exam.allow_solution_review,
        can_publish: canPublish,
        blockers,
        results_published_at: exam.results_published_at
          ? exam.results_published_at.toISOString()
          : null,
      };
    } finally {
      client.release();
    }
  }

  public async publishExamResults(
    examId: string,
    userId: string,
    isAdmin: boolean,
    input: PublishResultsInput,
    ip = '127.0.0.1'
  ): Promise<PublishResultsResponse> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      normalizeUuidInput(examId);
      const examLockRes = await client.query<{
        id: string;
        instructor_id: string;
      }>(
        `
        SELECT id, instructor_id
        FROM exams
        WHERE id = $1
        FOR UPDATE;
      `,
        [examId]
      );

      if (examLockRes.rows.length === 0) {
        throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found');
      }
      if (!isAdmin && examLockRes.rows[0].instructor_id !== userId) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You do not have permission to publish results for this examination'
        );
      }

      const attemptsRes = await client.query<{
        id: string;
        grading_status: GradingStatus;
        is_result_published: boolean;
      }>(
        `
        SELECT id, grading_status, is_result_published
        FROM exam_attempts
        WHERE exam_id = $1 AND status IN ('SUBMITTED', 'AUTO_SUBMITTED')
        FOR UPDATE;
      `,
        [examId]
      );

      if (attemptsRes.rows.length === 0) {
        throw new AppError(
          400,
          'NO_SUBMITTED_ATTEMPTS',
          'Cannot publish results because there are no submitted attempts for this examination'
        );
      }

      const blockedAttempts = attemptsRes.rows.filter(
        a =>
          a.grading_status !== GradingStatus.AUTO_GRADED &&
          a.grading_status !== GradingStatus.GRADED
      );
      if (blockedAttempts.length > 0) {
        throw new AppError(
          409,
          'INCOMPLETE_GRADING',
          `Cannot publish results: ${blockedAttempts.length} submitted attempt(s) still require manual grading completion.`
        );
      }

      const unpublishedIds = attemptsRes.rows.filter(a => !a.is_result_published).map(a => a.id);
      const alreadyPublishedCount = attemptsRes.rows.length - unpublishedIds.length;

      if (unpublishedIds.length === 0) {
        throw new AppError(
          409,
          'RESULTS_ALREADY_PUBLISHED',
          'Results for all submitted attempts in this examination have already been published'
        );
      }

      const publishedAtRes = await client.query<{ published_at: Date }>(
        `SELECT NOW() AS published_at;`
      );
      const publishedAt = publishedAtRes.rows[0].published_at;

      await client.query(
        `
        UPDATE exam_attempts
        SET is_result_published = TRUE,
            result_published_at = $1,
            result_published_by = $2,
            updated_at = NOW()
        WHERE id = ANY($3::uuid[]);
      `,
        [publishedAt, userId, unpublishedIds]
      );

      await client.query(
        `
        UPDATE exams
        SET allow_solution_review = $1,
            results_published_at = COALESCE(results_published_at, $2),
            results_published_by = COALESCE(results_published_by, $3),
            updated_at = NOW()
        WHERE id = $4;
      `,
        [input.allow_solution_review, publishedAt, userId, examId]
      );

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'PUBLISH',
        {
          event: 'RESULTS_PUBLISHED',
          published_attempt_count: unpublishedIds.length,
          already_published_count: alreadyPublishedCount,
          allow_solution_review: input.allow_solution_review,
          published_at: publishedAt.toISOString(),
        },
        ip
      );

      for (const attId of unpublishedIds) {
        await this.writeAuditLog(
          client,
          userId,
          'ATTEMPT',
          attId,
          'PUBLISH',
          {
            event: 'ATTEMPT_RESULT_PUBLISHED',
            exam_id: examId,
            allow_solution_review: input.allow_solution_review,
          },
          ip
        );
      }

      await client.query('COMMIT');

      return {
        exam_id: examId,
        published_attempt_count: unpublishedIds.length,
        already_published_count: alreadyPublishedCount,
        blocked_attempt_count: 0,
        allow_solution_review: input.allow_solution_review,
        results_published_at: publishedAt.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  public async correctPublishedGrade(
    attemptId: string,
    questionId: string,
    userId: string,
    isAdmin: boolean,
    input: GradeCorrectionInput,
    ip = '127.0.0.1'
  ): Promise<InstructorAttemptGradingDetail> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const { attempt, question, answer } = await this.ensureAttemptQuestionForManualAction(
        client,
        attemptId,
        questionId,
        userId,
        isAdmin
      );

      if (!attempt.is_result_published) {
        throw new AppError(
          400,
          'ATTEMPT_NOT_PUBLISHED',
          'Post-publication correction applies only after attempt results are published'
        );
      }

      const normalizedScore = roundScore(input.score);
      if (normalizedScore < 0 || normalizedScore > question.points) {
        throw new AppError(
          400,
          'INVALID_SCORE',
          `Corrected score (${normalizedScore}) must be between 0 and ${question.points}`
        );
      }

      const beforeRes = await client.query<{
        total_score: string | null;
        percentage_score: string | null;
        is_passed: boolean | null;
      }>(
        `
        SELECT total_score, percentage_score, is_passed
        FROM exam_attempts
        WHERE id = $1;
      `,
        [attemptId]
      );
      const beforeRow = beforeRes.rows[0];
      const prevTotalScore =
        beforeRow?.total_score !== null ? parseFloat(beforeRow.total_score) : 0;
      const prevPercentage =
        beforeRow?.percentage_score !== null ? parseFloat(beforeRow.percentage_score) : 0;
      const prevIsPassed = Boolean(beforeRow?.is_passed);

      const prevScore = answer.awarded_points !== null ? parseFloat(answer.awarded_points) : 0;
      const prevFeedback = answer.grader_feedback ?? null;
      const nextFeedback =
        input.feedback !== undefined ? input.feedback || null : answer.grader_feedback;
      const trimmedReason = input.reason.trim();

      if (prevScore === normalizedScore && prevFeedback === nextFeedback) {
        const recentHistRes = await client.query<{
          reason: string;
          new_awarded_points: string | null;
        }>(
          `
          SELECT reason, new_awarded_points
          FROM attempt_grade_history
          WHERE attempt_id = $1
            AND question_id = $2
            AND action_type = 'POST_PUBLICATION_CORRECTION'
          ORDER BY created_at DESC
          LIMIT 1;
        `,
          [attemptId, questionId]
        );

        const latest = recentHistRes.rows[0];
        if (
          latest &&
          latest.new_awarded_points !== null &&
          parseFloat(latest.new_awarded_points) === normalizedScore &&
          latest.reason === trimmedReason
        ) {
          // Idempotent replay of an identical correction request: do not insert duplicate rows
          const detail = await this.fetchAttemptGradingDetail(client, attemptId, userId, isAdmin);
          await client.query('COMMIT');
          return detail;
        }

        throw new AppError(
          400,
          'NO_GRADE_CHANGE',
          'Corrected score and feedback match the current published grade'
        );
      }

      const isFullPoints = normalizedScore >= question.points;

      const updatedStatus =
        question.question_type === QuestionType.WRITTEN_RESPONSE
          ? AnswerGradingStatus.GRADED
          : AnswerGradingStatus.AUTO_GRADED;

      await client.query(
        `
        UPDATE attempt_answers
        SET awarded_points = $1,
            is_correct = $2,
            grader_feedback = $3,
            grader_id = $4,
            grading_status = $5,
            graded_at = NOW()
        WHERE id = $6;
      `,
        [normalizedScore, isFullPoints, nextFeedback, userId, updatedStatus, answer.id]
      );

      const afterTotals = await this.recomputeAttemptTotals(client, attemptId, userId);

      await client.query(
        `
        INSERT INTO attempt_grade_history (
          attempt_id, question_id, actor_id, action_type,
          previous_awarded_points, new_awarded_points,
          previous_total_score, new_total_score,
          previous_percentage, new_percentage,
          previous_is_passed, new_is_passed,
          reason
        )
        VALUES ($1, $2, $3, 'POST_PUBLICATION_CORRECTION', $4, $5, $6, $7, $8, $9, $10, $11, $12);
      `,
        [
          attemptId,
          questionId,
          userId,
          prevScore,
          normalizedScore,
          prevTotalScore,
          afterTotals.totalScore,
          prevPercentage,
          afterTotals.percentageScore,
          prevIsPassed,
          afterTotals.isPassed,
          input.reason,
        ]
      );

      await this.writeAuditLog(
        client,
        userId,
        'ATTEMPT',
        attemptId,
        'OVERRIDE_GRADE',
        {
          event: 'POST_PUBLISH_GRADE_CORRECTION',
          question_id: questionId,
          previous_score: prevScore,
          new_score: normalizedScore,
          reason: input.reason,
        },
        ip
      );

      const detail = await this.fetchAttemptGradingDetail(client, attemptId, userId, isAdmin);
      await client.query('COMMIT');
      return detail;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Student View: list all published examination results belonging exclusively to studentId.
   */
  public async listStudentPublishedResults(
    studentId: string
  ): Promise<StudentPublishedResultSummary[]> {
    const res = await pool.query<{
      attempt_id: string;
      exam_id: string;
      exam_title: string;
      attempt_number: number;
      submitted_at: Date;
      total_score: string;
      max_possible_score: string;
      percentage_score: string;
      passing_score: string;
      is_passed: boolean;
      grading_status: GradingStatus;
      result_published_at: Date;
      allow_solution_review: boolean;
      has_written_feedback: boolean;
    }>(
      `
      SELECT
        ea.id AS attempt_id,
        ea.exam_id,
        e.title AS exam_title,
        ea.attempt_number,
        COALESCE(ea.submitted_at, ea.expires_at) AS submitted_at,
        COALESCE(ea.total_score, 0) AS total_score,
        COALESCE(ea.max_possible_score, 0) AS max_possible_score,
        COALESCE(ea.percentage_score, 0) AS percentage_score,
        e.passing_score,
        COALESCE(ea.is_passed, FALSE) AS is_passed,
        ea.grading_status,
        COALESCE(ea.result_published_at, ea.updated_at) AS result_published_at,
        e.allow_solution_review,
        EXISTS (
          SELECT 1
          FROM attempt_answers aa
          WHERE aa.attempt_id = ea.id
            AND aa.grader_feedback IS NOT NULL
            AND BTRIM(aa.grader_feedback) != ''
        ) AS has_written_feedback
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.student_id = $1
        AND ea.is_result_published = TRUE
        AND ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED')
      ORDER BY ea.result_published_at DESC NULLS LAST, ea.submitted_at DESC;
    `,
      [studentId]
    );

    return res.rows.map(r => ({
      attempt_id: r.attempt_id,
      exam_id: r.exam_id,
      exam_title: r.exam_title,
      attempt_number: r.attempt_number,
      submitted_at: r.submitted_at.toISOString(),
      total_score: parseFloat(r.total_score),
      max_possible_score: parseFloat(r.max_possible_score),
      percentage_score: parseFloat(r.percentage_score),
      passing_score: parseFloat(r.passing_score),
      is_passed: r.is_passed,
      grading_status: r.grading_status,
      result_published_at: r.result_published_at.toISOString(),
      allow_solution_review: r.allow_solution_review,
      has_written_feedback: r.has_written_feedback,
    }));
  }

  /**
   * Student View: retrieve detailed published result for a single attempt.
   * Rejects unpublished results with 403 and other students' attempts with 403.
   * Never exposes grading_rubric, and withholds is_correct/explanation unless allow_solution_review is true.
   */
  public async getStudentPublishedResultDetail(
    studentId: string,
    attemptId: string
  ): Promise<StudentPublishedResultDetail> {
    normalizeUuidInput(attemptId);

    const res = await pool.query<{
      attempt_id: string;
      student_id: string;
      exam_id: string;
      exam_title: string;
      description: string | null;
      attempt_number: number;
      started_at: Date;
      submitted_at: Date;
      total_score: string | null;
      max_possible_score: string | null;
      auto_graded_score: string | null;
      manual_graded_score: string | null;
      percentage_score: string | null;
      passing_score: string;
      is_passed: boolean | null;
      grading_status: GradingStatus;
      is_result_published: boolean;
      result_published_at: Date | null;
      allow_solution_review: boolean;
    }>(
      `
      SELECT
        ea.id AS attempt_id,
        ea.student_id,
        ea.exam_id,
        e.title AS exam_title,
        e.description,
        ea.attempt_number,
        ea.started_at,
        COALESCE(ea.submitted_at, ea.expires_at) AS submitted_at,
        ea.total_score,
        ea.max_possible_score,
        ea.auto_graded_score,
        ea.manual_graded_score,
        ea.percentage_score,
        e.passing_score,
        ea.is_passed,
        ea.grading_status,
        ea.is_result_published,
        ea.result_published_at,
        e.allow_solution_review
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.id = $1;
    `,
      [attemptId]
    );

    if (res.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const row = res.rows[0];
    if (row.student_id !== studentId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to view this result');
    }

    if (!row.is_result_published) {
      throw new AppError(
        403,
        'RESULT_NOT_PUBLISHED',
        'Results for this examination attempt have not been published yet'
      );
    }

    // Explicitly omit q.grading_rubric from all student projections, and withhold aa.is_correct unless allow_solution_review=true
    const qRes = await pool.query<{
      question_id: string;
      question_order: number;
      question_text: string;
      question_type: QuestionType;
      points: string;
      selected_options: string[] | null;
      text_answer: string | null;
      awarded_points: string | null;
      is_correct: boolean | null;
      grading_status: AnswerGradingStatus | null;
      grader_feedback: string | null;
    }>(
      `
      SELECT
        q.id AS question_id,
        q.question_order,
        q.question_text,
        q.question_type,
        q.points,
        aa.selected_options,
        aa.text_answer,
        aa.awarded_points,
        CASE WHEN $3::boolean THEN aa.is_correct ELSE NULL END AS is_correct,
        aa.grading_status,
        aa.grader_feedback
      FROM questions q
      LEFT JOIN attempt_answers aa ON aa.question_id = q.id AND aa.attempt_id = $1
      WHERE q.exam_id = $2
      ORDER BY q.question_order ASC;
    `,
      [attemptId, row.exam_id, row.allow_solution_review]
    );

    const questionIds = qRes.rows.map(q => q.question_id);
    const optionsByQuestion = new Map<
      string,
      {
        id: string;
        option_order: number;
        option_text: string;
        is_correct: boolean;
        explanation: string | null;
      }[]
    >();

    if (questionIds.length > 0) {
      const optRes = await pool.query<{
        id: string;
        question_id: string;
        option_order: number;
        option_text: string;
        is_correct: boolean;
        explanation: string | null;
      }>(
        row.allow_solution_review
          ? `
            SELECT id, question_id, option_order, option_text, is_correct, explanation
            FROM answer_options
            WHERE question_id = ANY($1::uuid[])
            ORDER BY option_order ASC;
          `
          : `
            SELECT id, question_id, option_order, option_text, FALSE AS is_correct, NULL::text AS explanation
            FROM answer_options
            WHERE question_id = ANY($1::uuid[])
            ORDER BY option_order ASC;
          `,
        [questionIds]
      );

      for (const opt of optRes.rows) {
        const list = optionsByQuestion.get(opt.question_id) || [];
        list.push(opt);
        optionsByQuestion.set(opt.question_id, list);
      }
    }

    const questions: StudentPublishedResultQuestion[] = qRes.rows.map(q => {
      const selected = Array.isArray(q.selected_options) ? q.selected_options : [];
      const selectedSet = new Set(selected);
      const rawOpts = optionsByQuestion.get(q.question_id) || [];

      const options: StudentPublishedResultOption[] = rawOpts.map(opt => {
        const base: StudentPublishedResultOption = {
          id: opt.id,
          option_order: opt.option_order,
          option_text: opt.option_text,
          was_selected: selectedSet.has(opt.id),
        };
        if (row.allow_solution_review) {
          base.is_correct = opt.is_correct;
          base.explanation = opt.explanation;
        }
        return base;
      });

      const qResult: StudentPublishedResultQuestion = {
        question_id: q.question_id,
        question_order: q.question_order,
        question_text: q.question_text,
        question_type: q.question_type,
        points: roundScore(parseFloat(q.points)),
        awarded_points: q.awarded_points !== null ? parseFloat(q.awarded_points) : 0,
        grading_status: q.grading_status || AnswerGradingStatus.PENDING,
        selected_options: selected,
        text_answer: q.text_answer,
        grader_feedback: q.grader_feedback,
        options,
      };
      if (row.allow_solution_review) {
        qResult.is_correct = q.is_correct;
      }
      return qResult;
    });

    return {
      attempt_id: row.attempt_id,
      exam_id: row.exam_id,
      exam_title: row.exam_title,
      description: row.description,
      attempt_number: row.attempt_number,
      started_at: row.started_at.toISOString(),
      submitted_at: row.submitted_at.toISOString(),
      total_score: row.total_score !== null ? parseFloat(row.total_score) : 0,
      max_possible_score: row.max_possible_score !== null ? parseFloat(row.max_possible_score) : 0,
      auto_graded_score: row.auto_graded_score !== null ? parseFloat(row.auto_graded_score) : 0,
      manual_graded_score:
        row.manual_graded_score !== null ? parseFloat(row.manual_graded_score) : 0,
      percentage_score: row.percentage_score !== null ? parseFloat(row.percentage_score) : 0,
      passing_score: parseFloat(row.passing_score),
      is_passed: Boolean(row.is_passed),
      grading_status: row.grading_status,
      result_published_at: (row.result_published_at || row.submitted_at).toISOString(),
      allow_solution_review: row.allow_solution_review,
      questions,
    };
  }

  public async exportExamGradebookCsv(
    examId: string,
    userId: string,
    isAdmin: boolean
  ): Promise<{ csv: string; filename: string }> {
    const client = await pool.connect();
    try {
      const exam = await this.verifyExamOwnership(client, examId, userId, isAdmin);

      const totalsRes = await client.query<{ total_points: string }>(
        'SELECT COALESCE(SUM(points), 0)::text AS total_points FROM questions WHERE exam_id = $1;',
        [examId]
      );
      const examTotalPoints = roundScore(parseFloat(totalsRes.rows[0]?.total_points || '0'));

      const rowsRes = await client.query<{
        student_name: string;
        student_email: string;
        attempt_number: number;
        attempt_status: string;
        auto_graded_score: string | null;
        manual_graded_score: string | null;
        total_score: string | null;
        max_possible_score: string | null;
        percentage_score: string | null;
        is_passed: boolean | null;
        submitted_at: Date | null;
        is_result_published: boolean;
      }>(
        `
        SELECT
          CONCAT(u.first_name, ' ', u.last_name) AS student_name,
          u.email AS student_email,
          ea.attempt_number,
          ea.status AS attempt_status,
          ea.auto_graded_score,
          ea.manual_graded_score,
          ea.total_score,
          ea.max_possible_score,
          ea.percentage_score,
          ea.is_passed,
          ea.submitted_at,
          ea.is_result_published
        FROM exam_attempts ea
        JOIN users u ON u.id = ea.student_id
        WHERE ea.exam_id = $1
          AND ea.status IN ('SUBMITTED', 'AUTO_SUBMITTED')
        ORDER BY ea.submitted_at DESC NULLS LAST, u.email ASC
        LIMIT 5000;
      `,
        [examId]
      );

      const headers = [
        'student_name',
        'student_email',
        'attempt_number',
        'status',
        'objective_score',
        'manual_score',
        'total_score',
        'max_score',
        'percentage',
        'passed',
        'submitted_at',
        'result_published',
      ] as const;

      const dataRows = rowsRes.rows.map(r => [
        r.student_name.trim(),
        r.student_email,
        r.attempt_number,
        r.attempt_status,
        r.auto_graded_score !== null ? parseFloat(r.auto_graded_score) : 0,
        r.manual_graded_score !== null ? parseFloat(r.manual_graded_score) : 0,
        r.total_score !== null ? parseFloat(r.total_score) : 0,
        r.max_possible_score !== null ? parseFloat(r.max_possible_score) : examTotalPoints,
        r.percentage_score !== null ? parseFloat(r.percentage_score) : 0,
        Boolean(r.is_passed),
        r.submitted_at ? r.submitted_at.toISOString() : '',
        Boolean(r.is_result_published),
      ]);

      const safeTitle = exam.title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 48);
      const filename = `gradebook-${safeTitle || exam.id.slice(0, 8)}.csv`;

      return {
        csv: serializeCsv(headers, dataRows),
        filename,
      };
    } finally {
      client.release();
    }
  }
}

export const gradingService = new GradingService();
