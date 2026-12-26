# Phase 3.6 — Complete Grading and Results Management System Report

**Project:** SafeExam — Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.6 — Automatic Grading, Manual Assessment, Gradebook and Results Publication  
**Status:** COMPLETE & FORMALLY VERIFIED  
**Date:** November 29, 2026  
**Git Baseline Commit:** `a98daea25f2386210927da665dc9fd8b2c4bacc3` (`phase-3.1-database-complete`)  
**Working Tree State:** Dirty (Working Tree Preserved; Zero Phase 3.6 Commits or Tags Created)

---

## 1. Executive Summary

Phase 3.6 delivers the full-stack grading, manual assessment, instructor gradebook, controlled result publication, and student results experience for SafeExam across PostgreSQL 16, Express/TypeScript services, shared Zod/TypeScript contracts, and React 18 UI pages.

Key capabilities delivered:

1. **PostgreSQL Forward-Only Schema Extension (`013_grading_and_results.sql`):**
   - Extended `exams` with `allow_solution_review`, `results_published_at`, and `results_published_by`.
   - Extended `questions` (`chk_questions_type` now includes `'WRITTEN_RESPONSE'`) with `grading_rubric`, `max_answer_length` (`50..20000`), and `response_instructions`.
   - Extended `attempt_answers` with `text_answer`, `grading_status` (`PENDING`, `AUTO_GRADED`, `MANUAL_PENDING`, `MANUAL_DRAFT`, `GRADED`), `grader_id`, `grader_feedback`, `graded_at`, and non-negative award constraint `chk_attempt_answers_awarded_nonnegative`.
   - Extended `exam_attempts` (`total_score` widened to `NUMERIC(8,2)`) with `max_possible_score`, `auto_graded_score`, `manual_graded_score`, `grading_status` (`NOT_STARTED`, `AUTO_GRADED`, `PENDING_MANUAL`, `IN_PROGRESS`, `GRADED`), `grading_completed_at`, `graded_by`, `is_result_published`, `result_published_at`, and `result_published_by`.
   - Added append-only `attempt_grade_history` protected by immutability triggers (`trg_protect_attempt_grade_history`, `trg_protect_truncate_attempt_grade_history` invoking `prevent_audit_log_tampering()`) and restricted `safe_exam_app` privileges to `SELECT, INSERT` only.

2. **Automatic Objective Grading & Written-Response Pipeline:**
   - Implemented `GradingService.gradeObjectiveAnswersInTransaction` (`apps/backend/src/modules/grading/grading.service.ts`) invoked atomically within PostgreSQL transactions whenever attempts conclude as `SUBMITTED` or `AUTO_SUBMITTED` (across manual submit, start-check expiry, read-check expiry, autosave expiry, and `AttemptAutoSubmitWorker.sweep`).
   - Enforces approved Phase 1/2 scoring policy:
     - `SINGLE_CHOICE` & `TRUE_FALSE`: full points on exact single correct option selection, else `0.00`.
     - `MULTIPLE_CHOICE`: approved partial credit `round2(max(0, min(points, ((C_sel - I_sel) / C_tot) * points)))` floored at `0.00` and capped at question maximum points.
     - Unanswered objective questions receive `0.00` (`is_correct = FALSE`); `WRITTEN_RESPONSE` items enter `MANUAL_PENDING`.
   - Score recalculation and totals aggregation (`max_possible_score`, `auto_graded_score`, `manual_graded_score`, `total_score`, `percentage_score`, `is_passed`, `grading_status`) are derived strictly server-side inside `FOR UPDATE` transactions with safe `0`-point handling (`percentage_score = 0`).

3. **Uniform 15-Second Network Grace Window (`ATTEMPT_DEADLINE_GRACE_SECONDS = 15`):**
   - Unified expiration checks across `AttemptService` (`startAttempt`, `getAttempt`, `autosaveAnswer`, `submitAttempt`) and `AttemptAutoSubmitWorker` on `expires_at + 15 seconds`.

4. **Manual Grading, Gradebook, Explicit Publication & Post-Publication Corrections:**
   - **Instructor Grading APIs (`/api/v1/grading`):**
     - `GET /dashboard`: per-exam grading and publication overview.
     - `GET /exams/:examId/gradebook`: searchable, filterable, paginated attempt gradebook with aggregate statistics.
     - `GET /attempts/:attemptId`: full attempt breakdown including student answers, confidential `grading_rubric`, and `attempt_grade_history`.
     - `POST /attempts/:attemptId/recalculate`: idempotent objective score recalculation (blocked after publication).
     - `PUT /attempts/:attemptId/questions/:questionId/draft` and `POST .../finalize` and `POST .../reopen`: draft saving (`MANUAL_DRAFT`), finalized grading (`GRADED`, rejecting silent overwrites with `409 ANSWER_GRADE_FINALIZED`), and pre-publication reopen workflow.
     - `GET /exams/:examId/publish-summary` & `POST /exams/:examId/publish`: blocks premature publication when manual grading is pending (`409 INCOMPLETE_GRADING`), requires explicit `confirm: true`, records `PUBLISH` events in `audit_logs`, and rejects duplicate publication (`409 RESULTS_ALREADY_PUBLISHED`).
     - `POST /attempts/:attemptId/questions/:questionId/correct`: requires an audit reason (`>= 5` chars) for post-publication score adjustments, inserts immutable `attempt_grade_history` (`POST_PUBLICATION_CORRECTION`), and logs `OVERRIDE_GRADE` in `audit_logs`.

5. **Student Confidentiality & Results Experience:**
   - **Student Results APIs (`/api/v1/student/results`):**
     - `GET /results` & `GET /results/:attemptId`: returns strictly published results belonging to the authenticated student (`403 RESULT_NOT_PUBLISHED` when unpublished; `403 FORBIDDEN` for other students).
     - `grading_rubric` is never projected on student attempt or student result queries.
     - Answer correctness keys (`is_correct`) and explanations (`explanation`) are withheld from option objects unless `allow_solution_review = true`.

6. **Frontend Interfaces:**
   - Extended `QuestionEditorPage.tsx`, `ExamPreviewPage.tsx`, `ExamDetailsPage.tsx`, and `ExamTakingPage.tsx` for `WRITTEN_RESPONSE` authoring, preview, written autosave/recovery, and navigation links.
   - Implemented instructor grading pages (`GradingDashboardPage.tsx`, `ExamGradebookPage.tsx`, `AttemptGradingPage.tsx`) and student result pages (`StudentResultsPage.tsx`, `StudentResultDetailPage.tsx`), registered under role-protected routes in `apps/frontend/src/routes/index.tsx` and `AppLayout.tsx`.

---

## 2. Phase 3.6 Files Delivered & Modified

- **Database Migration:**
  - `apps/backend/migrations/013_grading_and_results.sql`
- **Shared Package (`packages/shared`):**
  - `packages/shared/src/types/enums.ts` (`QuestionType.WRITTEN_RESPONSE`, `GradingStatus`, `AnswerGradingStatus`)
  - `packages/shared/src/constants/index.ts` (`ATTEMPT_DEADLINE_GRACE_SECONDS = 15`)
  - `packages/shared/src/schemas/exam.schema.ts`
  - `packages/shared/src/schemas/attempt.schema.ts`
  - `packages/shared/src/schemas/grading.schema.ts`
  - `packages/shared/src/index.ts`
- **Backend Modules (`apps/backend`):**
  - `apps/backend/src/modules/grading/grading.service.ts`
  - `apps/backend/src/modules/grading/grading.controller.ts`
  - `apps/backend/src/modules/grading/grading.routes.ts`
  - `apps/backend/src/modules/exam/exam.service.ts`
  - `apps/backend/src/modules/attempt/attempt.service.ts`
  - `apps/backend/src/modules/attempt/attempt.controller.ts`
  - `apps/backend/src/modules/attempt/attempt.worker.ts`
  - `apps/backend/src/app.ts`
- **Frontend Modules (`apps/frontend`):**
  - `apps/frontend/src/services/api.ts`
  - `apps/frontend/src/routes/index.tsx`
  - `apps/frontend/src/layouts/AppLayout.tsx`
  - `apps/frontend/src/pages/instructor/ExamDetailsPage.tsx`
  - `apps/frontend/src/pages/instructor/QuestionEditorPage.tsx`
  - `apps/frontend/src/pages/instructor/ExamPreviewPage.tsx`
  - `apps/frontend/src/pages/instructor/GradingDashboardPage.tsx`
  - `apps/frontend/src/pages/instructor/ExamGradebookPage.tsx`
  - `apps/frontend/src/pages/instructor/AttemptGradingPage.tsx`
  - `apps/frontend/src/pages/student/ExamTakingPage.tsx`
  - `apps/frontend/src/pages/student/StudentResultsPage.tsx`
  - `apps/frontend/src/pages/student/StudentResultDetailPage.tsx`
- **Automated Test Suites Added & Updated:**
  - `apps/backend/tests/grading-and-results.test.ts` (Phase 3.6 full backend integration & security suite)
  - `apps/backend/tests/e2e-browser-grading-workflow.test.ts` (Playwright Chrome E2E grading, publication, student results, cross-student isolation, and post-publication audit correction)
  - `apps/frontend/tests/gradingResults.test.tsx` (Phase 3.6 frontend component unit/integration tests)
  - Updated existing schema/trigger/grace assertions in `apps/backend/tests/migration-runner.test.ts`, `apps/backend/tests/disposable-reproducibility.test.ts`, `apps/backend/tests/database-schema.test.ts`, `apps/backend/tests/audit-integrity.test.ts`, `apps/backend/tests/student-exam-attempt.test.ts`, `apps/backend/tests/worker-reliability.test.ts`, and `apps/backend/tests/e2e-student-exam-workflow.test.ts`.

---

## 3. Phase 3.6.1 — Results Disclosure and Grading Security Final Acceptance

Final security verification audited all student-accessible endpoints, database query projections, answer-key disclosure toggles, result publication gatekeepers, post-publication grade corrections, and database role privileges:

1. **Correct-Answer Disclosure Hardening (Backend Projection & Serialization):**
   - Verified `GET /api/v1/student/exams`, `GET /api/v1/student/exams/:examId`, `POST /api/v1/attempts`, `GET /api/v1/attempts/:id`, `PUT /api/v1/attempts/:id/answers/:questionId`, `POST /api/v1/attempts/:id/submit`, `GET /api/v1/attempts/:id/receipt`, `GET /api/v1/student/results`, and `GET /api/v1/student/results/:attemptId` omit `grading_rubric` unconditionally and withhold `is_correct` and `explanation` prior to result publication even when an exam is created with `allow_solution_review = true`.
   - Closed a question-level projection gap in `GradingService.getStudentPublishedResultDetail`: `aa.is_correct` is now projected as `NULL` in PostgreSQL (`CASE WHEN $3::boolean THEN aa.is_correct ELSE NULL END`) and omitted from `StudentPublishedResultQuestion` JSON responses whenever `allow_solution_review = false`.

2. **Post-Publication Correction Idempotency & Immutability:**
   - Hardened `GradingService.correctPublishedGrade` inside its `FOR UPDATE` transaction so identical replayed correction requests (`POST /api/v1/grading/attempts/:attemptId/questions/:questionId/correct` matching the latest `POST_PUBLICATION_CORRECTION` score, feedback, and reason) return idempotently without duplicating `attempt_grade_history` or `audit_logs`, while non-changing corrections with altered reasons fail with `400 NO_GRADE_CHANGE`.
   - Verified student-facing published results immediately reflect post-publication adjustments under the policy while preserving all prior records in immutable `attempt_grade_history` (`safe_exam_app` restricted to `SELECT, INSERT`; `UPDATE`/`DELETE`/`TRUNCATE` blocked by role grants and triggers).

3. **Verification Matrix (`Phase 3.6.1` Regression Coverage):**
   - `apps/backend/tests/grading-and-results.test.ts` (`9 tests`): covers objective auto-grading edge cases (`SINGLE_CHOICE`, `TRUE_FALSE`, partial-credit `MULTIPLE_CHOICE` with `0.00` floor), written-response autosave/max-length bounds, manual draft/finalize/reopen + recalculation preservation, premature & duplicate publication guards, full pre-publication disclosure checks across all student endpoints with `allow_solution_review = true`, `allow_solution_review = false` key suppression, cross-student isolation (`403`), and idempotent post-publication corrections + DB tamper rejection.
   - `apps/backend/tests/e2e-browser-grading-workflow.test.ts`: live Chrome Playwright verification covering instructor authoring, student attempt & reload recovery, unpublished direct API checks, manual grading, publication, student result viewing with rubric suppression, cross-student browser isolation (`403`), and audited post-publication correction reflection.
   - Migrations `001`–`012` and `013` remain untouched since Phase 3.6 schema application; `disposable-reproducibility.test.ts`, `migration-runner.test.ts`, `database-schema.test.ts`, and `audit-integrity.test.ts` verify clean fresh provisioning, role privileges (`safe_exam_dev` owner / `safe_exam_app` runtime), and catalog trigger integrity.
