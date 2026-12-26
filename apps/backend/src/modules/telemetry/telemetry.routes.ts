import { Router } from 'express';
import { Role } from '@safe-exam/shared';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { createRateLimiter } from '../../middleware/rateLimiter.js';
import { telemetryController } from './telemetry.controller.js';

export const telemetryRateLimiter = createRateLimiter({
  prefix: 'telemetry',
  windowMs: 60 * 1000,
  max: 120,
  message: 'Telemetry ingestion rate limit exceeded. Please batch client events.',
});

/**
 * Router mounted under /api/v1/attempts/:id/telemetry
 */
export const telemetryRouter = Router({ mergeParams: true });

telemetryRouter.use(authenticate, requireRole(Role.STUDENT), telemetryRateLimiter);
telemetryRouter.post('/', (req, res, next) => telemetryController.ingestEvents(req, res, next));
telemetryRouter.post('/events', (req, res, next) =>
  telemetryController.ingestEvents(req, res, next)
);
telemetryRouter.post('/heartbeat', (req, res, next) =>
  telemetryController.recordHeartbeat(req, res, next)
);
