import express, { Express, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import { env } from './config/env.js';
import { requestLogger } from './middleware/requestLogger.js';
import { errorHandler, AppError } from './middleware/errorHandler.js';
import { healthRouter } from './routes/health.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { examRouter } from './modules/exam/exam.routes.js';
import { telemetryRouter } from './modules/telemetry/telemetry.routes.js';
import { riskRouter } from './modules/risk/risk.routes.js';
import { mediaRouter } from './modules/media/media.routes.js';
import { securityRouter } from './modules/security/security.routes.js';

export function createApp(): Express {
  const app = express();

  // Security headers
  app.use(
    helmet({
      contentSecurityPolicy: env.NODE_ENV === 'production',
      crossOriginEmbedderPolicy: false,
    })
  );

  // Cross-Origin Resource Sharing
  app.use(
    cors({
      origin: env.CORS_ORIGIN,
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Authorization', 'Range', 'X-Requested-With'],
      exposedHeaders: ['Content-Range', 'Accept-Ranges', 'ETag'],
    })
  );

  // Body Parsing
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  // Request Logging
  if (env.NODE_ENV !== 'test') {
    app.use(requestLogger);
  }

  // Base API v1 Routes
  const apiV1 = express.Router();
  apiV1.use(healthRouter);
  apiV1.use('/auth', authRouter);
  apiV1.use('/exams', examRouter);
  apiV1.use('/attempts', telemetryRouter);
  apiV1.use('/risk-assessments', riskRouter);
  apiV1.use('/recordings', mediaRouter);
  apiV1.use('/admin/security', securityRouter);

  app.use('/api/v1', apiV1);

  // 404 Route Catch-All
  app.use((req: Request, _res: Response, next: NextFunction) => {
    next(
      new AppError(
        404,
        'ROUTE_NOT_FOUND',
        `Cannot ${req.method} ${req.originalUrl}. Route not found.`
      )
    );
  });

  // Centralized Error Handling
  app.use(errorHandler);

  return app;
}
