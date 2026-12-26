import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { api, ApiClientError } from '../src/services/api.js';
import {
  StudentExamSummary,
  StudentExamInstructions,
  ExamAttemptEntity,
  ExamAttemptStatus,
  QuestionType,
  SubmissionReceipt,
} from '@safe-exam/shared';
import { StudentDashboardPage } from '../src/pages/student/StudentDashboardPage.js';
import { ExamInstructionsPage } from '../src/pages/student/ExamInstructionsPage.js';
import { ExamTakingPage } from '../src/pages/student/ExamTakingPage.js';
import { ExamCompletionPage } from '../src/pages/student/ExamCompletionPage.js';

// --- MOCK DATA ---

const mockStudentExams: StudentExamSummary[] = [
  {
    id: 'exam-111',
    title: 'Operating Systems Final',
    description: 'Kernel architectures, memory virtualisation, and file systems.',
    duration_minutes: 60,
    passing_score: 50.0,
    max_attempts: 1,
    start_window: '2026-11-19T00:00:00.000Z',
    end_window: '2026-11-20T23:59:59.000Z',
    total_marks: 20.0,
    question_count: 2,
    attempts_used: 0,
    active_attempt_id: null,
    active_attempt_status: null,
    student_status: 'AVAILABLE',
  },
  {
    id: 'exam-222',
    title: 'Computer Networks Midterm',
    description: 'Routing algorithms, TCP/IP, and congestion control.',
    duration_minutes: 45,
    passing_score: 60.0,
    max_attempts: 2,
    start_window: '2026-11-19T00:00:00.000Z',
    end_window: '2026-11-20T23:59:59.000Z',
    total_marks: 30.0,
    question_count: 3,
    attempts_used: 1,
    active_attempt_id: 'att-222-active',
    active_attempt_status: ExamAttemptStatus.IN_PROGRESS,
    student_status: 'IN_PROGRESS',
  },
  {
    id: 'exam-333',
    title: 'Compiler Construction',
    description: 'Lexical analysis, parsing, and LLVM IR generation.',
    duration_minutes: 90,
    passing_score: 70.0,
    max_attempts: 1,
    start_window: '2026-11-25T10:00:00.000Z',
    end_window: '2026-11-26T10:00:00.000Z',
    total_marks: 50.0,
    question_count: 5,
    attempts_used: 0,
    active_attempt_id: null,
    active_attempt_status: null,
    student_status: 'UPCOMING',
  },
  {
    id: 'exam-444',
    title: 'Algorithms & Data Structures',
    description: 'Graph algorithms, dynamic programming, and complexity.',
    duration_minutes: 60,
    passing_score: 60.0,
    max_attempts: 1,
    start_window: '2026-11-10T00:00:00.000Z',
    end_window: '2026-11-11T23:59:59.000Z',
    total_marks: 40.0,
    question_count: 4,
    attempts_used: 1,
    active_attempt_id: null,
    active_attempt_status: null,
    student_status: 'COMPLETED',
  },
];

const mockInstructions: StudentExamInstructions = {
  id: 'exam-111',
  title: 'Operating Systems Final',
  description: 'Kernel architectures, memory virtualisation, and file systems.',
  duration_minutes: 60,
  passing_score: 50.0,
  max_attempts: 1,
  start_window: '2026-11-19T00:00:00.000Z',
  end_window: '2026-11-20T23:59:59.000Z',
  question_count: 2,
  total_marks: 20.0,
  attempts_used: 0,
  active_attempt_id: null,
  is_eligible: true,
  ineligibility_reason: null,
  question_types: [QuestionType.SINGLE_CHOICE, QuestionType.MULTIPLE_CHOICE],
  server_time: new Date().toISOString(),
};

const mockAttempt: ExamAttemptEntity = {
  id: 'att-111-active',
  exam_id: 'exam-111',
  exam_title: 'Operating Systems Final',
  description: 'Kernel architectures, memory virtualisation, and file systems.',
  student_id: 'stu-current',
  attempt_number: 1,
  status: ExamAttemptStatus.IN_PROGRESS,
  started_at: new Date(Date.now() - 60000).toISOString(),
  expires_at: new Date(Date.now() + 3540000).toISOString(), // ~59 mins remaining
  submitted_at: null,
  total_marks: 20.0,
  question_count: 2,
  duration_minutes: 60,
  questions: [
    {
      id: 'q-1',
      question_order: 1,
      question_text: 'Which system call creates a child process in UNIX?',
      question_type: QuestionType.SINGLE_CHOICE,
      points: 10.0,
      options: [
        { id: 'opt-1a', option_order: 1, option_text: 'fork()' },
        { id: 'opt-1b', option_order: 2, option_text: 'exec()' },
        { id: 'opt-1c', option_order: 3, option_text: 'wait()' },
      ],
    },
    {
      id: 'q-2',
      question_order: 2,
      question_text:
        'Which memory management schemes suffer from external fragmentation? (Select all that apply)',
      question_type: QuestionType.MULTIPLE_CHOICE,
      points: 10.0,
      options: [
        { id: 'opt-2a', option_order: 1, option_text: 'Segmentation' },
        { id: 'opt-2b', option_order: 2, option_text: 'Pure Paging' },
        { id: 'opt-2c', option_order: 3, option_text: 'Variable Partitioning' },
      ],
    },
  ],
  saved_answers: {
    'q-1': ['opt-1a'],
  },
};

const mockReceipt: SubmissionReceipt = {
  attempt_id: 'att-111-active',
  exam_id: 'exam-111',
  exam_title: 'Operating Systems Final',
  attempt_number: 1,
  status: ExamAttemptStatus.SUBMITTED,
  submitted_at: new Date().toISOString(),
  answered_count: 2,
  total_questions: 2,
};

describe('Student Examination Frontend Suites', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe('1. Student Dashboard (/student/dashboard)', () => {
    it('should render examination catalog, calculate status counters, and display status badges', async () => {
      vi.spyOn(api, 'getStudentExams').mockResolvedValue(mockStudentExams);

      render(
        <MemoryRouter initialEntries={['/student/dashboard']}>
          <Routes>
            <Route path="/student/dashboard" element={<StudentDashboardPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Student Examination Portal')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /All Examinations/i })).toHaveTextContent(
          'All Examinations (4)'
        );
      });

      // Metric Badges / Tabs (using regex matching for text across nodes)
      expect(screen.getByRole('button', { name: /Available/i })).toHaveTextContent('Available (1)');
      expect(screen.getByRole('button', { name: /In Progress/i })).toHaveTextContent(
        'In Progress (1)'
      );
      expect(screen.getByRole('button', { name: /Upcoming/i })).toHaveTextContent('Upcoming (1)');
      expect(screen.getByRole('button', { name: /Completed/i })).toHaveTextContent('Completed (1)');

      // Cards
      expect(screen.getByText('Operating Systems Final')).toBeInTheDocument();
      expect(screen.getByText('Computer Networks Midterm')).toBeInTheDocument();
      expect(screen.getByText('Compiler Construction')).toBeInTheDocument();
      expect(screen.getByText('Algorithms & Data Structures')).toBeInTheDocument();

      // Badges
      expect(screen.getByText('Available Now')).toBeInTheDocument();
      expect(screen.getByText('In Progress')).toBeInTheDocument();
      expect(screen.getByText('Upcoming')).toBeInTheDocument();
      expect(screen.getByText('Completed')).toBeInTheDocument();
    });

    it('should filter exams by search keyword and category tab', async () => {
      vi.spyOn(api, 'getStudentExams').mockResolvedValue(mockStudentExams);

      render(
        <MemoryRouter initialEntries={['/student/dashboard']}>
          <Routes>
            <Route path="/student/dashboard" element={<StudentDashboardPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Operating Systems Final')).toBeInTheDocument();
      });

      // Filter by search
      const searchInput = screen.getByPlaceholderText(/search examinations\.\.\./i);
      fireEvent.change(searchInput, { target: { value: 'Networks' } });

      expect(screen.queryByText('Operating Systems Final')).not.toBeInTheDocument();
      expect(screen.getByText('Computer Networks Midterm')).toBeInTheDocument();

      // Clear search
      fireEvent.change(searchInput, { target: { value: '' } });

      // Switch to 'Available' tab
      fireEvent.click(screen.getByRole('button', { name: /Available/i }));
      expect(screen.getByText('Operating Systems Final')).toBeInTheDocument();
      expect(screen.queryByText('Computer Networks Midterm')).not.toBeInTheDocument();
      expect(screen.queryByText('Compiler Construction')).not.toBeInTheDocument();
    });

    it('should show action buttons depending on exam status', async () => {
      vi.spyOn(api, 'getStudentExams').mockResolvedValue(mockStudentExams);

      render(
        <MemoryRouter initialEntries={['/student/dashboard']}>
          <Routes>
            <Route path="/student/dashboard" element={<StudentDashboardPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('View Instructions & Start')).toBeInTheDocument();
      });

      expect(screen.getByText('Resume Attempt')).toBeInTheDocument();
      expect(screen.getByText('Not Started Yet')).toBeInTheDocument();
      expect(screen.getByText('View Details')).toBeInTheDocument();
    });
  });

  describe('2. Examination Instructions Page (/student/exams/:examId/instructions)', () => {
    it('should display pre-flight details, attempt limits, and open start confirmation modal', async () => {
      vi.spyOn(api, 'getStudentExamInstructions').mockResolvedValue(mockInstructions);

      render(
        <MemoryRouter initialEntries={['/student/exams/exam-111/instructions']}>
          <Routes>
            <Route path="/student/exams/:examId/instructions" element={<ExamInstructionsPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Operating Systems Final')).toBeInTheDocument();
      });

      expect(screen.getByText('60 Minutes')).toBeInTheDocument();
      expect(screen.getByText('2')).toBeInTheDocument();
      expect(screen.getByText('20 Points')).toBeInTheDocument();
      expect(screen.getByText('Eligible to Take')).toBeInTheDocument();

      // Click Start Examination Attempt
      const startBtn = screen.getByText('Start Examination Attempt →');
      fireEvent.click(startBtn);

      // Verify modal is open
      expect(screen.getByText('Confirm Examination Start')).toBeInTheDocument();
      expect(screen.getByText(/Your timer of/i)).toBeInTheDocument();
    });

    it('should start attempt and navigate to examination workspace upon confirmation', async () => {
      vi.spyOn(api, 'getStudentExamInstructions').mockResolvedValue(mockInstructions);
      const startAttemptSpy = vi.spyOn(api, 'startAttempt').mockResolvedValue(mockAttempt);

      render(
        <MemoryRouter initialEntries={['/student/exams/exam-111/instructions']}>
          <Routes>
            <Route path="/student/exams/:examId/instructions" element={<ExamInstructionsPage />} />
            <Route
              path="/student/exams/:examId/attempt/:attemptId"
              element={<div>Workspace Attempt Screen</div>}
            />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Start Examination Attempt →')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByText('Start Examination Attempt →'));
      expect(screen.getByText('Confirm Examination Start')).toBeInTheDocument();

      const confirmBtn = screen.getByRole('button', { name: /yes, begin examination/i });
      fireEvent.click(confirmBtn);

      await waitFor(() => {
        expect(startAttemptSpy).toHaveBeenCalledWith('exam-111');
      });

      await waitFor(() => {
        expect(screen.getByText('Workspace Attempt Screen')).toBeInTheDocument();
      });
    });

    it('should render ineligibility message when student is not eligible', async () => {
      const ineligibleInstructions: StudentExamInstructions = {
        ...mockInstructions,
        is_eligible: false,
        ineligibility_reason: 'You have reached the maximum attempt limit (1/1 attempts used).',
        attempts_used: 1,
      };

      vi.spyOn(api, 'getStudentExamInstructions').mockResolvedValue(ineligibleInstructions);

      render(
        <MemoryRouter initialEntries={['/student/exams/exam-111/instructions']}>
          <Routes>
            <Route path="/student/exams/:examId/instructions" element={<ExamInstructionsPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Ineligible')).toBeInTheDocument();
      });

      expect(screen.getByText(/You have reached the maximum attempt limit/i)).toBeInTheDocument();
      expect(screen.queryByText('Start Examination Attempt →')).not.toBeInTheDocument();
    });
  });

  describe('3. Examination Taking Workspace (/student/exams/:examId/attempt/:attemptId)', () => {
    it('should render questions, indicate answered status, and handle single-choice selection', async () => {
      vi.spyOn(api, 'getAttempt').mockResolvedValue(mockAttempt);
      const autosaveSpy = vi.spyOn(api, 'autosaveAnswer').mockResolvedValue({
        status: 'SAVED',
        question_id: 'q-1',
        version: 1,
        saved_at: new Date().toISOString(),
        selected_options: ['opt-1b'],
      });

      render(
        <MemoryRouter initialEntries={['/student/exams/exam-111/attempt/att-111-active']}>
          <Routes>
            <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText(/Question 1 of 2/i)).toBeInTheDocument();
      });

      expect(
        screen.getByText('Which system call creates a child process in UNIX?')
      ).toBeInTheDocument();
      expect(screen.getByText('All Answers Saved')).toBeInTheDocument();

      // Check options
      expect(screen.getByText('fork()')).toBeInTheDocument();
      expect(screen.getByText('exec()')).toBeInTheDocument();

      // Select exec()
      const execOption = screen.getByLabelText(/exec\(\)/i);
      fireEvent.click(execOption);

      // Verify autosave is triggered after debounce
      await waitFor(
        () => {
          expect(autosaveSpy).toHaveBeenCalledWith(
            'att-111-active',
            'q-1',
            ['opt-1b'],
            0,
            expect.any(String)
          );
        },
        { timeout: 2000 }
      );
    });

    it('should navigate between questions and handle multiple-choice selection', async () => {
      vi.spyOn(api, 'getAttempt').mockResolvedValue(mockAttempt);
      const autosaveSpy = vi.spyOn(api, 'autosaveAnswer').mockResolvedValue({
        status: 'SAVED',
        question_id: 'q-2',
        version: 1,
        saved_at: new Date().toISOString(),
        selected_options: ['opt-2a'],
      });

      render(
        <MemoryRouter initialEntries={['/student/exams/exam-111/attempt/att-111-active']}>
          <Routes>
            <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText(/Question 1 of 2/i)).toBeInTheDocument();
      });

      // Jump to Question 2 via Navigator button
      const q2Button = screen.getByRole('button', { name: /Question 2/i });
      fireEvent.click(q2Button);

      expect(screen.getByText(/Question 2 of 2/i)).toBeInTheDocument();
      expect(
        screen.getByText(/Which memory management schemes suffer from external fragmentation\?/i)
      ).toBeInTheDocument();

      // Toggle Segmentation
      const segCheckbox = screen.getByLabelText(/Segmentation/i);
      fireEvent.click(segCheckbox);

      await waitFor(
        () => {
          expect(autosaveSpy).toHaveBeenCalledWith(
            'att-111-active',
            'q-2',
            ['opt-2a'],
            0,
            expect.any(String)
          );
        },
        { timeout: 2000 }
      );
    });

    it('should open submission confirmation modal with answered summary and submit attempt', async () => {
      vi.spyOn(api, 'getAttempt').mockResolvedValue(mockAttempt);
      const submitSpy = vi.spyOn(api, 'submitAttempt').mockResolvedValue(mockReceipt);

      render(
        <MemoryRouter initialEntries={['/student/exams/exam-111/attempt/att-111-active']}>
          <Routes>
            <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
            <Route
              path="/student/exams/:examId/attempt/:attemptId/completion"
              element={<div>Submission Receipt Page</div>}
            />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /Submit Examination/i })).toBeInTheDocument();
      });

      // Click header "Submit Examination"
      fireEvent.click(screen.getByRole('button', { name: /Submit Examination/i }));

      // Confirm modal opens
      expect(screen.getByText('Submit Examination', { selector: 'h2' })).toBeInTheDocument();
      expect(screen.getByText('Answered')).toBeInTheDocument();
      expect(screen.getByText('Unanswered')).toBeInTheDocument();

      // Click "Confirm & Submit"
      const confirmSubmitBtn = screen.getByRole('button', { name: /Confirm & Submit/i });
      fireEvent.click(confirmSubmitBtn);

      await waitFor(() => {
        expect(submitSpy).toHaveBeenCalledWith('att-111-active');
      });

      await waitFor(() => {
        expect(screen.getByText('Submission Receipt Page')).toBeInTheDocument();
      });
    });
  });

  describe('4. Examination Completion & Receipt Page (/student/exams/:examId/attempt/:attemptId/completion)', () => {
    it('should render submission confirmation receipt and navigate to dashboard', async () => {
      vi.spyOn(api, 'getSubmissionReceipt').mockResolvedValue(mockReceipt);

      render(
        <MemoryRouter
          initialEntries={[
            {
              pathname: '/student/exams/exam-111/attempt/att-111-active/completion',
              state: { receipt: mockReceipt },
            },
          ]}
        >
          <Routes>
            <Route
              path="/student/exams/:examId/attempt/:attemptId/completion"
              element={<ExamCompletionPage />}
            />
            <Route path="/student/dashboard" element={<div>Student Dashboard View</div>} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Examination Submitted Successfully')).toBeInTheDocument();
      });

      expect(screen.getByText('Operating Systems Final')).toBeInTheDocument();
      expect(screen.getByText('att-111-active')).toBeInTheDocument();
      expect(screen.getByText('Final Status:')).toBeInTheDocument();

      // Click Return to Dashboard
      fireEvent.click(screen.getByRole('button', { name: /Return to Student Dashboard/i }));

      await waitFor(() => {
        expect(screen.getByText('Student Dashboard View')).toBeInTheDocument();
      });
    });

    it('should render auto-submitted banner when status is AUTO_SUBMITTED', async () => {
      const autoSubmittedReceipt: SubmissionReceipt = {
        ...mockReceipt,
        status: ExamAttemptStatus.AUTO_SUBMITTED,
      };

      vi.spyOn(api, 'getSubmissionReceipt').mockResolvedValue(autoSubmittedReceipt);

      render(
        <MemoryRouter
          initialEntries={[
            {
              pathname: '/student/exams/exam-111/attempt/att-111-active/completion',
              state: { receipt: autoSubmittedReceipt },
            },
          ]}
        >
          <Routes>
            <Route
              path="/student/exams/:examId/attempt/:attemptId/completion"
              element={<ExamCompletionPage />}
            />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Examination Concluded')).toBeInTheDocument();
      });

      expect(screen.getByText(/Your allocated examination time expired/i)).toBeInTheDocument();
      expect(screen.getByText('Auto-Submitted (Expired)')).toBeInTheDocument();
    });

    it('should transition open ExamTakingPage to completion when heartbeat reports 409 concluded attempt', async () => {
      vi.spyOn(api, 'getRecordingPolicyStatus').mockResolvedValue({
        privacy_gate_approved: false,
        status_code: 'DISABLED_PENDING_DPO_APPROVAL',
        status_message: 'Disabled pending DPO approval',
        lawful_basis_reference: null,
        dpia_reference: null,
        audio_capture_permitted: true,
        system_retention_days: 90,
        min_retention_days: 14,
        max_retention_days: 365,
        updated_at: '2026-12-20T00:00:00.000Z',
        updated_by: null,
        required_dpo_decisions: [],
      });
      const getAttemptSpy = vi
        .spyOn(api, 'getAttempt')
        .mockResolvedValueOnce(mockAttempt)
        .mockResolvedValueOnce({
          ...mockAttempt,
          status: ExamAttemptStatus.AUTO_SUBMITTED,
          remaining_seconds: 0,
        });
      vi.spyOn(api, 'sendAttemptHeartbeat').mockRejectedValueOnce(
        new ApiClientError({
          status: 409,
          code: 'ATTEMPT_ALREADY_SUBMITTED',
          message: 'Attempt already auto-submitted',
        })
      );

      render(
        <MemoryRouter initialEntries={['/student/exams/exam-111/attempt/att-111-active']}>
          <Routes>
            <Route path="/student/exams/:examId/attempt/:attemptId" element={<ExamTakingPage />} />
            <Route
              path="/student/exams/:examId/attempt/:attemptId/completion"
              element={<div>Concluded Attempt Completion Redirect</div>}
            />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Concluded Attempt Completion Redirect')).toBeInTheDocument();
      });
      expect(getAttemptSpy).toHaveBeenCalledTimes(2);
    });
  });
});
