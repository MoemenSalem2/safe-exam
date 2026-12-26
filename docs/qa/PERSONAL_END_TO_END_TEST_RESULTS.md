# SafeExam — Personal End-to-End Test Results

**Execution Date:** 2026-11-30  
**Environment:** Isolated local staging (`safe-exam-uat-staging` at `https://localhost:8443`) + Monorepo CI Gates  
**Browser:** Headless Google Chrome via `playwright-core`  
**Overall Live E2E Outcome:** `42/42` checks passed (`32/32` Part 1 + `10/10` Part 2, plus `56/56` viewport-route UI checks), `0` uncaught JS exceptions, `0` HTTP `>= 500` responses, `0` browser `getUserMedia` calls.

---

## 1. Automated Monorepo Regression, Build & Security Gates (Post-Fix Run)

| Check | Command | Observed Result |
| --- | --- | --- |
| Code Formatting | `npm run format` / `npm run format:check` | Passed (`0` unformatted files) |
| ESLint | `npm run lint` | Passed (`0` errors, shared + backend + frontend) |
| TypeScript Typecheck | `npm run typecheck` | Passed (`@safe-exam/shared`, `@safe-exam/backend`, `@safe-exam/frontend`) |
| Production Build | `npm run build` | Passed (`tsc -b` + Vite client build: `223` modules transformed in `1.56s`) |
| Backend Test Suite | `npm test` (`@safe-exam/backend`) | `27` test files, `370` tests passed (`0` failed, `0` skipped) |
| Frontend Test Suite | `npm test` (`@safe-exam/frontend`) | `16` test files, `117` tests passed (`0` failed, `0` skipped) |
| **Total Automated Tests** | `npm test` (workspace total) | **`43` test files, `487` tests passed** |
| Dependency Audit | `npm audit` | `found 0 vulnerabilities` |
| Production Audit | `npm audit --omit=dev` | `found 0 vulnerabilities` |

---

## 2. Live End-to-End Validation Results (`https://localhost:8443` After Defect Fixes & Container Rebuild)

### Part 1 — Setup, Authentication, MFA, RBAC, Admin, Instructor & Student Delivery (`32/32` Passed)

| ID | Category | Scenario & Observed Evidence | Result |
| --- | --- | --- | --- |
| `PRE-01` | Setup | Aligned `@staging.safeexam.test` account passwords in `safe_exam_uat_db` using container Argon2id hash (`9` rows updated) without plaintext logging | PASS |
| `PRE-02` | Privacy | Confirmed `recording_privacy_policies.privacy_gate_approved = f` in `safe_exam_uat_db` | PASS |
| `A-01` | Auth | Administrator UI login (`uat-admin1@staging.safeexam.test`) via `/app` workspace -> `/admin/dashboard` (`200`) | PASS |
| `A-02` | Auth | Instructor UI login (`uat-inst1@staging.safeexam.test`) via `/app` workspace -> `/instructor/dashboard` (`200`) | PASS |
| `A-03` | Auth | Invalid credentials rejected cleanly with HTTP `401` and visible error alert on `/login` | PASS |
| `A-04` | RBAC | Unauthenticated (`401`), malformed JWT (`401`), and Instructor calling `/api/v1/admin/users` (`403`) rejected | PASS |
| `A-05` | RBAC | Instructor navigating directly to `/admin/dashboard` redirected to `/unauthorized` | PASS |
| `A-06` | MFA | Student (`uat-stu5`) MFA enrollment + TOTP confirmation returned `200` and issued `8` recovery codes | PASS |
| `A-07` | MFA | Login challenge (`mfa_required: true`) verified in Chrome UI via `/mfa/verify` (`200`) | PASS |
| `A-08` | Session | `__Secure-RefreshToken` cookie present, `/auth/refresh` rotated (`200`), `/auth/logout` returned `204`, post-logout refresh rejected (`403`) | PASS |
| `A-09` | MFA | Recovery code login completed MFA challenge (`200`) and MFA disabled cleanly (`200`) | PASS |
| `A-10` | Session | Deactivating `uat-stu3` (`is_active: false`) immediately invalidated active JWT (`401`) | PASS |
| `B-01` | Admin | Admin Dashboard UI & `GET /api/v1/admin/dashboard` loaded cleanly (`200`) | PASS |
| `B-02` | Admin | Admin Users UI & listing rendered synthetic staging accounts (`8` accounts returned on page 1) | PASS |
| `B-03` | Admin | Admin user detail view loaded; suspend (`200`), role elevation/restoration with reason (`200`), and reactivation (`200`) succeeded | PASS |
| `B-04` | Admin | Audit Logs UI loaded and `POST /api/v1/admin/audit-integrity/verify` reported `is_intact: true` (`173` audit logs, all `8` protection triggers enabled, `0` anomalies) | PASS |
| `B-05` | Admin | `/admin/recordings` loaded `200` cleanly after NGINX fix; status `DISABLED_PENDING_DPO_APPROVAL`; unapproved gate activation blocked (`403 INSTITUTIONAL_AUTHORIZATION_REQUIRED`) | PASS |
| `C-01` | Instructor | Created `E2E-RC-01 Personal Validation Exam` (`201`, non-camera, `require_fullscreen: true`) | PASS |
| `C-02` | Instructor | Created `SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, and `WRITTEN_RESPONSE` questions (`201` × 4) and verified Question Editor UI | PASS |
| `C-03` | Instructor | Assigned students (`200`) and verified Assignments + Preview UIs | PASS |
| `C-04` | Instructor | Published `E2E-RC-01` (`200`) and verified structural edit lock (`409` on post-publish question add) | PASS |
| `C-05` | Grading | Reviewed auto-graded objective scores (`20/20`), finalized written grade (`8/10`), and published results (`200` × 3) | PASS |
| `D-01` | Student | `uat-stu1` saw `E2E-RC-01` on dashboard and instructions UI with `0` `getUserMedia` calls | PASS |
| `D-02` | Student | Started attempt (`201`); verified `is_correct` and `explanation` completely absent from student attempt payload | PASS |
| `D-03` | Student | Answered all 4 question types in Chrome UI; server autosave persisted all answers (`v1`) | PASS |
| `D-04` | Student | Mid-attempt `page.reload()` preserved authenticated session, server timer (`1794s` pre-reload), and Q4 written answer (`110` chars) | PASS |
| `D-05` | Student | Simulated Chrome `offline=true` edit on Q4 -> `offline=false` reconnect recovered autosave automatically (`v2`) | PASS |
| `D-06` | Student | Stale `expected_version: 0` rejected cleanly with HTTP `409` optimistic concurrency conflict | PASS |
| `D-07` | Student | Submitted exam via UI confirmation modal (`Confirm & Submit`) and verified completion receipt route | PASS |
| `D-08` | Student | Pre-publication `GET /api/v1/student/results/:attemptId` blocked (`403`) | PASS |
| `D-09` | Student | Post-publication Student Results UI displayed `28/30` (`93.33%`), grader feedback, and solution review | PASS |
| `PRIV-01` | Privacy | Non-camera attempt made `0` `getUserMedia` calls; Student recording start denied (`403 RECORDING_PRIVACY_GATE_LOCKED`); Instructor playback denied (`403 RECORDING_ACCESS_PROHIBITED`) | PASS |

---

### Part 2 — Integrity, Technical Incident Recovery, DB Invariants & 4-Viewport Compatibility (`10/10` Passed)

| ID | Category | Scenario & Observed Evidence | Result |
| --- | --- | --- | --- |
| `F-01` | Incident Guard | `POST /pause-technical` on non-camera exam `E2E-RC-01` denied cleanly (`400 CAMERA_NOT_REQUIRED`) | PASS |
| `E-01` | Integrity | `TAB_HIDDEN`, `WINDOW_BLUR`, `FULLSCREEN_EXIT` accepted (`202`, `accepted: 3`); duplicate `client_event_id` deduplicated (`202`, `deduplicated: 1`); heartbeat returned `200` | PASS |
| `E-02` | Integrity | Risk score calculated (`3.3`, `LOW`, `2` factors), Investigation UI rendered events/disclaimer, and human review logged (`201`, disposition `CLEARED`) with `0` automatic penalty | PASS |
| `F-02` | Incident Pause | On `E2E-RC-TECH-01` (`require_recording: true`, `privacy_gate_approved: false`), eligible API pause froze `remaining_seconds_at_pause` at `1199s` across a `3s` wait, preserved answers, and made `0` `getUserMedia` calls in Chrome | PASS |
| `F-03` | Incident Recovery | Instructor executed `EXTEND_BOUNDED_TIME` (`+5m`); student resumed cleanly (`IN_PROGRESS`, `remaining_seconds: 1498`); behavioral risk penalty remained `0` | PASS |
| `F-04` | Incident Budget | Cumulative `900s` pause cap enforced cleanly with HTTP `409 TECHNICAL_PAUSE_LIMIT_EXCEEDED` | PASS |
| `F-05` | Incident Timeout | Expiring `technical_recovery_deadline_at` triggered `AttemptAutoSubmitWorker` -> `AUTO_SUBMITTED` attempt & `EXPIRED` incident | PASS |
| `G-01` | Database & API | `0` duplicate active attempts, `0` out-of-range pause totals, `0` `exam_recordings` rows, audit hash chain `is_intact: true`, and `GET /api/v1/exams/not-a-uuid` returned `400` | PASS |
| `H-01` | UI States | Empty `/login` form validation alerts, keyboard `Tab` focus movement, and `404` `NotFoundPage` rendered cleanly | PASS |
| `H-02` | Viewports | `14` public & role routes checked across `1920x1080`, `1366x768`, `768x1024`, and `390x844` (`56` combinations): `0` horizontal overflows, `0` blank screens, `0` `pageerror`, `0` HTTP `>= 500`, `0` `getUserMedia` calls | PASS |

---

## 3. Environment & Baseline Preservation Verification

| Database / Stack | Pre-Validation Counts (`users / exams / exam_attempts`) | Post-Validation Counts (`users / exams / exam_attempts`) |
| --- | --- | --- |
| Local Development (`safe_exam_postgres` / `safe_exam_db`) | `2 / 4 / 2` | `2 / 4 / 2` (untouched) |
| Production Rehearsal (`safe_exam_prod_postgres` / `safe_exam_db`) | `54 / 16 / 9` | `54 / 16 / 9` (untouched) |
| Isolated UAT (`safe_exam_uat_postgres` / `safe_exam_uat_db`) | `8` staging accounts, `6` Phase 7.1 smoke exams, `privacy_gate_approved = f` | Staging validation datasets scoped to `safe_exam_uat_db` only; `privacy_gate_approved = f` preserved |
