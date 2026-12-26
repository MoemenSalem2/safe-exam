import { Request, Response, NextFunction } from 'express';
import { attemptService } from './attempt.service.js';
import {
  startAttemptSchema,
  autosaveAnswerSchema,
  submitAttemptSchema,
  pauseAttemptForIncidentSchema,
  resumeAttemptFromIncidentSchema,
  lockViolationSchema,
  unlockProctorSchema,
} from '@safe-exam/shared';
import { AppError } from '../../middleware/errorHandler.js';

export class AttemptController {
  private getUserId(req: Request): string {
    if (!req.user?.sub) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing');
    }
    return req.user.sub;
  }

  /**
   * GET /api/v1/student/exams
   * List all assigned examinations for the authenticated student
   */
  public async listStudentExams(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const exams = await attemptService.listStudentExams(userId);
      res.status(200).json({ data: exams });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/v1/student/exams/:examId
   * Retrieve instructions and pre-flight eligibility for an examination
   */
  public async getStudentExamInstructions(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { examId } = req.params;
      const instructions = await attemptService.getStudentExamInstructions(userId, examId);
      res.status(200).json({ data: instructions });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/attempts
   * Start a new examination attempt or return active attempt idempotently
   */
  public async startAttempt(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const parsed = startAttemptSchema.parse(req.body);
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const userAgent = req.headers['user-agent'] || 'Unknown Browser';

      const attempt = await attemptService.startAttempt(
        userId,
        parsed.exam_id,
        ipAddress,
        userAgent
      );

      res.status(201).json({ data: attempt });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/v1/attempts/:id
   * Retrieve attempt details, sanitized questions, and saved answers for recovery
   */
  public async getAttempt(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { id } = req.params;
      const attempt = await attemptService.getAttempt(userId, id);
      res.status(200).json({ data: attempt });
    } catch (err) {
      next(err);
    }
  }

  /**
   * PUT /api/v1/attempts/:id/answers/:questionId
   * Autosave an individual question answer
   */
  public async autosaveAnswer(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { id, questionId } = req.params;
      const parsed = autosaveAnswerSchema.parse(req.body);

      const result = await attemptService.autosaveAnswer(
        userId,
        id,
        questionId,
        parsed.selected_options,
        parsed.expected_version,
        parsed.client_timestamp,
        parsed.text_answer
      );

      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/attempts/:id/submit
   * Conclude and submit an examination attempt
   */
  public async submitAttempt(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { id } = req.params;
      submitAttemptSchema.parse(req.body || {});
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const receipt = await attemptService.submitAttempt(userId, id, ipAddress);
      res.status(200).json({ data: receipt });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/attempts/:id/pause-technical
   * Pause an active examination attempt due to verified sustained camera technical failure
   */
  public async pauseAttemptForTechnicalIncident(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { id } = req.params;
      const parsed = pauseAttemptForIncidentSchema.parse(req.body || {});
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await attemptService.pauseAttemptForTechnicalIncident(
        userId,
        id,
        parsed,
        ipAddress
      );
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/attempts/:id/resume-technical
   * Resume a paused examination attempt after camera reconnection + preflight verification
   */
  public async resumeAttemptFromTechnicalIncident(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { id } = req.params;
      const parsed = resumeAttemptFromIncidentSchema.parse(req.body || {});
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';

      const result = await attemptService.resumeAttemptFromTechnicalIncident(
        userId,
        id,
        parsed,
        ipAddress
      );
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/v1/attempts/:id/receipt
   * Retrieve official submission receipt
   */
  public async getSubmissionReceipt(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { id } = req.params;
      const receipt = await attemptService.getSubmissionReceipt(userId, id);
      res.status(200).json({ data: receipt });
    } catch (err) {
      next(err);
    }
  }

  public async lockOnViolation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { id } = req.params;
      const parsed = lockViolationSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid violation lock payload', {
          issues: parsed.error.flatten(),
        });
      }
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await attemptService.lockAttemptOnViolation(
        userId,
        id,
        parsed.data,
        ipAddress
      );
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  }

  public async unlockWithProctorCode(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const { id } = req.params;
      const parsed = unlockProctorSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid unlock code payload', {
          issues: parsed.error.flatten(),
        });
      }
      const ipAddress = req.ip || req.socket.remoteAddress || '127.0.0.1';
      const result = await attemptService.unlockAttemptWithCode(
        userId,
        id,
        parsed.data.unlock_code,
        ipAddress
      );
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  }
}

export const attemptController = new AttemptController();
