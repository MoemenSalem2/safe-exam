import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import { ExamDashboardStats, ExamStatus } from '@safe-exam/shared';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const InstructorDashboardPage: React.FC = () => {
  const navigate = useNavigate();
  const [stats, setStats] = useState<ExamDashboardStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isMounted = true;
    const fetchStats = async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await api.getExamDashboardStats();
        if (isMounted) {
          setStats(data);
        }
      } catch (err) {
        if (isMounted) {
          if (err instanceof ApiClientError) {
            setError(err.message);
          } else {
            setError('Failed to load examination dashboard statistics.');
          }
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchStats();
    return () => {
      isMounted = false;
    };
  }, []);

  if (loading) {
    return <LoadingSpinner label="Loading examination metrics..." fullScreen />;
  }

  return (
    <div className="instructor-dashboard">
      <div className="page-header">
        <div>
          <h1 className="page-title">Instructor Examination Workspace</h1>
          <p className="page-subtitle">
            Create, author, schedule, and administer course examinations with anti-cheat controls.
          </p>
        </div>
        <Button variant="primary" onClick={() => navigate('/instructor/exams/new')}>
          + Create Examination
        </Button>
      </div>

      {error && (
        <Alert variant="danger" title="Error Loading Metrics">
          {error}
        </Alert>
      )}

      {/* Summary Strip */}
      <div className="metric-strip" aria-label="Examination Summary">
        <div className="metric-strip-item">
          <span className="metric-strip-label">Total Examinations</span>
          <span className="metric-strip-value">{stats?.total ?? 0}</span>
        </div>
        <div className="metric-strip-item">
          <span className="metric-strip-label">Drafts in Progress</span>
          <span className="metric-strip-value" style={{ color: 'var(--color-warning)' }}>
            {stats?.draft_count ?? 0}
          </span>
        </div>
        <div className="metric-strip-item">
          <span className="metric-strip-label">Published Examinations</span>
          <span className="metric-strip-value" style={{ color: 'var(--color-success)' }}>
            {stats?.published_count ?? 0}
          </span>
        </div>
        <div className="metric-strip-item">
          <span className="metric-strip-label">Closed Examinations</span>
          <span className="metric-strip-value" style={{ color: 'var(--color-text-muted)' }}>
            {stats?.closed_count ?? 0}
          </span>
        </div>
      </div>

      {/* Recent Examinations Section */}
      <div style={{ marginBottom: 'var(--space-8)' }}>
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 'var(--space-4)',
          }}
        >
          <h2 style={{ fontSize: 'var(--font-size-lg)', fontWeight: 600 }}>
            Recent Examination Activity
          </h2>
          <Link
            to="/instructor/exams"
            style={{
              fontSize: 'var(--font-size-sm)',
              color: 'var(--color-primary)',
              fontWeight: 600,
              textDecoration: 'none',
            }}
          >
            View All Examinations
          </Link>
        </div>

        {!stats?.recent_exams || stats.recent_exams.length === 0 ? (
          <Card>
            <div style={{ textAlign: 'center', padding: 'var(--space-8) var(--space-4)' }}>
              <p style={{ color: 'var(--color-text-muted)', marginBottom: 'var(--space-4)' }}>
                No examinations have been created yet.
              </p>
              <Button variant="primary" onClick={() => navigate('/instructor/exams/new')}>
                Create Your First Exam
              </Button>
            </div>
          </Card>
        ) : (
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Title</th>
                  <th>Status</th>
                  <th>Questions</th>
                  <th>Duration</th>
                  <th>Start Window</th>
                  <th>Assigned</th>
                  <th style={{ textAlign: 'right' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {stats.recent_exams.map(exam => (
                  <tr key={exam.id}>
                    <td>
                      <strong>
                        <Link
                          to={`/instructor/exams/${exam.id}`}
                          style={{ color: 'var(--color-primary)', textDecoration: 'none' }}
                        >
                          {exam.title}
                        </Link>
                      </strong>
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
                    <td>{exam.duration_minutes} min</td>
                    <td>{new Date(exam.start_window).toLocaleDateString()}</td>
                    <td>{exam.assigned_students_count ?? 0} students</td>
                    <td style={{ textAlign: 'right' }}>
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'flex-end',
                          gap: 'var(--space-2)',
                        }}
                      >
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => navigate(`/instructor/exams/${exam.id}`)}
                        >
                          Manage
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => navigate(`/instructor/exams/${exam.id}/preview`)}
                        >
                          Preview
                        </Button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
