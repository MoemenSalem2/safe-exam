# SafeExam — Personal End-to-End Validation Plan

**Project Context:** Personal Software Engineering Release Candidate Validation  
**Date:** 2026-11-30  
**Target Stack:** Isolated local UAT staging (`safe-exam-uat-staging` at `https://localhost:8443`)  
**Privacy Posture:** Camera/microphone capture disabled (`ALLOW_PRIVACY_GATE_ACTIVATION=false`, `privacy_gate_approved=false`, `0` browser `getUserMedia` calls)

> **Scope Clarification:** SafeExam is validated here as a personal software engineering project. This validation does not claim external university User Acceptance Testing (UAT), third-party penetration testing, external institutional authorization, or live off-site cloud backup execution.

---

## 1. Objectives

1. Verify complete full-stack behavior end-to-end across a real TLS-terminated reverse proxy (`nginx`), compiled frontend SPA, production-mode Node/Express backend, PostgreSQL 16 database, and Redis 7 cache.
2. Execute realistic user workflows in a real Chromium browser (Google Chrome driven via Playwright) across Desktop, Laptop, Tablet, and Mobile viewports.
3. Validate role isolation, authentication/MFA security controls, autosave concurrency and offline recovery, objective + manual grading workflows, behavioral telemetry/risk assessment without automated penalties, and bounded technical incident recovery.
4. Confirm strict camera/recording privacy boundaries and database integrity invariants.
5. Identify, reproduce, fix, and regression-test all genuine defects before assigning a release candidate readiness verdict.

---

## 2. Test Environment & Preservation Controls

| Component | Container / Location | Baseline & Safety Controls |
| --- | --- | --- |
| Reverse Proxy | `safe_exam_uat_proxy` (`https://localhost:8443`) | TLS 1.2/1.3 reverse proxy mounting `infrastructure/nginx/nginx.conf` |
| Backend API | `safe_exam_uat_backend` (`NODE_ENV=production`) | `ALLOW_PRIVACY_GATE_ACTIVATION=false` |
| Frontend SPA | `safe_exam_uat_frontend` | Static bundle built with frozen Antislop design system |
| Database | `safe_exam_uat_postgres` (`safe_exam_uat_db`) | 15 applied migrations (`_migrations`), 26 public tables |
| Cache / Rate Limit | `safe_exam_uat_redis` | Password-authenticated Redis 7 (`PONG` verified) |
| Development Stack | `safe_exam_postgres` (`safe_exam_db`) | Baseline preserved untouched (`2` users, `4` exams, `2` attempts) |
| Production Rehearsal Stack | `safe_exam_prod_postgres` (`safe_exam_db`) | Baseline preserved untouched (`54` users, `16` exams, `9` attempts) |

**Preservation Guarantees:**
- Zero `git reset`, `clean`, `stash`, `revert`, `commit`, or `tag` operations.
- Zero database drops, truncates, schema resets, or Docker volume deletions.
- All synthetic test data scoped strictly inside `safe_exam_uat_db` using `@staging.safeexam.test` accounts and `E2E-RC-*` examinations.
- Ephemeral credentials generated in-memory per run without plaintext logging.

---

## 3. Synthetic Test Accounts & Datasets

- **Administrator:** `uat-admin1@staging.safeexam.test`
- **Instructors:** `uat-inst1@staging.safeexam.test`, `uat-inst2@staging.safeexam.test`
- **Students:** `uat-stu1@staging.safeexam.test` through `uat-stu5@staging.safeexam.test`
- **Synthetic Exams Created During Validation:**
  - `E2E-RC-01 Personal Validation Exam`: `30` minutes, `max_attempts: 2`, `require_recording: false`, `require_fullscreen: true`, `allow_solution_review: true`, containing all 4 question types (`SINGLE_CHOICE` `5` pts, `MULTIPLE_CHOICE` `10` pts, `TRUE_FALSE` `5` pts, `WRITTEN_RESPONSE` `10` pts; total `30` pts).
  - `E2E-RC-TECH-01 Camera Recovery Validation`: `20` minutes, `max_attempts: 2`, `require_recording: true`, `require_face_detection: true`, `require_fullscreen: false`. Tested exclusively via authenticated API technical-incident triggers while `privacy_gate_approved=false` so browser contexts execute zero `getUserMedia` calls.

---

## 4. End-to-End Validation Coverage Matrix

| Section | Scenario IDs | Scope & Pass Criteria |
| --- | --- | --- |
| **Pre-flight & Privacy** | `PRE-01`, `PRE-02`, `PRIV-01` | `@staging.safeexam.test` accounts active; `privacy_gate_approved=false`; `0` browser `getUserMedia` requests; Student/Instructor denied `403` on recording session creation and video playback/download endpoints. |
| **A. Authentication, MFA & RBAC** | `A-01`–`A-10` | UI login via `/app` workspace for Admin, Instructor, Student; `401` invalid credential alert; `401`/`403` unauthenticated and cross-role API/UI blocks (`/unauthorized`); TOTP MFA enrollment, `/mfa/verify` login challenge, refresh rotation (`200`), `/auth/logout` session invalidation (`204` + post-logout `403`), recovery code challenge, clean MFA disable, immediate JWT rejection upon `is_active=false`. |
| **B. Administrator Governance** | `B-01`–`B-05` | Admin dashboard metrics; user directory and detail view; user suspend/restore + role assignment with mandatory reason; Audit Logs UI and `POST /api/v1/admin/audit-integrity/verify` (`is_intact: true`, append-only triggers/privileges verified); `/admin/recordings` policy status `DISABLED_PENDING_DPO_APPROVAL` and `403 INSTITUTIONAL_AUTHORIZATION_REQUIRED` blocking unapproved activation. |
| **C. Instructor Authoring & Grading** | `C-01`–`C-05` | Authoring `E2E-RC-01`; adding all 4 question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE`); assigning students; Question Editor + Assignments + Preview rendering; publication and `409` structural lock; objective auto-grading (`20/20`), written draft + finalize (`8/10`), and result publication (`allow_solution_review: true`). |
| **D. Student Examination Lifecycle** | `D-01`–`D-09` | Exam visibility on `/student/dashboard`; instructions page; starting attempt and verifying stripped answer keys/explanations; answering all 4 question types with server autosave; mid-attempt browser reload preserving answers and server timer; simulated offline interruption + reconnect autosave retry; `409` stale `expected_version` enforcement; modal manual submission -> receipt page; `403` pre-publication result block; post-publication score (`28/30`, `93.33%`), feedback, and solution review. |
| **E. Integrity & Telemetry** | `E-01`–`E-02` | `TAB_HIDDEN`, `WINDOW_BLUR`, `FULLSCREEN_EXIT` ingestion (`202`), server timestamps, `client_event_id` deduplication, heartbeat response, risk index calculation (`common_risk_score > 0`), `/instructor/attempts/:attemptId/investigation` UI rendering + disclaimer, and audited human review disposition (`CLEARED`). |
| **F. Technical Incident Recovery** | `F-01`–`F-05` | `400 CAMERA_NOT_REQUIRED` on non-camera exam; eligible pause freezing server remaining time and preserving saved answers; Instructor `EXTEND_BOUNDED_TIME` (+5 min) + student recovery resume (`riskScore: 0`); `409 TECHNICAL_PAUSE_LIMIT_EXCEEDED` at `900s` cap; expired `technical_recovery_deadline_at` triggering `AttemptAutoSubmitWorker` (`AUTO_SUBMITTED` + incident `EXPIRED`). |
| **G. Database & API Invariants** | `G-01` | Zero duplicate active attempts per `(student_id, exam_id)`; zero invalid pause totals (`< 0` or `> 900`); zero `exam_recordings` rows; cryptographic audit chain `is_intact: true`; malformed UUID path parameters rejected cleanly with `400 VALIDATION_ERROR`. |
| **H. Multi-Viewport Browser Health** | `H-01`–`H-02` | Form validation alerts, keyboard `Tab` navigation focus, `404` route page, and zero horizontal overflow (`scrollWidth <= innerWidth + 1`), zero blank pages, zero `pageerror` exceptions, zero `>= 500` HTTP responses across `14` public/role routes × `4` viewports (`1920x1080`, `1366x768`, `768x1024`, `390x844`). |
