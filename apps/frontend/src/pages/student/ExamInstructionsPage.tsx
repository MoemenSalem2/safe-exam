import React, { useEffect, useState } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import {
  CameraDiagnosticState,
  RecordingPrivacyPolicyStatus,
  StudentExamInstructions,
} from '@safe-exam/shared';
import { useCameraDiagnostics } from '../../features/proctoring/useCameraDiagnostics.js';
import { Card } from '../../components/common/Card.js';
import { Button } from '../../components/common/Button.js';
import { Badge } from '../../components/common/Badge.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';

export const ExamInstructionsPage: React.FC = () => {
  const { examId } = useParams<{ examId: string }>();
  const navigate = useNavigate();

  const [instructions, setInstructions] = useState<StudentExamInstructions | null>(null);
  const [recordingPolicy, setRecordingPolicy] = useState<RecordingPrivacyPolicyStatus | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isStarting, setIsStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  const cameraRequiredForExam = Boolean(
    instructions?.require_recording || instructions?.require_face_detection
  );
  const {
    diagnosticState: preflightState,
    lastEvaluation: preflightEvaluation,
    isCheckingCamera: isPreflightChecking,
    runPreflightCheck,
  } = useCameraDiagnostics({
    enabled: false,
    cameraRequired: cameraRequiredForExam,
    faceDetectionRequired: Boolean(instructions?.require_face_detection),
    localDetectionTestEnabled: Boolean(instructions?.enable_local_detection_test),
  });

  useEffect(() => {
    if (!examId) return;

    const fetchInstructions = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const [data, policyData] = await Promise.all([
          api.getStudentExamInstructions(examId),
          typeof api.getRecordingPolicyStatus === 'function'
            ? api.getRecordingPolicyStatus().catch(() => null)
            : Promise.resolve(null),
        ]);
        setInstructions(data);
        setRecordingPolicy(policyData);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message);
        } else {
          setError('Failed to load examination instructions. Please check your connection.');
        }
      } finally {
        setIsLoading(false);
      }
    };

    void fetchInstructions();
  }, [examId]);

  const handleStartAttempt = async () => {
    if (!examId || isStarting) return;

    setIsStarting(true);
    setError(null);

    try {
      const attempt = await api.startAttempt(examId);
      setShowConfirmModal(false);
      if (instructions?.require_fullscreen && typeof document !== 'undefined') {
        void document.documentElement?.requestFullscreen?.().catch(() => {});
      }
      navigate(`/student/exams/${examId}/attempt/${attempt.id}`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to initiate examination attempt. Please try again.');
      }
      setShowConfirmModal(false);
    } finally {
      setIsStarting(false);
    }
  };

  const formatDate = (isoStr: string) => {
    return new Date(isoStr).toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  if (isLoading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '5rem 0' }}>
        <LoadingSpinner label="Loading examination instructions..." />
      </div>
    );
  }

  if (error && !instructions) {
    return (
      <div style={{ maxWidth: '800px', margin: '2rem auto', padding: '0 1rem' }}>
        <Alert variant="danger">{error}</Alert>
        <div style={{ marginTop: '1.5rem' }}>
          <Button variant="ghost" onClick={() => navigate('/student/dashboard')}>
            ← Back to Student Dashboard
          </Button>
        </div>
      </div>
    );
  }

  if (!instructions) return null;

  return (
    <div style={{ maxWidth: '900px', margin: '0 auto', padding: '2rem 1rem' }}>
      {/* Back Link */}
      <div style={{ marginBottom: '1.5rem' }}>
        <Link
          to="/student/dashboard"
          style={{
            color: 'var(--color-primary)',
            textDecoration: 'none',
            fontSize: '0.875rem',
            fontWeight: 600,
          }}
        >
          ← Back to Examination Portal
        </Link>
      </div>

      {error && (
        <Alert
          variant="danger"
          dismissible
          onDismiss={() => setError(null)}
          style={{ marginBottom: '1.5rem' }}
        >
          {error}
        </Alert>
      )}

      {/* Main Instruction Card */}
      <Card>
        <div style={{ padding: '0.5rem' }}>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'flex-start',
              flexWrap: 'wrap',
              gap: '1rem',
              marginBottom: '1rem',
            }}
          >
            <div>
              <h1
                style={{
                  fontSize: '1.875rem',
                  fontWeight: 800,
                  color: 'var(--color-text-primary)',
                }}
              >
                {instructions.title}
              </h1>
              <p style={{ color: 'var(--color-text-muted)', marginTop: '0.25rem' }}>
                Academic Assessment Pre-Flight Briefing
              </p>
            </div>

            {instructions.active_attempt_id ? (
              <Badge variant="warning">Attempt In Progress</Badge>
            ) : instructions.is_eligible ? (
              <Badge variant="success">Eligible to Take</Badge>
            ) : (
              <Badge variant="danger">Ineligible</Badge>
            )}
          </div>

          {!instructions.is_eligible && (
            <Alert variant="warning" style={{ marginBottom: '1.5rem' }}>
              <strong>Notice: </strong>
              {instructions.ineligibility_reason ||
                'You are not currently eligible to begin an attempt.'}
            </Alert>
          )}

          {/* Quick Metrics Bar */}
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: '1rem',
              padding: '1.25rem',
              backgroundColor: 'var(--color-bg)',
              borderRadius: 'var(--radius-lg)',
              marginBottom: '2rem',
              border: '1px solid var(--color-border)',
            }}
          >
            <div>
              <span
                style={{
                  fontSize: '0.75rem',
                  textTransform: 'uppercase',
                  color: 'var(--color-text-muted)',
                  fontWeight: 700,
                }}
              >
                Allocated Time
              </span>
              <p
                style={{
                  fontSize: '1.25rem',
                  fontWeight: 800,
                  color: 'var(--color-primary)',
                  marginTop: '0.25rem',
                }}
              >
                {instructions.duration_minutes} Minutes
              </p>
            </div>
            <div>
              <span
                style={{
                  fontSize: '0.75rem',
                  textTransform: 'uppercase',
                  color: 'var(--color-text-muted)',
                  fontWeight: 700,
                }}
              >
                Total Marks
              </span>
              <p
                style={{
                  fontSize: '1.25rem',
                  fontWeight: 800,
                  color: 'var(--color-text-primary)',
                  marginTop: '0.25rem',
                }}
              >
                {instructions.total_marks} Points
              </p>
            </div>
            <div>
              <span
                style={{
                  fontSize: '0.75rem',
                  textTransform: 'uppercase',
                  color: 'var(--color-text-muted)',
                  fontWeight: 700,
                }}
              >
                Total Questions
              </span>
              <p
                style={{
                  fontSize: '1.25rem',
                  fontWeight: 800,
                  color: 'var(--color-text-primary)',
                  marginTop: '0.25rem',
                }}
              >
                {instructions.question_count}
              </p>
            </div>
            <div>
              <span
                style={{
                  fontSize: '0.75rem',
                  textTransform: 'uppercase',
                  color: 'var(--color-text-muted)',
                  fontWeight: 700,
                }}
              >
                Attempts Allowance
              </span>
              <p
                style={{
                  fontSize: '1.25rem',
                  fontWeight: 800,
                  color: 'var(--color-text-primary)',
                  marginTop: '0.25rem',
                }}
              >
                {instructions.attempts_used} of {instructions.max_attempts} Used
              </p>
            </div>
          </div>

          {/* Instructions Content */}
          <div style={{ marginBottom: '2rem' }}>
            <h2
              style={{
                fontSize: '1.125rem',
                fontWeight: 700,
                marginBottom: '0.75rem',
                color: 'var(--color-text-primary)',
              }}
            >
              Examination Description & Instructions
            </h2>
            <div
              style={{
                fontSize: '0.9375rem',
                lineHeight: 1.6,
                color: 'var(--color-text-secondary)',
                whiteSpace: 'pre-line',
                backgroundColor: 'var(--color-surface)',
                padding: '1rem',
                borderRadius: 'var(--radius-md)',
                border: '1px solid var(--color-border)',
              }}
            >
              {instructions.description ||
                'No special instructions provided by the course instructor.'}
            </div>
          </div>

          {/* Crucial Assessment Rules */}
          <div style={{ marginBottom: '2rem' }}>
            <h2
              style={{
                fontSize: '1.125rem',
                fontWeight: 700,
                marginBottom: '0.75rem',
                color: 'var(--color-text-primary)',
              }}
            >
              Important Examination Rules
            </h2>
            <ul
              style={{
                paddingLeft: '1.25rem',
                fontSize: '0.875rem',
                color: 'var(--color-text-secondary)',
                lineHeight: 1.7,
              }}
            >
              <li>
                <strong>Server-Authoritative Clock:</strong> The countdown timer is strictly
                maintained on the server. Changing device time will not extend your attempt.
              </li>
              <li>
                <strong>Automated Background Saving:</strong> Your selected answers are
                automatically saved to the database. If you disconnect or reload, your saved
                responses will be recovered.
              </li>
              <li>
                <strong>Automatic Submission:</strong> When your allocated time expires, the server
                will immediately finalize your assessment, even if you have closed the browser.
              </li>
              <li>
                <strong>Final Submission:</strong> Once you click Submit and confirm, your attempt
                is concluded and no further changes can be accepted.
              </li>
              <li>
                <strong>Availability Window:</strong> Available between{' '}
                {formatDate(instructions.start_window)} and {formatDate(instructions.end_window)}.
              </li>
            </ul>
          </div>

          <div
            style={{
              marginBottom: '2rem',
              padding: '1rem',
              borderRadius: 'var(--radius-md)',
              border: '1px solid var(--color-border)',
              backgroundColor: 'var(--color-surface)',
            }}
          >
            <h2
              style={{
                fontSize: '1rem',
                fontWeight: 700,
                marginBottom: '0.5rem',
                color: 'var(--color-text-primary)',
              }}
            >
              On-Device Proctoring &amp; Privacy Notice
            </h2>
            {recordingPolicy?.privacy_gate_approved ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
                <p
                  style={{
                    fontSize: '0.875rem',
                    color: 'var(--color-text-secondary)',
                    lineHeight: 1.6,
                  }}
                >
                  <strong>Privacy-Preserving On-Device Mode:</strong> Institutional DPO ratification
                  is active ({recordingPolicy.lawful_basis_reference || 'GDPR Art. 6'}). Neither
                  students nor instructors have access to recorded video or audio. When camera
                  monitoring is enabled for an exam, video frames are analyzed strictly on-device in
                  browser memory and never uploaded or stored; only structured camera health
                  diagnostics, timestamps, and probabilistic confidence metrics are sent to the
                  server.
                </p>

                {cameraRequiredForExam && (
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: '0.75rem',
                      flexWrap: 'wrap',
                      paddingTop: '0.5rem',
                      borderTop: '1px solid var(--color-border)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: '0.5rem',
                        flexWrap: 'wrap',
                      }}
                    >
                      <Badge
                        variant={
                          preflightState === CameraDiagnosticState.CAMERA_RECOVERED
                            ? 'success'
                            : preflightState === CameraDiagnosticState.CAMERA_NOT_CONFIGURED
                              ? 'neutral'
                              : 'warning'
                        }
                      >
                        {preflightState}
                      </Badge>
                      <span style={{ fontSize: '0.8125rem', color: 'var(--color-text-muted)' }}>
                        {preflightEvaluation?.reason ||
                          'Run a quick local camera check before starting.'}
                      </span>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      isLoading={isPreflightChecking}
                      onClick={() => {
                        void runPreflightCheck();
                      }}
                    >
                      Run Camera Pre-Flight Check
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <p
                style={{
                  fontSize: '0.875rem',
                  color: 'var(--color-text-secondary)',
                  lineHeight: 1.6,
                }}
              >
                <strong>
                  On-Device Camera Processing Disabled (
                  {recordingPolicy?.status_code || 'DISABLED_PENDING_DPO_APPROVAL'}):
                </strong>{' '}
                {recordingPolicy?.status_message ||
                  'Webcam and microphone access is disabled pending formal University Data Protection Officer (DPO) privacy gate approval. Zero raw video or audio is ever uploaded or accessible to students or instructors. Behavioral telemetry (window focus, tab visibility, clipboard metadata, and session heartbeats) remains active.'}
              </p>
            )}
          </div>

          {/* Action Row */}
          <div
            style={{
              display: 'flex',
              justifyContent: 'flex-end',
              gap: '1rem',
              borderTop: '1px solid var(--color-border)',
              paddingTop: '1.5rem',
            }}
          >
            <Button variant="ghost" onClick={() => navigate('/student/dashboard')}>
              Back to Dashboard
            </Button>

            {instructions.active_attempt_id ? (
              <Button
                variant="warning"
                onClick={() =>
                  navigate(
                    `/student/exams/${instructions.id}/attempt/${instructions.active_attempt_id}`
                  )
                }
              >
                Resume Active Attempt →
              </Button>
            ) : instructions.is_eligible ? (
              <Button variant="primary" onClick={() => setShowConfirmModal(true)}>
                Start Examination Attempt →
              </Button>
            ) : null}
          </div>
        </div>
      </Card>

      <Modal
        isOpen={showConfirmModal}
        onClose={() => {
          if (!isStarting) setShowConfirmModal(false);
        }}
        title="Confirm Examination Start"
        closeOnBackdrop={!isStarting}
        footer={
          <>
            <Button
              variant="ghost"
              disabled={isStarting}
              onClick={() => setShowConfirmModal(false)}
            >
              Cancel
            </Button>
            <Button variant="primary" isLoading={isStarting} onClick={handleStartAttempt}>
              Yes, Begin Examination
            </Button>
          </>
        }
      >
        <p
          style={{
            color: 'var(--color-text-secondary)',
            marginBottom: '1rem',
            lineHeight: 1.5,
          }}
        >
          Are you ready to begin? Starting will consume attempt{' '}
          <strong>#{instructions.attempts_used + 1}</strong> of{' '}
          <strong>{instructions.max_attempts}</strong>.
        </p>

        <Alert variant="info" style={{ marginBottom: 0 }}>
          Your timer of <strong>{instructions.duration_minutes} minutes</strong> will start
          immediately upon confirmation.
        </Alert>
      </Modal>
    </div>
  );
};
