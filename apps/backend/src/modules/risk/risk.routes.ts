import { Router } from 'express';
import { Role } from '@safe-exam/shared';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { riskController } from './risk.controller.js';

/**
 * Instructor Integrity & Behavioral Risk Assessment Router
 * Mounted under /api/v1/instructor and /api/v1/risk-assessments
 */
export const riskRouter = Router();

riskRouter.use(authenticate, requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR));

riskRouter.get('/integrity/exams', (req, res, next) => riskController.listOverview(req, res, next));
riskRouter.get('/exams/:id/attempts', (req, res, next) =>
  riskController.listExamAttempts(req, res, next)
);
riskRouter.get('/attempts/:id/investigation', (req, res, next) =>
  riskController.getInvestigation(req, res, next)
);
riskRouter.post('/attempts/:id/integrity-review', (req, res, next) =>
  riskController.recordReview(req, res, next)
);
riskRouter.post('/attempts/:id/technical-incidents/:incidentId/resolve', (req, res, next) =>
  riskController.resolveTechnicalIncident(req, res, next)
);
riskRouter.post('/attempts/:id/proctor-unlock', (req, res, next) =>
  riskController.proctorUnlock(req, res, next)
);
riskRouter.post('/attempts/:id/cancel', (req, res, next) =>
  riskController.cancelAttempt(req, res, next)
);
riskRouter.get('/attempts/:id/activity-report', (req, res, next) =>
  riskController.getActivityReport(req, res, next)
);
riskRouter.get('/attempts/:id/activity-report.csv', (req, res, next) =>
  riskController.exportActivityReportCsv(req, res, next)
);
