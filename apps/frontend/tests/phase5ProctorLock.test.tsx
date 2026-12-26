import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  CameraCoverage,
  CameraStatus,
  ExamAttemptStatus,
  ExamStatus,
  QuestionType,
  RiskBand,
  TelemetryCompleteness,
} from '@safe-exam/shared';
import { ExamEditorPage } from '../src/pages/instructor/ExamEditorPage.js';
import { ExamDetailsPage } from '../src/pages/instructor/ExamDetailsPage.js';
import { ExamIntegrityPage } from '../src/pages/instructor/ExamIntegrityPage.js';
import { AttemptInvestigationPage } from '../src/pages/instructor/AttemptInvestigationPage.js';
import { ExamTakingPage } from '../src/pages/student/ExamTakingPage.js';
import { api, ApiClientError } from '../src/services/api.js';

function makeAttempt(overrides: Record<string, unknown> = {}) {
  return {
    id: 'att-501',
    exam_id: 'ex-501',
    exam_title: 'CS505 Systems Security Final',
    student_id: 'stu-501',
    attempt_number: 1,
    status: ExamAttemptStatus.IN_PROGRESS,
    started_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 3600_000).toISOString(),
    submitted_at: null,
    duration_minutes: 60,
    server_time: new Date().toISOString(),
    remaining_seconds: 3600,
    require_recording: false,
    require_face_detection: false,
    require_fullscreen: false,
    meeting_url: 'https://meet.google.com/should-not-render',
    lock_on_violation: false,
    questions: [
      {
        id: 'q-1',
        question_order: 1,
        question_text: 'What enforces zero-trust isolation?',
        question_type: QuestionType.SINGLE_CHOICE,
        points: 10,
        options: [
          { id: 'opt-1', option_order: 1, option_text: 'Explicit verification' },
          { id: 'opt-2', option_order: 2, option_text: 'Shared passwords' },
        ],
      },
    ],
    saved_answers: {},
    saved_text_answers: {},
    answer_versions: {},
    ...overrides,
  };
}

describe('Phase 5B Proctor Lock, Violation Modals, Cancel & Activity Report UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getRecordingPolicyStatus').mockResolvedValue({
      privacy_gate_approved: false,
      local_testing_detection_enabled: false,
      status_code: 'DISABLED_PENDING_DPO_APPROVAL',
      status_message: 'Disabled pending DPO approval.',
      min_retention_days: 14,
      system_retention_days: 30,
      max_retention_days: 90,
      audio_capture_permitted: false,
      lawful_basis_reference: null,
      dpia_reference: null,
      required_dpo_decisions: [],
    });
    vi.spyOn(api, 'ingestTelemetryEvents').mockResolvedValue({
      accepted_count: 1,
      duplicate_count: 0,
      total_received: 1,
    } as never);
    vi.spyOn(api, 'sendAttemptHeartbeat').mockResolvedValue({
      remaining_seconds: 3590,
      server_time: new Date().toISOString(),
    } as never);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('ExamEditorPage requires unlock code when enabling lock_on_violation and hides Meet URL UI', async () => {
    const createSpy = vi.spyOn(api, 'createExam').mockResolvedValue({ id: 'ex-created' } as never);

    render(
      <MemoryRouter initialEntries={['/instructor/exams/new']}>
        <Routes>
          <Route path="/instructor/exams/new" element={<ExamEditorPage />} />
          <Route path="/instructor/exams/:id/questions" element={<div>Questions</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(screen.queryByLabelText(/meeting url/i)).not.toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/examination title/i), {
      target: { value: 'CS505 Locked Exam' },
    });
    fireEvent.click(screen.getByLabelText(/lock exam on phone/i));
    fireEvent.click(screen.getByRole('button', { name: /create & proceed to questions/i }));

    await waitFor(() => {
      expect(screen.getByText(/supervisor unlock code.*required/i)).toBeInTheDocument();
    });
    expect(createSpy).not.toHaveBeenCalled();

    const codeInput = screen.getByLabelText(/^supervisor unlock code$/i);
    expect(codeInput).toHaveAttribute('type', 'password');
    fireEvent.click(screen.getByRole('button', { name: /show unlock code/i }));
    expect(codeInput).toHaveAttribute('type', 'text');

    fireEvent.change(codeInput, { target: { value: 'PROC-2026' } });
    fireEvent.click(screen.getByRole('button', { name: /create & proceed to questions/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          lock_on_violation: true,
          supervisor_unlock_code: 'PROC-2026',
        })
      );
    });
  });

  it('ExamEditorPage edit mode shows configured helper without exposing code and preserves it when blank', async () => {
    vi.spyOn(api, 'getExam').mockResolvedValue({
      id: 'ex-edit-1',
      title: 'CS505 Existing Exam',
      description: '',
      duration_minutes: 60,
      passing_score: 50,
      max_attempts: 1,
      start_window: new Date(Date.now() + 3600_000).toISOString(),
      end_window: new Date(Date.now() + 7200_000).toISOString(),
      status: ExamStatus.DRAFT,
      require_recording: false,
      require_face_detection: false,
      require_fullscreen: true,
      enable_local_detection_test: true,
      require_screen_share: false,
      lock_on_violation: true,
      has_unlock_code: true,
      away_warning_seconds: 20,
      meeting_url: 'https://meet.google.com/ignored',
    } as never);
    const updateSpy = vi.spyOn(api, 'updateExam').mockResolvedValue({ id: 'ex-edit-1' } as never);

    render(
      <MemoryRouter initialEntries={['/instructor/exams/ex-edit-1/edit']}>
        <Routes>
          <Route path="/instructor/exams/:id/edit" element={<ExamEditorPage />} />
          <Route path="/instructor/exams/:id" element={<div>Exam Details</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(
      await screen.findByText(/unlock code is already configured\. leave blank to keep current\./i)
    ).toBeInTheDocument();
    expect(screen.queryByLabelText(/meeting url/i)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /save changes/i }));
    await waitFor(() => {
      expect(updateSpy).toHaveBeenCalledTimes(1);
    });
    expect(updateSpy.mock.calls[0][1]).not.toHaveProperty('supervisor_unlock_code');
  });

  it('ExamDetailsPage omits Join Meeting link and shows lock/unlock code status badges', async () => {
    vi.spyOn(api, 'getExam').mockResolvedValue({
      id: 'ex-det-1',
      title: 'CS505 Details',
      description: 'Desc',
      status: ExamStatus.DRAFT,
      duration_minutes: 60,
      passing_score: 50,
      max_attempts: 1,
      question_count: 5,
      total_points: 50,
      assigned_students_count: 10,
      start_window: new Date().toISOString(),
      end_window: new Date(Date.now() + 3600_000).toISOString(),
      created_at: new Date().toISOString(),
      require_recording: false,
      require_face_detection: false,
      enable_local_detection_test: true,
      require_screen_share: false,
      lock_on_violation: true,
      has_unlock_code: true,
      meeting_url: 'https://meet.google.com/should-not-render',
    } as never);

    render(
      <MemoryRouter initialEntries={['/instructor/exams/ex-det-1']}>
        <Routes>
          <Route path="/instructor/exams/:id" element={<ExamDetailsPage />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('CS505 Details');
    expect(screen.queryByRole('link', { name: /join meeting/i })).not.toBeInTheDocument();
    expect(screen.getByText(/lock on violation:/i)).toBeInTheDocument();
    expect(screen.getByText('Configured')).toBeInTheDocument();
  });

  it('ExamTakingPage omits Join Meeting and shows red blocking warning modal requiring button click', async () => {
    vi.spyOn(api, 'getAttempt').mockResolvedValue(makeAttempt() as never);

    render(
      <MemoryRouter initialEntries={['/student/exams/ex-501/attempt/att-501']}>
        <Routes>
          <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('CS505 Systems Security Final');
    expect(screen.queryByRole('link', { name: /join meeting/i })).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(new Event('blur'));
    });

    const modal = await screen.findByTestId('violation-warning-modal');
    expect(modal).toBeVisible();
    expect(screen.getByRole('dialog')).toHaveClass('modal-danger');

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByTestId('violation-warning-modal')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /i understand, return to exam/i }));
    await waitFor(() => {
      expect(screen.queryByTestId('violation-warning-modal')).not.toBeInTheDocument();
    });
  });

  it('ExamTakingPage handles LOCKED_PROCTOR_REVIEW wrong code (403), valid unlock (200), and Escape block', async () => {
    vi.spyOn(api, 'getAttempt').mockResolvedValue(
      makeAttempt({
        status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
        lock_reason: 'Secondary phone detected in camera view.',
        locked_at: new Date().toISOString(),
        violation_count: 1,
        remaining_seconds_at_pause: 2400,
      }) as never
    );

    const unlockSpy = vi
      .spyOn(api, 'unlockAttemptWithCode')
      .mockRejectedValueOnce(
        new ApiClientError({
          message: 'Invalid supervisor unlock code.',
          status: 403,
          code: 'INVALID_UNLOCK_CODE',
        })
      )
      .mockResolvedValueOnce({
        attempt_id: 'att-501',
        status: ExamAttemptStatus.IN_PROGRESS,
        expires_at: new Date(Date.now() + 2400_000).toISOString(),
        remaining_seconds: 2400,
      });

    render(
      <MemoryRouter initialEntries={['/student/exams/ex-501/attempt/att-501']}>
        <Routes>
          <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByTestId('proctor-lock-modal')).toBeVisible();
    expect(screen.getByText(/secondary phone detected in camera view\./i)).toBeVisible();

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByTestId('proctor-lock-modal')).toBeVisible();

    const codeInput = screen.getByLabelText(/^supervisor unlock code$/i);
    fireEvent.change(codeInput, { target: { value: 'WRONG1' } });
    fireEvent.click(screen.getByRole('button', { name: /^unlock exam$/i }));

    expect(await screen.findByText(/invalid supervisor unlock code\./i)).toBeVisible();

    fireEvent.change(codeInput, { target: { value: 'RIGHT99' } });
    fireEvent.click(screen.getByRole('button', { name: /^unlock exam$/i }));

    await waitFor(() => {
      expect(unlockSpy).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('proctor-lock-modal')).not.toBeInTheDocument();
    });
  });

  it('ExamTakingPage unlocks immediately via live student WebSocket ATTEMPT_STATUS event', async () => {
    vi.spyOn(api, 'getAttempt').mockResolvedValue(
      makeAttempt({
        status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
        lock_reason: 'Tab leave violation',
        violation_count: 1,
        remaining_seconds_at_pause: 1800,
      }) as never
    );
    vi.spyOn(api, 'requestStudentProctoringWsTicket').mockResolvedValue({
      ticket: 'stu-lock-ticket',
      expires_in_seconds: 60,
    });

    const holder: { current: { onmessage: ((ev: { data: string }) => void) | null } | null } = {
      current: null,
    };
    class MockStudentWS {
      onmessage: ((ev: { data: string }) => void) | null = null;
      close = vi.fn();
      constructor() {
        holder.current = this;
      }
    }
    vi.stubGlobal('WebSocket', MockStudentWS);

    render(
      <MemoryRouter initialEntries={['/student/exams/ex-501/attempt/att-501']}>
        <Routes>
          <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByTestId('proctor-lock-modal')).toBeVisible();
    await waitFor(() => expect(holder.current).not.toBeNull());

    act(() => {
      holder.current?.onmessage?.({
        data: JSON.stringify({
          type: 'ATTEMPT_STATUS',
          timestamp: new Date().toISOString(),
          payload: {
            status: ExamAttemptStatus.IN_PROGRESS,
            expires_at: new Date(Date.now() + 1800_000).toISOString(),
            remaining_seconds: 1800,
          },
        }),
      });
    });

    await waitFor(() => {
      expect(screen.queryByTestId('proctor-lock-modal')).not.toBeInTheDocument();
    });
  });

  it('ExamTakingPage renders red CANCELLED_BY_PROCTOR screen with exact reason', async () => {
    vi.spyOn(api, 'getAttempt').mockResolvedValue(
      makeAttempt({
        status: ExamAttemptStatus.CANCELLED_BY_PROCTOR,
        cancellation_reason: 'Repeated mobile phone detected during exam.',
        cancelled_at: '2026-12-26T18:00:00.000Z',
      }) as never
    );

    render(
      <MemoryRouter initialEntries={['/student/exams/ex-501/attempt/att-501']}>
        <Routes>
          <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
          <Route path="/student/dashboard" element={<div>Student Dashboard</div>} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByTestId('cancelled-by-proctor-screen')).toBeVisible();
    expect(screen.getByText(/examination cancelled by supervisor/i)).toBeVisible();
    expect(screen.getByText(/repeated mobile phone detected during exam\./i)).toBeVisible();
    expect(screen.queryByRole('button', { name: /submit examination/i })).not.toBeInTheDocument();
  });

  it('ExamIntegrityPage shows LOCKED/CANCELLED badges, unlocks attempt, and cancels with reason validation', async () => {
    vi.spyOn(api, 'getExamIntegrityAttempts').mockResolvedValue({
      exam_id: 'ex-501',
      exam_title: 'CS505 Exam',
      disclaimer: 'Advisory only.',
      summary: {
        total_attempts: 2,
        high_risk_count: 1,
        medium_risk_count: 1,
        low_risk_count: 0,
        reviewed_count: 0,
      },
      attempts: [
        {
          attempt_id: 'att-locked',
          student_name: 'Alice Locked',
          student_email: 'alice@example.com',
          attempt_number: 1,
          status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
          common_risk_score: 52,
          common_risk_band: RiskBand.HIGH,
          tab_score: 25,
          clipboard_score: 12,
          time_score: 15,
          telemetry_completeness: TelemetryCompleteness.COMPLETE,
          camera_status: CameraStatus.NOT_MONITORED,
          camera_coverage: CameraCoverage.UNAVAILABLE,
          event_count: 4,
          last_review_disposition: null,
        },
        {
          attempt_id: 'att-cancelled',
          student_name: 'Bob Cancelled',
          student_email: 'bob@example.com',
          attempt_number: 1,
          status: ExamAttemptStatus.CANCELLED_BY_PROCTOR,
          common_risk_score: 30,
          common_risk_band: RiskBand.MEDIUM,
          tab_score: 15,
          clipboard_score: 5,
          time_score: 10,
          telemetry_completeness: TelemetryCompleteness.COMPLETE,
          camera_status: CameraStatus.NOT_MONITORED,
          camera_coverage: CameraCoverage.UNAVAILABLE,
          event_count: 2,
          last_review_disposition: null,
        },
      ],
      pagination: { page: 1, limit: 20, total: 2, total_pages: 1 },
    } as never);
    const unlockSpy = vi.spyOn(api, 'proctorUnlockAttempt').mockResolvedValue({
      attempt_id: 'att-locked',
      status: ExamAttemptStatus.IN_PROGRESS,
      expires_at: new Date().toISOString(),
      remaining_seconds: 1800,
    });
    const cancelSpy = vi.spyOn(api, 'cancelAttemptByProctor').mockResolvedValue({
      attempt_id: 'att-locked',
      status: ExamAttemptStatus.CANCELLED_BY_PROCTOR,
      cancellation_reason: 'Repeated tab switching after warning',
      cancelled_at: new Date().toISOString(),
    });

    render(
      <MemoryRouter initialEntries={['/instructor/exams/ex-501/integrity']}>
        <Routes>
          <Route path="/instructor/exams/:examId/integrity" element={<ExamIntegrityPage />} />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText('LOCKED')).toBeVisible();
    expect(screen.getByText('CANCELLED')).toBeVisible();

    fireEvent.click(screen.getByRole('button', { name: /unlock & resume exam/i }));
    await waitFor(() => {
      expect(unlockSpy).toHaveBeenCalledWith('att-locked');
    });

    fireEvent.click(screen.getByRole('button', { name: /cancel exam/i }));
    expect(screen.getByRole('dialog', { name: /cancel exam: alice locked/i })).toBeVisible();

    const reasonInput = screen.getByLabelText(/cancellation reason/i);
    fireEvent.change(reasonInput, { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: /confirm cancel exam/i }));
    expect(await screen.findByText(/at least 5 characters/i)).toBeVisible();
    expect(cancelSpy).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: /repeated tab switching after warning/i }));
    fireEvent.click(screen.getByRole('button', { name: /confirm cancel exam/i }));
    await waitFor(() => {
      expect(cancelSpy).toHaveBeenCalledWith('att-locked', {
        reason: 'Repeated tab switching after warning',
      });
    });
  });

  it('AttemptInvestigationPage renders Full Student Activity Report and downloads CSV', async () => {
    vi.spyOn(api, 'getAttemptInvestigation').mockResolvedValue({
      disclaimer: 'Advisory only.',
      attempt: {
        id: 'att-inv-1',
        exam_id: 'ex-501',
        exam_title: 'CS505 Exam',
        student_name: 'Clara Student',
        student_email: 'clara@example.com',
        attempt_number: 1,
        status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
        started_at: new Date().toISOString(),
      },
      risk_assessment: {
        common_risk_score: 54,
        common_risk_band: RiskBand.HIGH,
        tab_score: 25,
        clipboard_score: 14,
        time_score: 15,
        telemetry_completeness: TelemetryCompleteness.COMPLETE,
        camera_status: CameraStatus.NOT_MONITORED,
        camera_coverage: CameraCoverage.UNAVAILABLE,
        camera_score: null,
        factors: [],
        evaluation_summary: {
          heartbeat_count: 10,
          stream_gap_count: 0,
          away_interval_count: 3,
          away_duration_ms: 42000,
          micro_blur_count: 1,
          clipboard_events_count: 2,
          copy_blur_correlated_count: 1,
        },
      },
      events: [],
      reviews: [],
      technical_incidents: [],
    } as never);
    vi.spyOn(api, 'getAttemptActivityReport').mockResolvedValue({
      attempt_id: 'att-inv-1',
      exam_id: 'ex-501',
      exam_title: 'CS505 Exam',
      student_id: 'stu-1',
      student_name: 'Clara Student',
      student_email: 'clara@example.com',
      status: ExamAttemptStatus.LOCKED_PROCTOR_REVIEW,
      started_at: new Date().toISOString(),
      submitted_at: null,
      lock_reason: 'Phone detected twice',
      locked_at: new Date().toISOString(),
      cancellation_reason: null,
      cancelled_at: null,
      violation_count: 2,
      counts: {
        phone_detected: 2,
        face_absent: 1,
        multiple_faces: 0,
        tab_switches: 3,
        total_away_seconds: 42,
        fullscreen_exits: 1,
        clipboard_events: 2,
        keyboard_shortcuts: 1,
        screen_share_events: 1,
        multi_monitor_events: 0,
        away_timeout_warnings: 1,
      },
      browser_scope_note:
        'Standard browsers cannot read external tab URLs or other desktop application names.',
      timeline: [
        {
          seq_num: 1,
          event_type: 'PHONE_DETECTED',
          timestamp: new Date().toISOString(),
          duration_ms: null,
          summary: 'Secondary phone detected by on-device model.',
        },
      ],
    });
    const csvSpy = vi.spyOn(api, 'exportAttemptActivityReportCsv').mockResolvedValue(undefined);

    render(
      <MemoryRouter initialEntries={['/instructor/attempts/att-inv-1/investigation']}>
        <Routes>
          <Route
            path="/instructor/attempts/:attemptId/investigation"
            element={<AttemptInvestigationPage />}
          />
        </Routes>
      </MemoryRouter>
    );

    expect(await screen.findByText(/full student activity report \(no video\)/i)).toBeVisible();
    expect(screen.getByText(/phone detected twice/i)).toBeVisible();
    expect(screen.getByText(/cannot read external tab urls/i)).toBeVisible();
    expect(screen.getByText(/secondary phone detected by on-device model\./i)).toBeVisible();

    const csvButtons = screen.getAllByRole('button', { name: /download report \(csv\)/i });
    fireEvent.click(csvButtons[0]);
    await waitFor(() => {
      expect(csvSpy).toHaveBeenCalledWith('att-inv-1');
    });
  });
});
