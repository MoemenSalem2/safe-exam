import React, { useEffect, useState } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import { ExamEntity, ExamStatus, QuestionType } from '@safe-exam/shared';
import { Badge } from '../../components/common/Badge.js';
import { Icon } from '../../components/common/Icon.js';
import { Button } from '../../components/common/Button.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';

export const ExamPreviewPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [exam, setExam] = useState<ExamEntity | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [showAnswerKey, setShowAnswerKey] = useState(false);
  const [selectedAnswers, setSelectedAnswers] = useState<Record<string, string[]>>({});

  useEffect(() => {
    if (!id) return;
    let isMounted = true;
    const fetchPreview = async () => {
      try {
        setLoading(true);
        setError(null);
        const data = await api.getExamPreview(id);
        if (isMounted) {
          setExam(data);
        }
      } catch (err) {
        if (isMounted) {
          if (err instanceof ApiClientError) {
            setError(err.message);
          } else {
            setError('Failed to load examination preview.');
          }
        }
      } finally {
        if (isMounted) setLoading(false);
      }
    };

    fetchPreview();
    return () => {
      isMounted = false;
    };
  }, [id]);

  const handleSelectOption = (questionId: string, optionId: string, type: QuestionType) => {
    if (type === QuestionType.SINGLE_CHOICE || type === QuestionType.TRUE_FALSE) {
      setSelectedAnswers(prev => ({
        ...prev,
        [questionId]: [optionId],
      }));
    } else {
      setSelectedAnswers(prev => {
        const current = prev[questionId] || [];
        const exists = current.includes(optionId);
        return {
          ...prev,
          [questionId]: exists ? current.filter(x => x !== optionId) : [...current, optionId],
        };
      });
    }
  };

  if (loading) {
    return <LoadingSpinner label="Generating student examination preview..." fullScreen />;
  }

  if (!exam) {
    return (
      <div style={{ maxWidth: '800px', margin: 'var(--space-8) auto' }}>
        <Alert variant="danger" title="Error">
          {error || 'Examination preview unavailable.'}
        </Alert>
        <div style={{ marginTop: 'var(--space-4)' }}>
          <Button variant="outline" onClick={() => navigate('/instructor/exams')}>
            Back to Examination List
          </Button>
        </div>
      </div>
    );
  }

  const questions = exam.questions || [];
  const totalPoints = questions.reduce((sum, q) => sum + q.points, 0);

  return (
    <div className="exam-preview-page" style={{ maxWidth: '900px', margin: '0 auto' }}>
      {/* Top Banner and Navigation Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginBottom: 'var(--space-4)',
          flexWrap: 'wrap',
          gap: 'var(--space-3)',
        }}
      >
        <div>
          <Link
            to={`/instructor/exams/${id}`}
            style={{
              color: 'var(--color-primary)',
              textDecoration: 'none',
              fontSize: 'var(--font-size-sm)',
            }}
          >
            &larr; Back to Examination Overview
          </Link>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--space-2)',
              marginTop: 'var(--space-1)',
            }}
          >
            <Badge variant="neutral">PREVIEW MODE</Badge>
            <span style={{ fontSize: 'var(--font-size-xs)', color: 'var(--color-text-muted)' }}>
              Zero attempts created &bull; Read-only student perspective
            </span>
          </div>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
          <Button
            variant={showAnswerKey ? 'primary' : 'outline'}
            size="sm"
            onClick={() => setShowAnswerKey(prev => !prev)}
          >
            <Icon name={showAnswerKey ? 'eye-off' : 'eye'} size={15} />
            <span>{showAnswerKey ? 'Hide Answer Key' : 'Show Instructor Answer Key'}</span>
          </Button>

          {exam.status === ExamStatus.DRAFT && (
            <Button
              variant="outline"
              size="sm"
              onClick={() => navigate(`/instructor/exams/${id}/questions`)}
            >
              Edit Questions
            </Button>
          )}
        </div>
      </div>

      {/* Simulated Student Exam Header */}
      <div className="preview-header-banner">
        <h1 style={{ fontSize: '1.75rem', fontWeight: 700, marginBottom: 'var(--space-2)' }}>
          {exam.title}
        </h1>
        {exam.description && (
          <p
            style={{
              opacity: 0.9,
              marginBottom: 'var(--space-4)',
              fontSize: 'var(--font-size-sm)',
            }}
          >
            {exam.description}
          </p>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))',
            gap: 'var(--space-3)',
            paddingTop: 'var(--space-3)',
            borderTop: '1px solid rgba(255, 255, 255, 0.2)',
            fontSize: 'var(--font-size-xs)',
          }}
        >
          <div>
            <span style={{ opacity: 0.7 }}>Allocated Time:</span>{' '}
            <strong>{exam.duration_minutes} minutes</strong>
          </div>
          <div>
            <span style={{ opacity: 0.7 }}>Total Questions:</span>{' '}
            <strong>{questions.length}</strong>
          </div>
          <div>
            <span style={{ opacity: 0.7 }}>Total Marks:</span>{' '}
            <strong>{totalPoints.toFixed(1)} points</strong>
          </div>
          <div>
            <span style={{ opacity: 0.7 }}>Passing Benchmark:</span>{' '}
            <strong>{exam.passing_score}%</strong>
          </div>
        </div>
      </div>

      {/* Proctoring Rules Notice */}
      <div style={{ marginBottom: 'var(--space-6)' }}>
        <Alert variant="info" title="Student Proctoring Requirements">
          {exam.require_recording && exam.require_face_detection ? (
            <span>
              Continuous webcam recording and real-time face presence tracking are active for this
              assessment.
            </span>
          ) : exam.require_recording ? (
            <span>Continuous webcam recording is active for this assessment.</span>
          ) : (
            <span>Standard browser assessment without active media recording.</span>
          )}
        </Alert>
      </div>

      {/* Questions Flow */}
      {questions.length === 0 ? (
        <div
          style={{
            textAlign: 'center',
            padding: 'var(--space-10)',
            background: 'var(--color-surface)',
            borderRadius: 'var(--radius-lg)',
            border: '1px solid var(--color-border)',
          }}
        >
          <p style={{ color: 'var(--color-text-muted)', marginBottom: 'var(--space-4)' }}>
            This examination contains zero questions.
          </p>
          <Button variant="primary" onClick={() => navigate(`/instructor/exams/${id}/questions`)}>
            Add Questions in Question Editor
          </Button>
        </div>
      ) : (
        questions.map(q => {
          const selectedForQ = selectedAnswers[q.id] || [];
          return (
            <div key={q.id} className="preview-question-box">
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  marginBottom: 'var(--space-3)',
                }}
              >
                <span className="preview-question-number">Question {q.question_order}</span>
                <div style={{ display: 'flex', gap: 'var(--space-2)' }}>
                  <Badge variant="neutral">
                    {q.points} {q.points === 1 ? 'pt' : 'pts'}
                  </Badge>
                  <Badge variant="primary">{q.question_type}</Badge>
                </div>
              </div>

              <p
                style={{
                  fontSize: '1.05rem',
                  fontWeight: 500,
                  color: 'var(--color-text-primary)',
                  marginBottom: 'var(--space-4)',
                }}
              >
                {q.question_text}
              </p>

              {/* Answer Choices / Written Response Preview */}
              {q.question_type === QuestionType.WRITTEN_RESPONSE ? (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                  {q.response_instructions && (
                    <p
                      style={{
                        fontSize: 'var(--font-size-xs)',
                        color: 'var(--color-text-secondary)',
                      }}
                    >
                      Instructions: {q.response_instructions}
                    </p>
                  )}
                  <textarea
                    rows={4}
                    className="input-field"
                    readOnly
                    placeholder={`Written response area (max ${q.max_answer_length || 4000} characters)`}
                  />
                  {showAnswerKey && q.grading_rubric && (
                    <div
                      style={{
                        padding: 'var(--space-3)',
                        borderRadius: 'var(--radius-md)',
                        background: 'var(--color-success-bg)',
                        border: '1px solid var(--color-success)',
                        fontSize: 'var(--font-size-xs)',
                      }}
                    >
                      <strong>[PRIVATE RUBRIC]:</strong> {q.grading_rubric}
                    </div>
                  )}
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-3)' }}>
                  {q.options.map(opt => {
                    const isChecked = selectedForQ.includes(opt.id);
                    const isCorrect = opt.is_correct;
                    const showCorrectHighlight = showAnswerKey && isCorrect;

                    return (
                      <label
                        key={opt.id}
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          gap: 'var(--space-3)',
                          padding: 'var(--space-3) var(--space-4)',
                          borderRadius: 'var(--radius-md)',
                          border: showCorrectHighlight
                            ? '2px solid var(--color-success)'
                            : isChecked
                              ? '2px solid var(--color-primary)'
                              : '1px solid var(--color-border)',
                          background: showCorrectHighlight
                            ? 'var(--color-success-bg)'
                            : isChecked
                              ? 'var(--color-primary-light)'
                              : 'var(--color-bg)',
                          cursor: 'pointer',
                          transition: 'all var(--transition-fast)',
                        }}
                      >
                        <input
                          type={
                            q.question_type === QuestionType.MULTIPLE_CHOICE ? 'checkbox' : 'radio'
                          }
                          name={`preview_q_${q.id}`}
                          checked={isChecked}
                          onChange={() => handleSelectOption(q.id, opt.id, q.question_type)}
                          style={{ width: '18px', height: '18px' }}
                        />
                        <span
                          style={{
                            flex: 1,
                            fontSize: 'var(--font-size-sm)',
                            color: 'var(--color-text-primary)',
                          }}
                        >
                          {opt.option_text}
                        </span>
                        {showAnswerKey && isCorrect && (
                          <span
                            style={{
                              fontSize: 'var(--font-size-xs)',
                              color: 'var(--color-success-text)',
                              fontWeight: 700,
                            }}
                          >
                            [CORRECT ANSWER]
                          </span>
                        )}
                      </label>
                    );
                  })}
                </div>
              )}

              {/* Instructor Explanation Review Box */}
              {showAnswerKey && q.options.some(o => o.explanation) && (
                <div
                  style={{
                    marginTop: 'var(--space-4)',
                    padding: 'var(--space-3)',
                    background: '#f8fafc',
                    borderLeft: '3px solid var(--color-primary)',
                    borderRadius: 'var(--radius-sm)',
                  }}
                >
                  <div
                    style={{
                      fontSize: 'var(--font-size-xs)',
                      fontWeight: 700,
                      color: 'var(--color-primary)',
                      marginBottom: '2px',
                    }}
                  >
                    Instructor Solution Guidance / Explanation:
                  </div>
                  {q.options
                    .filter(o => o.explanation)
                    .map(o => (
                      <p
                        key={o.id}
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-secondary)',
                        }}
                      >
                        <strong>{o.option_text}:</strong> {o.explanation}
                      </p>
                    ))}
                </div>
              )}
            </div>
          );
        })
      )}

      {/* Bottom Navigation */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          marginTop: 'var(--space-8)',
          paddingBottom: 'var(--space-12)',
        }}
      >
        <Button variant="outline" onClick={() => navigate(`/instructor/exams/${id}`)}>
          &larr; Exit Preview
        </Button>

        {exam.status === ExamStatus.DRAFT && (
          <Button variant="primary" onClick={() => navigate(`/instructor/exams/${id}`)}>
            Proceed to Publish Review &rarr;
          </Button>
        )}
      </div>
    </div>
  );
};
