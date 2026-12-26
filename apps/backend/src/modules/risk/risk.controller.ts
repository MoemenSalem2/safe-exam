import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  Role,
  instructorAttemptsQuerySchema,
  reviewIntegritySchema,
  resolveTechnicalIncidentSchema,
  cancelAttemptSchema,
} from '@safe-exam/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { riskService } from './risk.service.js';

const uuidSchema = z.string().uuid('Invalid identifier format');

export class RiskController {
  private getActor(req: Request): { id: string; roles: Role[] } {
    if (!req.user?.sub) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing');
    }
    return {
      id: req.user.sub,
      roles: req.user.roles || [],
    };
  }

  private parseUuid(value: string, label: string): string {
    const parsed = uuidSchema.safeParse(value);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', `Invalid ${label} identifier format`);
    }
    return parsed.data;
  }

  /**
   * GET /api/v1/instructor/integrity/exams
   * Overview of examinations and integrity flags for the authenticated instructor
   */
  public async listOverview(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const data = await riskService.listInstructorIntegrityOverview(actor.id, actor.roles);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/v1/instructor/exams/:id/attempts
   * Lists attempts for an examination with risk assessments and filter criteria
   */
  public async listExamAttempts(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const examId = this.parseUuid(req.params.id, 'exam');
      const parsedQuery = instructorAttemptsQuerySchema.safeParse(req.query);

      if (!parsedQuery.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid integrity filter query parameters', {
          issues: parsedQuery.error.flatten(),
        });
      }

      const data = await riskService.listExamAttemptsIntegrity(
        actor.id,
        actor.roles,
        examId,
        parsedQuery.data
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  /**
   * GET /api/v1/instructor/attempts/:id/investigation
   * Deep-dive investigation timeline, factor attribution, and audit history
   */
  public async getInvestigation(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const attemptId = this.parseUuid(req.params.id, 'attempt');
      const data = await riskService.getAttemptInvestigation(actor.id, actor.roles, attemptId);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/instructor/attempts/:id/integrity-review
   * Records a human instructor review note and advisory disposition in audit_logs
   */
  public async recordReview(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const attemptId = this.parseUuid(req.params.id, 'attempt');
      const parsedBody = reviewIntegritySchema.safeParse(req.body);

      if (!parsedBody.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid integrity review payload', {
          issues: parsedBody.error.flatten(),
        });
      }

      const review = await riskService.recordIntegrityReview(
        actor.id,
        actor.roles,
        attemptId,
        parsedBody.data,
        req.ip
      );

      res.status(201).json({ data: review });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/instructor/attempts/:id/technical-incidents/:incidentId/resolve
   * Executes an audited instructor resolution for a technical incident
   */
  public async resolveTechnicalIncident(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const actor = this.getActor(req);
      const attemptId = this.parseUuid(req.params.id, 'attempt');
      const incidentId = this.parseUuid(req.params.incidentId, 'incident');
      const parsedBody = resolveTechnicalIncidentSchema.safeParse(req.body);

      if (!parsedBody.success) {
        throw new AppError(
          400,
          'VALIDATION_ERROR',
          'Invalid technical incident resolution payload',
          {
            issues: parsedBody.error.flatten(),
          }
        );
      }

      const incident = await riskService.resolveTechnicalIncident(
        actor.id,
        actor.roles,
        attemptId,
        incidentId,
        parsedBody.data,
        req.ip
      );

      res.status(200).json({ data: incident });
    } catch (err) {
      next(err);
    }
  }

  public async proctorUnlock(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const attemptId = this.parseUuid(req.params.id, 'attempt');
      const data = await riskService.proctorUnlockAttempt(actor.id, actor.roles, attemptId, req.ip);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async cancelAttempt(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const attemptId = this.parseUuid(req.params.id, 'attempt');
      const parsedBody = cancelAttemptSchema.safeParse(req.body);
      if (!parsedBody.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid cancellation payload', {
          issues: parsedBody.error.flatten(),
        });
      }
      const data = await riskService.cancelAttemptByProctor(
        actor.id,
        actor.roles,
        attemptId,
        parsedBody.data.reason,
        req.ip
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async getActivityReport(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actor = this.getActor(req);
      const attemptId = this.parseUuid(req.params.id, 'attempt');
      const data = await riskService.buildAttemptActivityReport(actor.id, actor.roles, attemptId);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async exportActivityReportCsv(
    req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const actor = this.getActor(req);
      const attemptId = this.parseUuid(req.params.id, 'attempt');
      const csv = await riskService.exportAttemptActivityReportCsv(
        actor.id,
        actor.roles,
        attemptId
      );
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="activity-report-${attemptId}.csv"`
      );
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(csv);
    } catch (err) {
      next(err);
    }
  }
}

export const riskController = new RiskController();
