import React, { useEffect, useState, useCallback } from 'react';
import { useParams, Link, useNavigate } from 'react-router-dom';
import { api, ApiClientError } from '../../services/api.js';
import {
  CsvImportResult,
  ExamEntity,
  QuestionEntity,
  QuestionType,
  ExamStatus,
} from '@safe-exam/shared';
import { Card } from '../../components/common/Card.js';
import { Badge } from '../../components/common/Badge.js';
import { Button } from '../../components/common/Button.js';
import { Input } from '../../components/common/Input.js';
import { Alert } from '../../components/common/Alert.js';
import { LoadingSpinner } from '../../components/common/LoadingSpinner.js';
import { Icon } from '../../components/common/Icon.js';
import { Modal } from '../../components/common/Modal.js';

interface OptionDraft {
  option_text: string;
  is_correct: boolean;
  explanation?: string;
}

export const QuestionEditorPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();

  const [exam, setExam] = useState<ExamEntity | null>(null);
  const [questions, setQuestions] = useState<QuestionEntity[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Question Form State (Add / Edit)
  const [isEditingQuestion, setIsEditingQuestion] = useState(false);
  const [editingQuestionId, setEditingQuestionId] = useState<string | null>(null);
  const [promptText, setPromptText] = useState('');
  const [questionType, setQuestionType] = useState<QuestionType>(QuestionType.SINGLE_CHOICE);
  const [points, setPoints] = useState(1.0);
  const [options, setOptions] = useState<OptionDraft[]>([
    { option_text: '', is_correct: true },
    { option_text: '', is_correct: false },
  ]);
  const [gradingRubric, setGradingRubric] = useState('');
  const [maxAnswerLength, setMaxAnswerLength] = useState(4000);
  const [responseInstructions, setResponseInstructions] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [savingQuestion, setSavingQuestion] = useState(false);

  // Question Bank Modal State
  const [isBankModalOpen, setIsBankModalOpen] = useState(false);
  const [bankQuestions, setBankQuestions] = useState<
    (QuestionEntity & { source_exam_title: string; source_exam_id: string })[]
  >([]);
  const [bankLoading, setBankLoading] = useState(false);
  const [bankSearch, setBankSearch] = useState('');
  const [selectedBankIds, setSelectedBankIds] = useState<string[]>([]);
  const [importing, setImporting] = useState(false);

  // Delete Confirmation State
  const [questionToDelete, setQuestionToDelete] = useState<QuestionEntity | null>(null);
  const [deleting, setDeleting] = useState(false);

  // Bulk CSV/JSON Import Modal State
  const [isBulkModalOpen, setIsBulkModalOpen] = useState(false);
  const [bulkFormat, setBulkFormat] = useState<'csv' | 'json'>('csv');
  const [bulkContent, setBulkContent] = useState('');
  const [bulkPreview, setBulkPreview] = useState<CsvImportResult | null>(null);
  const [bulkLoading, setBulkLoading] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);

  const handleBulkFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.json')) {
      setBulkFormat('json');
    } else if (file.name.toLowerCase().endsWith('.csv')) {
      setBulkFormat('csv');
    }
    const text = await file.text();
    setBulkContent(text);
    setBulkPreview(null);
    setBulkError(null);
  };

  const handleBulkImport = async (dryRun: boolean) => {
    if (!id || !bulkContent.trim() || bulkLoading) return;
    setBulkLoading(true);
    setBulkError(null);
    try {
      const result = await api.importQuestionsBulk(
        id,
        { format: bulkFormat, content: bulkContent },
        dryRun
      );
      setBulkPreview(result);
      if (!dryRun && result.errors.length === 0) {
        setActionSuccess(
          `Imported ${result.imported_count} question(s) (${result.skipped_count} skipped).`
        );
        setIsBulkModalOpen(false);
        setBulkContent('');
        setBulkPreview(null);
        await loadExamAndQuestions();
      }
    } catch (err) {
      setBulkError(
        err instanceof ApiClientError ? err.message : 'Bulk question import request failed.'
      );
    } finally {
      setBulkLoading(false);
    }
  };

  const loadExamAndQuestions = useCallback(async () => {
    if (!id) return;
    try {
      setLoading(true);
      setError(null);
      const data = await api.getExam(id);
      setExam(data);
      setQuestions(data.questions || []);
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to load examination.');
      }
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    loadExamAndQuestions();
  }, [loadExamAndQuestions]);

  // Adjust options draft when question type changes
  const handleTypeChange = (newType: QuestionType) => {
    setQuestionType(newType);
    if (newType === QuestionType.WRITTEN_RESPONSE) {
      setOptions([]);
    } else if (newType === QuestionType.TRUE_FALSE) {
      setOptions([
        { option_text: 'True', is_correct: true },
        { option_text: 'False', is_correct: false },
      ]);
    } else if (options.length < 2) {
      setOptions([
        { option_text: '', is_correct: true },
        { option_text: '', is_correct: false },
      ]);
    }
  };

  const handleOptionCorrectToggle = (index: number) => {
    if (questionType === QuestionType.SINGLE_CHOICE || questionType === QuestionType.TRUE_FALSE) {
      // Radio behavior: exactly one correct
      setOptions(prev =>
        prev.map((opt, i) => ({
          ...opt,
          is_correct: i === index,
        }))
      );
    } else {
      // Checkbox behavior: toggle current
      setOptions(prev =>
        prev.map((opt, i) => (i === index ? { ...opt, is_correct: !opt.is_correct } : opt))
      );
    }
  };

  const handleOptionTextChange = (index: number, text: string) => {
    setOptions(prev => prev.map((opt, i) => (i === index ? { ...opt, option_text: text } : opt)));
  };

  const addOption = () => {
    if (options.length >= 10) return;
    setOptions(prev => [...prev, { option_text: '', is_correct: false }]);
  };

  const removeOption = (index: number) => {
    if (options.length <= 2) return;
    setOptions(prev => prev.filter((_, i) => i !== index));
  };

  const resetForm = () => {
    setIsEditingQuestion(false);
    setEditingQuestionId(null);
    setPromptText('');
    setQuestionType(QuestionType.SINGLE_CHOICE);
    setPoints(1.0);
    setOptions([
      { option_text: '', is_correct: true },
      { option_text: '', is_correct: false },
    ]);
    setGradingRubric('');
    setMaxAnswerLength(4000);
    setResponseInstructions('');
    setFormError(null);
  };

  const startEditQuestion = (q: QuestionEntity) => {
    setIsEditingQuestion(true);
    setEditingQuestionId(q.id);
    setPromptText(q.question_text);
    setQuestionType(q.question_type);
    setPoints(q.points);
    setOptions(
      q.options.map(o => ({
        option_text: o.option_text,
        is_correct: o.is_correct,
        explanation: o.explanation || undefined,
      }))
    );
    setGradingRubric(q.grading_rubric || '');
    setMaxAnswerLength(q.max_answer_length || 4000);
    setResponseInstructions(q.response_instructions || '');
    setFormError(null);
    window.scrollTo({ top: 300, behavior: 'smooth' });
  };

  const handleSaveQuestion = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!id) return;

    if (!promptText.trim()) {
      setFormError('Question prompt text is required.');
      return;
    }

    if (points <= 0 || points > 100) {
      setFormError('Points must be between 0.01 and 100.');
      return;
    }

    if (questionType === QuestionType.WRITTEN_RESPONSE) {
      if (maxAnswerLength < 50 || maxAnswerLength > 20000) {
        setFormError('Maximum answer length must be between 50 and 20,000 characters.');
        return;
      }
    } else {
      for (let i = 0; i < options.length; i++) {
        if (!options[i].option_text.trim()) {
          setFormError(`Option #${i + 1} text cannot be empty.`);
          return;
        }
      }

      const correctCount = options.filter(o => o.is_correct).length;
      if (questionType === QuestionType.SINGLE_CHOICE || questionType === QuestionType.TRUE_FALSE) {
        if (correctCount !== 1) {
          setFormError('Please select exactly one correct answer option.');
          return;
        }
      } else if (questionType === QuestionType.MULTIPLE_CHOICE) {
        if (correctCount < 1) {
          setFormError('Multiple choice questions require at least one correct answer option.');
          return;
        }
      }
    }

    try {
      setSavingQuestion(true);
      setFormError(null);

      const isWritten = questionType === QuestionType.WRITTEN_RESPONSE;
      const payload = {
        question_text: promptText.trim(),
        question_type: questionType,
        points: Number(points),
        options: isWritten
          ? []
          : options.map(o => ({
              option_text: o.option_text.trim(),
              is_correct: o.is_correct,
              explanation: o.explanation?.trim() || null,
            })),
        grading_rubric: isWritten ? gradingRubric.trim() || null : null,
        max_answer_length: isWritten ? Number(maxAnswerLength) : null,
        response_instructions: isWritten ? responseInstructions.trim() || null : null,
      };

      if (editingQuestionId) {
        await api.updateQuestion(id, editingQuestionId, payload);
        setActionSuccess('Question updated successfully.');
      } else {
        await api.addQuestion(id, payload);
        setActionSuccess('Question added successfully.');
      }

      resetForm();
      await loadExamAndQuestions();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setFormError(err.message);
      } else {
        setFormError('Failed to save question.');
      }
    } finally {
      setSavingQuestion(false);
    }
  };

  const handleDeleteQuestion = async () => {
    if (!id || !questionToDelete) return;
    try {
      setDeleting(true);
      await api.deleteQuestion(id, questionToDelete.id);
      setActionSuccess('Question deleted successfully.');
      setQuestionToDelete(null);
      await loadExamAndQuestions();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to delete question.');
      }
    } finally {
      setDeleting(false);
    }
  };

  const handleMoveOrder = async (index: number, direction: 'UP' | 'DOWN') => {
    if (!id) return;
    const targetIndex = direction === 'UP' ? index - 1 : index + 1;
    if (targetIndex < 0 || targetIndex >= questions.length) return;

    const newQuestions = [...questions];
    const temp = newQuestions[index];
    newQuestions[index] = newQuestions[targetIndex];
    newQuestions[targetIndex] = temp;

    const orders = newQuestions.map((q, idx) => ({
      id: q.id,
      order: idx + 1,
    }));

    try {
      const res = await api.reorderQuestions(id, orders);
      setQuestions(res.questions);
      setActionSuccess('Question order updated.');
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to reorder questions.');
      }
    }
  };

  // Open Question Bank Modal
  const openBankModal = async () => {
    setIsBankModalOpen(true);
    setSelectedBankIds([]);
    try {
      setBankLoading(true);
      const res = await api.getQuestionBank(id, bankSearch);
      setBankQuestions(res.questions);
    } catch {
      setError('Failed to load question bank.');
    } finally {
      setBankLoading(false);
    }
  };

  const handleBankSearch = async () => {
    try {
      setBankLoading(true);
      const res = await api.getQuestionBank(id, bankSearch);
      setBankQuestions(res.questions);
    } catch {
      setError('Failed to search question bank.');
    } finally {
      setBankLoading(false);
    }
  };

  const handleImportQuestions = async () => {
    if (!id || selectedBankIds.length === 0) return;
    try {
      setImporting(true);
      const res = await api.importQuestions(id, selectedBankIds);
      setActionSuccess(
        `Successfully imported ${res.imported.length} question(s) from question bank.`
      );
      setIsBankModalOpen(false);
      await loadExamAndQuestions();
    } catch (err) {
      if (err instanceof ApiClientError) {
        setError(err.message);
      } else {
        setError('Failed to import questions.');
      }
    } finally {
      setImporting(false);
    }
  };

  if (loading) {
    return <LoadingSpinner label="Loading examination questions..." fullScreen />;
  }

  const isLocked = exam?.status !== ExamStatus.DRAFT;
  const totalPoints = questions.reduce((sum, q) => sum + q.points, 0);

  return (
    <div className="question-editor-page" style={{ maxWidth: '900px', margin: '0 auto' }}>
      <div className="page-header">
        <div>
          <div style={{ marginBottom: 'var(--space-2)' }}>
            <Link
              to="/instructor/exams"
              style={{
                color: 'var(--color-primary)',
                textDecoration: 'none',
                fontSize: 'var(--font-size-sm)',
              }}
            >
              &larr; Back to Examination List
            </Link>
          </div>
          <h1 className="page-title">Question Authoring & Bank</h1>
          <p className="page-subtitle">
            Exam: <strong>{exam?.title}</strong> &bull; Status:{' '}
            <Badge variant={isLocked ? 'success' : 'warning'}>{exam?.status}</Badge>
          </p>
        </div>

        <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
          <Button
            variant="outline"
            size="sm"
            onClick={() => navigate(`/instructor/exams/${id}/preview`)}
          >
            Preview Exam
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={() => navigate(`/instructor/exams/${id}/assignments`)}
          >
            Manage Students &rarr;
          </Button>
        </div>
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

      {/* Overview Metric Bar */}
      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          background: 'var(--color-surface)',
          padding: 'var(--space-4) var(--space-6)',
          borderRadius: 'var(--radius-lg)',
          border: '1px solid var(--color-border)',
          marginBottom: 'var(--space-6)',
          flexWrap: 'wrap',
          gap: 'var(--space-3)',
        }}
      >
        <div>
          <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
            Total Questions:{' '}
          </span>
          <strong style={{ fontSize: 'var(--font-size-lg)', color: 'var(--color-text-primary)' }}>
            {questions.length}
          </strong>
        </div>

        <div>
          <span style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-muted)' }}>
            Total Examination Points:{' '}
          </span>
          <strong style={{ fontSize: 'var(--font-size-lg)', color: 'var(--color-primary)' }}>
            {totalPoints.toFixed(1)} pts
          </strong>
        </div>

        {!isLocked && (
          <div style={{ display: 'flex', gap: 'var(--space-2)', flexWrap: 'wrap' }}>
            <Button variant="outline" size="sm" onClick={openBankModal}>
              Import from Question Bank
            </Button>
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                setBulkError(null);
                setBulkPreview(null);
                setIsBulkModalOpen(true);
              }}
            >
              Import Questions
            </Button>
          </div>
        )}
      </div>

      {isLocked && (
        <Alert variant="warning" title="Examination Locked">
          This examination is published or closed. Questions cannot be added, edited, or reordered.
        </Alert>
      )}

      {/* Add / Edit Question Form Container (Only if Draft) */}
      {!isLocked && (
        <div style={{ marginBottom: 'var(--space-8)' }}>
          <Card
            title={editingQuestionId ? 'Edit Question' : 'Add New Question'}
            subtitle="Configure question prompt, answer choices, and scoring points"
          >
            {formError && (
              <Alert variant="danger" title="Validation Error">
                {formError}
              </Alert>
            )}

            <form onSubmit={handleSaveQuestion}>
              <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-4)' }}>
                <div className="input-group">
                  <label htmlFor="question-prompt" className="input-label">
                    Question Prompt / Text *
                  </label>
                  <textarea
                    id="question-prompt"
                    rows={3}
                    className="input-field"
                    style={{ resize: 'vertical' }}
                    placeholder="Enter question text or statement..."
                    value={promptText}
                    onChange={e => setPromptText(e.target.value)}
                  />
                </div>

                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                    gap: 'var(--space-4)',
                  }}
                >
                  <div className="input-group">
                    <label htmlFor="question-type" className="input-label">
                      Question Type *
                    </label>
                    <select
                      id="question-type"
                      className="input-field"
                      value={questionType}
                      onChange={e => handleTypeChange(e.target.value as QuestionType)}
                    >
                      <option value={QuestionType.SINGLE_CHOICE}>
                        Single Choice (One Correct)
                      </option>
                      <option value={QuestionType.MULTIPLE_CHOICE}>
                        Multiple Choice (One or More Correct)
                      </option>
                      <option value={QuestionType.TRUE_FALSE}>True / False</option>
                      <option value={QuestionType.WRITTEN_RESPONSE}>
                        Written / Essay Response (Manual Grading)
                      </option>
                    </select>
                  </div>

                  <Input
                    label="Points *"
                    type="number"
                    min={0.1}
                    max={100}
                    step="any"
                    value={points}
                    onChange={e => setPoints(parseFloat(e.target.value) || 0)}
                  />
                </div>

                {/* Type-specific Answer Configuration */}
                {questionType === QuestionType.WRITTEN_RESPONSE ? (
                  <div
                    style={{
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 'var(--space-4)',
                      padding: 'var(--space-4)',
                      background: 'var(--color-bg)',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--color-border)',
                    }}
                  >
                    <div className="input-group">
                      <label htmlFor="response-instructions" className="input-label">
                        Response Instructions for Student (Optional)
                      </label>
                      <textarea
                        id="response-instructions"
                        rows={2}
                        className="input-field"
                        placeholder="Guidance shown to students during the exam (e.g., explain step-by-step reasoning)..."
                        value={responseInstructions}
                        onChange={e => setResponseInstructions(e.target.value)}
                      />
                    </div>

                    <Input
                      id="max-answer-length"
                      label="Maximum Answer Length (Characters) *"
                      type="number"
                      min={50}
                      max={20000}
                      step={50}
                      value={maxAnswerLength}
                      onChange={e => setMaxAnswerLength(parseInt(e.target.value, 10) || 4000)}
                    />

                    <div className="input-group">
                      <label htmlFor="grading-rubric" className="input-label">
                        Private Grading Rubric / Model Criteria (Instructors Only)
                      </label>
                      <textarea
                        id="grading-rubric"
                        rows={3}
                        className="input-field"
                        placeholder="Confidential rubric and key points used when grading student submissions..."
                        value={gradingRubric}
                        onChange={e => setGradingRubric(e.target.value)}
                      />
                      <span
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-muted)',
                        }}
                      >
                        Strictly hidden from students during examination attempts and result views.
                      </span>
                    </div>
                  </div>
                ) : (
                  <div>
                    <label className="input-label" style={{ marginBottom: 'var(--space-2)' }}>
                      Answer Options & Correct Answer Key *
                    </label>
                    <p
                      style={{
                        fontSize: 'var(--font-size-xs)',
                        color: 'var(--color-text-muted)',
                        marginBottom: 'var(--space-3)',
                      }}
                    >
                      {questionType === QuestionType.SINGLE_CHOICE ||
                      questionType === QuestionType.TRUE_FALSE
                        ? 'Select the radio button next to the single correct option.'
                        : 'Select the checkboxes next to all applicable correct options.'}
                    </p>

                    <div
                      style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}
                    >
                      {options.map((opt, idx) => (
                        <div key={idx} className="option-builder-row">
                          <input
                            type={
                              questionType === QuestionType.MULTIPLE_CHOICE ? 'checkbox' : 'radio'
                            }
                            name="correct_option"
                            checked={opt.is_correct}
                            onChange={() => handleOptionCorrectToggle(idx)}
                            style={{ width: '20px', height: '20px', cursor: 'pointer' }}
                            aria-label={`Mark option ${idx + 1} as correct`}
                          />
                          <input
                            type="text"
                            className="input-field"
                            aria-label={`Option ${idx + 1} text`}
                            placeholder={`Option ${idx + 1} text...`}
                            value={opt.option_text}
                            disabled={questionType === QuestionType.TRUE_FALSE}
                            onChange={e => handleOptionTextChange(idx, e.target.value)}
                          />
                          {questionType !== QuestionType.TRUE_FALSE && options.length > 2 && (
                            <Button
                              variant="ghost"
                              size="sm"
                              type="button"
                              onClick={() => removeOption(idx)}
                              aria-label={`Remove option ${idx + 1}`}
                            >
                              &times;
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>

                    {questionType !== QuestionType.TRUE_FALSE && options.length < 10 && (
                      <div style={{ marginTop: 'var(--space-3)' }}>
                        <Button variant="outline" size="sm" type="button" onClick={addOption}>
                          + Add Another Option
                        </Button>
                      </div>
                    )}
                  </div>
                )}

                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'flex-end',
                    gap: 'var(--space-3)',
                    marginTop: 'var(--space-4)',
                  }}
                >
                  {isEditingQuestion && (
                    <Button variant="outline" type="button" onClick={resetForm}>
                      Cancel Editing
                    </Button>
                  )}
                  <Button variant="primary" type="submit" isLoading={savingQuestion}>
                    {editingQuestionId ? 'Update Question' : 'Save Question'}
                  </Button>
                </div>
              </div>
            </form>
          </Card>
        </div>
      )}

      {/* Existing Questions List */}
      <div>
        <h2
          style={{
            fontSize: 'var(--font-size-lg)',
            fontWeight: 600,
            marginBottom: 'var(--space-4)',
          }}
        >
          Examination Questions ({questions.length})
        </h2>

        {questions.length === 0 ? (
          <div
            style={{
              textAlign: 'center',
              padding: 'var(--space-8)',
              background: 'var(--color-surface)',
              borderRadius: 'var(--radius-lg)',
              border: '1px solid var(--color-border)',
            }}
          >
            <p style={{ color: 'var(--color-text-muted)', marginBottom: 'var(--space-4)' }}>
              No questions have been added to this examination yet.
            </p>
            <p style={{ fontSize: 'var(--font-size-sm)', color: 'var(--color-text-secondary)' }}>
              Add a new question above or import questions from your question bank.
            </p>
          </div>
        ) : (
          <div className="question-list">
            {questions.map((q, index) => (
              <div key={q.id} className="question-card">
                <div className="question-header">
                  <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--space-2)' }}>
                    <span style={{ fontWeight: 700, color: 'var(--color-primary)' }}>
                      #{q.question_order}
                    </span>
                    <Badge variant="primary">{q.question_type}</Badge>
                    <Badge variant="neutral">{q.points} pts</Badge>
                  </div>

                  {!isLocked && (
                    <div className="question-actions">
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={index === 0}
                        onClick={() => handleMoveOrder(index, 'UP')}
                        aria-label={`Move question ${q.question_order} up`}
                      >
                        ▲ Up
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={index === questions.length - 1}
                        onClick={() => handleMoveOrder(index, 'DOWN')}
                        aria-label={`Move question ${q.question_order} down`}
                      >
                        ▼ Down
                      </Button>
                      <Button variant="outline" size="sm" onClick={() => startEditQuestion(q)}>
                        Edit
                      </Button>
                      <Button variant="danger" size="sm" onClick={() => setQuestionToDelete(q)}>
                        Delete
                      </Button>
                    </div>
                  )}
                </div>

                <p
                  style={{
                    fontSize: 'var(--font-size-base)',
                    fontWeight: 500,
                    color: 'var(--color-text-primary)',
                  }}
                >
                  {q.question_text}
                </p>

                {q.question_type === QuestionType.WRITTEN_RESPONSE ? (
                  <div
                    style={{
                      marginTop: 'var(--space-3)',
                      padding: 'var(--space-3)',
                      background: 'var(--color-bg)',
                      borderRadius: 'var(--radius-md)',
                      border: '1px solid var(--color-border)',
                      fontSize: 'var(--font-size-sm)',
                    }}
                  >
                    <div style={{ color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}>
                      <strong>Written Response</strong> &bull; Max Length:{' '}
                      {q.max_answer_length || 4000} characters
                    </div>
                    {q.response_instructions && (
                      <div
                        style={{ color: 'var(--color-text-secondary)', marginBottom: '0.25rem' }}
                      >
                        <strong>Instructions:</strong> {q.response_instructions}
                      </div>
                    )}
                    {q.grading_rubric && (
                      <div style={{ color: 'var(--color-text-muted)' }}>
                        <strong>Private Rubric:</strong> {q.grading_rubric}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="options-list">
                    {q.options.map(opt => (
                      <div
                        key={opt.id}
                        className={`option-item ${opt.is_correct ? 'correct' : ''}`}
                      >
                        <span
                          style={{
                            fontWeight: 600,
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                          }}
                        >
                          {opt.is_correct ? (
                            <>
                              <Icon name="check" size={14} />
                              <span>[Correct]</span>
                            </>
                          ) : (
                            'Option'
                          )}
                        </span>
                        <span>{opt.option_text}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <Modal
        isOpen={Boolean(questionToDelete)}
        onClose={() => {
          if (!deleting) setQuestionToDelete(null);
        }}
        title={
          questionToDelete
            ? `Delete Question #${questionToDelete.question_order}`
            : 'Delete Question'
        }
        closeOnBackdrop={!deleting}
        footer={
          <>
            <Button variant="outline" onClick={() => setQuestionToDelete(null)} disabled={deleting}>
              Cancel
            </Button>
            <Button variant="danger" onClick={handleDeleteQuestion} isLoading={deleting}>
              Confirm Delete
            </Button>
          </>
        }
      >
        {questionToDelete && (
          <>
            <p style={{ color: 'var(--color-text-secondary)', marginBottom: 'var(--space-4)' }}>
              Are you sure you want to delete this question?
            </p>
            <p
              style={{
                fontStyle: 'italic',
                background: 'var(--color-surface-hover)',
                padding: 'var(--space-3)',
                borderRadius: 'var(--radius-md)',
              }}
            >
              "{questionToDelete.question_text}"
            </p>
          </>
        )}
      </Modal>

      <Modal
        isOpen={isBankModalOpen}
        onClose={() => {
          if (!importing) setIsBankModalOpen(false);
        }}
        title="Question Bank & Reuse"
        maxWidth="750px"
        closeOnBackdrop={!importing}
        footer={
          <>
            <Button variant="outline" onClick={() => setIsBankModalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={selectedBankIds.length === 0}
              onClick={handleImportQuestions}
              isLoading={importing}
            >
              Import ({selectedBankIds.length}) Selected
            </Button>
          </>
        }
      >
        <p
          style={{
            fontSize: 'var(--font-size-sm)',
            color: 'var(--color-text-secondary)',
            marginBottom: 'var(--space-4)',
          }}
        >
          Select questions from your previous examinations to import into this examination.
          Questions are copied as independent instances.
        </p>

        <div style={{ display: 'flex', gap: 'var(--space-2)', marginBottom: 'var(--space-4)' }}>
          <input
            type="text"
            className="input-field"
            placeholder="Search questions by text or exam title..."
            value={bankSearch}
            onChange={e => setBankSearch(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && handleBankSearch()}
          />
          <Button variant="outline" size="sm" onClick={handleBankSearch}>
            Search
          </Button>
        </div>

        {bankLoading ? (
          <LoadingSpinner label="Searching bank..." fullScreen={false} />
        ) : bankQuestions.length === 0 ? (
          <p
            style={{
              textAlign: 'center',
              color: 'var(--color-text-muted)',
              padding: 'var(--space-4)',
            }}
          >
            No questions found in question bank.
          </p>
        ) : (
          <div
            style={{
              maxHeight: '350px',
              overflowY: 'auto',
              display: 'flex',
              flexDirection: 'column',
              gap: 'var(--space-2)',
            }}
          >
            {bankQuestions.map(bq => {
              const isSelected = selectedBankIds.includes(bq.id);
              return (
                <label
                  key={bq.id}
                  style={{
                    display: 'flex',
                    alignItems: 'flex-start',
                    gap: 'var(--space-3)',
                    padding: 'var(--space-3)',
                    background: isSelected ? 'var(--color-primary-light)' : 'var(--color-bg)',
                    border: `1px solid ${isSelected ? 'var(--color-primary)' : 'var(--color-border)'}`,
                    borderRadius: 'var(--radius-md)',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => {
                      setSelectedBankIds(prev =>
                        isSelected ? prev.filter(x => x !== bq.id) : [...prev, bq.id]
                      );
                    }}
                    style={{ marginTop: '3px' }}
                  />
                  <div style={{ flex: 1 }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        marginBottom: '2px',
                      }}
                    >
                      <span
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          color: 'var(--color-text-muted)',
                        }}
                      >
                        Source: <strong>{bq.source_exam_title}</strong>
                      </span>
                      <span
                        style={{
                          fontSize: 'var(--font-size-xs)',
                          fontWeight: 600,
                          color: 'var(--color-primary)',
                        }}
                      >
                        {bq.points} pts
                      </span>
                    </div>
                    <p
                      style={{
                        fontSize: 'var(--font-size-sm)',
                        color: 'var(--color-text-primary)',
                      }}
                    >
                      {bq.question_text}
                    </p>
                  </div>
                </label>
              );
            })}
          </div>
        )}
      </Modal>

      <Modal
        isOpen={isBulkModalOpen}
        onClose={() => {
          if (!bulkLoading) setIsBulkModalOpen(false);
        }}
        title="Import Questions (CSV / JSON)"
        description="Upload a file or paste question rows. Preview validates every row before committing."
        maxWidth="760px"
        closeOnBackdrop={!bulkLoading}
        footer={
          <>
            <Button
              variant="outline"
              disabled={bulkLoading}
              onClick={() => setIsBulkModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="secondary"
              disabled={bulkLoading || !bulkContent.trim()}
              isLoading={bulkLoading}
              onClick={() => void handleBulkImport(true)}
            >
              Preview Import
            </Button>
            <Button
              variant="primary"
              disabled={
                bulkLoading || !bulkPreview || bulkPreview.errors.length > 0 || !bulkContent.trim()
              }
              isLoading={bulkLoading}
              onClick={() => void handleBulkImport(false)}
            >
              Commit Import
            </Button>
          </>
        }
      >
        {bulkError && (
          <Alert variant="danger" title="Import Error">
            {bulkError}
          </Alert>
        )}

        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fit, minmax(min(200px, 100%), 1fr))',
            gap: 'var(--space-3)',
            marginBottom: 'var(--space-3)',
          }}
        >
          <div className="input-group" style={{ marginBottom: 0 }}>
            <label htmlFor="bulk-question-format" className="input-label">
              Format
            </label>
            <select
              id="bulk-question-format"
              className="input-field"
              value={bulkFormat}
              onChange={e => {
                setBulkFormat(e.target.value as 'csv' | 'json');
                setBulkPreview(null);
              }}
            >
              <option value="csv">CSV</option>
              <option value="json">JSON</option>
            </select>
          </div>
          <div className="input-group" style={{ marginBottom: 0 }}>
            <label htmlFor="bulk-question-file" className="input-label">
              Upload File (.csv or .json)
            </label>
            <input
              id="bulk-question-file"
              type="file"
              accept=".csv,.json,text/csv,application/json"
              className="input-field"
              onChange={e => void handleBulkFileChange(e)}
            />
          </div>
        </div>

        <p
          style={{
            fontSize: 'var(--font-size-xs)',
            color: 'var(--color-text-muted)',
            marginBottom: 'var(--space-2)',
          }}
        >
          CSV columns:{' '}
          <code>
            type,prompt,points,options_json,correct_json,instructions,max_answer_length,rubric
          </code>
        </p>

        <div className="input-group">
          <label htmlFor="bulk-question-content" className="input-label">
            Question Payload
          </label>
          <textarea
            id="bulk-question-content"
            rows={6}
            className="input-field mono-value"
            placeholder={
              bulkFormat === 'csv'
                ? 'type,prompt,points,options_json,correct_json,instructions,max_answer_length,rubric'
                : '[{"type":"TRUE_FALSE","prompt":"...","points":1}]'
            }
            value={bulkContent}
            onChange={e => {
              setBulkContent(e.target.value);
              setBulkPreview(null);
            }}
          />
        </div>

        {bulkPreview && (
          <div style={{ marginTop: 'var(--space-3)' }}>
            <Alert
              variant={bulkPreview.errors.length > 0 ? 'warning' : 'success'}
              title="Import Validation Preview"
            >
              Total rows: <strong>{bulkPreview.total_rows}</strong> | Valid / Imported:{' '}
              <strong>{bulkPreview.imported_count}</strong> | Skipped:{' '}
              <strong>{bulkPreview.skipped_count}</strong> | Errors:{' '}
              <strong>{bulkPreview.errors.length}</strong>
            </Alert>
            {bulkPreview.errors.length > 0 && (
              <div className="table-container" style={{ maxHeight: '180px', overflowY: 'auto' }}>
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Row</th>
                      <th>Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {bulkPreview.errors.map((err, i) => (
                      <tr key={`${err.row}-${i}`}>
                        <td className="tabular-nums">{err.row}</td>
                        <td>{err.reason}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </Modal>
    </div>
  );
};
