import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AdminDashboardOverview, ExamStatus } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const AdminDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [data, setData] = useState<AdminDashboardOverview | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.getAdminDashboard();
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Failed to load administrator dashboard metrics.'
      );
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (isLoading) {
    return <LoadingSpinner label="Loading platform administration metrics..." fullScreen />;
  }

  return (
    <div className="admin-dashboard-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Platform Administration Console</h1>
          <p className="page-subtitle">
            Monitor institutional user accounts, examination lifecycles, append-only audit trails,
            and recording governance.
          </p>
        </div>
        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button variant="primary" size="sm" onClick={loadDashboard}>
            Refresh Metrics
          </Button>
        </div>
      </div>

      {error && (
        <Alert variant="danger" title="Error Loading Administration Overview">
          {error}
        </Alert>
      )}

      {data && (
        <>
          <h2
            style={{
              fontSize: 'var(--font-size-lg)',
              fontWeight: 700,
              marginBottom: 'var(--space-3)',
            }}
          >
            Identity &amp; Account Posture
          </h2>
          <div className="metric-strip" aria-label="Identity and Account Metrics">
            <div className="metric-strip-item">
              <span className="metric-strip-label">Registered Users</span>
              <span className="metric-strip-value">{data.users.total}</span>
              <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
                {data.users.active} active, {data.users.suspended} suspended
              </span>
            </div>
            <div className="metric-strip-item">
              <span className="metric-strip-label">Students</span>
              <span className="metric-strip-value" style={{ color: 'var(--color-primary)' }}>
                {data.users.students}
              </span>
              <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
                Recording exempt: {data.users.recording_exempt}
              </span>
            </div>
            <div className="metric-strip-item">
              <span className="metric-strip-label">Instructors</span>
              <span className="metric-strip-value">{data.users.instructors}</span>
              <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
                Course authors
              </span>
            </div>
            <div className="metric-strip-item">
              <span className="metric-strip-label">Administrators</span>
              <span className="metric-strip-value">{data.users.administrators}</span>
              <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
                MFA enrolled: {data.users.mfa_enabled}
              </span>
            </div>
          </div>

          <h2
            style={{
              fontSize: 'var(--font-size-lg)',
              fontWeight: 700,
              marginBottom: 'var(--space-3)',
            }}
          >
            Examination &amp; Security Oversight
          </h2>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))',
              gap: 'var(--space-4)',
              marginBottom: 'var(--space-6)',
            }}
          >
            <Card title="Total Examinations">
              <div style={{ fontSize: '1.85rem', fontWeight: 800 }}>{data.exams.total}</div>
              <div
                style={{
                  fontSize: 'var(--font-size-xs)',
                  color: 'var(--color-text-muted)',
                  marginTop: 'var(--space-1)',
                }}
              >
                Published: {data.exams.published} | Closed: {data.exams.closed} | Draft:{' '}
                {data.exams.draft}
              </div>
            </Card>

            <Card title="Published Examinations">
              <div style={{ fontSize: '1.85rem', fontWeight: 800, color: 'var(--color-success)' }}>
                {data.exams.published}
              </div>
              <div
                style={{
                  fontSize: 'var(--font-size-xs)',
                  color: 'var(--color-text-muted)',
                  marginTop: 'var(--space-1)',
                }}
              >
                Closed examinations: {data.exams.closed}
              </div>
            </Card>

            <Card title="Examination Attempts">
              <div style={{ fontSize: '1.85rem', fontWeight: 800 }}>{data.attempts.total}</div>
              <div
                style={{
                  fontSize: 'var(--font-size-xs)',
                  color: 'var(--color-text-muted)',
                  marginTop: 'var(--space-1)',
                }}
              >
                Active: {data.attempts.in_progress} | Submitted: {data.attempts.submitted} | Auto:{' '}
                {data.attempts.auto_submitted}
              </div>
            </Card>

            <Card title="Immutable Audit Events">
              <div style={{ fontSize: '1.85rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                {data.security.total_audit_events}
              </div>
              <div
                style={{
                  fontSize: 'var(--font-size-xs)',
                  color: 'var(--color-text-muted)',
                  marginTop: 'var(--space-1)',
                }}
              >
                Grade history: {data.security.total_grade_history_events} | Playback audits:{' '}
                {data.security.total_playback_audit_events}
              </div>
            </Card>

            <Card title="Behavioral &amp; Media Flags">
              <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                <Badge variant={data.security.high_risk_attempts > 0 ? 'danger' : 'neutral'}>
                  {data.security.high_risk_attempts} High Risk
                </Badge>
                <Badge variant="primary">{data.security.active_recordings} Recordings</Badge>
              </div>
              <div
                style={{
                  fontSize: 'var(--font-size-xs)',
                  color: 'var(--color-text-muted)',
                  marginTop: 'var(--space-2)',
                }}
              >
                Legal holds: {data.security.legal_hold_recordings} | Cleanup audits:{' '}
                {data.security.total_cleanup_audit_events}
              </div>
            </Card>
          </div>

          <div
            style={{
              display: 'grid',
              gridTemplateColumns: '1fr',
              gap: 'var(--space-6)',
            }}
          >
            <Card
              title="Examination Activity Overview"
              subtitle="Most recently created examinations across the institution"
            >
              {data.recent_exams.length === 0 ? (
                <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
                  No examinations have been authored yet.
                </p>
              ) : (
                <div className="table-container">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Examination</th>
                        <th>Instructor</th>
                        <th>Status</th>
                        <th>Assigned / Attempts</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.recent_exams.map(ex => (
                        <tr key={ex.id}>
                          <td>
                            <Link
                              to={`/instructor/exams/${ex.id}`}
                              style={{
                                fontWeight: 600,
                                color: 'var(--color-primary)',
                                textDecoration: 'none',
                              }}
                            >
                              {ex.title}
                            </Link>
                          </td>
                          <td>
                            <div>{ex.instructor_name}</div>
                            <div
                              style={{
                                fontSize: 'var(--font-size-xs)',
                                color: 'var(--color-text-muted)',
                              }}
                            >
                              {ex.instructor_email}
                            </div>
                          </td>
                          <td>
                            <Badge
                              variant={
                                ex.status === ExamStatus.PUBLISHED
                                  ? 'success'
                                  : ex.status === ExamStatus.CLOSED
                                    ? 'neutral'
                                    : 'warning'
                              }
                            >
                              {ex.status}
                            </Badge>
                          </td>
                          <td>
                            {ex.assigned_count} assigned / {ex.attempt_count} attempts
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card
              title="Recent Administrative &amp; System Activity"
              subtitle="Latest append-only events recorded in audit_logs"
            >
              {data.recent_audit_events.length === 0 ? (
                <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
                  No audit events recorded yet.
                </p>
              ) : (
                <div className="table-container">
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Timestamp</th>
                        <th>Actor</th>
                        <th>Action / Event</th>
                        <th>Detail</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.recent_audit_events.map(ev => (
                        <tr key={ev.id}>
                          <td style={{ fontSize: 'var(--font-size-xs)', whiteSpace: 'nowrap' }}>
                            {new Date(ev.created_at).toLocaleString()}
                          </td>
                          <td>
                            <div style={{ fontWeight: 600 }}>
                              {ev.actor_name || ev.actor_email || 'System'}
                            </div>
                            <div
                              style={{
                                fontSize: 'var(--font-size-xs)',
                                color: 'var(--color-text-muted)',
                              }}
                            >
                              {ev.target_type}
                            </div>
                          </td>
                          <td>
                            <Badge variant="primary">{ev.action}</Badge>
                            {ev.event_key && (
                              <div
                                style={{
                                  fontSize: 'var(--font-size-xs)',
                                  color: 'var(--color-text-secondary)',
                                  marginTop: '0.2rem',
                                }}
                              >
                                {ev.event_key}
                              </div>
                            )}
                          </td>
                          <td>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => navigate(`/admin/audit-logs/${ev.id}`)}
                            >
                              Inspect
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div style={{ marginTop: 'var(--space-4)', textAlign: 'right' }}>
                <Button variant="ghost" size="sm" onClick={() => navigate('/admin/audit-logs')}>
                  Open Full Audit Log Explorer
                </Button>
              </div>
            </Card>
          </div>
        </>
      )}
    </div>
  );
};
