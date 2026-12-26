# SafeExam — Controlled University UAT Test Cases

**Execution Rule:** Execute strictly against the isolated HTTPS staging URL (e.g., `https://uat-safeexam.university.example`). Confirm `ALLOW_PRIVACY_GATE_ACTIVATION=false` and `privacy_gate_approved=false` before starting. Do **NOT** grant or test browser camera/microphone access.

---

## Section A — Authentication & Authorization (`UAT-AUTH`)

### UAT-AUTH-01 — Student Registration, MFA Enrollment & Recovery Code Login

- **Test ID:** `UAT-AUTH-01`
- **Preconditions:** Browser cleared of existing cookies/localStorage; `UAT-STU-1` not yet MFA-enrolled (or freshly registered at `/register`).
- **Test Steps:**
  1. Navigate to `/register` and create synthetic student account `uat-stu1@staging.safeexam.test`. Confirm automatic redirect or login to `/student/dashboard`.
  2. Navigate to `/mfa/enroll`, start TOTP setup, scan secret into an authenticator app (e.g., FreeOTP / Google Authenticator), enter valid 6-digit TOTP code, and submit confirmation.
  3. Record one displayed 16-character recovery code, log out completely, log back in at `/login`, complete `/mfa/verify` with a live TOTP code.
  4. Log out again, log in at `/login`, select recovery-code verification on `/mfa/verify`, and submit the single-use recovery code.
- **Expected Result:** Student role assigned automatically; `/mfa/enroll` confirms MFA active and displays 8 single-use recovery codes; prior sessions invalidated on enrollment; both TOTP and recovery-code login succeed and authenticate `/student/dashboard`; reused recovery code is rejected on second attempt.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of `/mfa/enroll` recovery codes notice (blurred/masked secret), screenshot of `/student/dashboard` post-MFA login, audit log verification timestamp.
- **Severity if It Fails:** `CRITICAL`

### UAT-AUTH-02 — Instructor Login & TOTP MFA Verification

- **Test ID:** `UAT-AUTH-02`
- **Preconditions:** `UAT-INST-1` provisioned with `Role.INSTRUCTOR` and enrolled in TOTP MFA.
- **Test Steps:**
  1. Navigate to `/login` and submit `UAT-INST-1` email/password.
  2. Verify browser navigates to `/mfa/verify` without granting instructor dashboard access prior to TOTP entry.
  3. Submit valid TOTP code, confirm landing at `/app` workspace hub, and open `/instructor/dashboard`.
- **Expected Result:** Password-first MFA challenge enforced (`401`/`mfa_required` transition via `/mfa/verify`); valid TOTP establishes authenticated session and loads Instructor Dashboard KPI cards cleanly.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Network capture showing `/api/v1/auth/login` returning MFA challenge (no access token yet) followed by `/instructor/dashboard` screenshot.
- **Severity if It Fails:** `CRITICAL`

### UAT-AUTH-03 — Administrator Login & TOTP MFA Verification

- **Test ID:** `UAT-AUTH-03`
- **Preconditions:** `UAT-ADMIN-1` provisioned via CLI (`provision-admin.js`) and enrolled in TOTP MFA at `/mfa/enroll`.
- **Test Steps:**
  1. Sign in at `/login` as `UAT-ADMIN-1`.
  2. Complete TOTP challenge at `/mfa/verify`.
  3. Confirm landing at `/app` workspace hub and open `/admin/dashboard` with platform user/exam/audit summary counts.
- **Expected Result:** Strict MFA gate enforced; `UAT-ADMIN-1` navigates cleanly to `/admin/dashboard` with zero console errors.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of `/admin/dashboard` under `UAT-ADMIN-1`.
- **Severity if It Fails:** `CRITICAL`

### UAT-AUTH-04 — Invalid Credentials, MFA Replay/Rate Limits & Session Expiry

- **Test ID:** `UAT-AUTH-04`
- **Preconditions:** Registered test accounts on staging; developer/QA access to test incorrect credentials safely.
- **Test Steps:**
  1. Submit incorrect password for `UAT-STU-1` at `/login` and confirm generic failure notice (no email existence enumeration).
  2. Submit invalid TOTP code during `/mfa/verify` multiple times and verify HTTP `400` / `429` throttling behavior.
  3. In an authenticated session, clear/expire the `__Secure-RefreshToken` cookie or wait for access token expiry / suspend account temporarily from `UAT-ADMIN-1`, then refresh a protected route (`/student/dashboard`).
- **Expected Result:** Generic error message displayed on invalid login; repeated bad MFA codes fail and trigger rate limiting without issuing tokens; invalidated session cannot access protected APIs or routes and returns cleanly to `/login`.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of error alert and browser network response status codes (`401`, `429`).
- **Severity if It Fails:** `CRITICAL`

### UAT-AUTH-05 — Cross-Role & Cross-Owner RBAC Denial

- **Test ID:** `UAT-AUTH-05`
- **Preconditions:** Active sessions for `UAT-STU-1`, `UAT-INST-1`, and `UAT-INST-2` (`UAT-INST-1` owns `UAT-EXAM-01`).
- **Test Steps:**
  1. As `UAT-STU-1`, navigate directly to `/instructor/dashboard`, `/instructor/exams`, `/admin/dashboard`, and call `GET /api/v1/admin/users` via browser/DevTools console.
  2. As `UAT-INST-1`, navigate directly to `/admin/users` and `/admin/audit-logs`.
  3. As `UAT-INST-2`, attempt to open `UAT-INST-1`'s exam (`/instructor/exams/<UAT-EXAM-01-ID>/edit`) or call `GET /api/v1/exams/<UAT-EXAM-01-ID>`.
- **Expected Result:** Frontend redirects unauthorized role routes to `/unauthorized`; direct API requests return HTTP `403 FORBIDDEN` with zero sensitive payload leakage. `UAT-INST-2` cannot inspect or mutate `UAT-INST-1`'s exam (`403`).
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots of `/unauthorized` screen and HTTP `403` network trace for student, instructor, and cross-instructor requests.
- **Severity if It Fails:** `CRITICAL`

### UAT-AUTH-06 — Recording Privacy Isolation (Student & Instructor Access Denial)

- **Test ID:** `UAT-AUTH-06`
- **Preconditions:** Active sessions for `UAT-STU-1` and `UAT-INST-1`; a sample UUID (or synthetic recording ID if checked via API).
- **Test Steps:**
  1. Inspect Student UI (`/student/exams/:examId/attempt/:attemptId`) and Instructor Investigation UI (`/instructor/attempts/:attemptId/investigation`) and confirm no `<video>`, playback player, stream URL, or download link exists.
  2. As `UAT-STU-1` and `UAT-INST-1`, verify backend enforcement by issuing authenticated requests against `POST /api/v1/recordings/00000000-0000-4000-8000-000000000001/playback-session` and `GET /api/v1/recordings/00000000-0000-4000-8000-000000000001/download`.
- **Expected Result:** UI displays algorithmic diagnostics/metadata only with `"Raw Video Storage: Disabled"` badge; API requests from `STUDENT` and `INSTRUCTOR` are categorically denied with HTTP `403` (`RECORDING_ACCESS_PROHIBITED` / `FORBIDDEN`).
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of Investigation UI banner + `403` API response snippets.
- **Severity if It Fails:** `CRITICAL`

---

## Section B — Instructor Workflow (`UAT-INST`)

### UAT-INST-01 — Create Examination & Configure Non-Camera Settings

- **Test ID:** `UAT-INST-01`
- **Preconditions:** Signed in as `UAT-INST-1` with verified MFA.
- **Test Steps:**
  1. Open `/instructor/exams/new`.
  2. Fill `title` (`UAT-EXAM-01 Comprehensive Pilot`), `description`, `duration_minutes` (`30`), `passing_score` (`50`), `max_attempts` (`2`), active `start_window` / `end_window`.
  3. Ensure `require_recording` = `false`, `require_face_detection` = `false`, `require_fullscreen` = `true`, `allow_solution_review` = `true`.
  4. Submit and verify redirect to `/instructor/exams/:id`.
- **Expected Result:** Exam saved in `DRAFT` status; configuration summary displays exact bounds (`30 min`, `50%`, `2 attempts`, non-camera, fullscreen required, solution review allowed).
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of `/instructor/exams/:id` configuration card and created `exam_id`.
- **Severity if It Fails:** `HIGH`

### UAT-INST-02 — Author All Supported Question Types, Reorder & Preview

- **Test ID:** `UAT-INST-02`
- **Preconditions:** `UAT-EXAM-01` exists in `DRAFT` state.
- **Test Steps:**
  1. Navigate to `/instructor/exams/:id/questions`.
  2. Add 4 questions covering every supported `QuestionType`:
     - `SINGLE_CHOICE` (4 options, 1 correct, e.g., `2 pts`).
     - `MULTIPLE_CHOICE` (4 options, 2 correct, e.g., `4 pts`).
     - `TRUE_FALSE` (2 options: True/False, 1 correct, e.g., `1 pt`).
     - `WRITTEN_RESPONSE` (no options, `grading_rubric` populated, `max_answer_length: 2000`, `response_instructions` populated, e.g., `5 pts`).
  3. Reorder two questions and save order.
  4. Open `/instructor/exams/:id/preview` and verify student-view rendering without creating an attempt record.
- **Expected Result:** All 4 question types persist cleanly (`total_points = 12`); validation rejects malformed options (e.g., 0 correct answers on `SINGLE_CHOICE`); reorder persists after page refresh; `/preview` displays rendered questions cleanly without starting an attempt.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots of Question Editor showing all 4 question badges and `/preview` view.
- **Severity if It Fails:** `HIGH`

### UAT-INST-03 — Assign Eligible Students

- **Test ID:** `UAT-INST-03`
- **Preconditions:** `UAT-EXAM-01` created; synthetic students `UAT-STU-1`, `UAT-STU-2`, `UAT-STU-3` exist.
- **Test Steps:**
  1. Navigate to `/instructor/exams/:id/assignments`.
  2. Search and assign `UAT-STU-1` and `UAT-STU-2` (leave `UAT-STU-3` unassigned).
  3. Refresh page to verify persistence.
- **Expected Result:** Both `UAT-STU-1` and `UAT-STU-2` appear in the assigned student roster; `UAT-STU-3` remains unassigned.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of Student Assignment roster for `UAT-EXAM-01`.
- **Severity if It Fails:** `HIGH`

### UAT-INST-04 — Publish Examination & Verify Structural Lock

- **Test ID:** `UAT-INST-04`
- **Preconditions:** `UAT-EXAM-01` contains all 4 question types and >= 1 assigned student.
- **Test Steps:**
  1. Open `/instructor/exams/:id` (or `/instructor/exams`) and click **Publish**.
  2. Confirm in Publish modal.
  3. Verify exam transitions to `PUBLISHED` and attempt to add/edit/delete questions or alter core structure.
- **Expected Result:** Status transitions cleanly from `DRAFT` to `PUBLISHED`; editing structure is locked once published (`400`/`409` or controls disabled with freeze notice).
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of `PUBLISHED` status banner & structure-locked message.
- **Severity if It Fails:** `HIGH`

### UAT-INST-05 — Monitor Examination Attempts & Integrity Overview

- **Test ID:** `UAT-INST-05`
- **Preconditions:** `UAT-STU-1` has started/submitted `UAT-EXAM-01` (executed after `UAT-STU-02`..`06` and `UAT-INT-01`..`02`).
- **Test Steps:**
  1. Open `/instructor/integrity` and click into `UAT-EXAM-01` (`/instructor/exams/:examId/integrity`).
  2. Filter by risk tier (`ALL`, `LOW`, `MEDIUM`, `HIGH`) and search by student name/email.
  3. Open `/instructor/grading/exams/:examId` to confirm attempt submission status and auto-graded objective scores.
- **Expected Result:** Instructor sees live list of attempts with status (`IN_PROGRESS`/`SUBMITTED`), `TelemetryCompleteness` badge, camera decoupled badge (`NOT_MONITORED`), and Risk Band (`LOW`/`MEDIUM`/`HIGH`) without video playback links.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots of Exam Integrity list and Gradebook status rows.
- **Severity if It Fails:** `HIGH`

### UAT-INST-06 — Grade Written Responses & Validate Publication Guard

- **Test ID:** `UAT-INST-06`
- **Preconditions:** `UAT-STU-1` submitted `UAT-EXAM-01` containing an ungraded `WRITTEN_RESPONSE`.
- **Test Steps:**
  1. Open `/instructor/grading` -> `UAT-EXAM-01` gradebook (`/instructor/grading/exams/:examId`).
  2. Attempt to click **Publish Results** while the written response is still `PENDING_MANUAL`. Confirm pre-publication blocker rejects publication.
  3. Open `UAT-STU-1` attempt grading screen (`/instructor/grading/attempts/:attemptId`), review objective auto-graded points (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`), enter partial points (e.g., `4 / 5`) and written feedback for `WRITTEN_RESPONSE`, and save manual grade.
- **Expected Result:** Pre-publication blocker prevents publishing incomplete grading (`409`/warning UI); saving manual grade computes exact total score (`auto + manual`) and transitions attempt grading status to `GRADED`.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots of pre-publication blocker alert and saved manual grade calculation.
- **Severity if It Fails:** `CRITICAL`

### UAT-INST-07 — Publish Results & Execute Audited Score Correction

- **Test ID:** `UAT-INST-07`
- **Preconditions:** All submitted attempts in `UAT-EXAM-01` have `GRADED` status.
- **Test Steps:**
  1. Return to `/instructor/grading/exams/:examId` and click **Publish Results** (`results_published_at` set).
  2. Afterwards, re-open `UAT-STU-1` grading view, submit a post-publication score adjustment with mandatory correction reason (e.g., rubric clarification `+0.5`), and verify grade history table updates.
- **Expected Result:** Results publish cleanly with timestamp; post-publication correction updates total score, preserves original grade record in `attempt_grade_history`, and logs an immutable audit event.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of published status and `attempt_grade_history` delta in UI.
- **Severity if It Fails:** `HIGH`

---

## Section C — Student Workflow (`UAT-STU`)

### UAT-STU-01 — View Assigned Exams & Verify Non-Camera Instructions Notice

- **Test ID:** `UAT-STU-01`
- **Preconditions:** Signed in as `UAT-STU-1`; `UAT-EXAM-01` published and assigned to `UAT-STU-1` & `UAT-STU-2` (NOT `UAT-STU-3`).
- **Test Steps:**
  1. Sign in as `UAT-STU-3` and verify `UAT-EXAM-01` is NOT shown on `/student/dashboard`. Direct navigation to `/student/exams/<UAT-EXAM-01-ID>/instructions` returns error/`403`/`404`.
  2. Sign in as `UAT-STU-1`, inspect `/student/dashboard`, and open `UAT-EXAM-01` instructions (`/student/exams/:examId/instructions`).
  3. Inspect browser permission bar and privacy notice panel on the instructions screen.
- **Expected Result:** Only assigned exams appear; Instructions screen shows duration, attempts allowed, `DISABLED_PENDING_DPO_APPROVAL` privacy lock explanation, NO "Run Camera Pre-Flight Check" control, and zero browser prompts for camera/microphone.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of `/student/dashboard` and `/student/exams/:examId/instructions` showing locked privacy notice & clean permission bar.
- **Severity if It Fails:** `CRITICAL` (if camera requested or unassigned student accesses exam) / `HIGH` (otherwise)

### UAT-STU-02 — Start Examination & Verify Server-Authoritative Timer

- **Test ID:** `UAT-STU-02`
- **Preconditions:** `UAT-STU-1` on `UAT-EXAM-01` instructions page.
- **Test Steps:**
  1. Click **Start Examination** (`POST /api/v1/attempts`).
  2. Observe redirect to `/student/exams/:examId/attempt/:attemptId`, countdown timer start (~30:00), and fullscreen enforcement banner (`require_fullscreen=true`).
  3. Confirm no camera or microphone access is requested during workspace initialization.
- **Expected Result:** Attempt created in `IN_PROGRESS` state (`attempt_number: 1`); questions load sequentially; zero `getUserMedia` calls occur; timer counts down strictly aligned with server `expires_at`.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of active exam workspace and DevTools Network confirmation of `POST /api/v1/attempts` (`201`).
- **Severity if It Fails:** `HIGH`

### UAT-STU-03 — Answer Every Supported Question Type

- **Test ID:** `UAT-STU-03`
- **Preconditions:** `UAT-STU-1` inside active `UAT-EXAM-01` workspace.
- **Test Steps:**
  1. Question 1 (`SINGLE_CHOICE`): Select correct radio option.
  2. Question 2 (`MULTIPLE_CHOICE`): Check both correct checkbox options (and verify toggling updates selection cleanly).
  3. Question 3 (`TRUE_FALSE`): Select correct True/False radio option.
  4. Question 4 (`WRITTEN_RESPONSE`): Enter multi-sentence answer text respecting `max_answer_length` indicator.
- **Expected Result:** UI question navigator marks all 4 questions as answered; selections and text preserve cleanly while moving back and forth between questions.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots showing navigator badges and all 4 answered inputs.
- **Severity if It Fails:** `CRITICAL`

### UAT-STU-04 — Verify Optimistic-Concurrency Autosave

- **Test ID:** `UAT-STU-04`
- **Preconditions:** Active attempt `UAT-STU-1` in `UAT-EXAM-01`.
- **Test Steps:**
  1. Edit the `WRITTEN_RESPONSE` text and observe `PUT /api/v1/attempts/:id/answers/:qid` network calls in DevTools.
  2. Verify payload includes monotonic `version` / `expected_version` and UI displays saved timestamp indicator.
- **Expected Result:** Autosave succeeds with HTTP `200`, incrementing answer `version`; UI updates `"Saved"` status indicator without blocking typing.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Network payload/response screenshot showing `expected_version` increment and UI saved status.
- **Severity if It Fails:** `CRITICAL`

### UAT-STU-05 — Refresh & Reconnect Mid-Attempt

- **Test ID:** `UAT-STU-05`
- **Preconditions:** All 4 questions answered and autosaved in `UAT-STU-1`'s attempt.
- **Test Steps:**
  1. Press browser Reload (`F5`) on `/student/exams/:examId/attempt/:attemptId`.
  2. Confirm existing `IN_PROGRESS` attempt resumes (`attempt_number` remains `1`) with all 4 answers populated and server-derived remaining seconds intact (no timer reset to 30:00).
  3. Toggle browser offline in DevTools for ~10s, modify an answer slightly, restore online connection, and confirm pending autosave retry flushes cleanly.
- **Expected Result:** Full answer state and exact server remaining time persist across refresh and temporary network drop; zero duplicate attempts created.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots before/after reload showing matching remaining time and preserved written response.
- **Severity if It Fails:** `CRITICAL`

### UAT-STU-06 — Manual Submission & Results Disclosure Controls

- **Test ID:** `UAT-STU-06`
- **Preconditions:** `UAT-STU-1` active in `UAT-EXAM-01`.
- **Test Steps:**
  1. Click **Submit Examination** and confirm submission modal.
  2. Verify redirect to `/student/exams/:examId/attempt/:attemptId/completion` (`SUBMITTED`).
  3. **Before** instructor runs `UAT-INST-07` (`Publish Results`), visit `/student/results` and `/student/results/:attemptId` (and call `GET /api/v1/results/attempts/:attemptId`) — confirm answer keys/explanations and unpublished grades are strictly withheld.
  4. **After** instructor completes `UAT-INST-06` and `UAT-INST-07`, revisit `/student/results` and `/student/results/:attemptId` (and test `UAT-EXAM-02` where `allow_solution_review=false`).
- **Expected Result:** Completion confirmation displayed cleanly; locked against further answer edits; zero answer-key leakage before publication; once published, `UAT-EXAM-01` displays final score, breakdown, feedback, and solution explanations (`allow_solution_review=true`), while `UAT-EXAM-02` displays scores without solution keys (`allow_solution_review=false`).
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots of completion screen, pre-publication pending state, and post-publication result detail screen.
- **Severity if It Fails:** `CRITICAL`

### UAT-STU-07 — Attempt Timer Expiry Auto-Submission (`AttemptAutoSubmitWorker`)

- **Test ID:** `UAT-STU-07`
- **Preconditions:** `UAT-STU-2` assigned to short `UAT-EXAM-02` (`duration_minutes: 5`).
- **Test Steps:**
  1. Start `UAT-EXAM-02` as `UAT-STU-2`, answer 1 question, confirm autosave, and leave attempt open without manual submit until `expires_at + 15s` grace elapses (max ~5m 30s).
  2. Refresh `/student/dashboard` and check grading view under `UAT-INST-1`.
- **Expected Result:** Background `AttemptAutoSubmitWorker` transitions attempt to `AUTO_SUBMITTED`, preserves autosaved answer, and blocks further edits (`409`).
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot showing `AUTO_SUBMITTED` badge in gradebook and preserved answer text.
- **Severity if It Fails:** `HIGH`

---

## Section D — Examination Integrity (`UAT-INT`)

### UAT-INT-01 — Tab Switching & Window Focus Loss Telemetry

- **Test ID:** `UAT-INT-01`
- **Preconditions:** `UAT-STU-2` starts Attempt 1 of `UAT-EXAM-01` (`IN_PROGRESS`).
- **Test Steps:**
  1. Switch to another browser tab for ~6 seconds (`TAB_HIDDEN` -> `TAB_VISIBLE`).
  2. Perform a brief <1s focus change (`WINDOW_BLUR` -> `WINDOW_FOCUS`) and a second ~5s window blur after copying text inside exam (`CLIPBOARD_COPY` correlation).
  3. Confirm telemetry batch uploads succeed (`POST /api/v1/attempts/:id/events` -> `200`/`201`) and then submit the attempt.
- **Expected Result:** Telemetry batches ingest with `seq_num` & server-authoritative `server_received_at`; Risk Engine merges overlapping blur/tab intervals, applies `0.2x` damping to `<1s` micro-blur and `1.5x` copy-blur correlation, and respects category caps (`CAP_TAB_WINDOW = 35`, `CAP_CLIPBOARD = 20`, `COMMON_RISK_INDEX_MAX = 70`).
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** DevTools telemetry batch payload + computed risk breakdown in Instructor Investigation page.
- **Severity if It Fails:** `HIGH`

### UAT-INT-02 — Fullscreen Exit Detection (`require_fullscreen=true`)

- **Test ID:** `UAT-INT-02`
- **Preconditions:** Active attempt in `UAT-EXAM-01` (`require_fullscreen=true`) entered in fullscreen.
- **Test Steps:**
  1. Press `Esc` to exit fullscreen mid-exam (`FULLSCREEN_EXIT`).
  2. Observe student workspace warning banner/prompt to re-enter fullscreen (`FULLSCREEN_ENTER`), then re-enter fullscreen.
- **Expected Result:** `FULLSCREEN_EXIT` and `FULLSCREEN_ENTER` telemetry events are emitted cleanly; warning indicator alerts student without dropping answers or freezing non-camera exam unnecessarily.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of fullscreen warning prompt and recorded `FULLSCREEN_EXIT` event in `/instructor/attempts/:attemptId/investigation`.
- **Severity if It Fails:** `HIGH`

### UAT-INT-03 — Technical Interruption & Heartbeat / Autosave Recovery

- **Test ID:** `UAT-INT-03`
- **Preconditions:** Active attempt `IN_PROGRESS` (`UAT-STU-2`).
- **Test Steps:**
  1. Simulate temporary network outage in browser DevTools (`Offline`) for >45 seconds (`HEARTBEAT_GAP_WATCHDOG_SECONDS = 45`), change an answer, then restore connectivity (`Online`).
  2. Continue exam for 15+ seconds to trigger recovery `HEARTBEAT` and queued telemetry flush.
- **Expected Result:** Offline queued telemetry and autosave retry flush automatically on reconnect (`ATTEMPT` answers intact); `TELEMETRY_STREAM_GAP` or partial telemetry completeness classification reflects interruption accurately without crashing SPA.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Console/Network trace of retry flush and `TelemetryCompleteness` badge (`COMPLETE`/`PARTIAL`) in Investigation view.
- **Severity if It Fails:** `HIGH`

### UAT-INT-04 — Instructor Investigation Timeline & Advisory Disposition Review

- **Test ID:** `UAT-INT-04`
- **Preconditions:** Submitted attempt from `UAT-INT-01`..`03` exists.
- **Test Steps:**
  1. As `UAT-INST-1`, open `/instructor/attempts/:attemptId/investigation`.
  2. Inspect risk score (`0`–`70` / Common Risk Index), risk factor attribution list, chronological telemetry timeline, and decoupled status badges (`NOT_MONITORED`, `DISABLED_PENDING_DPO_APPROVAL`, `Raw Video Storage: Disabled`).
  3. Select disposition (`REVIEWED`, `CLEARED`, or `NEEDS_FOLLOWUP`), enter review note, and submit.
- **Expected Result:** All events and risk explanations render cleanly; advisory disclaimer explains human judgment is final (risk score never auto-fails student); audit disposition persists and displays in disposition history.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of Investigation UI showing factor breakdown, timeline, and saved audit note.
- **Severity if It Fails:** `HIGH`

### UAT-INT-05 — Audit Trail Verification of Integrity Actions

- **Test ID:** `UAT-INT-05`
- **Preconditions:** Instructor logged review disposition in `UAT-INT-04`.
- **Test Steps:**
  1. Sign in as `UAT-ADMIN-1` and navigate to `/admin/audit-logs`.
  2. Filter logs by `ATTEMPT` target or `INTEGRITY` / `REVIEW` keywords and open detail modal/page (`/admin/audit-logs/:auditId`).
- **Expected Result:** Immutable `audit_logs` entry exists containing `UAT-INST-1` actor ID, target `attemptId`, timestamp, disposition, and note payload.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of `/admin/audit-logs/:auditId` entry JSON.
- **Severity if It Fails:** `HIGH`

---

## Section E — Technical Incident Recovery (`UAT-TECH`) — Non-Camera Verification

> **Important Architectural Note:** Under `privacy_gate_approved=false`, browsers never request camera permissions. Non-camera exams (`require_recording=false, require_face_detection=false`) deliberately reject pause attempts (`UAT-TECH-01`), whereas technical pause lifecycle checks (`UAT-TECH-02`..`05`) execute using staging exam `UAT-EXAM-03` (`require_recording=true`) via an authenticated staging API trigger **without launching browser camera capture**.

### UAT-TECH-01 — Non-Camera Exam Pause Guard (`400 CAMERA_NOT_REQUIRED`)

- **Test ID:** `UAT-TECH-01`
- **Preconditions:** `UAT-STU-2` has an active `IN_PROGRESS` attempt on `UAT-EXAM-01` (`require_recording=false, require_face_detection=false`).
- **Test Steps:**
  1. Using an authenticated request for `UAT-STU-2` (`POST /api/v1/attempts/<UAT-EXAM-01-ATTEMPT-ID>/pause-technical`), submit payload `{ "camera_state": "CAMERA_TRACK_ENDED", "explanation": "UAT non-camera guard check", "reconnection_attempts": 1 }`.
- **Expected Result:** Backend rejects pause with HTTP `400` (`error.code = "CAMERA_NOT_REQUIRED"`); attempt remains `IN_PROGRESS` with zero penalty.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** HTTP `400 CAMERA_NOT_REQUIRED` response JSON.
- **Severity if It Fails:** `MEDIUM`

### UAT-TECH-02 — Eligible Technical Incident Pause, Remaining Time Freeze & Answer Preservation

- **Test ID:** `UAT-TECH-02`
- **Preconditions:** `UAT-STU-2` starts an attempt on staging dataset `UAT-EXAM-03` (`duration_minutes: 20`, `require_recording: true`, `privacy_gate_approved: false` — confirm zero browser `getUserMedia` prompt occurs), answers Question 1, and confirms autosave (`PUT /answers/:qid` -> `200`).
- **Test Steps:**
  1. Note server `expires_at` / remaining time (~19m), then trigger authenticated staging API `POST /api/v1/attempts/<UAT-EXAM-03-ATTEMPT-ID>/pause-technical` with `{ "incident_type": "CAMERA_TECHNICAL_FAILURE", "camera_state": "CAMERA_NO_FRAMES", "confidence": 0.92, "explanation": "UAT staged incident verification", "reconnection_attempts": 1 }`.
  2. Refresh `UAT-STU-2` browser tab at `/student/exams/:examId/attempt/:attemptId` and wait 60 seconds.
- **Expected Result:** API returns `200` with `status: "PAUSED_TECHNICAL_INCIDENT"`, frozen `remaining_seconds_at_pause`, and `technical_recovery_deadline_at` (`<= 900s` budget). Student UI displays pause recovery modal with frozen countdown (does not decrement over the 60s wait) and preserves saved answer for Question 1 in `attempt_answers`. Behavioral risk score contribution for `TECHNICAL_INCIDENT`/`PAUSE_ATTEMPT` is `0.00`.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** `pause-technical` JSON response + screenshots of paused Student UI separated by 60s proving frozen timer.
- **Severity if It Fails:** `CRITICAL`

### UAT-TECH-03 — Instructor Incident Resolution (`RESUME_ATTEMPT` & `EXTEND_BOUNDED_TIME`)

- **Test ID:** `UAT-TECH-03`
- **Preconditions:** `UAT-EXAM-03` attempt currently in `PAUSED_TECHNICAL_INCIDENT` from `UAT-TECH-02`.
- **Test Steps:**
  1. Sign in as `UAT-INST-1` and open `/instructor/attempts/<UAT-EXAM-03-ATTEMPT-ID>/investigation`.
  2. Inspect `Technical Incidents & Camera Diagnostics` card (`CONFIRMED_TECHNICAL_FAILURE`, `PAUSED`, explanation, confidence).
  3. Enter mandatory resolution note (`"UAT approved +5 min bounded technical extension"`) and select `+5 min` -> click **Extend Bounded Time** (`EXTEND_BOUNDED_TIME`), verifying audit confirmation.
  4. Have `UAT-STU-2` refresh attempt UI and confirm resumed `IN_PROGRESS` status, remaining time = `remaining_seconds_at_pause + 300s`, and prior saved answer still selected.
  5. Repeat pause -> resolve via **Resume Attempt** (`RESUME_ATTEMPT`) with no extension (`+0s`) and verify exact `remaining_seconds_at_pause` restoration.
- **Expected Result:** Both UI actions transition attempt back to `IN_PROGRESS`, increment `total_paused_seconds`, recalculate `expires_at` strictly server-side, transition incident `recovery_status` to `RECOVERED`, keep Question 1 answer intact, and write immutable `audit_logs` records (`risk_points: 0.00`). Attempting `extend_minutes > 30` via API is rejected (`400`/`422`).
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots of Instructor Investigation resolution card and Student resumed workspace showing adjusted remaining time + prior answer.
- **Severity if It Fails:** `CRITICAL`

### UAT-TECH-04 — Instructor Alternative & Inconclusive Dispositions (`ARRANGE_ALTERNATIVE` / `MARK_INCONCLUSIVE`)

- **Test ID:** `UAT-TECH-04`
- **Preconditions:** Trigger a fresh paused incident on a second test attempt in `UAT-EXAM-03` (or open incident).
- **Test Steps:**
  1. In `/instructor/attempts/:attemptId/investigation`, enter note and click **Mark Inconclusive** (`MARK_INCONCLUSIVE`).
  2. On another open incident, enter note and click **Arrange Alternative Exam** (`ARRANGE_ALTERNATIVE`).
- **Expected Result:** Incident statuses update to `DISMISSED` / `ALTERNATIVE_ARRANGED` respectively, prior telemetry/event rows remain intact, and resolution metadata (`resolved_by_name`, `resolution_notes`, `resolved_at`) persists and writes to `audit_logs`.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of resolved incident badges & corresponding `audit_logs` entry.
- **Severity if It Fails:** `HIGH`

### UAT-TECH-05 — Maximum Pause Budget (`900s`) & Recovery Deadline Timeout Enforcement

- **Test ID:** `UAT-TECH-05`
- **Preconditions:** Staging QA SQL/API harness access on `UAT-EXAM-03` test attempt.
- **Test Steps:**
  1. **Cumulative Pause Budget Check:** On a dedicated `UAT-EXAM-03` attempt where cumulative pause seconds reach `MAX_TECHNICAL_PAUSE_SECONDS` (`900s`), invoke `POST /api/v1/attempts/:id/pause-technical`.
  2. **Recovery Deadline Timeout Check:** Pause a `UAT-EXAM-03` attempt whose `technical_recovery_deadline_at` expires (validated via staging test window/offset + `15s` `ATTEMPT_DEADLINE_GRACE_SECONDS`), wait for one `AttemptAutoSubmitWorker` sweep cycle (`~15–30s`), and inspect attempt & incident statuses.
- **Expected Result:** Step 1 rejects pause with HTTP `409 TECHNICAL_PAUSE_LIMIT_EXCEEDED`. Step 2 automatically transitions expired paused attempt to `AUTO_SUBMITTED` and marks open technical incident as `EXPIRED` while preserving autosaved answers.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** `409 TECHNICAL_PAUSE_LIMIT_EXCEEDED` JSON response and `AUTO_SUBMITTED` / `EXPIRED` status confirmation in UI/DB.
- **Severity if It Fails:** `HIGH`

---

## Section F — Administrative Workflow (`UAT-ADMIN`)

### UAT-ADMIN-01 — User Directory Search, Detail Inspection & Suspend/Activate

- **Test ID:** `UAT-ADMIN-01`
- **Preconditions:** Signed in as `UAT-ADMIN-1` (`/admin/users`).
- **Test Steps:**
  1. Filter user directory by role (`STUDENT`, `INSTRUCTOR`) and search by `uat-stu3`.
  2. Open `UAT-STU-3` detail view (`/admin/users/:userId`), suspend the account (`PATCH /api/v1/admin/users/:id/status`), verify `UAT-STU-3` cannot refresh tokens or access APIs (`401`/`403`), then re-activate `UAT-STU-3`.
- **Expected Result:** Search and filters return accurate matches; suspension revokes active sessions immediately via `token_version` / `is_active` checks; re-activation restores login; both actions appear in `audit_logs`.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots of `/admin/users/:userId` suspended state and failed suspended-user access check.
- **Severity if It Fails:** `CRITICAL`

### UAT-ADMIN-02 — Privileged Role Management (`STUDENT` <-> `INSTRUCTOR`)

- **Test ID:** `UAT-ADMIN-02`
- **Preconditions:** `UAT-ADMIN-1` viewing `UAT-STU-3` at `/admin/users/:userId`.
- **Test Steps:**
  1. Promote `UAT-STU-3` by assigning `Role.INSTRUCTOR` (`PUT /api/v1/admin/users/:id/roles`) with audit reason.
  2. Have `UAT-STU-3` log in and confirm access to `/instructor/dashboard`.
  3. Revert `UAT-STU-3` back to `STUDENT`-only and attempt to self-demote `UAT-ADMIN-1` (last active admin).
- **Expected Result:** Role elevation runs via `SECURITY DEFINER` function `assign_privileged_role` with immediate session revocation (`token_version` bump) and `audit_logs` diff; self-removal / last-administrator removal is blocked safely.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshots of role update confirmation, audit payload, and last-admin protection error alert.
- **Severity if It Fails:** `CRITICAL`

### UAT-ADMIN-03 — Audit Log Exploration & Detail Filtering

- **Test ID:** `UAT-ADMIN-03`
- **Preconditions:** UAT actions from Sections A–E already generated audit entries.
- **Test Steps:**
  1. Navigate to `/admin/audit-logs`.
  2. Filter by target type (`EXAM`, `USER`, `ATTEMPT`), action (`CREATE`, `UPDATE`), and date range.
  3. Open a specific entry (`/admin/audit-logs/:auditId`) and verify structured metadata (`actor`, `ip_address`, `diff_payload`).
- **Expected Result:** Pagination, filters, and detail view load promptly with complete non-mutated JSON audit payloads.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of filtered `/admin/audit-logs` and opened `/admin/audit-logs/:auditId`.
- **Severity if It Fails:** `HIGH`

### UAT-ADMIN-04 — Cryptographic Audit Integrity Verification

- **Test ID:** `UAT-ADMIN-04`
- **Preconditions:** Signed in as `UAT-ADMIN-1` at `/admin/audit-logs`.
- **Test Steps:**
  1. Click **Verify Audit Integrity** (`POST /api/v1/admin/audit-integrity/verify`).
  2. Inspect returned verification report (`total_records` / verified chain links / `is_valid: true`).
- **Expected Result:** Hash-chain verification passes (`is_valid: true`, zero broken links) and returns a verified report card in UI.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of passed integrity verification banner showing checked record count.
- **Severity if It Fails:** `CRITICAL`

### UAT-ADMIN-05 — Recording Privacy Policy Governance & Lock Verification

- **Test ID:** `UAT-ADMIN-05`
- **Preconditions:** Signed in as `UAT-ADMIN-1` at `/admin/recordings`; staging `.env.production` has `ALLOW_PRIVACY_GATE_ACTIVATION=false`.
- **Test Steps:**
  1. Inspect `/admin/recordings` policy panel and confirm badge reads `DISABLED_PENDING_DPO_APPROVAL`.
  2. Attempt to toggle/save `privacy_gate_approved = true` with arbitrary or formal strings (or test via `PUT /api/v1/admin/settings/retention` with `{ privacy_gate_approved: true, lawful_basis_reference: "DPO-2026-ART6-1E", dpia_reference: "DPIA-2026-001", ... }`).
  3. Verify `privacy_gate_approved` remains `false`, update non-enabling retention bounds (`system_retention_days: 90`, `privacy_gate_approved: false`) if tested, and confirm PostgreSQL `recording_privacy_policies` remains `privacy_gate_approved = f`.
- **Expected Result:** Any attempt to enable `privacy_gate_approved = true` is blocked with HTTP `403 INSTITUTIONAL_AUTHORIZATION_REQUIRED`; UI shows deployment lock error cleanly; PostgreSQL singleton `SYSTEM_DEFAULT` remains `privacy_gate_approved = false`.
- **Actual Result:** _[Record observed behavior during UAT]_
- **Pass/Fail Status:** `[ ] PASS  [ ] FAIL  [ ] BLOCKED`
- **Evidence to Capture:** Screenshot of `/admin/recordings` showing `DISABLED_PENDING_DPO_APPROVAL` and `403 INSTITUTIONAL_AUTHORIZATION_REQUIRED` response.
- **Severity if It Fails:** `CRITICAL`
