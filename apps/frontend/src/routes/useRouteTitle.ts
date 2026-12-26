import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

const ROUTE_TITLES: Array<{ pattern: RegExp; title: string }> = [
  { pattern: /^\/$/, title: 'SafeExam | Secure University Examination Platform' },
  { pattern: /^\/login$/, title: 'Sign In | SafeExam' },
  { pattern: /^\/register$/, title: 'Create Account | SafeExam' },
  { pattern: /^\/forgot-password$/, title: 'Reset Password | SafeExam' },
  { pattern: /^\/reset-password$/, title: 'Choose New Password | SafeExam' },
  { pattern: /^\/auth\/sso\/callback$/, title: 'Completing Sign-In | SafeExam' },
  { pattern: /^\/mfa\/verify$/, title: 'Verify Identity (MFA) | SafeExam' },
  { pattern: /^\/mfa\/enroll$/, title: 'MFA Configuration | SafeExam' },
  { pattern: /^\/health$/, title: 'System Status | SafeExam' },
  { pattern: /^\/unauthorized$/, title: 'Access Denied | SafeExam' },
  { pattern: /^\/unavailable$/, title: 'Service Unavailable | SafeExam' },
  { pattern: /^\/app$/, title: 'Workspace | SafeExam' },
  { pattern: /^\/student\/dashboard$/, title: 'My Examinations | SafeExam' },
  {
    pattern: /^\/student\/exams\/[^/]+\/instructions$/,
    title: 'Examination Instructions | SafeExam',
  },
  {
    pattern: /^\/student\/exams\/[^/]+\/attempt\/[^/]+\/completion$/,
    title: 'Submission Receipt | SafeExam',
  },
  { pattern: /^\/student\/exams\/[^/]+\/attempt\/[^/]+$/, title: 'Active Examination | SafeExam' },
  { pattern: /^\/student\/results\/[^/]+$/, title: 'Result Breakdown | SafeExam' },
  { pattern: /^\/student\/results$/, title: 'My Results | SafeExam' },
  { pattern: /^\/instructor\/dashboard$/, title: 'Instructor Workspace | SafeExam' },
  { pattern: /^\/instructor\/exams\/new$/, title: 'Create Examination | SafeExam' },
  { pattern: /^\/instructor\/exams\/[^/]+\/edit$/, title: 'Edit Examination | SafeExam' },
  { pattern: /^\/instructor\/exams\/[^/]+\/questions$/, title: 'Question Editor | SafeExam' },
  { pattern: /^\/instructor\/exams\/[^/]+\/assignments$/, title: 'Student Assignments | SafeExam' },
  { pattern: /^\/instructor\/exams\/[^/]+\/preview$/, title: 'Examination Preview | SafeExam' },
  { pattern: /^\/instructor\/exams\/[^/]+\/integrity$/, title: 'Examination Integrity | SafeExam' },
  { pattern: /^\/instructor\/exams\/[^/]+$/, title: 'Examination Details | SafeExam' },
  { pattern: /^\/instructor\/exams$/, title: 'Exam Management | SafeExam' },
  { pattern: /^\/instructor\/grading\/exams\/[^/]+$/, title: 'Exam Gradebook | SafeExam' },
  { pattern: /^\/instructor\/grading\/attempts\/[^/]+$/, title: 'Grade Attempt | SafeExam' },
  { pattern: /^\/instructor\/grading$/, title: 'Grading & Results | SafeExam' },
  { pattern: /^\/instructor\/integrity$/, title: 'Integrity Review | SafeExam' },
  {
    pattern: /^\/instructor\/attempts\/[^/]+\/investigation$/,
    title: 'Attempt Investigation | SafeExam',
  },
  { pattern: /^\/admin\/dashboard$/, title: 'Administration Console | SafeExam' },
  { pattern: /^\/admin\/users\/[^/]+$/, title: 'User Details | SafeExam' },
  { pattern: /^\/admin\/users$/, title: 'User Management | SafeExam' },
  { pattern: /^\/admin\/audit-logs\/[^/]+$/, title: 'Audit Event Detail | SafeExam' },
  { pattern: /^\/admin\/audit-logs$/, title: 'Audit Integrity Logs | SafeExam' },
  { pattern: /^\/admin\/recordings$/, title: 'Recording Governance | SafeExam' },
];

export function useRouteTitle(): void {
  const { pathname } = useLocation();

  useEffect(() => {
    const match = ROUTE_TITLES.find(entry => entry.pattern.test(pathname));
    document.title = match ? match.title : 'Page Not Found | SafeExam';
  }, [pathname]);
}
