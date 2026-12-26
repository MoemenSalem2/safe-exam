import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ExamAttemptStatus, QuestionType, TelemetryEventType } from '@safe-exam/shared';
import { ExamTakingPage } from '../src/pages/student/ExamTakingPage.js';
import { api } from '../src/services/api.js';

describe('Exam copy blocking & single-item right-click Refresh menu', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(api, 'getRecordingPolicyStatus').mockResolvedValue({
      privacy_gate_approved: false,
      local_testing_detection_enabled: false,
      system_retention_days: 90,
      min_retention_days: 30,
      max_retention_days: 180,
      lawful_basis_reference: null,
      dpia_reference: null,
      audio_capture_permitted: false,
      updated_at: new Date().toISOString(),
    });
    vi.spyOn(api, 'sendAttemptHeartbeat').mockResolvedValue({
      remaining_seconds: 1800,
    } as never);
    vi.spyOn(api, 'getAttempt').mockResolvedValue({
      id: 'att-copy-1',
      exam_id: 'ex-copy-1',
      student_id: 'stu-1',
      exam_title: 'Copy Guard Test Exam',
      attempt_number: 1,
      status: ExamAttemptStatus.IN_PROGRESS,
      started_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      remaining_seconds: 1800,
      require_recording: false,
      require_face_detection: false,
      require_fullscreen: false,
      lock_on_violation: false,
      questions: [
        {
          id: 'q-1',
          question_order: 1,
          question_text: 'Protected exam question stem',
          question_type: QuestionType.WRITTEN_RESPONSE,
          points: 10,
          max_answer_length: 2000,
          options: [],
        },
      ],
      saved_answers: {},
      saved_text_answers: {},
      answer_versions: {},
    } as never);
  });

  it('replaces right-click menu with only Refresh Page and blocks copy/Ctrl+C with red warning & immediate report', async () => {
    const ingestSpy = vi.spyOn(api, 'ingestTelemetryEvents').mockResolvedValue({
      attempt_id: 'att-copy-1',
      accepted: 1,
      deduplicated: 0,
      server_received_at: new Date().toISOString(),
    });

    render(
      <MemoryRouter initialEntries={['/student/exams/ex-copy-1/attempt/att-copy-1']}>
        <Routes>
          <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
        </Routes>
      </MemoryRouter>
    );

    await screen.findByText('Protected exam question stem');

    // Right-click opens custom menu with ONLY "Refresh Page"
    const ctxEvent = new MouseEvent('contextmenu', {
      bubbles: true,
      cancelable: true,
      clientX: 120,
      clientY: 140,
    });
    document.dispatchEvent(ctxEvent);
    expect(ctxEvent.defaultPrevented).toBe(true);
    const items = await screen.findAllByRole('menuitem');
    expect(items).toHaveLength(1);
    expect(items[0]).toHaveTextContent('Refresh Page');

    // Escape closes the custom menu
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => {
      expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    });

    // Copy event is prevented, opens RED warning modal, and flushes CLIPBOARD_COPY immediately
    const copyEvent = new Event('copy', { bubbles: true, cancelable: true });
    document.dispatchEvent(copyEvent);
    expect(copyEvent.defaultPrevented).toBe(true);

    expect(await screen.findByTestId('violation-warning-modal')).toBeVisible();
    expect(screen.getByText(/copy blocked/i)).toBeVisible();
    await waitFor(() => {
      expect(ingestSpy).toHaveBeenCalledWith(
        'att-copy-1',
        expect.arrayContaining([
          expect.objectContaining({
            event_type: TelemetryEventType.CLIPBOARD_COPY,
            metadata: expect.objectContaining({ blocked: true }),
          }),
        ])
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /i understand, return to exam/i }));
    await waitFor(() => {
      expect(screen.queryByTestId('violation-warning-modal')).not.toBeInTheDocument();
    });

    // Ctrl+C is blocked, opens RED warning modal, and flushes KEYBOARD_SHORTCUT immediately
    const keyEvent = new KeyboardEvent('keydown', {
      key: 'c',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    document.dispatchEvent(keyEvent);
    expect(keyEvent.defaultPrevented).toBe(true);
    expect(await screen.findByText(/blocked shortcut: ctrl\+c/i)).toBeVisible();
    await waitFor(() => {
      expect(ingestSpy).toHaveBeenCalledWith(
        'att-copy-1',
        expect.arrayContaining([
          expect.objectContaining({
            event_type: TelemetryEventType.KEYBOARD_SHORTCUT,
            metadata: expect.objectContaining({ shortcut: 'Ctrl+C', blocked: true }),
          }),
        ])
      );
    });
  });
});
