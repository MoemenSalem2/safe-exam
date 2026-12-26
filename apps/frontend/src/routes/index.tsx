import { createBrowserRouter } from 'react-router-dom';
import { PublicLayout } from '../layouts/PublicLayout.js';
import { AppLayout } from '../layouts/AppLayout.js';
import { ProtectedRoute } from './ProtectedRoute.js';
import { RoleRoute } from './RoleRoute.js';
import { PublicOnlyRoute } from './PublicOnlyRoute.js';
import { LandingPage } from '../pages/public/LandingPage.js';
import { LoginPage } from '../pages/public/LoginPage.js';
import { RegisterPage } from '../pages/public/RegisterPage.js';
import { ForgotPasswordPage } from '../pages/public/ForgotPasswordPage.js';
import { ResetPasswordPage } from '../pages/public/ResetPasswordPage.js';
import { SsoCallbackPage } from '../pages/public/SsoCallbackPage.js';
import { MfaVerifyPage } from '../pages/mfa/MfaVerifyPage.js';
import { MfaEnrollPage } from '../pages/mfa/MfaEnrollPage.js';
import { DashboardPage } from '../pages/app/DashboardPage.js';
import { InstructorDashboardPage } from '../pages/instructor/InstructorDashboardPage.js';
import { ExamListPage } from '../pages/instructor/ExamListPage.js';
import { ExamEditorPage } from '../pages/instructor/ExamEditorPage.js';
import { QuestionEditorPage } from '../pages/instructor/QuestionEditorPage.js';
import { StudentAssignmentPage } from '../pages/instructor/StudentAssignmentPage.js';
import { ExamPreviewPage } from '../pages/instructor/ExamPreviewPage.js';
import { ExamDetailsPage } from '../pages/instructor/ExamDetailsPage.js';
import { StudentDashboardPage } from '../pages/student/StudentDashboardPage.js';
import { ExamInstructionsPage } from '../pages/student/ExamInstructionsPage.js';
import { ExamTakingPage } from '../pages/student/ExamTakingPage.js';
import { ExamCompletionPage } from '../pages/student/ExamCompletionPage.js';
import { StudentResultsPage } from '../pages/student/StudentResultsPage.js';
import { StudentResultDetailPage } from '../pages/student/StudentResultDetailPage.js';
import { GradingDashboardPage } from '../pages/instructor/GradingDashboardPage.js';
import { ExamGradebookPage } from '../pages/instructor/ExamGradebookPage.js';
import { AttemptGradingPage } from '../pages/instructor/AttemptGradingPage.js';
import { IntegrityOverviewPage } from '../pages/instructor/IntegrityOverviewPage.js';
import { ExamIntegrityPage } from '../pages/instructor/ExamIntegrityPage.js';
import { AttemptInvestigationPage } from '../pages/instructor/AttemptInvestigationPage.js';
import { AdminDashboardPage } from '../pages/admin/AdminDashboardPage.js';
import { AdminUsersPage } from '../pages/admin/AdminUsersPage.js';
import { AdminUserDetailPage } from '../pages/admin/AdminUserDetailPage.js';
import { AdminAuditLogsPage } from '../pages/admin/AdminAuditLogsPage.js';
import { AdminAuditDetailPage } from '../pages/admin/AdminAuditDetailPage.js';
import { AdminRecordingsPage } from '../pages/admin/AdminRecordingsPage.js';
import { HealthPage } from '../pages/HealthPage.js';
import { UnauthorizedPage } from '../pages/errors/UnauthorizedPage.js';
import { UnavailablePage } from '../pages/errors/UnavailablePage.js';
import { NotFoundPage } from '../pages/errors/NotFoundPage.js';
import { RouteErrorFallback } from '../components/ErrorBoundary.js';
import { Role } from '@safe-exam/shared';

export const router = createBrowserRouter([
  // Public Layout Routes
  {
    path: '/',
    element: <PublicLayout />,
    errorElement: <RouteErrorFallback />,
    children: [
      {
        index: true,
        element: <LandingPage />,
      },
      {
        path: 'health',
        element: <HealthPage />,
      },
      {
        path: 'unauthorized',
        element: <UnauthorizedPage />,
      },
      {
        path: 'unavailable',
        element: <UnavailablePage />,
      },
      {
        path: 'auth/sso/callback',
        element: <SsoCallbackPage />,
      },
      // Public-Only Authentication Routes (redirect to /app if already logged in)
      {
        element: <PublicOnlyRoute />,
        children: [
          {
            path: 'login',
            element: <LoginPage />,
          },
          {
            path: 'register',
            element: <RegisterPage />,
          },
          {
            path: 'forgot-password',
            element: <ForgotPasswordPage />,
          },
          {
            path: 'reset-password',
            element: <ResetPasswordPage />,
          },
          {
            path: 'mfa/verify',
            element: <MfaVerifyPage />,
          },
        ],
      },
      // 404 Catch-All within Public Layout
      {
        path: '*',
        element: <NotFoundPage />,
      },
    ],
  },

  // Protected Application Shell Routes (requires valid authenticated session)
  {
    element: <ProtectedRoute />,
    errorElement: <RouteErrorFallback />,
    children: [
      {
        element: <AppLayout />,
        children: [
          {
            path: 'app',
            element: <DashboardPage />,
          },
          {
            path: 'mfa/enroll',
            element: <MfaEnrollPage />,
          },
          // Student Specific Protected Examination Routes
          {
            element: <RoleRoute allowedRoles={[Role.STUDENT]} />,
            children: [
              {
                path: 'student/dashboard',
                element: <StudentDashboardPage />,
              },
              {
                path: 'student/exams/:examId/instructions',
                element: <ExamInstructionsPage />,
              },
              {
                path: 'student/exams/:examId/attempt/:attemptId',
                element: <ExamTakingPage />,
              },
              {
                path: 'student/exams/:examId/attempt/:attemptId/completion',
                element: <ExamCompletionPage />,
              },
              {
                path: 'student/results',
                element: <StudentResultsPage />,
              },
              {
                path: 'student/results/:attemptId',
                element: <StudentResultDetailPage />,
              },
            ],
          },
          // Instructor & Administrator Specific Protected Routes
          {
            element: <RoleRoute allowedRoles={[Role.INSTRUCTOR, Role.ADMINISTRATOR]} />,
            children: [
              {
                path: 'instructor/dashboard',
                element: <InstructorDashboardPage />,
              },
              {
                path: 'instructor/grading',
                element: <GradingDashboardPage />,
              },
              {
                path: 'instructor/grading/exams/:examId',
                element: <ExamGradebookPage />,
              },
              {
                path: 'instructor/grading/attempts/:attemptId',
                element: <AttemptGradingPage />,
              },
              {
                path: 'instructor/integrity',
                element: <IntegrityOverviewPage />,
              },
              {
                path: 'instructor/exams/:examId/integrity',
                element: <ExamIntegrityPage />,
              },
              {
                path: 'instructor/attempts/:attemptId/investigation',
                element: <AttemptInvestigationPage />,
              },
              {
                path: 'instructor/exams',
                element: <ExamListPage />,
              },
              {
                path: 'instructor/exams/new',
                element: <ExamEditorPage />,
              },
              {
                path: 'instructor/exams/:id',
                element: <ExamDetailsPage />,
              },
              {
                path: 'instructor/exams/:id/edit',
                element: <ExamEditorPage />,
              },
              {
                path: 'instructor/exams/:id/questions',
                element: <QuestionEditorPage />,
              },
              {
                path: 'instructor/exams/:id/assignments',
                element: <StudentAssignmentPage />,
              },
              {
                path: 'instructor/exams/:id/preview',
                element: <ExamPreviewPage />,
              },
            ],
          },
          // Administrator Specific Protected Routes
          {
            element: <RoleRoute allowedRoles={[Role.ADMINISTRATOR]} />,
            children: [
              {
                path: 'admin/dashboard',
                element: <AdminDashboardPage />,
              },
              {
                path: 'admin/users',
                element: <AdminUsersPage />,
              },
              {
                path: 'admin/users/:userId',
                element: <AdminUserDetailPage />,
              },
              {
                path: 'admin/audit-logs',
                element: <AdminAuditLogsPage />,
              },
              {
                path: 'admin/audit-logs/:auditId',
                element: <AdminAuditDetailPage />,
              },
              {
                path: 'admin/recordings',
                element: <AdminRecordingsPage />,
              },
            ],
          },
        ],
      },
    ],
  },
]);
