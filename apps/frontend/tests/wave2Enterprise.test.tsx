import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, renderHook, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ExamAttemptStatus, ExamStatus, GradingStatus } from '@safe-exam/shared';
import { ForgotPasswordPage } from '../src/pages/public/ForgotPasswordPage.js';
import { ResetPasswordPage } from '../src/pages/public/ResetPasswordPage.js';
import { LoginPage } from '../src/pages/public/LoginPage.js';
import { ExamGradebookPage } from '../src/pages/instructor/ExamGradebookPage.js';
import { AdminAuditLogsPage } from '../src/pages/admin/AdminAuditLogsPage.js';
import { QuestionEditorPage } from '../src/pages/instructor/QuestionEditorPage.js';
import { StudentAssignmentPage } from '../src/pages/instructor/StudentAssignmentPage.js';
import { useProctoringSocket } from '../src/features/proctoring/useProctoringSocket.js';
import { AuthProvider } from '../src/features/auth/AuthProvider.js';
import { api } from '../src/services/api.js';

describe('Wave 2 Enterprise Frontend Flows', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ForgotPasswordPage submits normalized email and renders confirmation message', async () => {
    const spy = vi
      .spyOn(api, 'forgotPassword')
      .mockResolvedValue({ message: 'If an account exists, a reset link has been sent.' });

    render(
      <MemoryRouter initialEntries={['/forgot-password']}>
        <ForgotPasswordPage />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText(/email address/i), {
      target: { value: 'Student@University.EDU' },
    });
    fireEvent.click(screen.getByRole('button', { name: /send reset link/i }));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({ email: 'student@university.edu' });
      expect(screen.getByText(/check your email/i)).toBeInTheDocument();
    });
  });

  it('ResetPasswordPage warns on missing token and resets password with valid token', async () => {
    const { unmount } = render(
      <MemoryRouter initialEntries={['/reset-password']}>
        <ResetPasswordPage />
      </MemoryRouter>
    );
    expect(screen.getByText(/invalid reset link/i)).toBeInTheDocument();
    unmount();

    const validToken = 'a'.repeat(64);
    const spy = vi
      .spyOn(api, 'resetPassword')
      .mockResolvedValue({ message: 'Password updated successfully.' });

    render(
      <MemoryRouter initialEntries={[`/reset-password?token=${validToken}`]}>
        <ResetPasswordPage />
      </MemoryRouter>
    );

    fireEvent.change(screen.getByLabelText(/^new password/i), {
      target: { value: 'StrongPass123!@#' },
    });
    fireEvent.change(screen.getByLabelText(/confirm new password/i), {
      target: { value: 'StrongPass123!@#' },
    });
    fireEvent.click(screen.getByRole('button', { name: /update password/i }));

    await waitFor(() => {
      expect(spy).toHaveBeenCalledWith({
        token: validToken,
        new_password: 'StrongPass123!@#',
      });
      expect(screen.getByText(/password updated successfully/i)).toBeInTheDocument();
    });
  });

  it('LoginPage hides SSO when disabled and displays link + safe error when enabled', async () => {
    vi.spyOn(api, 'getSsoConfig').mockResolvedValueOnce({
      enabled: false,
      provider_name: 'University SSO',
      login_url: null,
    });

    const { unmount } = render(
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.queryByRole('link', { name: /sign in with/i })).not.toBeInTheDocument();
    });
    unmount();

    vi.spyOn(api, 'getSsoConfig').mockResolvedValueOnce({
      enabled: true,
      provider_name: 'Campus IdP',
      login_url: '/api/v1/auth/sso/login',
    });

    render(
      <MemoryRouter initialEntries={['/login?sso_error=DOMAIN_NOT_ALLOWED']}>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>
    );

    await waitFor(() => {
      const ssoLink = screen.getByRole('link', { name: /sign in with campus idp/i });
      expect(ssoLink).toHaveAttribute('href', '/api/v1/auth/sso/login');
      expect(screen.getByText(/email domain is not authorized/i)).toBeInTheDocument();
    });
  });

  it('ExamGradebookPage Export CSV calls exportGradebookCsv', async () => {
    vi.spyOn(api, 'getExamGradebook').mockResolvedValue({
      exam: { id: 'ex-1', title: 'CS401 Midterm', total_points: 10, passing_score: 60 },
      summary: {
        total_submitted: 1,
        graded_count: 1,
        pending_manual_count: 0,
        average_score: 8,
        average_percentage: 80,
        pass_rate: 100,
        published_count: 0,
      },
      attempts: [
        {
          attempt_id: 'att-1',
          student_name: 'Student One',
          student_email: 's1@example.com',
          attempt_number: 1,
          attempt_status: ExamAttemptStatus.SUBMITTED,
          grading_status: GradingStatus.GRADED,
          pending_manual_questions: 0,
          auto_graded_score: 8,
          manual_graded_score: 0,
          total_score: 8,
          max_possible_score: 10,
          percentage_score: 80,
          is_passed: true,
          is_result_published: false,
        },
      ],
      page: 1,
      limit: 20,
      total: 1,
    } as never);
    const exportSpy = vi.spyOn(api, 'exportGradebookCsv').mockResolvedValue();

    render(
      <MemoryRouter initialEntries={['/instructor/grading/exams/ex-1']}>
        <Routes>
          <Route path="/instructor/grading/exams/:examId" element={<ExamGradebookPage />} />
        </Routes>
      </MemoryRouter>
    );

    const btn = await screen.findByRole('button', { name: /export csv/i });
    fireEvent.click(btn);
    await waitFor(() => {
      expect(exportSpy).toHaveBeenCalledWith('ex-1');
    });
  });

  it('AdminAuditLogsPage Export CSV calls exportAuditLogsCsv', async () => {
    vi.spyOn(api, 'verifyAdminAuditIntegrity').mockResolvedValue({
      verified_at: new Date().toISOString(),
      database_principal: 'safe_exam_app',
      is_intact: true,
      triggers_verified: [],
      privilege_checks: [],
      counts: {
        audit_logs: 0,
        attempt_grade_history: 0,
        video_playback_audits: 0,
        recording_cleanup_audits: 0,
      },
      chain_sha256_digest: 'b'.repeat(64),
    } as never);
    vi.spyOn(api, 'getAdminAuditLogs').mockResolvedValue({
      logs: [],
      pagination: { page: 1, limit: 20, total: 0, total_pages: 1 },
    } as never);
    const exportSpy = vi.spyOn(api, 'exportAuditLogsCsv').mockResolvedValue();

    render(
      <MemoryRouter initialEntries={['/admin/audit-logs']}>
        <AdminAuditLogsPage />
      </MemoryRouter>
    );

    const btn = await screen.findByRole('button', { name: /export csv/i });
    fireEvent.click(btn);
    await waitFor(() => {
      expect(exportSpy).toHaveBeenCalledTimes(1);
    });
  });

  it('QuestionEditorPage bulk import modal supports dry-run preview and commit', async () => {
    vi.spyOn(api, 'getExam').mockResolvedValue({
      id: 'ex-1',
      title: 'Draft Exam',
      status: ExamStatus.DRAFT,
      questions: [],
    } as never);
    const importSpy = vi
      .spyOn(api, 'importQuestionsBulk')
      .mockResolvedValueOnce({ total_rows: 1, imported_count: 1, skipped_count: 0, errors: [] })
      .mockResolvedValueOnce({ total_rows: 1, imported_count: 1, skipped_count: 0, errors: [] });

    render(
      <MemoryRouter initialEntries={['/instructor/exams/ex-1/questions']}>
        <Routes>
          <Route path="/instructor/exams/:id/questions" element={<QuestionEditorPage />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: /^import questions$/i }));
    fireEvent.change(screen.getByLabelText(/question payload/i), {
      target: { value: 'type,prompt,points\nTRUE_FALSE,Earth orbits Sun?,1' },
    });
    fireEvent.click(screen.getByRole('button', { name: /preview import/i }));

    await waitFor(() => {
      expect(importSpy).toHaveBeenNthCalledWith(
        1,
        'ex-1',
        { format: 'csv', content: 'type,prompt,points\nTRUE_FALSE,Earth orbits Sun?,1' },
        true
      );
      expect(screen.getByRole('button', { name: /commit import/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: /commit import/i }));
    await waitFor(() => {
      expect(importSpy).toHaveBeenNthCalledWith(
        2,
        'ex-1',
        { format: 'csv', content: 'type,prompt,points\nTRUE_FALSE,Earth orbits Sun?,1' },
        false
      );
    });
  });

  it('StudentAssignmentPage roster import modal previews and enrolls matched students', async () => {
    vi.spyOn(api, 'getExam').mockResolvedValue({
      id: 'ex-1',
      title: 'Draft Exam',
      status: ExamStatus.DRAFT,
    } as never);
    vi.spyOn(api, 'getExamAssignments').mockResolvedValue({ assignments: [] });
    vi.spyOn(api, 'getEligibleStudents').mockResolvedValue({ students: [], total: 0 });
    const rosterSpy = vi
      .spyOn(api, 'importRosterBulk')
      .mockResolvedValueOnce({ total_rows: 1, imported_count: 1, skipped_count: 0, errors: [] })
      .mockResolvedValueOnce({ total_rows: 1, imported_count: 1, skipped_count: 0, errors: [] });

    render(
      <MemoryRouter initialEntries={['/instructor/exams/ex-1/assignments']}>
        <Routes>
          <Route path="/instructor/exams/:id/assignments" element={<StudentAssignmentPage />} />
        </Routes>
      </MemoryRouter>
    );

    fireEvent.click(await screen.findByRole('button', { name: /import roster/i }));
    fireEvent.change(screen.getByLabelText(/student emails/i), {
      target: { value: 'email\ns1@university.edu' },
    });
    fireEvent.click(screen.getByRole('button', { name: /preview roster/i }));

    await waitFor(() => {
      expect(rosterSpy).toHaveBeenNthCalledWith(
        1,
        'ex-1',
        { format: 'csv', content: 'email\ns1@university.edu' },
        true
      );
      expect(screen.getByRole('button', { name: /enroll matched students/i })).toBeEnabled();
    });

    fireEvent.click(screen.getByRole('button', { name: /enroll matched students/i }));
    await waitFor(() => {
      expect(rosterSpy).toHaveBeenNthCalledWith(
        2,
        'ex-1',
        { format: 'csv', content: 'email\ns1@university.edu' },
        false
      );
    });
  });

  it('useProctoringSocket receives live WS events and falls back to polling on ticket error', async () => {
    const socketHolder: {
      current: {
        onopen: (() => void) | null;
        onmessage: ((ev: { data: string }) => void) | null;
        onclose: (() => void) | null;
        onerror: (() => void) | null;
        close: () => void;
      } | null;
    } = { current: null };

    class MockWebSocket {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      close = vi.fn();
      constructor() {
        socketHolder.current = this;
      }
    }

    vi.stubGlobal('WebSocket', MockWebSocket);
    vi.spyOn(api, 'requestProctoringWsTicket').mockResolvedValueOnce({
      ticket: 'ws-ticket-1',
      expires_in_seconds: 60,
    });

    const { result, unmount } = renderHook(() =>
      useProctoringSocket({ examId: 'ex-1', enabled: true })
    );

    await waitFor(() => {
      expect(socketHolder.current).not.toBeNull();
    });

    act(() => {
      socketHolder.current?.onopen?.();
    });
    expect(result.current.connectionState).toBe('live');

    act(() => {
      socketHolder.current?.onmessage?.({
        data: JSON.stringify({
          type: 'RISK_UPDATED',
          exam_id: '11111111-1111-4111-8111-111111111111',
          timestamp: new Date().toISOString(),
          payload: { risk_band: 'MEDIUM' },
        }),
      });
    });
    expect(result.current.events).toHaveLength(1);
    expect(result.current.events[0].type).toBe('RISK_UPDATED');
    unmount();

    // Fallback to HTTP polling when ticket fetch rejects
    vi.spyOn(api, 'requestProctoringWsTicket').mockRejectedValueOnce(new Error('offline'));
    const fallback = renderHook(() => useProctoringSocket({ examId: 'ex-2', enabled: true }));
    await waitFor(() => {
      expect(fallback.result.current.connectionState).toBe('polling');
    });
    fallback.unmount();
  });
});
