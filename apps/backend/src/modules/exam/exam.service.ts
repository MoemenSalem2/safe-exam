import { isIP } from 'node:net';
import argon2 from 'argon2';
import { pool } from '../../config/database.js';
import { AppError } from '../../middleware/errorHandler.js';
import { parseCsvStrict } from '../../services/csv.util.js';
import {
  createQuestionSchema,
  CreateExamInput,
  UpdateExamInput,
  CreateQuestionInput,
  UpdateQuestionInput,
  CsvImportResult,
  CsvImportRowError,
  ExamQueryParams,
  ExamEntity,
  QuestionEntity,
  AnswerOptionEntity,
  ExamAssignmentEntity,
  EligibleStudent,
  ExamDashboardStats,
  ExamStatus,
  QuestionType,
} from '@safe-exam/shared';

export class ExamService {
  /**
   * Helper to compute dynamic exam status based on is_published and time window
   */
  private computeStatus(isPublished: boolean, _startWindow: Date, endWindow: Date): ExamStatus {
    if (!isPublished) {
      return ExamStatus.DRAFT;
    }
    const now = new Date();
    if (now > endWindow) {
      return ExamStatus.CLOSED;
    }
    return ExamStatus.PUBLISHED;
  }

  /**
   * Helper to write immutable audit logs under the safe_exam_app role
   */
  private async writeAuditLog(
    client: { query: (q: string, params: unknown[]) => Promise<unknown> },
    actorId: string,
    targetType: 'EXAM' | 'QUESTION',
    targetId: string,
    action: 'CREATE' | 'UPDATE' | 'DELETE' | 'PUBLISH',
    diffPayload: Record<string, unknown>,
    ipAddress = '127.0.0.1'
  ): Promise<void> {
    const trimmed = (ipAddress || '').trim();
    const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
    const validIp =
      trimmed === '::1' || trimmed === '::ffff:127.0.0.1' || isIP(normalized) === 0
        ? '127.0.0.1'
        : normalized;
    await client.query(
      `
      INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
      VALUES ($1, $2, $3, $4, $5, $6::inet);
    `,
      [actorId, targetType, targetId, action, JSON.stringify(diffPayload), validIp]
    );
  }

  /**
   * Verifies exam existence and ownership. Returns the raw exam row.
   */
  private async verifyExamOwnership(
    examId: string,
    userId: string,
    isAdmin: boolean,
    client: { query: (q: string, params: unknown[]) => Promise<{ rows: unknown[] }> } = pool
  ): Promise<{
    id: string;
    instructor_id: string;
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
    allow_solution_review: boolean;
    meeting_url: string | null;
    away_warning_seconds: number;
    enable_local_detection_test: boolean;
    require_screen_share: boolean;
    lock_on_violation: boolean;
    supervisor_unlock_code_hash: string | null;
    results_published_at: Date | null;
    results_published_by: string | null;
    access_version: string;
    created_at: Date;
    updated_at: Date;
  }> {
    const res = await client.query(
      `
      SELECT id, instructor_id, title, description, duration_minutes, passing_score,
             max_attempts, start_window, end_window, is_published, require_recording,
             require_face_detection, require_fullscreen, allow_solution_review,
             meeting_url, away_warning_seconds, enable_local_detection_test, require_screen_share,
             lock_on_violation, supervisor_unlock_code_hash,
             results_published_at, results_published_by,
             access_version, created_at, updated_at
      FROM exams
      WHERE id = $1;
    `,
      [examId]
    );

    const exam = res.rows[0] as
      | {
          id: string;
          instructor_id: string;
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
          allow_solution_review: boolean;
          meeting_url: string | null;
          away_warning_seconds: number;
          enable_local_detection_test: boolean;
          require_screen_share: boolean;
          lock_on_violation: boolean;
          supervisor_unlock_code_hash: string | null;
          results_published_at: Date | null;
          results_published_by: string | null;
          access_version: string;
          created_at: Date;
          updated_at: Date;
        }
      | undefined;

    if (!exam) {
      throw new AppError(404, 'EXAM_NOT_FOUND', 'Examination not found');
    }

    if (!isAdmin && exam.instructor_id !== userId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not have permission to manage this examination');
    }

    return exam;
  }

  /**
   * List examinations authored by the instructor (or all exams for admin)
   */
  async listInstructorExams(
    userId: string,
    isAdmin: boolean,
    params: ExamQueryParams
  ): Promise<{
    exams: ExamEntity[];
    stats: {
      total: number;
      draft_count: number;
      published_count: number;
      closed_count: number;
    };
    pagination: {
      page: number;
      limit: number;
      total: number;
      total_pages: number;
    };
  }> {
    const whereConditions: string[] = [];
    const queryParams: unknown[] = [];
    let paramIndex = 1;

    if (!isAdmin) {
      whereConditions.push(`e.instructor_id = $${paramIndex++}`);
      queryParams.push(userId);
    }

    if (params.search && params.search.trim() !== '') {
      whereConditions.push(`(e.title ILIKE $${paramIndex} OR e.description ILIKE $${paramIndex})`);
      queryParams.push(`%${params.search.trim()}%`);
      paramIndex++;
    }

    // Status filtering
    if (params.status === 'DRAFT') {
      whereConditions.push('e.is_published = FALSE');
    } else if (params.status === 'PUBLISHED') {
      whereConditions.push('e.is_published = TRUE AND NOW() <= e.end_window');
    } else if (params.status === 'CLOSED') {
      whereConditions.push('e.is_published = TRUE AND NOW() > e.end_window');
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    // Count statistics
    const statsWhere = isAdmin ? '' : `WHERE instructor_id = '${userId}'`;
    const statsRes = await pool.query<{
      total: string;
      draft_count: string;
      published_count: string;
      closed_count: string;
    }>(`
      SELECT 
        COUNT(*)::text AS total,
        COUNT(*) FILTER (WHERE is_published = FALSE)::text AS draft_count,
        COUNT(*) FILTER (WHERE is_published = TRUE AND NOW() <= end_window)::text AS published_count,
        COUNT(*) FILTER (WHERE is_published = TRUE AND NOW() > end_window)::text AS closed_count
      FROM exams
      ${statsWhere};
    `);

    const stats = {
      total: parseInt(statsRes.rows[0]?.total || '0', 10),
      draft_count: parseInt(statsRes.rows[0]?.draft_count || '0', 10),
      published_count: parseInt(statsRes.rows[0]?.published_count || '0', 10),
      closed_count: parseInt(statsRes.rows[0]?.closed_count || '0', 10),
    };

    // Filtered total count for pagination
    const totalFilteredRes = await pool.query<{ count: string }>(
      `
      SELECT COUNT(*)::text AS count
      FROM exams e
      ${whereClause};
    `,
      queryParams
    );

    const totalFiltered = parseInt(totalFilteredRes.rows[0]?.count || '0', 10);
    const page = params.page || 1;
    const limit = params.limit || 10;
    const offset = (page - 1) * limit;

    // Fetch paginated exams with question counts, total points, and assigned student counts
    const examsRes = await pool.query<{
      id: string;
      instructor_id: string;
      instructor_first_name: string;
      instructor_last_name: string;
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
      supervisor_unlock_code_hash: string | null;
      access_version: string;
      created_at: Date;
      updated_at: Date;
      question_count: string;
      total_points: string | null;
      assigned_students_count: string;
    }>(
      `
      SELECT 
        e.id, e.instructor_id, u.first_name AS instructor_first_name, u.last_name AS instructor_last_name,
        e.title, e.description, e.duration_minutes, e.passing_score, e.max_attempts,
        e.start_window, e.end_window, e.is_published, e.require_recording, e.require_face_detection,
        e.require_fullscreen, e.meeting_url, e.away_warning_seconds,
        e.enable_local_detection_test, e.require_screen_share,
        e.lock_on_violation, e.supervisor_unlock_code_hash,
        e.access_version, e.created_at, e.updated_at,
        COALESCE(q.q_count, 0)::text AS question_count,
        COALESCE(q.total_pts, 0.00)::text AS total_points,
        COALESCE(a.stu_count, 0)::text AS assigned_students_count
      FROM exams e
      JOIN users u ON e.instructor_id = u.id
      LEFT JOIN (
        SELECT exam_id, COUNT(*) AS q_count, SUM(points) AS total_pts
        FROM questions
        GROUP BY exam_id
      ) q ON e.id = q.exam_id
      LEFT JOIN (
        SELECT exam_id, COUNT(*) AS stu_count
        FROM exam_assignments
        GROUP BY exam_id
      ) a ON e.id = a.exam_id
      ${whereClause}
      ORDER BY e.created_at DESC
      LIMIT $${paramIndex} OFFSET $${paramIndex + 1};
    `,
      [...queryParams, limit, offset]
    );

    const exams: ExamEntity[] = examsRes.rows.map(r => ({
      id: r.id,
      instructor_id: r.instructor_id,
      instructor_name: `${r.instructor_first_name} ${r.instructor_last_name}`.trim(),
      title: r.title,
      description: r.description,
      duration_minutes: r.duration_minutes,
      passing_score: parseFloat(r.passing_score),
      max_attempts: r.max_attempts,
      start_window: r.start_window.toISOString(),
      end_window: r.end_window.toISOString(),
      is_published: r.is_published,
      status: this.computeStatus(r.is_published, r.start_window, r.end_window),
      require_recording: r.require_recording,
      require_face_detection: r.require_face_detection,
      require_fullscreen: Boolean((r as { require_fullscreen?: boolean }).require_fullscreen),
      meeting_url: r.meeting_url ?? null,
      away_warning_seconds: Number(r.away_warning_seconds ?? 20),
      enable_local_detection_test: Boolean(r.enable_local_detection_test),
      require_screen_share: Boolean(r.require_screen_share),
      lock_on_violation: Boolean(r.lock_on_violation),
      has_unlock_code: Boolean(r.supervisor_unlock_code_hash),
      access_version: parseInt(r.access_version, 10),
      created_at: r.created_at.toISOString(),
      updated_at: r.updated_at.toISOString(),
      question_count: parseInt(r.question_count, 10),
      total_points: parseFloat(r.total_points || '0.00'),
      assigned_students_count: parseInt(r.assigned_students_count, 10),
    }));

    return {
      exams,
      stats,
      pagination: {
        page,
        limit,
        total: totalFiltered,
        total_pages: Math.ceil(totalFiltered / limit) || 1,
      },
    };
  }

  /**
   * Get dashboard metrics and recent exams for instructor
   */
  async getInstructorDashboardStats(userId: string, isAdmin: boolean): Promise<ExamDashboardStats> {
    const listRes = await this.listInstructorExams(userId, isAdmin, {
      status: 'all',
      page: 1,
      limit: 5,
    });

    return {
      total: listRes.stats.total,
      draft_count: listRes.stats.draft_count,
      published_count: listRes.stats.published_count,
      closed_count: listRes.stats.closed_count,
      recent_exams: listRes.exams,
    };
  }

  /**
   * Retrieve single examination with full question structure and options
   */
  async getExamById(examId: string, userId: string, isAdmin: boolean): Promise<ExamEntity> {
    const exam = await this.verifyExamOwnership(examId, userId, isAdmin);

    // Fetch questions and options
    const questionsRes = await pool.query<{
      id: string;
      exam_id: string;
      question_order: number;
      question_text: string;
      question_type: QuestionType;
      points: string;
      grading_rubric: string | null;
      max_answer_length: number | null;
      response_instructions: string | null;
      created_at: Date;
    }>(
      `
      SELECT id, exam_id, question_order, question_text, question_type, points,
             grading_rubric, max_answer_length, response_instructions, created_at
      FROM questions
      WHERE exam_id = $1
      ORDER BY question_order ASC;
    `,
      [examId]
    );

    const questionIds = questionsRes.rows.map(q => q.id);
    const optionsMap = new Map<string, AnswerOptionEntity[]>();

    if (questionIds.length > 0) {
      const optionsRes = await pool.query<{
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
        list.push({
          id: opt.id,
          question_id: opt.question_id,
          option_order: opt.option_order,
          option_text: opt.option_text,
          is_correct: opt.is_correct,
          explanation: opt.explanation,
        });
        optionsMap.set(opt.question_id, list);
      }
    }

    const assignedCountRes = await pool.query<{ count: string }>(
      'SELECT COUNT(*)::text AS count FROM exam_assignments WHERE exam_id = $1;',
      [examId]
    );

    const questions: QuestionEntity[] = questionsRes.rows.map(q => ({
      id: q.id,
      exam_id: q.exam_id,
      question_order: q.question_order,
      question_text: q.question_text,
      question_type: q.question_type,
      points: parseFloat(q.points),
      grading_rubric: q.grading_rubric,
      max_answer_length: q.max_answer_length,
      response_instructions: q.response_instructions,
      created_at: q.created_at.toISOString(),
      options: optionsMap.get(q.id) || [],
    }));

    const totalPoints = questions.reduce((acc, q) => acc + q.points, 0);

    return {
      id: exam.id,
      instructor_id: exam.instructor_id,
      title: exam.title,
      description: exam.description,
      duration_minutes: exam.duration_minutes,
      passing_score: parseFloat(exam.passing_score),
      max_attempts: exam.max_attempts,
      start_window: exam.start_window.toISOString(),
      end_window: exam.end_window.toISOString(),
      is_published: exam.is_published,
      status: this.computeStatus(exam.is_published, exam.start_window, exam.end_window),
      require_recording: exam.require_recording,
      require_face_detection: exam.require_face_detection,
      require_fullscreen: Boolean(exam.require_fullscreen),
      allow_solution_review: exam.allow_solution_review,
      meeting_url: exam.meeting_url ?? null,
      away_warning_seconds: Number(exam.away_warning_seconds ?? 20),
      enable_local_detection_test: Boolean(exam.enable_local_detection_test),
      require_screen_share: Boolean(exam.require_screen_share),
      lock_on_violation: Boolean(exam.lock_on_violation),
      has_unlock_code: Boolean(exam.supervisor_unlock_code_hash),
      results_published_at: exam.results_published_at
        ? exam.results_published_at.toISOString()
        : null,
      results_published_by: exam.results_published_by,
      access_version: parseInt(exam.access_version, 10),
      created_at: exam.created_at.toISOString(),
      updated_at: exam.updated_at.toISOString(),
      question_count: questions.length,
      total_points: totalPoints,
      assigned_students_count: parseInt(assignedCountRes.rows[0]?.count || '0', 10),
      questions,
    };
  }

  /**
   * Create a new draft examination
   */
  async createExam(userId: string, input: CreateExamInput, ip = '127.0.0.1'): Promise<ExamEntity> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const unlockCodeHash =
        input.supervisor_unlock_code && input.supervisor_unlock_code.trim().length > 0
          ? await argon2.hash(input.supervisor_unlock_code.trim(), { type: argon2.argon2id })
          : null;

      const res = await client.query<{
        id: string;
        instructor_id: string;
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
        allow_solution_review: boolean;
        meeting_url: string | null;
        away_warning_seconds: number;
        enable_local_detection_test: boolean;
        require_screen_share: boolean;
        lock_on_violation: boolean;
        supervisor_unlock_code_hash: string | null;
        access_version: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `
        INSERT INTO exams (
          instructor_id, title, description, duration_minutes, passing_score,
          max_attempts, start_window, end_window, is_published,
          require_recording, require_face_detection, require_fullscreen, allow_solution_review,
          meeting_url, away_warning_seconds, enable_local_detection_test, require_screen_share,
          lock_on_violation, supervisor_unlock_code_hash
        ) VALUES (
          $1, $2, $3, $4, $5, $6, $7, $8, FALSE, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18
        )
        RETURNING *;
      `,
        [
          userId,
          input.title,
          input.description || null,
          input.duration_minutes,
          input.passing_score,
          input.max_attempts,
          input.start_window,
          input.end_window,
          input.require_recording,
          input.require_face_detection,
          input.require_fullscreen ?? false,
          input.allow_solution_review ?? false,
          input.meeting_url || null,
          input.away_warning_seconds ?? 20,
          input.enable_local_detection_test ?? false,
          input.require_screen_share ?? false,
          input.lock_on_violation ?? false,
          unlockCodeHash,
        ]
      );

      const exam = res.rows[0];

      // Audit log creation
      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        exam.id,
        'CREATE',
        {
          title: exam.title,
          duration_minutes: exam.duration_minutes,
          passing_score: exam.passing_score,
          start_window: exam.start_window,
          end_window: exam.end_window,
        },
        ip
      );

      await client.query('COMMIT');

      return {
        id: exam.id,
        instructor_id: exam.instructor_id,
        title: exam.title,
        description: exam.description,
        duration_minutes: exam.duration_minutes,
        passing_score: parseFloat(exam.passing_score),
        max_attempts: exam.max_attempts,
        start_window: exam.start_window.toISOString(),
        end_window: exam.end_window.toISOString(),
        is_published: false,
        status: ExamStatus.DRAFT,
        require_recording: exam.require_recording,
        require_face_detection: exam.require_face_detection,
        require_fullscreen: exam.require_fullscreen,
        allow_solution_review: exam.allow_solution_review,
        meeting_url: exam.meeting_url ?? null,
        away_warning_seconds: Number(exam.away_warning_seconds ?? 20),
        enable_local_detection_test: Boolean(exam.enable_local_detection_test),
        require_screen_share: Boolean(exam.require_screen_share),
        lock_on_violation: Boolean(exam.lock_on_violation),
        has_unlock_code: Boolean(exam.supervisor_unlock_code_hash),
        results_published_at: null,
        results_published_by: null,
        access_version: parseInt(exam.access_version, 10),
        created_at: exam.created_at.toISOString(),
        updated_at: exam.updated_at.toISOString(),
        question_count: 0,
        total_points: 0,
        assigned_students_count: 0,
        questions: [],
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Update an existing draft examination
   */
  async updateExam(
    examId: string,
    userId: string,
    isAdmin: boolean,
    input: UpdateExamInput,
    ip = '127.0.0.1'
  ): Promise<ExamEntity> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(examId, userId, isAdmin, client);

      // Enforce lifecycle rule: Published examinations cannot be modified
      if (existing.is_published) {
        throw new AppError(
          409,
          'EXAM_LOCKED',
          'Published examinations cannot be modified to preserve integrity'
        );
      }

      const title = input.title !== undefined ? input.title : existing.title;
      const description =
        input.description !== undefined ? input.description : existing.description;
      const duration_minutes =
        input.duration_minutes !== undefined ? input.duration_minutes : existing.duration_minutes;
      const passing_score =
        input.passing_score !== undefined ? input.passing_score : existing.passing_score;
      const max_attempts =
        input.max_attempts !== undefined ? input.max_attempts : existing.max_attempts;
      const start_window =
        input.start_window !== undefined ? input.start_window : existing.start_window;
      const end_window = input.end_window !== undefined ? input.end_window : existing.end_window;
      const require_recording =
        input.require_recording !== undefined
          ? input.require_recording
          : existing.require_recording;
      const require_face_detection =
        input.require_face_detection !== undefined
          ? input.require_face_detection
          : existing.require_face_detection;
      const require_fullscreen =
        input.require_fullscreen !== undefined
          ? input.require_fullscreen
          : existing.require_fullscreen;
      const allow_solution_review =
        input.allow_solution_review !== undefined
          ? input.allow_solution_review
          : existing.allow_solution_review;
      const meeting_url =
        input.meeting_url !== undefined ? input.meeting_url || null : existing.meeting_url;
      const away_warning_seconds =
        input.away_warning_seconds !== undefined
          ? input.away_warning_seconds
          : existing.away_warning_seconds;
      const enable_local_detection_test =
        input.enable_local_detection_test !== undefined
          ? input.enable_local_detection_test
          : existing.enable_local_detection_test;
      const require_screen_share =
        input.require_screen_share !== undefined
          ? input.require_screen_share
          : existing.require_screen_share;
      const lock_on_violation =
        input.lock_on_violation !== undefined
          ? input.lock_on_violation
          : existing.lock_on_violation;
      const supervisor_unlock_code_hash =
        input.supervisor_unlock_code === undefined
          ? existing.supervisor_unlock_code_hash
          : input.supervisor_unlock_code && input.supervisor_unlock_code.trim().length > 0
            ? await argon2.hash(input.supervisor_unlock_code.trim(), { type: argon2.argon2id })
            : null;

      const res = await client.query<{
        id: string;
        instructor_id: string;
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
        allow_solution_review: boolean;
        meeting_url: string | null;
        away_warning_seconds: number;
        enable_local_detection_test: boolean;
        require_screen_share: boolean;
        lock_on_violation: boolean;
        supervisor_unlock_code_hash: string | null;
        access_version: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `
        UPDATE exams
        SET title = $1, description = $2, duration_minutes = $3, passing_score = $4,
            max_attempts = $5, start_window = $6, end_window = $7,
            require_recording = $8, require_face_detection = $9, require_fullscreen = $10,
            allow_solution_review = $11, meeting_url = $12, away_warning_seconds = $13,
            enable_local_detection_test = $14, require_screen_share = $15,
            lock_on_violation = $16, supervisor_unlock_code_hash = $17,
            access_version = access_version + 1, updated_at = NOW()
        WHERE id = $18
        RETURNING *;
      `,
        [
          title,
          description,
          duration_minutes,
          passing_score,
          max_attempts,
          start_window,
          end_window,
          require_recording,
          require_face_detection,
          require_fullscreen,
          allow_solution_review,
          meeting_url,
          away_warning_seconds,
          enable_local_detection_test,
          require_screen_share,
          lock_on_violation,
          supervisor_unlock_code_hash,
          examId,
        ]
      );

      const updated = res.rows[0];

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'UPDATE',
        {
          title: updated.title,
          duration_minutes: updated.duration_minutes,
          start_window: updated.start_window,
          end_window: updated.end_window,
        },
        ip
      );

      await client.query('COMMIT');

      return {
        id: updated.id,
        instructor_id: updated.instructor_id,
        title: updated.title,
        description: updated.description,
        duration_minutes: updated.duration_minutes,
        passing_score: parseFloat(updated.passing_score),
        max_attempts: updated.max_attempts,
        start_window: updated.start_window.toISOString(),
        end_window: updated.end_window.toISOString(),
        is_published: updated.is_published,
        status: ExamStatus.DRAFT,
        require_recording: updated.require_recording,
        require_face_detection: updated.require_face_detection,
        require_fullscreen: updated.require_fullscreen,
        meeting_url: updated.meeting_url ?? null,
        away_warning_seconds: Number(updated.away_warning_seconds ?? 20),
        enable_local_detection_test: Boolean(updated.enable_local_detection_test),
        require_screen_share: Boolean(updated.require_screen_share),
        lock_on_violation: Boolean(updated.lock_on_violation),
        has_unlock_code: Boolean(updated.supervisor_unlock_code_hash),
        access_version: parseInt(updated.access_version, 10),
        created_at: updated.created_at.toISOString(),
        updated_at: updated.updated_at.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Delete an existing draft examination
   */
  async deleteExam(
    examId: string,
    userId: string,
    isAdmin: boolean,
    ip = '127.0.0.1'
  ): Promise<{ success: boolean; id: string }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(examId, userId, isAdmin, client);

      if (existing.is_published) {
        throw new AppError(
          409,
          'EXAM_LOCKED',
          'Published examinations cannot be deleted. Close or archive the examination instead.'
        );
      }

      await client.query('DELETE FROM exams WHERE id = $1;', [examId]);

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'DELETE',
        { title: existing.title },
        ip
      );

      await client.query('COMMIT');
      return { success: true, id: examId };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Publish an examination (freezes structure, validates question count and future schedule)
   */
  async publishExam(
    examId: string,
    userId: string,
    isAdmin: boolean,
    ip = '127.0.0.1'
  ): Promise<ExamEntity> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(examId, userId, isAdmin, client);

      if (existing.is_published) {
        throw new AppError(409, 'ALREADY_PUBLISHED', 'Examination is already published');
      }

      // Check question count
      const qCountRes = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM questions WHERE exam_id = $1;',
        [examId]
      );
      const questionCount = parseInt(qCountRes.rows[0]?.count || '0', 10);
      if (questionCount === 0) {
        throw new AppError(
          400,
          'NO_QUESTIONS',
          'Cannot publish an examination with zero questions. Add questions before publishing.'
        );
      }

      // Check schedule validity
      const now = new Date();
      if (new Date(existing.end_window).getTime() <= now.getTime()) {
        throw new AppError(
          400,
          'INVALID_SCHEDULE',
          'Cannot publish an examination whose end window has already passed. Update the schedule first.'
        );
      }

      // Update exam to published
      const res = await client.query<{
        id: string;
        instructor_id: string;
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
        access_version: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `
        UPDATE exams
        SET is_published = TRUE, access_version = access_version + 1, updated_at = NOW()
        WHERE id = $1
        RETURNING *;
      `,
        [examId]
      );

      const published = res.rows[0];

      // Audit log
      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'PUBLISH',
        {
          event: 'EXAM_PUBLISHED',
          question_count: questionCount,
          published_at: new Date().toISOString(),
        },
        ip
      );

      await client.query('COMMIT');

      return {
        id: published.id,
        instructor_id: published.instructor_id,
        title: published.title,
        description: published.description,
        duration_minutes: published.duration_minutes,
        passing_score: parseFloat(published.passing_score),
        max_attempts: published.max_attempts,
        start_window: published.start_window.toISOString(),
        end_window: published.end_window.toISOString(),
        is_published: true,
        status: this.computeStatus(true, published.start_window, published.end_window),
        require_recording: published.require_recording,
        require_face_detection: published.require_face_detection,
        access_version: parseInt(published.access_version, 10),
        created_at: published.created_at.toISOString(),
        updated_at: published.updated_at.toISOString(),
        question_count: questionCount,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Close an examination early
   */
  async closeExam(
    examId: string,
    userId: string,
    isAdmin: boolean,
    ip = '127.0.0.1'
  ): Promise<ExamEntity> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(examId, userId, isAdmin, client);

      if (!existing.is_published) {
        throw new AppError(
          400,
          'NOT_PUBLISHED',
          'Cannot close an unpublished draft examination. Delete it instead.'
        );
      }

      // Close by ensuring end_window is in the past while preserving chk_exams_window (end_window > start_window)
      const res = await client.query<{
        id: string;
        instructor_id: string;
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
        access_version: string;
        created_at: Date;
        updated_at: Date;
      }>(
        `
        UPDATE exams
        SET start_window = LEAST(start_window, NOW() - INTERVAL '2 seconds'),
            end_window = LEAST(end_window, NOW() - INTERVAL '1 second'),
            access_version = access_version + 1,
            updated_at = NOW()
        WHERE id = $1
        RETURNING *;
      `,
        [examId]
      );

      const closed = res.rows[0];

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'UPDATE',
        {
          event: 'EXAM_CLOSED',
          closed_at: new Date().toISOString(),
        },
        ip
      );

      await client.query('COMMIT');

      return {
        id: closed.id,
        instructor_id: closed.instructor_id,
        title: closed.title,
        description: closed.description,
        duration_minutes: closed.duration_minutes,
        passing_score: parseFloat(closed.passing_score),
        max_attempts: closed.max_attempts,
        start_window: closed.start_window.toISOString(),
        end_window: closed.end_window.toISOString(),
        is_published: true,
        status: ExamStatus.CLOSED,
        require_recording: closed.require_recording,
        require_face_detection: closed.require_face_detection,
        access_version: parseInt(closed.access_version, 10),
        created_at: closed.created_at.toISOString(),
        updated_at: closed.updated_at.toISOString(),
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Exam Preview for Instructor (renders questions & answer keys without starting an attempt)
   */
  async getExamPreview(examId: string, userId: string, isAdmin: boolean): Promise<ExamEntity> {
    return this.getExamById(examId, userId, isAdmin);
  }

  /**
   * Add a question and answer options to a draft exam
   */
  async addQuestion(
    examId: string,
    userId: string,
    isAdmin: boolean,
    input: CreateQuestionInput,
    ip = '127.0.0.1'
  ): Promise<QuestionEntity> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(examId, userId, isAdmin, client);

      if (existing.is_published) {
        throw new AppError(409, 'EXAM_LOCKED', 'Cannot add questions to a published examination');
      }

      // Determine next question order
      const orderRes = await client.query<{ next_order: number }>(
        'SELECT COALESCE(MAX(question_order), 0) + 1 AS next_order FROM questions WHERE exam_id = $1;',
        [examId]
      );
      const questionOrder = input.question_order || orderRes.rows[0].next_order;

      // Insert question
      const isWritten = input.question_type === QuestionType.WRITTEN_RESPONSE;
      const qRes = await client.query<{
        id: string;
        exam_id: string;
        question_order: number;
        question_text: string;
        question_type: QuestionType;
        points: string;
        grading_rubric: string | null;
        max_answer_length: number | null;
        response_instructions: string | null;
        created_at: Date;
      }>(
        `
        INSERT INTO questions (
          exam_id, question_order, question_text, question_type, points,
          grading_rubric, max_answer_length, response_instructions
        )
        VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
        RETURNING *;
      `,
        [
          examId,
          questionOrder,
          input.question_text,
          input.question_type,
          input.points,
          isWritten ? input.grading_rubric || null : null,
          isWritten ? (input.max_answer_length ?? 4000) : null,
          isWritten ? input.response_instructions || null : null,
        ]
      );

      const question = qRes.rows[0];

      // Insert options
      const options: AnswerOptionEntity[] = [];
      for (let i = 0; i < input.options.length; i++) {
        const opt = input.options[i];
        const optRes = await client.query<{
          id: string;
          question_id: string;
          option_order: number;
          option_text: string;
          is_correct: boolean;
          explanation: string | null;
        }>(
          `
          INSERT INTO answer_options (question_id, option_order, option_text, is_correct, explanation)
          VALUES ($1, $2, $3, $4, $5)
          RETURNING *;
        `,
          [question.id, i + 1, opt.option_text, opt.is_correct, opt.explanation || null]
        );
        options.push(optRes.rows[0]);
      }

      // Audit log
      await this.writeAuditLog(
        client,
        userId,
        'QUESTION',
        question.id,
        'CREATE',
        {
          exam_id: examId,
          question_type: question.question_type,
          points: question.points,
          options_count: options.length,
        },
        ip
      );

      await client.query('COMMIT');

      return {
        id: question.id,
        exam_id: question.exam_id,
        question_order: question.question_order,
        question_text: question.question_text,
        question_type: question.question_type,
        points: parseFloat(question.points),
        grading_rubric: question.grading_rubric,
        max_answer_length: question.max_answer_length,
        response_instructions: question.response_instructions,
        created_at: question.created_at.toISOString(),
        options,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Update question text, points, type and answer options
   */
  async updateQuestion(
    examId: string,
    questionId: string,
    userId: string,
    isAdmin: boolean,
    input: UpdateQuestionInput,
    ip = '127.0.0.1'
  ): Promise<QuestionEntity> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(examId, userId, isAdmin, client);

      if (existing.is_published) {
        throw new AppError(
          409,
          'EXAM_LOCKED',
          'Cannot modify questions on a published examination'
        );
      }

      // Verify question exists in this exam
      const qCheck = await client.query<{ id: string; question_order: number }>(
        'SELECT id, question_order FROM questions WHERE id = $1 AND exam_id = $2;',
        [questionId, examId]
      );
      if (qCheck.rows.length === 0) {
        throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found in this examination');
      }

      // Update question attributes
      const isWritten = input.question_type === QuestionType.WRITTEN_RESPONSE;
      const qRes = await client.query<{
        id: string;
        exam_id: string;
        question_order: number;
        question_text: string;
        question_type: QuestionType;
        points: string;
        grading_rubric: string | null;
        max_answer_length: number | null;
        response_instructions: string | null;
        created_at: Date;
      }>(
        `
        UPDATE questions
        SET question_text = $1,
            question_type = $2,
            points = $3,
            grading_rubric = $4,
            max_answer_length = $5,
            response_instructions = $6
        WHERE id = $7
        RETURNING *;
      `,
        [
          input.question_text,
          input.question_type,
          input.points,
          isWritten ? input.grading_rubric || null : null,
          isWritten ? (input.max_answer_length ?? 4000) : null,
          isWritten ? input.response_instructions || null : null,
          questionId,
        ]
      );

      const question = qRes.rows[0];

      // Delete existing options and insert updated options
      await client.query('DELETE FROM answer_options WHERE question_id = $1;', [questionId]);

      const options: AnswerOptionEntity[] = [];
      for (let i = 0; i < input.options.length; i++) {
        const opt = input.options[i];
        const optRes = await client.query<{
          id: string;
          question_id: string;
          option_order: number;
          option_text: string;
          is_correct: boolean;
          explanation: string | null;
        }>(
          `
          INSERT INTO answer_options (question_id, option_order, option_text, is_correct, explanation)
          VALUES ($1, $2, $3, $4, $5)
          RETURNING *;
        `,
          [questionId, i + 1, opt.option_text, opt.is_correct, opt.explanation || null]
        );
        options.push(optRes.rows[0]);
      }

      await this.writeAuditLog(
        client,
        userId,
        'QUESTION',
        questionId,
        'UPDATE',
        {
          exam_id: examId,
          question_type: question.question_type,
          points: question.points,
        },
        ip
      );

      await client.query('COMMIT');

      return {
        id: question.id,
        exam_id: question.exam_id,
        question_order: question.question_order,
        question_text: question.question_text,
        question_type: question.question_type,
        points: parseFloat(question.points),
        grading_rubric: question.grading_rubric,
        max_answer_length: question.max_answer_length,
        response_instructions: question.response_instructions,
        created_at: question.created_at.toISOString(),
        options,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Delete a question from a draft exam and re-index question_order
   */
  async deleteQuestion(
    examId: string,
    questionId: string,
    userId: string,
    isAdmin: boolean,
    ip = '127.0.0.1'
  ): Promise<{ success: boolean; id: string }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(examId, userId, isAdmin, client);

      if (existing.is_published) {
        throw new AppError(
          409,
          'EXAM_LOCKED',
          'Cannot delete questions from a published examination'
        );
      }

      const qCheck = await client.query<{ id: string }>(
        'SELECT id FROM questions WHERE id = $1 AND exam_id = $2;',
        [questionId, examId]
      );
      if (qCheck.rows.length === 0) {
        throw new AppError(404, 'QUESTION_NOT_FOUND', 'Question not found in this examination');
      }

      // Delete question (cascades to answer_options)
      await client.query('DELETE FROM questions WHERE id = $1;', [questionId]);

      // Re-index remaining questions without violating unique constraint uq_questions_exam_order
      // Step A: temporary negative orders
      await client.query(
        'UPDATE questions SET question_order = -question_order WHERE exam_id = $1;',
        [examId]
      );

      // Step B: assign clean sequential 1..N order
      await client.query(
        `
        WITH renumbered AS (
          SELECT id, ROW_NUMBER() OVER (ORDER BY -question_order ASC) AS new_order
          FROM questions
          WHERE exam_id = $1
        )
        UPDATE questions q
        SET question_order = r.new_order
        FROM renumbered r
        WHERE q.id = r.id;
      `,
        [examId]
      );

      await this.writeAuditLog(
        client,
        userId,
        'QUESTION',
        questionId,
        'DELETE',
        { exam_id: examId },
        ip
      );

      await client.query('COMMIT');
      return { success: true, id: questionId };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Reorder questions in an examination
   */
  async reorderQuestions(
    examId: string,
    userId: string,
    isAdmin: boolean,
    orders: { id: string; order: number }[],
    ip = '127.0.0.1'
  ): Promise<QuestionEntity[]> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(examId, userId, isAdmin, client);

      if (existing.is_published) {
        throw new AppError(
          409,
          'EXAM_LOCKED',
          'Cannot reorder questions on a published examination'
        );
      }

      // Verify all question IDs belong to this exam
      const existingQs = await client.query<{ id: string }>(
        'SELECT id FROM questions WHERE exam_id = $1;',
        [examId]
      );
      const existingIds = new Set(existingQs.rows.map(r => r.id));

      for (const item of orders) {
        if (!existingIds.has(item.id)) {
          throw new AppError(
            400,
            'INVALID_QUESTION',
            `Question ${item.id} does not belong to examination ${examId}`
          );
        }
      }

      // Invert orders to negative to prevent collision on uq_questions_exam_order
      await client.query(
        'UPDATE questions SET question_order = -question_order WHERE exam_id = $1;',
        [examId]
      );

      // Apply new orders
      for (const item of orders) {
        await client.query('UPDATE questions SET question_order = $1 WHERE id = $2;', [
          item.order,
          item.id,
        ]);
      }

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'UPDATE',
        { event: 'QUESTIONS_REORDERED', count: orders.length },
        ip
      );

      await client.query('COMMIT');

      // Return updated questions
      const examDetails = await this.getExamById(examId, userId, isAdmin);
      return examDetails.questions || [];
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Retrieve Question Bank: all questions authored across exams by this instructor
   */
  async getQuestionBank(
    userId: string,
    isAdmin: boolean,
    excludeExamId?: string,
    search?: string
  ): Promise<(QuestionEntity & { source_exam_title: string; source_exam_id: string })[]> {
    const whereConditions: string[] = [];
    const queryParams: unknown[] = [];
    let pIdx = 1;

    if (!isAdmin) {
      whereConditions.push(`e.instructor_id = $${pIdx++}`);
      queryParams.push(userId);
    }

    if (excludeExamId) {
      whereConditions.push(`q.exam_id != $${pIdx++}`);
      queryParams.push(excludeExamId);
    }

    if (search && search.trim() !== '') {
      whereConditions.push(`(q.question_text ILIKE $${pIdx} OR e.title ILIKE $${pIdx})`);
      queryParams.push(`%${search.trim()}%`);
      pIdx++;
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

    const questionsRes = await pool.query<{
      id: string;
      exam_id: string;
      question_order: number;
      question_text: string;
      question_type: QuestionType;
      points: string;
      grading_rubric: string | null;
      max_answer_length: number | null;
      response_instructions: string | null;
      created_at: Date;
      source_exam_title: string;
    }>(
      `
      SELECT q.id, q.exam_id, q.question_order, q.question_text, q.question_type, q.points,
             q.grading_rubric, q.max_answer_length, q.response_instructions, q.created_at,
             e.title AS source_exam_title
      FROM questions q
      JOIN exams e ON q.exam_id = e.id
      ${whereClause}
      ORDER BY q.created_at DESC
      LIMIT 100;
    `,
      queryParams
    );

    const questionIds = questionsRes.rows.map(q => q.id);
    const optionsMap = new Map<string, AnswerOptionEntity[]>();

    if (questionIds.length > 0) {
      const optionsRes = await pool.query<{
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
        list.push({
          id: opt.id,
          question_id: opt.question_id,
          option_order: opt.option_order,
          option_text: opt.option_text,
          is_correct: opt.is_correct,
          explanation: opt.explanation,
        });
        optionsMap.set(opt.question_id, list);
      }
    }

    return questionsRes.rows.map(q => ({
      id: q.id,
      exam_id: q.exam_id,
      source_exam_id: q.exam_id,
      source_exam_title: q.source_exam_title,
      question_order: q.question_order,
      question_text: q.question_text,
      question_type: q.question_type,
      points: parseFloat(q.points),
      grading_rubric: q.grading_rubric,
      max_answer_length: q.max_answer_length,
      response_instructions: q.response_instructions,
      created_at: q.created_at.toISOString(),
      options: optionsMap.get(q.id) || [],
    }));
  }

  /**
   * Import questions from question bank into a draft examination (deep copy)
   */
  async importQuestions(
    targetExamId: string,
    userId: string,
    isAdmin: boolean,
    sourceQuestionIds: string[],
    ip = '127.0.0.1'
  ): Promise<QuestionEntity[]> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const existing = await this.verifyExamOwnership(targetExamId, userId, isAdmin, client);

      if (existing.is_published) {
        throw new AppError(
          409,
          'EXAM_LOCKED',
          'Cannot import questions into a published examination'
        );
      }

      // Fetch source questions (verifying instructor ownership)
      const ownerCheck = isAdmin ? '' : `AND e.instructor_id = '${userId}'`;
      const srcQs = await client.query<{
        id: string;
        question_text: string;
        question_type: QuestionType;
        points: string;
        grading_rubric: string | null;
        max_answer_length: number | null;
        response_instructions: string | null;
      }>(
        `
        SELECT q.id, q.question_text, q.question_type, q.points,
               q.grading_rubric, q.max_answer_length, q.response_instructions
        FROM questions q
        JOIN exams e ON q.exam_id = e.id
        WHERE q.id = ANY($1::uuid[])
        ${ownerCheck};
      `,
        [sourceQuestionIds]
      );

      if (srcQs.rows.length === 0) {
        throw new AppError(
          404,
          'NOT_FOUND',
          'None of the requested questions were found or accessible'
        );
      }

      // Get current max order in target exam
      const orderRes = await client.query<{ max_order: number }>(
        'SELECT COALESCE(MAX(question_order), 0) AS max_order FROM questions WHERE exam_id = $1;',
        [targetExamId]
      );
      let currentOrder = orderRes.rows[0].max_order;

      const importedList: QuestionEntity[] = [];

      for (const srcQ of srcQs.rows) {
        currentOrder++;

        // Insert fresh question into target exam
        const newQRes = await client.query<{
          id: string;
          exam_id: string;
          question_order: number;
          question_text: string;
          question_type: QuestionType;
          points: string;
          grading_rubric: string | null;
          max_answer_length: number | null;
          response_instructions: string | null;
          created_at: Date;
        }>(
          `
          INSERT INTO questions (
            exam_id, question_order, question_text, question_type, points,
            grading_rubric, max_answer_length, response_instructions
          )
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          RETURNING *;
        `,
          [
            targetExamId,
            currentOrder,
            srcQ.question_text,
            srcQ.question_type,
            srcQ.points,
            srcQ.grading_rubric,
            srcQ.max_answer_length,
            srcQ.response_instructions,
          ]
        );

        const newQ = newQRes.rows[0];

        // Fetch source options
        const srcOpts = await client.query<{
          option_order: number;
          option_text: string;
          is_correct: boolean;
          explanation: string | null;
        }>(
          'SELECT option_order, option_text, is_correct, explanation FROM answer_options WHERE question_id = $1 ORDER BY option_order ASC;',
          [srcQ.id]
        );

        const newOptions: AnswerOptionEntity[] = [];
        for (const opt of srcOpts.rows) {
          const newOptRes = await client.query<{
            id: string;
            question_id: string;
            option_order: number;
            option_text: string;
            is_correct: boolean;
            explanation: string | null;
          }>(
            `
            INSERT INTO answer_options (question_id, option_order, option_text, is_correct, explanation)
            VALUES ($1, $2, $3, $4, $5)
            RETURNING *;
          `,
            [newQ.id, opt.option_order, opt.option_text, opt.is_correct, opt.explanation]
          );
          newOptions.push(newOptRes.rows[0]);
        }

        importedList.push({
          id: newQ.id,
          exam_id: newQ.exam_id,
          question_order: newQ.question_order,
          question_text: newQ.question_text,
          question_type: newQ.question_type,
          points: parseFloat(newQ.points),
          grading_rubric: newQ.grading_rubric,
          max_answer_length: newQ.max_answer_length,
          response_instructions: newQ.response_instructions,
          created_at: newQ.created_at.toISOString(),
          options: newOptions,
        });
      }

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        targetExamId,
        'UPDATE',
        { event: 'QUESTIONS_IMPORTED', count: importedList.length },
        ip
      );

      await client.query('COMMIT');
      return importedList;
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Search eligible students
   */
  async listEligibleStudents(
    search?: string,
    page = 1,
    limit = 50
  ): Promise<{ students: EligibleStudent[]; total: number }> {
    const whereConditions: string[] = ["r.name = 'STUDENT'", 'u.is_active = TRUE'];
    const queryParams: unknown[] = [];
    let pIdx = 1;

    if (search && search.trim() !== '') {
      whereConditions.push(
        `(u.email ILIKE $${pIdx} OR u.first_name ILIKE $${pIdx} OR u.last_name ILIKE $${pIdx})`
      );
      queryParams.push(`%${search.trim()}%`);
      pIdx++;
    }

    const whereClause = `WHERE ${whereConditions.join(' AND ')}`;

    const countRes = await pool.query<{ count: string }>(
      `
      SELECT COUNT(DISTINCT u.id)::text AS count
      FROM users u
      JOIN user_roles ur ON u.id = ur.user_id
      JOIN roles r ON ur.role_id = r.id
      ${whereClause};
    `,
      queryParams
    );

    const total = parseInt(countRes.rows[0]?.count || '0', 10);
    const offset = (page - 1) * limit;

    const res = await pool.query<{
      id: string;
      email: string;
      first_name: string;
      last_name: string;
    }>(
      `
      SELECT DISTINCT u.id, u.email, u.first_name, u.last_name
      FROM users u
      JOIN user_roles ur ON u.id = ur.user_id
      JOIN roles r ON ur.role_id = r.id
      ${whereClause}
      ORDER BY u.last_name ASC, u.first_name ASC
      LIMIT $${pIdx} OFFSET $${pIdx + 1};
    `,
      [...queryParams, limit, offset]
    );

    return {
      students: res.rows,
      total,
    };
  }

  /**
   * List assigned students for an examination
   */
  async getExamAssignments(
    examId: string,
    userId: string,
    isAdmin: boolean
  ): Promise<ExamAssignmentEntity[]> {
    await this.verifyExamOwnership(examId, userId, isAdmin);

    const res = await pool.query<{
      id: string;
      exam_id: string;
      student_id: string;
      assigned_at: Date;
      email: string;
      first_name: string;
      last_name: string;
    }>(
      `
      SELECT a.id, a.exam_id, a.student_id, a.assigned_at,
             u.email, u.first_name, u.last_name
      FROM exam_assignments a
      JOIN users u ON a.student_id = u.id
      WHERE a.exam_id = $1
      ORDER BY u.last_name ASC, u.first_name ASC;
    `,
      [examId]
    );

    return res.rows.map(r => ({
      id: r.id,
      exam_id: r.exam_id,
      student_id: r.student_id,
      assigned_at: r.assigned_at.toISOString(),
      email: r.email,
      first_name: r.first_name,
      last_name: r.last_name,
    }));
  }

  /**
   * Assign students to an examination in bulk
   */
  async assignStudents(
    examId: string,
    userId: string,
    isAdmin: boolean,
    studentIds: string[],
    ip = '127.0.0.1'
  ): Promise<{ assigned_count: number; total_assigned: number }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await this.verifyExamOwnership(examId, userId, isAdmin, client);

      // Verify that studentIds are valid active STUDENT users
      const validStudents = await client.query<{ id: string }>(
        `
        SELECT DISTINCT u.id
        FROM users u
        JOIN user_roles ur ON u.id = ur.user_id
        JOIN roles r ON ur.role_id = r.id
        WHERE u.id = ANY($1::uuid[])
          AND r.name = 'STUDENT'
          AND u.is_active = TRUE;
      `,
        [studentIds]
      );

      const validIds = validStudents.rows.map(s => s.id);
      if (validIds.length === 0) {
        throw new AppError(
          400,
          'NO_VALID_STUDENTS',
          'None of the provided IDs are valid active students'
        );
      }

      // Batch insert ignoring duplicates
      let newlyAssigned = 0;
      for (const sId of validIds) {
        const insRes = await client.query(
          `
          INSERT INTO exam_assignments (exam_id, student_id)
          VALUES ($1, $2)
          ON CONFLICT (exam_id, student_id) DO NOTHING;
        `,
          [examId, sId]
        );
        if (insRes.rowCount && insRes.rowCount > 0) {
          newlyAssigned++;
        }
      }

      // Total count
      const totalRes = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM exam_assignments WHERE exam_id = $1;',
        [examId]
      );
      const totalAssigned = parseInt(totalRes.rows[0]?.count || '0', 10);

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'UPDATE',
        { event: 'STUDENTS_ASSIGNED', count: newlyAssigned, total: totalAssigned },
        ip
      );

      await client.query('COMMIT');
      return { assigned_count: newlyAssigned, total_assigned: totalAssigned };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Remove a student assignment from an examination
   */
  async removeAssignment(
    examId: string,
    studentId: string,
    userId: string,
    isAdmin: boolean,
    ip = '127.0.0.1'
  ): Promise<{ success: boolean }> {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      await this.verifyExamOwnership(examId, userId, isAdmin, client);

      // Verify no attempts exist for this student on this exam
      const attemptCheck = await client.query<{ count: string }>(
        'SELECT COUNT(*)::text AS count FROM exam_attempts WHERE exam_id = $1 AND student_id = $2;',
        [examId, studentId]
      );
      if (parseInt(attemptCheck.rows[0]?.count || '0', 10) > 0) {
        throw new AppError(
          409,
          'CANNOT_REMOVE_ASSIGNMENT',
          'Cannot remove student assignment after exam attempts have been initiated'
        );
      }

      const delRes = await client.query(
        'DELETE FROM exam_assignments WHERE exam_id = $1 AND student_id = $2;',
        [examId, studentId]
      );

      if (delRes.rowCount === 0) {
        throw new AppError(
          404,
          'ASSIGNMENT_NOT_FOUND',
          'Student is not assigned to this examination'
        );
      }

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'UPDATE',
        { event: 'ASSIGNMENT_REMOVED', student_id: studentId },
        ip
      );

      await client.query('COMMIT');
      return { success: true };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Bulk import questions from CSV or JSON into a DRAFT exam.
   * CSV columns: type,prompt,points,options_json,correct_json,instructions,max_answer_length,rubric
   */
  async bulkImportQuestions(
    examId: string,
    userId: string,
    isAdmin: boolean,
    format: 'csv' | 'json',
    content: string,
    dryRun: boolean,
    ip = '127.0.0.1'
  ): Promise<CsvImportResult> {
    let rawRows: Array<Record<string, unknown>>;
    if (format === 'csv') {
      try {
        const parsed = parseCsvStrict(content, { maxRows: 500 });
        rawRows = parsed.records;
      } catch (err) {
        throw new AppError(
          400,
          'INVALID_CSV_PAYLOAD',
          err instanceof Error ? err.message : 'Malformed CSV content'
        );
      }
    } else {
      let jsonVal: unknown;
      try {
        jsonVal = JSON.parse(content);
      } catch {
        throw new AppError(400, 'INVALID_JSON_PAYLOAD', 'Malformed JSON content');
      }
      if (!Array.isArray(jsonVal)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'JSON import content must be an array');
      }
      if (jsonVal.length > 500) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Cannot import more than 500 questions');
      }
      rawRows = jsonVal.map(item =>
        item && typeof item === 'object' && !Array.isArray(item)
          ? (item as Record<string, unknown>)
          : {}
      );
    }

    const errors: CsvImportRowError[] = [];
    const validatedQuestions: CreateQuestionInput[] = [];

    for (let i = 0; i < rawRows.length; i++) {
      const rowNum = i + 1;
      const row = rawRows[i];

      const rawType = String(row.type ?? row.question_type ?? '').trim();
      const rawPrompt = String(row.prompt ?? row.question_text ?? '').trim();
      const rawPoints = row.points === undefined || row.points === '' ? 1 : Number(row.points);
      const rawInstructions = row.instructions ?? row.response_instructions;
      const rawRubric = row.rubric ?? row.grading_rubric;
      const rawMaxLen = row.max_answer_length;

      let options: Array<{
        option_text: string;
        is_correct: boolean;
        explanation?: string | null;
      }> = [];

      try {
        if (rawType !== QuestionType.WRITTEN_RESPONSE) {
          let parsedOptions: unknown = row.options;
          if (parsedOptions === undefined) {
            const optJson = row.options_json;
            if (typeof optJson === 'string' && optJson.trim() !== '') {
              parsedOptions = JSON.parse(optJson);
            } else if (Array.isArray(optJson)) {
              parsedOptions = optJson;
            } else {
              parsedOptions = [];
            }
          }

          let correctValues: unknown[] | null = null;
          const rawCorrect = row.correct_json ?? row.correct;
          if (typeof rawCorrect === 'string' && rawCorrect.trim() !== '') {
            const parsedCorrect = JSON.parse(rawCorrect);
            if (!Array.isArray(parsedCorrect)) {
              throw new Error('correct_json must be a JSON array');
            }
            correctValues = parsedCorrect;
          } else if (Array.isArray(rawCorrect)) {
            correctValues = rawCorrect;
          }

          if (!Array.isArray(parsedOptions)) {
            throw new Error('options_json must be a JSON array');
          }

          options = parsedOptions.map((opt, optIdx) => {
            if (typeof opt === 'string') {
              const isCorrect =
                correctValues !== null &&
                correctValues.some(cv => cv === optIdx || String(cv).trim() === opt.trim());
              return { option_text: opt.trim(), is_correct: isCorrect };
            }
            if (opt && typeof opt === 'object' && !Array.isArray(opt)) {
              const obj = opt as Record<string, unknown>;
              const text = String(obj.option_text ?? obj.text ?? '').trim();
              const explicit = typeof obj.is_correct === 'boolean' ? obj.is_correct : undefined;
              const isCorrect =
                explicit !== undefined
                  ? explicit
                  : correctValues !== null &&
                    correctValues.some(cv => cv === optIdx || String(cv).trim() === text);
              return {
                option_text: text,
                is_correct: isCorrect,
                explanation:
                  obj.explanation !== undefined && obj.explanation !== null
                    ? String(obj.explanation)
                    : null,
              };
            }
            throw new Error(`Invalid option entry at index ${optIdx}`);
          });
        }
      } catch (parseErr) {
        errors.push({
          row: rowNum,
          reason:
            parseErr instanceof Error ? parseErr.message : 'Invalid options_json/correct_json',
        });
        continue;
      }

      const candidate = {
        question_type: rawType,
        question_text: rawPrompt,
        points: rawPoints,
        options,
        response_instructions:
          rawInstructions !== undefined &&
          rawInstructions !== null &&
          String(rawInstructions).trim() !== ''
            ? String(rawInstructions).trim()
            : null,
        grading_rubric:
          rawRubric !== undefined && rawRubric !== null && String(rawRubric).trim() !== ''
            ? String(rawRubric).trim()
            : null,
        max_answer_length:
          rawMaxLen !== undefined && rawMaxLen !== null && String(rawMaxLen).trim() !== ''
            ? Number(rawMaxLen)
            : null,
      };

      const check = createQuestionSchema.safeParse(candidate);
      if (!check.success) {
        const msg = check.error.issues
          .map(iss => `${iss.path.join('.') || 'row'}: ${iss.message}`)
          .join('; ');
        errors.push({ row: rowNum, reason: msg });
        continue;
      }

      validatedQuestions.push(check.data);
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const exam = await this.verifyExamOwnership(examId, userId, isAdmin, client);
      if (exam.is_published) {
        throw new AppError(
          409,
          'EXAM_LOCKED',
          'Cannot import questions into a published examination'
        );
      }

      if (dryRun || errors.length > 0 || validatedQuestions.length === 0) {
        await client.query('ROLLBACK');
        return {
          total_rows: rawRows.length,
          imported_count: 0,
          skipped_count: rawRows.length,
          errors,
        };
      }

      const orderRes = await client.query<{ next_order: string }>(
        'SELECT (COALESCE(MAX(question_order), 0) + 1)::text AS next_order FROM questions WHERE exam_id = $1;',
        [examId]
      );
      let nextOrder = parseInt(orderRes.rows[0]?.next_order || '1', 10);

      for (const q of validatedQuestions) {
        const qRes = await client.query<{ id: string }>(
          `
          INSERT INTO questions (
            exam_id, question_order, question_text, question_type, points,
            grading_rubric, max_answer_length, response_instructions
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
          RETURNING id;
        `,
          [
            examId,
            nextOrder++,
            q.question_text,
            q.question_type,
            q.points,
            q.grading_rubric ?? null,
            q.max_answer_length ?? null,
            q.response_instructions ?? null,
          ]
        );
        const questionId = qRes.rows[0].id;

        for (let optIdx = 0; optIdx < q.options.length; optIdx++) {
          const opt = q.options[optIdx];
          await client.query(
            `
            INSERT INTO answer_options (question_id, option_order, option_text, is_correct, explanation)
            VALUES ($1, $2, $3, $4, $5);
          `,
            [questionId, optIdx + 1, opt.option_text, opt.is_correct, opt.explanation ?? null]
          );
        }
      }

      await this.writeAuditLog(
        client,
        userId,
        'EXAM',
        examId,
        'UPDATE',
        { event: 'QUESTIONS_BULK_IMPORTED', format, count: validatedQuestions.length },
        ip
      );

      await client.query('COMMIT');
      return {
        total_rows: rawRows.length,
        imported_count: validatedQuestions.length,
        skipped_count: 0,
        errors: [],
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  /**
   * Bulk enroll existing active STUDENT accounts from CSV or JSON.
   */
  async bulkImportEnrollments(
    examId: string,
    userId: string,
    isAdmin: boolean,
    format: 'csv' | 'json',
    content: string,
    dryRun: boolean,
    ip = '127.0.0.1'
  ): Promise<CsvImportResult> {
    const emailEntries: Array<{ row: number; email: string }> = [];

    if (format === 'csv') {
      const lines = content
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(Boolean);
      if (lines.length === 0) {
        return { total_rows: 0, imported_count: 0, skipped_count: 0, errors: [] };
      }

      const firstLine = lines[0].replace(/^\uFEFF/, '');
      const hasHeader = !firstLine.includes('@') && firstLine.toLowerCase().includes('email');

      if (hasHeader) {
        try {
          const parsed = parseCsvStrict(content, { maxRows: 2000 });
          const emailKey = parsed.headers.find(h => h.toLowerCase() === 'email');
          if (!emailKey) {
            throw new AppError(400, 'VALIDATION_ERROR', 'CSV roster must include an email column');
          }
          parsed.records.forEach((rec, idx) => {
            emailEntries.push({ row: idx + 1, email: String(rec[emailKey] || '').trim() });
          });
        } catch (err) {
          if (err instanceof AppError) throw err;
          throw new AppError(
            400,
            'INVALID_CSV_PAYLOAD',
            err instanceof Error ? err.message : 'Malformed CSV roster'
          );
        }
      } else {
        if (lines.length > 2000) {
          throw new AppError(400, 'VALIDATION_ERROR', 'Cannot import more than 2000 rows');
        }
        lines.forEach((line, idx) => {
          emailEntries.push({
            row: idx + 1,
            email: line.split(',')[0].replace(/^"|"$/g, '').trim(),
          });
        });
      }
    } else {
      let jsonVal: unknown;
      try {
        jsonVal = JSON.parse(content);
      } catch {
        throw new AppError(400, 'INVALID_JSON_PAYLOAD', 'Malformed JSON content');
      }
      if (!Array.isArray(jsonVal)) {
        throw new AppError(400, 'VALIDATION_ERROR', 'JSON roster content must be an array');
      }
      if (jsonVal.length > 2000) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Cannot import more than 2000 rows');
      }
      jsonVal.forEach((item, idx) => {
        if (typeof item === 'string') {
          emailEntries.push({ row: idx + 1, email: item.trim() });
        } else if (item && typeof item === 'object' && 'email' in item) {
          emailEntries.push({
            row: idx + 1,
            email: String((item as { email?: unknown }).email || '').trim(),
          });
        } else {
          emailEntries.push({ row: idx + 1, email: '' });
        }
      });
    }

    const errors: CsvImportRowError[] = [];
    const seenEmails = new Set<string>();
    const uniqueCandidates: Array<{ row: number; email: string }> = [];
    let duplicateSkipped = 0;

    for (const entry of emailEntries) {
      const normalized = entry.email.toLowerCase();
      if (!normalized || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
        errors.push({ row: entry.row, reason: `Invalid email address: "${entry.email}"` });
        continue;
      }
      if (seenEmails.has(normalized)) {
        duplicateSkipped++;
        continue;
      }
      seenEmails.add(normalized);
      uniqueCandidates.push({ row: entry.row, email: normalized });
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await this.verifyExamOwnership(examId, userId, isAdmin, client);

      const matchedEmails = new Map<string, string>();
      if (uniqueCandidates.length > 0) {
        const lookup = await client.query<{ id: string; email: string }>(
          `
          SELECT DISTINCT u.id, LOWER(u.email) AS email
          FROM users u
          JOIN user_roles ur ON u.id = ur.user_id
          JOIN roles r ON ur.role_id = r.id
          WHERE LOWER(u.email) = ANY($1::text[])
            AND r.name = 'STUDENT'
            AND u.is_active = TRUE;
        `,
          [uniqueCandidates.map(c => c.email)]
        );
        for (const row of lookup.rows) {
          matchedEmails.set(row.email, row.id);
        }
      }

      const toEnroll: string[] = [];
      for (const candidate of uniqueCandidates) {
        const studentId = matchedEmails.get(candidate.email);
        if (!studentId) {
          errors.push({
            row: candidate.row,
            reason: `Active STUDENT account not found for "${candidate.email}"`,
          });
          continue;
        }
        toEnroll.push(studentId);
      }

      let alreadyEnrolled = 0;
      let enrolledCount = 0;

      if (toEnroll.length > 0) {
        const existingRes = await client.query<{ student_id: string }>(
          `
          SELECT student_id
          FROM exam_assignments
          WHERE exam_id = $1 AND student_id = ANY($2::uuid[]);
        `,
          [examId, toEnroll]
        );
        const existingSet = new Set(existingRes.rows.map(r => r.student_id));
        const newStudentIds = toEnroll.filter(id => !existingSet.has(id));
        alreadyEnrolled = existingSet.size;

        if (!dryRun && newStudentIds.length > 0) {
          for (const sId of newStudentIds) {
            const ins = await client.query(
              `
              INSERT INTO exam_assignments (exam_id, student_id)
              VALUES ($1, $2)
              ON CONFLICT (exam_id, student_id) DO NOTHING;
            `,
              [examId, sId]
            );
            if (ins.rowCount && ins.rowCount > 0) {
              enrolledCount++;
            }
          }

          await this.writeAuditLog(
            client,
            userId,
            'EXAM',
            examId,
            'UPDATE',
            {
              event: 'STUDENTS_ROSTER_IMPORTED',
              format,
              enrolled_count: enrolledCount,
              skipped_count: alreadyEnrolled + duplicateSkipped,
              error_count: errors.length,
            },
            ip
          );
          await client.query('COMMIT');
        } else {
          enrolledCount = dryRun ? newStudentIds.length : 0;
          await client.query('ROLLBACK');
        }
      } else {
        await client.query('ROLLBACK');
      }

      return {
        total_rows: emailEntries.length,
        imported_count: dryRun ? 0 : enrolledCount,
        skipped_count: alreadyEnrolled + duplicateSkipped + (dryRun ? enrolledCount : 0),
        errors,
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }
}

export const examService = new ExamService();
