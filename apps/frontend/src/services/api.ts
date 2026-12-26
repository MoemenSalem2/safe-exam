import {
  HealthStatusResponse,
  AuthUser,
  RegisterStudentInput,
  LoginInput,
  LoginResponse,
  MfaLoginChallengeResponse,
  MfaVerifyInput,
  MfaRecoverInput,
  MfaStatusResponse,
  MfaEnrollInput,
  MfaEnrollResponse,
  MfaConfirmInput,
  MfaConfirmResponse,
  MfaDisableInput,
  MfaReplaceInput,
  MfaRegenerateRecoveryInput,
  MfaRegenerateRecoveryResponse,
  Role,
  CreateExamInput,
  UpdateExamInput,
  CreateQuestionInput,
  UpdateQuestionInput,
  ExamQueryParams,
  ExamEntity,
  QuestionEntity,
  ExamAssignmentEntity,
  EligibleStudent,
  ExamDashboardStats,
  StudentExamSummary,
  StudentExamInstructions,
  ExamAttemptEntity,
  AttemptActivityReport,
  LockViolationInput,
  UnlockProctorInput,
  CancelAttemptInput,
  SubmissionReceipt,
  AutosaveAnswerResponse,
  PauseAttemptForIncidentInput,
  PauseAttemptResponse,
  ResumeAttemptFromIncidentInput,
  ResumeAttemptResponse,
  ResolveTechnicalIncidentInput,
  TechnicalIncidentRecord,
  GradingDashboardOverview,
  ExamGradebookResponse,
  GradebookQueryParams,
  PublicationReadinessSummary,
  PublishResultsInput,
  PublishResultsResponse,
  InstructorAttemptGradingDetail,
  ManualGradeDraftInput,
  ManualGradeFinalizeInput,
  ManualGradeReopenInput,
  GradeCorrectionInput,
  StudentPublishedResultSummary,
  StudentPublishedResultDetail,
  TelemetryEventInput,
  TelemetryIngestResult,
  HeartbeatResponse,
  InstructorIntegrityOverviewResponse,
  InstructorAttemptsQueryParams,
  InstructorExamIntegrityListResponse,
  InstructorAttemptInvestigationDetail,
  ReviewIntegrityInput,
  IntegrityReviewAuditEntry,
  AdminDashboardOverview,
  AdminUserListQueryParams,
  AdminUserListResponse,
  AdminUserDetail,
  AdminUpdateUserStatusInput,
  AdminUpdateUserRolesInput,
  AdminAuditQueryParams,
  AdminAuditListResponse,
  AuditLogDetail,
  AuditIntegrityVerificationReport,
  RecordingPrivacyPolicyStatus,
  UpdateRetentionPolicyInput,
  CreateRecordingSessionInput,
  ExamRecordingSummary,
  ExamRecordingDetail,
  ChunkUploadResult,
  StopRecordingSessionInput,
  StopRecordingResult,
  PlaybackSessionResponse,
  ToggleLegalHoldInput,
  QuarantineRecordingInput,
  GrantRecordingAccessInput,
  RecordingAccessGrantRecord,
  RevokeRecordingAccessInput,
  ForgotPasswordInput,
  ResetPasswordInput,
  SsoConfigResponse,
  CsvImportResult,
} from '@safe-exam/shared';
import { apiClient } from '../lib/apiClient.js';

function triggerCsvDownload(csvText: string, filename: string): void {
  const blob = new Blob([csvText], { type: 'text/csv;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export interface RegisterStudentResult {
  user_id: string;
  email: string;
  role: Role;
  created_at: string;
}

export type LoginResult = LoginResponse | MfaLoginChallengeResponse;

export const api = {
  /**
   * Health Check Probe
   */
  async getHealth(): Promise<HealthStatusResponse> {
    return apiClient.get<HealthStatusResponse>('/health', { skipAuth: true });
  },

  /**
   * Register a new student account (public endpoint)
   */
  async register(input: RegisterStudentInput): Promise<RegisterStudentResult> {
    return apiClient.post<RegisterStudentResult>('/auth/register', input, { skipAuth: true });
  },

  /**
   * User login (public endpoint)
   * May return full LoginResponse (with access_token and user) OR MfaLoginChallengeResponse (mfa_required: true)
   */
  async login(input: LoginInput): Promise<LoginResult> {
    return apiClient.post<LoginResult>('/auth/login', input, { skipAuth: true });
  },

  /**
   * Verify MFA TOTP Login Challenge (public endpoint)
   */
  async verifyMfa(input: MfaVerifyInput): Promise<LoginResponse> {
    return apiClient.post<LoginResponse>('/auth/mfa/verify', input, { skipAuth: true });
  },

  /**
   * Recover MFA Login Challenge using 16-character Crockford Base32 recovery code (public endpoint)
   */
  async recoverMfa(input: MfaRecoverInput): Promise<LoginResponse> {
    return apiClient.post<LoginResponse>('/auth/mfa/recover', input, { skipAuth: true });
  },

  /**
   * Get MFA Configuration Status (protected endpoint)
   */
  async getMfaStatus(): Promise<MfaStatusResponse> {
    return apiClient.get<MfaStatusResponse>('/auth/mfa/status');
  },

  /**
   * Initiate MFA Enrollment (protected endpoint)
   */
  async enrollMfa(input: MfaEnrollInput): Promise<MfaEnrollResponse> {
    return apiClient.post<MfaEnrollResponse>('/auth/mfa/enroll', input);
  },

  /**
   * Confirm MFA Enrollment with TOTP code (protected endpoint)
   * Returns single-use recovery codes
   */
  async confirmMfa(input: MfaConfirmInput): Promise<MfaConfirmResponse> {
    return apiClient.post<MfaConfirmResponse>('/auth/mfa/confirm', input);
  },

  /**
   * Disable MFA with password + TOTP code step-up verification (protected endpoint)
   */
  async disableMfa(input: MfaDisableInput): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>('/auth/mfa/disable', input);
  },

  /**
   * Initiate replacing the currently active authenticator device (protected endpoint)
   */
  async replaceMfa(input: MfaReplaceInput): Promise<MfaEnrollResponse> {
    return apiClient.post<MfaEnrollResponse>('/auth/mfa/replace', input);
  },

  /**
   * Regenerate 8 single-use recovery codes with password + TOTP step-up (protected endpoint)
   */
  async regenerateRecoveryCodes(
    input: MfaRegenerateRecoveryInput
  ): Promise<MfaRegenerateRecoveryResponse> {
    return apiClient.post<MfaRegenerateRecoveryResponse>(
      '/auth/mfa/recovery-codes/regenerate',
      input
    );
  },

  /**
   * Get Current Authenticated User Profile (protected endpoint)
   */
  async getCurrentUser(): Promise<AuthUser> {
    const res = await apiClient.get<{ user: AuthUser }>('/auth/me');
    return res.user;
  },

  /**
   * Terminate Active Session & Revoke Refresh Token (protected / cookie-authenticated endpoint)
   */
  async logout(): Promise<void> {
    await apiClient.post<void>('/auth/logout');
  },

  /**
   * List Instructor Examinations with filtering and stats
   */
  async getExams(params?: ExamQueryParams): Promise<{
    exams: ExamEntity[];
    stats: {
      total: number;
      draft_count: number;
      published_count: number;
      closed_count: number;
    };
    pagination: {
      page: number;
      limit: number;
      total: number;
      total_pages: number;
    };
  }> {
    const query = new URLSearchParams();
    if (params?.search) query.append('search', params.search);
    if (params?.status) query.append('status', params.status);
    if (params?.page) query.append('page', String(params.page));
    if (params?.limit) query.append('limit', String(params.limit));
    const qs = query.toString();
    return apiClient.get(`/exams${qs ? `?${qs}` : ''}`);
  },

  /**
   * Get Exam Dashboard Statistics
   */
  async getExamDashboardStats(): Promise<ExamDashboardStats> {
    return apiClient.get<ExamDashboardStats>('/exams/dashboard');
  },

  /**
   * Get Single Examination Details
   */
  async getExam(id: string): Promise<ExamEntity> {
    return apiClient.get<ExamEntity>(`/exams/${id}`);
  },

  /**
   * Create Draft Examination
   */
  async createExam(input: CreateExamInput): Promise<ExamEntity> {
    return apiClient.post<ExamEntity>('/exams', input);
  },

  /**
   * Update Draft Examination
   */
  async updateExam(id: string, input: UpdateExamInput): Promise<ExamEntity> {
    return apiClient.put<ExamEntity>(`/exams/${id}`, input);
  },

  /**
   * Delete Draft Examination
   */
  async deleteExam(id: string): Promise<{ success: boolean; id: string }> {
    return apiClient.delete<{ success: boolean; id: string }>(`/exams/${id}`);
  },

  /**
   * Publish Examination (freezes question structure)
   */
  async publishExam(id: string): Promise<ExamEntity> {
    return apiClient.post<ExamEntity>(`/exams/${id}/publish`);
  },

  /**
   * Close Examination
   */
  async closeExam(id: string): Promise<ExamEntity> {
    return apiClient.post<ExamEntity>(`/exams/${id}/close`);
  },

  /**
   * Get Examination Preview
   */
  async getExamPreview(id: string): Promise<ExamEntity> {
    return apiClient.get<ExamEntity>(`/exams/${id}/preview`);
  },

  /**
   * Add Question to Examination
   */
  async addQuestion(examId: string, input: CreateQuestionInput): Promise<QuestionEntity> {
    return apiClient.post<QuestionEntity>(`/exams/${examId}/questions`, input);
  },

  /**
   * Update Question in Examination
   */
  async updateQuestion(
    examId: string,
    questionId: string,
    input: UpdateQuestionInput
  ): Promise<QuestionEntity> {
    return apiClient.put<QuestionEntity>(`/exams/${examId}/questions/${questionId}`, input);
  },

  /**
   * Delete Question from Examination
   */
  async deleteQuestion(
    examId: string,
    questionId: string
  ): Promise<{ success: boolean; id: string }> {
    return apiClient.delete<{ success: boolean; id: string }>(
      `/exams/${examId}/questions/${questionId}`
    );
  },

  /**
   * Reorder Questions in Examination
   */
  async reorderQuestions(
    examId: string,
    orders: { id: string; order: number }[]
  ): Promise<{ questions: QuestionEntity[] }> {
    return apiClient.put<{ questions: QuestionEntity[] }>(`/exams/${examId}/questions/reorder`, {
      question_orders: orders,
    });
  },

  /**
   * Get Question Bank for Instructor
   */
  async getQuestionBank(
    excludeExamId?: string,
    search?: string
  ): Promise<{
    questions: (QuestionEntity & { source_exam_title: string; source_exam_id: string })[];
  }> {
    const query = new URLSearchParams();
    if (excludeExamId) query.append('exclude_exam_id', excludeExamId);
    if (search) query.append('search', search);
    const qs = query.toString();
    return apiClient.get(`/exams/questions/bank${qs ? `?${qs}` : ''}`);
  },

  /**
   * Import Questions from Bank into Examination
   */
  async importQuestions(
    examId: string,
    questionIds: string[]
  ): Promise<{ imported: QuestionEntity[] }> {
    return apiClient.post<{ imported: QuestionEntity[] }>(`/exams/${examId}/questions/import`, {
      question_ids: questionIds,
    });
  },

  /**
   * List Eligible Students for Assignment
   */
  async getEligibleStudents(
    search?: string,
    page = 1,
    limit = 50
  ): Promise<{ students: EligibleStudent[]; total: number }> {
    const query = new URLSearchParams();
    if (search) query.append('search', search);
    query.append('page', String(page));
    query.append('limit', String(limit));
    return apiClient.get(`/exams/students?${query.toString()}`);
  },

  /**
   * Get Examination Student Assignments
   */
  async getExamAssignments(examId: string): Promise<{ assignments: ExamAssignmentEntity[] }> {
    return apiClient.get<{ assignments: ExamAssignmentEntity[] }>(`/exams/${examId}/assignments`);
  },

  /**
   * Assign Students to Examination in Bulk
   */
  async assignStudents(
    examId: string,
    studentIds: string[]
  ): Promise<{ assigned_count: number; total_assigned: number }> {
    return apiClient.post<{ assigned_count: number; total_assigned: number }>(
      `/exams/${examId}/assignments`,
      { student_ids: studentIds }
    );
  },

  /**
   * Remove Student Assignment from Examination
   */
  async removeAssignment(examId: string, studentId: string): Promise<{ success: boolean }> {
    return apiClient.delete<{ success: boolean }>(`/exams/${examId}/assignments/${studentId}`);
  },

  /**
   * List all assigned examinations for the authenticated student
   */
  async getStudentExams(): Promise<StudentExamSummary[]> {
    const res = await apiClient.get<{ data: StudentExamSummary[] }>('/student/exams');
    return res.data;
  },

  /**
   * Retrieve instructions and pre-flight eligibility for an examination
   */
  async getStudentExamInstructions(examId: string): Promise<StudentExamInstructions> {
    const res = await apiClient.get<{ data: StudentExamInstructions }>(`/student/exams/${examId}`);
    return res.data;
  },

  /**
   * Start a new examination attempt or return active attempt idempotently
   */
  async startAttempt(examId: string): Promise<ExamAttemptEntity> {
    const res = await apiClient.post<{ data: ExamAttemptEntity }>('/attempts', { exam_id: examId });
    return res.data;
  },

  /**
   * Retrieve attempt details, sanitized questions, and saved answers for recovery
   */
  async getAttempt(attemptId: string): Promise<ExamAttemptEntity> {
    const res = await apiClient.get<{ data: ExamAttemptEntity }>(`/attempts/${attemptId}`);
    return res.data;
  },

  /**
   * Autosave an individual question answer with authoritative revision control
   */
  async autosaveAnswer(
    attemptId: string,
    questionId: string,
    selectedOptions: string[],
    expectedVersion?: number,
    clientTimestamp?: string,
    textAnswer?: string | null
  ): Promise<AutosaveAnswerResponse> {
    const res = await apiClient.put<{
      data: AutosaveAnswerResponse;
    }>(`/attempts/${attemptId}/answers/${questionId}`, {
      selected_options: selectedOptions,
      text_answer: textAnswer,
      expected_version: expectedVersion,
      client_timestamp: clientTimestamp,
    });
    return res.data;
  },

  /**
   * Conclude and submit an examination attempt
   */
  async submitAttempt(attemptId: string): Promise<SubmissionReceipt> {
    const res = await apiClient.post<{ data: SubmissionReceipt }>(`/attempts/${attemptId}/submit`, {
      confirm: true,
    });
    return res.data;
  },

  /**
   * Retrieve official submission receipt
   */
  async getSubmissionReceipt(attemptId: string): Promise<SubmissionReceipt> {
    const res = await apiClient.get<{ data: SubmissionReceipt }>(`/attempts/${attemptId}/receipt`);
    return res.data;
  },

  /**
   * Instructor Grading Dashboard Overview
   */
  async getGradingDashboard(): Promise<GradingDashboardOverview> {
    const res = await apiClient.get<{ data: GradingDashboardOverview }>('/grading/dashboard');
    return res.data;
  },

  /**
   * Retrieve Exam Gradebook with filtering and pagination
   */
  async getExamGradebook(
    examId: string,
    params?: Partial<GradebookQueryParams>
  ): Promise<ExamGradebookResponse> {
    const query = new URLSearchParams();
    if (params?.search) query.append('search', params.search);
    if (params?.attempt_status) query.append('attempt_status', params.attempt_status);
    if (params?.grading_status) query.append('grading_status', params.grading_status);
    if (params?.published) query.append('published', params.published);
    if (params?.page) query.append('page', String(params.page));
    if (params?.limit) query.append('limit', String(params.limit));
    const qs = query.toString();
    const res = await apiClient.get<{ data: ExamGradebookResponse }>(
      `/grading/exams/${examId}/gradebook${qs ? `?${qs}` : ''}`
    );
    return res.data;
  },

  /**
   * Get pre-publication readiness summary for an examination
   */
  async getPublicationSummary(examId: string): Promise<PublicationReadinessSummary> {
    const res = await apiClient.get<{ data: PublicationReadinessSummary }>(
      `/grading/exams/${examId}/publish-summary`
    );
    return res.data;
  },

  /**
   * Explicitly publish results for an examination
   */
  async publishExamResults(
    examId: string,
    input: PublishResultsInput
  ): Promise<PublishResultsResponse> {
    const res = await apiClient.post<{ data: PublishResultsResponse }>(
      `/grading/exams/${examId}/publish`,
      input
    );
    return res.data;
  },

  /**
   * Retrieve attempt grading detail for instructor manual review and grading
   */
  async getAttemptGradingDetail(attemptId: string): Promise<InstructorAttemptGradingDetail> {
    const res = await apiClient.get<{ data: InstructorAttemptGradingDetail }>(
      `/grading/attempts/${attemptId}`
    );
    return res.data;
  },

  /**
   * Recalculate objective scores for an attempt
   */
  async recalculateAttemptObjectiveGrades(
    attemptId: string
  ): Promise<InstructorAttemptGradingDetail> {
    const res = await apiClient.post<{ data: InstructorAttemptGradingDetail }>(
      `/grading/attempts/${attemptId}/recalculate`
    );
    return res.data;
  },

  /**
   * Save draft manual grade for a written-response answer
   */
  async saveManualGradeDraft(
    attemptId: string,
    questionId: string,
    input: ManualGradeDraftInput
  ): Promise<InstructorAttemptGradingDetail> {
    const res = await apiClient.put<{ data: InstructorAttemptGradingDetail }>(
      `/grading/attempts/${attemptId}/questions/${questionId}/draft`,
      input
    );
    return res.data;
  },

  /**
   * Finalize manual grade for a written-response answer
   */
  async finalizeManualGrade(
    attemptId: string,
    questionId: string,
    input: ManualGradeFinalizeInput
  ): Promise<InstructorAttemptGradingDetail> {
    const res = await apiClient.post<{ data: InstructorAttemptGradingDetail }>(
      `/grading/attempts/${attemptId}/questions/${questionId}/finalize`,
      input
    );
    return res.data;
  },

  /**
   * Reopen a finalized manual grade for revision prior to publication
   */
  async reopenManualGrade(
    attemptId: string,
    questionId: string,
    input?: ManualGradeReopenInput
  ): Promise<InstructorAttemptGradingDetail> {
    const res = await apiClient.post<{ data: InstructorAttemptGradingDetail }>(
      `/grading/attempts/${attemptId}/questions/${questionId}/reopen`,
      input || {}
    );
    return res.data;
  },

  /**
   * Audited post-publication grade correction
   */
  async correctPublishedGrade(
    attemptId: string,
    questionId: string,
    input: GradeCorrectionInput
  ): Promise<InstructorAttemptGradingDetail> {
    const res = await apiClient.post<{ data: InstructorAttemptGradingDetail }>(
      `/grading/attempts/${attemptId}/questions/${questionId}/correct`,
      input
    );
    return res.data;
  },

  /**
   * Student: List all published results belonging to the authenticated student
   */
  async getStudentPublishedResults(): Promise<StudentPublishedResultSummary[]> {
    const res = await apiClient.get<{ data: StudentPublishedResultSummary[] }>('/student/results');
    return res.data;
  },

  /**
   * Student: Retrieve detailed published result for a single attempt
   */
  async getStudentPublishedResultDetail(attemptId: string): Promise<StudentPublishedResultDetail> {
    const res = await apiClient.get<{ data: StudentPublishedResultDetail }>(
      `/student/results/${attemptId}`
    );
    return res.data;
  },

  /**
   * Student: Ingest batched behavioral telemetry events during active attempt
   */
  async ingestTelemetryEvents(
    attemptId: string,
    events: TelemetryEventInput[]
  ): Promise<TelemetryIngestResult> {
    const res = await apiClient.post<{ data: TelemetryIngestResult }>(
      `/attempts/${attemptId}/events`,
      { events }
    );
    return res.data;
  },

  /**
   * Student: Send periodic heartbeat for active attempt
   */
  async sendAttemptHeartbeat(attemptId: string): Promise<HeartbeatResponse> {
    const res = await apiClient.post<{ data: HeartbeatResponse }>(
      `/attempts/${attemptId}/heartbeat`,
      {}
    );
    return res.data;
  },

  /**
   * Instructor: Overview of examinations and integrity flags
   */
  async getInstructorIntegrityOverview(): Promise<InstructorIntegrityOverviewResponse> {
    const res = await apiClient.get<{ data: InstructorIntegrityOverviewResponse }>(
      '/instructor/integrity/exams'
    );
    return res.data;
  },

  /**
   * Instructor: List attempts and behavioral risk profiles for an examination
   */
  async getExamIntegrityAttempts(
    examId: string,
    params?: Partial<InstructorAttemptsQueryParams>
  ): Promise<InstructorExamIntegrityListResponse> {
    const search = new URLSearchParams();
    if (params?.risk_tier) search.set('risk_tier', params.risk_tier);
    if (params?.search) search.set('search', params.search);
    if (params?.page) search.set('page', String(params.page));
    if (params?.limit) search.set('limit', String(params.limit));
    const qs = search.toString() ? `?${search.toString()}` : '';
    const res = await apiClient.get<{ data: InstructorExamIntegrityListResponse }>(
      `/instructor/exams/${examId}/attempts${qs}`
    );
    return res.data;
  },

  /**
   * Instructor: Retrieve synchronized attempt investigation timeline and factors
   */
  async getAttemptInvestigation(attemptId: string): Promise<InstructorAttemptInvestigationDetail> {
    const res = await apiClient.get<{ data: InstructorAttemptInvestigationDetail }>(
      `/instructor/attempts/${attemptId}/investigation`
    );
    return res.data;
  },

  /**
   * Student: Pause active attempt after sustained camera technical failure
   */
  async pauseAttemptForTechnicalIncident(
    attemptId: string,
    input: PauseAttemptForIncidentInput
  ): Promise<PauseAttemptResponse> {
    const res = await apiClient.post<{ data: PauseAttemptResponse }>(
      `/attempts/${attemptId}/pause-technical`,
      input
    );
    return res.data;
  },

  /**
   * Student: Resume paused attempt after camera preflight verification
   */
  async resumeAttemptFromTechnicalIncident(
    attemptId: string,
    input: ResumeAttemptFromIncidentInput
  ): Promise<ResumeAttemptResponse> {
    const res = await apiClient.post<{ data: ResumeAttemptResponse }>(
      `/attempts/${attemptId}/resume-technical`,
      input
    );
    return res.data;
  },

  /**
   * Instructor: Record an audited human integrity review note & disposition
   */
  async recordIntegrityReview(
    attemptId: string,
    input: ReviewIntegrityInput
  ): Promise<IntegrityReviewAuditEntry> {
    const res = await apiClient.post<{ data: IntegrityReviewAuditEntry }>(
      `/instructor/attempts/${attemptId}/integrity-review`,
      input
    );
    return res.data;
  },

  /**
   * Instructor: Execute bounded recovery/resolution action for a technical incident
   */
  async resolveTechnicalIncident(
    attemptId: string,
    incidentId: string,
    input: ResolveTechnicalIncidentInput
  ): Promise<TechnicalIncidentRecord> {
    const res = await apiClient.post<{ data: TechnicalIncidentRecord }>(
      `/instructor/attempts/${attemptId}/technical-incidents/${incidentId}/resolve`,
      input
    );
    return res.data;
  },

  async getAdminDashboard(): Promise<AdminDashboardOverview> {
    const res = await apiClient.get<{ data: AdminDashboardOverview }>('/admin/dashboard');
    return res.data;
  },

  async getAdminUsers(params?: Partial<AdminUserListQueryParams>): Promise<AdminUserListResponse> {
    const search = new URLSearchParams();
    if (params?.search) search.set('search', params.search);
    if (params?.role) search.set('role', params.role);
    if (params?.status) search.set('status', params.status);
    if (params?.page) search.set('page', String(params.page));
    if (params?.limit) search.set('limit', String(params.limit));
    const qs = search.toString() ? `?${search.toString()}` : '';
    const res = await apiClient.get<{ data: AdminUserListResponse }>(`/admin/users${qs}`);
    return res.data;
  },

  async getAdminUserDetail(userId: string): Promise<AdminUserDetail> {
    const res = await apiClient.get<{ data: AdminUserDetail }>(`/admin/users/${userId}`);
    return res.data;
  },

  async updateAdminUserStatus(
    userId: string,
    input: AdminUpdateUserStatusInput
  ): Promise<AdminUserDetail> {
    const res = await apiClient.patch<{ data: AdminUserDetail }>(
      `/admin/users/${userId}/status`,
      input
    );
    return res.data;
  },

  async updateAdminUserRoles(
    userId: string,
    input: AdminUpdateUserRolesInput
  ): Promise<AdminUserDetail> {
    const res = await apiClient.put<{ data: AdminUserDetail }>(
      `/admin/users/${userId}/roles`,
      input
    );
    return res.data;
  },

  async getAdminAuditLogs(
    params?: Partial<AdminAuditQueryParams>
  ): Promise<AdminAuditListResponse> {
    const search = new URLSearchParams();
    if (params?.search) search.set('search', params.search);
    if (params?.actor_id) search.set('actor_id', params.actor_id);
    if (params?.target_type) search.set('target_type', params.target_type);
    if (params?.target_id) search.set('target_id', params.target_id);
    if (params?.action) search.set('action', params.action);
    if (params?.event_key) search.set('event_key', params.event_key);
    if (params?.start_date) search.set('start_date', params.start_date);
    if (params?.end_date) search.set('end_date', params.end_date);
    if (params?.page) search.set('page', String(params.page));
    if (params?.limit) search.set('limit', String(params.limit));
    const qs = search.toString() ? `?${search.toString()}` : '';
    const res = await apiClient.get<{ data: AdminAuditListResponse }>(`/admin/audit-logs${qs}`);
    return res.data;
  },

  async getAdminAuditLogDetail(auditId: string): Promise<AuditLogDetail> {
    const res = await apiClient.get<{ data: AuditLogDetail }>(`/admin/audit-logs/${auditId}`);
    return res.data;
  },

  async verifyAdminAuditIntegrity(): Promise<AuditIntegrityVerificationReport> {
    const res = await apiClient.post<{ data: AuditIntegrityVerificationReport }>(
      '/admin/audit-integrity/verify',
      {}
    );
    return res.data;
  },

  async getRecordingPolicyStatus(): Promise<RecordingPrivacyPolicyStatus> {
    const res = await apiClient.get<{ data: RecordingPrivacyPolicyStatus }>(
      '/recordings/policy-status'
    );
    return res.data;
  },

  async updateRecordingRetentionPolicy(
    input: UpdateRetentionPolicyInput
  ): Promise<RecordingPrivacyPolicyStatus> {
    const res = await apiClient.put<{ data: RecordingPrivacyPolicyStatus }>(
      '/admin/settings/retention',
      input
    );
    return res.data;
  },

  async createRecordingSession(input: CreateRecordingSessionInput): Promise<ExamRecordingSummary> {
    const res = await apiClient.post<{ data: ExamRecordingSummary }>('/recordings/sessions', input);
    return res.data;
  },

  async uploadRecordingChunk(
    recordingId: string,
    chunkIndex: number,
    dataBase64: string,
    clientChecksum?: string
  ): Promise<ChunkUploadResult> {
    const headers: Record<string, string> = {};
    if (clientChecksum) {
      headers['X-Client-Checksum'] = clientChecksum;
    }
    const res = await apiClient.put<{ data: ChunkUploadResult }>(
      `/recordings/${recordingId}/chunks/${chunkIndex}`,
      { data_base64: dataBase64 },
      { headers }
    );
    return res.data;
  },

  async stopRecordingSession(
    recordingId: string,
    input: StopRecordingSessionInput
  ): Promise<StopRecordingResult> {
    const res = await apiClient.post<{ data: StopRecordingResult }>(
      `/recordings/${recordingId}/stop`,
      input
    );
    return res.data;
  },

  async listRecordings(): Promise<{
    recordings: ExamRecordingSummary[];
    policy_status: RecordingPrivacyPolicyStatus;
  }> {
    const res = await apiClient.get<{
      data: {
        recordings: ExamRecordingSummary[];
        policy_status: RecordingPrivacyPolicyStatus;
      };
    }>('/recordings');
    return res.data;
  },

  async getAttemptRecording(attemptId: string): Promise<{
    recording: ExamRecordingDetail | null;
    policy_status: RecordingPrivacyPolicyStatus;
  }> {
    const res = await apiClient.get<{
      data: {
        recording: ExamRecordingDetail | null;
        policy_status: RecordingPrivacyPolicyStatus;
      };
    }>(`/recordings/attempts/${attemptId}`);
    return res.data;
  },

  async getRecordingDetail(recordingId: string): Promise<ExamRecordingDetail> {
    const res = await apiClient.get<{ data: ExamRecordingDetail }>(`/recordings/${recordingId}`);
    return res.data;
  },

  async createRecordingPlaybackSession(recordingId: string): Promise<PlaybackSessionResponse> {
    const res = await apiClient.post<{ data: PlaybackSessionResponse }>(
      `/recordings/${recordingId}/playback-session`,
      {}
    );
    return res.data;
  },

  async toggleRecordingLegalHold(
    recordingId: string,
    input: ToggleLegalHoldInput
  ): Promise<ExamRecordingDetail> {
    const res = await apiClient.post<{ data: ExamRecordingDetail }>(
      `/admin/recordings/${recordingId}/legal-hold`,
      input
    );
    return res.data;
  },

  async quarantineRecording(
    recordingId: string,
    input: QuarantineRecordingInput
  ): Promise<ExamRecordingDetail> {
    const res = await apiClient.post<{ data: ExamRecordingDetail }>(
      `/admin/recordings/${recordingId}/quarantine`,
      input
    );
    return res.data;
  },

  async grantRecordingAccess(
    recordingId: string,
    input: GrantRecordingAccessInput
  ): Promise<RecordingAccessGrantRecord> {
    const res = await apiClient.post<{ data: RecordingAccessGrantRecord }>(
      `/admin/recordings/${recordingId}/grants`,
      input
    );
    return res.data;
  },

  async revokeRecordingAccess(
    recordingId: string,
    grantId: string,
    input: RevokeRecordingAccessInput
  ): Promise<{ status: string; grant_id: string }> {
    const res = await apiClient.delete<{ data: { status: string; grant_id: string } }>(
      `/admin/recordings/${recordingId}/grants/${grantId}`,
      { body: input }
    );
    return res.data;
  },

  async purgeRecordingByRetention(
    recordingId: string,
    reason?: string
  ): Promise<ExamRecordingDetail> {
    const res = await apiClient.post<{ data: ExamRecordingDetail }>(
      `/admin/recordings/${recordingId}/purge`,
      { reason: reason || 'Scheduled administrative retention purge' }
    );
    return res.data;
  },

  async forgotPassword(input: ForgotPasswordInput): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>('/auth/forgot-password', input, {
      skipAuth: true,
    });
  },

  async resetPassword(input: ResetPasswordInput): Promise<{ message: string }> {
    return apiClient.post<{ message: string }>('/auth/reset-password', input, {
      skipAuth: true,
    });
  },

  async getSsoConfig(): Promise<SsoConfigResponse> {
    return apiClient.get<SsoConfigResponse>('/auth/sso/config', { skipAuth: true });
  },

  async requestProctoringWsTicket(
    examId: string
  ): Promise<{ ticket: string; expires_in_seconds: number }> {
    return apiClient.post<{ ticket: string; expires_in_seconds: number }>('/proctoring/ws-ticket', {
      exam_id: examId,
    });
  },

  async requestStudentProctoringWsTicket(
    attemptId: string
  ): Promise<{ ticket: string; expires_in_seconds: number }> {
    return apiClient.post<{ ticket: string; expires_in_seconds: number }>(
      '/proctoring/student-ws-ticket',
      { attempt_id: attemptId }
    );
  },

  async exportGradebookCsv(examId: string, filename?: string): Promise<void> {
    const csvText = await apiClient.request<string>(`/exams/${examId}/gradebook/export.csv`, {
      method: 'GET',
      headers: { Accept: 'text/csv' },
    });
    triggerCsvDownload(csvText, filename || `safeexam-gradebook-${examId.slice(0, 8)}.csv`);
  },

  async exportAuditLogsCsv(
    params?: Partial<AdminAuditQueryParams>,
    filename?: string
  ): Promise<void> {
    const csvText = await apiClient.request<string>('/admin/audit-logs/export.csv', {
      method: 'GET',
      headers: { Accept: 'text/csv' },
      params: {
        target_type: params?.target_type,
        action: params?.action,
        event_key: params?.event_key,
        actor_id: params?.actor_id,
        from: params?.start_date,
        to: params?.end_date,
      },
    });
    triggerCsvDownload(csvText, filename || 'safeexam-audit-logs.csv');
  },

  async importQuestionsBulk(
    examId: string,
    payload: { format: 'csv' | 'json'; content: string },
    dryRun: boolean
  ): Promise<CsvImportResult> {
    return apiClient.post<CsvImportResult>(
      `/exams/${examId}/questions/import?dryRun=${dryRun ? 'true' : 'false'}`,
      payload
    );
  },

  async importRosterBulk(
    examId: string,
    payload: { format: 'csv' | 'json'; content: string },
    dryRun: boolean
  ): Promise<CsvImportResult> {
    return apiClient.post<CsvImportResult>(
      `/exams/${examId}/enrollments/import?dryRun=${dryRun ? 'true' : 'false'}`,
      payload
    );
  },

  async lockAttemptForViolation(
    attemptId: string,
    input: LockViolationInput
  ): Promise<{
    attempt_id: string;
    status: string;
    lock_reason: string;
    locked_at: string;
    violation_count: number;
    remaining_seconds_at_pause: number;
  }> {
    const res = await apiClient.post<{
      data: {
        attempt_id: string;
        status: string;
        lock_reason: string;
        locked_at: string;
        violation_count: number;
        remaining_seconds_at_pause: number;
      };
    }>(`/attempts/${attemptId}/lock-violation`, input);
    return res.data;
  },

  async unlockAttemptWithCode(
    attemptId: string,
    input: UnlockProctorInput
  ): Promise<{
    attempt_id: string;
    status: string;
    expires_at: string;
    remaining_seconds: number;
  }> {
    const res = await apiClient.post<{
      data: {
        attempt_id: string;
        status: string;
        expires_at: string;
        remaining_seconds: number;
      };
    }>(`/attempts/${attemptId}/unlock-proctor`, input);
    return res.data;
  },

  async proctorUnlockAttempt(attemptId: string): Promise<{
    attempt_id: string;
    status: string;
    expires_at: string;
    remaining_seconds: number;
  }> {
    const res = await apiClient.post<{
      data: {
        attempt_id: string;
        status: string;
        expires_at: string;
        remaining_seconds: number;
      };
    }>(`/instructor/attempts/${attemptId}/proctor-unlock`, {});
    return res.data;
  },

  async cancelAttemptByProctor(
    attemptId: string,
    input: CancelAttemptInput
  ): Promise<{
    attempt_id: string;
    status: string;
    cancellation_reason: string;
    cancelled_at: string;
  }> {
    const res = await apiClient.post<{
      data: {
        attempt_id: string;
        status: string;
        cancellation_reason: string;
        cancelled_at: string;
      };
    }>(`/instructor/attempts/${attemptId}/cancel`, input);
    return res.data;
  },

  async getAttemptActivityReport(attemptId: string): Promise<AttemptActivityReport> {
    const res = await apiClient.get<{ data: AttemptActivityReport }>(
      `/instructor/attempts/${attemptId}/activity-report`
    );
    return res.data;
  },

  async exportAttemptActivityReportCsv(attemptId: string, filename?: string): Promise<void> {
    const csvText = await apiClient.request<string>(
      `/instructor/attempts/${attemptId}/activity-report.csv`,
      {
        method: 'GET',
        headers: { Accept: 'text/csv' },
      }
    );
    triggerCsvDownload(
      csvText,
      filename || `safeexam-activity-report-${attemptId.slice(0, 8)}.csv`
    );
  },
};

export { apiClient } from '../lib/apiClient.js';
export { ApiClientError } from '../lib/errors.js';
