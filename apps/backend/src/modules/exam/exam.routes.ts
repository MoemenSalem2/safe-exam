import { Router } from 'express';
import { examController } from './exam.controller.js';
import { gradingController } from '../grading/grading.controller.js';
import { authenticate, requireRole } from '../../middleware/auth.middleware.js';
import { validateUuidParam } from '../../middleware/validateUuid.js';
import { Role } from '@safe-exam/shared';

export const examRouter = Router();

examRouter.param('id', validateUuidParam('exam'));
examRouter.param('qid', validateUuidParam('question'));
examRouter.param('studentId', validateUuidParam('student'));

// All exam management endpoints require a valid authenticated session
// and at least INSTRUCTOR or ADMINISTRATOR privileges.
examRouter.use(authenticate);
examRouter.use(requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR));

// Dashboard metrics
examRouter.get('/dashboard', examController.getDashboardStats);

// Eligible students search & catalog
examRouter.get('/students', examController.listEligibleStudents);

// Question bank search across instructor's examinations
examRouter.get('/questions/bank', examController.getQuestionBank);

// Examination collection routes
examRouter.get('/', examController.listExams);
examRouter.post('/', examController.createExam);

// Single examination item routes
examRouter.get('/:id', examController.getExam);
examRouter.put('/:id', examController.updateExam);
examRouter.delete('/:id', examController.deleteExam);

// Examination lifecycle transitions
examRouter.post('/:id/publish', examController.publishExam);
examRouter.post('/:id/close', examController.closeExam);

// Examination preview (does not create an exam attempt)
examRouter.get('/:id/preview', examController.getPreview);

// Question management routes within an examination
examRouter.post('/:id/questions', examController.addQuestion);
examRouter.put('/:id/questions/reorder', examController.reorderQuestions);
examRouter.post('/:id/questions/import', examController.importQuestions);
examRouter.put('/:id/questions/:qid', examController.updateQuestion);
examRouter.delete('/:id/questions/:qid', examController.deleteQuestion);

// Gradebook CSV export
examRouter.get('/:id/gradebook/export.csv', gradingController.exportGradebookCsv);

// Student assignment routes within an examination
examRouter.get('/:id/assignments', examController.getAssignments);
examRouter.post('/:id/assignments', examController.assignStudents);
examRouter.post('/:id/enrollments/import', examController.importEnrollments);
examRouter.delete('/:id/assignments/:studentId', examController.removeAssignment);
