import React, { useEffect, useState } from 'react';
import { useParams, Link } from 'react-router-dom';
import { QuestionType, StudentPublishedResultDetail } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const StudentResultDetailPage: React.FC = () => {
  const { attemptId } = useParams<{ attemptId: string }>();
  const [detail, setDetail] = useState<StudentPublishedResultDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!attemptId) return;
    const loadDetail = async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await api.getStudentPublishedResultDetail(attemptId);
        setDetail(data);
      } catch (err) {
        setError(
          err instanceof ApiClientError ? err.message : 'Unable to load examination result.'
        );
      } finally {
        setLoading(false);
      }
    };
    void loadDetail();
  }, [attemptId]);

  if (loading) {
    return <LoadingSpinner label="Loading result breakdown..." fullScreen />;
  }

  if (!detail) {
    return (
      <div style={{ maxWidth: '800px', margin: 'var(--space-8) auto' }}>
        <Alert variant="danger" title="Result Unavailable">
          {error || 'Result could not be retrieved.'}
        </Alert>
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Link to="/student/results">&larr; Back to Published Results</Link>
        </div>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '950px', margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to="/student/results"
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to My Results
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
            <h1 className="page-title">{detail.exam_title}</h1>
            <Badge variant={detail.is_passed ? 'success' : 'danger'}>
              {detail.is_passed ? 'PASSED' : 'NOT PASSED'}
            </Badge>
          </div>
          <p className="page-subtitle">
            Attempt #{detail.attempt_number} &bull; Published{' '}
            {new Date(detail.result_published_at).toLocaleString()}
          </p>
        </div>
      </div>

      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Card title="Final Score">
          <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-primary)' }}>
            {detail.total_score.toFixed(2)} / {detail.max_possible_score.toFixed(2)}
          </div>
        </Card>
        <Card title="Percentage">
          <div style={{ fontSize: '1.5rem', fontWeight: 800 }}>
            {detail.percentage_score.toFixed(1)}%
          </div>
          <div style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
            Passing benchmark: {detail.passing_score}%
          </div>
        </Card>
        <Card title="Auto-Graded">
          <div style={{ fontSize: '1.375rem', fontWeight: 700 }}>
            {detail.auto_graded_score.toFixed(2)} pts
          </div>
        </Card>
        <Card title="Manual-Graded">
          <div style={{ fontSize: '1.375rem', fontWeight: 700 }}>
            {detail.manual_graded_score.toFixed(2)} pts
          </div>
        </Card>
      </div>

      {!detail.allow_solution_review && (
        <div style={{ marginBottom: 'var(--space-5)' }}>
          <Alert variant="info">
            Answer keys and solution explanations are hidden for this examination per instructor
            settings.
          </Alert>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
        {detail.questions.map(q => (
          <Card
            key={q.question_id}
            title={`Question #${q.question_order}`}
            subtitle={`Score: ${q.awarded_points.toFixed(2)} / ${q.points.toFixed(2)} pts`}
          >
            <p style={{ fontWeight: 600, marginBottom: 'var(--space-3)', whiteSpace: 'pre-line' }}>
              {q.question_text}
            </p>

            {q.question_type === QuestionType.WRITTEN_RESPONSE ? (
              <div
                style={{
                  padding: 'var(--space-3)',
                  background: 'var(--color-bg)',
                  borderRadius: 'var(--radius-md)',
                  border: '1px solid var(--color-border)',
                  whiteSpace: 'pre-wrap',
                }}
              >
                {q.text_answer && q.text_answer.trim() !== '' ? (
                  q.text_answer
                ) : (
                  <em style={{ color: 'var(--color-text-muted)' }}>No written answer submitted.</em>
                )}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                {q.options.map(opt => (
                  <div
                    key={opt.id}
                    style={{
                      padding: 'var(--space-2) var(--space-3)',
                      borderRadius: 'var(--radius-md)',
                      border: opt.is_correct
                        ? '1px solid var(--color-success)'
                        : opt.was_selected
                          ? '1px solid var(--color-primary)'
                          : '1px solid var(--color-border)',
                      background: opt.is_correct
                        ? 'var(--color-success-bg)'
                        : opt.was_selected
                          ? 'var(--color-primary-light)'
                          : 'var(--color-bg)',
                    }}
                  >
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        flexWrap: 'wrap',
                        gap: 'var(--space-2)',
                      }}
                    >
                      <span>
                        {opt.was_selected ? '● [Your Selection] ' : '○ '}
                        {opt.option_text}
                      </span>
                      {detail.allow_solution_review && opt.is_correct && (
                        <strong style={{ color: 'var(--color-success-text)' }}>
                          Correct Answer
                        </strong>
                      )}
                    </div>
                    {detail.allow_solution_review && opt.explanation && (
                      <div
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-secondary)',
                          marginTop: '0.25rem',
                        }}
                      >
                        Explanation: {opt.explanation}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {q.grader_feedback && (
              <div
                style={{
                  marginTop: 'var(--space-3)',
                  padding: 'var(--space-3)',
                  background: 'var(--color-surface-hover)',
                  borderRadius: 'var(--radius-md)',
                  borderLeft: '4px solid var(--color-primary)',
                  fontSize: 'var(--font-size-sm)',
                }}
              >
                <strong>Instructor Feedback:</strong> {q.grader_feedback}
              </div>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
};
