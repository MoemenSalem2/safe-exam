import React, { useEffect, useState, useCallback } from 'react';
import { Link } from 'react-router-dom';
import {
  ExamRecordingDetail,
  ExamRecordingSummary,
  RecordingPrivacyPolicyStatus,
  RecordingStatus,
} from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Button } from '../../components/common/Button.js';
import { Input } from '../../components/common/Input.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Badge } from '../../components/common/Badge.js';

export const AdminRecordingsPage: React.FC = () => {
  const [policy, setPolicy] = useState<RecordingPrivacyPolicyStatus | null>(null);
  const [recordings, setRecordings] = useState<ExamRecordingSummary[]>([]);
  const [selectedDetail, setSelectedDetail] = useState<ExamRecordingDetail | null>(null);
  const [playbackStreamUrl, setPlaybackStreamUrl] = useState<string | null>(null);

  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState<RecordingStatus | ''>('');

  const [minRetention, setMinRetention] = useState(14);
  const [systemRetention, setSystemRetention] = useState(30);
  const [maxRetention, setMaxRetention] = useState(90);
  const [privacyGateApproved, setPrivacyGateApproved] = useState(false);
  const [lawfulBasisRef, setLawfulBasisRef] = useState('');
  const [dpiaRef, setDpiaRef] = useState('');
  const [policyJustification, setPolicyJustification] = useState('');
  const [isUpdatingPolicy, setIsUpdatingPolicy] = useState(false);

  const [actionReason, setActionReason] = useState('');
  const [isRunningAction, setIsRunningAction] = useState(false);

  const loadData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const listRes = await api.listRecordings();
      const policyRes = listRes.policy_status;
      setPolicy(policyRes);
      setMinRetention(policyRes.min_retention_days);
      setSystemRetention(policyRes.system_retention_days);
      setMaxRetention(policyRes.max_retention_days);
      setPrivacyGateApproved(policyRes.privacy_gate_approved);
      setLawfulBasisRef(policyRes.lawful_basis_reference || '');
      setDpiaRef(policyRes.dpia_reference || '');
      setRecordings(listRes.recordings);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load recording governance data.');
      }
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handleUpdatePolicy = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setActionMessage(null);
    setIsUpdatingPolicy(true);
    try {
      const updated = await api.updateRecordingRetentionPolicy({
        min_retention_days: Number(minRetention),
        system_retention_days: Number(systemRetention),
        max_retention_days: Number(maxRetention),
        privacy_gate_approved: privacyGateApproved,
        audio_capture_permitted: true,
        lawful_basis_reference: lawfulBasisRef.trim() ? lawfulBasisRef.trim() : null,
        dpia_reference: dpiaRef.trim() ? dpiaRef.trim() : null,
        reason: policyJustification.trim(),
      });
      setPolicy(updated);
      setPolicyJustification('');
      setActionMessage(
        updated.privacy_gate_approved
          ? 'Institutional DPO Privacy Gate approved and retention policy updated.'
          : 'Recording privacy gate locked and retention settings updated.'
      );
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to update recording retention and privacy gate policy.');
      }
    } finally {
      setIsUpdatingPolicy(false);
    }
  };

  const handleSelectRecording = async (recordingId: string) => {
    setError(null);
    setActionMessage(null);
    setPlaybackStreamUrl(null);
    try {
      const detail = await api.getRecordingDetail(recordingId);
      setSelectedDetail(detail);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load recording details.');
      }
    }
  };

  const handleStartPlayback = async (recordingId: string) => {
    setError(null);
    setIsRunningAction(true);
    try {
      const session = await api.createRecordingPlaybackSession(recordingId);
      setPlaybackStreamUrl(session.stream_url);
      const refreshed = await api.getRecordingDetail(recordingId);
      setSelectedDetail(refreshed);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to mint playback token.');
      }
    } finally {
      setIsRunningAction(false);
    }
  };

  const handleToggleLegalHold = async (recording: ExamRecordingDetail) => {
    if (actionReason.trim().length < 5) {
      setError('Enter a reason (at least 5 characters) before changing legal hold status.');
      return;
    }
    setError(null);
    setIsRunningAction(true);
    try {
      await api.toggleRecordingLegalHold(recording.id, {
        legal_hold: !recording.legal_hold,
        reason: actionReason.trim(),
      });
      setActionReason('');
      await handleSelectRecording(recording.id);
      await loadData();
      setActionMessage(
        !recording.legal_hold
          ? 'Legal hold enabled on recording.'
          : 'Legal hold released on recording.'
      );
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to update legal hold.');
      }
    } finally {
      setIsRunningAction(false);
    }
  };

  const handleQuarantine = async (recordingId: string) => {
    if (actionReason.trim().length < 5) {
      setError('Enter a reason (at least 5 characters) before quarantining this recording.');
      return;
    }
    setError(null);
    setIsRunningAction(true);
    try {
      await api.quarantineRecording(recordingId, {
        action: 'QUARANTINE',
        reason: actionReason.trim(),
      });
      setActionReason('');
      await handleSelectRecording(recordingId);
      await loadData();
      setActionMessage('Recording moved to QUARANTINED state.');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to quarantine recording.');
      }
    } finally {
      setIsRunningAction(false);
    }
  };

  const handleRetentionPurge = async (recordingId: string) => {
    if (actionReason.trim().length < 5) {
      setError('Enter a reason (at least 5 characters) before executing 3-tier retention purge.');
      return;
    }
    setError(null);
    setIsRunningAction(true);
    try {
      await api.purgeRecordingByRetention(recordingId, actionReason.trim());
      setActionReason('');
      setPlaybackStreamUrl(null);
      await handleSelectRecording(recordingId);
      await loadData();
      setActionMessage(
        '3-tier retention purge completed and logged to immutable recording_cleanup_audits.'
      );
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to purge recording.');
      }
    } finally {
      setIsRunningAction(false);
    }
  };

  if (isLoading && !policy) {
    return <LoadingSpinner label="Loading recording governance & privacy gate..." fullScreen />;
  }

  const filteredRecordings = statusFilter
    ? recordings.filter(r => r.recording_status === statusFilter)
    : recordings;

  return (
    <div className="admin-recordings-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Webcam &amp; Microphone Recording Governance</h1>
          <p className="page-subtitle">
            Manage Institutional DPO Privacy Gate authorization, retention bounds, legal holds, and
            audited playback.
          </p>
        </div>
        <Link to="/admin/dashboard" className="btn btn-outline btn-sm">
          Back to Admin Dashboard
        </Link>
      </div>

      {error && (
        <Alert variant="danger" title="Recording Governance Error">
          {error}
        </Alert>
      )}
      {actionMessage && (
        <Alert variant="success" title="Governance Action Recorded">
          {actionMessage}
        </Alert>
      )}

      {policy && (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(360px, 100%), 1fr))',
            gap: 'var(--space-6)',
            marginBottom: 'var(--space-6)',
          }}
        >
          <Card
            title="Institutional DPO Privacy Gate Status"
            subtitle="Controls whether live webcam and microphone capture may start during examinations."
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 'var(--space-2)',
                }}
              >
                <Badge variant={policy.privacy_gate_approved ? 'success' : 'warning'}>
                  {policy.status_code}
                </Badge>
                <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
                  {policy.privacy_gate_approved
                    ? 'Live Capture Authorized'
                    : 'Default Safe Lock: Pending DPO Approval'}
                </span>
              </div>

              <p style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-secondary)' }}>
                {policy.status_message}
              </p>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {policy.required_dpo_decisions.map(item => (
                  <div
                    key={item.id}
                    style={{
                      padding: 'var(--space-2)',
                      border: '1px solid var(--color-border)',
                      borderRadius: 'var(--radius-md)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: 'var(--space-2)',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: 'var(--font-size-xs)', fontWeight: 700 }}>
                        {item.title}
                      </div>
                      <div
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-muted)',
                        }}
                      >
                        {item.description}
                      </div>
                    </div>
                    <Badge variant={item.resolved ? 'success' : 'warning'}>
                      {item.resolved ? 'RATIFIED' : 'PENDING'}
                    </Badge>
                  </div>
                ))}
              </div>
            </div>
          </Card>

          <Card title="Retention Window & Privacy Gate Configuration">
            <form onSubmit={handleUpdatePolicy}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
                  gap: 'var(--space-3)',
                  marginBottom: 'var(--space-3)',
                }}
              >
                <Input
                  label="Min Retention (Days)"
                  type="number"
                  min={1}
                  max={365}
                  value={String(minRetention)}
                  onChange={e => setMinRetention(Number(e.target.value))}
                />
                <Input
                  label="System Default (Days)"
                  type="number"
                  min={1}
                  max={365}
                  value={String(systemRetention)}
                  onChange={e => setSystemRetention(Number(e.target.value))}
                />
                <Input
                  label="Max Ceiling (Days)"
                  type="number"
                  min={1}
                  max={365}
                  value={String(maxRetention)}
                  onChange={e => setMaxRetention(Number(e.target.value))}
                />
              </div>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'flex-start',
                  gap: 'var(--space-2)',
                  padding: 'var(--space-3)',
                  border: '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-md)',
                  marginBottom: 'var(--space-3)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={privacyGateApproved}
                  onChange={e => setPrivacyGateApproved(e.target.checked)}
                />
                <div style={{ fontSize: 'var(--font-size-xs)' }}>
                  <strong>Ratify Institutional DPO Privacy Gate (Enable Live Capture)</strong>
                  <div style={{ color: 'var(--color-text-muted)' }}>
                    Requires both a formal GDPR Art. 6 Lawful Basis reference and an approved GDPR
                    Art. 35 DPIA reference below.
                  </div>
                </div>
              </label>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(180px, 100%), 1fr))',
                  gap: 'var(--space-3)',
                  alignItems: 'end',
                  marginBottom: 'var(--space-3)',
                }}
              >
                <Input
                  label="GDPR Art. 6 Lawful Basis Reference"
                  placeholder="e.g. DPO-2026-ART6"
                  value={lawfulBasisRef}
                  onChange={e => setLawfulBasisRef(e.target.value)}
                />
                <Input
                  label="GDPR Art. 35 DPIA Sign-Off Reference"
                  placeholder="e.g. DPIA-2026-004"
                  value={dpiaRef}
                  onChange={e => setDpiaRef(e.target.value)}
                />
              </div>

              <Input
                label="Audit Justification (required)"
                placeholder="Reason for updating retention or privacy gate status..."
                helperText="Enter at least 5 characters to enable saving policy changes."
                value={policyJustification}
                onChange={e => setPolicyJustification(e.target.value)}
              />

              <div
                style={{
                  display: 'flex',
                  justifyContent: 'flex-end',
                  marginTop: 'var(--space-3)',
                }}
              >
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  isLoading={isUpdatingPolicy}
                  disabled={policyJustification.trim().length < 5}
                >
                  Save Retention &amp; Privacy Gate Policy
                </Button>
              </div>
            </form>
          </Card>
        </div>
      )}

      <Card
        title="Examination Recordings Inventory"
        subtitle="Every playback session, denial, legal hold change, and retention purge is logged to append-only audit tables."
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            marginBottom: 'var(--space-3)',
          }}
        >
          <select
            aria-label="Filter by recording status"
            className="input-field"
            style={{ maxWidth: '220px' }}
            value={statusFilter}
            onChange={e => setStatusFilter(e.target.value as RecordingStatus | '')}
          >
            <option value="">All Statuses</option>
            <option value="INITIATED">INITIATED</option>
            <option value="UPLOADING">UPLOADING</option>
            <option value="FINALIZING">FINALIZING</option>
            <option value="FINALIZING_RETRY">FINALIZING_RETRY</option>
            <option value="COMPLETED">COMPLETED</option>
            <option value="FAILED">FAILED</option>
            <option value="EXPIRED">EXPIRED</option>
            <option value="ABANDONED">ABANDONED</option>
            <option value="DELETED">DELETED</option>
          </select>
        </div>

        {filteredRecordings.length === 0 ? (
          <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
            No examination recording sessions found. While the Institutional DPO Privacy Gate is in{' '}
            <code>DISABLED_PENDING_DPO_APPROVAL</code> mode, new live recording sessions are safely
            prevented from starting.
          </p>
        ) : (
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Student &amp; Exam</th>
                  <th>Status</th>
                  <th>Chunks &amp; Size</th>
                  <th>Retention Expiry</th>
                  <th>Legal Hold</th>
                  <th>Inspect</th>
                </tr>
              </thead>
              <tbody>
                {filteredRecordings.map(rec => (
                  <tr key={rec.id}>
                    <td>
                      <strong>{rec.student_name}</strong>
                      <div
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-muted)',
                        }}
                      >
                        {rec.student_email} &bull; {rec.exam_title}
                      </div>
                    </td>
                    <td>
                      <Badge
                        variant={
                          rec.recording_status === 'COMPLETED'
                            ? 'success'
                            : rec.validation_tier === 'QUARANTINED_TECHNICAL_VALIDATION' ||
                                rec.recording_status === 'FAILED'
                              ? 'danger'
                              : 'neutral'
                        }
                      >
                        {rec.recording_status}
                      </Badge>
                    </td>
                    <td>
                      {rec.chunk_count} chunks ({(rec.file_size_bytes / 1024).toFixed(1)} KB)
                    </td>
                    <td>{new Date(rec.retention_expiration).toLocaleDateString()}</td>
                    <td>
                      <Badge variant={rec.legal_hold ? 'warning' : 'neutral'}>
                        {rec.legal_hold ? 'HOLD ACTIVE' : 'Standard'}
                      </Badge>
                    </td>
                    <td>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void handleSelectRecording(rec.id)}
                      >
                        Manage
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {selectedDetail && (
        <div style={{ marginTop: 'var(--space-6)' }}>
          <Card
            title={`Recording Session Inspection: ${selectedDetail.student_name}`}
            subtitle={`Recording ID: ${selectedDetail.id} | Attempt ID: ${selectedDetail.attempt_id}`}
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
              <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
                <Badge variant="primary">{selectedDetail.recording_status}</Badge>
                {selectedDetail.legal_hold && <Badge variant="warning">LEGAL HOLD ACTIVE</Badge>}
                <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
                  Composite SHA-256: <code>{selectedDetail.composite_sha256 || 'Pending'}</code>
                </span>
              </div>

              <Input
                label="Administrative Action / Playback Audit Reason"
                placeholder="Enter reason for playback, legal hold, quarantine, or retention purge..."
                value={actionReason}
                onChange={e => setActionReason(e.target.value)}
              />

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-2)' }}>
                {selectedDetail.recording_status === 'COMPLETED' && (
                  <Button
                    variant="primary"
                    size="sm"
                    isLoading={isRunningAction}
                    onClick={() => void handleStartPlayback(selectedDetail.id)}
                  >
                    Mint Audited Playback Session
                  </Button>
                )}
                <Button
                  variant="outline"
                  size="sm"
                  isLoading={isRunningAction}
                  onClick={() => void handleToggleLegalHold(selectedDetail)}
                >
                  {selectedDetail.legal_hold ? 'Release Legal Hold' : 'Enable Legal Hold'}
                </Button>
                {selectedDetail.recording_status !== 'DELETED' &&
                  selectedDetail.validation_tier !== 'QUARANTINED_TECHNICAL_VALIDATION' && (
                    <Button
                      variant="outline"
                      size="sm"
                      isLoading={isRunningAction}
                      onClick={() => void handleQuarantine(selectedDetail.id)}
                    >
                      Quarantine Recording
                    </Button>
                  )}
                {selectedDetail.recording_status !== 'DELETED' && !selectedDetail.legal_hold && (
                  <Button
                    variant="danger"
                    size="sm"
                    isLoading={isRunningAction}
                    onClick={() => void handleRetentionPurge(selectedDetail.id)}
                  >
                    Execute 3-Tier Retention Purge
                  </Button>
                )}
              </div>

              {playbackStreamUrl && (
                <div
                  style={{
                    padding: 'var(--space-3)',
                    backgroundColor: '#0f172a',
                    borderRadius: 'var(--radius-md)',
                  }}
                >
                  <video
                    controls
                    src={playbackStreamUrl}
                    style={{ width: '100%', maxHeight: '280px' }}
                  >
                    Your browser does not support embedded WebM playback.
                  </video>
                </div>
              )}

              <div>
                <strong>
                  Immutable Playback Audit Trail ({selectedDetail.playback_audits.length})
                </strong>
                {selectedDetail.playback_audits.map(pa => (
                  <div
                    key={pa.id}
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      color: 'var(--color-text-secondary)',
                    }}
                  >
                    {pa.action} ({pa.result}) by {pa.user_name || pa.user_email || pa.user_id} at{' '}
                    {new Date(pa.created_at).toLocaleTimeString()}
                  </div>
                ))}
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
};
