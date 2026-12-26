import express, { Express, Request, Response, NextFunction } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { env } from './config/env.js';
import { requestLogger } from './middleware/requestLogger.js';
import { errorHandler, AppError } from './middleware/errorHandler.js';
import { healthRouter } from './routes/health.routes.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { examRouter } from './modules/exam/exam.routes.js';
import { attemptRouter, studentRouter } from './modules/attempt/attempt.routes.js';
import { gradingRouter, studentResultsRouter } from './modules/grading/grading.routes.js';
import { riskRouter } from './modules/risk/risk.routes.js';
import { mediaRouter } from './modules/media/media.routes.js';
import { securityRouter } from './modules/security/security.routes.js';
import { metricsMiddleware, metricsRouter } from './modules/metrics/metrics.service.js';
import { proctoringRouter } from './modules/proctoring/proctoring.ws.js';

export function createApp(options?: { extraRouter?: express.Router }): Express {
  const app = express();

  // Trusted Proxy Configuration
  if (env.TRUSTED_PROXY_IPS && env.TRUSTED_PROXY_IPS.trim() !== '') {
    const trustedProxies = env.TRUSTED_PROXY_IPS.split(',')
      .map(p => p.trim())
      .filter(Boolean);
    app.set('trust proxy', trustedProxies);
  } else {
    app.set('trust proxy', false);
  }

  // Security headers
  app.use(
    helmet({
      contentSecurityPolicy: env.NODE_ENV === 'production',
      crossOriginEmbedderPolicy: false,
    })
  );

  // Cross-Origin Resource Sharing & Strict Origin Protection
  const allowedOrigins = env.CORS_ORIGIN.split(',')
    .map(o => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: (origin, callback) => {
        // Allow requests with no Origin header (e.g. non-browser clients, mobile apps, curl)
        if (!origin) {
          return callback(null, true);
        }
        if (allowedOrigins.includes(origin)) {
          return callback(null, true);
        }
        // Explicitly reject untrusted browser origins with 403 Forbidden
        return callback(
          new AppError(403, 'CORS_FORBIDDEN', `Origin '${origin}' not permitted by CORS policy`)
        );
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'Range',
        'X-Requested-With',
        'X-Client-Checksum',
        'X-Playback-Token',
      ],
      exposedHeaders: ['Content-Range', 'Accept-Ranges', 'ETag'],
    })
  );

  app.use(cookieParser());

  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ extended: true, limit: '10mb' }));

  if (env.NODE_ENV !== 'test') {
    app.use(requestLogger);
  }
  app.use(metricsMiddleware);

  const apiV1 = express.Router();
  apiV1.use(healthRouter);
  apiV1.use(metricsRouter);
  apiV1.use('/proctoring', proctoringRouter);
  apiV1.use('/auth', authRouter);
  apiV1.use('/exams', examRouter);
  apiV1.use('/student', studentRouter);
  apiV1.use('/student/results', studentResultsRouter);
  apiV1.use('/attempts', attemptRouter);
  apiV1.use('/grading', gradingRouter);
  apiV1.use('/instructor', riskRouter);
  apiV1.use('/risk-assessments', riskRouter);
  apiV1.use('/recordings', mediaRouter);
  apiV1.use('/admin/recordings', mediaRouter);
  apiV1.use('/admin/security', securityRouter);
  apiV1.use('/admin', securityRouter);

  if (options?.extraRouter) {
    apiV1.use(options.extraRouter);
  }

  app.use('/api/v1', apiV1);

  app.use((req: Request, _res: Response, next: NextFunction) => {
    next(
      new AppError(
        404,
        'ROUTE_NOT_FOUND',
        `Cannot ${req.method} ${req.originalUrl}. Route not found.`
      )
    );
  });

  app.use(errorHandler);

  return app;
}
