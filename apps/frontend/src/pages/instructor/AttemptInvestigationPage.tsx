import React, { useCallback, useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  AttemptActivityReport,
  CameraStatus,
  ExamAttemptStatus,
  IncidentClassification,
  IncidentRecoveryStatus,
  IncidentResolutionAction,
  InstructorAttemptInvestigationDetail,
  IntegrityDisposition,
  RecordingPrivacyPolicyStatus,
  RISK_SCORING_CONSTANTS,
  RiskBand,
  TelemetryCompleteness,
  TelemetryEventType,
} from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';

function getBandVariant(band: RiskBand): 'danger' | 'warning' | 'success' {
  if (band === RiskBand.HIGH) return 'danger';
  if (band === RiskBand.MEDIUM) return 'warning';
  return 'success';
}

function getCompletenessVariant(c: TelemetryCompleteness): 'success' | 'warning' | 'neutral' {
  if (c === TelemetryCompleteness.COMPLETE) return 'success';
  if (c === TelemetryCompleteness.PARTIAL) return 'warning';
  return 'neutral';
}

function formatCategoryBarColor(band: RiskBand): string {
  if (band === RiskBand.HIGH) return 'var(--color-danger)';
  if (band === RiskBand.MEDIUM) return 'var(--color-warning)';
  return 'var(--color-primary)';
}

export const AttemptInvestigationPage: React.FC = () => {
  const { attemptId } = useParams<{ attemptId: string }>();
  const navigate = useNavigate();

  const [detail, setDetail] = useState<InstructorAttemptInvestigationDetail | null>(null);
  const [activityReport, setActivityReport] = useState<AttemptActivityReport | null>(null);
  const [policyStatus, setPolicyStatus] = useState<RecordingPrivacyPolicyStatus | null>(null);
  const [disposition, setDisposition] = useState<IntegrityDisposition>(
    IntegrityDisposition.REVIEWED
  );
  const [notes, setNotes] = useState('');
  const [incidentNotes, setIncidentNotes] = useState<Record<string, string>>({});
  const [incidentExtendMinutes, setIncidentExtendMinutes] = useState<Record<string, number>>({});
  const [resolvingIncidentId, setResolvingIncidentId] = useState<string | null>(null);
  const [isUnlocking, setIsUnlocking] = useState(false);
  const [isExportingCsv, setIsExportingCsv] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelReason, setCancelReason] = useState('');
  const [cancelError, setCancelError] = useState<string | null>(null);
  const [isCancelling, setIsCancelling] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const loadDetail = useCallback(async () => {
    if (!attemptId) return;
    setIsLoading(true);
    setError(null);
    try {
      const [res, polRes, reportRes] = await Promise.all([
        api.getAttemptInvestigation(attemptId),
        typeof api.getRecordingPolicyStatus === 'function'
          ? api.getRecordingPolicyStatus().catch(() => null)
          : Promise.resolve(null),
        typeof api.getAttemptActivityReport === 'function'
          ? api.getAttemptActivityReport(attemptId).catch(() => null)
          : Promise.resolve(null),
      ]);
      setDetail(res);
      setPolicyStatus(polRes);
      setActivityReport(reportRes);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to load attempt investigation detail.'
      );
    } finally {
      setIsLoading(false);
    }
  }, [attemptId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const handleRecordReview = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attemptId || isSubmitting) return;

    if (notes.trim().length < 3) {
      setError('Please enter at least 3 characters of review notes.');
      return;
    }

    setIsSubmitting(true);
    setError(null);
    setSuccessMessage(null);
    try {
      await api.recordIntegrityReview(attemptId, {
        disposition,
        notes: notes.trim(),
      });
      setNotes('');
      setSuccessMessage(
        'Integrity review note recorded in immutable audit logs without altering academic grades.'
      );
      await loadDetail();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to record integrity review note.'
      );
    } finally {
      setIsSubmitting(false);
    }
  };

  const handleResolveIncident = async (
    incidentId: string,
    action: IncidentResolutionAction,
    classification?: IncidentClassification
  ) => {
    if (!attemptId || resolvingIncidentId) return;
    const note = (incidentNotes[incidentId] || '').trim() || `Instructor action: ${action}`;
    if (note.length < 3) {
      setError('Please enter at least 3 characters of resolution notes.');
      return;
    }

    setResolvingIncidentId(incidentId);
    setError(null);
    setSuccessMessage(null);
    try {
      await api.resolveTechnicalIncident(attemptId, incidentId, {
        action,
        classification,
        extend_minutes:
          action === IncidentResolutionAction.EXTEND_BOUNDED_TIME
            ? incidentExtendMinutes[incidentId] || 5
            : undefined,
        notes: note,
      });
      setSuccessMessage(`Technical incident updated via ${action} and recorded in audit logs.`);
      await loadDetail();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to resolve technical incident.'
      );
    } finally {
      setResolvingIncidentId(null);
    }
  };

  const handleProctorUnlock = async () => {
    if (!attemptId || isUnlocking) return;
    setIsUnlocking(true);
    setError(null);
    setSuccessMessage(null);
    try {
      await api.proctorUnlockAttempt(attemptId);
      setSuccessMessage('Attempt unlocked and resumed cleanly.');
      await loadDetail();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to unlock and resume attempt.'
      );
    } finally {
      setIsUnlocking(false);
    }
  };

  const handleExportActivityCsv = async () => {
    if (!attemptId || isExportingCsv) return;
    setIsExportingCsv(true);
    setError(null);
    try {
      await api.exportAttemptActivityReportCsv(attemptId);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to download activity report CSV.'
      );
    } finally {
      setIsExportingCsv(false);
    }
  };

  const handleConfirmCancel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!attemptId || isCancelling) return;
    const trimmed = cancelReason.trim();
    if (trimmed.length < 5) {
      setCancelError('Cancellation reason must be at least 5 characters.');
      return;
    }
    setIsCancelling(true);
    setCancelError(null);
    setError(null);
    setSuccessMessage(null);
    try {
      await api.cancelAttemptByProctor(attemptId, { reason: trimmed });
      setShowCancelModal(false);
      setCancelReason('');
      setSuccessMessage('Attempt cancelled and recorded in immutable audit logs.');
      await loadDetail();
    } catch (err) {
      setCancelError(
        err instanceof ApiClientError ? err.message : 'Failed to cancel examination attempt.'
      );
    } finally {
      setIsCancelling(false);
    }
  };

  if (isLoading) {
    return <LoadingSpinner label="Reconstructing telemetry investigation..." fullScreen />;
  }

  if (!detail) {
    return (
      <div style={{ maxWidth: '800px', margin: '2rem auto' }}>
        <Alert variant="danger" title="Unable to Load Investigation">
          {error || 'Investigation data is unavailable.'}
        </Alert>
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Button variant="outline" onClick={() => navigate('/instructor/integrity')}>
            &larr; Back to Integrity Overview
          </Button>
        </div>
      </div>
    );
  }

  const { attempt, disclaimer, risk_assessment: risk, events, reviews } = detail;
  const technicalIncidents = detail.technical_incidents || [];
  const cameraDiagnosticEvents = events.filter(
    ev =>
      ev.event_type === TelemetryEventType.CAMERA_DIAGNOSTIC ||
      ev.event_type === TelemetryEventType.FACE_ABSENT ||
      ev.event_type === TelemetryEventType.MULTIPLE_FACES ||
      ev.event_type === TelemetryEventType.PHONE_DETECTED
  );
  const interruptionEventsCount = events.filter(
    ev =>
      ev.event_type === TelemetryEventType.TAB_HIDDEN ||
      ev.event_type === TelemetryEventType.WINDOW_BLUR ||
      ev.event_type === TelemetryEventType.FULLSCREEN_EXIT
  ).length;

  const categoryBreakdown = [
    {
      label: 'Tab / Focus Switches & Shortcuts',
      score: risk.tab_score,
      cap: RISK_SCORING_CONSTANTS.CAP_TAB_WINDOW,
    },
    {
      label: 'Zero-Payload Clipboard Activity',
      score: risk.clipboard_score,
      cap: RISK_SCORING_CONSTANTS.CAP_CLIPBOARD,
    },
    {
      label: 'Response Timing Patterns',
      score: risk.time_score,
      cap: RISK_SCORING_CONSTANTS.CAP_TIMING,
    },
  ];

  return (
    <div className="attempt-investigation-page">
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to={`/instructor/exams/${attempt.exam_id}/integrity`}
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to {attempt.exam_title} Integrity Queue
            </Link>
          </div>
          <h1 className="page-title">
            Integrity Investigation: {attempt.student_name} (Attempt #{attempt.attempt_number})
          </h1>
          <p className="page-subtitle">
            {attempt.student_email} &bull; Status: <strong>{attempt.status}</strong> &bull; Started:{' '}
            {new Date(attempt.started_at).toLocaleString()}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          {attempt.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW && (
            <Button
              variant="primary"
              size="sm"
              isLoading={isUnlocking}
              onClick={() => {
                void handleProctorUnlock();
              }}
            >
              Unlock &amp; Resume Exam
            </Button>
          )}
          {(attempt.status === ExamAttemptStatus.IN_PROGRESS ||
            attempt.status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT ||
            attempt.status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW) && (
            <Button
              variant="danger"
              size="sm"
              onClick={() => {
                setCancelReason('');
                setCancelError(null);
                setShowCancelModal(true);
              }}
            >
              Cancel Exam
            </Button>
          )}
          <Button
            variant="outline"
            size="sm"
            isLoading={isExportingCsv}
            onClick={() => {
              void handleExportActivityCsv();
            }}
          >
            Download Report (CSV)
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`/instructor/grading/attempts/${attempt.id}`)}
          >
            Open Grading View
          </Button>
          <Button variant="primary" size="sm" onClick={loadDetail}>
            Recompute &amp; Refresh
          </Button>
        </div>
      </div>

      {/* Mandatory Ethical / Advisory Disclaimer */}
      <Alert variant="info" title="Advisory Algorithmic Indicator: Evidence Review Required">
        {disclaimer}
      </Alert>

      {successMessage && (
        <Alert
          variant="success"
          title="Review Recorded"
          dismissible
          onDismiss={() => setSuccessMessage(null)}
        >
          {successMessage}
        </Alert>
      )}

      {error && (
        <Alert variant="danger" title="Error" dismissible onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {/* Top Risk Metrics Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Card title="Common Behavioral Risk Index">
          <div style={{ display: 'flex', alignItems: 'baseline', gap: 'var(--space-3)' }}>
            <span style={{ fontSize: '2rem', fontWeight: 800 }}>
              {risk.common_risk_score.toFixed(2)}
            </span>
            <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
              / {RISK_SCORING_CONSTANTS.COMMON_RISK_INDEX_MAX}
            </span>
            <Badge variant={getBandVariant(risk.common_risk_band)}>{risk.common_risk_band}</Badge>
          </div>
          <div
            style={{
              fontSize: 'var(--font-size-xs)',
              color: 'var(--color-text-muted)',
              marginTop: 'var(--space-2)',
            }}
          >
            LOW [0–20.99] &bull; MEDIUM [21–48.99] &bull; HIGH [49–70]
          </div>
        </Card>

        <Card title="Telemetry Completeness">
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <Badge variant={getCompletenessVariant(risk.telemetry_completeness)}>
              {risk.telemetry_completeness}
            </Badge>
          </div>
          <div
            style={{
              fontSize: 'var(--font-size-xs)',
              color: 'var(--color-text-muted)',
              marginTop: 'var(--space-2)',
            }}
          >
            Heartbeats: {risk.evaluation_summary.heartbeat_count} &bull; Stream gaps:{' '}
            {risk.evaluation_summary.stream_gap_count} (0 penalty)
          </div>
        </Card>

        <Card title="Camera Dimension (Decoupled)">
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
              flexWrap: 'wrap',
            }}
          >
            <Badge variant={risk.camera_status === CameraStatus.MONITORED ? 'primary' : 'neutral'}>
              {risk.camera_status}
            </Badge>
            <Badge variant="neutral">Coverage: {risk.camera_coverage}</Badge>
          </div>
          <div
            style={{
              fontSize: 'var(--font-size-xs)',
              color: 'var(--color-text-muted)',
              marginTop: 'var(--space-2)',
            }}
          >
            {risk.camera_status === CameraStatus.MONITORED
              ? `Camera sub-score: ${risk.camera_score?.toFixed(2)} / 30`
              : 'Camera monitoring inactive; excluded from Common Risk Index.'}
          </div>
        </Card>

        <Card title="Session Metrics">
          <div style={{ fontSize: 'var(--font-size-sm)', lineHeight: 1.7 }}>
            <div>
              Away intervals: <strong>{risk.evaluation_summary.away_interval_count}</strong> (
              {Math.round(risk.evaluation_summary.away_duration_ms / 1000)}s total)
            </div>
            <div>
              Micro-blurs (&lt;1s): <strong>{risk.evaluation_summary.micro_blur_count}</strong>
            </div>
            <div>
              Clipboard events: <strong>{risk.evaluation_summary.clipboard_events_count}</strong>{' '}
              (Copy-blur coupled: {risk.evaluation_summary.copy_blur_correlated_count})
            </div>
          </div>
        </Card>
      </div>

      {/* Category Breakdown & Factor Attribution */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(340px, 100%), 1fr))',
          gap: 'var(--space-6)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Card title="Bounded Category Breakdown">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
            {categoryBreakdown.map(cat => {
              const pct = Math.min(100, (cat.score / cat.cap) * 100);
              return (
                <div key={cat.label}>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      fontSize: 'var(--font-size-sm)',
                      marginBottom: 'var(--space-1)',
                    }}
                  >
                    <span style={{ fontWeight: 600 }}>{cat.label}</span>
                    <span>
                      <strong>{cat.score.toFixed(2)}</strong> / {cat.cap}
                    </span>
                  </div>
                  <div className="risk-score-bar-track">
                    <div
                      className="risk-score-bar-fill"
                      style={{
                        width: `${pct}%`,
                        backgroundColor: formatCategoryBarColor(risk.common_risk_band),
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Card>

        <Card
          title="Explainable Risk Factors"
          subtitle="Structured breakdown of signals contributing to the Common Risk Index."
        >
          {risk.factors.length === 0 ? (
            <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
              No behavioral anomaly factors recorded during this session.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {risk.factors.map((factor, idx) => (
                <div
                  key={factor.id || `${factor.factor_key}-${idx}`}
                  style={{
                    padding: 'var(--space-3)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    backgroundColor: 'var(--color-bg)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      gap: 'var(--space-2)',
                    }}
                  >
                    <span style={{ fontWeight: 700, fontSize: 'var(--font-size-sm)' }}>
                      {factor.factor_key}
                    </span>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                      <Badge variant="neutral">{factor.category}</Badge>
                      <Badge variant={factor.points_added > 0 ? 'warning' : 'neutral'}>
                        +{factor.points_added.toFixed(2)} pts ({factor.severity_multiplier}x)
                      </Badge>
                    </div>
                  </div>
                  <div
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-muted)',
                      marginTop: 'var(--space-1)',
                    }}
                  >
                    {Object.entries(factor.details || {})
                      .map(([k, v]) => `${k}: ${String(v)}`)
                      .join(' • ')}
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      {/* On-Device Proctoring & Technical Incidents Card (Zero Raw Video Access) */}
      <Card
        title="On-Device Camera Diagnostics & Technical Incidents"
        subtitle="Zero raw video or audio access: neither students nor instructors can view examination video. Only structured technical states, timestamps, and probabilistic confidence are stored."
      >
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 'var(--space-3)',
            marginBottom: 'var(--space-4)',
            padding: 'var(--space-3)',
            backgroundColor: 'var(--color-bg)',
            borderRadius: 'var(--radius-md)',
            border: '1px solid var(--color-border)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
              flexWrap: 'wrap',
            }}
          >
            <Badge variant={policyStatus?.privacy_gate_approved ? 'primary' : 'warning'}>
              {policyStatus?.status_code || 'DISABLED_PENDING_DPO_APPROVAL'}
            </Badge>
            <Badge variant="neutral">Raw Video Storage: Disabled</Badge>
            <Badge variant="neutral">Interruptions: {interruptionEventsCount}</Badge>
            <Badge variant="neutral">Diagnostic Signals: {cameraDiagnosticEvents.length}</Badge>
            {typeof attempt.total_paused_seconds === 'number' &&
              attempt.total_paused_seconds > 0 && (
                <Badge variant="warning">Paused Time: {attempt.total_paused_seconds}s</Badge>
              )}
          </div>
          <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
            {policyStatus?.status_message ||
              'On-device camera monitoring remains fail-closed pending formal DPO approval.'}
          </span>
        </div>

        {technicalIncidents.length === 0 ? (
          <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
            No technical camera or proctoring pause incidents recorded for this attempt.
          </p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
            {technicalIncidents.map(inc => (
              <div
                key={inc.id}
                style={{
                  padding: 'var(--space-4)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--color-bg)',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 'var(--space-3)',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 'var(--space-2)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 'var(--space-2)',
                      flexWrap: 'wrap',
                    }}
                  >
                    <Badge
                      variant={
                        inc.classification === IncidentClassification.CONFIRMED_TECHNICAL_FAILURE
                          ? 'primary'
                          : inc.classification === IncidentClassification.BEHAVIORAL_ANOMALY
                            ? 'danger'
                            : 'warning'
                      }
                    >
                      {inc.classification}
                    </Badge>
                    <Badge
                      variant={
                        inc.recovery_status === IncidentRecoveryStatus.RECOVERED
                          ? 'success'
                          : 'warning'
                      }
                    >
                      {inc.recovery_status}
                    </Badge>
                    {inc.camera_state && <Badge variant="neutral">{inc.camera_state}</Badge>}
                    {inc.confidence !== null && (
                      <Badge variant="neutral">
                        Confidence: {(inc.confidence * 100).toFixed(0)}%
                      </Badge>
                    )}
                  </div>
                  <span
                    style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}
                  >
                    Reconnect attempts: {inc.reconnection_attempts} | Paused: {inc.paused_seconds}s
                  </span>
                </div>

                <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)' }}>
                  {inc.explanation}
                </p>

                {inc.uncertainty_reason && (
                  <p
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    <strong>Algorithm Uncertainty Note: </strong>
                    {inc.uncertainty_reason}
                  </p>
                )}

                {inc.resolution_action ? (
                  <div
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    <strong>Resolved via {inc.resolution_action}</strong>
                    {inc.resolved_by_name ? ` by ${inc.resolved_by_name}` : ''}
                    {inc.resolution_notes ? `: ${inc.resolution_notes}` : ''}
                  </div>
                ) : (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 'var(--space-2)',
                      paddingTop: 'var(--space-2)',
                      borderTop: '1px solid var(--color-border)',
                    }}
                  >
                    <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        className="input-field"
                        style={{ flex: '1 1 240px' }}
                        aria-label="Audited resolution note"
                        placeholder="Audited resolution note (required)..."
                        value={incidentNotes[inc.id] || ''}
                        onChange={e =>
                          setIncidentNotes(prev => ({ ...prev, [inc.id]: e.target.value }))
                        }
                      />
                      <select
                        className="input-field"
                        style={{ width: '130px' }}
                        aria-label="Extend minutes"
                        value={incidentExtendMinutes[inc.id] || 5}
                        onChange={e =>
                          setIncidentExtendMinutes(prev => ({
                            ...prev,
                            [inc.id]: Number(e.target.value),
                          }))
                        }
                      >
                        <option value={5}>+5 min</option>
                        <option value={10}>+10 min</option>
                        <option value={15}>+15 min</option>
                        <option value={30}>+30 min (max)</option>
                      </select>
                    </div>
                    <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
                      <Button
                        size="sm"
                        variant="primary"
                        isLoading={resolvingIncidentId === inc.id}
                        onClick={() => {
                          void handleResolveIncident(
                            inc.id,
                            IncidentResolutionAction.RESUME_ATTEMPT
                          );
                        }}
                      >
                        Resume Attempt
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        isLoading={resolvingIncidentId === inc.id}
                        onClick={() => {
                          void handleResolveIncident(
                            inc.id,
                            IncidentResolutionAction.EXTEND_BOUNDED_TIME
                          );
                        }}
                      >
                        Extend Bounded Time
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        isLoading={resolvingIncidentId === inc.id}
                        onClick={() => {
                          void handleResolveIncident(
                            inc.id,
                            IncidentResolutionAction.ARRANGE_ALTERNATIVE
                          );
                        }}
                      >
                        Arrange Alternative Exam
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        isLoading={resolvingIncidentId === inc.id}
                        onClick={() => {
                          void handleResolveIncident(
                            inc.id,
                            IncidentResolutionAction.MARK_INCONCLUSIVE,
                            IncidentClassification.INCONCLUSIVE
                          );
                        }}
                      >
                        Mark Inconclusive
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Full Student Activity Report (No Video) */}
      <Card
        title="Full Student Activity Report (No Video)"
        subtitle="Structured behavioral summary and chronological audit timeline without stored video or audio."
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            flexWrap: 'wrap',
            gap: 'var(--space-3)',
            marginBottom: 'var(--space-4)',
          }}
        >
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
              flexWrap: 'wrap',
            }}
          >
            <Badge
              variant={
                (activityReport?.status ?? attempt.status) ===
                  ExamAttemptStatus.CANCELLED_BY_PROCTOR ||
                (activityReport?.status ?? attempt.status) ===
                  ExamAttemptStatus.LOCKED_PROCTOR_REVIEW
                  ? 'danger'
                  : 'neutral'
              }
              style={{ whiteSpace: 'nowrap' }}
            >
              {activityReport?.status ?? attempt.status}
            </Badge>
            {typeof activityReport?.violation_count === 'number' && (
              <Badge variant={activityReport.violation_count > 0 ? 'warning' : 'neutral'}>
                Violations: {activityReport.violation_count}
              </Badge>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            isLoading={isExportingCsv}
            onClick={() => {
              void handleExportActivityCsv();
            }}
          >
            Download Report (CSV)
          </Button>
        </div>

        {(activityReport?.lock_reason || activityReport?.cancellation_reason) && (
          <Alert
            variant="danger"
            title={
              activityReport.cancellation_reason
                ? 'Attempt Cancelled by Supervisor'
                : 'Attempt Locked Pending Supervisor Review'
            }
          >
            <div>{activityReport.cancellation_reason || activityReport.lock_reason}</div>
            {(activityReport.cancelled_at || activityReport.locked_at) && (
              <div style={{ fontSize: 'var(--font-size-xs)', marginTop: 'var(--space-1)' }}>
                Recorded at:{' '}
                {new Date(
                  (activityReport.cancelled_at || activityReport.locked_at) as string
                ).toLocaleString()}
              </div>
            )}
          </Alert>
        )}

        {!activityReport ? (
          <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
            Activity report summary is unavailable right now.
          </p>
        ) : (
          <>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                gap: 'var(--space-3)',
                marginBottom: 'var(--space-4)',
              }}
            >
              {[
                {
                  label: 'Phone Detected',
                  value: activityReport.counts.phone_detected,
                  danger: true,
                },
                {
                  label: 'Looking Away',
                  value: activityReport.counts.looking_away ?? 0,
                  danger: true,
                },
                { label: 'Face Absent', value: activityReport.counts.face_absent, danger: false },
                {
                  label: 'Multiple Faces',
                  value: activityReport.counts.multiple_faces,
                  danger: true,
                },
                { label: 'Tab Switches', value: activityReport.counts.tab_switches, danger: false },
                {
                  label: 'Total Away Seconds',
                  value: `${activityReport.counts.total_away_seconds}s`,
                  danger: false,
                },
                {
                  label: 'Fullscreen Exits',
                  value: activityReport.counts.fullscreen_exits,
                  danger: false,
                },
                {
                  label: 'Copy/Paste/Shortcuts',
                  value:
                    activityReport.counts.clipboard_events +
                    activityReport.counts.keyboard_shortcuts,
                  danger: false,
                },
                {
                  label: 'Screen Share Blocked',
                  value: activityReport.counts.screen_share_blocked ?? 0,
                  danger: true,
                },
              ].map(metric => (
                <div
                  key={metric.label}
                  style={{
                    padding: 'var(--space-3)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-border)',
                    backgroundColor: 'var(--color-bg)',
                  }}
                >
                  <div
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-muted)',
                      fontWeight: 600,
                    }}
                  >
                    {metric.label}
                  </div>
                  <div
                    className="tabular-nums"
                    style={{
                      fontSize: 'var(--font-size-xl)',
                      fontWeight: 800,
                      color:
                        metric.danger && Number(metric.value) > 0
                          ? 'var(--color-danger)'
                          : 'var(--color-text-primary)',
                    }}
                  >
                    {metric.value}
                  </div>
                </div>
              ))}
            </div>

            <Alert variant="info" title="Browser Visibility Scope">
              {activityReport.browser_scope_note}
            </Alert>

            {activityReport.timeline.length > 0 && (
              <div className="table-container" style={{ maxHeight: '320px', overflowY: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Timestamp</th>
                      <th>Event</th>
                      <th>Duration</th>
                      <th>Summary</th>
                    </tr>
                  </thead>
                  <tbody>
                    {activityReport.timeline.map(entry => (
                      <tr key={`${entry.seq_num}-${entry.timestamp}-${entry.event_type}`}>
                        <td>{entry.seq_num}</td>
                        <td style={{ whiteSpace: 'nowrap', fontSize: 'var(--font-size-xs)' }}>
                          {new Date(entry.timestamp).toLocaleTimeString()}
                        </td>
                        <td>
                          <Badge
                            variant={
                              entry.event_type === 'PHONE_DETECTED' ||
                              entry.event_type === 'MULTIPLE_FACES' ||
                              entry.event_type === 'CANCELLED_BY_PROCTOR' ||
                              entry.event_type === 'LOCKED_PROCTOR_REVIEW'
                                ? 'danger'
                                : entry.event_type === 'FULLSCREEN_EXIT' ||
                                    entry.event_type === 'AWAY_TIMEOUT_WARNING'
                                  ? 'warning'
                                  : 'neutral'
                            }
                            style={{ whiteSpace: 'nowrap' }}
                          >
                            {entry.event_type}
                          </Badge>
                        </td>
                        <td style={{ whiteSpace: 'nowrap', fontSize: 'var(--font-size-xs)' }}>
                          {entry.duration_ms !== null
                            ? `${Math.round(entry.duration_ms / 1000)}s`
                            : 'N/A'}
                        </td>
                        <td style={{ fontSize: 'var(--font-size-xs)' }}>{entry.summary}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </Card>

      {/* Synchronized Chronological Event Timeline */}
      <Card
        title={`Synchronized Telemetry Timeline (${events.length} ${events.length === 1 ? 'event' : 'events'})`}
        subtitle="Zero-payload enforcement: clipboard events record action type and element scope only, never raw copied text."
      >
        {events.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
            No telemetry events recorded for this attempt.
          </p>
        ) : (
          <div className="table-container" style={{ maxHeight: '420px', overflowY: 'auto' }}>
            <table className="data-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Server Timestamp</th>
                  <th>Event Type</th>
                  <th>Question</th>
                  <th>Duration</th>
                  <th>Metadata</th>
                </tr>
              </thead>
              <tbody>
                {events.map((ev, i) => (
                  <tr key={ev.id}>
                    <td>{i + 1}</td>
                    <td style={{ whiteSpace: 'nowrap', fontSize: 'var(--font-size-xs)' }}>
                      {new Date(ev.server_received_at).toLocaleTimeString()}
                    </td>
                    <td>
                      <Badge
                        variant={
                          ev.event_type.startsWith('CLIPBOARD')
                            ? 'warning'
                            : ev.event_type === 'WINDOW_BLUR' || ev.event_type === 'TAB_HIDDEN'
                              ? 'danger'
                              : ev.event_type === 'TELEMETRY_STREAM_GAP'
                                ? 'primary'
                                : 'neutral'
                        }
                      >
                        {ev.event_type}
                      </Badge>
                    </td>
                    <td>{ev.question_order ? `Q${ev.question_order}` : 'N/A'}</td>
                    <td>{ev.duration_ms !== null ? `${ev.duration_ms} ms` : 'N/A'}</td>
                    <td
                      style={{
                        fontSize: 'var(--font-size-xs)',
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      {Object.keys(ev.metadata || {}).length > 0
                        ? JSON.stringify(ev.metadata)
                        : 'N/A'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {/* Human Review & Immutable Audit Trail */}
      <Card
        title="Human Integrity Review Disposition"
        subtitle="Record an audited review note. Recording a review never automatically alters student scores or pass status."
      >
        <form onSubmit={handleRecordReview}>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
              gap: 'var(--space-4)',
            }}
          >
            <div className="input-group">
              <label htmlFor="review-disposition" className="input-label">
                Review Disposition
              </label>
              <select
                id="review-disposition"
                className="input-field"
                value={disposition}
                onChange={e => setDisposition(e.target.value as IntegrityDisposition)}
              >
                <option value={IntegrityDisposition.REVIEWED}>REVIEWED (Acknowledged)</option>
                <option value={IntegrityDisposition.CLEARED}>CLEARED (Benign Context)</option>
                <option value={IntegrityDisposition.NEEDS_FOLLOWUP}>
                  NEEDS_FOLLOWUP (Academic Follow-up)
                </option>
              </select>
            </div>

            <div className="input-group">
              <label htmlFor="review-notes" className="input-label">
                Instructor Review Notes (Audited)
              </label>
              <textarea
                id="review-notes"
                rows={3}
                className="input-field"
                placeholder="Document corroborating context, review observations, or follow-up rationale..."
                value={notes}
                onChange={e => setNotes(e.target.value)}
                required
              />
            </div>
          </div>

          <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
            <Button type="submit" variant="primary" isLoading={isSubmitting}>
              Record Audited Review Note
            </Button>
          </div>
        </form>

        <div style={{ marginTop: 'var(--space-6)' }}>
          <h3
            style={{
              fontSize: 'var(--font-size-base)',
              fontWeight: 700,
              marginBottom: 'var(--space-3)',
            }}
          >
            Integrity Review Audit History ({reviews.length})
          </h3>
          {reviews.length === 0 ? (
            <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
              No human integrity reviews recorded yet for this attempt.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {reviews.map(rev => (
                <div
                  key={rev.id}
                  style={{
                    padding: 'var(--space-3)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-md)',
                    backgroundColor: 'var(--color-bg)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      marginBottom: 'var(--space-1)',
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                      <Badge
                        variant={
                          rev.disposition === IntegrityDisposition.CLEARED
                            ? 'success'
                            : rev.disposition === IntegrityDisposition.NEEDS_FOLLOWUP
                              ? 'warning'
                              : 'primary'
                        }
                      >
                        {rev.disposition}
                      </Badge>
                      <span style={{ fontWeight: 600, fontSize: 'var(--font-size-sm)' }}>
                        {rev.actor_name || rev.actor_email || 'Instructor'}
                      </span>
                    </div>
                    <span
                      style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}
                    >
                      {new Date(rev.created_at).toLocaleString()}
                    </span>
                  </div>
                  <p
                    style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-primary)' }}
                  >
                    {rev.notes}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      </Card>
      <Modal
        isOpen={showCancelModal}
        onClose={() => {
          if (!isCancelling) setShowCancelModal(false);
        }}
        variant="danger"
        title={`Cancel Exam: ${attempt.student_name}`}
        description="This permanently terminates the student attempt and records your reason in the immutable audit log."
        closeOnBackdrop={!isCancelling}
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setShowCancelModal(false)}
              disabled={isCancelling}
            >
              Keep Attempt Active
            </Button>
            <Button
              variant="danger"
              type="submit"
              form="investigation-cancel-attempt-form"
              isLoading={isCancelling}
            >
              Confirm Cancel Exam
            </Button>
          </>
        }
      >
        <form
          id="investigation-cancel-attempt-form"
          onSubmit={e => {
            void handleConfirmCancel(e);
          }}
        >
          <div className="form-group">
            <label htmlFor="investigation-cancel-reason" className="form-label">
              Cancellation Reason (Required, min 5 characters)
            </label>
            <textarea
              id="investigation-cancel-reason"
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
              activityReport?.counts.phone_detected
                ? 'Secondary phone detected during exam'
                : 'Repeated tab switching after warning',
              'Left fullscreen mode and did not return',
              'Confirmed violation reviewed by supervisor',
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
