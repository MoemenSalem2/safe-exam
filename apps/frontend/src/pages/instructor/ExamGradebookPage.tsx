import React, { useEffect, useState, useCallback } from 'react';
import { useParams, useNavigate, Link } from 'react-router-dom';
import {
  ExamGradebookResponse,
  GradingStatus,
  PublicationReadinessSummary,
} from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';

export const ExamGradebookPage: React.FC = () => {
  const { examId } = useParams<{ examId: string }>();
  const navigate = useNavigate();

  const [gradebook, setGradebook] = useState<ExamGradebookResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  // Filters & Pagination
  const [search, setSearch] = useState('');
  const [gradingFilter, setGradingFilter] = useState<string>('all');
  const [publishedFilter, setPublishedFilter] = useState<'all' | 'published' | 'unpublished'>(
    'all'
  );
  const [page, setPage] = useState(1);

  // Publish Modal State
  const [showPublishModal, setShowPublishModal] = useState(false);
  const [pubSummary, setPubSummary] = useState<PublicationReadinessSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [allowSolutionReview, setAllowSolutionReview] = useState(false);
  const [confirmPublish, setConfirmPublish] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishError, setPublishError] = useState<string | null>(null);
  const [exportingCsv, setExportingCsv] = useState(false);

  const handleExportCsv = async () => {
    if (!examId || exportingCsv) return;
    setExportingCsv(true);
    setError(null);
    try {
      await api.exportGradebookCsv(examId);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to export gradebook CSV.');
    } finally {
      setExportingCsv(false);
    }
  };

  const loadGradebook = useCallback(async () => {
    if (!examId) return;
    try {
      setLoading(true);
      setError(null);
      const data = await api.getExamGradebook(examId, {
        search: search.trim() || undefined,
        grading_status: gradingFilter as 'all' | GradingStatus,
        published: publishedFilter,
        page,
        limit: 20,
      });
      setGradebook(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load examination gradebook.');
      }
    } finally {
      setLoading(false);
    }
  }, [examId, search, gradingFilter, publishedFilter, page]);

  useEffect(() => {
    void loadGradebook();
  }, [loadGradebook]);

  const openPublishModal = async () => {
    if (!examId) return;
    setShowPublishModal(true);
    setConfirmPublish(false);
    setPublishError(null);
    try {
      setLoadingSummary(true);
      const summary = await api.getPublicationSummary(examId);
      setPubSummary(summary);
      setAllowSolutionReview(summary.allow_solution_review);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setPublishError(err.message);
      } else {
        setPublishError('Failed to inspect result publication readiness.');
      }
    } finally {
      setLoadingSummary(false);
    }
  };

  const handlePublishResults = async () => {
    if (!examId || !confirmPublish) return;
    try {
      setPublishing(true);
      setPublishError(null);
      const res = await api.publishExamResults(examId, {
        allow_solution_review: allowSolutionReview,
        confirm: true,
      });
      setSuccessMessage(
        `Results published for ${res.published_attempt_count} examination attempt(s).`
      );
      setShowPublishModal(false);
      await loadGradebook();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setPublishError(err.message);
      } else {
        setPublishError('Failed to publish examination results.');
      }
    } finally {
      setPublishing(false);
    }
  };

  const renderGradingBadge = (status: GradingStatus) => {
    switch (status) {
      case GradingStatus.GRADED:
        return <Badge variant="success">GRADED</Badge>;
      case GradingStatus.AUTO_GRADED:
        return <Badge variant="primary">AUTO_GRADED</Badge>;
      case GradingStatus.IN_PROGRESS:
        return <Badge variant="warning">IN_PROGRESS</Badge>;
      case GradingStatus.PENDING_MANUAL:
        return <Badge variant="warning">PENDING_MANUAL</Badge>;
      default:
        return <Badge variant="neutral">{status}</Badge>;
    }
  };

  if (loading && !gradebook) {
    return <LoadingSpinner label="Loading examination gradebook..." fullScreen />;
  }

  return (
    <div style={{ maxWidth: '1200px', margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to="/instructor/grading"
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to Grading Overview
            </Link>
          </div>
          <h1 className="page-title">{gradebook?.exam.title || 'Exam Gradebook'}</h1>
          <p className="page-subtitle">
            Total Marks: <strong>{gradebook?.exam.total_points.toFixed(1) || '0.0'}</strong> &bull;
            Passing Score: <strong>{gradebook?.exam.passing_score || 0}%</strong>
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
            onClick={() => navigate(`/instructor/exams/${examId}/integrity`)}
          >
            Integrity Review
          </Button>
          <Button
            variant="outline"
            size="sm"
            isLoading={exportingCsv}
            disabled={exportingCsv}
            onClick={() => void handleExportCsv()}
          >
            Export CSV
          </Button>
          <Button variant="primary" size="sm" onClick={openPublishModal}>
            Publish Results
          </Button>
        </div>
      </div>

      {successMessage && (
        <Alert
          variant="success"
          title="Results Published"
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

      {gradebook && (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
              gap: 'var(--space-4)',
              marginBottom: 'var(--space-6)',
            }}
          >
            <Card title="Submitted">
              <div style={{ fontSize: '1.5rem', fontWeight: 800 }}>
                {gradebook.summary.total_submitted}
              </div>
            </Card>
            <Card title="Graded Complete">
              <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-success)' }}>
                {gradebook.summary.graded_count}
              </div>
            </Card>
            <Card title="Pending Manual">
              <div
                style={{
                  fontSize: '1.5rem',
                  fontWeight: 800,
                  color:
                    gradebook.summary.pending_manual_count > 0
                      ? 'var(--color-warning)'
                      : 'var(--color-text-primary)',
                }}
              >
                {gradebook.summary.pending_manual_count}
              </div>
            </Card>
            <Card title="Average Score">
              <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                {gradebook.summary.average_score !== null
                  ? `${gradebook.summary.average_score.toFixed(2)} pts (${gradebook.summary.average_percentage?.toFixed(1)}%)`
                  : 'N/A'}
              </div>
            </Card>
            <Card title="Pass Rate">
              <div style={{ fontSize: '1.5rem', fontWeight: 800 }}>
                {gradebook.summary.pass_rate !== null
                  ? `${gradebook.summary.pass_rate.toFixed(1)}%`
                  : 'N/A'}
              </div>
            </Card>
          </div>

          <Card
            title="Student Attempt Gradebook"
            subtitle={`Published Results: ${gradebook.summary.published_count} of ${gradebook.summary.total_submitted}`}
          >
            <div
              style={{
                display: 'flex',
                gap: 'var(--space-3)',
                flexWrap: 'wrap',
                marginBottom: 'var(--space-4)',
              }}
            >
              <input
                type="text"
                className="input-field"
                style={{ flex: '1 1 240px' }}
                aria-label="Search student name or email"
                placeholder="Search student name or email..."
                value={search}
                onChange={e => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
              />
              <select
                className="input-field"
                style={{ width: '200px' }}
                aria-label="Filter by grading status"
                value={gradingFilter}
                onChange={e => {
                  setGradingFilter(e.target.value);
                  setPage(1);
                }}
              >
                <option value="all">All Grading Statuses</option>
                <option value="PENDING_MANUAL">Pending Manual</option>
                <option value="IN_PROGRESS">Grading In Progress</option>
                <option value="AUTO_GRADED">Auto-Graded</option>
                <option value="GRADED">Graded</option>
              </select>
              <select
                className="input-field"
                style={{ width: '180px' }}
                aria-label="Filter by publication status"
                value={publishedFilter}
                onChange={e => {
                  setPublishedFilter(e.target.value as 'all' | 'published' | 'unpublished');
                  setPage(1);
                }}
              >
                <option value="all">All Publication States</option>
                <option value="published">Published Only</option>
                <option value="unpublished">Unpublished Only</option>
              </select>
            </div>

            {gradebook.attempts.length === 0 ? (
              <p style={{ color: 'var(--color-text-muted)', padding: 'var(--space-6) 0' }}>
                No submitted attempts match the active filters.
              </p>
            ) : (
              <div className="table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Student</th>
                      <th>Attempt</th>
                      <th>Grading</th>
                      <th>Auto / Manual</th>
                      <th>Total Score</th>
                      <th>Outcome</th>
                      <th>Publication</th>
                      <th style={{ textAlign: 'right' }}>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gradebook.attempts.map(row => (
                      <tr key={row.attempt_id}>
                        <td>
                          <div style={{ fontWeight: 700 }}>{row.student_name}</div>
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
                          #{row.attempt_number} &bull;{' '}
                          <span style={{ fontSize: 'var(--font-size-xs)' }}>
                            {row.attempt_status}
                          </span>
                        </td>
                        <td>
                          {renderGradingBadge(row.grading_status)}
                          {row.pending_manual_questions > 0 && (
                            <div
                              style={{
                                fontSize: 'var(--font-size-xs)',
                                color: 'var(--color-warning)',
                                marginTop: '0.2rem',
                              }}
                            >
                              {row.pending_manual_questions} question(s) ungraded
                            </div>
                          )}
                        </td>
                        <td className="tabular-nums">
                          {row.auto_graded_score.toFixed(2)} / {row.manual_graded_score.toFixed(2)}
                        </td>
                        <td className="tabular-nums" style={{ fontWeight: 700 }}>
                          {row.total_score.toFixed(2)} / {row.max_possible_score.toFixed(2)} (
                          {row.percentage_score.toFixed(1)}%)
                        </td>
                        <td>
                          <Badge variant={row.is_passed ? 'success' : 'danger'}>
                            {row.is_passed ? 'PASS' : 'FAIL'}
                          </Badge>
                        </td>
                        <td>
                          {row.is_result_published ? (
                            <Badge variant="success">Published</Badge>
                          ) : (
                            <Badge variant="neutral">Unpublished</Badge>
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <Button
                            variant="primary"
                            size="sm"
                            style={{ whiteSpace: 'nowrap' }}
                            onClick={() =>
                              navigate(`/instructor/grading/attempts/${row.attempt_id}`)
                            }
                          >
                            Grade / Review
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {gradebook.total > gradebook.limit && (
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
                  Page {gradebook.page} &bull; {gradebook.total} total submitted attempt(s)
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
                    disabled={page * gradebook.limit >= gradebook.total}
                    onClick={() => setPage(p => p + 1)}
                  >
                    Next
                  </Button>
                </div>
              </div>
            )}
          </Card>
        </>
      )}

      <Modal
        isOpen={showPublishModal}
        onClose={() => {
          if (!publishing) setShowPublishModal(false);
        }}
        title="Publish Examination Results"
        maxWidth="580px"
        closeOnBackdrop={!publishing}
        footer={
          !loadingSummary ? (
            <>
              <Button
                variant="outline"
                onClick={() => setShowPublishModal(false)}
                disabled={publishing}
              >
                Cancel
              </Button>
              <Button
                variant="primary"
                disabled={!pubSummary?.can_publish || !confirmPublish}
                isLoading={publishing}
                onClick={handlePublishResults}
              >
                Confirm &amp; Publish Results
              </Button>
            </>
          ) : undefined
        }
      >
        {loadingSummary ? (
          <LoadingSpinner label="Checking grading completeness..." />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
            {publishError && <Alert variant="danger">{publishError}</Alert>}

            {pubSummary && (
              <>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr',
                    gap: 'var(--space-3)',
                    background: 'var(--color-bg)',
                    padding: 'var(--space-4)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-border)',
                    fontSize: 'var(--font-size-sm)',
                  }}
                >
                  <div>
                    Submitted Attempts:{' '}
                    <strong className="tabular-nums">{pubSummary.total_submitted_attempts}</strong>
                  </div>
                  <div>
                    Ready to Publish:{' '}
                    <strong className="tabular-nums">{pubSummary.graded_ready_count}</strong>
                  </div>
                  <div>
                    Already Published:{' '}
                    <strong className="tabular-nums">{pubSummary.already_published_count}</strong>
                  </div>
                  <div>
                    Blocked (Pending Manual):{' '}
                    <strong className="tabular-nums">
                      {pubSummary.blocked_pending_manual_count}
                    </strong>
                  </div>
                </div>

                {pubSummary.blockers.length > 0 && (
                  <Alert variant="warning" title="Publication Blocked">
                    <ul style={{ margin: 0, paddingLeft: '1.25rem' }}>
                      {pubSummary.blockers.map((b, i) => (
                        <li key={i}>{b}</li>
                      ))}
                    </ul>
                  </Alert>
                )}

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    fontSize: 'var(--font-size-sm)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={allowSolutionReview}
                    onChange={e => setAllowSolutionReview(e.target.checked)}
                  />
                  <span>
                    Allow students to review correct answer keys and explanations after publication
                  </span>
                </label>

                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    fontSize: 'var(--font-size-sm)',
                    cursor: 'pointer',
                    fontWeight: 600,
                  }}
                >
                  <input
                    type="checkbox"
                    checked={confirmPublish}
                    onChange={e => setConfirmPublish(e.target.checked)}
                  />
                  <span>
                    Confirm publishing official scores to all graded students for this exam
                  </span>
                </label>
              </>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};
