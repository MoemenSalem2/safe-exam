import React, { useEffect, useState } from 'react';
import { useNavigate, useParams, Link } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import { ExamStatus } from '@safe-exam/shared';
import { Card } from '../../components/common/Card.js';
import { Input } from '../../components/common/Input.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const ExamEditorPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const isEditing = Boolean(id);
  const navigate = useNavigate();

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [durationMinutes, setDurationMinutes] = useState(60);
  const [passingScore, setPassingScore] = useState(50);
  const [maxAttempts, setMaxAttempts] = useState(1);
  const [startWindow, setStartWindow] = useState('');
  const [endWindow, setEndWindow] = useState('');
  const [requireRecording, setRequireRecording] = useState(false);
  const [requireFaceDetection, setRequireFaceDetection] = useState(true);
  const [requireFullscreen, setRequireFullscreen] = useState(true);
  const [awayWarningSeconds, setAwayWarningSeconds] = useState(20);
  const [enableLocalDetectionTest, setEnableLocalDetectionTest] = useState(true);
  const [requireScreenShare] = useState(false);
  const [lockOnViolation, setLockOnViolation] = useState(false);
  const [supervisorUnlockCode, setSupervisorUnlockCode] = useState('');
  const [hasUnlockCode, setHasUnlockCode] = useState(false);
  const [showUnlockCode, setShowUnlockCode] = useState(false);

  const [loading, setLoading] = useState(isEditing);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [isDirty, setIsDirty] = useState(false);
  const [examStatus, setExamStatus] = useState<ExamStatus>(ExamStatus.DRAFT);

  // Initialize dates with safe defaults if creating
  useEffect(() => {
    if (!isEditing) {
      const now = new Date();
      const start = new Date(now.getTime() + 60 * 60 * 1000); // 1 hour from now
      const end = new Date(now.getTime() + 25 * 60 * 60 * 1000); // 25 hours from now
      setStartWindow(toDateTimeLocalString(start));
      setEndWindow(toDateTimeLocalString(end));
    }
  }, [isEditing]);

  // Load existing exam if editing
  useEffect(() => {
    if (!id) return;
    let isMounted = true;
    const fetchExam = async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await api.getExam(id);
        if (isMounted) {
          setTitle(data.title);
          setDescription(data.description || '');
          setDurationMinutes(data.duration_minutes);
          setPassingScore(data.passing_score);
          setMaxAttempts(data.max_attempts);
          setStartWindow(toDateTimeLocalString(new Date(data.start_window)));
          setEndWindow(toDateTimeLocalString(new Date(data.end_window)));
          setRequireRecording(data.require_recording);
          setRequireFaceDetection(data.require_face_detection);
          setRequireFullscreen(Boolean(data.require_fullscreen));
          setAwayWarningSeconds(data.away_warning_seconds ?? 20);
          setEnableLocalDetectionTest(Boolean(data.enable_local_detection_test));
          setLockOnViolation(Boolean(data.lock_on_violation));
          setHasUnlockCode(Boolean(data.has_unlock_code));
          setExamStatus(data.status);

          if (data.status !== ExamStatus.DRAFT) {
            setError('This examination is already published or closed and cannot be edited.');
          }
        }
      } catch (err) {
        if (isMounted) {
          if (err instanceof ApiClientError) {
            setError(err.message);
          } else {
            setError('Failed to load examination.');
          }
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchExam();
    return () => {
      isMounted = false;
    };
  }, [id]);

  const toDateTimeLocalString = (date: Date): string => {
    const pad = (n: number) => n.toString().padStart(2, '0');
    const yyyy = date.getFullYear();
    const MM = pad(date.getMonth() + 1);
    const dd = pad(date.getDate());
    const hh = pad(date.getHours());
    const mm = pad(date.getMinutes());
    return `${yyyy}-${MM}-${dd}T${hh}:${mm}`;
  };

  const validateForm = (): boolean => {
    const errors: Record<string, string> = {};

    if (!title.trim()) {
      errors.title = 'Examination title is required';
    } else if (title.trim().length < 3) {
      errors.title = 'Title must be at least 3 characters long';
    } else if (title.trim().length > 255) {
      errors.title = 'Title cannot exceed 255 characters';
    }

    if (!durationMinutes || durationMinutes < 5 || durationMinutes > 360) {
      errors.durationMinutes = 'Duration must be between 5 and 360 minutes';
    }

    if (passingScore < 0 || passingScore > 100) {
      errors.passingScore = 'Passing score must be between 0% and 100%';
    }

    if (maxAttempts < 1 || maxAttempts > 10) {
      errors.maxAttempts = 'Max attempts must be between 1 and 10';
    }

    if (!startWindow) {
      errors.startWindow = 'Start schedule window is required';
    }

    if (!endWindow) {
      errors.endWindow = 'End schedule window is required';
    }

    if (startWindow && endWindow) {
      const s = new Date(startWindow).getTime();
      const e = new Date(endWindow).getTime();
      if (e <= s) {
        errors.endWindow = 'End schedule window must be strictly after the start window';
      }
    }

    if (awayWarningSeconds < 5 || awayWarningSeconds > 300) {
      errors.awayWarningSeconds = 'Away warning threshold must be between 5 and 300 seconds';
    }

    const trimmedCode = supervisorUnlockCode.trim();
    if (lockOnViolation && !trimmedCode && !hasUnlockCode) {
      errors.supervisorUnlockCode =
        'Supervisor unlock code (4 to 32 characters) is required when lock on violation is enabled';
    } else if (trimmedCode && (trimmedCode.length < 4 || trimmedCode.length > 32)) {
      errors.supervisorUnlockCode = 'Supervisor unlock code must be between 4 and 32 characters';
    }

    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!validateForm()) return;

    try {
      setSaving(true);
      setError(null);

      const trimmedCode = supervisorUnlockCode.trim();
      const payload = {
        title: title.trim(),
        description: description.trim() || undefined,
        duration_minutes: Number(durationMinutes),
        passing_score: Number(passingScore),
        max_attempts: Number(maxAttempts),
        start_window: new Date(startWindow).toISOString(),
        end_window: new Date(endWindow).toISOString(),
        require_recording: requireRecording,
        require_face_detection: requireFaceDetection,
        require_fullscreen: requireFullscreen,
        away_warning_seconds: Number(awayWarningSeconds),
        enable_local_detection_test: enableLocalDetectionTest,
        require_screen_share: requireScreenShare,
        lock_on_violation: lockOnViolation,
        ...(trimmedCode ? { supervisor_unlock_code: trimmedCode } : {}),
      };

      if (isEditing && id) {
        await api.updateExam(id, payload);
        setIsDirty(false);
        navigate(`/instructor/exams/${id}`);
      } else {
        const created = await api.createExam(payload);
        setIsDirty(false);
        navigate(`/instructor/exams/${created.id}/questions`);
      }
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
        if (err.details && typeof err.details === 'object') {
          // If Zod errors returned
          const details = err.details as Array<{ path: string[]; message: string }>;
          if (Array.isArray(details)) {
            const newFieldErrors: Record<string, string> = {};
            details.forEach(d => {
              if (d.path && d.path[0]) {
                newFieldErrors[d.path[0]] = d.message;
              }
            });
            setFieldErrors(newFieldErrors);
          }
        }
      } else {
        setError('An unexpected error occurred while saving the examination.');
      }
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <LoadingSpinner label="Loading examination configuration..." fullScreen />;
  }

  const isLocked = isEditing && examStatus !== ExamStatus.DRAFT;

  return (
    <div className="exam-editor-page" style={{ maxWidth: '800px', margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to="/instructor/exams"
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to Examination List
            </Link>
          </div>
          <h1 className="page-title">
            {isEditing ? 'Edit Examination Settings' : 'Create New Examination'}
          </h1>
          <p className="page-subtitle">
            Configure examination metadata, timing parameters, and proctoring constraints.
          </p>
        </div>
        {isDirty && (
          <span
            style={{
              fontSize: 'var(--font-size-xs)',
              color: 'var(--color-warning)',
              fontWeight: 600,
            }}
          >
            ● Unsaved Changes
          </span>
        )}
      </div>

      {error && (
        <Alert variant="danger" title="Validation or Submission Error">
          {error}
        </Alert>
      )}

      {isLocked && (
        <Alert variant="warning" title="Examination Locked">
          This examination is {examStatus} and cannot be modified. All structural changes are
          frozen.
        </Alert>
      )}

      <form onSubmit={handleSubmit}>
        <Card title="Basic Information" subtitle="Exam identity and course context">
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
            <Input
              label="Examination Title *"
              placeholder="e.g. CS501 Distributed Systems Final Examination"
              value={title}
              disabled={isLocked}
              error={fieldErrors.title}
              onChange={e => {
                setTitle(e.target.value);
                setIsDirty(true);
              }}
            />

            <div className="input-group">
              <label htmlFor="exam-description" className="input-label">
                Instructions & Guidelines
              </label>
              <textarea
                id="exam-description"
                rows={4}
                className="input-field"
                style={{ resize: 'vertical' }}
                placeholder="Enter instructions displayed to students prior to starting the examination..."
                value={description}
                disabled={isLocked}
                onChange={e => {
                  setDescription(e.target.value);
                  setIsDirty(true);
                }}
              />
            </div>
          </div>
        </Card>

        <div style={{ marginTop: 'var(--space-6)' }}>
          <Card title="Timing & Scoring" subtitle="Duration, attempts, and passing criteria">
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: 'var(--space-4)',
              }}
            >
              <Input
                label="Duration (Minutes) *"
                type="number"
                min={5}
                max={360}
                value={durationMinutes}
                disabled={isLocked}
                error={fieldErrors.durationMinutes}
                onChange={e => {
                  setDurationMinutes(parseInt(e.target.value, 10) || 0);
                  setIsDirty(true);
                }}
              />

              <Input
                label="Passing Score (%) *"
                type="number"
                min={0}
                max={100}
                step="0.5"
                value={passingScore}
                disabled={isLocked}
                error={fieldErrors.passingScore}
                onChange={e => {
                  setPassingScore(parseFloat(e.target.value) || 0);
                  setIsDirty(true);
                }}
              />

              <Input
                label="Max Attempts *"
                type="number"
                min={1}
                max={10}
                value={maxAttempts}
                disabled={isLocked}
                error={fieldErrors.maxAttempts}
                onChange={e => {
                  setMaxAttempts(parseInt(e.target.value, 10) || 1);
                  setIsDirty(true);
                }}
              />
            </div>
          </Card>
        </div>

        <div style={{ marginTop: 'var(--space-6)' }}>
          <Card title="Scheduling Window" subtitle="Defines when students can initiate attempts">
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))',
                gap: 'var(--space-4)',
              }}
            >
              <Input
                label="Start Window (Local Time) *"
                type="datetime-local"
                value={startWindow}
                disabled={isLocked}
                error={fieldErrors.startWindow}
                onChange={e => {
                  setStartWindow(e.target.value);
                  setIsDirty(true);
                }}
              />

              <Input
                label="End Window (Local Time) *"
                type="datetime-local"
                value={endWindow}
                disabled={isLocked}
                error={fieldErrors.endWindow}
                onChange={e => {
                  setEndWindow(e.target.value);
                  setIsDirty(true);
                }}
              />
            </div>
          </Card>
        </div>

        <div style={{ marginTop: 'var(--space-6)' }}>
          <Card
            title="Anti-Cheat & Proctoring Rules"
            subtitle="Automated behavioral monitoring requirements"
          >
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  cursor: isLocked ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={requireFullscreen}
                  disabled={isLocked}
                  onChange={e => {
                    setRequireFullscreen(e.target.checked);
                    setIsDirty(true);
                  }}
                  style={{ width: '18px', height: '18px' }}
                />
                <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
                  Require Fullscreen Mode (Blocks Questions Until Fullscreen &amp; Logs Exits)
                </span>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  cursor: isLocked ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={requireRecording}
                  disabled={isLocked}
                  onChange={e => {
                    setRequireRecording(e.target.checked);
                    setIsDirty(true);
                  }}
                  style={{ width: '18px', height: '18px' }}
                />
                <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
                  Require Continuous Webcam & Microphone Recording
                </span>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  cursor: isLocked ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={requireFaceDetection}
                  disabled={isLocked}
                  onChange={e => {
                    setRequireFaceDetection(e.target.checked);
                    setIsDirty(true);
                  }}
                  style={{ width: '18px', height: '18px' }}
                />
                <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
                  Require Real-time Face Presence Detection
                </span>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  cursor: isLocked ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={enableLocalDetectionTest}
                  disabled={isLocked}
                  onChange={e => {
                    setEnableLocalDetectionTest(e.target.checked);
                    setIsDirty(true);
                  }}
                  style={{ width: '18px', height: '18px' }}
                />
                <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
                  Enable Local On-Device Detection Test (No Video Recording or Upload)
                </span>
              </label>

              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  cursor: isLocked ? 'not-allowed' : 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={lockOnViolation}
                  disabled={isLocked}
                  onChange={e => {
                    setLockOnViolation(e.target.checked);
                    setIsDirty(true);
                  }}
                  style={{ width: '18px', height: '18px' }}
                />
                <span style={{ fontSize: 'var(--font-size-sm)', fontWeight: 600 }}>
                  Lock Exam on Phone / Page-Leave Violation (Requires Supervisor Code)
                </span>
              </label>

              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
                  gap: 'var(--space-4)',
                  alignItems: 'end',
                  marginTop: 'var(--space-2)',
                }}
              >
                <Input
                  label="Away Warning Threshold (Seconds)"
                  type="number"
                  min={5}
                  max={300}
                  value={awayWarningSeconds}
                  disabled={isLocked}
                  error={fieldErrors.awayWarningSeconds}
                  helperText="Triggers an alert when a student leaves the tab for this duration"
                  onChange={e => {
                    setAwayWarningSeconds(parseInt(e.target.value, 10) || 20);
                    setIsDirty(true);
                  }}
                />
                <Input
                  label="Supervisor Unlock Code"
                  type={showUnlockCode ? 'text' : 'password'}
                  autoComplete="new-password"
                  placeholder={hasUnlockCode ? 'Leave blank to keep current' : '4 to 32 characters'}
                  value={supervisorUnlockCode}
                  disabled={isLocked}
                  error={fieldErrors.supervisorUnlockCode}
                  helperText={
                    hasUnlockCode
                      ? 'Unlock code is already configured. Leave blank to keep current.'
                      : 'Hashed securely with Argon2id. Required to unlock locked attempts.'
                  }
                  onChange={e => {
                    setSupervisorUnlockCode(e.target.value);
                    setIsDirty(true);
                  }}
                  rightElement={
                    <button
                      type="button"
                      className="input-suffix-btn"
                      aria-label={showUnlockCode ? 'Hide unlock code' : 'Show unlock code'}
                      aria-pressed={showUnlockCode}
                      disabled={isLocked}
                      onClick={() => setShowUnlockCode(prev => !prev)}
                    >
                      {showUnlockCode ? 'Hide' : 'Show'}
                    </button>
                  }
                />
              </div>

              <div
                style={{
                  marginTop: 'var(--space-2)',
                  padding: 'var(--space-3)',
                  borderRadius: 'var(--radius-md)',
                  backgroundColor: 'var(--color-bg)',
                  border: '1px solid var(--color-border)',
                  fontSize: 'var(--font-size-xs)',
                  color: 'var(--color-text-secondary)',
                  lineHeight: 1.5,
                }}
              >
                <strong>Institutional DPO Privacy Gate Governance:</strong> Live webcam and
                microphone capture only activates during student attempts when the System
                Administrator has recorded formal University Data Protection Officer (DPO) and
                Academic Senate privacy gate approval in Recording Governance. When pending
                ratification, attempts proceed safely using zero-payload behavioral telemetry.
              </div>
            </div>
          </Card>
        </div>

        <div
          style={{
            display: 'flex',
            justifyContent: 'flex-end',
            gap: 'var(--space-3)',
            marginTop: 'var(--space-8)',
          }}
        >
          <Button variant="outline" type="button" onClick={() => navigate('/instructor/exams')}>
            Cancel
          </Button>
          {!isLocked && (
            <Button variant="primary" type="submit" isLoading={saving}>
              {isEditing ? 'Save Changes' : 'Create & Proceed to Questions →'}
            </Button>
          )}
        </div>
      </form>
    </div>
  );
};
