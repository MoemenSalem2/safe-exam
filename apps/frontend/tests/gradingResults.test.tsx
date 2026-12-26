import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import {
  AnswerGradingStatus,
  ExamAttemptStatus,
  ExamStatus,
  GradingStatus,
  QuestionType,
  type ExamGradebookResponse,
  type GradingDashboardOverview,
  type InstructorAttemptGradingDetail,
  type PublicationReadinessSummary,
  type StudentPublishedResultDetail,
  type StudentPublishedResultSummary,
} from '@safe-exam/shared';
import { api } from '../src/services/api.js';
import { GradingDashboardPage } from '../src/pages/instructor/GradingDashboardPage.js';
import { ExamGradebookPage } from '../src/pages/instructor/ExamGradebookPage.js';
import { AttemptGradingPage } from '../src/pages/instructor/AttemptGradingPage.js';
import { StudentResultsPage } from '../src/pages/student/StudentResultsPage.js';
import { StudentResultDetailPage } from '../src/pages/student/StudentResultDetailPage.js';

const mockOverview: GradingDashboardOverview = {
  total_submitted_attempts: 4,
  pending_manual_attempts: 1,
  ready_to_publish_attempts: 2,
  published_attempts: 1,
  exams: [
    {
      id: 'exam-gr-1',
      title: 'Distributed Systems Midterm',
      status: ExamStatus.PUBLISHED,
      end_window: '2026-12-01T12:00:00.000Z',
      total_points: 20,
      passing_score: 50,
      submitted_attempts_count: 2,
      auto_graded_count: 0,
      pending_manual_count: 1,
      in_progress_grading_count: 0,
      graded_count: 1,
      published_count: 0,
      results_published_at: null,
      allow_solution_review: false,
    },
  ],
};

const mockGradebook: ExamGradebookResponse = {
  exam: {
    id: 'exam-gr-1',
    title: 'Distributed Systems Midterm',
    status: ExamStatus.PUBLISHED,
    passing_score: 50,
    total_points: 20,
    allow_solution_review: false,
    results_published_at: null,
  },
  summary: {
    total_submitted: 2,
    graded_count: 1,
    pending_manual_count: 1,
    published_count: 0,
    average_score: 14,
    average_percentage: 70,
    pass_rate: 100,
  },
  attempts: [
    {
      attempt_id: 'att-stu-1',
      exam_id: 'exam-gr-1',
      student_id: 'stu-1',
      student_name: 'Alice Candidate',
      student_email: 'alice@safeexam.edu',
      attempt_number: 1,
      attempt_status: ExamAttemptStatus.SUBMITTED,
      started_at: '2026-11-29T01:00:00.000Z',
      submitted_at: '2026-11-29T01:25:00.000Z',
      max_possible_score: 20,
      auto_graded_score: 10,
      manual_graded_score: 0,
      total_score: 10,
      percentage_score: 50,
      is_passed: true,
      grading_status: GradingStatus.PENDING_MANUAL,
      is_result_published: false,
      result_published_at: null,
      pending_manual_questions: 1,
      total_written_questions: 1,
    },
  ],
  total: 1,
  page: 1,
  limit: 20,
};

const mockAttemptDetail: InstructorAttemptGradingDetail = {
  attempt_id: 'att-stu-1',
  exam_id: 'exam-gr-1',
  exam_title: 'Distributed Systems Midterm',
  passing_score: 50,
  student_id: 'stu-1',
  student_name: 'Alice Candidate',
  student_email: 'alice@safeexam.edu',
  attempt_number: 1,
  attempt_status: ExamAttemptStatus.SUBMITTED,
  started_at: '2026-11-29T01:00:00.000Z',
  expires_at: '2026-11-29T02:00:00.000Z',
  submitted_at: '2026-11-29T01:25:00.000Z',
  max_possible_score: 20,
  auto_graded_score: 10,
  manual_graded_score: 0,
  total_score: 10,
  percentage_score: 50,
  is_passed: true,
  grading_status: GradingStatus.PENDING_MANUAL,
  grading_completed_at: null,
  is_result_published: false,
  result_published_at: null,
  answers: [
    {
      answer_id: 'ans-w-1',
      question_id: 'q-w-1',
      question_order: 2,
      question_text: 'Explain Raft leader election.',
      question_type: QuestionType.WRITTEN_RESPONSE,
      points: 10,
      grading_rubric: 'Mention term numbers and majority quorum.',
      response_instructions: 'Keep concise.',
      max_answer_length: 1000,
      options: [],
      selected_options: [],
      text_answer: 'Nodes increment term and request votes from a majority quorum.',
      saved_at: '2026-11-29T01:20:00.000Z',
      is_correct: null,
      awarded_points: null,
      grading_status: AnswerGradingStatus.MANUAL_PENDING,
      grader_id: null,
      grader_name: null,
      grader_feedback: null,
      graded_at: null,
    },
  ],
  history: [],
};

const mockStudentResults: StudentPublishedResultSummary[] = [
  {
    attempt_id: 'att-pub-1',
    exam_id: 'exam-gr-1',
    exam_title: 'Distributed Systems Midterm',
    attempt_number: 1,
    submitted_at: '2026-11-29T01:25:00.000Z',
    total_score: 18,
    max_possible_score: 20,
    percentage_score: 90,
    passing_score: 50,
    is_passed: true,
    grading_status: GradingStatus.GRADED,
    result_published_at: '2026-11-29T02:00:00.000Z',
    allow_solution_review: false,
    has_written_feedback: true,
  },
];

const mockStudentDetailHiddenKeys: StudentPublishedResultDetail = {
  attempt_id: 'att-pub-1',
  exam_id: 'exam-gr-1',
  exam_title: 'Distributed Systems Midterm',
  description: null,
  attempt_number: 1,
  started_at: '2026-11-29T01:00:00.000Z',
  submitted_at: '2026-11-29T01:25:00.000Z',
  total_score: 18,
  max_possible_score: 20,
  auto_graded_score: 10,
  manual_graded_score: 8,
  percentage_score: 90,
  passing_score: 50,
  is_passed: true,
  grading_status: GradingStatus.GRADED,
  result_published_at: '2026-11-29T02:00:00.000Z',
  allow_solution_review: false,
  questions: [
    {
      question_id: 'q-1',
      question_order: 1,
      question_text: 'Which protocol is L4?',
      question_type: QuestionType.SINGLE_CHOICE,
      points: 10,
      awarded_points: 10,
      is_correct: true,
      grading_status: AnswerGradingStatus.AUTO_GRADED,
      selected_options: ['opt-1'],
      text_answer: null,
      grader_feedback: null,
      options: [
        { id: 'opt-1', option_order: 1, option_text: 'TCP', was_selected: true },
        { id: 'opt-2', option_order: 2, option_text: 'ICMP', was_selected: false },
      ],
    },
    {
      question_id: 'q-2',
      question_order: 2,
      question_text: 'Explain Raft leader election.',
      question_type: QuestionType.WRITTEN_RESPONSE,
      points: 10,
      awarded_points: 8,
      is_correct: false,
      grading_status: AnswerGradingStatus.GRADED,
      selected_options: [],
      text_answer: 'Nodes increment term and collect majority votes.',
      grader_feedback: 'Strong concise summary.',
      options: [],
    },
  ],
};

describe('Phase 3.6 — Grading & Results Frontend Components', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('GradingDashboardPage displays aggregate stats and exam gradebook links', async () => {
    vi.spyOn(api, 'getGradingDashboard').mockResolvedValue(mockOverview);

    render(
      <MemoryRouter initialEntries={['/instructor/grading']}>
        <Routes>
          <Route path="/instructor/grading" element={<GradingDashboardPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Distributed Systems Midterm')).toBeInTheDocument();
    });
    expect(screen.getByText('1 Pending')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Open Gradebook' })).toBeInTheDocument();
  });

  it('ExamGradebookPage loads attempts and shows pre-publication blockers when manual grading is pending', async () => {
    vi.spyOn(api, 'getExamGradebook').mockResolvedValue(mockGradebook);
    const blockedSummary: PublicationReadinessSummary = {
      exam_id: 'exam-gr-1',
      exam_title: 'Distributed Systems Midterm',
      total_submitted_attempts: 2,
      graded_ready_count: 1,
      already_published_count: 0,
      blocked_pending_manual_count: 1,
      in_progress_attempts_count: 0,
      allow_solution_review: false,
      can_publish: false,
      blockers: ['1 submitted attempt(s) still have pending manual grading items.'],
      results_published_at: null,
    };
    vi.spyOn(api, 'getPublicationSummary').mockResolvedValue(blockedSummary);

    render(
      <MemoryRouter initialEntries={['/instructor/grading/exams/exam-gr-1']}>
        <Routes>
          <Route path="/instructor/grading/exams/:examId" element={<ExamGradebookPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('Alice Candidate')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Publish Results' }));

    await waitFor(() => {
      expect(screen.getByText('Publication Blocked')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Confirm & Publish Results/i })).toBeDisabled();
  });

  it('AttemptGradingPage displays written answer + rubric and finalizes manual grade', async () => {
    vi.spyOn(api, 'getAttemptGradingDetail').mockResolvedValue(mockAttemptDetail);
    const finalizeSpy = vi.spyOn(api, 'finalizeManualGrade').mockResolvedValue({
      ...mockAttemptDetail,
      manual_graded_score: 8,
      total_score: 18,
      percentage_score: 90,
      grading_status: GradingStatus.GRADED,
      answers: [
        {
          ...mockAttemptDetail.answers[0],
          awarded_points: 8,
          grading_status: AnswerGradingStatus.GRADED,
          grader_feedback: 'Great quorum point.',
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={['/instructor/grading/attempts/att-stu-1']}>
        <Routes>
          <Route path="/instructor/grading/attempts/:attemptId" element={<AttemptGradingPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(
        screen.getByText('Nodes increment term and request votes from a majority quorum.')
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/Mention term numbers and majority quorum/)).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText(/Score \(0 - 10\)/), { target: { value: '8' } });
    fireEvent.change(screen.getByLabelText(/Grader Feedback/), {
      target: { value: 'Great quorum point.' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Finalize Grade' }));

    await waitFor(() => {
      expect(finalizeSpy).toHaveBeenCalledWith('att-stu-1', 'q-w-1', {
        score: 8,
        feedback: 'Great quorum point.',
        confirm: true,
      });
    });
  });

  it('StudentResultsPage & StudentResultDetailPage show published score/feedback and hide answer keys when disabled', async () => {
    vi.spyOn(api, 'getStudentPublishedResults').mockResolvedValue(mockStudentResults);
    vi.spyOn(api, 'getStudentPublishedResultDetail').mockResolvedValue(mockStudentDetailHiddenKeys);

    const { unmount } = render(
      <MemoryRouter initialEntries={['/student/results']}>
        <Routes>
          <Route path="/student/results" element={<StudentResultsPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(screen.getByText('18.00 / 20.00')).toBeInTheDocument();
    });
    expect(screen.getByText('PASSED')).toBeInTheDocument();
    unmount();

    render(
      <MemoryRouter initialEntries={['/student/results/att-pub-1']}>
        <Routes>
          <Route path="/student/results/:attemptId" element={<StudentResultDetailPage />} />
        </Routes>
      </MemoryRouter>
    );

    await waitFor(() => {
      expect(
        screen.getByText(/Answer keys and solution explanations are hidden/)
      ).toBeInTheDocument();
    });
    expect(screen.getByText(/Strong concise summary/)).toBeInTheDocument();
    expect(screen.queryByText('Correct Answer')).not.toBeInTheDocument();
  });
});
