import React, { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import { ExamEntity, ExamStatus } from '@safe-exam/shared';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Input } from '../../components/common/Input.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Modal } from '../../components/common/Modal.js';

export const ExamListPage: React.FC = () => {
  const navigate = useNavigate();
  const [exams, setExams] = useState<ExamEntity[]>([]);
  const [stats, setStats] = useState<{
    total: number;
    draft_count: number;
    published_count: number;
    closed_count: number;
  }>({ total: 0, draft_count: 0, published_count: 0, closed_count: 0 });

  const [activeTab, setActiveTab] = useState<'all' | 'DRAFT' | 'PUBLISHED' | 'CLOSED'>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [currentPage, setCurrentPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Modal Dialogs
  const [examToDelete, setExamToDelete] = useState<ExamEntity | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [examToPublish, setExamToPublish] = useState<ExamEntity | null>(null);
  const [isPublishing, setIsPublishing] = useState(false);
  const [examToClose, setExamToClose] = useState<ExamEntity | null>(null);
  const [isClosing, setIsClosing] = useState(false);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Debounce search
  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(searchQuery);
      setCurrentPage(1);
    }, 300);
    return () => clearTimeout(handler);
  }, [searchQuery]);

  const loadExams = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const res = await api.getExams({
        status: activeTab,
        search: debouncedSearch,
        page: currentPage,
        limit: 10,
      });
      setExams(res.exams);
      setStats(res.stats);
      setTotalPages(res.pagination.total_pages);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to retrieve examinations from the server.');
      }
    } finally {
      setLoading(false);
    }
  }, [activeTab, debouncedSearch, currentPage]);

  useEffect(() => {
    loadExams();
  }, [loadExams]);

  const handleDelete = async () => {
    if (!examToDelete) return;
    try {
      setIsDeleting(true);
      setError(null);
      await api.deleteExam(examToDelete.id);
      setActionSuccess(`Draft examination "${examToDelete.title}" deleted successfully.`);
      setExamToDelete(null);
      await loadExams();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to delete draft examination.');
      }
    } finally {
      setIsDeleting(false);
    }
  };

  const handlePublish = async () => {
    if (!examToPublish) return;
    try {
      setIsPublishing(true);
      setError(null);
      await api.publishExam(examToPublish.id);
      setActionSuccess(`Examination "${examToPublish.title}" has been published successfully.`);
      setExamToPublish(null);
      await loadExams();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to publish examination.');
      }
    } finally {
      setIsPublishing(false);
    }
  };

  const handleClose = async () => {
    if (!examToClose) return;
    try {
      setIsClosing(true);
      setError(null);
      await api.closeExam(examToClose.id);
      setActionSuccess(`Examination "${examToClose.title}" has been closed.`);
      setExamToClose(null);
      await loadExams();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to close examination.');
      }
    } finally {
      setIsClosing(false);
    }
  };

  return (
    <div className="exam-list-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Course Examination Management</h1>
          <p className="page-subtitle">
            Configure examination schedules, author questions, assign students, and monitor
            published assessments.
          </p>
        </div>
        <Button variant="primary" onClick={() => navigate('/instructor/exams/new')}>
          + Create Examination
        </Button>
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

      {/* Tabs Bar */}
      <div className="filter-tabs">
        <button
          type="button"
          className={`filter-tab ${activeTab === 'all' ? 'active' : ''}`}
          onClick={() => {
            setActiveTab('all');
            setCurrentPage(1);
          }}
        >
          All Examinations ({stats.total})
        </button>
        <button
          type="button"
          className={`filter-tab ${activeTab === 'DRAFT' ? 'active' : ''}`}
          onClick={() => {
            setActiveTab('DRAFT');
            setCurrentPage(1);
          }}
        >
          Drafts ({stats.draft_count})
        </button>
        <button
          type="button"
          className={`filter-tab ${activeTab === 'PUBLISHED' ? 'active' : ''}`}
          onClick={() => {
            setActiveTab('PUBLISHED');
            setCurrentPage(1);
          }}
        >
          Published ({stats.published_count})
        </button>
        <button
          type="button"
          className={`filter-tab ${activeTab === 'CLOSED' ? 'active' : ''}`}
          onClick={() => {
            setActiveTab('CLOSED');
            setCurrentPage(1);
          }}
        >
          Closed ({stats.closed_count})
        </button>
      </div>

      {/* Filter and Search Bar */}
      <div style={{ marginBottom: 'var(--space-4)', maxWidth: '400px' }}>
        <Input
          label="Search Examinations"
          placeholder="Search by title or description..."
          value={searchQuery}
          onChange={e => setSearchQuery(e.target.value)}
        />
      </div>

      {/* Table Content */}
      {loading ? (
        <LoadingSpinner label="Loading examinations..." fullScreen={false} />
      ) : exams.length === 0 ? (
        <div className="table-container" style={{ padding: 'var(--space-8)', textAlign: 'center' }}>
          <p style={{ color: 'var(--color-text-muted)', marginBottom: 'var(--space-4)' }}>
            No examinations found matching your criteria.
          </p>
          <Button variant="outline" size="sm" onClick={() => navigate('/instructor/exams/new')}>
            Create New Examination
          </Button>
        </div>
      ) : (
        <div className="table-container">
          <table className="data-table">
            <thead>
              <tr>
                <th>Title</th>
                <th>Status</th>
                <th>Questions</th>
                <th>Total Marks</th>
                <th>Duration</th>
                <th>Schedule Window</th>
                <th>Enrolled</th>
                <th style={{ textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {exams.map(exam => (
                <tr key={exam.id}>
                  <td>
                    <div>
                      <strong>
                        <Link
                          to={`/instructor/exams/${exam.id}`}
                          style={{ color: 'var(--color-primary)', textDecoration: 'none' }}
                        >
                          {exam.title}
                        </Link>
                      </strong>
                      {exam.description && (
                        <p
                          style={{
                            fontSize: 'var(--font-size-xs)',
                            color: 'var(--color-text-muted)',
                            marginTop: '2px',
                            maxWidth: '300px',
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                        >
                          {exam.description}
                        </p>
                      )}
                    </div>
                  </td>
                  <td>
                    <Badge
                      variant={
                        exam.status === ExamStatus.PUBLISHED
                          ? 'success'
                          : exam.status === ExamStatus.CLOSED
                            ? 'neutral'
                            : 'warning'
                      }
                    >
                      {exam.status}
                    </Badge>
                  </td>
                  <td>{exam.question_count ?? 0}</td>
                  <td>{exam.total_points ?? 0} pts</td>
                  <td>{exam.duration_minutes} min</td>
                  <td style={{ fontSize: 'var(--font-size-xs)' }}>
                    <div>Start: {new Date(exam.start_window).toLocaleString()}</div>
                    <div>End: {new Date(exam.end_window).toLocaleString()}</div>
                  </td>
                  <td>
                    <Link
                      to={`/instructor/exams/${exam.id}/assignments`}
                      style={{
                        color: 'var(--color-primary)',
                        textDecoration: 'none',
                        fontWeight: 600,
                      }}
                    >
                      {exam.assigned_students_count ?? 0} students
                    </Link>
                  </td>
                  <td style={{ textAlign: 'right' }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'flex-end',
                        gap: 'var(--space-1)',
                        flexWrap: 'wrap',
                      }}
                    >
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => navigate(`/instructor/exams/${exam.id}/preview`)}
                      >
                        Preview
                      </Button>

                      {exam.status === ExamStatus.DRAFT && (
                        <>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => navigate(`/instructor/exams/${exam.id}/questions`)}
                          >
                            Questions
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => navigate(`/instructor/exams/${exam.id}/edit`)}
                          >
                            Edit
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            onClick={() => setExamToPublish(exam)}
                          >
                            Publish
                          </Button>
                          <Button variant="danger" size="sm" onClick={() => setExamToDelete(exam)}>
                            Delete
                          </Button>
                        </>
                      )}

                      {exam.status === ExamStatus.PUBLISHED && (
                        <Button variant="warning" size="sm" onClick={() => setExamToClose(exam)}>
                          Close
                        </Button>
                      )}

                      {exam.status === ExamStatus.CLOSED && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => navigate(`/instructor/exams/${exam.id}`)}
                        >
                          Details
                        </Button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Pagination Controls */}
      {totalPages > 1 && (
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
            Page {currentPage} of {totalPages}
          </span>
          <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage <= 1}
              onClick={() => setCurrentPage(p => Math.max(1, p - 1))}
            >
              Previous
            </Button>
            <Button
              variant="outline"
              size="sm"
              disabled={currentPage >= totalPages}
              onClick={() => setCurrentPage(p => Math.min(totalPages, p + 1))}
            >
              Next
            </Button>
          </div>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      <Modal
        isOpen={Boolean(examToDelete)}
        onClose={() => {
          if (!isDeleting) setExamToDelete(null);
        }}
        title="Delete Draft Examination"
        closeOnBackdrop={!isDeleting}
        footer={
          <>
            <Button variant="outline" onClick={() => setExamToDelete(null)} disabled={isDeleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleDelete} isLoading={isDeleting}>
              Confirm Delete
            </Button>
          </>
        }
      >
        {examToDelete && (
          <>
            <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
              Are you sure you want to delete the draft examination{' '}
              <strong>"{examToDelete.title}"</strong>? This will permanently delete all associated
              questions, options, and student assignments.
            </p>
            <Alert variant="warning" title="Irreversible Action" style={{ marginBottom: 0 }}>
              This action cannot be undone. All draft data will be permanently removed.
            </Alert>
          </>
        )}
      </Modal>

      <Modal
        isOpen={Boolean(examToPublish)}
        onClose={() => {
          if (!isPublishing) setExamToPublish(null);
        }}
        title="Publish Examination"
        closeOnBackdrop={!isPublishing}
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setExamToPublish(null)}
              disabled={isPublishing}
            >
              Cancel
            </Button>
            <Button variant="primary" onClick={handlePublish} isLoading={isPublishing}>
              Confirm &amp; Publish
            </Button>
          </>
        }
      >
        {examToPublish && (
          <>
            <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
              You are about to publish <strong>"{examToPublish.title}"</strong>.
            </p>
            <div
              style={{
                background: 'var(--color-surface-hover)',
                padding: 'var(--space-4)',
                borderRadius: 'var(--radius-md)',
                marginBottom: 'var(--space-4)',
              }}
            >
              <div style={{ fontSize: 'var(--font-size-sm)', marginBottom: 'var(--space-2)' }}>
                <strong>Duration:</strong> {examToPublish.duration_minutes} minutes
              </div>
              <div style={{ fontSize: 'var(--font-size-sm)', marginBottom: 'var(--space-2)' }}>
                <strong>Passing Score:</strong> {examToPublish.passing_score}%
              </div>
              <div style={{ fontSize: 'var(--font-size-sm)', marginBottom: 'var(--space-2)' }}>
                <strong>Questions:</strong> {examToPublish.question_count} questions (
                {examToPublish.total_points} total marks)
              </div>
              <div style={{ fontSize: 'var(--font-size-sm)' }}>
                <strong>Enrolled Students:</strong> {examToPublish.assigned_students_count} students
              </div>
            </div>
            <Alert variant="info" title="Lifecycle Freezing Policy" style={{ marginBottom: 0 }}>
              Once published, examination parameters and questions are strictly frozen. They cannot
              be edited or deleted to preserve academic integrity.
            </Alert>
          </>
        )}
      </Modal>

      <Modal
        isOpen={Boolean(examToClose)}
        onClose={() => {
          if (!isClosing) setExamToClose(null);
        }}
        title="Close Examination"
        closeOnBackdrop={!isClosing}
        footer={
          <>
            <Button variant="outline" onClick={() => setExamToClose(null)} disabled={isClosing}>
              Cancel
            </Button>
            <Button variant="warning" onClick={handleClose} isLoading={isClosing}>
              Confirm &amp; Close
            </Button>
          </>
        }
      >
        {examToClose && (
          <>
            <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
              Are you sure you want to close <strong>"{examToClose.title}"</strong> immediately?
            </p>
            <Alert variant="warning" title="Immediate Termination" style={{ marginBottom: 0 }}>
              Closing this examination sets the end window to now. No new student attempts will be
              permitted. Any ongoing attempts will finish their allocated duration.
            </Alert>
          </>
        )}
      </Modal>
    </div>
  );
};
