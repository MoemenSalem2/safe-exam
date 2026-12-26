import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { InstructorExamIntegrityOverviewItem } from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const IntegrityOverviewPage: React.FC = () => {
  const navigate = useNavigate();
  const [exams, setExams] = useState<InstructorExamIntegrityOverviewItem[]>([]);
  const [disclaimer, setDisclaimer] = useState<string>('');
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    const loadOverview = async () => {
      setIsLoading(true);
      setError(null);
      try {
        const res = await api.getInstructorIntegrityOverview();
        if (active) {
          setExams(res.exams);
          setDisclaimer(res.disclaimer);
        }
      } catch (err) {
        if (active) {
          setError(
            err instanceof ApiClientError
              ? err.message
              : 'Failed to load behavioral integrity overview.'
          );
        }
      } finally {
        if (active) setIsLoading(false);
      }
    };

    void loadOverview();
    return () => {
      active = false;
    };
  }, []);

  if (isLoading) {
    return <LoadingSpinner label="Loading behavioral integrity overview..." fullScreen />;
  }

  return (
    <div className="integrity-overview-page">
      <div className="page-header">
        <div>
          <h1 className="page-title">Behavioral Integrity Review</h1>
          <p className="page-subtitle">
            Review bounded behavioral risk summaries, telemetry completeness, and human audit
            dispositions across your examinations.
          </p>
        </div>
        <Button variant="outline" onClick={() => navigate('/instructor/grading')}>
          Go to Grading &amp; Results
        </Button>
      </div>

      {disclaimer && (
        <Alert variant="info" title="Advisory Algorithmic Notice">
          {disclaimer}
        </Alert>
      )}

      {error && (
        <Alert variant="danger" title="Error">
          {error}
        </Alert>
      )}

      {exams.length === 0 ? (
        <Card>
          <div style={{ textAlign: 'center', padding: '2.5rem 1rem' }}>
            <p style={{ fontSize: '1.05rem', fontWeight: 600, color: 'var(--color-text-primary)' }}>
              No examinations available for integrity review
            </p>
            <p style={{ color: 'var(--color-text-muted)', marginTop: '0.5rem' }}>
              Create, publish, and administer an examination to inspect attempt telemetry and risk
              profiles here.
            </p>
            <div style={{ marginTop: '1.25rem' }}>
              <Button variant="primary" onClick={() => navigate('/instructor/exams/new')}>
                Create Examination
              </Button>
            </div>
          </div>
        </Card>
      ) : (
        <Card
          title="Examinations &amp; Behavioral Monitoring Summary"
          subtitle="Select an examination to prioritize attempts by Common Risk Index [0–70]."
        >
          <div className="table-container">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Examination</th>
                  <th>Status</th>
                  <th>Attempts</th>
                  <th>High Risk</th>
                  <th>Medium Risk</th>
                  <th>Low Risk</th>
                  <th>Human Reviewed</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {exams.map(exam => (
                  <tr key={exam.exam_id}>
                    <td>
                      <div style={{ fontWeight: 600, color: 'var(--color-text-primary)' }}>
                        {exam.exam_title}
                      </div>
                      {exam.latest_activity_at && (
                        <div
                          style={{
                            fontSize: 'var(--font-size-xs)',
                            color: 'var(--color-text-muted)',
                          }}
                        >
                          Last activity: {new Date(exam.latest_activity_at).toLocaleString()}
                        </div>
                      )}
                    </td>
                    <td>
                      <Badge
                        variant={
                          exam.status === 'PUBLISHED'
                            ? 'success'
                            : exam.status === 'CLOSED'
                              ? 'neutral'
                              : 'warning'
                        }
                      >
                        {exam.status}
                      </Badge>
                    </td>
                    <td>{exam.total_attempts}</td>
                    <td>
                      <Badge variant={exam.high_risk_count > 0 ? 'danger' : 'neutral'}>
                        {exam.high_risk_count}
                      </Badge>
                    </td>
                    <td>
                      <Badge variant={exam.medium_risk_count > 0 ? 'warning' : 'neutral'}>
                        {exam.medium_risk_count}
                      </Badge>
                    </td>
                    <td>
                      <Badge variant="success">{exam.low_risk_count}</Badge>
                    </td>
                    <td>
                      {exam.reviewed_count} / {exam.total_attempts}
                    </td>
                    <td>
                      <Button
                        variant="primary"
                        size="sm"
                        onClick={() => navigate(`/instructor/exams/${exam.exam_id}/integrity`)}
                      >
                        Review Attempts
                      </Button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
};
