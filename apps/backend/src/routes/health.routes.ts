import { Router, Request, Response, NextFunction } from 'express';
import { checkDatabaseConnection } from '../config/database.js';
import { HealthStatusResponse } from '@safe-exam/shared';

export const healthRouter = Router();

healthRouter.get('/health', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const dbCheck = await checkDatabaseConnection();

    const isDbHealthy = dbCheck.connected;
    const overallStatus: 'ok' | 'degraded' = isDbHealthy ? 'ok' : 'degraded';
    const statusCode = isDbHealthy ? 200 : 503;

    const responsePayload: HealthStatusResponse = {
      status: overallStatus,
      timestamp: new Date().toISOString(),
      uptime: Math.round(process.uptime() * 100) / 100,
      version: '0.1.0',
      services: {
        database: isDbHealthy ? 'connected' : 'disconnected',
      },
    };

    res.status(statusCode).json(responsePayload);
  } catch (err) {
    next(err);
  }
});
