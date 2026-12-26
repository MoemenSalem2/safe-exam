import { Router } from 'express';
import { attemptController } from './attempt.controller.js';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { validateUuidParam } from '../../middleware/validateUuid.js';
import { Role } from '@safe-exam/shared';
import { telemetryRateLimiter, telemetryRouter } from '../telemetry/telemetry.routes.js';
import { telemetryController } from '../telemetry/telemetry.controller.js';
import { createRateLimiter } from '../../middleware/rateLimiter.js';

const proctorUnlockRateLimiter = createRateLimiter({
  prefix: 'proctor-unlock',
  windowMs: 60 * 1000,
  max: 5,
  message: 'Too many supervisor unlock code attempts. Please wait a minute and try again.',
});

/**
 * Router for student examination attempts (/api/v1/attempts)
 */
export const attemptRouter = Router();
attemptRouter.param('id', validateUuidParam('attempt'));
attemptRouter.param('questionId', validateUuidParam('question'));

// Subroute for behavioral telemetry (/api/v1/attempts/:id/telemetry)
attemptRouter.use('/:id/telemetry', telemetryRouter);

// All attempt routes require authentication and STUDENT role
attemptRouter.use(authenticate, requireRole(Role.STUDENT));

attemptRouter.post('/', (req, res, next) => attemptController.startAttempt(req, res, next));
attemptRouter.get('/:id', (req, res, next) => attemptController.getAttempt(req, res, next));
attemptRouter.put('/:id/answers/:questionId', (req, res, next) =>
  attemptController.autosaveAnswer(req, res, next)
);
attemptRouter.post('/:id/events', telemetryRateLimiter, (req, res, next) =>
  telemetryController.ingestEvents(req, res, next)
);
attemptRouter.post('/:id/heartbeat', telemetryRateLimiter, (req, res, next) =>
  telemetryController.recordHeartbeat(req, res, next)
);
attemptRouter.post('/:id/submit', (req, res, next) =>
  attemptController.submitAttempt(req, res, next)
);
attemptRouter.post('/:id/pause-technical', (req, res, next) =>
  attemptController.pauseAttemptForTechnicalIncident(req, res, next)
);
attemptRouter.post('/:id/resume-technical', (req, res, next) =>
  attemptController.resumeAttemptFromTechnicalIncident(req, res, next)
);
attemptRouter.get('/:id/receipt', (req, res, next) =>
  attemptController.getSubmissionReceipt(req, res, next)
);
attemptRouter.post('/:id/lock-violation', (req, res, next) =>
  attemptController.lockOnViolation(req, res, next)
);
attemptRouter.post('/:id/unlock-proctor', proctorUnlockRateLimiter, (req, res, next) =>
  attemptController.unlockWithProctorCode(req, res, next)
);

/**
 * Router for student examination listings & instructions (/api/v1/student)
 */
export const studentRouter = Router();
studentRouter.param('examId', validateUuidParam('exam'));

// All student routes require authentication and STUDENT role
studentRouter.use(authenticate, requireRole(Role.STUDENT));

studentRouter.get('/exams', (req, res, next) => attemptController.listStudentExams(req, res, next));
studentRouter.get('/exams/:examId', (req, res, next) =>
  attemptController.getStudentExamInstructions(req, res, next)
);
