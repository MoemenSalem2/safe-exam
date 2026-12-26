import React, { useEffect, useState, useCallback } from 'react';
import { useParams, Link } from 'react-router-dom';
import {
  AnswerGradingStatus,
  InstructorAttemptGradingDetail,
  QuestionType,
} from '@safe-exam/shared';
import { api, ApiClientError } from '../../services/api.js';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Input } from '../../components/common/Input.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

interface QuestionGradeFormState {
  score: string;
  feedback: string;
  reason: string;
  showCorrectionForm?: boolean;
}

export const AttemptGradingPage: React.FC = () => {
  const { attemptId } = useParams<{ attemptId: string }>();

  const [detail, setDetail] = useState<InstructorAttemptGradingDetail | null>(null);
  const [forms, setForms] = useState<Record<string, QuestionGradeFormState>>({});
  const [loading, setLoading] = useState(true);
  const [submittingKey, setSubmittingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [successMessage, setSuccessMessage] = useState<string | null>(null);

  const hydrateForms = (data: InstructorAttemptGradingDetail) => {
    const nextForms: Record<string, QuestionGradeFormState> = {};
    for (const ans of data.answers) {
      nextForms[ans.question_id] = {
        score: ans.awarded_points !== null ? String(ans.awarded_points) : '0',
        feedback: ans.grader_feedback || '',
        reason: '',
        showCorrectionForm: false,
      };
    }
    setForms(nextForms);
  };

  const loadDetail = useCallback(async () => {
    if (!attemptId) return;
    try {
      setLoading(true);
      setError(null);
      const data = await api.getAttemptGradingDetail(attemptId);
      setDetail(data);
      hydrateForms(data);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load attempt grading details.');
      }
    } finally {
      setLoading(false);
    }
  }, [attemptId]);

  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);

  const updateFormField = (questionId: string, patch: Partial<QuestionGradeFormState>) => {
    setForms(prev => ({
      ...prev,
      [questionId]: {
        ...(prev[questionId] || { score: '0', feedback: '', reason: '' }),
        ...patch,
      },
    }));
  };

  const applyServerUpdate = (updated: InstructorAttemptGradingDetail, msg: string) => {
    setDetail(updated);
    hydrateForms(updated);
    setSuccessMessage(msg);
  };

  const handleSaveDraft = async (questionId: string) => {
    if (!attemptId) return;
    const f = forms[questionId];
    try {
      setSubmittingKey(`draft-${questionId}`);
      setError(null);
      const updated = await api.saveManualGradeDraft(attemptId, questionId, {
        score: parseFloat(f?.score || '0'),
        feedback: f?.feedback || null,
      });
      applyServerUpdate(updated, 'Manual grading draft saved.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to save draft grade.');
    } finally {
      setSubmittingKey(null);
    }
  };

  const handleFinalize = async (questionId: string) => {
    if (!attemptId) return;
    const f = forms[questionId];
    try {
      setSubmittingKey(`finalize-${questionId}`);
      setError(null);
      const updated = await api.finalizeManualGrade(attemptId, questionId, {
        score: parseFloat(f?.score || '0'),
        feedback: f?.feedback || null,
        confirm: true,
      });
      applyServerUpdate(updated, 'Manual grade finalized and attempt total updated.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to finalize manual grade.');
    } finally {
      setSubmittingKey(null);
    }
  };

  const handleReopen = async (questionId: string) => {
    if (!attemptId) return;
    try {
      setSubmittingKey(`reopen-${questionId}`);
      setError(null);
      const updated = await api.reopenManualGrade(attemptId, questionId, {
        reason: 'Reopened from instructor grading console for review',
      });
      applyServerUpdate(updated, 'Grade reopened as draft for revision.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to reopen grade.');
    } finally {
      setSubmittingKey(null);
    }
  };

  const handlePostPublishCorrection = async (questionId: string) => {
    if (!attemptId) return;
    const f = forms[questionId];
    try {
      setSubmittingKey(`correct-${questionId}`);
      setError(null);
      const updated = await api.correctPublishedGrade(attemptId, questionId, {
        score: parseFloat(f?.score || '0'),
        feedback: f?.feedback || null,
        reason: f?.reason || '',
      });
      applyServerUpdate(
        updated,
        'Post-publication grade correction recorded with immutable audit history.'
      );
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to apply grade correction.');
    } finally {
      setSubmittingKey(null);
    }
  };

  const handleRecalculateObjective = async () => {
    if (!attemptId) return;
    try {
      setSubmittingKey('recalculate');
      setError(null);
      const updated = await api.recalculateAttemptObjectiveGrades(attemptId);
      applyServerUpdate(updated, 'Objective grades recalculated.');
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : 'Failed to recalculate objective grades.'
      );
    } finally {
      setSubmittingKey(null);
    }
  };

  if (loading) {
    return <LoadingSpinner label="Loading attempt grading workspace..." fullScreen />;
  }

  if (!detail) {
    return (
      <div style={{ maxWidth: '800px', margin: 'var(--space-8) auto' }}>
        <Alert variant="danger">{error || 'Attempt not found.'}</Alert>
      </div>
    );
  }

  return (
    <div style={{ maxWidth: '1050px', margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to={`/instructor/grading/exams/${detail.exam_id}`}
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to Exam Gradebook
            </Link>
          </div>
          <h1 className="page-title">
            {detail.student_name} (Attempt #{detail.attempt_number})
          </h1>
          <p className="page-subtitle">
            {detail.exam_title} &bull; {detail.student_email} &bull; Status:{' '}
            <Badge variant="neutral">{detail.attempt_status}</Badge>{' '}
            <Badge
              variant={
                detail.grading_status === 'GRADED' || detail.grading_status === 'AUTO_GRADED'
                  ? 'success'
                  : 'warning'
              }
            >
              {detail.grading_status}
            </Badge>{' '}
            {detail.is_result_published && <Badge variant="success">Published</Badge>}
          </p>
        </div>

        {!detail.is_result_published && (
          <Button
            variant="outline"
            size="sm"
            isLoading={submittingKey === 'recalculate'}
            onClick={handleRecalculateObjective}
          >
            Recalculate Objective Scores
          </Button>
        )}
      </div>

      {successMessage && (
        <Alert
          variant="success"
          title="Saved"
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

      {/* Attempt Score Summary */}
      <div
        style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
          gap: 'var(--space-4)',
          marginBottom: 'var(--space-6)',
        }}
      >
        <Card title="Total Score">
          <div style={{ fontSize: '1.5rem', fontWeight: 800, color: 'var(--color-primary)' }}>
            {detail.total_score.toFixed(2)} / {detail.max_possible_score.toFixed(2)}
          </div>
        </Card>
        <Card title="Percentage & Outcome">
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
            <span style={{ fontSize: '1.5rem', fontWeight: 800 }}>
              {detail.percentage_score.toFixed(1)}%
            </span>
            <Badge variant={detail.is_passed ? 'success' : 'danger'}>
              {detail.is_passed ? 'PASS' : 'FAIL'}
            </Badge>
          </div>
        </Card>
        <Card title="Auto-Graded">
          <div style={{ fontSize: '1.5rem', fontWeight: 700 }}>
            {detail.auto_graded_score.toFixed(2)} pts
          </div>
        </Card>
        <Card title="Manual-Graded">
          <div style={{ fontSize: '1.5rem', fontWeight: 700 }}>
            {detail.manual_graded_score.toFixed(2)} pts
          </div>
        </Card>
      </div>

      {/* Per-Question Grading Breakdown */}
      <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-5)' }}>
        {detail.answers.map(ans => {
          const isWritten = ans.question_type === QuestionType.WRITTEN_RESPONSE;
          const isFinalizedWritten = isWritten && ans.grading_status === AnswerGradingStatus.GRADED;
          const f = forms[ans.question_id] || { score: '0', feedback: '', reason: '' };
          const selectedSet = new Set(ans.selected_options);

          return (
            <Card
              key={ans.question_id}
              title={`Question #${ans.question_order} (${ans.question_type})`}
              subtitle={`Max Points: ${ans.points.toFixed(2)} • Status: ${ans.grading_status} • Awarded: ${
                ans.awarded_points !== null ? ans.awarded_points.toFixed(2) : 'Pending'
              }`}
            >
              <p
                style={{
                  fontWeight: 600,
                  marginBottom: 'var(--space-4)',
                  whiteSpace: 'pre-line',
                }}
              >
                {ans.question_text}
              </p>

              {isWritten ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                  <div
                    style={{
                      padding: 'var(--space-4)',
                      background: 'var(--color-bg)',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--color-border)',
                    }}
                  >
                    <div
                      style={{
                        fontSize: 'var(--font-size-xs)',
                        fontWeight: 700,
                        color: 'var(--color-text-muted)',
                        marginBottom: 'var(--space-2)',
                      }}
                    >
                      STUDENT WRITTEN RESPONSE
                    </div>
                    {ans.text_answer && ans.text_answer.trim() !== '' ? (
                      <div style={{ whiteSpace: 'pre-wrap', lineHeight: 1.6 }}>
                        {ans.text_answer}
                      </div>
                    ) : (
                      <em style={{ color: 'var(--color-text-muted)' }}>No response submitted.</em>
                    )}
                  </div>

                  {ans.grading_rubric && (
                    <div
                      style={{
                        padding: 'var(--space-3)',
                        background: 'var(--color-surface-hover)',
                        borderRadius: 'var(--radius-md)',
                        borderLeft: '4px solid var(--color-primary)',
                        fontSize: 'var(--font-size-sm)',
                      }}
                    >
                      <strong>Instructor Rubric:</strong> {ans.grading_rubric}
                    </div>
                  )}

                  {!detail.is_result_published ? (
                    isFinalizedWritten ? (
                      <div
                        style={{
                          display: 'flex',
                          justifyContent: 'space-between',
                          alignItems: 'center',
                          flexWrap: 'wrap',
                          gap: 'var(--space-3)',
                          padding: 'var(--space-3)',
                          background: 'var(--color-success-bg)',
                          borderRadius: 'var(--radius-md)',
                        }}
                      >
                        <div>
                          <strong>
                            Finalized Score: {ans.awarded_points?.toFixed(2)} /{' '}
                            {ans.points.toFixed(2)}
                          </strong>
                          {ans.grader_feedback && (
                            <div style={{ fontSize: 'var(--font-size-sm)', marginTop: '0.25rem' }}>
                              Feedback: {ans.grader_feedback}
                            </div>
                          )}
                        </div>
                        <Button
                          variant="outline"
                          size="sm"
                          isLoading={submittingKey === `reopen-${ans.question_id}`}
                          onClick={() => handleReopen(ans.question_id)}
                        >
                          Reopen Grade
                        </Button>
                      </div>
                    ) : (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 'var(--space-3)',
                          paddingTop: 'var(--space-2)',
                        }}
                      >
                        <div
                          style={{
                            display: 'grid',
                            gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
                            gap: 'var(--space-3)',
                            alignItems: 'start',
                          }}
                        >
                          <Input
                            id={`score-${ans.question_id}`}
                            label={`Score (0 - ${ans.points})`}
                            type="number"
                            min={0}
                            max={ans.points}
                            step="0.25"
                            value={f.score}
                            onChange={e =>
                              updateFormField(ans.question_id, { score: e.target.value })
                            }
                          />
                          <div className="input-group">
                            <label htmlFor={`feedback-${ans.question_id}`} className="input-label">
                              Grader Feedback (Visible to Student After Publication)
                            </label>
                            <textarea
                              id={`feedback-${ans.question_id}`}
                              rows={2}
                              className="input-field"
                              value={f.feedback}
                              onChange={e =>
                                updateFormField(ans.question_id, { feedback: e.target.value })
                              }
                            />
                          </div>
                        </div>

                        <div
                          style={{
                            display: 'flex',
                            gap: 'var(--space-2)',
                            justifyContent: 'flex-end',
                          }}
                        >
                          <Button
                            variant="outline"
                            size="sm"
                            isLoading={submittingKey === `draft-${ans.question_id}`}
                            onClick={() => handleSaveDraft(ans.question_id)}
                          >
                            Save Draft
                          </Button>
                          <Button
                            variant="primary"
                            size="sm"
                            isLoading={submittingKey === `finalize-${ans.question_id}`}
                            onClick={() => handleFinalize(ans.question_id)}
                          >
                            Finalize Grade
                          </Button>
                        </div>
                      </div>
                    )
                  ) : null}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
                  {ans.options.map(opt => {
                    const selected = selectedSet.has(opt.id);
                    return (
                      <div
                        key={opt.id}
                        style={{
                          padding: 'var(--space-2) var(--space-3)',
                          borderRadius: 'var(--radius-md)',
                          border: opt.is_correct
                            ? '1px solid var(--color-success)'
                            : selected
                              ? '1px solid var(--color-danger)'
                              : '1px solid var(--color-border)',
                          background: opt.is_correct
                            ? 'var(--color-success-bg)'
                            : selected
                              ? 'var(--color-danger-bg)'
                              : 'var(--color-bg)',
                          display: 'flex',
                          justifyContent: 'space-between',
                          flexWrap: 'wrap',
                          gap: 'var(--space-2)',
                          fontSize: 'var(--font-size-sm)',
                        }}
                      >
                        <span>
                          {selected ? '● [Student Selected] ' : '○ '}
                          {opt.option_text}
                        </span>
                        {opt.is_correct && (
                          <strong style={{ color: 'var(--color-success-text)' }}>
                            Correct Key
                          </strong>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              {/* Post-Publication Audited Correction Control */}
              {detail.is_result_published && (
                <div
                  style={{
                    marginTop: 'var(--space-4)',
                    paddingTop: 'var(--space-3)',
                    borderTop: '1px solid var(--color-border)',
                  }}
                >
                  {!f.showCorrectionForm ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => updateFormField(ans.question_id, { showCorrectionForm: true })}
                    >
                      Correct Published Grade (Audited)
                    </Button>
                  ) : (
                    <div
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 'var(--space-3)',
                        background: 'var(--color-bg)',
                        padding: 'var(--space-3)',
                        borderRadius: 'var(--radius-md)',
                      }}
                    >
                      <div
                        style={{
                          display: 'grid',
                          gridTemplateColumns: 'repeat(auto-fit, minmax(min(220px, 100%), 1fr))',
                          gap: 'var(--space-3)',
                        }}
                      >
                        <Input
                          id={`correct-score-${ans.question_id}`}
                          label={`Corrected Score (0 - ${ans.points})`}
                          type="number"
                          min={0}
                          max={ans.points}
                          step="0.25"
                          value={f.score}
                          onChange={e =>
                            updateFormField(ans.question_id, { score: e.target.value })
                          }
                        />
                        <Input
                          id={`correct-reason-${ans.question_id}`}
                          label="Audit Correction Reason *"
                          placeholder="Reason for post-publication adjustment..."
                          value={f.reason}
                          onChange={e =>
                            updateFormField(ans.question_id, { reason: e.target.value })
                          }
                        />
                      </div>
                      <div className="input-group">
                        <label
                          htmlFor={`correct-feedback-${ans.question_id}`}
                          className="input-label"
                        >
                          Updated Grader Feedback
                        </label>
                        <textarea
                          id={`correct-feedback-${ans.question_id}`}
                          rows={2}
                          className="input-field"
                          value={f.feedback}
                          onChange={e =>
                            updateFormField(ans.question_id, { feedback: e.target.value })
                          }
                        />
                      </div>
                      <div
                        style={{
                          display: 'flex',
                          gap: 'var(--space-2)',
                          justifyContent: 'flex-end',
                        }}
                      >
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() =>
                            updateFormField(ans.question_id, { showCorrectionForm: false })
                          }
                        >
                          Cancel
                        </Button>
                        <Button
                          variant="warning"
                          size="sm"
                          isLoading={submittingKey === `correct-${ans.question_id}`}
                          onClick={() => handlePostPublishCorrection(ans.question_id)}
                        >
                          Record Audited Correction
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>
          );
        })}
      </div>

      {/* Immutable Post-Publication Grade History */}
      <div style={{ marginTop: 'var(--space-6)' }}>
        <Card
          title="Grade Audit History"
          subtitle="Immutable record of post-publication grade corrections and recalculations"
        >
          {detail.history.length === 0 ? (
            <p style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-sm)' }}>
              No post-publication grade correction events recorded for this attempt yet.
            </p>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
              {detail.history.map(h => (
                <div
                  key={h.id}
                  style={{
                    padding: 'var(--space-3)',
                    borderRadius: 'var(--radius-md)',
                    border: '1px solid var(--color-border)',
                    fontSize: 'var(--font-size-sm)',
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      marginBottom: '0.25rem',
                    }}
                  >
                    <strong>
                      {h.question_order ? `Q#${h.question_order} • ` : ''}
                      {h.action_type}
                    </strong>
                    <span
                      style={{ color: 'var(--color-text-muted)', fontSize: 'var(--font-size-xs)' }}
                    >
                      {new Date(h.created_at).toLocaleString()}
                    </span>
                  </div>
                  <div>
                    Question Score:{' '}
                    {h.previous_awarded_points !== null
                      ? h.previous_awarded_points.toFixed(2)
                      : 'None'}{' '}
                    &rarr;{' '}
                    <strong>
                      {h.new_awarded_points !== null ? h.new_awarded_points.toFixed(2) : 'N/A'}
                    </strong>{' '}
                    &bull; Attempt Total: {h.previous_total_score.toFixed(2)} &rarr;{' '}
                    <strong>{h.new_total_score.toFixed(2)}</strong> ({h.new_percentage.toFixed(1)}
                    %) &bull; By: {h.actor_name}
                  </div>
                  <div style={{ color: 'var(--color-text-secondary)' }}>Reason: {h.reason}</div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
};
