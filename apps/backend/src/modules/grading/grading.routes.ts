import { Router } from 'express';
import { Role } from '@safe-exam/shared';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { validateUuidParam } from '../../middleware/validateUuid.js';
import { gradingController } from './grading.controller.js';

/**
 * Instructor/Admin Grading and Publication Router (/api/v1/grading)
 */
export const gradingRouter = Router();

gradingRouter.param('examId', validateUuidParam('exam'));
gradingRouter.param('attemptId', validateUuidParam('attempt'));
gradingRouter.param('questionId', validateUuidParam('question'));

gradingRouter.use(authenticate, requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR));

gradingRouter.get('/dashboard', gradingController.getDashboard);
gradingRouter.get('/exams/:examId/gradebook', gradingController.getExamGradebook);
gradingRouter.get('/exams/:examId/gradebook/export.csv', gradingController.exportGradebookCsv);
gradingRouter.get('/exams/:examId/publish-summary', gradingController.getPublicationSummary);
gradingRouter.post('/exams/:examId/publish', gradingController.publishExamResults);

gradingRouter.get('/attempts/:attemptId', gradingController.getAttemptDetail);
gradingRouter.post(
  '/attempts/:attemptId/recalculate',
  gradingController.recalculateObjectiveGrades
);
gradingRouter.put(
  '/attempts/:attemptId/questions/:questionId/draft',
  gradingController.saveManualGradeDraft
);
gradingRouter.post(
  '/attempts/:attemptId/questions/:questionId/finalize',
  gradingController.finalizeManualGrade
);
gradingRouter.post(
  '/attempts/:attemptId/questions/:questionId/reopen',
  gradingController.reopenManualGrade
);
gradingRouter.post(
  '/attempts/:attemptId/questions/:questionId/correct',
  gradingController.correctPublishedGrade
);

/**
 * Student Published Results Router (/api/v1/student/results)
 */
export const studentResultsRouter = Router();

studentResultsRouter.param('attemptId', validateUuidParam('attempt'));

studentResultsRouter.use(authenticate, requireRole(Role.STUDENT));

studentResultsRouter.get('/', gradingController.listStudentResults);
studentResultsRouter.get('/:attemptId', gradingController.getStudentResultDetail);
