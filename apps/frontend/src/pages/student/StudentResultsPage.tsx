import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { StudentPublishedResultSummary } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const StudentResultsPage: React.FC = () => {
  const navigate = useNavigate();
  const [results, setResults] = useState<StudentPublishedResultSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const loadResults = async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await api.getStudentPublishedResults();
        setResults(data);
      } catch (err) {
        setError(err instanceof ApiClientError ? err.message : 'Failed to load published results.');
      } finally {
        setLoading(false);
      }
    };
    void loadResults();
  }, []);

  if (loading) {
    return <LoadingSpinner label="Loading your examination results..." fullScreen />;
  }

  return (
    <div style={{ maxWidth: '1000px', margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <h1 className="page-title">Published Examination Results</h1>
          <p className="page-subtitle">
            Official scores and feedback released by your course instructors.
          </p>
        </div>
        <Button variant="outline" size="sm" onClick={() => navigate('/student/dashboard')}>
          Back to My Examinations
        </Button>
      </div>

      {error && (
        <Alert variant="danger" title="Error">
          {error}
        </Alert>
      )}

      {results.length === 0 ? (
        <Card title="No Published Results Available">
          <p style={{ color: 'var(--color-text-secondary)', lineHeight: 1.6 }}>
            Results for your submitted examinations have not been released yet. Pending manual
            reviews and unpublished scores remain hidden until your instructor publishes official
            results.
          </p>
        </Card>
      ) : (
        <div style={{ display: 'grid', gap: 'var(--space-4)' }}>
          {results.map(item => (
            <Card key={item.attempt_id}>
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  flexWrap: 'wrap',
                  gap: 'var(--space-4)',
                }}
              >
                <div>
                  <div
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 'var(--space-2)',
                    }}
                  >
                    <h2 style={{ fontSize: '1.125rem', fontWeight: 700, margin: 0 }}>
                      {item.exam_title}
                    </h2>
                    <Badge variant={item.is_passed ? 'success' : 'danger'}>
                      {item.is_passed ? 'PASSED' : 'NOT PASSED'}
                    </Badge>
                  </div>
                  <div
                    style={{
                      fontSize: 'var(--font-size-sm)',
                      color: 'var(--color-text-muted)',
                      marginTop: 'var(--space-1)',
                    }}
                  >
                    Attempt #{item.attempt_number} &bull; Published{' '}
                    {new Date(item.result_published_at).toLocaleString()}
                    {item.has_written_feedback && ' • Includes Grader Feedback'}
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-5)' }}>
                  <div style={{ textAlign: 'right' }}>
                    <div
                      style={{
                        fontSize: '1.25rem',
                        fontWeight: 800,
                        color: 'var(--color-primary)',
                      }}
                    >
                      {item.total_score.toFixed(2)} / {item.max_possible_score.toFixed(2)}
                    </div>
                    <div
                      style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}
                    >
                      {item.percentage_score.toFixed(1)}% (Pass: {item.passing_score}%)
                    </div>
                  </div>
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={() => navigate(`/student/results/${item.attempt_id}`)}
                  >
                    View Result Details
                  </Button>
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
};
