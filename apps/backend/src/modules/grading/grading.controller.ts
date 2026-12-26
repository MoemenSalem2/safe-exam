import { Request, Response, NextFunction } from 'express';
import {
  gradebookQuerySchema,
  gradeCorrectionSchema,
  manualGradeDraftSchema,
  manualGradeFinalizeSchema,
  manualGradeReopenSchema,
  publishResultsSchema,
  Role,
} from '@safe-exam/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { gradingService } from './grading.service.js';

export class GradingController {
  private getClientIp(req: Request): string {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string') {
      return forwarded.split(',')[0].trim();
    }
    return req.ip || req.socket.remoteAddress || '127.0.0.1';
  }

  private getUserId(req: Request): string {
    if (!req.user?.sub) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing');
    }
    return req.user.sub;
  }

  private isAdmin(req: Request): boolean {
    return req.user?.roles?.includes(Role.ADMINISTRATOR) || false;
  }

  public getDashboard = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const overview = await gradingService.getGradingDashboard(userId, this.isAdmin(req));
      res.status(200).json({ data: overview });
    } catch (err) {
      next(err);
    }
  };

  public getExamGradebook = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { examId } = req.params;
      const query = gradebookQuerySchema.parse(req.query);
      const gradebook = await gradingService.getExamGradebook(
        examId,
        userId,
        this.isAdmin(req),
        query
      );
      res.status(200).json({ data: gradebook });
    } catch (err) {
      next(err);
    }
  };

  public getPublicationSummary = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { examId } = req.params;
      const summary = await gradingService.getPublicationSummary(examId, userId, this.isAdmin(req));
      res.status(200).json({ data: summary });
    } catch (err) {
      next(err);
    }
  };

  public publishExamResults = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { examId } = req.params;
      const parsed = publishResultsSchema.parse(req.body);
      const result = await gradingService.publishExamResults(
        examId,
        userId,
        this.isAdmin(req),
        parsed,
        this.getClientIp(req)
      );
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  };

  public getAttemptDetail = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { attemptId } = req.params;
      const detail = await gradingService.getAttemptGradingDetail(
        attemptId,
        userId,
        this.isAdmin(req)
      );
      res.status(200).json({ data: detail });
    } catch (err) {
      next(err);
    }
  };

  public recalculateObjectiveGrades = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { attemptId } = req.params;
      const detail = await gradingService.recalculateAttemptObjectiveGrades(
        attemptId,
        userId,
        this.isAdmin(req),
        this.getClientIp(req)
      );
      res.status(200).json({ data: detail });
    } catch (err) {
      next(err);
    }
  };

  public saveManualGradeDraft = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { attemptId, questionId } = req.params;
      const parsed = manualGradeDraftSchema.parse(req.body);
      const detail = await gradingService.saveManualGradeDraft(
        attemptId,
        questionId,
        userId,
        this.isAdmin(req),
        parsed,
        this.getClientIp(req)
      );
      res.status(200).json({ data: detail });
    } catch (err) {
      next(err);
    }
  };

  public finalizeManualGrade = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { attemptId, questionId } = req.params;
      const parsed = manualGradeFinalizeSchema.parse(req.body);
      const detail = await gradingService.finalizeManualGrade(
        attemptId,
        questionId,
        userId,
        this.isAdmin(req),
        parsed,
        this.getClientIp(req)
      );
      res.status(200).json({ data: detail });
    } catch (err) {
      next(err);
    }
  };

  public reopenManualGrade = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { attemptId, questionId } = req.params;
      const parsed = manualGradeReopenSchema.parse(req.body || {});
      const detail = await gradingService.reopenManualGrade(
        attemptId,
        questionId,
        userId,
        this.isAdmin(req),
        parsed,
        this.getClientIp(req)
      );
      res.status(200).json({ data: detail });
    } catch (err) {
      next(err);
    }
  };

  public correctPublishedGrade = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { attemptId, questionId } = req.params;
      const parsed = gradeCorrectionSchema.parse(req.body);
      const detail = await gradingService.correctPublishedGrade(
        attemptId,
        questionId,
        userId,
        this.isAdmin(req),
        parsed,
        this.getClientIp(req)
      );
      res.status(200).json({ data: detail });
    } catch (err) {
      next(err);
    }
  };

  public listStudentResults = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const results = await gradingService.listStudentPublishedResults(userId);
      res.status(200).json({ data: results });
    } catch (err) {
      next(err);
    }
  };

  public getStudentResultDetail = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const { attemptId } = req.params;
      const detail = await gradingService.getStudentPublishedResultDetail(userId, attemptId);
      res.status(200).json({ data: detail });
    } catch (err) {
      next(err);
    }
  };

  public exportGradebookCsv = async (
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> => {
    try {
      const userId = this.getUserId(req);
      const examId = req.params.examId || req.params.id;
      const { csv, filename } = await gradingService.exportExamGradebookCsv(
        examId,
        userId,
        this.isAdmin(req)
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(csv);
    } catch (err) {
      next(err);
    }
  };
}

export const gradingController = new GradingController();
