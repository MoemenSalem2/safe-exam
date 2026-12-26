import crypto from 'node:crypto';
import type { Request, Response, NextFunction } from 'express';
import { Router } from 'express';
import client from 'prom-client';
import { Role } from '@safe-exam/shared';
import { checkDatabaseConnection, pool } from '../../config/database.js';
import { env } from '../../config/env.js';
import { getRedisClient } from '../../config/redis.js';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { AppError } from '../../middleware/errorHandler.js';

const registry = new client.Registry();
client.collectDefaultMetrics({ register: registry, prefix: 'safeexam_' });

const httpRequestsTotal = new client.Counter({
  name: 'safeexam_http_requests_total',
  help: 'Total HTTP requests processed by SafeExam backend',
  labelNames: ['method', 'route', 'status_code'] as const,
  registers: [registry],
});

const httpRequestDurationSeconds = new client.Histogram({
  name: 'safeexam_http_request_duration_seconds',
  help: 'HTTP request latency distribution in seconds',
  labelNames: ['method', 'route', 'status_code'] as const,
  buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5],
  registers: [registry],
});

const serviceUpGauge = new client.Gauge({
  name: 'safeexam_service_up',
  help: 'Dependency availability (1=up, 0=down)',
  labelNames: ['service'] as const,
  registers: [registry],
});

const activeAttemptsGauge = new client.Gauge({
  name: 'safeexam_active_attempts',
  help: 'Number of currently active or paused examination attempts',
  registers: [registry],
});

const UUID_REGEX = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const NUMERIC_SEG_REGEX = /\/\d+(?=\/|$)/g;

export function normalizeMetricRoute(rawUrl: string): string {
  const pathOnly = rawUrl.split('?')[0] || '/';
  return pathOnly.replace(UUID_REGEX, ':id').replace(NUMERIC_SEG_REGEX, '/:n').slice(0, 120);
}

export function metricsMiddleware(req: Request, res: Response, next: NextFunction): void {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    const durationSec = Number(process.hrtime.bigint() - start) / 1e9;
    const route = normalizeMetricRoute(req.originalUrl || req.path || '/');
    const labels = {
      method: req.method,
      route,
      status_code: String(res.statusCode),
    };
    httpRequestsTotal.inc(labels);
    httpRequestDurationSeconds.observe(labels, durationSec);
  });
  next();
}

async function refreshDynamicGauges(): Promise<void> {
  const dbStatus = await checkDatabaseConnection();
  serviceUpGauge.set({ service: 'database' }, dbStatus.connected ? 1 : 0);

  let redisUp = 0;
  try {
    const redis = await getRedisClient();
    const pong = await redis.ping();
    redisUp = pong === 'PONG' ? 1 : 0;
  } catch {
    redisUp = 0;
  }
  serviceUpGauge.set({ service: 'redis' }, redisUp);

  if (dbStatus.connected) {
    try {
      const res = await pool.query<{ count: string }>(
        `SELECT COUNT(*)::text AS count FROM exam_attempts WHERE status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT');`
      );
      activeAttemptsGauge.set(parseInt(res.rows[0]?.count || '0', 10));
    } catch {
      activeAttemptsGauge.set(0);
    }
  }
}

function timingSafeTokenMatches(provided: string, expected: string): boolean {
  const a = Buffer.from(provided, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(a, b);
}

function authorizeMetrics(req: Request, res: Response, next: NextFunction): void {
  const configuredToken = (process.env.METRICS_TOKEN ?? env.METRICS_TOKEN).trim();
  const authHeader = req.headers.authorization;

  if (configuredToken && authHeader?.startsWith('Bearer ')) {
    const presented = authHeader.slice(7).trim();
    if (presented && timingSafeTokenMatches(presented, configuredToken)) {
      return next();
    }
  }

  authenticate(req, res, err => {
    if (err) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Valid metrics token or admin JWT required.'));
    }
    return requireRole(Role.ADMINISTRATOR)(req, res, next);
  });
}

export const metricsRouter = Router();

metricsRouter.get(
  '/metrics',
  authorizeMetrics,
  async (_req: Request, res: Response, next: NextFunction) => {
    try {
      await refreshDynamicGauges();
      res.setHeader('Content-Type', registry.contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.status(200).send(await registry.metrics());
    } catch (err) {
      next(err);
    }
  }
);
