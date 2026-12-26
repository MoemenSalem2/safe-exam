# SafeExam — Final Functional Completion & Security Acceptance Report

**Date:** 2026-11-29  
**Project:** SafeExam — Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Production Rehearsal Target:** `https://localhost` (`safeexam-prod-validation`)  
**Final Verdict:** **CONDITIONAL GO**

> **Executive Summary:** All core examination, grading, behavioral telemetry, risk scoring, integrity investigation, administrator lifecycle, audit integrity, and production deployment capabilities are **VERIFIED** across automated unit/integration suites (`40/40` files, `472/472` tests), static quality gates, and live HTTPS browser regression (`https://localhost`). The **CONDITIONAL GO** verdict reflects two explicit institutional/external boundaries: (1) live webcam/microphone recording and on-device face-presence capture remain intentionally disabled (`DISABLED_PENDING_DPO_APPROVAL`) pending formal University DPO and Academic Senate ratification, and (2) institutional host provisioning (CA-signed TLS certificate, external DNS, off-host GPG backups, and independent third-party penetration testing) has not yet been performed on the university's production server.

---

## 1. Requirements Completion Matrix

| Module / Requirement | Current Implementation | Key Files & Endpoints | Verification Evidence | Status | Notes / Reason (if not VERIFIED) |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Authentication & MFA** (`FR-AUTH-001`..`004`, TOTP + recovery codes) | Argon2id password hashing, JWT access tokens, rotating `HttpOnly; Secure; SameSite=Strict` refresh cookies with family reuse detection, AES-256-GCM TOTP MFA & single-use recovery codes | `auth.service.ts`, `mfa.service.ts`, `auth.controller.ts`; `/api/v1/auth/*` | `auth.test.ts` (62), `mfa.test.ts` (81), `mfa-database-security.test.ts` (33), `https://localhost` smoke test | **VERIFIED** | — |
| **Self-Service Email Password Reset** (`FR-AUTH-005`) | Not implemented (no SMTP server configured); account recovery handled via Administrator lifecycle controls or `provision-admin.js` | `security.service.ts`, `provision-admin.ts` | Inspected `auth.routes.ts` | **NOT IMPLEMENTED** | Deferred until institutional SMTP/SSO integration is selected by the university. |
| **Student Account Management** | Public `/register` hardcodes `STUDENT` role via `assign_student_role()`; suspension/exemption managed by Admin | `auth.service.ts`, `security.service.ts`; `POST /api/v1/auth/register`, `PATCH /api/v1/admin/users/:id/status` | `role-assignment-security.test.ts` (16), `admin-and-audit.test.ts` (10) | **VERIFIED** | — |
| **Instructor Account Management** | No public instructor signup; promoted via Admin using `migrationPool` `assign_privileged_role()` | `security.service.ts`; `PUT /api/v1/admin/users/:id/roles` | `admin-and-audit.test.ts`, `https://localhost` smoke test | **VERIFIED** | — |
| **Examination Authoring** (`FR-EXAM-001`..`003`) | Draft creation, editing, window validation, structural freeze on publish, close lifecycle | `exam.service.ts`; `/api/v1/exams/*` | `instructor-exam-management.test.ts` (31), `e2e-browser-full-product.test.ts` | **VERIFIED** | — |
| **Question Management** (`FR-QUES-001`..`002`) | 4 question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE`) with ownership enforcement | `exam.service.ts`, `QuestionEditorPage.tsx`; `/api/v1/exams/:id/questions/*` | `instructor-exam-management.test.ts` (31), `e2e-browser-full-product.test.ts` | **VERIFIED** | — |
| **Assignments & Publication** | Explicit student enrollment and exam publication checks | `exam.service.ts`, `StudentAssignmentPage.tsx`; `/api/v1/exams/:id/assignments`, `/publish` | `instructor-exam-management.test.ts`, `https://localhost` smoke test | **VERIFIED** | — |
| **Exam Attempts** (`FR-STU-001`..`002`, `FR-EXEC-001`) | Single active attempt index, server `NOW()` start/expiry, eligibility & max-attempt enforcement | `attempt.service.ts`; `POST /api/v1/attempts`, `GET /api/v1/student/exams/*` | `student-exam-attempt.test.ts` (33), `e2e-browser-student-workflow.test.ts` | **VERIFIED** | — |
| **Autosave & Recovery** (`FR-EXEC-002`, `NFR-REL-002`) | Server-authoritative revision control (`expected_version`, `409` reconciliation), browser reload recovery | `attempt.service.ts`, `ExamTakingPage.tsx`; `PUT /api/v1/attempts/:id/answers/:qid` | `student-exam-attempt.test.ts`, `https://localhost` reload recovery check | **VERIFIED** | — |
| **Timing & Automatic Submission** (`FR-EXEC-003`..`004`) | Authoritative server deadline + standalone `attempt.worker.ts` with savepoint isolation and graceful shutdown | `attempt.worker.ts`, `server.ts`, `attempt.service.ts`; `POST /api/v1/attempts/:id/submit` | `worker-reliability.test.ts` (5), `student-exam-attempt.test.ts` | **VERIFIED** | — |
| **Automatic & Manual Grading** (`FR-GRAD-001`) | Deterministic objective auto-grading, manual written-response scoring, post-publication overrides with `attempt_grade_history` | `grading.service.ts`, `AttemptGradingPage.tsx`; `/api/v1/grading/*` | `grading-and-results.test.ts` (9), `e2e-browser-grading-workflow.test.ts` | **VERIFIED** | — |
| **Results Publication & Solution Disclosure Policies** | Instructor publication workflow, student breakdown view with private rubric/correct-answer redaction | `grading.service.ts`, `StudentResultDetailPage.tsx`; `/api/v1/student/results/*` | `grading-and-results.test.ts`, `e2e-browser-full-product.test.ts` | **VERIFIED** | — |
| **Behavioral Telemetry** (`FR-MON-001`..`005`) | Zero-payload clipboard, blur/focus micro-blur classification, batched idempotent ingestion, 15s heartbeat & stream-gap watchdog | `telemetry.service.ts`, `useAttemptTelemetry.ts`; `POST /api/v1/attempts/:id/events`, `/heartbeat` | `telemetry-and-risk.test.ts` (4), `e2e-browser-full-product.test.ts` | **VERIFIED** | — |
| **On-Device Face Presence Detection** (`FR-MON-003`) | Backend event types & decoupled camera risk dimension (`[0, 30]`) implemented; client MediaPipe WASM capture not activated | `risk.service.ts`, `ExamEditorPage.tsx` | `telemetry-and-risk.test.ts`, `risk-integrity.test.ts` | **DEFERRED** | Locked behind `DISABLED_PENDING_DPO_APPROVAL` until DPO & Academic Senate ratify camera/audio capture. |
| **Risk Assessments** (`FR-RISK-001`..`002`) | Universal Common Risk Index (`[0, 70]`, caps 35/20/15, interval union merging) + decoupled camera dimension + mandatory advisory disclaimer | `risk.service.ts`; `/api/v1/risk-assessments/*` | `telemetry-and-risk.test.ts`, `risk-integrity.test.ts` (3) | **VERIFIED** | — |
| **Integrity Investigations** (`FR-INST-001`, `FR-REP-001`) | Synchronized event timeline, explainable factors, human disposition notes logged without altering grades | `risk.service.ts`, `AttemptInvestigationPage.tsx`; `/api/v1/instructor/attempts/:id/investigation` | `telemetry-and-risk.test.ts`, `integrityReview.test.tsx` (4), `https://localhost` smoke test | **VERIFIED** | — |
| **Administrator Dashboard** | Real PostgreSQL counts (users by role/status, exams, attempts, security audits) and recent activity | `security.service.ts`, `AdminDashboardPage.tsx`; `GET /api/v1/admin/dashboard` | `admin-and-audit.test.ts` (10), `adminAndRecording.test.tsx` (4), `https://localhost` smoke test | **VERIFIED** | — |
| **User & Role Management** | Paginated search/filter, user detail, suspension/activation + `recording_exempt`, security-definer role management, self-lockout protection | `security.service.ts`, `AdminUsersPage.tsx`, `AdminUserDetailPage.tsx`; `/api/v1/admin/users/*` | `admin-and-audit.test.ts` (10), `https://localhost` smoke test | **VERIFIED** | — |
| **Audit Integrity** (`FR-AUD-001`) | Paginated explorer, event detail, read-only integrity check (8 append-only triggers, `safe_exam_app` grants, SHA-256 chain digest) | `security.service.ts`, `AdminAuditLogsPage.tsx`; `/api/v1/admin/audit-logs/*`, `/audit-integrity/verify` | `audit-integrity.test.ts` (10), `admin-and-audit.test.ts` (10), `https://localhost` smoke test | **VERIFIED** | — |
| **Recording Governance** | Default `privacy_gate_approved = false` (`403 RECORDING_PRIVACY_GATE_LOCKED`), 5-item DPO checklist, retention bounds & DPIA/Art. 6 validation | `media.service.ts`, `AdminRecordingsPage.tsx`; `/api/v1/recordings/policy-status`, `PUT /api/v1/admin/settings/retention` | `media-recording-lifecycle.test.ts` (7), `https://localhost` privacy-gate check | **VERIFIED** | — |
| **Media Lifecycle & Retention** (`FR-REC-002`..`005`) | Multi-phase `.part`/`.chk` upload, SHA-256 verification, ephemeral Range streaming, grant-gated download, legal hold, 3-tier retention purge | `media.service.ts`; `/api/v1/recordings/*`, `/api/v1/admin/recordings/*` | `media-recording-lifecycle.test.ts` (7), `recording-integrity.test.ts` (5) | **VERIFIED (Infrastructure)** | Live student capture disabled pending DPO approval; automated retention cron not wired (manual admin purge API verified). |

---

## 2. Security Assessment Findings (18-Area Inspection & Test Review)

> **Scope Distinction:** This is an **automated source-level and integration-test security assessment** combined with live HTTPS smoke testing. It is **not** a substitute for an independent professional third-party penetration test.

| # | Security Area | Assessment & Evidence | Severity | Status |
| :--- | :--- | :--- | :--- | :--- |
| 1 | **Authentication & Session Handling** | Redis-backed `loginRateLimiter` (5/min), `authRateLimiter` (10/min), `refreshRateLimiter` (60/min); Argon2id; refresh token rotation & reuse family revocation (`auth.test.ts`). | Informational | Verified |
| 2 | **MFA & Recovery Codes** | AES-256-GCM envelope encryption (`mfaCrypto.ts`), TOTP replay protection, hashed single-use recovery codes (`mfa.test.ts`, `mfa-database-security.test.ts`). | Informational | Verified |
| 3 | **Role-Based Access Control** | `authenticate` + `requireRole` enforced on every protected route; `/api/v1/admin/*` rejects `STUDENT`/`INSTRUCTOR` with `403` (`admin-and-audit.test.ts`, `https://localhost`). | Informational | Verified |
| 4 | **Unauthorized API Access** | Unauthenticated requests receive `401 UNAUTHORIZED` (`health.test.ts`, `auth.test.ts`). | Informational | Verified |
| 5 | **Student-to-Student Isolation** | Attempt ownership, answer saving, and published results verify `student_id === actor.id` (`student-exam-attempt.test.ts`, `grading-and-results.test.ts`). | Informational | Verified |
| 6 | **Instructor Ownership Restrictions** | Exams, questions, grading, integrity investigation, and recording playback verify `exam.instructor_id === actor.id` (`instructor-exam-management.test.ts`, `media-recording-lifecycle.test.ts`). | Informational | Verified |
| 7 | **Privileged Account Management** | Self-suspension (`400 CANNOT_SUSPEND_SELF`), self-demotion (`400 CANNOT_DEMOTE_SELF`), last-admin guard, and `token_version` invalidation (`admin-and-audit.test.ts`). | Informational | Verified |
| 8 | **CSRF, CORS & Origin Validation** | `verifyCookieOrigin` blocks `'null'` and untrusted `Origin`/`Referer` on `/refresh` & `/logout`; CORS rejects untrusted origins with `403 CORS_FORBIDDEN` (`csrf.middleware.ts`, `app.ts`). | Informational | Verified |
| 9 | **Input Validation & SQL Injection** | Strict Zod schemas on all inputs; 100% parameterized `pg` queries (`$1, $2...`). | Informational | Verified |
| 10 | **JWT & Refresh-Token Security** | Canonical 256-bit `base64url` secret validation (`jwtKeyValidator.ts`), `HttpOnly; Secure; SameSite=Strict` prod cookies (`auth.controller.ts`). | Informational | Verified |
| 11 | **Password Storage & Lifecycle** | Argon2id (`memoryCost: 65536, timeCost: 3, parallelism: 4`); `password_hash` and MFA secrets stripped from all responses. | Informational | Verified |
| 12 | **Exam Disclosure & Submission Integrity** | Correct-answer flags & private rubrics redacted from student endpoints; post-deadline answers rejected (`student-exam-attempt.test.ts`, `grading-and-results.test.ts`). | Informational | Verified |
| 13 | **Grading Manipulation & History** | Client cannot supply scores; post-publication overrides append immutable rows to `attempt_grade_history` (`grading-and-results.test.ts`). | Informational | Verified |
| 14 | **Telemetry Spoofing & Replay** | Idempotent `(attempt_id, client_event_id)` deduplication; zero clipboard text stored (`telemetry-and-risk.test.ts`). | Informational | Verified |
| 15 | **Risk Calculation Manipulation** | Server-side interval union merging & category caps (`[0, 70]`); decoupled camera score; non-punitive disclaimer (`risk-integrity.test.ts`). | Informational | Verified |
| 16 | **Media Access Authorization** | Student access denied (`403`); unassigned instructor denied & audited; HMAC-signed ephemeral tokens via `MEDIA_PLAYBACK_SIGNING_SECRET`; `DOWNLOAD` requires explicit grant (`media-recording-lifecycle.test.ts`). | Informational | Verified |
| 17 | **Audit-Log Immutability** | 8 PostgreSQL triggers block `UPDATE`/`DELETE`; `safe_exam_app` lacks `UPDATE`/`DELETE`/`TRUNCATE` grants (`audit-integrity.test.ts`, `admin-and-audit.test.ts`). | Informational | Verified |
| 18 | **Production Env & Secret Handling** | `env.ts` rejects weak/dev secrets and dev DB passwords in `NODE_ENV=production` (`EXIT_CODE=1` verified on `safe-exam-prod-backend:latest`). | Informational | Verified |

---

## 3. Recording Retention & Media Storage Verification

- **Retention Verification (`media-recording-lifecycle.test.ts`):**
  - Active `legal_hold = true` strictly blocks deletion (`409 LEGAL_HOLD_ACTIVE`).
  - Once released, `POST /api/v1/admin/recordings/:id/purge` unlinks files from `VAULT_ROOT`, sets `recording_status = 'DELETED'`, `is_playable = FALSE`, `chunk_count = 0`, deletes `recording_chunks`, preserves `composite_sha256`, and writes immutable entries to `recording_cleanup_audits` and `audit_logs`.
  - **Idempotent Retry Verified:** Re-invoking `/purge` on an already `DELETED` recording returns `200 OK` without duplicating `recording_cleanup_audits` rows.
  - **Operational Invocation Requirement:** Automated periodic retention scheduling is **not** wired into `server.ts`; when recording is enabled in the future, administrators execute purges via `POST /api/v1/admin/recordings/:id/purge` (or schedule an external institutional cron calling that endpoint).
- **Local Media Storage vs. S3-Compatible Storage:**
  - Single-server institutional deployment uses `STORAGE_VAULT_PATH=/var/lib/safeexam/storage/vault` and `STORAGE_TEMP_PATH=/var/lib/safeexam/storage/staging` (`drwx------` `0700`, owned by non-root `safeexam:1001`) on persistent volume `safe_exam_prod_media_vault`.
  - External S3 object storage is **not necessary** for single-node university deployment, though S3 SSE-KMS migration is documented in `OPERATIONS_AND_MONITORING.md` if horizontal multi-node scaling is later required.

---

## 4. Backup, Recovery & Infrastructure Evidence

- **Backup & Disposable Restore Drill:** Executed `pg_dump -Fc` on `safe_exam_prod_postgres`, restored into disposable database `safe_exam_restore_test`, verified exact row counts (`users: 16`, `exams: 4`, `attempts: 3`, `audit_logs: 24`), and dropped `safe_exam_restore_test` without touching `safe_exam_db` (dev or prod).
- **Infrastructure Controls:** Verified `safeexam-prod-validation` internal Docker network (`safe_exam_internal`), zero exposed DB/Redis host ports, non-root `safeexam` execution, persistent named volumes, health checks, and `https://localhost` TLS termination + HTTP->HTTPS `301` redirect.

---

## 5. Dependency Audit Findings (`npm audit`)

- **`npm audit --omit=dev` (Production Runtime Dependencies):** **3 vulnerabilities** (`0` Critical, **`1` High**, **`2` Moderate**):
  - `zod < 4.6.6` (**High**, `GHSA-mrhx-c7xc-m3w5`: memory exhaustion on oversized constrained collections) — requires breaking upgrade to `zod@4.x`; mitigated by `express.json({ limit: '10mb' })` and explicit Zod `.max()` bounds.
  - `react-router 6.0.0 - 7.17.0` (**Moderate**, `GHSA-wrjc-x8rr-h8h6` open redirect via backslash & `GHSA-337j-9hxr-rhxg` SSR hydration) — requires breaking upgrade to `react-router-dom@7.x`; SSR is not used in SafeExam's static SPA.
- **`npm audit` (Including Dev/Test Dependencies):** **16 vulnerabilities** (`12` Moderate, `2` High, `2` Critical in `tinypool <= 2.1.1` via `vitest` — dev/test-only, not included in production Docker images).

---

## 6. Final Full Workflow Regression & Quality Gate Results

### 6.1 Live Production Stack Regression (`https://localhost`, `prod-rehearsal-smoke.mjs`)
- **Exit Code:** `0` (`ALL PRODUCTION REHEARSAL SMOKE TESTS PASSED!`)
- **Verified Flows:**
  - **Administrator:** Login -> Dashboard -> User search -> User details -> Account suspension & reactivation -> Role promotion -> Audit explorer & `VERIFIED INTACT` verification -> Recording Governance (`DISABLED_PENDING_DPO_APPROVAL`).
  - **Instructor:** Login -> Unauthorized `/admin/dashboard` rejected -> Exam creation -> Question authoring -> Assignment -> Publication -> Grading view -> Result publication -> Integrity investigation view.
  - **Student:** Login -> Unauthorized `/admin/users` rejected -> Exam instructions (DPO notice visible) -> Attempt creation -> Autosave -> **Browser reload recovery** -> Submission -> Published results breakdown.
  - **Recording Privacy Gate:** Camera/microphone permissions never requested; `POST /api/v1/recordings/sessions` rejected with `403 RECORDING_PRIVACY_GATE_LOCKED`.

### 6.2 Monorepo Quality Gates (Executed After Final Edit, Zero Exclusions)

| Command | Exit Code | Result |
| :--- | :--- | :--- |
| `npm run format:check` | `0` | All matched files pass Prettier formatting |
| `npm run lint` | `0` | `0` errors, `0` warnings (`@safe-exam/backend` & `@safe-exam/frontend`) |
| `npm run typecheck` | `0` | `0` errors (`shared`, `backend`, `frontend`) |
| `npm run build` | `0` | `tsc -b` + Vite production bundle built cleanly |
| `npm test` (Backend) | `0` | **25/25 files passed, 364/364 tests passed** (including Playwright E2E) |
| `npm test` (Frontend) | `0` | **15/15 files passed, 108/108 tests passed** |
| **Total Automated Tests** | `0` | **40/40 test files, 472/472 tests passed** |

---

## 7. Defects Fixed During Acceptance & Rehearsal

- **During This Acceptance Pass:** **0 Critical/High code defects** were discovered in application logic or security controls. Added an explicit idempotent retry test for `POST /api/v1/admin/recordings/:id/purge` in `apps/backend/tests/media-recording-lifecycle.test.ts`.
- **Resolved During Local Production Rehearsal:**
  1. `infrastructure/docker/docker-compose.prod.yml`: Added `REDISCLI_AUTH` to `redis.environment` so the Redis healthcheck authenticates cleanly.
  2. `apps/backend/src/scripts/provision-admin.ts`: Added explicit `$1::uuid` cast in `audit_logs` insert to resolve PostgreSQL parameter type deduction error.
  3. `docs/deployment/PRODUCTION_DEPLOYMENT_GUIDE.md` & `DATABASE_BACKUP_AND_RECOVERY.md`: Documented `ALTER ROLE safe_exam_app` password alignment after migration `008` and separated `DROP DATABASE` / `CREATE DATABASE` into distinct `psql -c` flags.

---

## 8. Remaining University-Specific Decisions & Limitations

1. **Institutional Recording Privacy Gate (5 DPO/Senate Decisions Pending):** GDPR Art. 6 lawful basis, ambient domestic audio necessity ruling, GDPR Art. 35 DPIA sign-off, statutory retention window ratification, and third-party household privacy guidance.
2. **External Infrastructure Tasks:** Institutional domain & CA-signed TLS certificate installation, host disk encryption (LUKS/KMS), off-host GPG backup cron scheduling, and institutional UAT sign-off.
3. **Future Maintenance Items:** Breaking-version upgrades for `zod@4.x` / `react-router-dom@7.x`, optional SMTP password-reset integration (`FR-AUTH-005`), automated retention-purge scheduler if recording is later enabled, and independent third-party penetration testing prior to public internet exposure.

---

## 9. Frontend Route & Component Inventory (UI Redesign Handoff)

Inspected `apps/frontend/src/routes/index.tsx`, `layouts/`, `components/`, `pages/`, and `styles/main.css` without modifying any UI files. All routes below are in scope for the upcoming `antislop` UI/UX transformation:

### 9.1 Shared Layouts, Styles & Reusable Components
- **Stylesheet:** `apps/frontend/src/styles/main.css`
- **Layouts:** `PublicLayout.tsx`, `AppLayout.tsx` (authenticated top bar, role-grouped sidebar, mobile navigation), *(legacy unused `RootLayout.tsx`)*
- **Route Guards:** `ProtectedRoute.tsx`, `RoleRoute.tsx`, `PublicOnlyRoute.tsx`
- **Reusable Components:** `ErrorBoundary.tsx`, `Header.tsx`, `Footer.tsx`, `components/common/Alert.tsx`, `Badge.tsx`, `Button.tsx`, `Card.tsx`, `Input.tsx`, `LoadingSpinner.tsx`

### 9.2 Route & Page Inventory (35 Active Routes)
- **Public, Auth & Error Routes (`PublicLayout`):**
  - `/` (`LandingPage.tsx`), `/health` (`HealthPage.tsx`), `/unauthorized` (`UnauthorizedPage.tsx`), `/unavailable` (`UnavailablePage.tsx`), `*` (`errors/NotFoundPage.tsx`)
  - `/login` (`LoginPage.tsx`), `/register` (`RegisterPage.tsx`), `/mfa/verify` (`MfaVerifyPage.tsx`)
- **Authenticated Workspace & MFA (`AppLayout`):**
  - `/app` (`DashboardPage.tsx`), `/mfa/enroll` (`MfaEnrollPage.tsx`)
- **Student Portal & Examination Experience (`Role.STUDENT`):**
  - `/student/dashboard` (`StudentDashboardPage.tsx`)
  - `/student/exams/:examId/instructions` (`ExamInstructionsPage.tsx`)
  - `/student/exams/:examId/attempt/:attemptId` (`ExamTakingPage.tsx`)
  - `/student/exams/:examId/attempt/:attemptId/completion` (`ExamCompletionPage.tsx`)
  - `/student/results` (`StudentResultsPage.tsx`), `/student/results/:attemptId` (`StudentResultDetailPage.tsx`)
- **Instructor Examination, Grading & Integrity (`Role.INSTRUCTOR` | `Role.ADMINISTRATOR`):**
  - `/instructor/dashboard` (`InstructorDashboardPage.tsx`)
  - `/instructor/exams` (`ExamListPage.tsx`), `/instructor/exams/new` (`ExamEditorPage.tsx`), `/instructor/exams/:id` (`ExamDetailsPage.tsx`), `/instructor/exams/:id/edit` (`ExamEditorPage.tsx`), `/instructor/exams/:id/questions` (`QuestionEditorPage.tsx`), `/instructor/exams/:id/assignments` (`StudentAssignmentPage.tsx`), `/instructor/exams/:id/preview` (`ExamPreviewPage.tsx`)
  - `/instructor/grading` (`GradingDashboardPage.tsx`), `/instructor/grading/exams/:examId` (`ExamGradebookPage.tsx`), `/instructor/grading/attempts/:attemptId` (`AttemptGradingPage.tsx`)
  - `/instructor/integrity` (`IntegrityOverviewPage.tsx`), `/instructor/exams/:examId/integrity` (`ExamIntegrityPage.tsx`), `/instructor/attempts/:attemptId/investigation` (`AttemptInvestigationPage.tsx`)
- **Administrator Console (`Role.ADMINISTRATOR`):**
  - `/admin/dashboard` (`AdminDashboardPage.tsx`)
  - `/admin/users` (`AdminUsersPage.tsx`), `/admin/users/:userId` (`AdminUserDetailPage.tsx`)
  - `/admin/audit-logs` (`AdminAuditLogsPage.tsx`), `/admin/audit-logs/:auditId` (`AdminAuditDetailPage.tsx`)
  - `/admin/recordings` (`AdminRecordingsPage.tsx`)

*(Note: `pages/HomePage.tsx` and `pages/NotFoundPage.tsx` are unused legacy scaffolding files not mounted by `routes/index.tsx` and can be cleaned up or ignored during redesign.)*

---

## 10. Explicit Approval Gate for Beginning UI Transformation

**Status: APPROVED TO PROCEED TO UI/UX REDESIGN (Subject to User Direction)**

- Functional completion, security controls, database immutability, recording privacy-gate lock (`DISABLED_PENDING_DPO_APPROVAL`), and all `40/40` test files (`472/472` tests) + live `https://localhost` regression are verified green.
- The codebase is ready to begin the full visual and UX transformation using the installed **`antislop`** skill suite (`antislop`, `antislop-ui`, `antislop-human`, `antislop-layoutmobile`, `antislop-copywriting`) starting with `DESIGN.md` direction and an `antislop` audit/redesign plan without altering backend APIs or security boundaries.
