# SafeExam — Personal Defect and Retest Register

**Validation Cycle:** Phase 8 Personal End-to-End Validation & Release Candidate Preparation  
**Date:** 2026-11-30  
**Environment:** Isolated UAT staging (`safe-exam-uat-staging` at `https://localhost:8443`) + Monorepo test suites

---

## 1. Summary

Four reproducible defects (`2` high-impact functional/API defects, `1` security authorization-ordering defect, and `1` test synchronization race) were identified during Phase 8 validation. All `4` defects were fixed with minimal, targeted changes, covered by regression verification, and confirmed closed after rebuilding the UAT backend container and re-running the full live E2E suites (`42/42` checks passing).

| ID | Severity | Area | Status | Verification Summary |
| --- | --- | --- | --- | --- |
| `DEF-01` | High | NGINX Reverse Proxy / Admin Recordings UI | **Fixed & Verified** | `GET /api/v1/recordings` no longer emits `301`; `/admin/recordings` loads `200 OK` on `https://localhost:8443`. |
| `DEF-02` | Medium | Backend API Input Validation (`exam`, `attempt`, `grading` routers) | **Fixed & Verified** | Malformed UUID path parameters return `400 VALIDATION_ERROR` instead of crashing with PostgreSQL `22P02` (`500`). |
| `DEF-03` | Medium | Media Access Control / Enumeration Prevention | **Fixed & Verified** | Non-admin/non-officer playback & download attempts return `403 RECORDING_ACCESS_PROHIBITED` even for non-existent UUIDs. |
| `DEF-04` | Low | Frontend Test Reliability (`studentExam.test.tsx`) | **Fixed & Verified** | Eliminated async `waitFor` timing race; `studentExam.test.tsx` passes `11/11`. |

---

## 2. Detailed Defect Entries & Retest Evidence

### `DEF-01` — NGINX Trailing-Slash Location Caused `301` Redirect Stall on `/admin/recordings`

- **Severity:** High
- **Component:** [nginx.conf](file:///f:/work/Projects/safe%20exam/infrastructure/nginx/nginx.conf#L45-L58)
- **Root Cause:** `location /api/v1/recordings/ { proxy_pass http://backend:4000/api/v1/recordings/; proxy_set_header Host $host; }` triggered NGINX's implicit trailing-slash `301 Moved Permanently` redirect when the frontend called `GET /api/v1/recordings` (`apiClient.get('/recordings')`). Because `Host $host` omitted non-default TLS port `:8443` and NGINX issued a relative port-less redirect (`https://localhost/api/v1/recordings/`), browser navigation to `/admin/recordings` stalled waiting for network completion and failed to hit the staging backend.
- **Fix Applied:** Replaced `location /api/v1/recordings/` with regex match `location ~ ^/api/v1/recordings(/|$)` forwarding directly to `proxy_pass http://backend:4000;` with `proxy_set_header Host $http_host;`.
- **Retest Verification:**
  - `docker exec safe_exam_uat_proxy nginx -t` passed (`syntax is ok`).
  - Reloaded UAT proxy (`nginx -s reload`) and re-ran live Chrome E2E (`B-05` + 4-viewport `/admin/recordings` checks): `/admin/recordings` loaded cleanly across all `4` viewports with HTTP `200`, rendering `DISABLED_PENDING_DPO_APPROVAL`.

---

### `DEF-02` — Unvalidated UUID Path Parameters Returned `500` PostgreSQL `22P02` Errors

- **Severity:** Medium
- **Component:**
  - [validateUuid.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/middleware/validateUuid.ts) (new shared middleware)
  - [exam.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/exam/exam.routes.ts#L1-L11)
  - [attempt.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/attempt/attempt.routes.ts#L1-L55)
  - [grading.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/grading/grading.routes.ts#L1-L55)
- **Root Cause:** Unlike `risk`, `security`, and `media` controllers (which validated path UUIDs with `parseUuid`), `examRouter`, `attemptRouter`, `studentRouter`, `gradingRouter`, and `studentResultsRouter` forwarded raw route params (`:id`, `:examId`, `:qid`, `:attemptId`, `:questionId`, `:studentId`) straight to PostgreSQL queries. Observed live when `POST /api/v1/exams/undefined/questions` and `POST /api/v1/exams/undefined/publish` raised unhandled `error: invalid input syntax for type uuid` (`22P02`) with HTTP `500`.
- **Fix Applied:** Added `validateUuidParam(label)` helper using `z.string().uuid()` and wired Express `router.param(...)` handlers on all UUID route parameters in `examRouter`, `attemptRouter`, `studentRouter`, `gradingRouter`, and `studentResultsRouter`.
- **Regression Test Added:** [instructor-exam-management.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/instructor-exam-management.test.ts#L795-L814) (`UUID VALIDATION`).
- **Retest Verification:**
  - `instructor-exam-management.test.ts` passed (`32/32`).
  - Live API probe after UAT backend rebuild (`G-01`): `GET /api/v1/exams/not-a-uuid` returned HTTP `400` (`badUuidStatus: 400`).

---

### `DEF-03` — Recording Access Lookup Executed Before Role Prohibition (`404` vs `403` Enumeration)

- **Severity:** Medium
- **Component:** [media.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.service.ts#L1044-L1083)
- **Root Cause:** In `MediaService.verifyRecordingAccess`, the database query `SELECT e.instructor_id FROM exam_recordings er ... WHERE er.id = $1` executed prior to checking `!isAdminOrOfficer`. When an Instructor or Student called `POST /api/v1/recordings/:id/playback-session` or `GET /api/v1/recordings/:id/download` for a non-existent recording UUID (`00000000-...`), the API returned `404 RECORDING_NOT_FOUND` rather than categorical `403 RECORDING_ACCESS_PROHIBITED`, allowing existence probing of recording UUIDs.
- **Fix Applied:** Moved the `if (!isAdminOrOfficer)` guard in `verifyRecordingAccess` above the database lookup so Students and Instructors are categorically denied with `403 RECORDING_ACCESS_PROHIBITED` regardless of whether a UUID exists.
- **Regression Test Added:** [media-recording-lifecycle.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/media-recording-lifecycle.test.ts#L654-L669).
- **Retest Verification:**
  - `media-recording-lifecycle.test.ts` passed (`8/8`).
  - Live UAT E2E check `PRIV-01` after backend rebuild: Instructor `POST /api/v1/recordings/00000000-0000-0000-0000-000000000000/playback-session` returned `403 RECORDING_ACCESS_PROHIBITED`.

---

### `DEF-04` — Async `waitFor` Timing Race in Student Dashboard Unit Test

- **Severity:** Low (Test Stability)
- **Component:** [studentExam.test.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/tests/studentExam.test.tsx#L183-L190)
- **Root Cause:** Under heavy CPU contention, `await waitFor(() => expect(screen.getByText('Student Examination Portal')).toBeInTheDocument())` resolved before the mocked `api.getStudentExams` promise flushed, causing the synchronous assertion immediately below (`All Examinations (4)`) to read initial count `All Examinations (0)`.
- **Fix Applied:** Included `expect(screen.getByRole('button', { name: /All Examinations/i })).toHaveTextContent('All Examinations (4)')` inside the `waitFor` block.
- **Retest Verification:**
  - `npm --workspace=@safe-exam/frontend test -- studentExam.test.tsx` passed (`11/11`).
  - Verified again across full monorepo `npm test` gate.

---

## 3. Non-Defect Operational Observations (Expected Design Behavior)

1. **Out-of-Band Attempt Submission Heartbeat `409`:** When a synthetic test script left `stu2Page` open on `/attempt/:id` while submitting the same attempt out-of-band via `POST /api/v1/attempts/:id/submit`, the open page's background heartbeat interval correctly received HTTP `409` (`ATTEMPT_CONCLUDED` / already submitted) from the authoritative server. During normal UI submission, `ExamTakingPage` navigates to `/completion` and stops the heartbeat timer cleanly.
2. **Initial Unauthenticated Boot Console `401`:** Visiting public pages (including `NotFoundPage` `/nonexistent-route-phase8`) triggers `AuthProvider`'s initial silent `POST /api/v1/auth/refresh` cookie check, logging an expected HTTP `401` browser resource message when no refresh session cookie exists. Zero unhandled JS `pageerror` exceptions or `5xx` responses occurred.
