import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { AdminAuditLogsPage } from '../src/pages/admin/AdminAuditLogsPage.js';
import { AttemptInvestigationPage } from '../src/pages/instructor/AttemptInvestigationPage.js';
import { ExamGradebookPage } from '../src/pages/instructor/ExamGradebookPage.js';
import { api } from '../src/services/api.js';
import {
  CameraStatus,
  ExamAttemptStatus,
  GradingStatus,
  RiskBand,
  TelemetryCompleteness,
  TelemetryEventType,
} from '@safe-exam/shared';

describe('Wave 1 UI Polish Regression Tests', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('AdminAuditLogsPage uses singular "1 audit entry" when total is 1', async () => {
    vi.spyOn(api, 'verifyAdminAuditIntegrity').mockResolvedValue({
      verified_at: new Date().toISOString(),
      database_principal: 'safe_exam_app',
      is_intact: true,
      triggers_verified: [
        { table_name: 'audit_logs', trigger_name: 'trg_immutable', enabled: true },
      ],
      privilege_checks: [{ table_name: 'audit_logs', can_update: false, can_delete: false }],
      counts: {
        audit_logs: 1,
        attempt_grade_history: 0,
        video_playback_audits: 0,
        recording_cleanup_audits: 0,
      },
      chain_sha256_digest: 'a'.repeat(64),
    } as never);
    vi.spyOn(api, 'getAdminAuditLogs').mockResolvedValue({
      logs: [
        {
          id: 'aud-1',
          created_at: new Date().toISOString(),
          action: 'PUBLISH',
          target_type: 'EXAM',
          target_id: 'ex-1',
          actor_name: 'Admin',
          event_key: 'EXAM_PUBLISHED',
        },
      ],
      pagination: { page: 1, limit: 20, total: 1, total_pages: 2 },
    } as never);

    render(
      <MemoryRouter initialEntries={['/admin/audit-logs']}>
        <AdminAuditLogsPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText(/\(1 audit entry\)/i)).toBeInTheDocument();
    });
  });

  it('AttemptInvestigationPage uses singular "1 event" when timeline has 1 event', async () => {
    vi.spyOn(api, 'getRecordingPolicyStatus').mockResolvedValue({
      privacy_gate_approved: false,
      status_code: 'DISABLED_PENDING_DPO_APPROVAL',
      status_message: 'Disabled.',
      min_retention_days: 14,
      system_retention_days: 30,
      max_retention_days: 90,
      audio_capture_permitted: true,
      lawful_basis_reference: null,
      dpia_reference: null,
      required_dpo_decisions: [],
    });
    vi.spyOn(api, 'getAttemptInvestigation').mockResolvedValue({
      attempt: {
        id: 'att-1',
        exam_id: 'ex-1',
        exam_title: 'CS401 Midterm',
        student_name: 'Student One',
        student_email: 's1@example.com',
        attempt_number: 1,
        status: ExamAttemptStatus.SUBMITTED,
        started_at: new Date().toISOString(),
        total_paused_seconds: 0,
      },
      disclaimer: 'Advisory only.',
      risk_assessment: {
        common_risk_score: 10,
        common_risk_band: RiskBand.LOW,
        tab_score: 10,
        clipboard_score: 0,
        time_score: 0,
        telemetry_completeness: TelemetryCompleteness.COMPLETE,
        camera_status: CameraStatus.NOT_MONITORED,
        camera_coverage: 'NONE',
        camera_score: null,
        evaluation_summary: {
          heartbeat_count: 5,
          stream_gap_count: 0,
          away_interval_count: 1,
          away_duration_ms: 2000,
          micro_blur_count: 0,
          clipboard_events_count: 0,
          copy_blur_correlated_count: 0,
        },
        factors: [],
      },
      technical_incidents: [],
      events: [
        {
          id: 'ev-1',
          server_received_at: new Date().toISOString(),
          event_type: TelemetryEventType.TAB_HIDDEN,
          question_order: 1,
          duration_ms: 2000,
          metadata: {},
        },
      ],
      reviews: [],
    } as never);

    render(
      <MemoryRouter initialEntries={['/instructor/attempts/att-1/investigation']}>
        <Routes>
          <Route
            path="/instructor/attempts/:attemptId/investigation"
            element={<AttemptInvestigationPage />}
          />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Synchronized Telemetry Timeline (1 event)')).toBeInTheDocument();
    });
  });

  it('ExamGradebookPage keeps "Grade / Review" action button on a single line', async () => {
    vi.spyOn(api, 'getExamGradebook').mockResolvedValue({
      exam: { id: 'ex-1', title: 'CS401 Midterm', total_points: 10, passing_score: 60 },
      summary: {
        total_submitted: 1,
        graded_count: 0,
        pending_manual_count: 1,
        average_score: 5,
        average_percentage: 50,
        pass_rate: 0,
        published_count: 0,
      },
      attempts: [
        {
          attempt_id: 'att-1',
          student_name: 'Student One',
          student_email: 's1@example.com',
          attempt_number: 1,
          attempt_status: ExamAttemptStatus.SUBMITTED,
          grading_status: GradingStatus.PENDING_MANUAL,
          pending_manual_questions: 1,
          auto_graded_score: 5,
          manual_graded_score: 0,
          total_score: 5,
          max_possible_score: 10,
          percentage_score: 50,
          is_passed: false,
          is_result_published: false,
        },
      ],
      page: 1,
      limit: 20,
      total: 1,
    } as never);

    render(
      <MemoryRouter initialEntries={['/instructor/grading/exams/ex-1']}>
        <Routes>
          <Route path="/instructor/grading/exams/:examId" element={<ExamGradebookPage />} />
        </Routes>
      </MemoryRouter>
    );

    const btn = await screen.findByRole('button', { name: 'Grade / Review' });
    expect(btn).toHaveStyle({ whiteSpace: 'nowrap' });
  });
});
