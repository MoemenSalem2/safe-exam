# Relational Database Design Specification (PostgreSQL)

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 2 — System Architecture, Database Design & REST API Contracts  
**Document ID:** DB-01  
**Status:** Approved Architectural Baseline  

---

## 1. Database Architecture & Design Principles

The database tier is designed for **PostgreSQL 16+**, structured as a fully normalized relational schema (3NF) optimized for transactional integrity, operational concurrency, and strict privacy boundaries:

1. **Relational Integrity Over Ambient Storage:** All business entities enforce primary keys, strict foreign key constraints with explicit `ON DELETE` rules (`RESTRICT`, `CASCADE`, or `SET NULL`), `NOT NULL` guarantees, and domain check constraints (`CHECK`).
2. **Explicit State Machine Separation:**
   - **Exam Attempt Lifecycle:** Tracks student test-taking state (`NOT_STARTED`, `IN_PROGRESS`, `SUBMITTED`, `AUTO_SUBMITTED`, `ABANDONED`).
   - **Recording Upload Lifecycle:** Tracks binary chunk ingestion and assembly (`INITIATED`, `UPLOADING`, `FINALIZING`, `FINALIZING_RETRY`, `COMPLETED`, `FAILED`, `EXPIRED`, `ABANDONED`, `DELETED`).
   - **Media Validation Tier:** Tracks passive inspection findings (`AVAILABLE`, `AVAILABLE_WITH_WARNING`, `QUARANTINED_TECHNICAL_VALIDATION`, `UNAVAILABLE_CORRUPTED`).
   - **Recording Access Rights:** Granular capability-based access grants tracked in `recording_access_grants`.
3. **Multi-Attempt Concurrency Safety:** Enforces at most one active attempt per student per exam using a partial unique index, preserving the ability to execute historical retakes.
4. **Append-Only Immutability:** Audit trail tables and telemetry logs disallow modifications via PostgreSQL database rules (`DO INSTEAD NOTHING`) and role privilege restrictions (omitting `UPDATE`, `DELETE`, and `TRUNCATE` grants).
5. **No Database Media Blobs:** Video and audio binaries are stored exclusively in private storage vaults; PostgreSQL holds only metadata, server-computed SHA-256 digests, and randomized vault path references.

---

## 2. Complete Entity-Relationship Overview

```mermaid
erDiagram
    users ||--o{ user_roles : has
    roles ||--o{ user_roles : assigned_to
    users ||--o{ refresh_tokens : owns
    users ||--o{ exams : authors
    exams ||--o{ exam_assignments : enrolls
    users ||--o{ exam_assignments : receives
    exams ||--o{ questions : contains
    questions ||--o{ answer_options : provides
    exams ||--o{ exam_attempts : initiates
    users ||--o{ exam_attempts : takes
    exam_attempts ||--o{ attempt_answers : records
    questions ||--o{ attempt_answers : targets
    exam_attempts ||--o{ attempt_events : logs
    exam_attempts ||--|| risk_assessments : evaluates
    risk_assessments ||--o{ risk_assessment_factors : details
    exam_attempts ||--o| exam_recordings : captures
    exam_recordings ||--o{ recording_chunks : slices
    exam_recordings ||--o{ recording_access_grants : permits
    exam_recordings ||--o{ video_playback_audits : tracks
    exam_recordings ||--o{ recording_cleanup_audits : records_purge
    users ||--o{ audit_logs : triggers
```

---

## 3. Detailed Table Specifications

### 3.1 Identity, Authentication & Role-Based Access Control

#### Table: `users`
- **Purpose:** Central entity for all platform actors (Students, Instructors, Administrators, DPOs).
- **Sensitive Classification:** Confidential / Personal Data (GDPR Art. 6).
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()` — Unique immutable identifier.
  - `email`: `VARCHAR(255) NOT NULL UNIQUE` — Normalized lowercase academic email address.
  - `password_hash`: `VARCHAR(255) NOT NULL` — Argon2id cryptographic hash (with salt and memory parameters).
  - `first_name`: `VARCHAR(100) NOT NULL` — Legal given name.
  - `last_name`: `VARCHAR(100) NOT NULL` — Legal family name.
  - `token_version`: `BIGINT NOT NULL DEFAULT 1` — Monotonic user-level authorization version counter for global revocation.
  - `is_active`: `BOOLEAN NOT NULL DEFAULT TRUE` — Account active/suspended flag.
  - `mfa_enabled`: `BOOLEAN NOT NULL DEFAULT FALSE` — Time-based OTP (TOTP) enforcement flag.
  - `mfa_secret`: `VARCHAR(128)` — Encrypted base32 TOTP secret key (NULL if unconfigured).
  - `recording_exempt`: `BOOLEAN NOT NULL DEFAULT FALSE` — University-approved accommodation flag (zero medical data stored).
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraints:**
  - `CHECK (email ~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$')` — Valid email syntax.
- **Indexes:**
  - `CREATE UNIQUE INDEX idx_users_email ON users(email);`
  - `CREATE INDEX idx_users_active ON users(is_active) WHERE is_active = TRUE;`
- **Retention / Deletion:** Preserved for university accreditation lifecycle; anonymized on graduation or approved GDPR erasure (`email = 'erased_' || id, password_hash = 'REDACTED'`).

#### Table: `roles`
- **Purpose:** Enumeration of foundational platform security roles.
- **Columns:**
  - `id`: `INTEGER PRIMARY KEY GENERATED ALWAYS AS IDENTITY`
  - `name`: `VARCHAR(32) NOT NULL UNIQUE` — Role identifier (`STUDENT`, `INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`).
  - `description`: `TEXT NOT NULL`
- **Seed Values:** `STUDENT`, `INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`.

#### Table: `user_roles`
- **Purpose:** Associative mapping supporting multi-role assignment.
- **Columns:**
  - `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `role_id`: `INTEGER NOT NULL REFERENCES roles(id) ON DELETE RESTRICT`
  - `assigned_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `PRIMARY KEY (user_id, role_id)`

#### Table: `refresh_tokens`
- **Purpose:** Cryptographically hashed long-lived refresh tokens enforcing token family rotation.
- **Sensitive Classification:** Highly Confidential / Authentication Secret.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `token_hash`: `VARCHAR(128) NOT NULL UNIQUE` — SHA-256 digest of the raw cookie secret.
  - `family_id`: `UUID NOT NULL` — UUID grouping a sequence of rotated tokens.
  - `is_revoked`: `BOOLEAN NOT NULL DEFAULT FALSE` — Set to TRUE upon rotation or family breach.
  - `expires_at`: `TIMESTAMPTZ NOT NULL` — 7 days from issuance.
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `replaced_by`: `UUID REFERENCES refresh_tokens(id) ON DELETE SET NULL`
- **Indexes:**
  - `CREATE INDEX idx_refresh_tokens_family ON refresh_tokens(family_id);`
  - `CREATE INDEX idx_refresh_tokens_lookup ON refresh_tokens(token_hash) WHERE is_revoked = FALSE;`
- **Retention / Deletion:** Purged automatically by background cleanup after `expires_at + INTERVAL '7 days'`.

---

### 3.2 Examination Configuration & Question Management

#### Table: `exams`
- **Purpose:** Examination definition and scheduling constraints authored by instructors.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `instructor_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT` — Owning instructor.
  - `title`: `VARCHAR(255) NOT NULL` — Exam title.
  - `description`: `TEXT` — Student instructions and guidelines.
  - `duration_minutes`: `INTEGER NOT NULL` — Allowed exam duration.
  - `passing_score`: `NUMERIC(5,2) NOT NULL DEFAULT 50.00` — Minimum percentage required to pass.
  - `max_attempts`: `INTEGER NOT NULL DEFAULT 1` — Allowed attempts per student.
  - `start_window`: `TIMESTAMPTZ NOT NULL` — Earliest allowed attempt start.
  - `end_window`: `TIMESTAMPTZ NOT NULL` — Latest allowed attempt start.
  - `is_published`: `BOOLEAN NOT NULL DEFAULT FALSE` — Published state.
  - `require_recording`: `BOOLEAN NOT NULL DEFAULT TRUE` — Whether webcam/mic recording is mandated.
  - `require_face_detection`: `BOOLEAN NOT NULL DEFAULT TRUE` — Whether MediaPipe face presence is active.
  - `access_version`: `BIGINT NOT NULL DEFAULT 1` — Monotonic version counter for exam ownership/access invalidations.
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraints:**
  - `CHECK (duration_minutes >= 5 AND duration_minutes <= 360)`
  - `CHECK (passing_score >= 0.00 AND passing_score <= 100.00)`
  - `CHECK (max_attempts >= 1 AND max_attempts <= 10)`
  - `CHECK (end_window > start_window)`
- **Indexes:**
  - `CREATE INDEX idx_exams_instructor ON exams(instructor_id);`
  - `CREATE INDEX idx_exams_window ON exams(start_window, end_window) WHERE is_published = TRUE;`

#### Table: `exam_assignments`
- **Purpose:** Explicit enrollment mapping assigning students to specific examinations.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `exam_id`: `UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE`
  - `student_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE`
  - `assigned_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `UNIQUE (exam_id, student_id)`
- **Indexes:**
  - `CREATE INDEX idx_exam_assignments_student ON exam_assignments(student_id);`

#### Table: `questions`
- **Purpose:** Individual assessment questions linked to an examination.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `exam_id`: `UUID NOT NULL REFERENCES exams(id) ON DELETE CASCADE`
  - `question_order`: `INTEGER NOT NULL` — Monotonic display sequence number.
  - `question_text`: `TEXT NOT NULL` — Markdown/plain text question prompt.
  - `question_type`: `VARCHAR(32) NOT NULL DEFAULT 'MULTIPLE_CHOICE'` — `'SINGLE_CHOICE'`, `'MULTIPLE_CHOICE'`, `'TRUE_FALSE'`.
  - `points`: `NUMERIC(5,2) NOT NULL DEFAULT 1.00`
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `UNIQUE (exam_id, question_order)`
- **Constraints:**
  - `CHECK (points > 0.00 AND points <= 100.00)`
  - `CHECK (question_type IN ('SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE'))`

#### Table: `answer_options`
- **Purpose:** Predefined choices for questions.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `question_id`: `UUID NOT NULL REFERENCES questions(id) ON DELETE CASCADE`
  - `option_order`: `INTEGER NOT NULL`
  - `option_text`: `TEXT NOT NULL`
  - `is_correct`: `BOOLEAN NOT NULL DEFAULT FALSE` — **Must be stripped from student API payloads.**
  - `explanation`: `TEXT` — Optional instructor solution commentary (withheld during exam).
  - `UNIQUE (question_id, option_order)`

---

### 3.3 Examination Execution, State Machine & Grading

#### Table: `exam_attempts`
- **Purpose:** Student execution instance of an examination attempt.
- **Sensitive Classification:** Confidential / Academic Assessment Record.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `exam_id`: `UUID NOT NULL REFERENCES exams(id) ON DELETE RESTRICT`
  - `student_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `attempt_number`: `INTEGER NOT NULL DEFAULT 1` — Sequential attempt counter (1, 2, ...).
  - `status`: `VARCHAR(32) NOT NULL DEFAULT 'IN_PROGRESS'`
    - Allowed values: `'NOT_STARTED'`, `'IN_PROGRESS'`, `'SUBMITTED'`, `'AUTO_SUBMITTED'`, `'ABANDONED'`.
  - `started_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()` — Authoritative server start clock.
  - `expires_at`: `TIMESTAMPTZ NOT NULL` — Authoritative server deadline (`started_at + duration`).
  - `submitted_at`: `TIMESTAMPTZ` — Server timestamp when attempt concluded.
  - `total_score`: `NUMERIC(5,2)` — Earned raw points.
  - `percentage_score`: `NUMERIC(5,2)` — Normalized percentage score (0.00–100.00%).
  - `is_passed`: `BOOLEAN` — Evaluated against `exams.passing_score`.
  - `ip_address`: `INET NOT NULL` — Client IP for session auditing.
  - `user_agent`: `TEXT NOT NULL` — Client browser environment string.
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `UNIQUE (exam_id, student_id, attempt_number)`
- **Constraints:**
  - `CHECK (status IN ('NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'AUTO_SUBMITTED', 'ABANDONED'))`
  - `CHECK (expires_at >= started_at)`
  - `CHECK (percentage_score IS NULL OR (percentage_score >= 0.00 AND percentage_score <= 100.00))`
- **The Critical Partial Unique Index:**
  ```sql
  CREATE UNIQUE INDEX idx_one_active_attempt_per_student 
  ON exam_attempts(exam_id, student_id) 
  WHERE status = 'IN_PROGRESS';
  ```
  > [!IMPORTANT]
  > **Multi-Attempt Concurrency & Historical Retakes:**  
  > This partial unique index guarantees that a student can have **at most one active attempt** in state `IN_PROGRESS` simultaneously. When an attempt concludes (`status = 'SUBMITTED'`, `'AUTO_SUBMITTED'`, or `'ABANDONED'`), it is excluded from the index condition `WHERE status = 'IN_PROGRESS'`. A student whose attempt limit allows retakes (`max_attempts > completed_count`) can immediately initiate attempt #2 without database conflict.

#### Table: `attempt_answers`
- **Purpose:** Asynchronously autosaved question responses with concurrency locking.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `attempt_id`: `UUID NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE`
  - `question_id`: `UUID NOT NULL REFERENCES questions(id) ON DELETE RESTRICT`
  - `selected_options`: `JSONB NOT NULL DEFAULT '[]'::jsonb` — Array of selected option UUIDs.
  - `is_correct`: `BOOLEAN` — Evaluated during server-side grading.
  - `awarded_points`: `NUMERIC(5,2) DEFAULT 0.00`
  - `saved_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()` — Authoritative server commit timestamp.
  - `client_timestamp`: `TIMESTAMPTZ` — Diagnostic client-reported event time.
  - `UNIQUE (attempt_id, question_id)`
- **Indexes:**
  - `CREATE INDEX idx_attempt_answers_lookup ON attempt_answers(attempt_id, question_id);`

---

### 3.4 Behavioral Telemetry & Risk Scoring Subsystem

#### Table: `attempt_events`
- **Purpose:** High-throughput, append-only behavioral event logs captured during testing.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `attempt_id`: `UUID NOT NULL REFERENCES exam_attempts(id) ON DELETE CASCADE`
  - `client_event_id`: `UUID NOT NULL` — Client-generated UUID for idempotent deduplication.
  - `seq_num`: `BIGINT NOT NULL` — Monotonic sequence counter emitted by client telemetry bus.
  - `event_type`: `VARCHAR(64) NOT NULL`
    - Allowed values: `'WINDOW_BLUR'`, `'WINDOW_FOCUS'`, `'TAB_HIDDEN'`, `'TAB_VISIBLE'`, `'CLIPBOARD_COPY'`, `'CLIPBOARD_PASTE'`, `'CLIPBOARD_CUT'`, `'KEYBOARD_SHORTCUT'`, `'FACE_ABSENT'`, `'MULTIPLE_FACES'`, `'HEARTBEAT'`, `'TELEMETRY_STREAM_GAP'`.
  - `question_id`: `UUID REFERENCES questions(id) ON DELETE SET NULL` — Active question when event fired.
  - `client_timestamp`: `TIMESTAMPTZ NOT NULL` — Reported client clock time.
  - `server_received_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()` — Authoritative reception time.
  - `duration_ms`: `INTEGER` — Measured interval (e.g. for blur or absence duration).
  - `metadata`: `JSONB NOT NULL DEFAULT '{}'::jsonb` — Structured diagnostics (confidence, bounding box metadata; **zero clipboard text**).
  - `UNIQUE (attempt_id, client_event_id)`
- **Constraints:**
  - `CHECK (duration_ms IS NULL OR duration_ms >= 0)`
- **Indexes:**
  - `CREATE INDEX idx_attempt_events_timeline ON attempt_events(attempt_id, server_received_at);`
  - `CREATE INDEX idx_attempt_events_type ON attempt_events(attempt_id, event_type);`

#### Table: `risk_assessments`
- **Purpose:** Consolidated behavioral risk assessment generated upon exam completion, separating universal non-camera scoring from camera monitoring telemetry and recording telemetry completeness.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `attempt_id`: `UUID NOT NULL UNIQUE REFERENCES exam_attempts(id) ON DELETE CASCADE`
  - `common_risk_score`: `NUMERIC(5,2) NOT NULL` — Universal non-camera score ($R_{\text{common}} = S_{\text{TAB}} + S_{\text{CLIP}} + S_{\text{TIME}} \in [0.00, 70.00]$).
  - `common_risk_band`: `VARCHAR(16) NOT NULL` — `'LOW'`, `'MEDIUM'`, `'HIGH'`.
  - `telemetry_completeness`: `VARCHAR(16) NOT NULL DEFAULT 'COMPLETE'` — `'COMPLETE'`, `'PARTIAL'`, `'UNAVAILABLE'`. Distinguishes observed low activity from missing/interrupted data.
  - `tab_score`: `NUMERIC(5,2) NOT NULL` — Tab/Window score component ($S_{\text{TAB}} \in [0.00, 35.00]$).
  - `clipboard_score`: `NUMERIC(5,2) NOT NULL` — Clipboard score component ($S_{\text{CLIP}} \in [0.00, 20.00]$).
  - `time_score`: `NUMERIC(5,2) NOT NULL` — Timing score component ($S_{\text{TIME}} \in [0.00, 15.00]$).
  - `camera_coverage`: `VARCHAR(32) NOT NULL` — `'AVAILABLE'`, `'EXEMPT'`, `'UNAVAILABLE'`.
  - `camera_status`: `VARCHAR(32) NOT NULL` — `'MONITORED'`, `'NOT_MONITORED'`.
  - `camera_score`: `NUMERIC(5,2)` — Camera presence score ($S_{\text{FACE}} \in [0.00, 30.00]$); `NULL` when `NOT_MONITORED`.
  - `camera_risk_band`: `VARCHAR(16)` — `'LOW'`, `'MEDIUM'`, `'HIGH'` when monitored; `NULL` when `NOT_MONITORED`.
  - `reference_composite_score`: `NUMERIC(5,2)` — Optional reference index ($R_{\text{common}} + S_{\text{FACE}} \in [0.00, 100.00]$) when `camera_coverage = 'AVAILABLE'`; `NULL` when exempt or unavailable.
  - `evaluation_summary`: `JSONB NOT NULL` — Granular factor attribution breakdown and completeness notes.
  - `assessed_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraints:**
  - `CHECK (common_risk_score >= 0.00 AND common_risk_score <= 70.00)`
  - `CHECK (common_risk_band IN ('LOW', 'MEDIUM', 'HIGH'))`
  - `CHECK (telemetry_completeness IN ('COMPLETE', 'PARTIAL', 'UNAVAILABLE'))`
  - `CHECK (camera_coverage IN ('AVAILABLE', 'EXEMPT', 'UNAVAILABLE'))`
  - `CHECK (camera_status IN ('MONITORED', 'NOT_MONITORED'))`
  - `CHECK (camera_score IS NULL OR (camera_score >= 0.00 AND camera_score <= 30.00))`
  - `CHECK (camera_status = 'NOT_MONITORED' OR camera_score IS NOT NULL)`
  - `CHECK (reference_composite_score IS NULL OR (reference_composite_score >= 0.00 AND reference_composite_score <= 100.00))`

#### Table: `risk_assessment_factors`
- **Purpose:** Discrete factor lines detailing individual point attributions for explainability.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `assessment_id`: `UUID NOT NULL REFERENCES risk_assessments(id) ON DELETE CASCADE`
  - `category`: `VARCHAR(32) NOT NULL` — `'TAB_WINDOW'`, `'CLIPBOARD'`, `'FACE_PRESENCE'`, `'TIMING'`.
  - `factor_key`: `VARCHAR(64) NOT NULL` — `'CUMULATIVE_TIME_AWAY'`, `'MICRO_BLUR_BURST'`, `'COPY_BLUR_CORRELATION'`, `'TELEMETRY_PARTIAL_GAP'`.
  - `severity_multiplier`: `NUMERIC(3,2) NOT NULL DEFAULT 1.00`
  - `points_added`: `NUMERIC(5,2) NOT NULL`
  - `details`: `JSONB NOT NULL DEFAULT '{}'::jsonb`

---

### 3.5 Media Recording, Chunk Ingestion & Private Storage Subsystem

#### Table: `exam_recordings`
- **Purpose:** Top-level metadata for examination audio/video recordings.
- **Legal Classification:** Personal Data (GDPR Art. 4(1)). *Note: Stored audio and video recordings relate to identified or identifiable students and constitute personal data under GDPR Article 4(1). The platform strictly prohibits processing for the purpose of uniquely identifying a natural person (prohibiting facial recognition, biometric template extraction, voiceprints, speaker identification, and emotion recognition); therefore, recordings are not processed as special-category biometric data under GDPR Article 9(1) or Article 4(14). Definitive legal classification, lawful processing basis under GDPR Article 6, and retention schedules are unapproved illustrative engineering defaults subject to formal university DPO and institutional legal review.*
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `attempt_id`: `UUID NOT NULL UNIQUE REFERENCES exam_attempts(id) ON DELETE RESTRICT`
  - `student_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `exam_id`: `UUID NOT NULL REFERENCES exams(id) ON DELETE RESTRICT`
  - `storage_backend`: `VARCHAR(32) NOT NULL DEFAULT 'LOCAL_DISK'` — `'LOCAL_DISK'`, `'S3_COMPATIBLE'`.
  - `storage_path`: `VARCHAR(512) NOT NULL` — Private vault path (e.g. `vault/recordings/uuid.webm`).
  - `recording_status`: `VARCHAR(32) NOT NULL DEFAULT 'INITIATED'`
    - Allowed values: `'INITIATED'`, `'UPLOADING'`, `'FINALIZING'`, `'FINALIZING_RETRY'`, `'COMPLETED'`, `'FAILED'`, `'EXPIRED'`, `'ABANDONED'`, `'DELETED'`.
  - `validation_tier`: `VARCHAR(32) NOT NULL DEFAULT 'PENDING_VALIDATION'`
    - Allowed values: `'PENDING_VALIDATION'`, `'AVAILABLE'`, `'AVAILABLE_WITH_WARNING'`, `'QUARANTINED_TECHNICAL_VALIDATION'`, `'UNAVAILABLE_CORRUPTED'`.
  - `is_playable`: `BOOLEAN NOT NULL DEFAULT FALSE` — Governs instructor streaming availability.
  - `lease_expires_at`: `TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '10 minutes')` — Concurrency lease.
  - `total_chunks_expected`: `INTEGER` — Declared by client stop signal (`NULL` until stop signal).
  - `chunk_count`: `INTEGER NOT NULL DEFAULT 0` — Total successfully committed chunks.
  - `has_audio`: `BOOLEAN NOT NULL DEFAULT TRUE`
  - `has_video`: `BOOLEAN NOT NULL DEFAULT TRUE`
  - `mime_type`: `VARCHAR(64) NOT NULL DEFAULT 'video/webm'`
  - `video_codec`: `VARCHAR(32) DEFAULT 'vp8'`
  - `audio_codec`: `VARCHAR(32) DEFAULT 'opus'`
  - `duration_seconds`: `INTEGER DEFAULT 0`
  - `file_size_bytes`: `BIGINT DEFAULT 0`
  - `composite_sha256`: `VARCHAR(128)` — Authoritative server-calculated SHA-256 digest of assembled media.
  - `av_start_offset_ms`: `INTEGER` — Measured initial temporal offset ($\Delta t_{\text{start}}$).
  - `av_duration_diff_ms`: `INTEGER` — Measured duration delta ($\Delta T_{\text{duration}}$).
  - `av_drift_slope`: `NUMERIC(6,4)` — Linear regression drift slope $\beta$ in ms/s.
  - `retention_expiration`: `TIMESTAMPTZ NOT NULL` — Scheduled purge timestamp computed from configurable parameter (`NOW() + retention_days * INTERVAL '1 day'`). Any default (e.g., 90 days) is strictly illustrative and unapproved.
  - `legal_hold`: `BOOLEAN NOT NULL DEFAULT FALSE` — Prevents automated deletion during grade appeals or integrity investigations.
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `updated_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Constraints:**
  - `CHECK (recording_status IN ('INITIATED', 'UPLOADING', 'FINALIZING', 'FINALIZING_RETRY', 'COMPLETED', 'FAILED', 'EXPIRED', 'ABANDONED', 'DELETED'))`
  - `CHECK (validation_tier IN ('PENDING_VALIDATION', 'AVAILABLE', 'AVAILABLE_WITH_WARNING', 'QUARANTINED_TECHNICAL_VALIDATION', 'UNAVAILABLE_CORRUPTED'))`
- **Indexes:**
  - `CREATE INDEX idx_exam_recordings_exam ON exam_recordings(exam_id);`
  - `CREATE INDEX idx_exam_recordings_student ON exam_recordings(student_id);`
  - `CREATE INDEX idx_exam_recordings_status ON exam_recordings(recording_status);`
  - `CREATE INDEX idx_exam_recordings_lease ON exam_recordings(lease_expires_at) WHERE recording_status IN ('INITIATED', 'UPLOADING', 'FINALIZING');`
  - `CREATE INDEX idx_exam_recordings_retention ON exam_recordings(retention_expiration) WHERE recording_status != 'DELETED' AND legal_hold = FALSE;`

#### Table: `recording_chunks`
- **Purpose:** Discrete 10-second uploaded media slices awaiting assembly.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `recording_id`: `UUID NOT NULL REFERENCES exam_recordings(id) ON DELETE CASCADE`
  - `chunk_index`: `INTEGER NOT NULL` — Monotonic zero-indexed fragment number ($0, 1, \dots$).
  - `storage_path`: `VARCHAR(512) NOT NULL` — Private vault path to the `.chk` file.
  - `chunk_size_bytes`: `INTEGER NOT NULL`
  - `client_declared_checksum`: `VARCHAR(128)` — Optional diagnostic SHA-256 header sent by client (`X-Client-Checksum`); telemetry-only, never controls chunk acceptance.
  - `server_verified_checksum`: `VARCHAR(128) NOT NULL` — Authoritative server-calculated SHA-256 digest computed over streamed octets; sole authority for chunk deduplication and integrity.
  - `uploaded_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `UNIQUE (recording_id, chunk_index)`
- **Constraints:**
  - `CHECK (chunk_index >= 0)`
  - `CHECK (chunk_size_bytes > 0 AND chunk_size_bytes <= 10485760)` — 10MB maximum cap.
- **Indexes:**
  - `CREATE INDEX idx_recording_chunks_lookup ON recording_chunks(recording_id, chunk_index);`

---

### 3.6 Access Grants, Transactional Outbox & Defensive Auditing

#### Table: `recording_access_grants`
- **Purpose:** Explicit, revocable access rights granted to instructors or administrators.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `recording_id`: `UUID NOT NULL REFERENCES exam_recordings(id) ON DELETE CASCADE`
  - `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `permission`: `VARCHAR(32) NOT NULL`
    - Allowed values: `'STREAM'`, `'DOWNLOAD'`.
  - `granted_by`: `UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `granted_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `expires_at`: `TIMESTAMPTZ NOT NULL` — Default 24 hours.
  - `is_revoked`: `BOOLEAN NOT NULL DEFAULT FALSE`
  - `revoked_at`: `TIMESTAMPTZ`
  - `revoked_by`: `UUID REFERENCES users(id) ON DELETE SET NULL`
  - `revocation_reason`: `TEXT`
  - `UNIQUE (recording_id, user_id, permission)`
- **Constraints:**
  - `CHECK (permission IN ('STREAM', 'DOWNLOAD'))`
- **Indexes:**
  - `CREATE INDEX idx_access_grants_lookup ON recording_access_grants(recording_id, user_id, permission) WHERE is_revoked = FALSE;`

#### Table: `authorization_outbox`
- **Purpose:** Transactional Outbox pattern guaranteeing reliable invalidation propagation to Redis.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `event_type`: `VARCHAR(64) NOT NULL` — `'SESSION_REVOKED'`, `'USER_ROLE_CHANGED'`, `'EXAM_INSTRUCTOR_REASSIGNED'`, `'RECORDING_QUARANTINED'`.
  - `aggregate_id`: `VARCHAR(128) NOT NULL` — Target user ID, exam ID, or recording ID.
  - `payload`: `JSONB NOT NULL` — Structured event data.
  - `version`: `BIGINT NOT NULL` — Monotonic version counter.
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
  - `processed_at`: `TIMESTAMPTZ` — Set strictly after Redis invalidation succeeds.
  - `retry_count`: `INTEGER NOT NULL DEFAULT 0`
  - `last_error`: `TEXT`
- **Indexes:**
  - `CREATE INDEX idx_auth_outbox_unprocessed ON authorization_outbox(created_at) WHERE processed_at IS NULL;`

#### Table: `video_playback_audits`
- **Purpose:** Append-only defensible audit log for all recording metadata views, stream initializations, and download attempts.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `recording_id`: `UUID NOT NULL REFERENCES exam_recordings(id) ON DELETE CASCADE`
  - `user_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `action`: `VARCHAR(32) NOT NULL`
    - Allowed values: `'METADATA_VIEW'`, `'STREAM_INITIALIZED'`, `'STREAM_REVOKED'`, `'DOWNLOAD_ATTEMPT'`, `'DOWNLOAD_SUCCESS'`, `'QUARANTINE_OVERRIDE'`, `'RETENTION_CHANGE'`.
  - `result`: `VARCHAR(16) NOT NULL` — `'SUCCESS'`, `'DENIED'`, `'ERROR'`.
  - `ip_address`: `INET NOT NULL`
  - `user_agent`: `TEXT NOT NULL`
  - `session_token_id`: `UUID`
  - `details`: `JSONB NOT NULL DEFAULT '{}'::jsonb`
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Append-Only Application & Database Controls:**
  ```sql
  CREATE RULE no_update_video_audit AS ON UPDATE TO video_playback_audits DO INSTEAD NOTHING;
  CREATE RULE no_delete_video_audit AS ON DELETE TO video_playback_audits DO INSTEAD NOTHING;
  ```

#### Table: `recording_cleanup_audits`
- **Purpose:** Append-only log recording all storage unlinks and space reclamations executed by sweepers.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `recording_id`: `UUID REFERENCES exam_recordings(id) ON DELETE SET NULL`
  - `storage_path`: `VARCHAR(512) NOT NULL`
  - `chunk_index`: `INTEGER`
  - `reason`: `VARCHAR(64) NOT NULL` — `'ORPHAN_STAGING_EXPIRED'`, `'ABANDONED_SESSION_PURGED'`, `'RETENTION_SCHEDULED_PURGE'`.
  - `reclaimed_bytes`: `BIGINT NOT NULL DEFAULT 0`
  - `deleted_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Append-Only Application & Database Controls:**
  ```sql
  CREATE RULE no_update_cleanup_audit AS ON UPDATE TO recording_cleanup_audits DO INSTEAD NOTHING;
  CREATE RULE no_delete_cleanup_audit AS ON DELETE TO recording_cleanup_audits DO INSTEAD NOTHING;
  ```

#### Table: `audit_logs`
- **Purpose:** System-wide administrative audit trail for exam configurations, role changes, and grading modifications.
- **Columns:**
  - `id`: `UUID PRIMARY KEY DEFAULT gen_random_uuid()`
  - `actor_id`: `UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT`
  - `target_type`: `VARCHAR(64) NOT NULL` — `'EXAM'`, `'USER'`, `'QUESTION'`, `'ATTEMPT'`.
  - `target_id`: `VARCHAR(128) NOT NULL`
  - `action`: `VARCHAR(64) NOT NULL` — `'CREATE'`, `'UPDATE'`, `'DELETE'`, `'PUBLISH'`, `'OVERRIDE_GRADE'`.
  - `diff_payload`: `JSONB NOT NULL DEFAULT '{}'::jsonb` — Before/after attributes.
  - `ip_address`: `INET NOT NULL`
  - `created_at`: `TIMESTAMPTZ NOT NULL DEFAULT NOW()`
- **Audit-Log Protection Model, Guarantees & Architectural Boundaries:**
  - **Append-Only Application Behavior:** The application data-access layer exclusively issues `INSERT` and `SELECT` queries against audit tables; no application code issues `UPDATE` or `DELETE`.
  - **Restricted Database Roles:** The application service database user account is granted `INSERT` and `SELECT` privileges only, with `UPDATE`, `DELETE`, `TRUNCATE`, and `REFERENCES` categorically revoked.
  - **Database Defense Rules:** PostgreSQL rules (`CREATE RULE ... DO INSTEAD NOTHING`) intercept and cancel any accidental or injected `UPDATE` or `DELETE` statements at the SQL engine level.
  - **Continuous Backup & Recovery:** Point-in-time recovery (PITR) with continuous write-ahead log (WAL) archiving protects against accidental disaster or tampering.
  - **Tamper-Evident Verification (Concrete Mechanism):** Daily audit export scripts compute an incremental SHA-256 batch hash chained to previous exports (`current_batch_hash = SHA256(prev_batch_hash || serialized_audit_records)`), enabling cryptographic detection of retroactive log alterations.
  - **Explicit Limits Against Privileged Administrators:** Database-level append-only rules and role permissions protect against application-level compromises, compromised API credentials, and SQL injection. However, they **do not prevent tampering by a PostgreSQL superuser (`postgres`) or an infrastructure administrator with root filesystem access**, who can disable database rules or alter physical storage pages.
  - **Future Architectural Control (WORM Logging Destination):** If institutional governance or legal standards require hardware-enforced immutability against privileged infrastructure insiders, streaming audit records to an independently controlled, external Write-Once-Read-Many (WORM) storage destination (such as AWS S3 Object Lock in Compliance mode or an external immutable syslog server) is designated as a prospective future security enhancement, not an already-implemented database feature.

---

## 4. Concurrency-Sensitive Database Transactions

### 4.1 Starting an Exam Attempt
```sql
-- Transaction: Start Attempt (Student)
BEGIN;
-- Verify exam exists, is published, and student is enrolled within window
SELECT id, duration_minutes, max_attempts, is_published, start_window, end_window 
FROM exams 
WHERE id = $exam_id 
FOR SHARE;

-- Check completed attempts count
SELECT COUNT(*) FROM exam_attempts 
WHERE exam_id = $exam_id AND student_id = $student_id AND status != 'IN_PROGRESS';

-- Attempt insertion protected by idx_one_active_attempt_per_student
INSERT INTO exam_attempts (
    exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
) VALUES (
    $exam_id, $student_id, $next_attempt_number, 'IN_PROGRESS', NOW(), NOW() + ($duration * INTERVAL '1 minute'), $ip, $ua
) RETURNING id, expires_at;

-- Initialize associated recording session in decoupled state INITIATED
INSERT INTO exam_recordings (
    attempt_id, student_id, exam_id, storage_backend, storage_path, recording_status, lease_expires_at, retention_expiration
) VALUES (
    $attempt_id, $student_id, $exam_id, 'LOCAL_DISK', $storage_path, 'INITIATED', NOW() + INTERVAL '10 minutes', NOW() + INTERVAL '90 days'
);
COMMIT;
```

### 4.2 Autosaving an Answer
```sql
-- Transaction: Save Question Answer (Student Autosave)
BEGIN;
SELECT status, expires_at 
FROM exam_attempts 
WHERE id = $attempt_id AND student_id = $student_id 
FOR UPDATE;

-- Application checks: status == 'IN_PROGRESS' AND NOW() <= expires_at + INTERVAL '15 seconds'
INSERT INTO attempt_answers (
    attempt_id, question_id, selected_options, saved_at, client_timestamp
) VALUES (
    $attempt_id, $question_id, $selected_options, NOW(), $client_timestamp
)
ON CONFLICT (attempt_id, question_id) 
DO UPDATE SET 
    selected_options = EXCLUDED.selected_options,
    saved_at = NOW(),
    client_timestamp = EXCLUDED.client_timestamp;
COMMIT;
```

### 4.3 Submitting an Exam Attempt
```sql
-- Transaction: Student Manual Submission
BEGIN;
SELECT status, expires_at 
FROM exam_attempts 
WHERE id = $attempt_id AND student_id = $student_id 
FOR UPDATE;

-- Verify attempt is IN_PROGRESS
UPDATE exam_attempts 
SET status = 'SUBMITTED', 
    submitted_at = NOW(),
    updated_at = NOW() 
WHERE id = $attempt_id;

-- Decoupled: Exam attempt is SUBMITTED, but exam_recordings remains in UPLOADING!
-- Finalization grace period is now active for recording completion.
COMMIT;
```

### 4.4 Recording Finalization Lock
```sql
-- Transaction: Finalization Lock
BEGIN;
SELECT recording_status, lease_expires_at 
FROM exam_recordings 
WHERE id = $recording_id 
FOR UPDATE;

-- Verify recording is eligible (e.g. UPLOADING or INITIATED)
UPDATE exam_recordings 
SET recording_status = 'FINALIZING',
    lease_expires_at = NOW() + INTERVAL '5 minutes',
    updated_at = NOW()
WHERE id = $recording_id;
COMMIT;
```

### 4.5 Chunk Ingestion Transaction Boundary & Storage Coordination
Filesystem writes and PostgreSQL commits reside in separate failure domains and **cannot form a single distributed atomic transaction**. Holding an advisory lock or SQL transaction across streaming network uploads causes connection starvation, database thread exhaustion, and high lock contention.

To guarantee zero database lock contention during network transfer while ensuring strict write serializability, the system implements a 6-step ingestion protocol coupled with coordinated orphan cleanup:

1. **Staging Stream & Authoritative Hashing (Pre-Transaction):**
   - Server generates a cryptographically random request UUID (`upload_uuid = crypto.randomUUID()`).
   - Binary stream writes directly to an isolated staging path: `/vault/recordings/:id/staging/chunk_:index_:upload_uuid.part`.
   - The server computes the authoritative SHA-256 hash incrementally (`server_sha256`) as bytes stream into disk, holding **no database connections or locks**.
2. **Diagnostic Checksum Validation:**
   - The client-supplied `X-Client-Checksum` header is validated for syntactic format (HTTP 400 Bad Request if not exactly 64 hexadecimal characters).
   - If syntactically valid but differing from `server_sha256`, the server logs a `DIAGNOSTIC_CHECKSUM_MISMATCH` warning to the security log and **proceeds** using the authoritative `server_sha256`. The server does NOT reject the chunk due to client checksum discrepancies.
3. **PostgreSQL Per-Chunk Concurrency Lock:**
   ```sql
   BEGIN;
   -- Scoped advisory lock serializes concurrent finalization/publication attempts for this exact chunk
   SELECT pg_advisory_xact_lock(hashtext($recording_id::text), $chunk_index);
   ```
4. **Serialized Pre-Check (Duplicate vs. Conflict vs. Crash Recovery):**
   ```sql
   SELECT server_verified_checksum, storage_path 
   FROM recording_chunks 
   WHERE recording_id = $recording_id AND chunk_index = $chunk_index;
   ```
   - **Case A (Idempotent Retry):** If DB row exists and `server_verified_checksum == server_sha256`: unlink the staging `.part` file, commit transaction (releasing lock), and return idempotent `HTTP 200 OK`.
   - **Case B (Checksum Conflict):** If DB row exists and `server_verified_checksum != server_sha256`: unlink the staging `.part` file, log `MEDIA_CHUNK_CONFLICT`, commit transaction, and return `HTTP 409 Conflict` (existing chunk remains immutable).
   - **Case C (Crash Recovery - File Exists Without DB Row):** If DB row does not exist, but target file `/chunks/chunk_:index.chk` exists on disk (indicating a node crash occurred after file rename but before SQL commit):
     - Compute SHA-256 of the existing disk file.
     - If disk file hash matches `server_sha256`: insert missing DB row, unlink `.part` file, commit, and return idempotent `HTTP 200 OK`.
     - If disk file hash differs from `server_sha256`: log `ORPHAN_FILE_COLLISION`, overwrite target with new staged chunk, insert DB row, commit, and return `HTTP 201 Created`.
5. **Filesystem Durability & Atomic Publication (under lock):**
   - **Same-Filesystem Verification & EXDEV Fallback:** Verify `/staging` and `/chunks` reside on the same filesystem mount to ensure atomic `fs.rename`. If staging and destination reside on separate mounts (causing `EXDEV: cross-device link not permitted`), copy the `.part` file to a temporary file on the destination mount (`/chunks/chunk_:index_:upload_uuid.dest_part`), flush with `fsync`, atomically rename within the destination mount, and unlink the source staging file.
   - Flush file bytes to durable storage: `fsync(fd)`.
   - Atomic rename: `fs.rename(/staging/chunk_:index_:upload_uuid.part, /chunks/chunk_:index.chk)`.
   - Flush destination directory metadata: `fsync(parent_dir_fd)`.
6. **Relational Commit Phase (releasing lock on commit):**
   ```sql
   INSERT INTO recording_chunks (
       recording_id, chunk_index, storage_path, chunk_size_bytes,
       client_declared_checksum, server_verified_checksum, uploaded_at
   ) VALUES (
       $recording_id, $chunk_index, $storage_path, $size_bytes,
       $client_checksum, $server_sha256, NOW()
   );
   UPDATE exam_recordings 
   SET lease_expires_at = NOW() + INTERVAL '2 minutes',
       updated_at = NOW()
   WHERE id = $recording_id;
   COMMIT;
   ```
7. **Background Orphan Cleanup & Sweeper Coordination:**
   - The background cleanup worker must **never** unlink files solely based on file modification timestamp (`mtime > 24h`).
   - **Active Session Guard:** Inspect `exam_recordings.recording_status`. If `INITIATED` or `UPLOADING` and `lease_expires_at >= NOW()`, the worker skips the recording entirely.
   - **Recovery Grace Period (2 Hours):** Unreferenced staging `.part` files and orphaned chunks are subject to a mandatory 2-hour grace period beyond lease expiration or finalization failure before unlinking, ensuring in-flight retries and client reconnection procedures are not disrupted.
   - **Advisory-Locked Sweeping:** For every candidate file eligible for removal:
     ```sql
     BEGIN;
     SELECT pg_advisory_xact_lock(hashtext($recording_id::text), $chunk_index);
     -- Re-query under lock: verify chunk has not been committed by a concurrent worker
     SELECT 1 FROM recording_chunks WHERE recording_id = $recording_id AND chunk_index = $chunk_index;
     ```
     - If row exists: abort deletion, commit (release lock).
     - If row does not exist AND recording is in a terminal or expired state: unlink file, record entry in `recording_cleanup_audits`, commit.

---

## 5. Summary of Schema Invariants & Verification Checklist

| Invariant / Rule | Implementation Mechanism | Purpose |
| :--- | :--- | :--- |
| **At most one active attempt** | `idx_one_active_attempt_per_student` partial unique index | Prevents concurrent attempts while cleanly allowing sequential retakes. |
| **No duplicate chunk indices** | `UNIQUE (recording_id, chunk_index)` on `recording_chunks` | Eliminates chunk sequence corruption; enforces idempotent re-uploads. |
| **No answer leakage to students** | API serialization projection | `answer_options.is_correct` and `explanation` are never selected for student queries. |
| **Append-Only Auditing** | PostgreSQL `ON UPDATE/DELETE DO INSTEAD NOTHING` rules & role separation | Prevents application-level modification of audit trails; bounded by superuser access. |
| **Decoupled lifecycles** | Separate state machines in `exam_attempts` and `exam_recordings` | Prevents student submission from accidentally abandoning active chunk uploads. |
| **Distributed outbox guarantee** | `authorization_outbox` inserted in same SQL transaction | Eliminates dual-write desynchronization between PostgreSQL and Redis. |