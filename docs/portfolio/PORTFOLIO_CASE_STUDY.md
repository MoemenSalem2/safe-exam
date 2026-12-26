# SafeExam — Engineering Case Study

**Project Type:** Personal Full-Stack Software Engineering Project  
**Primary Stack:** TypeScript, React 18, Vite, Express, Zod, PostgreSQL 16, Redis 7, Docker  
**Latest Functional Verification:** `2026-12-20` (Git revision `a98daea` plus preserved local working-tree changes)

---

## 1. Project Motivation

Online examination tools often break down at the exact edges that matter most to students and instructors: lost answers during brief network drops, client-modifiable countdown timers, accidental publication of partially graded exams, and opaque permissions around monitoring data.

SafeExam was built to explore how to design a browser-based examination platform around **server-authoritative state**, **clear module boundaries**, **explicit role separation**, and **privacy-by-default constraints**—while staying simple enough to run and verify reproducibly on a single local machine.

---

## 2. Engineering Scope

The platform covers the complete examination lifecycle across three roles (`STUDENT`, `INSTRUCTOR`, `ADMINISTRATOR`):

- **Identity & Access Control:** Argon2id password hashing, JWT access tokens, HTTP-only hashed refresh tokens, TOTP MFA enrollment, and route/API RBAC checks.
- **Exam Authoring & Assignment:** Draft creation/editing, time windows, attempt limits, four question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE` with rubric and max answer length), student assignment, preview, and modal-gated publication.
- **Student Delivery & Recovery:** Instruction acknowledgement, server-computed `expires_at` deadlines, debounced autosave with optimistic revision checking, browser refresh restoration, temporary offline/reconnect syncing, and deadline expiry auto-submission.
- **Grading & Publication:** Instant objective scoring, manual written-response drafting and finalization, gradebook publication gating, student result breakdown with optional solution review, and immutable post-publication grade history.
- **Administration & Governance:** User status lifecycle (suspend/reactivate) and role updates via confirmation modals, append-only PostgreSQL audit logs with integrity verification, behavioral focus/tab telemetry, and a locked recording/camera privacy gate (`privacy_gate_approved = false`).

---

## 3. Architecture Choices

SafeExam uses a **modular monolith** in an npm workspaces monorepo (`packages/shared`, `apps/backend`, `apps/frontend`) rather than distributed microservices:

- **Shared Contracts (`packages/shared`):** Zod schemas, role/status enums, and scoring constants are imported by both React and Express, preventing API contract drift across forms, controllers, and integration tests.
- **Internal Domain Modules (`apps/backend/src/modules/`):** Business logic is isolated into `auth`, `exam`, `attempt`, `grading`, `telemetry`, `risk`, `media`, and `security`, keeping HTTP routing, validation, service logic, and database queries cleanly separated.
- **PostgreSQL 16 as Source of Truth:** 15 ordered SQL migrations (`001`–`015`) define 26 public tables (`25` domain tables plus `_migrations`), foreign keys, check constraints, and least-privilege roles (`safe_exam_app` for runtime queries, `safe_exam_backup` read-only for dumps, `safe_exam_dev` for migrations). Audit and grade-history tables enforce append-only immutability via PostgreSQL triggers and revoked DML grants.
- **Redis 7 for Ephemeral State:** Used for distributed rate limiting, token invalidation/session coordination, and lightweight ephemeral checks without moving authoritative exam records out of PostgreSQL.
- **Co-Located Background Worker:** `AttemptAutoSubmitWorker` runs inside the backend lifecycle (`server.ts`) with graceful shutdown draining. It polls PostgreSQL using `FOR UPDATE SKIP LOCKED` and per-attempt savepoints so sweeps are concurrency-safe and one failing attempt cannot stall the batch.
- **Privacy-Gated Media Design:** Rather than requesting webcam/microphone permissions unconditionally, recording and on-device diagnostic pathways check a durable database singleton (`recording_privacy_policies` row `SYSTEM_DEFAULT`) and fail closed when locked.

---

## 4. Important Functional Challenges

### Windows Local Environment & Reproducible Startup
During baseline verification on Windows, Docker Compose failed binding `127.0.0.1:5432` (`EACCES`) because Hyper-V/WinNAT dynamically reserved TCP ports covering `5334–5733`. Two backend database tests also hardcoded `:5432` instead of reading `env.POSTGRES_PORT`. Parameterizing `infrastructure/docker/docker-compose.yml` (`POSTGRES_PORT:-5432`, `REDIS_PORT:-6379`) and updating those test helpers restored clean startup without altering existing volumes.

### Concluded Attempt Polling on Expiry (`HTTP 409`)
Live browser testing against a short deadline uncovered a real lifecycle bug: when `AttemptAutoSubmitWorker` transitioned an open attempt to `AUTO_SUBMITTED`, `useAttemptTelemetry.ts` swallowed HTTP `409` responses on `/attempts/:id/heartbeat` and `/events`. An open browser tab kept polling every 15 seconds instead of exiting the exam workspace.

The fix added an `onAttemptUnavailable` callback in `useAttemptTelemetry` that cancels timers and pending flushes on `[403, 404, 409]`, paired with `handleAttemptUnavailable` in `ExamTakingPage` (shared with non-version `409` autosave errors) to refresh attempt state via `api.getAttempt(attemptId)` and redirect concluded attempts to `/completion`. A dedicated frontend regression test (`studentExam.test.tsx`) now locks down this transition.

---

## 5. Autosave and Recovery Design

Student answer resilience relies on three coordinated layers:

1. **Server-Authoritative Timing:** Attempt expiry (`expires_at`) is computed and enforced on the server, eliminating reliance on browser clocks.
2. **Optimistic Answer Revision Control:** Migration `012_attempt_answers_revision_control.sql` introduced a `version` column on `attempt_answers`. Retried or delayed requests from an unstable connection cannot silently overwrite newer saved revisions.
3. **Refresh & Disconnect Recovery:** Dirty local edits are debounced and persisted to PostgreSQL; refreshing the browser rehydrates saved answers from the backend, and reconnecting after a brief offline period flushes pending edits before manual submission.

---

## 6. Grading and Result Publication Workflow

Grading separates objective speed from human review:

- Objective questions (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`) are scored automatically upon submission or deadline auto-submission.
- `WRITTEN_RESPONSE` questions transition attempts to `PENDING_MANUAL`, exposing the student's text response alongside the instructor's rubric, draft saving, and finalization actions.
- The gradebook blocks `Publish Results` while any submitted or auto-submitted attempt still requires manual grading—preventing partial publication surprises.
- Once published, student results show score totals, percentages, objective vs. manual splits, grader feedback, and optional solution keys. Post-publication edits record immutable rows in `attempt_grade_history`.

---

## 7. Testing and Verification Approach

SafeExam distinguishes **current observed verification (`2026-12-20`)** from earlier historical phase reports:

- **Current Automated Baseline (`2026-12-20`):**
  - `npm run format:check`, `npm run lint`, `npm run typecheck`, and `npm run build` (`223` Vite modules): all exited `0`.
  - Backend Vitest (`@safe-exam/backend`): **27 files, 370 tests passed** (`0` failed, `0` skipped).
  - Frontend Vitest (`@safe-exam/frontend`): **16 files, 119 tests passed** (`0` failed, `0` skipped — includes the `.data-table .badge` single-line CSS regression test added during final visual polish).
  - Combined total: **43 test files, 489 tests passed**.
- **Current Live Browser Checks (`2026-12-20`):**
  - Headless Chrome (`playwright-core`) against isolated local staging (`https://localhost:8443`): **12/12** end-to-end lifecycle checks passed (`0` page errors, `0` HTTP `>=500`, `0` `getUserMedia` calls).
  - Usability spot-checks: **9/9** keyboard/validation/error checks passed, with `0` horizontal overflows across `36` viewport-route checks (`1920x1080`, `768x1024`, `390x844`).
- **Current Reproducibility & Recovery Drill (`2026-12-20`):**
  - Fresh `postgres:16.16-alpine` + `redis:7-alpine`: `15` migrations (`26` tables), idempotent `npm run seed:demo`, live backend startup checks.
  - Encrypted stream backup/restore via `safeexam-backup-runner:restic-0.20.0-pg16.16` (`restic 0.20.0`, `pg_dump`/`pg_restore 16.16`) into disposable DB `safe_exam_recovery_rehearsal_2026`: schema, synthetic fixture counts, `privacy_gate_approved = f`, and least-privilege denials verified.
- **Historical Reports (Context Only):** Earlier QA and phase documents cited `485` and `487` automated tests, along with local staging/governance checks; those figures are preserved for traceability and superseded by the `2026-12-20` `489`-test baseline above.

---

## 8. Lessons Learned

1. **Test real expiry boundaries in a browser:** Unit tests alone did not catch the open-tab `409` polling behavior after backend auto-submission; running an actual worker sweep while a browser stayed open exposed it immediately.
2. **Treat database roles as part of recovery:** Logical `pg_dump -Fc --no-owner --no-acl` dumps do not include cluster roles or grants. Rehearsing `recover-roles-template.sql` and `restore-role-grants.sql` on a disposable database caught real operational requirements early.
3. **Respect host OS quirks in local tooling:** Parameterizing loopback ports (`POSTGRES_PORT`, `REDIS_PORT`) removed a subtle Windows Hyper-V startup failure without sacrificing loopback-only binding.
4. **Keep functional claims separate from security certification:** Functional test suites confirm behavior and regressions, but independent penetration testing, legal/privacy sign-off, and physical hardware validation require dedicated evaluations.

---

## 9. Current Completion Status

For personal core software completion and reproducible local portfolio demonstration ([SAFEEXAM_FINAL_RELEASE_DEFINITION.md](../roadmap/SAFEEXAM_FINAL_RELEASE_DEFINITION.md)):

- **Completed & Verified (`R01`–`R08`):** Core authoring/delivery/grading lifecycle, refresh and disconnect recovery, usability/viewport checks, single-line dashboard status badges, reproducible local startup, idempotent demo seeding (`npm run seed:demo`), disposable encrypted recovery drill, reconciled documentation, 12 portfolio screenshots ([SCREENSHOT_INDEX.md](SCREENSHOT_INDEX.md)), a polished 10-scene `3m 45s` `1280×720` walkthrough video ([safeexam-portfolio-demo-v2.webm](safeexam-portfolio-demo-v2.webm)), and the owner handover checklist ([FINAL_PORTFOLIO_HANDOVER.md](FINAL_PORTFOLIO_HANDOVER.md)).
- **Deferred / Optional (`R09` & external infra):** Physical webcam/handheld-phone hardware evaluation remains outside default demonstrations with `privacy_gate_approved = false`. Public VPS hosting, remote S3 storage, institutional UAT, and independent penetration testing are outside the personal local release scope.
