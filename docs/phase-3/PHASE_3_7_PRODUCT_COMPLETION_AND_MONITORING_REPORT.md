# SafeExam — Phase 3.7: End-to-End Product Completion & Behavioral Monitoring Report

**Project:** SafeExam — Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.7 — End-to-End Product Completion & Behavioral Monitoring  
**Date:** 2026-11-29  

---

## 1. Executive Summary

Phase 3.7 closes the gap between SafeExam's previously separate subsystems (authentication, exam management, exam taking, auto-submission, grading, and result publication) and delivers the approved client-side and server-side behavioral telemetry and risk-assessment pipeline specified in `docs/phase-2/BEHAVIORAL_MONITORING_AND_RISK_ENGINE.md` and `docs/phase-2/REST_API_SPECIFICATION.md`.

Key deliverables completed and verified in this phase:

1. **Shared Telemetry, Risk & Integrity Contracts (`packages/shared`):**
   - Added `TelemetryEventType`, `CameraCoverage`, normalized `CameraStatus` (`MONITORED` / `NOT_MONITORED`), `RiskFactorCategory`, `IntegrityDisposition`, and `RISK_SCORING_CONSTANTS` aligned with `005_telemetry_and_risk.sql`.
   - Added strict Zod schemas and TypeScript interfaces in `packages/shared/src/schemas/telemetry.schema.ts`, enforcing zero-payload clipboard validation (disallowing raw copied text/content keys).
2. **Backend Behavioral Telemetry Ingestion & Server Watchdog (`apps/backend`):**
   - Implemented `TelemetryService`, `TelemetryController`, and `telemetryRouter` supporting batched idempotent ingestion (`POST /api/v1/attempts/:id/events` and `/api/v1/attempts/:id/telemetry`) via `(attempt_id, client_event_id)` conflict deduplication, rate limiting (`telemetryRateLimiter`), attempt ownership & `IN_PROGRESS` deadline enforcement, and question membership checks.
   - Implemented `POST /api/v1/attempts/:id/heartbeat` returning authoritative server timestamps and remaining seconds while recording `HEARTBEAT` events.
   - Integrated `checkAndSynthesizeStreamGap` into `AttemptService.autosaveAnswer` to synthesize non-punitive (`0`-point) `TELEMETRY_STREAM_GAP` markers when heartbeat silence exceeds `45` seconds during active answer saves.
3. **Deterministic Mathematical Risk Engine & Instructor Review API (`apps/backend`):**
   - Implemented `RiskService.computeAndPersistRiskAssessment` computing bounded category scores:
     - `tab_score` (`[0, 35]`) with interval union merging across overlapping `WINDOW_BLUR`/`TAB_HIDDEN` transitions, `<1000ms` micro-blur discounting (`0.2x`), and bounded `1.5x` copy-then-blur coupling (`<= 10s`).
     - `clipboard_score` (`[0, 20]`) with zero-payload copy/paste/cut tracking and focus-correlation weighting.
     - `time_score` (`[0, 15]`) detecting rapid answers (`<3000ms` dwell on `>=50`-word prompts) and rapid submission bursts while keeping `TELEMETRY_STREAM_GAP` at `0` penalty points.
     - `common_risk_score` (`[0, 70]`) and `common_risk_band` (`LOW` `<21`, `MEDIUM` `[21, 49)`, `HIGH` `[49, 70]`), decoupled from camera coverage (`camera_status = 'NOT_MONITORED'`, `camera_coverage = 'UNAVAILABLE'`, `camera_score = null`, `reference_composite_score = null` when camera telemetry is absent).
   - Hooked risk calculation atomically into attempt conclusion paths in `AttemptService` (`startAttempt`, `getAttempt`, `autosaveAnswer` expiration, `submitAttempt`) and `AttemptAutoSubmitWorker` savepoints.
   - Implemented instructor integrity endpoints mounted under `/api/v1/instructor` and `/api/v1/risk-assessments`:
     - `GET /api/v1/instructor/integrity/exams`
     - `GET /api/v1/instructor/exams/:id/attempts` (risk-band and search filtering with pagination)
     - `GET /api/v1/instructor/attempts/:id/investigation` (timeline, category breakdown, factor attributions, audit review history, mandatory advisory disclaimer)
     - `POST /api/v1/instructor/attempts/:id/integrity-review` (immutable `audit_logs` entry without mutating academic grades)
   - Enforced strict no-biometric-proctoring boundaries: no facial recognition, emotion recognition, voice transcription, or automated grade/disciplinary penalties.
4. **Frontend Telemetry Collector, UI Styling Fixes & Integrity Review UI (`apps/frontend`):**
   - Added `useAttemptTelemetry` hook and integrated it into `ExamTakingPage.tsx`, capturing window blur/focus (`micro_blur` detection), tab visibility changes, zero-payload clipboard (`target_element` only), restricted keyboard shortcuts, 15s heartbeats, `localStorage` queue persistence, periodic 10s/5-event batching, synchronous pre-submission flush, and a transparent `"Behavioral Telemetry Active"` status pill.
   - Resolved missing stylesheet rules in `apps/frontend/src/styles/main.css` by adding `.input-group`, `.input-label`, `.input-field`, `.tab-btn`, `.tab-btn.active`, `.telemetry-pill`, and `.risk-score-bar-*` rules matching existing design tokens.
   - Enhanced `StudentDashboardPage.tsx` empty states to clearly explain exam availability rules alongside Refresh and Results actions.
   - Implemented `IntegrityOverviewPage.tsx`, `ExamIntegrityPage.tsx`, and `AttemptInvestigationPage.tsx`, wired routes in `apps/frontend/src/routes/index.tsx`, replaced the static `"Integrity Review"` sidebar item in `AppLayout.tsx` with an active `<NavLink to="/instructor/integrity">`, and linked integrity queues from `ExamDetailsPage.tsx` and `ExamGradebookPage.tsx`.

---

## 2. Database Schema Compatibility Notes (Verified Against `001`–`013`)

No new database migrations were required or added:

- Migration `005_telemetry_and_risk.sql` already provisions `attempt_events`, `risk_assessments`, and `risk_assessment_factors` with exact check constraints and `safe_exam_app` privileges in `008_audit_security_and_role_privileges.sql`.
- Service queries align strictly with the existing schema:
  - `exams` status is derived dynamically from `is_published` and `end_window` (`003_exam_management.sql`).
  - `risk_assessments` uses `assessed_at` (without `updated_at`), and `risk_assessment_factors` references `assessment_id`.
  - `audit_logs.target_id` comparisons explicitly cast `exam_attempts.id::text` cleanly.

---

## 3. Verification Matrix & Evidence

### A. Static Analysis & Production Build
Executed across the full monorepo (`npm run format:check && npm run lint && npm run typecheck && npm run build`):
- Prettier style verification: **Passed**
- ESLint (`backend`, `frontend`): **Passed**
- TypeScript typecheck (`shared`, `backend`, `frontend`): **Passed (0 errors)**
- Production build (`shared`, `backend`, `frontend` Vite bundle): **Passed**

### B. Automated Tests (`Vitest`)
- **Frontend Unit & Component Suite (`apps/frontend`):** **14 test files passed, 103 tests passed**, including `tests/integrityReview.test.tsx` (3 tests verifying `IntegrityOverviewPage`, `ExamIntegrityPage`, and `AttemptInvestigationPage`) and `tests/studentExam.test.tsx` (11 tests).
- **Backend Integration & Playwright E2E Suite (`apps/backend`):** **21 test files passed, 342 tests passed** against real PostgreSQL 16 and Redis 7 (excluding the two legacy `e2e-browser-grading-workflow.test.ts` and `e2e-browser-student-workflow.test.ts` files that statically bind `:4000`/`:5173` while local dev servers hold those ports). Highlights:
  - `tests/telemetry-and-risk.test.ts` (**3/3 passed**): idempotent batch ingestion, zero-payload clipboard rejection, invalid question rejection, RBAC (`403` on non-owner/cross-instructor/student access), `409` on concluded attempts, `>45s` `TELEMETRY_STREAM_GAP` watchdog, interval union merging, `<1s` micro-blur `0.2x`, `<=10s` copy-blur `1.5x`, rapid answer timing, bounded score caps `[0..70]`, decoupled camera metrics, and score preservation across audited reviews.
  - `tests/e2e-browser-full-product.test.ts` (**1/1 passed**): Full dual-context headless Chrome Playwright verification covering Instructor authoring (all 4 question types), preview, student assignment, publish, Student dashboard -> start -> live blur/focus + zero-payload copy telemetry -> reload answer persistence -> submission & flush -> manual grading -> result publication -> student result view (with rubric redaction) -> Instructor `"Integrity Review"` navigation -> timeline investigation -> audited `CLEARED` review note, with zero post-login console errors and zero HTTP `>=500` responses.

### C. Live Running Application Verification (`http://localhost:5173/` & `:4000`)
Verified directly against the active local Vite dev server (`127.0.0.1:5173`) and Express backend (`:4000`):
- `GET http://localhost:4000/api/v1/health` returned `200` (`database: "connected"`), and `GET http://localhost:4000/api/v1/instructor/integrity/exams` returned `401` (new route active).
- Live Chromium inspection confirmed clean rendering, responsive desktop (`1280x800`) and mobile (`390x844`) layouts with zero horizontal overflow, working password visibility toggles across `/login` and `/register`, connected System Health diagnostics on `/health`, and clean unauthenticated redirect from `/instructor/integrity` to `/login` with zero unexpected console errors or `5xx` responses.

---

## 4. Residual Risks & Boundaries

- **Port Collisions on Legacy E2E Specs:** `apps/backend/tests/e2e-browser-grading-workflow.test.ts` and `apps/backend/tests/e2e-browser-student-workflow.test.ts` bind ports `4000` and `5173` directly; run them only when local dev servers on those ports are stopped. New Phase 3.7 E2E (`e2e-browser-full-product.test.ts`) uses isolated non-colliding ports.
- **Media/Camera Capture:** Video/audio chunk recording workflows (`camera_coverage = 'AVAILABLE'`) remain decoupled by design and require explicit consent configuration in downstream media phases if enabled; current behavioral risk scoring operates independently in `[0, 70]` without penalizing unmonitored camera states.
