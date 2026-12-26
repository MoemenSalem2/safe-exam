import { Request, Response, NextFunction } from 'express';
import { z } from 'zod';
import {
  adminAuditQuerySchema,
  adminUpdateUserRolesSchema,
  adminUpdateUserStatusSchema,
  adminUserListQuerySchema,
} from '@safe-exam/shared';
import { AppError } from '../../middleware/errorHandler.js';
import { securityService } from './security.service.js';

const uuidSchema = z.string().uuid('Invalid identifier format');

export class SecurityController {
  private getActorId(req: Request): string {
    if (!req.user?.sub) {
      throw new AppError(401, 'UNAUTHORIZED', 'Authentication credentials missing');
    }
    return req.user.sub;
  }

  private parseUuid(value: string, label: string): string {
    const parsed = uuidSchema.safeParse(value);
    if (!parsed.success) {
      throw new AppError(400, 'VALIDATION_ERROR', `Invalid ${label} UUID format`);
    }
    return parsed.data;
  }

  public async getDashboard(_req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const data = await securityService.getDashboardOverview();
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async listUsers(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = adminUserListQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid user filter query parameters', {
          issues: parsed.error.flatten(),
        });
      }
      const data = await securityService.listUsers(parsed.data);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async getUserDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const userId = this.parseUuid(req.params.id, 'user');
      const data = await securityService.getUserDetail(userId);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async updateUserStatus(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actorId = this.getActorId(req);
      const targetUserId = this.parseUuid(req.params.id, 'user');
      const parsed = adminUpdateUserStatusSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid account status update payload', {
          issues: parsed.error.flatten(),
        });
      }

      const data = await securityService.updateUserStatus(
        actorId,
        targetUserId,
        parsed.data,
        req.ip
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async updateUserRoles(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const actorId = this.getActorId(req);
      const targetUserId = this.parseUuid(req.params.id, 'user');
      const parsed = adminUpdateUserRolesSchema.safeParse(req.body);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid role update payload', {
          issues: parsed.error.flatten(),
        });
      }

      const data = await securityService.updateUserRoles(
        actorId,
        targetUserId,
        parsed.data,
        req.ip
      );
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async listAuditLogs(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const parsed = adminAuditQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid audit log query parameters', {
          issues: parsed.error.flatten(),
        });
      }
      const data = await securityService.listAuditLogs(parsed.data);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async exportAuditLogsCsv(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const normalizedQuery = {
        ...req.query,
        start_date: req.query.start_date ?? req.query.from,
        end_date: req.query.end_date ?? req.query.to,
      };
      const parsed = adminAuditQuerySchema.safeParse(normalizedQuery);
      if (!parsed.success) {
        throw new AppError(400, 'VALIDATION_ERROR', 'Invalid audit log export query parameters', {
          issues: parsed.error.flatten(),
        });
      }
      const csv = await securityService.exportAuditLogsCsv(parsed.data);
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="audit-logs.csv"');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.status(200).send(csv);
    } catch (err) {
      next(err);
    }
  }

  public async getAuditLogDetail(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const auditId = this.parseUuid(req.params.id, 'audit log');
      const data = await securityService.getAuditLogDetail(auditId);
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }

  public async verifyAuditIntegrity(
    _req: Request,
    res: Response,
    next: NextFunction
  ): Promise<void> {
    try {
      const data = await securityService.verifyAuditIntegrity();
      res.status(200).json({ data });
    } catch (err) {
      next(err);
    }
  }
}

export const securityController = new SecurityController();
