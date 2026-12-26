import React, { useEffect, useState } from 'react';
import { useParams, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import { SubmissionReceipt, ExamAttemptStatus } from '@safe-exam/shared';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Icon } from '../../components/common/Icon.js';

export const ExamCompletionPage: React.FC = () => {
  const { attemptId } = useParams<{ examId: string; attemptId: string }>();
  const location = useLocation();
  const navigate = useNavigate();

  // Try to use receipt passed in location.state
  const [receipt, setReceipt] = useState<SubmissionReceipt | null>(
    (location.state as { receipt?: SubmissionReceipt })?.receipt || null
  );
  const [isLoading, setIsLoading] = useState(!receipt);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (receipt || !attemptId) return;

    const fetchReceipt = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const data = await api.getSubmissionReceipt(attemptId);
        setReceipt(data);
      } catch (err) {
        if (err instanceof ApiClientError) {
          setError(err.message);
        } else {
          setError('Failed to load submission confirmation receipt.');
        }
      } finally {
        setIsLoading(false);
      }
    };

    void fetchReceipt();
  }, [attemptId, receipt]);

  const formatDate = (isoStr: string) => {
    return new Date(isoStr).toLocaleString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
  };

  if (isLoading) {
    return (
      <div style={{ display: 'flex', justifyContent: 'center', padding: '6rem 0' }}>
        <LoadingSpinner label="Loading submission receipt..." />
      </div>
    );
  }

  if (error && !receipt) {
    return (
      <div style={{ maxWidth: '650px', margin: '3rem auto', padding: '0 1rem' }}>
        <Alert variant="danger">{error}</Alert>
        <div style={{ marginTop: '1.5rem', textAlign: 'center' }}>
          <Button variant="primary" onClick={() => navigate('/student/dashboard')}>
            Return to Dashboard
          </Button>
        </div>
      </div>
    );
  }

  if (!receipt) return null;

  const isAutoSubmitted = receipt.status === ExamAttemptStatus.AUTO_SUBMITTED;

  return (
    <div style={{ padding: '2rem 1rem' }}>
      <div className="receipt-card">
        {/* Success Icon Badge */}
        <div
          style={{
            width: '64px',
            height: '64px',
            borderRadius: '50%',
            backgroundColor: isAutoSubmitted
              ? 'var(--color-warning-bg)'
              : 'var(--color-success-bg)',
            color: isAutoSubmitted ? 'var(--color-warning)' : 'var(--color-success)',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: '2rem',
            margin: '0 auto 1.5rem auto',
          }}
        >
          {isAutoSubmitted ? <Icon name="clock" size={28} /> : <Icon name="check" size={28} />}
        </div>

        <h1 style={{ fontSize: '1.875rem', fontWeight: 800, color: 'var(--color-text-primary)' }}>
          {isAutoSubmitted ? 'Examination Concluded' : 'Examination Submitted Successfully'}
        </h1>
        <p style={{ color: 'var(--color-text-muted)', marginTop: '0.5rem', fontSize: '1rem' }}>
          {isAutoSubmitted
            ? 'Your allocated examination time expired. All saved answers have been finalized.'
            : 'Your answers have been securely recorded and finalized in the database.'}
        </p>

        {/* Receipt Box */}
        <div
          style={{
            backgroundColor: 'var(--color-bg)',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--color-border)',
            padding: '1.5rem',
            marginTop: '2rem',
            marginBottom: '2rem',
            textAlign: 'left',
          }}
        >
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.25rem 0.75rem',
              marginBottom: '0.75rem',
              fontSize: '0.9375rem',
            }}
          >
            <span style={{ color: 'var(--color-text-muted)' }}>Examination:</span>
            <strong style={{ color: 'var(--color-text-primary)' }}>{receipt.exam_title}</strong>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.25rem 0.75rem',
              marginBottom: '0.75rem',
              fontSize: '0.9375rem',
            }}
          >
            <span style={{ color: 'var(--color-text-muted)' }}>Attempt:</span>
            <strong style={{ color: 'var(--color-text-primary)' }}>
              #{receipt.attempt_number}
            </strong>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.25rem 0.75rem',
              marginBottom: '0.75rem',
              fontSize: '0.9375rem',
            }}
          >
            <span style={{ color: 'var(--color-text-muted)' }}>Final Status:</span>
            <strong
              style={{
                color: isAutoSubmitted ? 'var(--color-warning-text)' : 'var(--color-success-text)',
              }}
            >
              {isAutoSubmitted ? 'Auto-Submitted (Expired)' : 'Manually Submitted'}
            </strong>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.25rem 0.75rem',
              marginBottom: '0.75rem',
              fontSize: '0.9375rem',
            }}
          >
            <span style={{ color: 'var(--color-text-muted)' }}>Recorded Timestamp:</span>
            <strong style={{ color: 'var(--color-text-primary)' }}>
              {formatDate(receipt.submitted_at)}
            </strong>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.25rem 0.75rem',
              marginBottom: '0.75rem',
              fontSize: '0.9375rem',
            }}
          >
            <span style={{ color: 'var(--color-text-muted)' }}>Questions Answered:</span>
            <strong style={{ color: 'var(--color-text-primary)' }}>
              {receipt.answered_count} of {receipt.total_questions}
            </strong>
          </div>
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              flexWrap: 'wrap',
              gap: '0.25rem 0.75rem',
              borderTop: '1px solid var(--color-border)',
              paddingTop: '0.75rem',
              fontSize: '0.8125rem',
            }}
          >
            <span style={{ color: 'var(--color-text-muted)' }}>Reference ID:</span>
            <code style={{ fontSize: '0.75rem', color: 'var(--color-text-secondary)' }}>
              {receipt.attempt_id}
            </code>
          </div>
        </div>

        {/* Academic Integrity Notice */}
        <Alert variant="info" style={{ marginBottom: '2rem', textAlign: 'left' }}>
          <strong>Assessment Results: </strong>
          Detailed scoring and assessment feedback will be published by the course instructor
          following official institutional review.
        </Alert>

        {/* Back Action */}
        <Button
          variant="primary"
          style={{ width: '100%', padding: '0.875rem' }}
          onClick={() => navigate('/student/dashboard')}
        >
          Return to Student Dashboard
        </Button>
      </div>
    </div>
  );
};
