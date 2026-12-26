import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { examService } from './exam.service.js';
import {
  createExamSchema,
  updateExamSchema,
  createQuestionSchema,
  updateQuestionSchema,
  reorderQuestionsSchema,
  importQuestionsSchema,
  assignStudentsSchema,
  examQuerySchema,
  Role,
} from '@safe-exam/shared';
import { AppError } from '../../middleware/errorHandler.js';

const bulkImportBodySchema = z.object({
  format: z.enum(['csv', 'json']),
  content: z
    .string()
    .min(1, 'Import content is required')
    .max(2_000_000, 'Import payload too large'),
});

export class ExamController {
  private getClientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket.remoteAddress || '127.0.0.1';
  }

  private isAdmin(req: Request): boolean {
    return req.user?.roles?.includes(Role.ADMINISTRATOR) || false;
  }

  private getUserId(req: Request): string {
    if (!req.user?.sub) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing');
    }
    return req.user.sub;
  }

  /**
   * GET /api/v1/exams
   */
  listExams = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const queryParams = examQuerySchema.parse(req.query);

      const result = await examService.listInstructorExams(userId, isAdmin, queryParams);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /api/v1/exams/dashboard
   */
  getDashboardStats = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);

      const stats = await examService.getInstructorDashboardStats(userId, isAdmin);
      res.status(200).json(stats);
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /api/v1/exams/students
   */
  listEligibleStudents = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;
      const page = req.query.page ? parseInt(String(req.query.page), 10) : 1;
      const limit = req.query.limit ? parseInt(String(req.query.limit), 10) : 50;

      const result = await examService.listEligibleStudents(search, page, limit);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /api/v1/exams/questions/bank
   */
  getQuestionBank = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const excludeExamId =
        typeof req.query.exclude_exam_id === 'string' ? req.query.exclude_exam_id : undefined;
      const search = typeof req.query.search === 'string' ? req.query.search : undefined;

      const questions = await examService.getQuestionBank(userId, isAdmin, excludeExamId, search);
      res.status(200).json({ questions });
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /api/v1/exams/:id
   */
  getExam = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;

      const exam = await examService.getExamById(id, userId, isAdmin);
      res.status(200).json(exam);
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/exams
   */
  createExam = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const validatedInput = createExamSchema.parse(req.body);
      const ip = this.getClientIp(req);

      const exam = await examService.createExam(userId, validatedInput, ip);
      res.status(201).json(exam);
    } catch (err) {
      next(err);
    }
  };

  /**
   * PUT /api/v1/exams/:id
   */
  updateExam = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const validatedInput = updateExamSchema.parse(req.body);
      const ip = this.getClientIp(req);

      const exam = await examService.updateExam(id, userId, isAdmin, validatedInput, ip);
      res.status(200).json(exam);
    } catch (err) {
      next(err);
    }
  };

  /**
   * DELETE /api/v1/exams/:id
   */
  deleteExam = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const ip = this.getClientIp(req);

      const result = await examService.deleteExam(id, userId, isAdmin, ip);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/exams/:id/publish
   */
  publishExam = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const ip = this.getClientIp(req);

      const exam = await examService.publishExam(id, userId, isAdmin, ip);
      res.status(200).json(exam);
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/exams/:id/close
   */
  closeExam = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const ip = this.getClientIp(req);

      const exam = await examService.closeExam(id, userId, isAdmin, ip);
      res.status(200).json(exam);
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /api/v1/exams/:id/preview
   */
  getPreview = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;

      const preview = await examService.getExamPreview(id, userId, isAdmin);
      res.status(200).json(preview);
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/exams/:id/questions
   */
  addQuestion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const validatedInput = createQuestionSchema.parse(req.body);
      const ip = this.getClientIp(req);

      const question = await examService.addQuestion(id, userId, isAdmin, validatedInput, ip);
      res.status(201).json(question);
    } catch (err) {
      next(err);
    }
  };

  /**
   * PUT /api/v1/exams/:id/questions/:qid
   */
  updateQuestion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id, qid } = req.params;
      const validatedInput = updateQuestionSchema.parse(req.body);
      const ip = this.getClientIp(req);

      const question = await examService.updateQuestion(
        id,
        qid,
        userId,
        isAdmin,
        validatedInput,
        ip
      );
      res.status(200).json(question);
    } catch (err) {
      next(err);
    }
  };

  /**
   * DELETE /api/v1/exams/:id/questions/:qid
   */
  deleteQuestion = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id, qid } = req.params;
      const ip = this.getClientIp(req);

      const result = await examService.deleteQuestion(id, qid, userId, isAdmin, ip);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  /**
   * PUT /api/v1/exams/:id/questions/reorder
   */
  reorderQuestions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const { question_orders } = reorderQuestionsSchema.parse(req.body);
      const ip = this.getClientIp(req);

      const questions = await examService.reorderQuestions(
        id,
        userId,
        isAdmin,
        question_orders,
        ip
      );
      res.status(200).json({ questions });
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/exams/:id/questions/import
   * Supports both Question Bank IDs ({ question_ids }) and bulk CSV/JSON ({ format, content }).
   */
  importQuestions = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const ip = this.getClientIp(req);

      if (
        req.body &&
        typeof req.body === 'object' &&
        ('format' in req.body || 'content' in req.body)
      ) {
        const parsed = bulkImportBodySchema.parse(req.body);
        const dryRun = String(req.query.dryRun).toLowerCase() === 'true';
        const result = await examService.bulkImportQuestions(
          id,
          userId,
          isAdmin,
          parsed.format,
          parsed.content,
          dryRun,
          ip
        );
        res.status(200).json(result);
        return;
      }

      const { question_ids } = importQuestionsSchema.parse(req.body);
      const imported = await examService.importQuestions(id, userId, isAdmin, question_ids, ip);
      res.status(201).json({ imported });
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/exams/:id/enrollments/import
   */
  importEnrollments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const parsed = bulkImportBodySchema.parse(req.body);
      const dryRun = String(req.query.dryRun).toLowerCase() === 'true';
      const ip = this.getClientIp(req);

      const result = await examService.bulkImportEnrollments(
        id,
        userId,
        isAdmin,
        parsed.format,
        parsed.content,
        dryRun,
        ip
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  /**
   * GET /api/v1/exams/:id/assignments
   */
  getAssignments = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;

      const assignments = await examService.getExamAssignments(id, userId, isAdmin);
      res.status(200).json({ assignments });
    } catch (err) {
      next(err);
    }
  };

  /**
   * POST /api/v1/exams/:id/assignments
   */
  assignStudents = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id } = req.params;
      const { student_ids } = assignStudentsSchema.parse(req.body);
      const ip = this.getClientIp(req);

      const result = await examService.assignStudents(id, userId, isAdmin, student_ids, ip);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };

  /**
   * DELETE /api/v1/exams/:id/assignments/:studentId
   */
  removeAssignment = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const isAdmin = this.isAdmin(req);
      const { id, studentId } = req.params;
      const ip = this.getClientIp(req);

      const result = await examService.removeAssignment(id, studentId, userId, isAdmin, ip);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  };
}

export const examController = new ExamController();
