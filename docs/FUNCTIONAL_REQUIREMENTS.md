# Functional Requirements Specification

This document details all functional requirements for the Secure Smart Examination Platform. Each requirement includes a unique identifier, description, responsible actor, MoSCoW priority, and formal acceptance criteria.

---

## 1. Authentication, Authorization, and Identity (FR-AUTH)

### FR-AUTH-001: Self-Registration and Role Provisioning
- **Actor:** Unauthenticated User
- **Priority:** Must Have
- **Description:** The system shall allow users to self-register an account. Public registration must strictly default to the `STUDENT` role. Privileged roles (`INSTRUCTOR`, `ADMIN`) cannot be self-assigned under any circumstances.
- **Acceptance Criteria:**
  1. Registration requires valid university email, full name, and password. Role payload injection in registration requests is ignored; role is hardcoded to `STUDENT` on creation.
  2. Instructor and Administrator accounts can only be provisioned by an existing Administrator or via an administrative database seeding script.
  3. Returns generic responses on duplicate email registration to mitigate account enumeration.
  4. Passwords must be hashed using Argon2id (or bcrypt with work factor >= 12).

### FR-AUTH-002: User Authentication (Login)
- **Actor:** Registered User
- **Priority:** Must Have
- **Description:** The system shall authenticate users using email and password, issuing a short-lived access token and a rotating refresh token.
- **Acceptance Criteria:**
  1. Valid credentials return HTTP 200 with a 15-minute JWT access token and set an `httpOnly`, `SameSite=Strict`, `Secure` refresh cookie (`Path=/api/auth`).
  2. Failed login attempts return generic HTTP 401 Unauthorized without distinguishing between non-existent emails and incorrect passwords.
  3. Rate limiting throttles requests after 5 consecutive failed attempts per account/IP within 15 minutes (HTTP 429).

### FR-AUTH-003: Refresh Token Rotation and Reuse Detection
- **Actor:** Authenticated Client
- **Priority:** Must Have
- **Description:** The system shall rotate refresh tokens on every refresh call and immediately revoke the token family if an already-used refresh token is presented.
- **Acceptance Criteria:**
  1. Calling `POST /api/auth/refresh` issues a new 15-minute access token and a new refresh token cookie, invalidating the previous refresh token.
  2. If a previously consumed or revoked refresh token is submitted, the server flags token reuse, invalidates all active sessions belonging to that token family, and logs a security event.

### FR-AUTH-004: Role-Based and Resource-Ownership Authorization
- **Actor:** API Authorization Guard
- **Priority:** Must Have
- **Description:** The system shall enforce both Role-Based Access Control (RBAC) and server-side resource-ownership validation in SQL queries.
- **Acceptance Criteria:**
  1. Students attempting to access instructor or administrative endpoints receive HTTP 403 Forbidden.
  2. Instructors can only view, update, publish, or delete examinations where `exam.instructor_id == authenticated_user.id` (unless user has `ADMIN` role).
  3. Instructors cannot view student attempts, answers, or recordings for examinations belonging to other instructors.

### FR-AUTH-005: Secure Password Reset
- **Actor:** Registered User
- **Priority:** Should Have
- **Description:** The system shall support password resets using single-use, cryptographically secure, time-limited tokens.
- **Acceptance Criteria:**
  1. Password reset tokens expire in 30 minutes and are hashed before database storage.
  2. Resetting a password invalidates all existing active sessions and refresh tokens for that account.
  3. Requesting a reset for a non-existent email returns the same generic success message to prevent user enumeration.

---

## 2. Examination Lifecycle and Management (FR-EXAM)

### FR-EXAM-001: Examination Configuration and Constraints
- **Actor:** Instructor
- **Priority:** Must Have
- **Description:** The system shall allow instructors to create examinations with title, description, duration in minutes, passing percentage, maximum allowed attempts (`max_attempts`), scheduling window (`start_window`, `end_window`), and audio/video recording toggle.
- **Acceptance Criteria:**
  1. Duration must be between 5 and 360 minutes.
  2. `max_attempts` must be an integer >= 1 (default 1).
  3. Synchronized audio and video recording is enabled by default for integrity-controlled assessments, with configurable instructor toggle.
  4. Initial status is set to `DRAFT`.

### FR-EXAM-002: Examination Publishing and Structural Freezing
- **Actor:** Instructor
- **Priority:** Must Have
- **Description:** The system shall allow publishing draft examinations and must permanently freeze examination structure once attempts exist.
- **Acceptance Criteria:**
  1. An exam cannot be published unless it contains at least one valid question with answer options.
  2. Once an exam is `PUBLISHED` and at least one attempt has been initialized (`status != 'NOT_STARTED'`), questions, answer options, point values, duration, and question order become strictly read-only.
  3. Attempts to delete or modify questions on an exam with existing attempts return HTTP 409 Conflict.

### FR-EXAM-003: Examination Closure
- **Actor:** Instructor / Automated Scheduler
- **Priority:** Must Have
- **Description:** The system shall transition examinations to `CLOSED` when manually triggered by the instructor or when `NOW() > end_window`.
- **Acceptance Criteria:**
  1. In `CLOSED` state, no new attempts can be started.
  2. Attempts in progress when an exam is closed may continue until their individual `expires_at` timer elapses.

---

## 3. Question Bank Management (FR-QUES)

### FR-QUES-001: Objective Question Creation
- **Actor:** Instructor
- **Priority:** Must Have
- **Description:** The system shall support Single Choice (Radio) and Multiple Choice (Checkbox) questions with custom point values.
- **Acceptance Criteria:**
  1. Single Choice: exactly one option must be marked `is_correct = true`.
  2. Multiple Choice: at least one option must be marked `is_correct = true`.
  3. Minimum 2 options per question. Points must be an integer >= 1.

### FR-QUES-002: Strict Question Ownership Validation
- **Actor:** Backend Data Guard
- **Priority:** Must Have
- **Description:** The system shall ensure questions and options can only be linked to examinations owned by the authenticated instructor.
- **Acceptance Criteria:**
  1. API validates that the target `exam_id` belongs to the requesting instructor before adding questions.
  2. Cross-exam option referencing is rejected with HTTP 400.

---

## 4. Student Examination Flow and Execution (FR-STU & FR-EXEC)

### FR-STU-001: Examination Discovery and Scheduling Window
- **Actor:** Student
- **Priority:** Must Have
- **Description:** The system shall display published examinations available to the student, showing scheduling windows and remaining attempt allowances.
- **Acceptance Criteria:**
  1. Displays exam title, duration, allowed attempts, and student's completed attempt count.
  2. "Start Exam" is accessible only if `NOW()` is within `[start_window, end_window]` and completed attempts < `max_attempts`.

### FR-STU-002: Pre-Exam Briefing and Informed Consent
- **Actor:** Student
- **Priority:** Must Have
- **Description:** Before launching an attempt, the system shall present complete examination guidelines and an explicit GDPR information notice explaining all behavioral telemetry and synchronized audio/video recording.
- **Acceptance Criteria:**
  1. Clearly discloses: tab/window monitoring, clipboard detection, question timing, and synchronized webcam video and microphone audio recording.
  2. Informs the student that recordings are uploaded to private encrypted storage, lists who has access, and explains the retention schedule.
  3. Student must acknowledge the notice before attempt initialization.

### FR-EXEC-001: Attempt Initialization and Single Active Attempt Enforcement
- **Actor:** Student / Backend
- **Priority:** Must Have
- **Description:** The system shall initialize an attempt with authoritative server timestamps, strictly enforcing at most one active attempt per student while supporting multi-attempt retakes.
- **Acceptance Criteria:**
  1. Enforced via PostgreSQL Partial Unique Index:
     `CREATE UNIQUE INDEX idx_one_active_attempt_per_student ON exam_attempts(exam_id, student_id) WHERE status = 'IN_PROGRESS';`
     Attempting to create a second concurrent active attempt returns HTTP 409 Conflict.
  2. Sets `started_at = NOW()` and `expires_at = NOW() + INTERVAL 'duration_minutes'`.
  3. Returns question text and options **without** `is_correct` flags or explanations.

### FR-EXEC-002: Question Navigation and Idempotent Answer Autosave
- **Actor:** Student
- **Priority:** Must Have
- **Description:** The system shall allow free navigation between questions and save answers asynchronously with strict ownership verification.
- **Acceptance Criteria:**
  1. Saving an answer (`PUT /api/attempts/:id/answers/:questionId`) verifies attempt ownership and timing (`NOW() <= expires_at + 15s`).
  2. Concurrency resolved via timestamp checks and row-level locking (`FOR UPDATE`).
  3. UI renders real-time state: "Saving...", "Saved", or "Connection Warning".

### FR-EXEC-003: Authoritative Countdown, Auto-Submission, and Abandonment
- **Actor:** Student Client & Backend Watchdog
- **Priority:** Must Have
- **Description:** The system shall display a synchronized countdown timer and enforce automatic submission or abandonment when server time expires.
- **Acceptance Criteria:**
  1. Client calculates remaining time against server `expires_at`.
  2. Once `NOW() > expires_at + 15s (grace window)`, any further answer save is rejected with HTTP 403 (Attempt Expired).
  3. Server watchdog or subsequent request transitions attempt status to `AUTO_SUBMITTED` and triggers grading.
  4. If an attempt is disconnected for > 15 minutes past expiry without submission, server marks it `ABANDONED` and grades saved answers as-is.

### FR-EXEC-004: Manual Submission Confirmation
- **Actor:** Student
- **Priority:** Must Have
- **Description:** The system shall allow the student to manually submit their attempt prior to timer expiration.
- **Acceptance Criteria:**
  1. Modal warns student of any unanswered questions.
  2. On confirm, transitions status to `SUBMITTED`, locks answers against any further edits, terminates media recording, flushes final telemetry/video buffers, and triggers grading.

---

## 5. Synchronized Audio and Video Recording (FR-REC)

### FR-REC-001: Synchronized Audio and Video Capture
- **Actor:** Student Client Browser (MediaRecorder)
- **Priority:** Must Have
- **Description:** The system shall capture synchronized webcam video and microphone audio throughout the examination attempt using the browser MediaRecorder API.
- **Acceptance Criteria:**
  1. Captures video at 15 fps (480p/720p) and audio via Opus/AAC in a unified container (`video/webm` or `video/mp4`).
  2. Displays persistent `● REC [VIDEO + AUDIO]` badge and live audio meter throughout the exam.
  3. Silent or unannounced activation of camera or microphone is strictly prevented.

### FR-REC-002: Resilient Chunked Media Upload and Durable Acceptance Verification
- **Actor:** Client Uploader & Storage Backend
- **Priority:** Must Have
- **Description:** The client shall slice synchronized audio/video into 10-second chunks and upload them continuously. The server must enforce a durable 7-step acceptance transaction across non-atomic storage and database layers, handle deduplication and conflict detection without overwriting accepted chunks, assemble sequential fragments, and validate container playability and A/V sync in an isolated sandbox.
- **Acceptance Criteria:**
  1. The server enforces a 7-step acceptance pipeline before returning HTTP 200: (1) Auth & token binding, (2) Limit enforcement, (3) Server SHA-256 computation over incoming staging stream, (4) Diagnostic client hash check (mismatch $\to$ HTTP 400), (5) Safe deduplication check (identical hash $\to$ idempotent HTTP 200; differing hash $\to$ HTTP 409 Conflict rejection; no overwrites), (6) Storage durability confirmation (file descriptor `fsync` + parent directory `fsync` on POSIX filesystem / S3 PUT write ACK without ETag hash reliance) and atomic rename/promotion, (7) PostgreSQL `recording_chunks` metadata commit.
  2. Individual MediaRecorder chunks are treated as non-guaranteed independent media fragments; chunks must be preserved in monotonic sequence order, bound to the session, and evaluated as an assembled whole.
  3. Assembly pipeline executes container normalization (`ffmpeg -c copy` without lossy re-encoding) and container inspection using sandboxed `ffprobe` (unprivileged `media-sandbox` user, RAM-backed `tmpfs`, `--net=none`, 256MB RAM cap, 20s timeout, array arguments via `execFile` without shell). Audio and video timestamps are normalized across differing time bases into milliseconds ($\text{PTS}_{\text{ms}} = \text{PTS}_{\text{raw}} \times \frac{\text{num}}{\text{den}} \times 1000$). Video keyframes are temporally paired with active audio packet intervals to compute instantaneous skew and the OLS linear regression drift slope ($|\beta| \le 0.5\text{ ms/s}$, which corresponds to $\le 450\text{ ms}$ accumulated drift over 15 minutes / $900\text{ s}$). Opus packet durations are inspected from container headers (RFC 6716 variable frames), flagging discontinuities when acoustic gaps exceed $200\text{ ms}$. Observation counts $K < 10$ flag `LOW_CONFIDENCE_SYNC_ESTIMATE` for manual review.
  4. Decoupled lifecycles & stop signal: Exam attempt completion (`SUBMITTED`/`AUTO_SUBMITTED`) closes answer submissions, but does not mark recordings abandoned or eligible for cleanup. The system enforces a configurable post-exam window (`recording_finalization_grace_period_seconds`, default 300s) allowing the client to flush IndexedDB buffers and send an explicit end-of-recording signal (`POST /api/recordings/:id/stop`) reporting `total_chunks_expected`. Server transitions: `INITIATED → UPLOADING → FINALIZING → FINALIZING_RETRY → COMPLETED`. Deterministic classification decision table enforces strict precedence: `UNAVAILABLE_CORRUPTED` > `QUARANTINED_TECHNICAL_VALIDATION` > `AVAILABLE_WITH_WARNING` > `AVAILABLE`. Technical recording failure or anomaly never constitutes proof of academic misconduct.
  5. Transient unacknowledged chunks stored in client `IndexedDB` are purged immediately upon server HTTP 200 acknowledgment or exam session termination.
  6. Concurrency and active leases: Active upload and finalization sessions maintain PostgreSQL leases (`lease_expires_at`). Finalization acquires exclusive row locks (`FOR UPDATE`). Genuine abandonment requires: (1) status in `INITIATED`/`UPLOADING`, (2) lease expired $> 2\text{ hours}$, (3) attempt ended $\ge 2\text{ hours}$ past finalization grace period, (4) zero chunk writes in 2 hours, and (5) no active finalizer. Cleanup workers execute under PostgreSQL distributed advisory lock (`pg_try_advisory_lock`) and execute an immediate transactional double-check under lock prior to unlinking storage objects.
  7. Administrative recovery intervention & auditability: Unrecovered sessions transition to `QUARANTINED_TECHNICAL_VALIDATION` with flag `RECOVERY_EXHAUSTED`. Authorized administrators can trigger force partial assembly, grant grace extensions, or confirm corruption in the Admin Console. All deletions are logged in `recording_cleanup_audits`. Unreferenced storage objects are purged after 24 hours grace; unreferenced database records pointing to missing media are flagged as `CORRUPT_METADATA_RECORD`, marked `UNAVAILABLE_CORRUPTED`, and alert administrators without silent pruning.

### FR-REC-003: Granular Recording Access, Separate Download Control & Bounded Revocation
- **Actor:** Assigned Instructor / Administrator
- **Priority:** Must Have
- **Description:** The system shall enforce strict access control for reviewing recordings, separating streaming permissions from download permissions and supporting bounded playback revocation with fail-closed semantics.
- **Acceptance Criteria:**
  1. Assigned instructors can view metadata and stream synchronized audio/video via HTTP Range requests (`GET /api/recordings/:id/stream`) strictly for exams they own.
  2. Students are strictly denied access to playback endpoints.
  3. Streaming permission (`recordings:stream`) does **NOT** grant download permission (`recordings:download`). Downloading raw media files requires separate Dean/DPO authorization and explicit download token.
  4. Authoritative persistence & Transactional Outbox (At-Least-Once Delivery): PostgreSQL is the single source of truth for permissions and monotonic versions (`users.token_version`, `exams.access_version`). All permission changes, instructor reassignments, or quarantines insert invalidation events into `authorization_outbox` in the same SQL transaction. Events provide at-least-once delivery; consumers process idempotently. An outbox event is marked processed (`processed_at = NOW()`) strictly after Redis invalidation succeeds. Worker crashes during delivery are recovered safely via idempotent re-processing. Retries use exponential backoff; dead-letter state is triggered after 10 failures. Cache repopulation executes an atomic Redis Lua script verifying version monotonicity to prevent stale reads from overwriting newer cache entries.
  5. Playback session tokens are cryptographically bound to `(recording_id, exam_id, student_id, user_id, session_id, client_ip, user_agent, auth_version, exp, nonce, access_type)` and validated against an active session cache on every HTTP Range request.
  6. Revocation of course assignment, role demotion, or administrative session termination propagates within a target bounded window ($\le 5\text{ seconds}$ unverified engineering target under active Redis cache invalidation; guaranteed bounded by 60s fallback cache TTL upon message loss). In-flight long transfers are terminated via socket destruction (`res.destroy()`) and subsequent Range requests fail with HTTP 403 Forbidden.
  7. If authorization cannot be positively verified due to cache/DB unavailability or timeout ($> 500\text{ ms}$), the system fails closed (HTTP 503/403), refusing to stream media bytes.
  8. Permanent public recording URLs are never exposed.

### FR-REC-004: Audio Processing Restrictions
- **Actor:** System Architecture
- **Priority:** Must Have
- **Description:** Audio data shall be retained strictly for human evidentiary review. The system is prohibited from applying automated acoustic surveillance.
- **Acceptance Criteria:**
  1. The platform executes zero voice recognition, speaker identification, or voice biometrics.
  2. The platform executes zero automated speech-to-text transcription or acoustic emotion analysis.
  3. Cheating cannot be automatically determined based on audio.

### FR-REC-005: Recording Exemption Accommodation Workflow
- **Actor:** Administrator / Instructor
- **Priority:** Must Have
- **Description:** The system shall support exempting specific examinees from camera and/or microphone recording based on approved university accessibility accommodations.
- **Acceptance Criteria:**
  1. Accommodation is configured via administrative flag: `recording_exempt: true`.
  2. Medical diagnoses or disability certificates are strictly prohibited from being stored.
  3. For exempt students, recording initialization is bypassed, risk engine normalizes over active non-camera categories, and report flags `MONITORING_PROFILE: RECORDING_EXEMPT (ACCOMMODATION)`.

---

## 6. Automated Grading and Historical Results (FR-GRAD)

### FR-GRAD-001: Deterministic Server-Side Grading
- **Actor:** Backend Grading Engine
- **Priority:** Must Have
- **Description:** The system shall evaluate submitted answers against database keys immediately upon attempt completion.
- **Acceptance Criteria:**
  1. Single Choice: 100% points if correct option chosen; 0 points otherwise.
  2. Multiple Choice: Full points if all correct options selected and no incorrect options selected; partial credit proportional to correct selections minus incorrect selections, floored at 0 points.
  3. Computes `total_score`, `percentage`, and evaluates against `passing_score`.

### FR-GRAD-002: Historical Attempt Review and Multi-Attempt Aggregation
- **Actor:** Student
- **Priority:** Should Have
- **Description:** The system shall display previous attempt scores and calculate final grade based on exam policy (`HIGHEST_SCORE`, `LATEST_SCORE`).
- **Acceptance Criteria:**
  1. Student can view attempt history table showing attempt number, date, score, and pass/fail status.
  2. Question-level answer keys are withheld unless the instructor has enabled post-exam solution review.

---

## 7. Behavioral Telemetry Ingestion (FR-MON)

### FR-MON-001: Clipboard Event Monitoring
- **Actor:** Student Client
- **Priority:** Must Have
- **Description:** The system shall capture DOM `copy`, `paste`, `cut` events and keyboard shortcuts within the exam window without reading clipboard contents.
- **Acceptance Criteria:**
  1. Captures `client_event_id`, `seq_num`, `event_type`, `client_timestamp`, and `question_id`.
  2. Raw text content of the clipboard is NEVER accessed or transmitted.

### FR-MON-002: Tab and Window Focus Monitoring
- **Actor:** Student Client
- **Priority:** Must Have
- **Description:** The system shall monitor tab visibility (`visibilitychange`) and window focus (`window.onblur`/`focus`), filtering micro-blurs.
- **Acceptance Criteria:**
  1. Logs `WINDOW_BLUR` and `WINDOW_FOCUS` pairs with duration.
  2. Blurs under 1000 ms are tagged as micro-blurs with reduced severity multiplier ($0.2$).

### FR-MON-003: On-Device Camera Presence Detection (MediaPipe)
- **Actor:** Student Client (MediaPipe BlazeFace)
- **Priority:** Must Have (when enabled on exam)
- **Description:** The system shall perform ephemeral face presence detection in browser memory at throttled intervals (0.5–1.0 Hz) independently of video recording.
- **Acceptance Criteria:**
  1. Dispatches `FACE_ABSENT` when 0 faces are detected for >= 3 consecutive seconds.
  2. Dispatches `MULTIPLE_FACES` when >= 2 faces are detected for >= 2 consecutive samples.
  3. Inference executes in volatile RAM; only discrete telemetry metadata is logged.

### FR-MON-004: Resilient Batched Telemetry Ingestion
- **Actor:** Client Telemetry Service & Backend API
- **Priority:** Must Have
- **Description:** The client shall queue telemetry events locally and flush in batches every 10 seconds or 5 events, with server-side idempotent deduplication.
- **Acceptance Criteria:**
  1. `POST /api/attempts/:id/events` persists events using `ON CONFLICT (attempt_id, client_event_id) DO NOTHING`.
  2. Failed batch requests remain in client buffer and retry with exponential backoff.
  3. Attempt submission flushes all pending events before finalizing.

### FR-MON-005: Heartbeat and Telemetry Stream Gap Detection
- **Actor:** Client & Backend Watchdog
- **Priority:** Should Have
- **Description:** The system shall monitor continuous telemetry health using client heartbeats.
- **Acceptance Criteria:**
  1. Client sends a heartbeat every 15 seconds.
  2. If answers are received while heartbeats and telemetry are missing for > 45 seconds, the server logs a Tier 2 `TELEMETRY_STREAM_GAP` event.

---

## 8. Behavioral Risk Scoring Engine (FR-RISK)

### FR-RISK-001: Normalized Mathematical Risk Scoring
- **Actor:** Backend Risk Engine
- **Priority:** Must Have
- **Description:** The system shall execute the formal mathematical risk scoring formula upon attempt completion, producing a 0–100 score, qualitative category, and factor breakdown.
- **Acceptance Criteria:**
  1. Category caps sum strictly to 100: $C_{\text{TAB}} = 35$, $C_{\text{CLIP}} = 20$, $C_{\text{FACE}} = 30$, $C_{\text{TIME}} = 15$.
  2. Overlapping `WINDOW_BLUR` and `TAB_HIDDEN` intervals are merged via mathematical union ($\bigcup I$) to prevent double-counting.
  3. Cross-category correlation (copy-then-blur within 10s) acts as a coupling multiplier ($1.5\times$) within category bounds.
  4. Produces JSON factor attribution explaining the exact point contributions.

### FR-RISK-002: Human-in-the-Loop Governance Notice
- **Actor:** Backend Risk Engine / UI
- **Priority:** Must Have
- **Description:** The system shall display the mandatory legal disclaimer alongside all risk score outputs.
- **Acceptance Criteria:**
  1. UI permanently displays: *"The behavioral risk score indicates potentially anomalous telemetry patterns and DOES NOT prove cheating. It is an advisory index intended solely to guide human instructor review."*
  2. System enforces zero automated disciplinary actions.

---

## 9. Instructor Investigation Dashboard and Audit Logging (FR-INST & FR-AUD)

### FR-INST-001: Attempt Overview Table
- **Actor:** Instructor
- **Priority:** Must Have
- **Description:** The system shall display a sortable, filterable table of attempts for an instructor's exam, showing scores, risk tiers, and recording status badges.
- **Acceptance Criteria:**
  1. Shows Student Name, Attempt Number, Status, Exam Score, Risk Score, Risk Badge, and Recording Status (`AVAILABLE`, `INCOMPLETE`, `EXEMPT`).
  2. Filterable by Risk Tier to prioritize manual investigations.

### FR-REP-001: Detailed Attempt Investigation View with Media Playback
- **Actor:** Instructor
- **Priority:** Must Have
- **Description:** The system shall provide an in-depth audit view with an interactive chronological event timeline synchronized with question navigation and video/audio playback.
- **Acceptance Criteria:**
  1. Renders event timeline displaying when the student switched tabs, copied text, or triggered face absences relative to specific questions.
  2. Renders authenticated video/audio player allowing synchronized playback of the recorded session.
  3. Renders risk factor breakdown chart.

### FR-AUD-001: Append-Only Audit Trail and Action Logging
- **Actor:** Backend Logging Subsystem
- **Priority:** Must Have
- **Description:** The system shall maintain an append-only audit trail for administrative actions, configuration changes, grade adjustments, and recording access.
- **Acceptance Criteria:**
  1. Meaningful recording access events log: `recording_id`, `user_id`, `action` (`METADATA_VIEW`, `PLAYBACK_SESSION_INIT`, `DOWNLOAD_ATTEMPT`, `DELETE_ATTEMPT`, `RETENTION_CHANGE`), `result` (`SUCCESS`/`DENIED`), `ip_address`, `session_token_id`, and `timestamp`.
  2. Individual low-level 64KB HTTP Range requests are not logged individually to avoid log flooding; authorization is enforced via short-lived playback session tokens.
  3. Database role for application backend is granted only `INSERT` and `SELECT` on audit tables; `UPDATE`, `DELETE`, and `TRUNCATE` are omitted at the database privilege level.
  4. Audit logs cannot be modified or deleted via application API endpoints.
