import React, { useEffect, useState, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import { StudentExamSummary, ExamAttemptStatus } from '@safe-exam/shared';
import { Card } from '../../components/common/Card.js';
import { Button } from '../../components/common/Button.js';
import { Badge } from '../../components/common/Badge.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const StudentDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [exams, setExams] = useState<StudentExamSummary[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selectedTab, setSelectedTab] = useState<
    'all' | 'AVAILABLE' | 'IN_PROGRESS' | 'UPCOMING' | 'COMPLETED'
  >('all');
  const [searchQuery, setSearchQuery] = useState('');

  const loadExams = async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await api.getStudentExams();
      setExams(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load your assigned examinations. Please try again.');
      }
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    void loadExams();
  }, []);

  const filteredExams = useMemo(() => {
    return exams.filter(exam => {
      const matchesSearch =
        exam.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (exam.description && exam.description.toLowerCase().includes(searchQuery.toLowerCase()));

      if (!matchesSearch) return false;

      if (selectedTab === 'all') return true;
      if (selectedTab === 'COMPLETED') {
        return exam.student_status === 'COMPLETED' || exam.student_status === 'SUBMITTED';
      }
      return exam.student_status === selectedTab;
    });
  }, [exams, selectedTab, searchQuery]);

  const counts = useMemo(() => {
    return {
      all: exams.length,
      AVAILABLE: exams.filter(e => e.student_status === 'AVAILABLE').length,
      IN_PROGRESS: exams.filter(e => e.student_status === 'IN_PROGRESS').length,
      UPCOMING: exams.filter(e => e.student_status === 'UPCOMING').length,
      COMPLETED: exams.filter(
        e => e.student_status === 'COMPLETED' || e.student_status === 'SUBMITTED'
      ).length,
    };
  }, [exams]);

  const renderStatusBadge = (exam: StudentExamSummary) => {
    if (exam.active_attempt_status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW) {
      return (
        <Badge variant="danger" style={{ whiteSpace: 'nowrap' }}>
          Locked
        </Badge>
      );
    }
    if (exam.active_attempt_status === ExamAttemptStatus.CANCELLED_BY_PROCTOR) {
      return (
        <Badge variant="danger" style={{ whiteSpace: 'nowrap' }}>
          Cancelled
        </Badge>
      );
    }
    switch (exam.student_status) {
      case 'IN_PROGRESS':
        return <Badge variant="warning">In Progress</Badge>;
      case 'AVAILABLE':
        return <Badge variant="success">Available Now</Badge>;
      case 'UPCOMING':
        return <Badge variant="primary">Upcoming</Badge>;
      case 'SUBMITTED':
      case 'COMPLETED':
        return <Badge variant="neutral">Completed</Badge>;
      default:
        return null;
    }
  };

  const formatDate = (isoStr: string) => {
    return new Date(isoStr).toLocaleString(undefined, {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  };

  return (
    <div className="student-dashboard-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Student Examination Portal</h1>
          <p className="page-subtitle">
            View and take your officially assigned academic assessments.
          </p>
        </div>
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

      {/* Filter Tabs & Search */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          flexWrap: 'wrap',
          gap: '1rem',
          marginBottom: '1.5rem',
        }}
      >
        <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
          <button
            type="button"
            className={`tab-btn ${selectedTab === 'all' ? 'active' : ''}`}
            onClick={() => setSelectedTab('all')}
          >
            All Examinations ({counts.all})
          </button>
          <button
            type="button"
            className={`tab-btn ${selectedTab === 'AVAILABLE' ? 'active' : ''}`}
            onClick={() => setSelectedTab('AVAILABLE')}
          >
            Available ({counts.AVAILABLE})
          </button>
          <button
            type="button"
            className={`tab-btn ${selectedTab === 'IN_PROGRESS' ? 'active' : ''}`}
            onClick={() => setSelectedTab('IN_PROGRESS')}
          >
            In Progress ({counts.IN_PROGRESS})
          </button>
          <button
            type="button"
            className={`tab-btn ${selectedTab === 'UPCOMING' ? 'active' : ''}`}
            onClick={() => setSelectedTab('UPCOMING')}
          >
            Upcoming ({counts.UPCOMING})
          </button>
          <button
            type="button"
            className={`tab-btn ${selectedTab === 'COMPLETED' ? 'active' : ''}`}
            onClick={() => setSelectedTab('COMPLETED')}
          >
            Completed ({counts.COMPLETED})
          </button>
        </div>

        <div style={{ width: '280px' }}>
          <input
            id="student-exam-search"
            type="text"
            className="input-field"
            placeholder="Search examinations..."
            value={searchQuery}
            aria-label="Search examinations"
            onChange={e => setSearchQuery(e.target.value)}
          />
        </div>
      </div>

      {/* Content State */}
      {isLoading ? (
        <div style={{ display: 'flex', justifyContent: 'center', padding: '4rem 0' }}>
          <LoadingSpinner label="Loading assigned examinations..." />
        </div>
      ) : filteredExams.length === 0 ? (
        <Card>
          <div
            style={{
              textAlign: 'center',
              padding: '3rem 1rem',
              maxWidth: '540px',
              margin: '0 auto',
            }}
          >
            <p
              style={{
                fontSize: '1.125rem',
                fontWeight: 700,
                color: 'var(--color-text-primary)',
              }}
            >
              No examinations found
            </p>
            <p style={{ color: 'var(--color-text-muted)', marginTop: '0.5rem', lineHeight: 1.6 }}>
              {searchQuery
                ? 'No assigned examinations match your search query.'
                : exams.length === 0
                  ? 'Examinations appear here once an instructor assigns your account and publishes the examination.'
                  : 'You currently have no examinations in this status category.'}
            </p>
            <div
              style={{
                display: 'flex',
                justifyContent: 'center',
                gap: '0.75rem',
                marginTop: '1.5rem',
                flexWrap: 'wrap',
              }}
            >
              <Button variant="outline" size="sm" onClick={loadExams}>
                Refresh Examinations
              </Button>
              <Button variant="ghost" size="sm" onClick={() => navigate('/student/results')}>
                View Published Results
              </Button>
            </div>
          </div>
        </Card>
      ) : (
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(min(360px, 100%), 1fr))',
            gap: '1.5rem',
          }}
        >
          {filteredExams.map(exam => {
            const isLockedAttempt =
              exam.active_attempt_id &&
              exam.active_attempt_status === ExamAttemptStatus.LOCKED_PROCTOR_REVIEW;
            const isCancelledAttempt =
              exam.active_attempt_id &&
              exam.active_attempt_status === ExamAttemptStatus.CANCELLED_BY_PROCTOR;
            const hasActiveAttempt =
              exam.active_attempt_id &&
              (exam.active_attempt_status === ExamAttemptStatus.IN_PROGRESS ||
                exam.active_attempt_status === ExamAttemptStatus.PAUSED_TECHNICAL_INCIDENT);

            return (
              <div
                key={exam.id}
                style={{
                  backgroundColor: 'var(--color-surface)',
                  borderRadius: 'var(--radius-xl)',
                  border:
                    isLockedAttempt || isCancelledAttempt
                      ? '2px solid var(--color-danger)'
                      : hasActiveAttempt
                        ? '2px solid var(--color-warning)'
                        : '1px solid var(--color-border)',
                  padding: '1.5rem',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'space-between',
                  boxShadow: 'var(--shadow-sm)',
                  transition: 'all 200ms ease',
                }}
              >
                <div>
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'flex-start',
                      gap: '0.5rem',
                      marginBottom: '0.75rem',
                    }}
                  >
                    <h2
                      style={{
                        fontSize: '1.25rem',
                        fontWeight: 700,
                        color: 'var(--color-text-primary)',
                      }}
                    >
                      {exam.title}
                    </h2>
                    {renderStatusBadge(exam)}
                  </div>

                  <p
                    style={{
                      color: 'var(--color-text-muted)',
                      fontSize: '0.875rem',
                      lineHeight: 1.5,
                      marginBottom: '1rem',
                      display: '-webkit-box',
                      WebkitLineClamp: 2,
                      WebkitBoxOrient: 'vertical',
                      overflow: 'hidden',
                    }}
                  >
                    {exam.description || 'No specific instructions provided.'}
                  </p>

                  <div
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '1fr 1fr',
                      gap: '0.75rem',
                      padding: '0.75rem',
                      backgroundColor: 'var(--color-bg)',
                      borderRadius: 'var(--radius-md)',
                      fontSize: '0.8125rem',
                      color: 'var(--color-text-secondary)',
                      marginBottom: '1.25rem',
                    }}
                  >
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Duration:</span>{' '}
                      <strong>{exam.duration_minutes} mins</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Questions:</span>{' '}
                      <strong>{exam.question_count}</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Total Marks:</span>{' '}
                      <strong>{exam.total_marks} pts</strong>
                    </div>
                    <div>
                      <span style={{ color: 'var(--color-text-muted)' }}>Attempts:</span>{' '}
                      <strong>
                        {exam.attempts_used} / {exam.max_attempts}
                      </strong>
                    </div>
                    <div style={{ gridColumn: 'span 2' }}>
                      <span style={{ color: 'var(--color-text-muted)' }}>Window:</span>{' '}
                      <span>
                        {formatDate(exam.start_window)} – {formatDate(exam.end_window)}
                      </span>
                    </div>
                  </div>
                </div>

                <div>
                  {isCancelledAttempt ? (
                    <Button
                      variant="danger"
                      style={{ width: '100%', fontWeight: 700 }}
                      onClick={() =>
                        navigate(`/student/exams/${exam.id}/attempt/${exam.active_attempt_id}`)
                      }
                    >
                      View Cancellation Notice
                    </Button>
                  ) : isLockedAttempt ? (
                    <Button
                      variant="danger"
                      style={{ width: '100%', fontWeight: 700 }}
                      onClick={() =>
                        navigate(`/student/exams/${exam.id}/attempt/${exam.active_attempt_id}`)
                      }
                    >
                      Enter Supervisor Unlock Code
                    </Button>
                  ) : hasActiveAttempt ? (
                    <Button
                      variant="warning"
                      style={{ width: '100%', fontWeight: 700 }}
                      onClick={() =>
                        navigate(`/student/exams/${exam.id}/attempt/${exam.active_attempt_id}`)
                      }
                    >
                      Resume Attempt
                    </Button>
                  ) : exam.student_status === 'AVAILABLE' ? (
                    <Button
                      variant="primary"
                      style={{ width: '100%' }}
                      onClick={() => navigate(`/student/exams/${exam.id}/instructions`)}
                    >
                      View Instructions & Start
                    </Button>
                  ) : exam.student_status === 'UPCOMING' ? (
                    <Button variant="ghost" disabled style={{ width: '100%' }}>
                      Not Started Yet
                    </Button>
                  ) : (
                    <Button
                      variant="ghost"
                      style={{ width: '100%' }}
                      onClick={() => navigate(`/student/exams/${exam.id}/instructions`)}
                    >
                      View Details
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
