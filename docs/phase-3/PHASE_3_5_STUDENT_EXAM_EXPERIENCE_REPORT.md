# Phase 3.5 — Complete Student Examination Experience Report

**Project:** SafeExam — Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.5 — Complete Student Examination Experience  
**Status:** COMPLETE & FORMALLY VERIFIED  
**Date:** November 19, 2026  
**Git Baseline Commit:** `a98daea25f2386210927da665dc9fd8b2c4bacc3` (`phase-3.1-database-complete`)  
**Working Tree State:** Dirty (Working Tree Preserved, Zero Phase 3.5 Commits or Tags)

---

## 1. Executive Summary

Phase 3.5 delivers the complete, production-grade student examination taking and submission experience for the SafeExam platform. Integrated directly with the instructor examination management system built in Phase 3.4, this milestone establishes an end-to-end examination taking experience across the shared contract packages, backend Express REST services, PostgreSQL 16 persistence layer, and React 18/TypeScript frontend client application:

1. **Student Examination Catalog & Discovery (`/student/dashboard`):**
   - Students view all officially assigned examinations with categorized status filters (`All`, `Available Now`, `In Progress`, `Upcoming`, `Completed`).
   - Real-time search query filtering and metric count badges across all lifecycle stages.
   - Dynamic contextual action buttons: "View Instructions & Start", "Resume Attempt", "Not Started Yet", and "View Details".

2. **Pre-Flight Instructions & Eligibility Assessment (`/student/exams/:examId/instructions`):**
   - Authoritative pre-flight verification: checks enrollment, exam publication status, start/end scheduling window, attempt allowance (`attempts_used < max_attempts`), and active attempt status.
   - Clear summary metric grid displaying allocated time, total points, total questions, and attempt consumption.
   - Modal-guarded confirmation barrier before initiating countdown timer.

3. **Server-Authoritative Attempt Initiation & Timing:**
   - Idempotent attempt initialization (`POST /api/v1/attempts`): returns the running attempt if one already exists, preventing duplicate active sessions.
   - Strict partial unique index enforcement: PostgreSQL constraint `idx_one_active_attempt_per_student` guarantees at most 1 active attempt (`IN_PROGRESS`) per student per exam.
   - Server-calculated deadline: `expires_at = LEAST(NOW() + duration_minutes, end_window)`. The client cannot manipulate exam duration.

4. **Strict Question Key Confidentiality:**
   - Both question-fetching and attempt-recovery endpoints query only sanitized columns (`id`, `question_order`, `question_text`, `question_type`, `points`, `option_order`, `option_text`).
   - Correctness flags (`is_correct`) and explanations (`explanation`) are strictly omitted at the SQL query projection level. Students cannot inspect HTTP responses to uncover answer keys.

5. **Answer Autosave with Optimistic Concurrency:**
   - Debounced background autosave (400ms) with client timestamp validation (`client_timestamp`).
   - Stale out-of-order network packets are safely rejected/ignored to prevent out-of-date overwrites.
   - Resilient frontend retry queue handles temporary network drops without losing student choices.
   - Upsert semantics (`ON CONFLICT (attempt_id, question_id) DO UPDATE`) in `attempt_answers` persist selections immediately.

6. **State Recovery & Session Resilience:**
   - Student page refreshes, tab closures, or browser re-openings immediately recover active attempts with exact saved responses, current question position, and accurate remaining seconds.
   - Visibility change listeners detect tab re-focusing and resynchronize authoritative server state.

7. **Dual-Path Finalization (Deliberate Submission & Background Auto-Submission):**
   - **Deliberate Submission (`POST /api/v1/attempts/:id/submit`):** Modal confirmation summarizes answered and unanswered questions. Submission acquires a transactional row lock (`FOR UPDATE`), transitions status to `SUBMITTED`, writes an audit log, and issues an official `SubmissionReceipt`.
   - **Background Auto-Submission Worker:** Independent scheduled background worker executes periodic sweeps using `FOR UPDATE SKIP LOCKED` on expired active attempts (`expires_at <= NOW()`), transitioning them to `AUTO_SUBMITTED` with structured audit logs.
   - **Immediate Read-Time Auto-Submission:** Attempt fetch (`GET /api/v1/attempts/:id`) automatically finalizes expired attempts on read if the background sweep has not yet run.

8. **Official Submission Receipt (`/student/exams/:examId/attempt/:attemptId/completion`):**
   - Cryptographic and verifiable submission receipt displaying Attempt ID, Exam Title, Recorded Timestamp, Answered Question Count, and Official Final Status (`Manually Submitted` vs `Auto-Submitted (Expired)`).
   - Once submitted, any further answer modification is rejected with HTTP 400 (`ATTEMPT_CONCLUDED`).

9. **Zero-Defect Quality Gate Compliance:**
   - **Backend Tests:** 17 test files, 323 automated tests passing 100%.
   - **Frontend Tests:** 12 test files, 96 automated tests passing 100%.
   - **Total Monorepo Tests:** 29 test files, 419 tests passing with 0 failures (100% pass rate).
   - **Typecheck:** Zero TypeScript errors across `@safe-exam/shared`, `@safe-exam/backend`, and `@safe-exam/frontend`.
   - **ESLint:** Zero lint errors, zero lint warnings.
   - **Formatting:** Prettier verification clean.
   - **Build:** Shared package, backend server, and frontend Vite bundles compiled cleanly.

---

## 2. Architecture & Data Flow

### 2.1 Student Examination Lifecycle State Machine

```
              ┌──────────────────────────────────────┐
              │             AVAILABLE                │
              │   (Assigned, Published, In-Window)   │
              └──────────────────┬───────────────────┘
                                 │
                     POST /api/v1/attempts
                     (Idempotent Start)
                                 │
                                 ▼
              ┌──────────────────────────────────────┐
              │             IN_PROGRESS              │
              │  • Partial unique index active       │
              │  • Server countdown running          │
              │  • Autosave upserts answers          │
              │  • Reload recovers state             │
              └────────┬────────────────────┬────────┘
                       │                    │
        Student clicks │                    │ Server clock reaches
        Submit & confirms                   │ expires_at + 15s grace
                       │                    │
                       ▼                    ▼
        ┌──────────────────────┐    ┌──────────────────────┐
        │      SUBMITTED       │    │    AUTO_SUBMITTED    │
        │ (Deliberate Student) │    │  (Worker / Deadline) │
        └──────────────┬───────┘    └──────────┬───────────┘
                       │                       │
                       └───────────┬───────────┘
                                   │
                                   ▼
              ┌──────────────────────────────────────┐
              │          Official Receipt            │
              │  • Immutability lock enforced        │
              │  • Answer updates rejected (400)     │
              │  • Audit event logged                │
              └──────────────────────────────────────┘
```

### 2.2 Server-Authoritative Clock & Deadline Calculation

To eliminate student device clock tampering:
1. `started_at` is set directly using PostgreSQL `NOW()`.
2. Deadline calculation enforces both the examination duration and the scheduled exam end window:
   $$\text{expires\_at} = \min\left(\text{NOW()} + \text{duration\_minutes}, \text{end\_window}\right)$$
3. On every attempt read, remaining seconds are computed relative to the current server timestamp:
   $$\text{remaining\_seconds} = \max\left(0, \left\lfloor\frac{\text{expires\_at} - \text{NOW()}}{1000}\right\rfloor\right)$$
4. A 15-second network grace window allows in-flight HTTP autosave packets to land cleanly before concluding the attempt.

---

## 3. Implementation Details

### 3.1 Shared Contracts (`packages/shared/src/schemas/attempt.schema.ts`)

| Schema / Interface | Description |
| :--- | :--- |
| `startAttemptSchema` | Zod schema validating `{ exam_id: UUID }` |
| `autosaveAnswerSchema` | Zod schema validating `{ selected_options: string[], client_timestamp?: ISOString }` |
| `submitAttemptSchema` | Zod schema validating submission request |
| `SanitizedQuestion` | Question model excluding `is_correct` and `explanation` |
| `SanitizedAnswerOption` | Option model (`id`, `option_order`, `option_text`) without answer keys |
| `StudentExamSummary` | Summary entity for student dashboard catalog |
| `StudentExamInstructions` | Pre-flight briefing and eligibility assessment entity |
| `ExamAttemptEntity` | Active attempt session model with saved answers and time remaining |
| `SubmissionReceipt` | Verifiable receipt issued upon submission or auto-submission |

### 3.2 Backend Implementation

#### 1. REST Endpoints (`apps/backend/src/modules/attempt/attempt.routes.ts`)

| HTTP Method | Route | Auth / Role | Description |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/v1/student/exams` | JWT / `STUDENT` | Catalog of student assigned exams with statuses |
| `GET` | `/api/v1/student/exams/:examId` | JWT / `STUDENT` | Pre-flight instructions and eligibility check |
| `POST` | `/api/v1/attempts` | JWT / `STUDENT` | Idempotent start attempt; returns active attempt |
| `GET` | `/api/v1/attempts/:id` | JWT / `STUDENT` | Session reload, sanitized questions, and saved answers |
| `PUT` | `/api/v1/attempts/:id/answers/:questionId` | JWT / `STUDENT` | Autosave answer with optimistic concurrency |
| `POST` | `/api/v1/attempts/:id/submit` | JWT / `STUDENT` | Finalize examination and issue submission receipt |
| `GET` | `/api/v1/attempts/:id/receipt` | JWT / `STUDENT` | Retrieve official submission confirmation receipt |

#### 2. Background Auto-Submission Worker (`apps/backend/src/modules/attempt/attempt.worker.ts`)
- Configured to run every 10 seconds (`setInterval`).
- Uses PostgreSQL concurrency lock:
  ```sql
  SELECT id, exam_id, student_id, expires_at
  FROM exam_attempts
  WHERE status = 'IN_PROGRESS' AND expires_at <= NOW()
  ORDER BY expires_at ASC
  LIMIT 50
  FOR UPDATE SKIP LOCKED;
  ```
- Transitions expired attempts to `AUTO_SUBMITTED`, sets `submitted_at = expires_at`, and writes structured audit logs.
- Registered on server startup (`startAttemptAutoSubmitWorker()`) in `apps/backend/src/server.ts` and gracefully closed on shutdown (`stopAttemptAutoSubmitWorker()`).

#### 3. Structured Audit Logging
Every attempt lifecycle transition writes to `audit_logs` satisfying database check constraints:
- `target_type`: `'ATTEMPT'`
- `action`: `'CREATE'` (on attempt initiation) or `'UPDATE'` (on submission / auto-submission)
- `diff_payload`: `{ event: 'ATTEMPT_STARTED' | 'ATTEMPT_SUBMITTED' | 'ATTEMPT_AUTO_SUBMITTED', ... }`

### 3.3 Frontend Implementation

#### 1. Pages & Views (`apps/frontend/src/pages/student/`)
- `StudentDashboardPage.tsx`:
  - Category navigation tabs: `All Examinations`, `Available`, `In Progress`, `Upcoming`, `Completed`.
  - Client-side search input filtering against exam title and description.
  - Informative metadata: Allocated duration, question count, total marks, scheduled window, attempt allowance.
  - Action buttons: "View Instructions & Start" (`/student/exams/:id/instructions`), "Resume Attempt" (`/student/exams/:id/attempt/:attemptId`), "Not Started Yet" (disabled), "View Details".
- `ExamInstructionsPage.tsx`:
  - Detailed pre-flight briefing: assessment title, allocated duration, total points, total questions, attempt allowance (`X of Y Used`).
  - Eligibility indicator badge (`Eligible to Take` vs `Ineligible`).
  - Institutional assessment rules and behavioral monitoring warnings.
  - Modal-guarded confirmation barrier preventing accidental timer activation.
- `ExamTakingPage.tsx`:
  - Sticky top header: Exam title, attempt number, authoritative timer countdown (with visual warning pulse at < 5 minutes and critical pulse at < 2 minutes), autosave status badge (`✓ All Answers Saved`, `● Saving...`, `⚠ Save Failed (Retrying...)`), and "Submit Examination" button.
  - Question Navigator Sidebar: Grid buttons showing current question, answered questions (colored background), and unanswered questions.
  - Multi-type Question Renderers: Single choice (radio), multiple choice (checkbox toggle), and true/false (radio).
  - Bottom navigation bar: Previous question, next question, or review & submit.
  - Submission confirmation modal: Visual breakdown of Answered vs Unanswered count, and warning when unanswered questions exist.
- `ExamCompletionPage.tsx`:
  - Centered confirmation card with success/warning badge.
  - Full receipt details: Examination title, Attempt number, Final status (`Manually Submitted` vs `Auto-Submitted (Expired)`), Timestamp, Answered count, Reference ID.
  - "Return to Student Dashboard" navigation button.

---

## 4. Verification & Testing Evidence

### 4.1 Automated Test Execution Summary

```
========================================================================================
Test Suite                               Total Tests   Passed   Failed   Pass Rate
========================================================================================
@safe-exam/backend:
  - tests/audit-integrity.test.ts             10         10        0       100%
  - tests/mfa-database-security.test.ts       33         33        0       100%
  - tests/exam-integrity.test.ts               9          9        0       100%
  - tests/database-schema.test.ts             12         12        0       100%
  - tests/e2e-student-exam-workflow.test.ts    6          6        0       100%
  - tests/student-exam-attempt.test.ts        32         32        0       100%
  - tests/instructor-exam-management.test.ts  31         31        0       100%
  - tests/role-assignment-security.test.ts    16         16        0       100%
  - tests/risk-integrity.test.ts               3          3        0       100%
  - tests/recording-integrity.test.ts          5          5        0       100%
  - tests/migration-runner.test.ts             3          3        0       100%
  - tests/db-pool.test.ts                      1          1        0       100%
  - tests/disposable-reproducibility.test.ts   1          1        0       100%
  - tests/health.test.ts                       5          5        0       100%
  - tests/auth.test.ts                        62         62        0       100%
  - tests/e2e-frontend-integration.test.ts    13         13        0       100%
  - tests/mfa.test.ts                         81         81        0       100%
  Backend Subtotal                           323        323        0       100%

@safe-exam/frontend:
  - tests/tokenRefresh.test.ts                 8          8        0       100%
  - tests/backendIntegration.test.ts          16         16        0       100%
  - tests/registration.test.tsx                9          9        0       100%
  - tests/login.test.tsx                       7          7        0       100%
  - tests/mfaVerify.test.tsx                   7          7        0       100%
  - tests/instructorExam.test.tsx             10         10        0       100%
  - tests/studentExam.test.tsx                11         11        0       100%
  - tests/routing.test.tsx                     6          6        0       100%
  - tests/apiClient.test.ts                    8          8        0       100%
  - tests/authProvider.test.tsx                4          4        0       100%
  - tests/mfaEnroll.test.tsx                   4          4        0       100%
  - tests/ui.test.tsx                          6          6        0       100%
  Frontend Subtotal                           96         96        0       100%
========================================================================================
TOTAL                                        419        419        0       100%
========================================================================================
```

### 4.2 Quality Gate Matrix

| Quality Gate | Tool / Command | Exit Code | Result |
| :--- | :--- | :---: | :--- |
| **Code Formatting** | `prettier --check "**/*.{ts,tsx,js,json,md}"` | `0` | All matched files use Prettier style |
| **Code Linting** | `eslint "src/**/*.{ts,tsx}" "tests/**/*.{ts,tsx}"` | `0` | 0 errors, 0 warnings across all workspaces |
| **TypeScript Compilation** | `tsc --noEmit` (Shared, Backend, Frontend) | `0` | Type-check passed with zero errors |
| **Production Build** | `tsc -b && vite build` (Shared, Backend, Frontend) | `0` | Production artifacts compiled successfully |
| **Test Execution** | `vitest run` across all workspaces | `0` | 419/419 automated tests passing (100%) |

---

## 5. Security & Architectural Conformance

1. **Answer Key Protection:**
   - Correct answer selections (`is_correct`) and rationale explanations (`explanation`) are never queried in student-facing endpoints. Student attempt payloads cannot be reverse-engineered to disclose solutions.
2. **Server-Side Deadline Enforcement:**
   - Attempt expiration is computed on the server and enforced on both read operations and autosave operations. Attempts submitted after the deadline (+15s network grace) are concluded as `AUTO_SUBMITTED`.
3. **Optimistic Concurrency & Replay Protection:**
   - Out-of-order autosave requests carrying older `client_timestamp` values are safely ignored, preventing stale cached data from overwriting newer user selections.
4. **Least-Privilege Database Operation:**
   - All runtime application operations query PostgreSQL through the restricted `safe_exam_app` role. Administrative migrations and DDL remain restricted to `safe_exam_dev`.
5. **Zero Schema Migration Drift:**
   - Migrations 001–011 remain strictly intact and verified; no Migration 012 was created. All requirements were fulfilled using existing tables (`exams`, `exam_assignments`, `questions`, `answer_options`, `exam_attempts`, `attempt_answers`, and `audit_logs`).
6. **Git Baseline Preservation:**
   - HEAD remains at commit `a98daea25f2386210927da665dc9fd8b2c4bacc3` tagged `phase-3.1-database-complete`. Zero commits or tags were made; all Phase 3.5 modifications are preserved in the dirty working tree.

---

## 6. Files Created & Modified in Phase 3.5

### Shared Package (`packages/shared/`)
- `packages/shared/src/schemas/attempt.schema.ts` *(Created)*: Zod schemas, DTOs, and TypeScript interfaces for student examination attempts.
- `packages/shared/src/index.ts` *(Modified)*: Re-exported attempt schemas and contracts.

### Backend (`apps/backend/`)
- `apps/backend/src/modules/attempt/attempt.worker.ts` *(Created)*: Periodic background auto-submission worker using `FOR UPDATE SKIP LOCKED`.
- `apps/backend/src/modules/attempt/attempt.service.ts` *(Created)*: Student examination business logic, eligibility checks, question sanitization, optimistic concurrency autosave, and submission handling.
- `apps/backend/src/modules/attempt/attempt.controller.ts` *(Created)*: Express controllers parsing requests with authoritative user IDs (`req.user.sub`).
- `apps/backend/src/modules/attempt/attempt.routes.ts` *(Created)*: Student examination router (`/student`) and attempt router (`/attempts`).
- `apps/backend/src/app.ts` *(Modified)*: Mounted `/api/v1/student` and `/api/v1/attempts`.
- `apps/backend/src/server.ts` *(Modified)*: Registered background auto-submit worker lifecycle on server start and shutdown.
- `apps/backend/tests/health.test.ts` *(Modified)*: Verified unauthorized access to `/api/v1/attempts` yields 401.
- `apps/backend/tests/student-exam-attempt.test.ts` *(Created)*: 32 integration tests covering eligibility, start idempotency, confidentiality, autosave, and recovery.
- `apps/backend/tests/e2e-student-exam-workflow.test.ts` *(Created)*: 6-stage end-to-end integration test exercising the complete instructor-to-student examination lifecycle.

### Frontend (`apps/frontend/`)
- `apps/frontend/src/services/api.ts` *(Modified)*: Added typed API methods for student exam listing, instructions, start, autosave, submission, and receipts.
- `apps/frontend/src/styles/main.css` *(Modified)*: Added styling for sticky exam header, timer countdown animations, autosave badges, and question navigation grid.
- `apps/frontend/src/pages/student/StudentDashboardPage.tsx` *(Created)*: Student examination catalog, status tabs, search filtering, and action buttons.
- `apps/frontend/src/pages/student/ExamInstructionsPage.tsx` *(Created)*: Pre-flight briefing, metric summary, attempt allowance check, and modal confirmation.
- `apps/frontend/src/pages/student/ExamTakingPage.tsx` *(Created)*: Live examination workspace with countdown timer, debounced autosave, question navigator, and submission review modal.
- `apps/frontend/src/pages/student/ExamCompletionPage.tsx` *(Created)*: Official submission receipt card and dashboard navigation.
- `apps/frontend/src/routes/index.tsx` *(Modified)*: Mounted student routes under `RoleRoute` with `Role.STUDENT`.
- `apps/frontend/src/layouts/AppLayout.tsx` *(Modified)*: Activated sidebar navigation link for "My Examinations" under Student Portal.
- `apps/frontend/tests/studentExam.test.tsx` *(Created)*: 11 integration tests covering all student frontend workflows.
- `apps/frontend/src/features/auth/AuthProvider.tsx` *(Modified)*: Protected in-progress MFA step-up flow from accidental clearing during background session invalidation.

---

## 7. Phase 3.5.1 Final Acceptance & Security Hardening Report

### 7.1 Server-Authoritative Answer Revision Control (Migration 012)
- **Database Schema (`012_attempt_answers_revision_control.sql`):**
  - Added an integer column `version INTEGER NOT NULL DEFAULT 1` to `attempt_answers`.
  - Added check constraint `chk_attempt_answers_version CHECK (version >= 1)`.
  - Granted `SELECT, INSERT, UPDATE` on `attempt_answers` to runtime role `safe_exam_app`.
  - Applied forward-only to the database; migrations 001–011 remain unmodified.
  - Verified across disposable database migrations and reproducibility test suites.
- **Backend Revision Control Implementation (`attempt.service.ts`):**
  - Replaced client timestamp ordering with transactional compare-and-swap row locking (`FOR UPDATE`).
  - Evaluates `expected_version`:
    - If `expected_version !== existing.version`:
      - If client options match persisted options: returns idempotent success with authoritative version.
      - If client options differ: throws HTTP 409 (`ANSWER_VERSION_CONFLICT`) with current server version, options, and timestamp.
    - If valid: atomically updates options and increments `version = version + 1`.
  - Question and attempt endpoints query and return `answer_versions: Record<string, number>`.
- **Frontend Serialization & Safe Reconciliation (`ExamTakingPage.tsx`):**
  - Answers are tracked with authoritative revisions in `answerVersionsRef`.
  - Autosaves are strictly serialized per question via `isSavingRef` and `queuedSaveRef` to avoid concurrent HTTP flights.
  - On HTTP 409 (`ANSWER_VERSION_CONFLICT`): checks received server options against local student selection; reconciles immediately without discarding newer uncommitted local student edits, then retries with the authoritative revision.

### 7.2 Background Worker Concurrency & Reliability (`worker-reliability.test.ts`)
- **Worker Architecture (`AttemptAutoSubmitWorker`):**
  - Refactored into a lifecycle-safe worker class with configurable sweep intervals and batch sizes.
  - Each expired attempt is processed within an isolated transactional savepoint (`SAVEPOINT attempt_sp`), guaranteeing that a single corrupted or locked attempt never rolls back the entire batch.
- **Multi-Worker Safety & Idempotency:**
  - Database queries utilize `FOR UPDATE SKIP LOCKED`, preventing multiple worker processes from competing for or duplicate-submitting the same attempts.
  - Tested with concurrent parallel sweeps: exactly 1 audit event emitted per attempt, zero duplicate records, zero race conditions.
  - Restart recovery: worker crash/restart cleanly detects outstanding expired attempts and finalizes them idempotently.

### 7.3 Real Chrome Browser-Driven E2E Workflow (`e2e-browser-student-workflow.test.ts`)
- **Automated Browser Infrastructure:**
  - Automated with Playwright driving the real Google Chrome browser (`channel: 'chrome'`, headless) against live Express backend (port 4000) and live Vite dev server (port 5173).
- **Scenario A (Complete 21-Step Journey):**
  1. Instructor login at `/login`.
  2. Student assignment at `/instructor/exams/:id/assignments`.
  3. Structural freeze & publishing at `/instructor/exams/:id`.
  4. Instructor logout & session clearance.
  5. Student login at `/login`.
  6. Catalog discovery with "Available Now" badge at `/student/dashboard`.
  7. Pre-flight briefing verification (15 minutes, 20 points) at `/student/exams/:id/instructions`.
  8. Modal confirmation and attempt initialization.
  9. Single-choice question answering with debounced autosave ("✓ All Answers Saved").
  10. Multiple-choice question answering with debounced autosave.
  11. Browser page reload (`page.reload()`) recovery: countdown timer and selected answers preserved.
  12. Answer modification and verification of incremental database revision increment (`version = 3`).
  13. Submission review modal displaying answered summary.
  14. Manual submission confirmation.
  15. Receipt display at `/completion`: heading "Examination Submitted Successfully", status "Manually Submitted".
  16. Immutability verification: subsequent navigation to the attempt URL is blocked; PostgreSQL status is `SUBMITTED`; audit log confirms `ATTEMPT_SUBMITTED`.
- **Scenario B (Authoritative Expiration & Auto-Submission):**
  - Attempt initialized for Student 2; `expires_at` simulated as past deadline in PostgreSQL.
  - Student page interaction or reload triggers server-side auto-submission.
  - Application cleanly transitions to `/completion` displaying "Examination Concluded" and "Auto-Submitted (Expired)".
  - PostgreSQL verification confirms `status = 'AUTO_SUBMITTED'`.

### 7.4 Quality Gate & Verification Matrix

| Quality Gate | Command | Result | Details |
|---|---|---|---|
| Backend Test Suite | `npm run test --workspace=@safe-exam/backend` | **PASS (100%)** | 19 test files, 328 tests passed |
| Frontend Test Suite | `npm run test --workspace=@safe-exam/frontend` | **PASS (100%)** | 12 test files, 96 tests passed |
| Full Monorepo Tests | `npm test` | **PASS (100%)** | 31 test files, 424 tests passed |
| Typecheck | `npm run typecheck` | **PASS (100%)** | Clean across `@safe-exam/shared`, `@safe-exam/backend`, `@safe-exam/frontend` |
| Linter | `npm run lint` | **PASS (100%)** | 0 errors, 0 warnings across all workspaces |
| Formatter | `npm run format:check` | **PASS (100%)** | All files compliant with Prettier |
| Production Build | `npm run build` | **PASS (100%)** | Shared, Backend, and Frontend production artifacts generated |
| Disposable DB Test | `disposable-reproducibility.test.ts` | **PASS (100%)** | Migrations 001–012 applied and verified on clean database |
| Browser E2E Suite | `e2e-browser-student-workflow.test.ts` | **PASS (100%)** | 2 browser scenarios (Journey + Expiry) passed in Chrome |

---

## 8. Phase 3.5.2 Autonomous Attempt Expiration Worker Final Acceptance

### 8.1 Infrastructure Verification
- **Docker Engine:** Verified Docker Desktop Server `29.9.3` (`OSType=linux`).
- **Containers Preserved (Zero Reset / Zero Volume Deletion):**
  - `safe_exam_postgres` (`postgres:16-alpine`): `Up (healthy)`, `127.0.0.1:5432->5432/tcp` (volume `safe_exam_pg_data` intact).
  - `safe_exam_redis` (`redis:7-alpine`): `Up (healthy)`, `127.0.0.1:6379->6379/tcp` (volume `safe_exam_redis_data` intact).
- **Connectivity & Schema Verification:**
  - `pg_isready` accepted connections; `redis-cli ping` returned `PONG`.
  - Verified all 12 migrations (`001` through `012`) applied in `_migrations` without modification, and runtime role `safe_exam_app` connected cleanly to `safe_exam_db`.

### 8.2 Production Lifecycle Hardening (`attempt.worker.ts` & `server.ts`)
- **Single-Start & Controlled Polling (`attempt.worker.ts`):**
  - `AttemptAutoSubmitWorker.start(intervalMs)` guards against overlapping timers (`if (this.workerInterval) return;`), and `sweep()` guards against re-entrant execution (`if (this.isSweeping) return 0;`).
  - `pool.connect()` and `ROLLBACK` are wrapped cleanly inside `try / catch / finally` so transient connection failures cannot leave `isSweeping` stuck `true` or emit unhandled promise rejections.
- **Graceful Shutdown & In-Flight Transaction Draining (`server.ts`):**
  - Added `stopAndDrain()` (`stopAndDrainAttemptAutoSubmitWorker()`) tracking `activeSweepPromise`.
  - In `apps/backend/src/server.ts`, `gracefulShutdown` stops scheduling new sweeps immediately via `stopAttemptAutoSubmitWorker()`, closes the HTTP server, awaits `stopAndDrainAttemptAutoSubmitWorker()` so no active worker database transaction is interrupted, and then closes the PostgreSQL pool (`closeDatabasePool()`).
- **Deterministic Test Sequencing (`vitest.config.ts`):**
  - Enabled `fileParallelism: false` in `apps/backend/vitest.config.ts` so integration suites exercising live autonomous polling intervals and real HTTP/Vite servers run cleanly without cross-file contention on shared tables or loopback ports.

### 8.3 Acceptance Test Evidence (`apps/backend/tests/worker-reliability.test.ts`)
All 5 comprehensive integration tests in `worker-reliability.test.ts` passed against live PostgreSQL and Express (`5/5` passed):

1. **Autonomous Expiration Without Student/Browser Activity:**
   - Student started a published exam attempt (`POST /api/v1/attempts`), saved an answer (`PUT /api/v1/attempts/:id/answers/:qId`), and ceased all browser/API activity.
   - Authoritative deadline (`expires_at`) was expired directly in PostgreSQL without calling any `GET` attempt or submit endpoints.
   - Real polling cycle (`autonomousWorker.start(150)`) discovered and finalized the attempt autonomously.
   - Direct PostgreSQL verification confirmed `status = 'AUTO_SUBMITTED'`, `submitted_at === expires_at`, and strictly 1 `ATTEMPT_AUTO_SUBMITTED` audit event with `diff_payload.finalized_by = 'AUTO_SUBMIT_WORKER'`.
   - Verified post-expiry answer update returns HTTP `400` (`ATTEMPT_CONCLUDED`).
2. **Worker Restart Recovery & Stopped-Loop Verification:**
   - Started `worker1`, stopped & drained it (`stopAndDrain()`), then expired an active attempt in PostgreSQL.
   - Confirmed after `300ms` that the attempt remained `IN_PROGRESS` while stopped (proving no polling loop remained after shutdown).
   - Started a new `worker2` instance (`worker2.start(150)`); next polling sweep automatically transitioned the attempt to `AUTO_SUBMITTED` with `submitted_at === expires_at` and strictly 1 finalization audit log. Subsequent sweep returned `0` (idempotent).
3. **Multiple-Worker Concurrency & `FOR UPDATE SKIP LOCKED` Exclusion:**
   - Executed 3 concurrent `AttemptAutoSubmitWorker` sweeps (`Promise.all([workerA.sweep(), workerB.sweep(), workerC.sweep()])`) against 4 expired attempts. Verified total count `4`, zero deadlocks, zero duplicate submissions, and strictly `1` `ATTEMPT_AUTO_SUBMITTED` audit event per attempt.
   - Held an external `FOR UPDATE` row lock on one expired attempt while invoking `sweep()`; confirmed the worker non-blockingly skipped the locked attempt, immediately finalized the unlocked attempt, and finalized the remaining attempt on the sweep after lock release.
4. **Failure Isolation via Per-Attempt Savepoints (`SAVEPOINT attempt_sp`):**
   - Created 3 expired attempts and injected a targeted PostgreSQL `BEFORE UPDATE` exception (`RAISE EXCEPTION`) on the middle attempt via a temporary trigger inside `try / finally`.
   - Verified `sweep()` finalized the other 2 attempts (`AUTO_SUBMITTED`) while rolling back the failing item to `SAVEPOINT attempt_sp`, leaving it cleanly `IN_PROGRESS` with `submitted_at IS NULL` and `0` `ATTEMPT_AUTO_SUBMITTED` audit logs.
   - Removed the temporary trigger and verified the next `sweep()` retried and finalized the remaining attempt cleanly (`1` audit event).
5. **Production `server.ts` Process Startup & Restart Recovery:**
   - Verified singleton idempotency, zero overlapping timers, and pool connection error recovery (`isSweeping` resets cleanly).
   - Spawned real `apps/backend/src/server.ts` process #1 on port `4098`, verified `/api/v1/health`, and confirmed it autonomously finalized an expired attempt without student API requests; terminated process #1, seeded a second expired attempt, spawned `server.ts` process #2, and confirmed restart recovery finalized it cleanly.

### 8.4 Phase 3.5.2 Final Regression & Quality Gate Matrix

| Check | Command | Exit Code | Verified Result |
|---|---|:---:|---|
| Worker Acceptance Tests | `npx --workspace=@safe-exam/backend vitest run tests/worker-reliability.test.ts` | `0` | 1 file, **5 passed (5)** |
| Student Attempt Tests | `npx --workspace=@safe-exam/backend vitest run tests/student-exam-attempt.test.ts` | `0` | 1 file, **32 passed (32)** |
| E2E Exam Workflow Tests | `npx --workspace=@safe-exam/backend vitest run tests/e2e-student-exam-workflow.test.ts` | `0` | 1 file, **6 passed (6)** |
| Playwright Browser E2E | `npx --workspace=@safe-exam/backend vitest run tests/e2e-browser-student-workflow.test.ts` | `0` | 1 file, **2 passed (2)** |
| Full Monorepo Tests | `npm test` | `0` | Backend: **19 files, 330 passed**; Frontend: **12 files, 96 passed** (**426 total**) |
| Formatter | `npm run format:check` | `0` | All matched files compliant with Prettier |
| Linter | `npm run lint` | `0` | 0 errors, 0 warnings across workspaces |
| Typecheck | `npm run typecheck` | `0` | Clean across `@safe-exam/shared`, `@safe-exam/backend`, `@safe-exam/frontend` |
| Production Build | `npm run build` | `0` | Clean builds for shared, backend, and frontend (`dist/assets` built) |


