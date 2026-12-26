import { Router, Request, Response, NextFunction } from 'express';
import { checkDatabaseConnection } from '../config/database.js';
import { getRedisClient } from '../config/redis.js';
import { HealthStatusResponse } from '@safe-exam/shared';

export const healthRouter = Router();

async function checkRedisConnection(): Promise<boolean> {
  let timeoutHandle: ReturnType<typeof setTimeout> | undefined;
  try {
    const client = await getRedisClient();
    const result = await Promise.race([
      client.ping(),
      new Promise<string>((_, reject) => {
        timeoutHandle = setTimeout(() => reject(new Error('Redis ping timeout')), 1500);
        timeoutHandle.unref?.();
      }),
    ]);
    return result === 'PONG';
  } catch {
    return false;
  } finally {
    if (timeoutHandle) {
      clearTimeout(timeoutHandle);
    }
  }
}

healthRouter.get('/health', async (_req: Request, res: Response, next: NextFunction) => {
  try {
    const [dbCheck, isRedisHealthy] = await Promise.all([
      checkDatabaseConnection(),
      checkRedisConnection(),
    ]);

    const isDbHealthy = dbCheck.connected;
    const isAllHealthy = isDbHealthy && isRedisHealthy;
    const overallStatus: 'ok' | 'degraded' = isAllHealthy ? 'ok' : 'degraded';
    const statusCode = isAllHealthy ? 200 : 503;

    const responsePayload: HealthStatusResponse = {
      status: overallStatus,
      timestamp: new Date().toISOString(),
      uptime: Math.round(process.uptime() * 100) / 100,
      version: '0.1.0',
      services: {
        database: isDbHealthy ? 'connected' : 'disconnected',
        redis: isRedisHealthy ? 'connected' : 'disconnected',
      },
    };

    res.status(statusCode).json(responsePayload);
  } catch (err) {
    next(err);
  }
});
