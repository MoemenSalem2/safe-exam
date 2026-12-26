import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, act, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ExamAttemptStatus, QuestionType, Role } from '@safe-exam/shared';
import { ErrorBoundary } from '../src/components/ErrorBoundary.js';
import { Input } from '../src/components/common/Input.js';
import { Modal } from '../src/components/common/Modal.js';
import { LoginPage } from '../src/pages/public/LoginPage.js';
import { ExamEditorPage } from '../src/pages/instructor/ExamEditorPage.js';
import { ExamTakingPage } from '../src/pages/student/ExamTakingPage.js';
import { AuthProvider } from '../src/features/auth/AuthProvider.js';
import { useAuth } from '../src/features/auth/useAuth.js';
import * as apiModule from '../src/services/api.js';
import * as apiClientModule from '../src/lib/apiClient.js';

describe('Phase 2 Frontend Regression Tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('Input generates unique IDs when two inputs share the same label', () => {
    render(
      <div>
        <Input label="Passcode" type="password" />
        <Input label="Passcode" type="password" />
      </div>
    );
    const inputs = screen.getAllByLabelText('Passcode');
    expect(inputs).toHaveLength(2);
    expect(inputs[0].id).not.toBe('');
    expect(inputs[0].id).not.toBe(inputs[1].id);
  });

  it('Modal hides close button and ignores Escape when non-dismissible', () => {
    const onClose = vi.fn();
    render(
      <Modal
        isOpen={true}
        onClose={onClose}
        title="Locked Check"
        dismissible={false}
        hideCloseButton={true}
      >
        <p>Required check</p>
      </Modal>
    );
    expect(screen.queryByRole('button', { name: /Close Locked Check/i })).not.toBeInTheDocument();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ErrorBoundary renders styled SafeExam fallback view with reload action', () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const Bomb = () => {
      throw new Error('Synthetic render boom');
    };
    render(
      <ErrorBoundary>
        <Bomb />
      </ErrorBoundary>
    );
    expect(screen.getByRole('heading', { name: 'Application Error Encountered' })).toBeVisible();
    expect(screen.getByText('Synthetic render boom')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Reload Page' })).toHaveClass('btn-primary');
    consoleSpy.mockRestore();
  });

  it('LoginPage Show/Hide password toggle is keyboard focusable (no tabIndex=-1)', () => {
    render(
      <MemoryRouter initialEntries={['/login']}>
        <AuthProvider>
          <LoginPage />
        </AuthProvider>
      </MemoryRouter>
    );
    const toggle = screen.getByRole('button', { name: 'Show password' });
    expect(toggle).not.toHaveAttribute('tabindex', '-1');
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
  });

  it('ExamEditorPage renders real arrow character instead of literal HTML entity &rarr;', () => {
    render(
      <MemoryRouter initialEntries={['/instructor/exams/new']}>
        <Routes>
          <Route path="/instructor/exams/new" element={<ExamEditorPage />} />
        </Routes>
      </MemoryRouter>
    );
    const submitBtn = screen.getByRole('button', { name: /Create & Proceed to Questions/i });
    expect(submitBtn.textContent).not.toContain('&rarr;');
    expect(submitBtn.textContent).toContain('→');
  });

  it('ExamTakingPage aligns written maxLength and counter fallback and hides close button on pause modal', async () => {
    vi.spyOn(apiModule.api, 'getRecordingPolicyStatus').mockResolvedValue({
      privacy_gate_approved: false,
      status_code: 'DISABLED_PENDING_DPO_APPROVAL',
      status_message: 'Disabled pending DPO approval.',
      min_retention_days: 14,
      system_retention_days: 30,
      max_retention_days: 90,
      audio_capture_permitted: true,
      lawful_basis_reference: null,
      dpia_reference: null,
      required_dpo_decisions: [],
    });
    vi.spyOn(apiModule.api, 'getAttempt').mockResolvedValue({
      id: 'att-1',
      exam_id: 'ex-1',
      student_id: 'stu-1',
      exam_title: 'Midterm',
      attempt_number: 1,
      status: ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT,
      started_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      remaining_seconds: 3600,
      remaining_seconds_at_pause: 3600,
      saved_answers: {},
      saved_text_answers: {},
      answer_versions: {},
      require_recording: true,
      require_face_detection: true,
      require_fullscreen: false,
      questions: [
        {
          id: 'q-written',
          question_order: 1,
          question_type: QuestionType.WRITTEN_RESPONSE,
          question_text: 'Explain Raft leader election.',
          points: 10,
          options: [],
          max_answer_length: null,
        },
      ],
    } as never);

    render(
      <MemoryRouter initialEntries={['/student/exams/ex-1/attempt/att-1']}>
        <Routes>
          <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
        </Routes>
      </MemoryRouter>
    );

    const textarea = await screen.findByLabelText('Written response answer');
    expect(textarea).toHaveAttribute('maxLength', '4000');
    expect(screen.getByText('0 / 4000 characters')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /Close Examination Paused/i })
    ).not.toBeInTheDocument();
  });

  it('AuthProvider keeps an active authenticated session mounted on transient outage', async () => {
    let outageListener: (() => void) | undefined;
    vi.spyOn(apiClientModule, 'onSessionUnavailable').mockImplementation(cb => {
      outageListener = cb;
      return () => {};
    });
    vi.spyOn(apiClientModule, 'onSessionInvalidated').mockImplementation(() => () => {});

    const Probe = () => {
      const { status, setSession } = useAuth();
      return (
        <div>
          <span data-testid="auth-status">{status}</span>
          <button
            type="button"
            onClick={() =>
              setSession('token-123', {
                id: 'u1',
                email: 'stu@example.com',
                first_name: 'Student',
                last_name: 'User',
                roles: [Role.STUDENT],
                is_active: true,
                mfa_enabled: false,
                recording_exempt: false,
                created_at: new Date().toISOString(),
              })
            }
          >
            Login
          </button>
        </div>
      );
    };

    window.history.pushState({}, '', '/login');
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() =>
      expect(screen.getByTestId('auth-status')).toHaveTextContent('unauthenticated')
    );
    act(() => {
      screen.getByRole('button', { name: 'Login' }).click();
    });
    expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');

    act(() => {
      outageListener?.();
    });
    expect(screen.getByTestId('auth-status')).toHaveTextContent('authenticated');
  });
});
