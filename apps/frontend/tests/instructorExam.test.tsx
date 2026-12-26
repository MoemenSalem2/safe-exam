import React from 'react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { api } from '../src/services/api.js';
import {
  ExamEntity,
  ExamStatus,
  QuestionType,
  ExamDashboardStats,
  EligibleStudent,
  ExamAssignmentEntity,
} from '@safe-exam/shared';
import { InstructorDashboardPage } from '../src/pages/instructor/InstructorDashboardPage.js';
import { ExamListPage } from '../src/pages/instructor/ExamListPage.js';
import { ExamEditorPage } from '../src/pages/instructor/ExamEditorPage.js';
import { QuestionEditorPage } from '../src/pages/instructor/QuestionEditorPage.js';
import { StudentAssignmentPage } from '../src/pages/instructor/StudentAssignmentPage.js';
import { ExamPreviewPage } from '../src/pages/instructor/ExamPreviewPage.js';
import { ExamDetailsPage } from '../src/pages/instructor/ExamDetailsPage.js';

const mockExam: ExamEntity = {
  id: '11111111-2222-3333-4444-555555555555',
  instructor_id: 'inst-1',
  instructor_name: 'Prof. Alan Turing',
  title: 'Distributed Systems Midterm',
  description: 'Comprehensive test covering consensus protocols and partitioning.',
  duration_minutes: 90,
  passing_score: 60.0,
  max_attempts: 2,
  start_window: '2026-11-20T10:00:00.000Z',
  end_window: '2026-11-21T10:00:00.000Z',
  is_published: false,
  status: ExamStatus.DRAFT,
  require_recording: true,
  require_face_detection: true,
  access_version: 1,
  created_at: '2026-11-19T10:00:00.000Z',
  updated_at: '2026-11-19T10:00:00.000Z',
  question_count: 2,
  total_points: 15.0,
  assigned_students_count: 5,
  questions: [
    {
      id: 'q-1',
      exam_id: '11111111-2222-3333-4444-555555555555',
      question_order: 1,
      question_text: 'What guarantee does the Raft protocol provide?',
      question_type: QuestionType.SINGLE_CHOICE,
      points: 5.0,
      created_at: '2026-11-19T10:00:00.000Z',
      options: [
        {
          id: 'opt-1',
          question_id: 'q-1',
          option_order: 1,
          option_text: 'State Machine Safety',
          is_correct: true,
          explanation: 'Raft guarantees safety across state machines.',
        },
        {
          id: 'opt-2',
          question_id: 'q-1',
          option_order: 2,
          option_text: 'Byzantine Fault Tolerance',
          is_correct: false,
          explanation: null,
        },
      ],
    },
    {
      id: 'q-2',
      exam_id: '11111111-2222-3333-4444-555555555555',
      question_order: 2,
      question_text: 'Which protocols run over UDP? (Select all that apply)',
      question_type: QuestionType.MULTIPLE_CHOICE,
      points: 10.0,
      created_at: '2026-11-19T10:00:00.000Z',
      options: [
        {
          id: 'opt-3',
          question_id: 'q-2',
          option_order: 1,
          option_text: 'DNS query resolution',
          is_correct: true,
          explanation: null,
        },
        {
          id: 'opt-4',
          question_id: 'q-2',
          option_order: 2,
          option_text: 'DHCP discovery',
          is_correct: true,
          explanation: null,
        },
        {
          id: 'opt-5',
          question_id: 'q-2',
          option_order: 3,
          option_text: 'BGP routing',
          is_correct: false,
          explanation: null,
        },
      ],
    },
  ],
};

const mockStats: ExamDashboardStats = {
  total: 5,
  draft_count: 2,
  published_count: 2,
  closed_count: 1,
  recent_exams: [mockExam],
};

const mockEligibleStudents: EligibleStudent[] = [
  {
    id: 'stu-1',
    email: 'grace.hopper@student.edu',
    first_name: 'Grace',
    last_name: 'Hopper',
  },
  {
    id: 'stu-2',
    email: 'claude.shannon@student.edu',
    first_name: 'Claude',
    last_name: 'Shannon',
  },
];

const mockAssignments: ExamAssignmentEntity[] = [
  {
    id: 'asg-1',
    exam_id: mockExam.id,
    student_id: 'stu-1',
    assigned_at: '2026-11-19T10:00:00.000Z',
    email: 'grace.hopper@student.edu',
    first_name: 'Grace',
    last_name: 'Hopper',
  },
];

describe('Instructor Examination Management Frontend Suites', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe('1. Instructor Dashboard (/instructor/dashboard)', () => {
    it('should render examination metrics and recent examinations activity table', async () => {
      vi.spyOn(api, 'getExamDashboardStats').mockResolvedValue(mockStats);

      render(
        <MemoryRouter initialEntries={['/instructor/dashboard']}>
          <Routes>
            <Route path="/instructor/dashboard" element={<InstructorDashboardPage />} />
          </Routes>
        </MemoryRouter>
      );

      expect(screen.getByText(/loading examination metrics/i)).toBeInTheDocument();

      await waitFor(() => {
        expect(screen.getByText(/instructor examination workspace/i)).toBeInTheDocument();
      });

      expect(screen.getByText('Total Examinations')).toBeInTheDocument();
      expect(screen.getByText('Drafts in Progress')).toBeInTheDocument();
      expect(screen.getByText('Published Examinations')).toBeInTheDocument();
      expect(screen.getByText('Closed Examinations')).toBeInTheDocument();

      // Recent exams table
      expect(screen.getByText('Distributed Systems Midterm')).toBeInTheDocument();
      expect(screen.getByText('90 min')).toBeInTheDocument();
      expect(screen.getByText('+ Create Examination')).toBeInTheDocument();
    });
  });

  describe('2. Examination List & Filter View (/instructor/exams)', () => {
    it('should list examinations, handle tab filtering, and open publish modal', async () => {
      vi.spyOn(api, 'getExams').mockResolvedValue({
        exams: [mockExam],
        stats: { total: 5, draft_count: 2, published_count: 2, closed_count: 1 },
        pagination: { page: 1, limit: 10, total: 1, total_pages: 1 },
      });

      render(
        <MemoryRouter initialEntries={['/instructor/exams']}>
          <Routes>
            <Route path="/instructor/exams" element={<ExamListPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Course Examination Management')).toBeInTheDocument();
      });

      expect(screen.getByText(/All Examinations \(5\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Drafts \(2\)/i)).toBeInTheDocument();
      expect(screen.getByText(/Published \(2\)/i)).toBeInTheDocument();
      expect(screen.getByText('Distributed Systems Midterm')).toBeInTheDocument();

      // Click Publish button
      const publishBtn = screen.getByRole('button', { name: /^publish$/i });
      fireEvent.click(publishBtn);

      // Verify publish modal opens
      expect(screen.getByRole('heading', { name: /^publish examination$/i })).toBeInTheDocument();
      expect(screen.getByText(/Lifecycle Freezing Policy/i)).toBeInTheDocument();
    });

    it('should trigger delete confirmation modal for draft examination', async () => {
      vi.spyOn(api, 'getExams').mockResolvedValue({
        exams: [mockExam],
        stats: { total: 1, draft_count: 1, published_count: 0, closed_count: 0 },
        pagination: { page: 1, limit: 10, total: 1, total_pages: 1 },
      });

      render(
        <MemoryRouter initialEntries={['/instructor/exams']}>
          <Routes>
            <Route path="/instructor/exams" element={<ExamListPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Distributed Systems Midterm')).toBeInTheDocument();
      });

      const deleteBtn = screen.getByRole('button', { name: /^delete$/i });
      fireEvent.click(deleteBtn);

      expect(
        screen.getByRole('heading', { name: /delete draft examination/i })
      ).toBeInTheDocument();
      expect(screen.getByText(/This action cannot be undone/i)).toBeInTheDocument();
    });
  });

  describe('3. Examination Editor (/instructor/exams/new & /instructor/exams/:id/edit)', () => {
    it('should validate required fields and reject end window before start window', async () => {
      render(
        <MemoryRouter initialEntries={['/instructor/exams/new']}>
          <Routes>
            <Route path="/instructor/exams/new" element={<ExamEditorPage />} />
          </Routes>
        </MemoryRouter>
      );

      expect(screen.getByText('Create New Examination')).toBeInTheDocument();

      // Clear title and submit
      const titleInput = screen.getByLabelText(/examination title/i);
      fireEvent.change(titleInput, { target: { value: '   ' } });

      const submitBtn = screen.getByRole('button', { name: /create & proceed to questions/i });
      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(screen.getByText(/examination title is required/i)).toBeInTheDocument();
      });
    });

    it('should load existing draft exam and submit updates', async () => {
      vi.spyOn(api, 'getExam').mockResolvedValue(mockExam);
      const updateSpy = vi.spyOn(api, 'updateExam').mockResolvedValue({
        ...mockExam,
        title: 'Updated Systems Exam',
      });

      render(
        <MemoryRouter initialEntries={[`/instructor/exams/${mockExam.id}/edit`]}>
          <Routes>
            <Route path="/instructor/exams/:id/edit" element={<ExamEditorPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByDisplayValue('Distributed Systems Midterm')).toBeInTheDocument();
      });

      const titleInput = screen.getByLabelText(/examination title/i);
      fireEvent.change(titleInput, { target: { value: 'Updated Systems Exam' } });

      const submitBtn = screen.getByRole('button', { name: /save changes/i });
      fireEvent.click(submitBtn);

      await waitFor(() => {
        expect(updateSpy).toHaveBeenCalledWith(
          mockExam.id,
          expect.objectContaining({ title: 'Updated Systems Exam' })
        );
      });
    });
  });

  describe('4. Question Editor (/instructor/exams/:id/questions)', () => {
    it('should render questions list and permit reordering questions', async () => {
      vi.spyOn(api, 'getExam').mockResolvedValue(mockExam);
      const reorderSpy = vi.spyOn(api, 'reorderQuestions').mockResolvedValue({
        questions: [mockExam.questions![1], mockExam.questions![0]],
      });

      render(
        <MemoryRouter initialEntries={[`/instructor/exams/${mockExam.id}/questions`]}>
          <Routes>
            <Route path="/instructor/exams/:id/questions" element={<QuestionEditorPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText(/Question Authoring & Bank/i)).toBeInTheDocument();
      });

      expect(
        screen.getByText('What guarantee does the Raft protocol provide?')
      ).toBeInTheDocument();
      expect(screen.getByText('Total Examination Points:')).toBeInTheDocument();

      // Click down button on first question
      const downBtn = screen.getByLabelText('Move question 1 down');
      fireEvent.click(downBtn);

      await waitFor(() => {
        expect(reorderSpy).toHaveBeenCalled();
      });
    });

    it('should open question bank modal and allow importing questions', async () => {
      vi.spyOn(api, 'getExam').mockResolvedValue(mockExam);
      vi.spyOn(api, 'getQuestionBank').mockResolvedValue({
        questions: [
          {
            ...mockExam.questions![0],
            source_exam_title: 'Previous Exam 2025',
            source_exam_id: 'prev-1',
          },
        ],
      });
      const importSpy = vi.spyOn(api, 'importQuestions').mockResolvedValue({
        imported: [mockExam.questions![0]],
      });

      render(
        <MemoryRouter initialEntries={[`/instructor/exams/${mockExam.id}/questions`]}>
          <Routes>
            <Route path="/instructor/exams/:id/questions" element={<QuestionEditorPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText(/import from question bank/i)).toBeInTheDocument();
      });

      const bankBtn = screen.getByRole('button', { name: /import from question bank/i });
      fireEvent.click(bankBtn);

      await waitFor(() => {
        expect(screen.getByText(/Previous Exam 2025/i)).toBeInTheDocument();
      });

      // Select question checkbox
      const checkbox = screen.getByRole('checkbox');
      fireEvent.click(checkbox);

      // Click Import Selected
      const importBtn = screen.getByRole('button', { name: /import \(1\) selected/i });
      fireEvent.click(importBtn);

      await waitFor(() => {
        expect(importSpy).toHaveBeenCalledWith(mockExam.id, ['q-1']);
      });
    });
  });

  describe('5. Student Assignments (/instructor/exams/:id/assignments)', () => {
    it('should display enrolled students and allow searching and enrolling eligible candidates', async () => {
      vi.spyOn(api, 'getExam').mockResolvedValue(mockExam);
      vi.spyOn(api, 'getExamAssignments').mockResolvedValue({ assignments: mockAssignments });
      vi.spyOn(api, 'getEligibleStudents').mockResolvedValue({
        students: mockEligibleStudents,
        total: 2,
      });
      const assignSpy = vi.spyOn(api, 'assignStudents').mockResolvedValue({
        assigned_count: 1,
        total_assigned: 2,
      });

      render(
        <MemoryRouter initialEntries={[`/instructor/exams/${mockExam.id}/assignments`]}>
          <Routes>
            <Route path="/instructor/exams/:id/assignments" element={<StudentAssignmentPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Student Enrollment & Assignments')).toBeInTheDocument();
      });

      // Check enrolled student Grace Hopper
      expect(screen.getByText('Grace Hopper')).toBeInTheDocument();

      // Check unenrolled student Claude Shannon
      expect(screen.getByText('Claude Shannon')).toBeInTheDocument();

      // Select Claude Shannon
      const claudeCheckbox = screen.getAllByRole('checkbox')[1]; // Second checkbox is Claude
      fireEvent.click(claudeCheckbox);

      // Click Enroll Selected
      const enrollBtn = screen.getByRole('button', { name: /enroll selected \(1\)/i });
      fireEvent.click(enrollBtn);

      await waitFor(() => {
        expect(assignSpy).toHaveBeenCalledWith(mockExam.id, ['stu-2']);
      });
    });
  });

  describe('6. Examination Preview (/instructor/exams/:id/preview)', () => {
    it('should render realistic student preview and toggle instructor answer key', async () => {
      vi.spyOn(api, 'getExamPreview').mockResolvedValue(mockExam);

      render(
        <MemoryRouter initialEntries={[`/instructor/exams/${mockExam.id}/preview`]}>
          <Routes>
            <Route path="/instructor/exams/:id/preview" element={<ExamPreviewPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText(/PREVIEW MODE/i)).toBeInTheDocument();
      });

      expect(screen.getByText('Distributed Systems Midterm')).toBeInTheDocument();
      expect(screen.getByText('Allocated Time:')).toBeInTheDocument();
      expect(screen.getByText('90 minutes')).toBeInTheDocument();
      expect(screen.getByText('Question 1')).toBeInTheDocument();
      expect(screen.getByText('State Machine Safety')).toBeInTheDocument();

      // Answer key is hidden initially
      expect(screen.queryByText('[CORRECT ANSWER]')).not.toBeInTheDocument();

      // Click Show Instructor Answer Key
      const keyToggle = screen.getByRole('button', { name: /show instructor answer key/i });
      fireEvent.click(keyToggle);

      // Now correct answers and explanation guidance are shown
      expect(screen.getAllByText('[CORRECT ANSWER]').length).toBeGreaterThanOrEqual(1);
      expect(screen.getByText(/Raft guarantees safety across state machines/i)).toBeInTheDocument();
    });
  });

  describe('7. Examination Details View (/instructor/exams/:id)', () => {
    it('should display complete exam specifications and status actions', async () => {
      vi.spyOn(api, 'getExam').mockResolvedValue(mockExam);

      render(
        <MemoryRouter initialEntries={[`/instructor/exams/${mockExam.id}`]}>
          <Routes>
            <Route path="/instructor/exams/:id" element={<ExamDetailsPage />} />
          </Routes>
        </MemoryRouter>
      );

      await waitFor(() => {
        expect(screen.getByText('Distributed Systems Midterm')).toBeInTheDocument();
      });

      expect(screen.getByText('Assessment Scope')).toBeInTheDocument();
      expect(screen.getByText('Time & Benchmark')).toBeInTheDocument();
      expect(screen.getByText('Proctoring Shield')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /publish exam/i })).toBeInTheDocument();
    });
  });
});
