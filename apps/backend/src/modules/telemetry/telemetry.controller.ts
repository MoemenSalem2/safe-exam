import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import { ingestTelemetryBatchSchema } from '@safe-exam/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { telemetryService } from './telemetry.service.js';

const uuidParamSchema = z.string().uuid('Invalid attempt identifier format');

export class TelemetryController {
  private getUserId(req: Request): string {
    if (!req.user?.sub) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing');
    }
    return req.user.sub;
  }

  private getAttemptId(req: Request): string {
    const parsed = uuidParamSchema.safeParse(req.params.id);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', parsed.error.issues[0]?.message || 'Invalid ID');
    }
    return parsed.data;
  }

  /**
   * POST /api/v1/attempts/:id/events (or /telemetry)
   * Ingest a batched array of behavioral telemetry events for an active attempt
   */
  public async ingestEvents(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const attemptId = this.getAttemptId(req);
      const parsed = ingestTelemetryBatchSchema.safeParse(req.body);

      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid behavioral telemetry payload', {
          issues: parsed.error.flatten(),
        });
      }

      const result = await telemetryService.ingestEventsBatch(userId, attemptId, parsed.data);
      res.status(202).json({ data: result });
    } catch (err) {
      next(err);
    }
  }

  /**
   * POST /api/v1/attempts/:id/heartbeat
   * Record authoritative active heartbeat and sync remaining duration
   */
  public async recordHeartbeat(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.getUserId(req);
      const attemptId = this.getAttemptId(req);
      const result = await telemetryService.recordHeartbeat(userId, attemptId);
      res.status(200).json({ data: result });
    } catch (err) {
      next(err);
    }
  }
}

export const telemetryController = new TelemetryController();
