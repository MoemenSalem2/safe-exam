import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import {
  CameraCoverage,
  CameraStatus,
  ExamAttemptStatus,
  INTEGRITY_RISK_DISCLAIMER,
  IntegrityDisposition,
  RiskBand,
  RiskFactorCategory,
  TelemetryCompleteness,
  TelemetryEventType,
} from '@safe-exam/shared';
import { api } from '../src/services/api.js';
import { IntegrityOverviewPage } from '../src/pages/instructor/IntegrityOverviewPage.js';
import { ExamIntegrityPage } from '../src/pages/instructor/ExamIntegrityPage.js';
import { AttemptInvestigationPage } from '../src/pages/instructor/AttemptInvestigationPage.js';
import {
  getTelemetryStorageKey,
  purgeAllTelemetryQueues,
} from '../src/features/telemetry/useAttemptTelemetry.js';

vi.mock('../src/services/api.js', async () => {
  const actual =
    await vi.importActual<typeof import('../src/services/api.js')>('../src/services/api.js');
  return {
    ...actual,
    api: {
      ...actual.api,
      getInstructorIntegrityOverview: vi.fn(),
      getExamIntegrityAttempts: vi.fn(),
      getAttemptInvestigation: vi.fn(),
      recordIntegrityReview: vi.fn(),
    },
  };
});

describe('Phase 3.7 — Instructor Integrity Review & Telemetry Investigation UI', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders IntegrityOverviewPage with bounded exam summaries and mandatory disclaimer', async () => {
    vi.mocked(api.getInstructorIntegrityOverview).mockResolvedValue({
      disclaimer: INTEGRITY_RISK_DISCLAIMER,
      exams: [
        {
          exam_id: 'exam-1',
          exam_title: 'CS301 Distributed Systems Midterm',
          status: 'PUBLISHED',
          total_attempts: 4,
          high_risk_count: 1,
          medium_risk_count: 1,
          low_risk_count: 2,
          reviewed_count: 1,
          latest_activity_at: '2026-11-29T04:00:00.000Z',
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={['/instructor/integrity']}>
        <Routes>
          <Route path="/instructor/integrity" element={<IntegrityOverviewPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('CS301 Distributed Systems Midterm')).toBeInTheDocument();
    });

    expect(screen.getByText(INTEGRITY_RISK_DISCLAIMER)).toBeInTheDocument();
    expect(screen.getByText('Review Attempts')).toBeInTheDocument();
  });

  it('renders ExamIntegrityPage with decoupled camera badge, completeness tier, and risk filter', async () => {
    vi.mocked(api.getExamIntegrityAttempts).mockResolvedValue({
      exam_id: 'exam-1',
      exam_title: 'CS301 Distributed Systems Midterm',
      disclaimer: INTEGRITY_RISK_DISCLAIMER,
      summary: {
        total_attempts: 1,
        high_risk_count: 1,
        medium_risk_count: 0,
        low_risk_count: 0,
        reviewed_count: 0,
      },
      attempts: [
        {
          attempt_id: 'att-99',
          exam_id: 'exam-1',
          student_id: 'stu-1',
          student_email: 'alice@student.edu',
          student_name: 'Alice Turing',
          attempt_number: 1,
          status: ExamAttemptStatus.SUBMITTED,
          started_at: '2026-11-29T03:00:00.000Z',
          submitted_at: '2026-11-29T03:30:00.000Z',
          common_risk_score: 54.5,
          common_risk_band: RiskBand.HIGH,
          telemetry_completeness: TelemetryCompleteness.COMPLETE,
          camera_coverage: CameraCoverage.UNAVAILABLE,
          camera_status: CameraStatus.NOT_MONITORED,
          tab_score: 30,
          clipboard_score: 18,
          time_score: 6.5,
          event_count: 14,
          last_review_disposition: null,
          last_reviewed_at: null,
        },
      ],
      pagination: { total: 1, page: 1, limit: 20, total_pages: 1 },
    });

    render(
      <MemoryRouter initialEntries={['/instructor/exams/exam-1/integrity']}>
        <Routes>
          <Route path="/instructor/exams/:examId/integrity" element={<ExamIntegrityPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Turing')).toBeInTheDocument();
    });

    expect(screen.getByText('54.50')).toBeInTheDocument();
    expect(screen.getByText('HIGH')).toBeInTheDocument();
    expect(screen.getByText('NOT_MONITORED')).toBeInTheDocument();
    expect(screen.getByText('COMPLETE')).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Filter by Risk Band'), {
      target: { value: RiskBand.HIGH },
    });

    await waitFor(() => {
      expect(api.getExamIntegrityAttempts).toHaveBeenCalledWith('exam-1', {
        risk_tier: RiskBand.HIGH,
        search: undefined,
        page: 1,
        limit: 20,
      });
    });
  });

  it('renders AttemptInvestigationPage timeline, factor attribution & submits human audit note', async () => {
    const mockDetail = {
      attempt: {
        id: 'att-99',
        exam_id: 'exam-1',
        exam_title: 'CS301 Distributed Systems Midterm',
        student_id: 'stu-1',
        student_name: 'Alice Turing',
        student_email: 'alice@student.edu',
        attempt_number: 1,
        status: ExamAttemptStatus.SUBMITTED,
        started_at: '2026-11-29T03:00:00.000Z',
        expires_at: '2026-11-29T04:00:00.000Z',
        submitted_at: '2026-11-29T03:30:00.000Z',
        total_score: 18,
        percentage_score: 90,
      },
      disclaimer: INTEGRITY_RISK_DISCLAIMER,
      risk_assessment: {
        id: 'ra-1',
        attempt_id: 'att-99',
        common_risk_score: 54.5,
        common_risk_band: RiskBand.HIGH,
        telemetry_completeness: TelemetryCompleteness.COMPLETE,
        tab_score: 30,
        clipboard_score: 18,
        time_score: 6.5,
        camera_coverage: CameraCoverage.UNAVAILABLE,
        camera_status: CameraStatus.NOT_MONITORED,
        camera_score: null,
        camera_risk_band: null,
        reference_composite_score: null,
        evaluation_summary: {
          disclaimer: INTEGRITY_RISK_DISCLAIMER,
          away_interval_count: 3,
          away_duration_ms: 25000,
          micro_blur_count: 1,
          clipboard_events_count: 4,
          copy_blur_correlated_count: 2,
          shortcut_count: 2,
          rapid_answer_count: 1,
          stream_gap_count: 0,
          heartbeat_count: 10,
          computed_at: '2026-11-29T03:31:00.000Z',
        },
        calculated_at: '2026-11-29T03:31:00.000Z',
        factors: [
          {
            id: 'f-1',
            category: RiskFactorCategory.CLIPBOARD,
            factor_key: 'CLIPBOARD_COPY_CORRELATED',
            severity_multiplier: 1.5,
            points_added: 12,
            details: { copy_count: 2, correlated_copy_blur_count: 2 },
          },
        ],
      },
      events: [
        {
          id: 'ev-1',
          client_event_id: '00000000-0000-4000-8000-000000000001',
          seq_num: 1,
          event_type: TelemetryEventType.CLIPBOARD_COPY,
          question_id: 'q-1',
          question_order: 1,
          client_timestamp: '2026-11-29T03:05:00.000Z',
          server_received_at: '2026-11-29T03:05:01.000Z',
          duration_ms: null,
          metadata: { target_element: 'stem' },
        },
      ],
      reviews: [],
    };

    vi.mocked(api.getAttemptInvestigation).mockResolvedValue(mockDetail);
    vi.mocked(api.recordIntegrityReview).mockResolvedValue({
      id: 'rev-1',
      actor_id: 'inst-1',
      actor_name: 'Prof. Grace Hopper',
      actor_email: 'hopper@safeexam.edu',
      disposition: IntegrityDisposition.NEEDS_FOLLOWUP,
      notes: 'Requested oral verification.',
      created_at: '2026-11-29T04:00:00.000Z',
    });

    render(
      <MemoryRouter initialEntries={['/instructor/attempts/att-99/investigation']}>
        <Routes>
          <Route
            path="/instructor/attempts/:attemptId/investigation"
            element={<AttemptInvestigationPage />}
          />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/Integrity Investigation: Alice Turing/i)).toBeInTheDocument();
    });

    expect(screen.getByText('CLIPBOARD_COPY_CORRELATED')).toBeInTheDocument();
    expect(screen.getByText('CLIPBOARD_COPY')).toBeInTheDocument();
    expect(screen.getByText(INTEGRITY_RISK_DISCLAIMER)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Review Disposition'), {
      target: { value: IntegrityDisposition.NEEDS_FOLLOWUP },
    });
    fireEvent.change(screen.getByLabelText('Instructor Review Notes (Audited)'), {
      target: { value: 'Requested oral verification.' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Record Audited Review Note/i }));

    await waitFor(() => {
      expect(api.recordIntegrityReview).toHaveBeenCalledWith('att-99', {
        disposition: IntegrityDisposition.NEEDS_FOLLOWUP,
        notes: 'Requested oral verification.',
      });
    });
  });

  it('isolates local telemetry storage queues by student account and attempt ID and purges on session clear', () => {
    window.localStorage.clear();
    const keyStu1Att1 = getTelemetryStorageKey('attempt-1', 'student-1');
    const keyStu1Att2 = getTelemetryStorageKey('attempt-2', 'student-1');
    const keyStu2Att1 = getTelemetryStorageKey('attempt-1', 'student-2');

    expect(keyStu1Att1).not.toBe(keyStu1Att2);
    expect(keyStu1Att1).not.toBe(keyStu2Att1);

    window.localStorage.setItem(keyStu1Att1, JSON.stringify([{ seq_num: 1 }]));
    window.localStorage.setItem(keyStu2Att1, JSON.stringify([{ seq_num: 2 }]));
    window.localStorage.setItem('unrelated_app_preference', 'keep');

    purgeAllTelemetryQueues();

    expect(window.localStorage.getItem(keyStu1Att1)).toBeNull();
    expect(window.localStorage.getItem(keyStu2Att1)).toBeNull();
    expect(window.localStorage.getItem('unrelated_app_preference')).toBe('keep');
    window.localStorage.clear();
  });
});
