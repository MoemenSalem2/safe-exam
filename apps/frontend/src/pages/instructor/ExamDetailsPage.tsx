import React, { useEffect, useState, useCallback } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import { ExamEntity, ExamStatus } from '@safe-exam/shared';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';

export const ExamDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [exam, setExam] = useState<ExamEntity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Modals
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [publishing, setPublishing] = useState(false);

  const [showCloseModal, setShowCloseModal] = useState(false);
  const [closing, setClosing] = useState(false);

  const loadExam = useCallback(async () => {
    if (!id) return;
    try {
      setLoading(true);
      setError(null);
      const data = await api.getExam(id);
      setExam(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load examination details.');
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadExam();
  }, [loadExam]);

  const handlePublish = async () => {
    if (!id) return;
    try {
      setPublishing(true);
      setError(null);
      await api.publishExam(id);
      setActionSuccess('Examination published successfully. Structure is now frozen.');
      setShowPublishModal(false);
      await loadExam();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to publish examination.');
      }
    } finally {
      setPublishing(false);
    }
  };

  const handleClose = async () => {
    if (!id) return;
    try {
      setClosing(true);
      setError(null);
      await api.closeExam(id);
      setActionSuccess('Examination closed. No further student attempts will be permitted.');
      setShowCloseModal(false);
      await loadExam();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to close examination.');
      }
    } finally {
      setClosing(false);
    }
  };

  if (loading) {
    return <LoadingSpinner label="Loading examination details..." fullScreen />;
  }

  if (!exam) {
    return (
      <div style={{ maxWidth: '800px', margin: 'var(--space-8) auto' }}>
        <Alert variant="danger" title="Error">
          {error || 'Examination not found.'}
        </Alert>
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Button variant="outline" onClick={() => navigate('/instructor/exams')}>
            Back to Examination List
          </Button>
        </div>
      </div>
    );
  }

  const isDraft = exam.status === ExamStatus.DRAFT;
  const isPublished = exam.status === ExamStatus.PUBLISHED;
  const isClosed = exam.status === ExamStatus.CLOSED;

  return (
    <div className="exam-details-page" style={{ maxWidth: '1000px', margin: '0 auto' }}>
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
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              flexWrap: 'wrap',
              gap: 'var(--space-3)',
            }}
          >
            <h1 className="page-title">{exam.title}</h1>
            <Badge variant={isPublished ? 'success' : isClosed ? 'neutral' : 'warning'}>
              {exam.status}
            </Badge>
          </div>
          <p className="page-subtitle">
            Author: {exam.instructor_name || 'Course Instructor'} &bull; Created:{' '}
            {new Date(exam.created_at).toLocaleDateString()}
          </p>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`/instructor/exams/${id}/preview`)}
          >
            Preview Exam
          </Button>

          {isDraft && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/instructor/exams/${id}/edit`)}
              >
                Edit Settings
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/instructor/exams/${id}/questions`)}
              >
                Manage Questions
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/instructor/exams/${id}/assignments`)}
              >
                Assign Students
              </Button>
              <Button variant="primary" size="sm" onClick={() => setShowPublishModal(true)}>
                Publish Exam
              </Button>
            </>
          )}

          {isPublished && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/instructor/exams/${id}/assignments`)}
              >
                Assign Students
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/instructor/grading/exams/${id}`)}
              >
                Gradebook &amp; Results
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/instructor/exams/${id}/integrity`)}
              >
                Integrity Review
              </Button>
              <Button variant="warning" size="sm" onClick={() => setShowCloseModal(true)}>
                Close Exam
              </Button>
            </>
          )}

          {isClosed && (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/instructor/exams/${id}/assignments`)}
              >
                View Enrolled Students
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => navigate(`/instructor/grading/exams/${id}`)}
              >
                Gradebook &amp; Results
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => navigate(`/instructor/exams/${id}/integrity`)}
              >
                Integrity Review
              </Button>
            </>
          )}
        </div>
      </div>

      {actionSuccess && (
        <Alert
          variant="success"
          title="Success"
          dismissible
          onDismiss={() => setActionSuccess(null)}
        >
          {actionSuccess}
        </Alert>
      )}

      {error && (
        <Alert variant="danger" title="Error" dismissible onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {/* Primary Metrics Grid */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Card title="Assessment Scope" subtitle="Questions & Total Score">
          <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-primary)' }}>
            {exam.question_count}{' '}
            <span
              style={{
                fontSize: 'var(--font-size-sm)',
                fontWeight: 500,
                color: 'var(--color-text-secondary)',
              }}
            >
              questions
            </span>
          </div>
          <div
            style={{
              fontSize: 'var(--font-size-sm)',
              color: 'var(--color-text-muted)',
              marginTop: 'var(--space-1)',
            }}
          >
            Total Marks: <strong>{exam.total_points?.toFixed(1) || '0.0'} pts</strong>
          </div>
        </Card>

        <Card title="Time & Benchmark" subtitle="Duration & Passing Criteria">
          <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>
            {exam.duration_minutes}{' '}
            <span
              style={{
                fontSize: 'var(--font-size-sm)',
                fontWeight: 500,
                color: 'var(--color-text-secondary)',
              }}
            >
              minutes
            </span>
          </div>
          <div
            style={{
              fontSize: 'var(--font-size-sm)',
              color: 'var(--color-text-muted)',
              marginTop: 'var(--space-1)',
            }}
          >
            Passing Score: <strong>{exam.passing_score}%</strong> &bull; Max Attempts:{' '}
            <strong>{exam.max_attempts}</strong>
          </div>
        </Card>

        <Card title="Enrollment" subtitle="Authorized Candidate Pool">
          <div style={{ fontSize: '1.75rem', fontWeight: 700, color: 'var(--color-text-primary)' }}>
            {exam.assigned_students_count}{' '}
            <span
              style={{
                fontSize: 'var(--font-size-sm)',
                fontWeight: 500,
                color: 'var(--color-text-secondary)',
              }}
            >
              students
            </span>
          </div>
          <div
            style={{
              fontSize: 'var(--font-size-sm)',
              color: 'var(--color-text-muted)',
              marginTop: 'var(--space-1)',
            }}
          >
            <Link
              to={`/instructor/exams/${id}/assignments`}
              style={{ color: 'var(--color-primary)', textDecoration: 'none' }}
            >
              Manage Enrollment &rarr;
            </Link>
          </div>
        </Card>

        <Card title="Proctoring Shield" subtitle="Automated Monitoring">
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-1)',
              marginTop: 'var(--space-1)',
            }}
          >
            <div style={{ fontSize: 'var(--font-size-sm)' }}>
              Webcam:{' '}
              <Badge variant={exam.require_recording ? 'success' : 'neutral'}>
                {exam.require_recording ? 'Active' : 'Disabled'}
              </Badge>
            </div>
            <div style={{ fontSize: 'var(--font-size-sm)' }}>
              Face Tracking:{' '}
              <Badge variant={exam.require_face_detection ? 'success' : 'neutral'}>
                {exam.require_face_detection ? 'Active' : 'Disabled'}
              </Badge>
            </div>
            <div style={{ fontSize: 'var(--font-size-sm)' }}>
              Local Test Detection:{' '}
              <Badge variant={exam.enable_local_detection_test ? 'primary' : 'neutral'}>
                {exam.enable_local_detection_test ? 'Enabled (No Rec)' : 'Off'}
              </Badge>
            </div>
            <div style={{ fontSize: 'var(--font-size-sm)' }}>
              In-Tab Screen Share: <Badge variant="danger">Blocked During Exam</Badge>
            </div>
            <div style={{ fontSize: 'var(--font-size-sm)' }}>
              Lock on Violation:{' '}
              <Badge variant={exam.lock_on_violation ? 'danger' : 'neutral'}>
                {exam.lock_on_violation ? 'Active' : 'Off'}
              </Badge>
            </div>
            <div style={{ fontSize: 'var(--font-size-sm)' }}>
              Unlock Code:{' '}
              <Badge variant={exam.has_unlock_code ? 'success' : 'neutral'}>
                {exam.has_unlock_code ? 'Configured' : 'Not Set'}
              </Badge>
            </div>
          </div>
        </Card>
      </div>

      {/* Description & Scheduling Details */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(350px, 100%), 1fr))',
          gap: 'var(--space-6)',
          marginBottom: 'var(--space-8)',
        }}
      >
        <Card title="Schedule Window" subtitle="Official testing timeline">
          <div
            style={{
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-3)',
              fontSize: 'var(--font-size-sm)',
            }}
          >
            <div>
              <span style={{ color: 'var(--color-text-muted)' }}>
                Start Window (Earliest Attempt):
              </span>
              <div style={{ fontWeight: 600 }}>{new Date(exam.start_window).toLocaleString()}</div>
            </div>
            <div>
              <span style={{ color: 'var(--color-text-muted)' }}>
                End Window (Latest Attempt Deadline):
              </span>
              <div style={{ fontWeight: 600 }}>{new Date(exam.end_window).toLocaleString()}</div>
            </div>
          </div>
        </Card>

        <Card title="Instructions & Candidate Notice" subtitle="Displayed prior to attempt start">
          <p
            style={{
              fontSize: 'var(--font-size-sm)',
              color: 'var(--color-text-secondary)',
              whiteSpace: 'pre-line',
            }}
          >
            {exam.description || 'No special instructions configured for this examination.'}
          </p>
        </Card>
      </div>

      <Modal
        isOpen={showPublishModal}
        onClose={() => {
          if (!publishing) setShowPublishModal(false);
        }}
        title="Publish Examination"
        closeOnBackdrop={!publishing}
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setShowPublishModal(false)}
              disabled={publishing}
            >
              Cancel
            </Button>
            <Button variant="primary" onClick={handlePublish} isLoading={publishing}>
              Confirm Publication
            </Button>
          </>
        }
      >
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
          Are you sure you want to publish <strong>"{exam.title}"</strong>?
        </p>
        <Alert variant="warning" title="Irreversible Structural Lock" style={{ marginBottom: 0 }}>
          Publishing will permanently lock the questions, options, duration, and scoring. Enrolled
          students will be able to take the exam once the start window opens.
        </Alert>
      </Modal>

      <Modal
        isOpen={showCloseModal}
        onClose={() => {
          if (!closing) setShowCloseModal(false);
        }}
        title="Close Examination"
        closeOnBackdrop={!closing}
        footer={
          <>
            <Button variant="outline" onClick={() => setShowCloseModal(false)} disabled={closing}>
              Cancel
            </Button>
            <Button variant="warning" onClick={handleClose} isLoading={closing}>
              Confirm Closure
            </Button>
          </>
        }
      >
        <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
          Are you sure you want to close <strong>"{exam.title}"</strong> immediately?
        </p>
        <Alert variant="warning" title="Testing Window Termination" style={{ marginBottom: 0 }}>
          This will immediately set the end window to the current server timestamp. No new candidate
          attempts can be initiated.
        </Alert>
      </Modal>
    </div>
  );
};
