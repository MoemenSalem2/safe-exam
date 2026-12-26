import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ExamStatus, Role } from '@safe-exam/shared';
import { AdminDashboardPage } from '../src/pages/admin/AdminDashboardPage.js';
import { AdminUsersPage } from '../src/pages/admin/AdminUsersPage.js';
import { AdminAuditLogsPage } from '../src/pages/admin/AdminAuditLogsPage.js';
import { AdminRecordingsPage } from '../src/pages/admin/AdminRecordingsPage.js';
import { api } from '../src/services/api.js';

vi.mock('../src/services/api.js', () => {
  class ApiClientError extends Error {
    public status: number;
    public code: string;
    constructor(status: number, code: string, message: string) {
      super(message);
      this.status = status;
      this.code = code;
    }
  }
  return {
    ApiClientError,
    api: {
      getAdminDashboard: vi.fn(),
      getAdminUsers: vi.fn(),
      getAdminAuditLogs: vi.fn(),
      verifyAdminAuditIntegrity: vi.fn(),
      listRecordings: vi.fn(),
      updateRecordingRetentionPolicy: vi.fn(),
    },
  };
});

describe('Phase 4 — Administrator & Recording Governance UI Tests', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders AdminDashboardPage with real platform counts and recent activity', async () => {
    vi.mocked(api.getAdminDashboard).mockResolvedValue({
      users: {
        total: 42,
        active: 40,
        suspended: 2,
        students: 35,
        instructors: 5,
        administrators: 2,
        integrity_officers: 0,
        mfa_enabled: 7,
        recording_exempt: 1,
      },
      exams: {
        total: 8,
        published: 5,
        closed: 2,
        draft: 1,
      },
      attempts: {
        total: 120,
        in_progress: 3,
        submitted: 117,
        auto_submitted: 0,
        results_published: 80,
      },
      security: {
        total_audit_events: 450,
        total_grade_history_events: 12,
        total_playback_audit_events: 4,
        total_cleanup_audit_events: 1,
        high_risk_attempts: 2,
        active_recordings: 0,
        legal_hold_recordings: 0,
      },
      recent_exams: [
        {
          id: 'ex-1',
          title: 'CS401 Operating Systems',
          instructor_name: 'Alan Turing',
          instructor_email: 'alan@uni.edu',
          status: ExamStatus.PUBLISHED,
          assigned_count: 30,
          attempt_count: 25,
          created_at: new Date().toISOString(),
        },
      ],
      recent_audit_events: [
        {
          id: 'aud-1',
          actor_id: 'adm-1',
          actor_email: 'ada@uni.edu',
          actor_name: 'Ada Lovelace',
          target_type: 'USER',
          target_id: 'usr-1',
          action: 'UPDATE',
          event_key: 'USER_STATUS_UPDATED',
          diff_payload: { event: 'USER_STATUS_UPDATED' },
          ip_address: '127.0.0.1',
          created_at: new Date().toISOString(),
        },
      ],
    });

    render(
      <MemoryRouter>
        <AdminDashboardPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Platform Administration Console')).toBeInTheDocument();
    });

    expect(screen.getByText('42')).toBeInTheDocument();
    expect(screen.getByText('CS401 Operating Systems')).toBeInTheDocument();
    expect(screen.getByText('USER_STATUS_UPDATED')).toBeInTheDocument();
  });

  it('renders AdminUsersPage with user list, role badges, and status controls', async () => {
    vi.mocked(api.getAdminUsers).mockResolvedValue({
      users: [
        {
          id: 'u-1',
          email: 'margaret@uni.edu',
          first_name: 'Margaret',
          last_name: 'Hamilton',
          is_active: true,
          mfa_enabled: true,
          recording_exempt: false,
          roles: [Role.STUDENT],
          created_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        },
      ],
      pagination: { total: 1, page: 1, limit: 15, total_pages: 1 },
    });

    render(
      <MemoryRouter>
        <AdminUsersPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Margaret Hamilton')).toBeInTheDocument();
    });
    expect(screen.getByText('margaret@uni.edu')).toBeInTheDocument();
  });

  it('renders AdminAuditLogsPage with live Audit Integrity Verification status', async () => {
    vi.mocked(api.verifyAdminAuditIntegrity).mockResolvedValue({
      verified_at: new Date().toISOString(),
      is_intact: true,
      database_principal: 'safe_exam_app',
      chain_sha256_digest: 'a'.repeat(64),
      counts: {
        audit_logs: 10,
        attempt_grade_history: 4,
        video_playback_audits: 2,
        recording_cleanup_audits: 0,
      },
      latest_event_at: new Date().toISOString(),
      triggers_verified: [
        {
          table_name: 'audit_logs',
          trigger_name: 'trg_audit_logs_immutable_update',
          enabled: true,
        },
      ],
      privilege_checks: [
        {
          table_name: 'audit_logs',
          select_granted: true,
          insert_granted: true,
          update_revoked: true,
          delete_revoked: true,
          truncate_revoked: true,
        },
      ],
      anomalies: [],
    });

    vi.mocked(api.getAdminAuditLogs).mockResolvedValue({
      logs: [
        {
          id: 'aud-99',
          actor_id: 'adm-1',
          actor_email: 'ada@uni.edu',
          actor_name: 'Ada Lovelace',
          target_type: 'USER',
          target_id: 'u-1',
          action: 'UPDATE',
          event_key: 'USER_ROLES_UPDATED',
          diff_payload: { event: 'USER_ROLES_UPDATED' },
          ip_address: '127.0.0.1',
          created_at: new Date().toISOString(),
        },
      ],
      pagination: { total: 1, page: 1, limit: 20, total_pages: 1 },
    });

    render(
      <MemoryRouter initialEntries={['/admin/audit-logs']}>
        <Routes>
          <Route path="/admin/audit-logs" element={<AdminAuditLogsPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('VERIFIED INTACT')).toBeInTheDocument();
    });
    expect(screen.getByText('USER_ROLES_UPDATED')).toBeInTheDocument();
  });

  it('renders AdminRecordingsPage displaying the Institutional DPO Privacy Gate lock by default', async () => {
    vi.mocked(api.listRecordings).mockResolvedValue({
      recordings: [],
      policy_status: {
        privacy_gate_approved: false,
        status_code: 'DISABLED_PENDING_DPO_APPROVAL',
        status_message: 'Live webcam and microphone capture is disabled pending DPO ratification.',
        lawful_basis_reference: null,
        dpia_reference: null,
        audio_capture_permitted: true,
        system_retention_days: 30,
        min_retention_days: 14,
        max_retention_days: 90,
        required_dpo_decisions: [
          {
            id: 'dpo-1',
            title: 'GDPR Art. 6 Lawful Basis',
            description: 'Confirm institutional lawful basis',
            resolved: false,
          },
        ],
        student_notice_text: 'Notice',
        updated_at: null,
      },
    });

    render(
      <MemoryRouter>
        <AdminRecordingsPage />
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getAllByText('DISABLED_PENDING_DPO_APPROVAL').length).toBeGreaterThanOrEqual(1);
    });
    expect(screen.getByText('GDPR Art. 6 Lawful Basis')).toBeInTheDocument();
  });
});
