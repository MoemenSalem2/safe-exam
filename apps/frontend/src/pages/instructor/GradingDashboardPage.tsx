import React, { useEffect, useState, useCallback } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { GradingDashboardOverview, ExamStatus } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const GradingDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [overview, setOverview] = useState<GradingDashboardOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadDashboard = useCallback(async () => {
    try {
      setLoading(true);
      setError(null);
      const data = await api.getGradingDashboard();
      setOverview(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load grading overview.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (loading) {
    return <LoadingSpinner label="Loading grading overview..." fullScreen />;
  }

  return (
    <div style={{ maxWidth: '1150px', margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Grading &amp; Results Overview</h1>
          <p className="page-subtitle">
            Review objective auto-grading, evaluate written responses, and publish official student
            results.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => navigate('/instructor/exams')}>
          Back to Exams
        </Button>
      </div>

      {error && (
        <Alert variant="danger" title="Error" dismissible onDismiss={() => setError(null)}>
          {error}
        </Alert>
      )}

      {overview && (
        <>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))',
              gap: 'var(--space-4)',
              marginBottom: 'var(--space-6)',
            }}
          >
            <Card title="Submitted Attempts" subtitle="Concluded assessments">
              <div style={{ fontSize: '1.875rem', fontWeight: 800, color: 'var(--color-primary)' }}>
                {overview.total_submitted_attempts}
              </div>
            </Card>
            <Card title="Pending Manual Grading" subtitle="Require written evaluation">
              <div
                style={{
                  fontSize: '1.875rem',
                  fontWeight: 800,
                  color:
                    overview.pending_manual_attempts > 0
                      ? 'var(--color-warning)'
                      : 'var(--color-text-primary)',
                }}
              >
                {overview.pending_manual_attempts}
              </div>
            </Card>
            <Card title="Ready to Publish" subtitle="Graded & awaiting release">
              <div style={{ fontSize: '1.875rem', fontWeight: 800, color: 'var(--color-success)' }}>
                {overview.ready_to_publish_attempts}
              </div>
            </Card>
            <Card title="Published Results" subtitle="Visible to students">
              <div
                style={{
                  fontSize: '1.875rem',
                  fontWeight: 800,
                  color: 'var(--color-text-primary)',
                }}
              >
                {overview.published_attempts}
              </div>
            </Card>
          </div>

          <Card
            title="Examination Gradebooks"
            subtitle="Select an examination to inspect individual student submissions and release results"
          >
            {overview.exams.length === 0 ? (
              <p style={{ color: 'var(--color-text-muted)', padding: 'var(--space-6) 0' }}>
                No examinations available yet.
              </p>
            ) : (
              <div className="table-container">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Examination</th>
                      <th>Status</th>
                      <th>Submitted</th>
                      <th>Pending Manual</th>
                      <th>Graded</th>
                      <th>Published</th>
                      <th style={{ textAlign: 'right' }}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview.exams.map(exam => {
                      const pendingCount =
                        exam.pending_manual_count + exam.in_progress_grading_count;
                      const readyCount = exam.auto_graded_count + exam.graded_count;

                      return (
                        <tr key={exam.id}>
                          <td>
                            <Link
                              to={`/instructor/grading/exams/${exam.id}`}
                              style={{
                                fontWeight: 700,
                                color: 'var(--color-text-primary)',
                                textDecoration: 'none',
                              }}
                            >
                              {exam.title}
                            </Link>
                            <div
                              style={{
                                fontSize: 'var(--font-size-xs)',
                                color: 'var(--color-text-muted)',
                              }}
                            >
                              Max Score: {exam.total_points.toFixed(1)} pts &bull; Pass:{' '}
                              {exam.passing_score}%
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
                          <td className="tabular-nums" style={{ fontWeight: 600 }}>
                            {exam.submitted_attempts_count}
                          </td>
                          <td>
                            {pendingCount > 0 ? (
                              <Badge variant="warning">{pendingCount} Pending</Badge>
                            ) : (
                              <span style={{ color: 'var(--color-text-muted)' }}>0</span>
                            )}
                          </td>
                          <td className="tabular-nums">{readyCount}</td>
                          <td>
                            {exam.published_count > 0 ? (
                              <Badge variant="success">{exam.published_count} Published</Badge>
                            ) : (
                              <span style={{ color: 'var(--color-text-muted)' }}>Unpublished</span>
                            )}
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <Button
                              variant="primary"
                              size="sm"
                              onClick={() => navigate(`/instructor/grading/exams/${exam.id}`)}
                            >
                              Open Gradebook
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </>
      )}
    </div>
  );
};
