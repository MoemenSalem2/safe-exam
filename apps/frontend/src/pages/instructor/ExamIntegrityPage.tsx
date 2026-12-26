import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  CameraStatus,
  ExamAttemptStatus,
  InstructorExamIntegrityListResponse,
  IntegrityDisposition,
  RiskBand,
  TelemetryCompleteness,
  WsProctoringEvent,
} from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { useProctoringSocket } from '../../features/proctoring/useProctoringSocket.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';

const SUPERVISOR_ALERT_TYPES = new Set([
  'PHONE_DETECTED',
  'LOOKING_AWAY',
  'FACE_ABSENT',
  'MULTIPLE_FACES',
  'MULTI_MONITOR_DETECTED',
  'FULLSCREEN_EXIT',
  'AWAY_TIMEOUT_WARNING',
  'SCREEN_SHARE_BLOCKED',
]);

function resolveSupervisorAlertType(ev: WsProctoringEvent): string {
  if (ev.type === 'TELEMETRY_FLAG' && typeof ev.payload?.event_type === 'string') {
    return ev.payload.event_type;
  }
  return ev.type;
}

function getRiskBadgeVariant(band: RiskBand): 'danger' | 'warning' | 'success' {
  if (band === RiskBand.HIGH) return 'danger';
  if (band === RiskBand.MEDIUM) return 'warning';
  return 'success';
}

function getCompletenessBadgeVariant(
  completeness: TelemetryCompleteness
): 'success' | 'warning' | 'neutral' {
  if (completeness === TelemetryCompleteness.COMPLETE) return 'success';
  if (completeness === TelemetryCompleteness.PARTIAL) return 'warning';
  return 'neutral';
}

function getDispositionBadgeVariant(
  disposition: IntegrityDisposition
): 'success' | 'warning' | 'primary' {
  if (disposition === IntegrityDisposition.CLEARED) return 'success';
  if (disposition === IntegrityDisposition.NEEDS_FOLLOWUP) return 'warning';
  return 'primary';
}

export const ExamIntegrityPage: React.FC = () => {
  const { examId } = useParams<{ examId: string }>();
  const navigate = useNavigate();

  const [data, setData] = useState<InstructorExamIntegrityListResponse | null>(null);
  const [riskTier, setRiskTier] = useState<RiskBand | ''>('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [dismissedAlertKeys, setDismissedAlertKeys] = useState<Set<string>>(() => new Set());
  const [unlockingAttemptId, setUnlockingAttemptId] = useState<string | null>(null);
  const [cancelTarget, setCancelTarget] = useState<{
    attemptId: string;
    studentName: string;
  } | null>(null);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);

  const loadAttempts = useCallback(async () => {
    if (!examId) return;
    setIsLoading(true);
    setError(null);
    try {
      const res = await api.getExamIntegrityAttempts(examId, {
        risk_tier: riskTier || undefined,
        search: search.trim() || undefined,
        page,
        limit: 20,
      });
      setData(res);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : 'Failed to load examination integrity attempts.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [examId, page, riskTier, search]);

  useEffect(() => {
    void loadAttempts();
  }, [loadAttempts]);

  const {
    connectionState: wsState,
    events: liveEvents,
    clearEvents: clearLiveEvents,
  } = useProctoringSocket({
    examId,
    enabled: Boolean(examId),
    maxEvents: 25,
    onRiskUpdated: () => {
      void loadAttempts();
    },
    onAttemptStatus: () => {
      void loadAttempts();
    },
  });

  const handleProctorUnlock = async (attemptId: string, studentName: string) => {
    if (unlockingAttemptId) return;
    setUnlockingAttemptId(attemptId);
    setError(null);
    setActionSuccess(null);
    try {
      await api.proctorUnlockAttempt(attemptId);
      setActionSuccess(`Unlocked and resumed attempt for ${studentName}.`);
      await loadAttempts();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to unlock and resume student attempt.'
      );
    } finally {
      setUnlockingAttemptId(null);
    }
  };

  const openCancelModal = (attemptId: string, studentName: string) => {
    setCancelTarget({ attemptId, studentName });
    setCancelReason('');
    setCancelError(null);
  };

  const closeCancelModal = () => {
    if (isCancelling) return;
    setCancelTarget(null);
    setCancelReason('');
    setCancelError(null);
  };

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cancelTarget || isCancelling) return;
    const trimmed = cancelReason.trim();
    if (trimmed.length < 5) {
      setCancelError('Cancellation reason must be at least 5 characters.');
      return;
    }
    setIsCancelling(true);
    setCancelError(null);
    setError(null);
    setActionSuccess(null);
    try {
      await api.cancelAttemptByProctor(cancelTarget.attemptId, { reason: trimmed });
      setActionSuccess(`Attempt for ${cancelTarget.studentName} has been cancelled.`);
      setCancelTarget(null);
      setCancelReason('');
      await loadAttempts();
    } catch (err) {
      setCancelError(
        err instanceof ApiClientError ? err.message : 'Failed to cancel examination attempt.'
      );
    } finally {
      setIsCancelling(false);
    }
  };

  const renderAttemptStatusBadge = (status: string) => {
    if (status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW) {
      return (
        <Badge variant="danger" style={{ whiteSpace: 'nowrap' }}>
          LOCKED
        </Badge>
      );
    }
    if (status === ExamAttemptStatus.CANCELLED_BY_PROCTOR) {
      return (
        <Badge variant="danger" style={{ whiteSpace: 'nowrap' }}>
          CANCELLED
        </Badge>
      );
    }
    if (status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT) {
      return (
        <Badge variant="warning" style={{ whiteSpace: 'nowrap' }}>
          PAUSED
        </Badge>
      );
    }
    return (
      <Badge variant="neutral" style={{ whiteSpace: 'nowrap' }}>
        {status}
      </Badge>
    );
  };

  const supervisorAlerts = useMemo(
    () =>
      liveEvents
        .map(ev => {
          const alertType = resolveSupervisorAlertType(ev);
          return {
            ev,
            alertType,
            key: `${ev.timestamp}-${alertType}-${ev.attempt_id || 'exam'}`,
          };
        })
        .filter(
          item => SUPERVISOR_ALERT_TYPES.has(item.alertType) && !dismissedAlertKeys.has(item.key)
        )
        .slice(0, 3),
    [liveEvents, dismissedAlertKeys]
  );

  return (
    <div className="exam-integrity-page">
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to="/instructor/integrity"
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to Integrity Overview
            </Link>
          </div>
          <h1 className="page-title">{data?.exam_title || 'Examination Integrity Review'}</h1>
          <p className="page-subtitle">
            Attempts ranked by Common Behavioral Risk Index [0–70] with decoupled camera coverage
            and telemetry completeness.
          </p>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`/instructor/exams/${examId}`)}
          >
            Exam Details
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`/instructor/grading/exams/${examId}`)}
          >
            Gradebook
          </Button>
          <Button variant="primary" size="sm" onClick={loadAttempts}>
            Refresh
          </Button>
        </div>
      </div>

      {data?.disclaimer && (
        <Alert variant="info" title="Advisory Algorithmic Indicator: Human Review Required">
          {data.disclaimer}
        </Alert>
      )}

      {actionSuccess && (
        <Alert
          variant="success"
          title="Action Complete"
          dismissible
          onDismiss={() => setActionSuccess(null)}
        >
          {actionSuccess}
        </Alert>
      )}

      {error && (
        <Alert variant="danger" title="Error">
          {error}
        </Alert>
      )}

      <Card
        title="Live Proctoring Telemetry Feed"
        subtitle="Structured metadata events only (zero video or audio streams)."
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 'var(--space-2)',
            marginBottom: liveEvents.length > 0 ? 'var(--space-3)' : 0,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <Badge
              variant={
                wsState === 'live' ? 'success' : wsState === 'connecting' ? 'primary' : 'neutral'
              }
            >
              {wsState === 'live'
                ? 'Live'
                : wsState === 'connecting'
                  ? 'Connecting...'
                  : 'HTTP Polling'}
            </Badge>
            <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
              {wsState === 'live'
                ? 'Connected to structured WebSocket telemetry stream.'
                : 'Using manual/HTTP refresh fallback while live socket is unavailable.'}
            </span>
          </div>
          {liveEvents.length > 0 && (
            <Button variant="ghost" size="sm" onClick={clearLiveEvents}>
              Clear Feed
            </Button>
          )}
        </div>

        {liveEvents.length > 0 && (
          <div className="table-container" style={{ maxHeight: '220px', overflowY: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Event</th>
                  <th>Attempt</th>
                </tr>
              </thead>
              <tbody>
                {liveEvents.map((ev, i) => (
                  <tr key={`${ev.timestamp}-${ev.type}-${i}`}>
                    <td style={{ whiteSpace: 'nowrap', fontSize: 'var(--font-size-xs)' }}>
                      {new Date(ev.timestamp).toLocaleTimeString()}
                    </td>
                    <td>
                      <Badge variant={ev.type === 'RISK_UPDATED' ? 'warning' : 'neutral'}>
                        {ev.type}
                      </Badge>
                    </td>
                    <td style={{ fontSize: 'var(--font-size-xs)' }}>
                      {ev.attempt_id ? ev.attempt_id.slice(0, 8) : 'Exam'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {supervisorAlerts.length > 0 && (
        <div
          role="status"
          aria-live="polite"
          style={{
            display: 'flex',
            flexDirection: 'column',
            gap: 'var(--space-2)',
            marginBottom: 'var(--space-6)',
          }}
        >
          {supervisorAlerts.map(({ ev, alertType, key }) => (
            <Alert
              key={key}
              variant={
                alertType === 'PHONE_DETECTED' || alertType === 'MULTIPLE_FACES'
                  ? 'danger'
                  : 'warning'
              }
              title={`Live Proctoring Alert: ${alertType.replace(/_/g, ' ')}`}
              dismissible
              onDismiss={() => setDismissedAlertKeys(prev => new Set(prev).add(key))}
            >
              Attempt {ev.attempt_id ? ev.attempt_id.slice(0, 8) : 'Session'} reported{' '}
              <strong>{alertType}</strong> at {new Date(ev.timestamp).toLocaleTimeString()}.
            </Alert>
          ))}
        </div>
      )}

      {data && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))',
            gap: 'var(--space-4)',
            marginBottom: 'var(--space-6)',
          }}
        >
          <Card title="Total Attempts">
            <div style={{ fontSize: '1.5rem', fontWeight: 800 }}>{data.summary.total_attempts}</div>
          </Card>
          <Card title="High Risk (49–70)">
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-danger)' }}>
              {data.summary.high_risk_count}
            </div>
          </Card>
          <Card title="Medium Risk (21–48.99)">
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-warning)' }}>
              {data.summary.medium_risk_count}
            </div>
          </Card>
          <Card title="Low Risk (0–20.99)">
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-success)' }}>
              {data.summary.low_risk_count}
            </div>
          </Card>
          <Card title="Human Reviewed">
            <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-primary)' }}>
              {data.summary.reviewed_count}
            </div>
          </Card>
        </div>
      )}

      <Card title="Attempt Behavioral Risk Queue">
        <div
          style={{
            display: 'flex',
            gap: 'var(--space-4)',
            flexWrap: 'wrap',
            marginBottom: 'var(--space-4)',
            alignItems: 'flex-end',
          }}
        >
          <div className="input-group" style={{ marginBottom: 0, minWidth: '200px' }}>
            <label htmlFor="integrity-risk-tier" className="input-label">
              Filter by Risk Band
            </label>
            <select
              id="integrity-risk-tier"
              className="input-field"
              value={riskTier}
              onChange={e => {
                setRiskTier(e.target.value as RiskBand | '');
                setPage(1);
              }}
            >
              <option value="">All Risk Bands</option>
              <option value={RiskBand.HIGH}>High Risk (49–70)</option>
              <option value={RiskBand.MEDIUM}>Medium Risk (21–48.99)</option>
              <option value={RiskBand.LOW}>Low Risk (0–20.99)</option>
            </select>
          </div>

          <div className="input-group" style={{ marginBottom: 0, flex: '1 1 260px' }}>
            <label htmlFor="integrity-search" className="input-label">
              Search Student
            </label>
            <input
              id="integrity-search"
              type="text"
              className="input-field"
              placeholder="Filter by student name or email..."
              value={search}
              onChange={e => {
                setSearch(e.target.value);
                setPage(1);
              }}
            />
          </div>
        </div>

        {isLoading ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '3rem 0' }}>
            <LoadingSpinner label="Analyzing attempt telemetry..." />
          </div>
        ) : !data || data.attempts.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: '2.5rem 1rem',
              color: 'var(--color-text-muted)',
            }}
          >
            No examination attempts match the selected integrity filters.
          </div>
        ) : (
          <>
            <div className="table-container">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Student</th>
                    <th>Attempt</th>
                    <th>Common Risk [0–70]</th>
                    <th>Categories (Tab / Clip / Time)</th>
                    <th>Completeness</th>
                    <th>Camera Dimension</th>
                    <th>Events</th>
                    <th>Human Review</th>
                    <th>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {data.attempts.map(row => (
                    <tr key={row.attempt_id}>
                      <td>
                        <div style={{ fontWeight: 600 }}>{row.student_name}</div>
                        <div
                          style={{
                            fontSize: 'var(--font-size-xs)',
                            color: 'var(--color-text-muted)',
                          }}
                        >
                          {row.student_email}
                        </div>
                      </td>
                      <td>
                        <div>#{row.attempt_number}</div>
                        {renderAttemptStatusBadge(row.status)}
                      </td>
                      <td>
                        <div
                          style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}
                        >
                          <strong>{row.common_risk_score.toFixed(2)}</strong>
                          <Badge variant={getRiskBadgeVariant(row.common_risk_band)}>
                            {row.common_risk_band}
                          </Badge>
                        </div>
                      </td>
                      <td
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-secondary)',
                        }}
                      >
                        Tab {row.tab_score.toFixed(1)} &bull; Clip {row.clipboard_score.toFixed(1)}{' '}
                        &bull; Time {row.time_score.toFixed(1)}
                      </td>
                      <td>
                        <Badge variant={getCompletenessBadgeVariant(row.telemetry_completeness)}>
                          {row.telemetry_completeness}
                        </Badge>
                      </td>
                      <td>
                        <Badge
                          variant={
                            row.camera_status === CameraStatus.MONITORED ? 'primary' : 'neutral'
                          }
                        >
                          {row.camera_status === CameraStatus.MONITORED
                            ? `MONITORED (${row.camera_coverage})`
                            : 'NOT_MONITORED'}
                        </Badge>
                      </td>
                      <td>{row.event_count}</td>
                      <td>
                        {row.last_review_disposition ? (
                          <Badge variant={getDispositionBadgeVariant(row.last_review_disposition)}>
                            {row.last_review_disposition}
                          </Badge>
                        ) : (
                          <span
                            style={{
                              fontSize: 'var(--font-size-xs)',
                              color: 'var(--color-text-muted)',
                            }}
                          >
                            Pending review
                          </span>
                        )}
                      </td>
                      <td>
                        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                          {row.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW && (
                            <Button
                              variant="primary"
                              size="sm"
                              style={{ whiteSpace: 'nowrap' }}
                              isLoading={unlockingAttemptId === row.attempt_id}
                              onClick={() => {
                                void handleProctorUnlock(row.attempt_id, row.student_name);
                              }}
                            >
                              Unlock &amp; Resume Exam
                            </Button>
                          )}
                          {(row.status === ExamAttemptStatus.IN_PROGRESS ||
                            row.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT ||
                            row.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW) && (
                            <Button
                              variant="danger"
                              size="sm"
                              style={{ whiteSpace: 'nowrap' }}
                              onClick={() => openCancelModal(row.attempt_id, row.student_name)}
                            >
                              Cancel Exam
                            </Button>
                          )}
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() =>
                              navigate(`/instructor/attempts/${row.attempt_id}/investigation`)
                            }
                          >
                            Investigate
                          </Button>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {data.pagination.total_pages > 1 && (
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 'var(--space-2)',
                  marginTop: 'var(--space-4)',
                }}
              >
                <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
                  Page {data.pagination.page} of {data.pagination.total_pages}
                </span>
                <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page <= 1}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                  >
                    Previous
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={page >= data.pagination.total_pages}
                    onClick={() => setPage(p => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </>
        )}
      </Card>

      <Modal
        isOpen={Boolean(cancelTarget)}
        onClose={closeCancelModal}
        variant="danger"
        title={cancelTarget ? `Cancel Exam: ${cancelTarget.studentName}` : 'Cancel Exam'}
        description="This permanently terminates the student attempt and records your reason in the immutable audit log."
        closeOnBackdrop={!isCancelling}
        footer={
          <>
            <Button variant="outline" onClick={closeCancelModal} disabled={isCancelling}>
              Keep Attempt Active
            </Button>
            <Button
              variant="danger"
              type="submit"
              form="integrity-cancel-attempt-form"
              isLoading={isCancelling}
            >
              Confirm Cancel Exam
            </Button>
          </>
        }
      >
        <form
          id="integrity-cancel-attempt-form"
          onSubmit={e => {
            void handleConfirmCancel(e);
          }}
        >
          <div className="form-group">
            <label htmlFor="cancel-attempt-reason" className="form-label">
              Cancellation Reason (Required, min 5 characters)
            </label>
            <textarea
              id="cancel-attempt-reason"
              rows={4}
              className="form-input"
              placeholder="Document the specific integrity violation or supervisor decision..."
              value={cancelReason}
              onChange={e => {
                setCancelReason(e.target.value);
                if (cancelError) setCancelError(null);
              }}
              required
            />
            {cancelError && (
              <span className="form-error" role="alert">
                {cancelError}
              </span>
            )}
          </div>
          <div
            style={{
              display: 'flex',
              gap: 'var(--space-2)',
              flexWrap: 'wrap',
              marginTop: 'var(--space-2)',
            }}
          >
            {[
              'Repeated tab switching after warning',
              'Secondary phone detected during exam',
              'Left fullscreen mode and did not return',
            ].map(suggestion => (
              <Button
                key={suggestion}
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => {
                  setCancelReason(suggestion);
                  setCancelError(null);
                }}
              >
                {suggestion}
              </Button>
            ))}
          </div>
        </form>
      </Modal>
    </div>
  );
};
