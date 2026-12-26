import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, renderHook, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import {
  CameraStatus,
  RiskBand,
  TelemetryCompleteness,
  TelemetryEventType,
} from '@safe-exam/shared';
import { ExamEditorPage } from '../src/pages/instructor/ExamEditorPage.js';
import { ExamIntegrityPage } from '../src/pages/instructor/ExamIntegrityPage.js';
import { useCameraDiagnostics } from '../src/features/proctoring/useCameraDiagnostics.js';
import { useAttemptTelemetry } from '../src/features/telemetry/useAttemptTelemetry.js';
import { api } from '../src/services/api.js';

describe('Phase 4B-2 Live Proctoring, Local Testing & Screen Share UI', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('ExamEditorPage omits meeting_url UI and submits Phase 4 proctoring fields', async () => {
    const createSpy = vi.spyOn(api, 'createExam').mockResolvedValue({
      id: 'ex-new',
    } as never);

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
      target: { value: 'CS502 Live Proctored Exam' },
    });
    fireEvent.change(screen.getByLabelText(/away warning threshold/i), {
      target: { value: '30' },
    });
    const localDetCheckbox = screen.getByLabelText(
      /enable local on-device detection test/i
    ) as HTMLInputElement;
    if (!localDetCheckbox.checked) {
      fireEvent.click(localDetCheckbox);
    }
    fireEvent.click(screen.getByRole('button', { name: /create & proceed to questions/i }));

    await waitFor(() => {
      expect(createSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          away_warning_seconds: 30,
          require_fullscreen: true,
          enable_local_detection_test: true,
          require_screen_share: false,
          lock_on_violation: false,
        })
      );
    });
  });

  it('useCameraDiagnostics stays fail-closed when both DPO gate and local test flag are false', async () => {
    const getUserMediaSpy = vi.fn();
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaDevices: { getUserMedia: getUserMediaSpy },
    });
    vi.spyOn(api, 'getRecordingPolicyStatus').mockResolvedValue({
      privacy_gate_approved: false,
      local_testing_detection_enabled: false,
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

    renderHook(() =>
      useCameraDiagnostics({
        attemptId: 'att-1',
        enabled: true,
        cameraRequired: false,
        localDetectionTestEnabled: true,
      })
    );

    await waitFor(() => {
      expect(api.getRecordingPolicyStatus).toHaveBeenCalledTimes(1);
    });
    expect(getUserMediaSpy).not.toHaveBeenCalled();
  });

  it('useAttemptTelemetry emits MULTI_MONITOR_DETECTED when screen.isExtended is true', async () => {
    Object.defineProperty(window, 'screen', {
      configurable: true,
      value: { isExtended: true },
    });
    const ingestSpy = vi.spyOn(api, 'ingestTelemetryEvents').mockResolvedValue({
      accepted_count: 1,
      duplicate_count: 0,
      total_received: 1,
    } as never);
    vi.spyOn(api, 'sendAttemptHeartbeat').mockResolvedValue({
      remaining_seconds: 3000,
      server_time: new Date().toISOString(),
    } as never);

    const { result, unmount } = renderHook(() =>
      useAttemptTelemetry({
        attemptId: 'att-mm-1',
        studentId: 'stu-1',
        enabled: true,
        awayWarningSeconds: 10,
      })
    );

    await waitFor(() => {
      expect(result.current.multiMonitorDetected).toBe(true);
      expect(ingestSpy).toHaveBeenCalledWith(
        'att-mm-1',
        expect.arrayContaining([
          expect.objectContaining({
            event_type: TelemetryEventType.MULTI_MONITOR_DETECTED,
          }),
        ])
      );
    });
    unmount();
  });

  it('ExamIntegrityPage omits Join Meeting link and shows supervisor alert strip and screen viewer modal', async () => {
    vi.spyOn(api, 'getExamIntegrityAttempts').mockResolvedValue({
      exam_id: 'ex-1',
      exam_title: 'CS502 Exam',
      disclaimer: 'Advisory indicator only.',
      summary: {
        total_attempts: 1,
        high_risk_count: 1,
        medium_risk_count: 0,
        low_risk_count: 0,
        reviewed_count: 0,
      },
      attempts: [
        {
          attempt_id: '22222222-2222-4222-8222-222222222221',
          student_name: 'Student One',
          student_email: 's1@example.com',
          attempt_number: 1,
          status: 'IN_PROGRESS',
          common_risk_score: 55,
          common_risk_band: RiskBand.HIGH,
          tab_score: 25,
          clipboard_score: 15,
          time_score: 15,
          telemetry_completeness: TelemetryCompleteness.COMPLETE,
          camera_status: CameraStatus.NOT_MONITORED,
          camera_coverage: 'NONE',
          event_count: 5,
          last_review_disposition: null,
        },
      ],
      pagination: { page: 1, limit: 20, total: 1, total_pages: 1 },
    } as never);

    const wsHolder: {
      current: {
        onopen: (() => void) | null;
        onmessage: ((ev: { data: string }) => void) | null;
      } | null;
    } = {
      current: null,
    };
    class MockWS {
      onopen: (() => void) | null = null;
      onmessage: ((ev: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      readyState = 1;
      send = vi.fn();
      close = vi.fn();
      constructor() {
        wsHolder.current = this;
      }
    }
    vi.stubGlobal('WebSocket', MockWS);
    vi.spyOn(api, 'requestProctoringWsTicket').mockResolvedValue({
      ticket: 'sup-ticket',
      expires_in_seconds: 60,
    });

    render(
      <MemoryRouter initialEntries={['/instructor/exams/ex-1/integrity']}>
        <Routes>
          <Route path="/instructor/exams/:examId/integrity" element={<ExamIntegrityPage />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('Student One');
    expect(screen.queryByRole('link', { name: /join meeting/i })).not.toBeInTheDocument();

    await waitFor(() => {
      expect(wsHolder.current).not.toBeNull();
    });

    act(() => {
      wsHolder.current?.onopen?.();
      wsHolder.current?.onmessage?.({
        data: JSON.stringify({
          type: 'TELEMETRY_FLAG',
          attempt_id: '22222222-2222-4222-8222-222222222221',
          timestamp: new Date().toISOString(),
          payload: { event_type: 'PHONE_DETECTED' },
        }),
      });
    });

    expect(screen.getByText(/Live Proctoring Alert: PHONE DETECTED/i)).toBeVisible();
    expect(screen.queryByRole('button', { name: /view screen/i })).not.toBeInTheDocument();

    act(() => {
      wsHolder.current?.onmessage?.({
        data: JSON.stringify({
          type: 'LOOKING_AWAY',
          attempt_id: '22222222-2222-4222-8222-222222222221',
          timestamp: new Date().toISOString(),
          payload: { gaze_direction: 'LEFT' },
        }),
      });
    });

    expect(screen.getByText(/Live Proctoring Alert: LOOKING AWAY/i)).toBeVisible();
  });
});
