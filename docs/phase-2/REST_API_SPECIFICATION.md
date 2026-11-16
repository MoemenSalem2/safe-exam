# REST API Specification & Endpoint Contracts

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 2 — System Architecture, Database Design & REST API Contracts  
**Document ID:** API-01  
**Status:** Approved Architectural Baseline  

---

## 1. Global API Conventions & Protocol Standards

The REST API is exposed over **HTTPS / TLS 1.3** at the base URL `/api/v1`. All endpoints adhere to standardized design conventions:

1. **Serialization & Encoding:** Payloads use `application/json; charset=utf-8` except for binary chunk uploads (`application/octet-stream` or `video/webm`) and media streaming (`video/webm` or `video/mp4`).
2. **Authentication Header:** Protected routes require an `Authorization: Bearer <JWT>` header containing a 15-minute access token.
3. **Session Cookies:** Refresh tokens are transmitted exclusively via an `httpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/v1/auth` cookie named `__Host-refresh_token`.
4. **Idempotency & Monotonicity:** Critical state mutations (e.g. chunk uploads, answer autosaves, telemetry flushes) accept client-generated identifiers (`client_event_id`, `chunk_index`, `seq_num`) ensuring safe idempotency.
5. **No Data Leakage:** API responses strictly omit internal storage paths, filesystem UUIDs, password hashes, correct answer keys (for active students), and raw storage URLs.
6. **Standard Error Schema:**
   ```json
   {
     "error": {
       "code": "RESOURCE_CONFLICT",
       "message": "An active attempt is already in progress for this examination.",
       "details": {
         "exam_id": "8f3b7d1e-2c4a-4f9e-9d2b-1a3c5e7f9a1b"
       },
       "timestamp": "2026-11-15T14:30:00Z"
     }
   }
   ```

---

## 2. API Domain Endpoint Catalog

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                REST API DOMAIN CATALOG                                 │
├────┬─────────────────────────────┬─────────────────────────────────────────────────────┤
│SEC │ DOMAIN                      │ PRIMARY URI PREFIX                                  │
├────┼─────────────────────────────┼─────────────────────────────────────────────────────┤
│ 1  │ Authentication & Sessions   │ `/api/v1/auth`                                      │
│ 2  │ User & Profile Management   │ `/api/v1/users`                                     │
│ 3  │ Exam Management             │ `/api/v1/exams`                                     │
│ 4  │ Question Management         │ `/api/v1/exams/:id/questions`                       │
│ 5  │ Exam Attempts               │ `/api/v1/attempts`                                  │
│ 6  │ Answers & Submission        │ `/api/v1/attempts/:id/answers`, `/submit`           │
│ 7  │ Behavioral Telemetry        │ `/api/v1/attempts/:id/events`, `/heartbeat`         │
│ 8  │ Recording Session Mgmt      │ `/api/v1/recordings`, `/:id/stop`                   │
│ 9  │ Recording Chunk Upload      │ `/api/v1/recordings/:id/chunks/:index`              │
│ 10 │ Finalization & Recovery     │ `/api/v1/recordings/:id/finalize`, `/force-assembly`│
│ 11 │ Playback & Download         │ `/api/v1/recordings/:id/stream`, `/download`        │
│ 12 │ Behavioral Risk Assessments │ `/api/v1/attempts/:id/risk-assessment`              │
│ 13 │ Instructor Dashboard        │ `/api/v1/instructor/exams/:id/...`                  │
│ 14 │ Administrative Actions      │ `/api/v1/admin/...`                                 │
└────┴─────────────────────────────┴─────────────────────────────────────────────────────┘
```

---

## 3. Detailed Endpoint Contracts

### 3.1 Authentication and Sessions

#### 1. Register User (Student Self-Registration)
- **Method & Route:** `POST /api/v1/auth/register`
- **Purpose:** Public self-registration for new students.
- **Auth / Role:** Public (No auth). Role is hardcoded to `STUDENT`; instructors and admins are provisioned administratively.
- **Request Body:**
  ```json
  {
    "email": "jan.kowalski@student.put.poznan.pl",
    "password": "CorrectHorseBatteryStaple123!",
    "first_name": "Jan",
    "last_name": "Kowalski"
  }
  ```
- **Validation Rules:** Email must match valid syntax; password minimum 12 characters with mixed case, number, and symbol.
- **Responses:**
  - `HTTP 201 Created`:
    ```json
    {
      "user_id": "e2b3c4d5-6a7b-8c9d-0e1f-2a3b4c5d6e7f",
      "email": "jan.kowalski@student.put.poznan.pl",
      "role": "STUDENT",
      "created_at": "2026-11-15T12:00:00Z"
    }
    ```
  - `HTTP 400 Bad Request`: Validation failure.
  - `HTTP 409 Conflict`: Email already registered.
  - `HTTP 429 Too Many Requests`: Rate limit exceeded (5 requests/minute per IP).

#### 2. User Login
- **Method & Route:** `POST /api/v1/auth/login`
- **Purpose:** Authenticate credentials, issue access JWT, and set rotated refresh token cookie.
- **Auth / Role:** Public.
- **Request Body:**
  ```json
  {
    "email": "jan.kowalski@student.put.poznan.pl",
    "password": "CorrectHorseBatteryStaple123!"
  }
  ```
- **Responses:**
  - `HTTP 200 OK` (Sets `Set-Cookie: __Host-refresh_token=...; HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth; Max-Age=604800`):
    ```json
    {
      "access_token": "eyJhbGciOiJIUzI1NiIsIn...",
      "token_type": "Bearer",
      "expires_in": 900,
      "user": {
        "id": "e2b3c4d5-6a7b-8c9d-0e1f-2a3b4c5d6e7f",
        "email": "jan.kowalski@student.put.poznan.pl",
        "first_name": "Jan",
        "last_name": "Kowalski",
        "roles": ["STUDENT"],
        "recording_exempt": false
      }
    }
    ```
  - `HTTP 401 Unauthorized`: Generic `"Invalid email or password"`.
  - `HTTP 429 Too Many Requests`: Rate limit (5 attempts/minute per IP).

#### 3. Refresh Access Token (Token Family Rotation)
- **Method & Route:** `POST /api/v1/auth/refresh`
- **Purpose:** Consume current refresh cookie, detect reuse, and issue new access token + rotated cookie.
- **Auth / Role:** Cookie-authenticated (`__Host-refresh_token`).
- **Responses:**
  - `HTTP 200 OK`: Returns new `access_token` and sets rotated `__Host-refresh_token` cookie.
  - `HTTP 401 Unauthorized`: Missing, expired, or invalid refresh token.
  - `HTTP 403 Forbidden`: Token reuse detected; entire token family revoked.

#### 4. Logout
- **Method & Route:** `POST /api/v1/auth/logout`
- **Purpose:** Invalidate current refresh token and clear cookie.
- **Auth / Role:** Bearer JWT or refresh cookie.
- **Responses:** `HTTP 204 No Content` (Clears cookie).

---

### 3.2 Examination Management (Instructor)

#### 1. Create Examination
- **Method & Route:** `POST /api/v1/exams`
- **Purpose:** Create a draft examination.
- **Auth / Role:** `INSTRUCTOR`, `ADMINISTRATOR`.
- **Request Body:**
  ```json
  {
    "title": "Distributed Systems Final Exam (CS501)",
    "description": "Comprehensive assessment on consensus, partitioning, and replication.",
    "duration_minutes": 90,
    "passing_score": 60.00,
    "max_attempts": 2,
    "start_window": "2026-11-20T08:00:00Z",
    "end_window": "2026-11-20T20:00:00Z",
    "require_recording": true,
    "require_face_detection": true
  }
  ```
- **Responses:** `HTTP 201 Created` with full exam entity.

#### 2. Publish Examination
- **Method & Route:** `POST /api/v1/exams/:id/publish`
- **Purpose:** Transition examination from draft to published, making it visible to enrolled students.
- **Auth / Role:** `INSTRUCTOR` (must own `exam.instructor_id`) or `ADMINISTRATOR`.
- **Ownership Guard:** `WHERE id = $1 AND instructor_id = req.user.id`.
- **Responses:**
  - `HTTP 200 OK`: `{"id": "...", "is_published": true, "published_at": "..."}`.
  - `HTTP 400 Bad Request`: Exam has zero questions.
  - `HTTP 403 Forbidden`: Attempting to publish another instructor's exam.

---

### 3.3 Examination Execution and Answers (Student)

#### 1. Start Examination Attempt
- **Method & Route:** `POST /api/v1/attempts`
- **Purpose:** Initiate a timed exam attempt under authoritative server clock.
- **Auth / Role:** `STUDENT`.
- **Request Body:**
  ```json
  {
    "exam_id": "8f3b7d1e-2c4a-4f9e-9d2b-1a3c5e7f9a1b"
  }
  ```
- **Validation & Enforcement:**
  - Verifies `NOW()` is within `[start_window, end_window]`.
  - Verifies student is enrolled in `exam_assignments`.
  - Enforces `idx_one_active_attempt_per_student`.
- **Responses:**
  - `HTTP 201 Created`:
    ```json
    {
      "attempt_id": "a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d",
      "exam_id": "8f3b7d1e-2c4a-4f9e-9d2b-1a3c5e7f9a1b",
      "attempt_number": 1,
      "status": "IN_PROGRESS",
      "started_at": "2026-11-15T14:00:00Z",
      "expires_at": "2026-11-15T15:30:00Z",
      "recording_session": {
        "id": "f9e8d7c6-b5a4-3210-fedc-ba9876543210",
        "upload_token": "ephemeral_upload_token_uuid",
        "storage_backend": "LOCAL_DISK",
        "chunk_interval_seconds": 10
      },
      "questions": [
        {
          "id": "q1",
          "order": 1,
          "question_text": "What is the primary guarantee of the Raft consensus algorithm?",
          "question_type": "SINGLE_CHOICE",
          "points": 2.0,
          "options": [
            {"id": "opt1", "order": 1, "option_text": "State Machine Safety"},
            {"id": "opt2", "order": 2, "option_text": "Byzantine Fault Tolerance"}
          ]
        }
      ]
    }
    ```
  - `HTTP 409 Conflict`: Active attempt already in progress.

#### 2. Autosave Answer
- **Method & Route:** `PUT /api/v1/attempts/:id/answers/:questionId`
- **Purpose:** Idempotently persist answer selections with concurrency row locking.
- **Auth / Role:** `STUDENT` (must own `attempt.student_id`).
- **Request Body:**
  ```json
  {
    "selected_options": ["opt1"],
    "client_timestamp": "2026-11-15T14:12:35Z"
  }
  ```
- **Responses:**
  - `HTTP 200 OK`: `{"status": "SAVED", "saved_at": "2026-11-15T14:12:36Z"}`.
  - `HTTP 403 Forbidden`: `NOW() > attempt.expires_at + 15s` (Attempt expired).

#### 3. Submit Attempt (Manual)
- **Method & Route:** `POST /api/v1/attempts/:id/submit`
- **Purpose:** Conclude exam attempt, close answer window, and initiate grading.
- **Auth / Role:** `STUDENT` (must own `attempt.student_id`).
- **Responses:**
  - `HTTP 200 OK`: `{"attempt_id": "...", "status": "SUBMITTED", "submitted_at": "2026-11-15T14:45:00Z"}`.

---

### 3.4 Behavioral Telemetry Ingestion

#### 1. Ingest Telemetry Batch
- **Method & Route:** `POST /api/v1/attempts/:id/events`
- **Purpose:** Ingest queued client behavioral events with idempotent deduplication.
- **Auth / Role:** `STUDENT`.
- **Request Body:**
  ```json
  {
    "events": [
      {
        "client_event_id": "c1d2e3f4-5678-90ab-cdef-1234567890ab",
        "seq_num": 14,
        "event_type": "WINDOW_BLUR",
        "question_id": "q1",
        "client_timestamp": "2026-11-15T14:15:20.100Z",
        "duration_ms": 1250,
        "metadata": {
          "target_url": "about:blank"
        }
      }
    ]
  }
  ```
- **Responses:** `HTTP 200 OK`: `{"processed": 1, "deduplicated": 0}`.

#### 2. Client Heartbeat
- **Method & Route:** `POST /api/v1/attempts/:id/heartbeat`
- **Purpose:** Periodic 15-second client heartbeat for stream gap detection.
- **Responses:** `HTTP 200 OK`: `{"server_time": "2026-11-15T14:15:30Z", "remaining_seconds": 4470}`.

---

### 3.5 Media Recording Ingestion, Assembly & Storage

#### 1. Upload Video Chunk
- **Method & Route:** `PUT /api/v1/recordings/:id/chunks/:index`
- **Purpose:** Ingest 10-second binary A/V chunk via decoupled recoverable multi-phase ingestion pipeline with transactional advisory locking.
- **Auth / Role:** Ephemeral Upload Token (`X-Upload-Token: ...`) bound to student attempt.
- **Headers:**
  - `Content-Type: video/webm`
  - `X-Client-Checksum: sha256_hex_string` *(optional diagnostic header; must be 64-char lowercase hexadecimal if provided)*
  - `Content-Length: 524288`
- **Ingestion Semantics & Concurrency Control:**
  - **Pre-Transaction Streaming:** Generates server-side UUID (`upload_uuid = crypto.randomUUID()`) and streams chunk payload directly into unique temporary staging file: `staging/chunk_:index_:upload_uuid.part`.
  - Computes streaming SHA-256 hash server-side outside of any database transaction or lock. The **server-calculated SHA-256 is the sole authoritative checksum** for storage integrity, conflict detection, and manifest assembly.
  - Client checksum header is **diagnostic only**. If `X-Client-Checksum` syntax is invalid, server returns `HTTP 400 Bad Request`. If syntax is valid but value differs from server hash, ingestion **does not fail**; the server logs a `DIAGNOSTIC_CHECKSUM_MISMATCH` telemetry warning and commits the authoritative server hash.
  - **Advisory Lock & Serialized Pre-Check:** Server opens a database transaction and serializes concurrent publication attempts targeting the exact same `(recording_id, chunk_index)` using PostgreSQL transactional advisory lock `SELECT pg_advisory_xact_lock(hashtext(:recording_id::text), :chunk_index)`.
  - Pre-check under lock verifies existing database and disk state:
    - *Case A (Idempotent Retry):* Identical hash already committed returns idempotent `HTTP 200 OK` (unlinks staging file).
    - *Case B (Conflict):* Differing hash for committed chunk returns `HTTP 409 Conflict` (existing chunk immutable).
    - *Case C (Crash Recovery):* Disk file exists without database row (post-crash): reconciles hash and commits relational metadata.
  - **Atomic Publication & EXDEV Fallback:** Verifies same-filesystem mount between staging and vault destination (executing cross-device copy-to-target-temp and rename if `EXDEV` occurs). Flushes to disk (`fsync`), atomically renames to canonical path `chunks/chunk_:index.chk`, and flushes parent directory.
  - Commits relational metadata into `recording_chunks` and extends recording lease `lease_expires_at = NOW() + INTERVAL '2 minutes'`. Commit automatically releases advisory lock.
- **Responses:**
  - `HTTP 200 OK`: `{"chunk_index": 3, "server_verified_checksum": "a9f4...", "status": "COMMITTED"}`. (Also returned idempotently on identical re-upload).
  - `HTTP 400 Bad Request`: Malformed header syntax (e.g., `X-Client-Checksum` is present but contains invalid characters or is not a 64-character hex string).
  - `HTTP 409 Conflict`: Chunk index already exists in database with a *different* authoritative SHA-256 checksum (immutable chunk cannot be overwritten).
  - `HTTP 507 Insufficient Storage`: Vault disk full or storage quota exceeded.

#### 2. Stop Recording Capture Signal
- **Method & Route:** `POST /api/v1/recordings/:id/stop`
- **Purpose:** Client signals capture termination and declares expected manifest.
- **Request Body:**
  ```json
  {
    "total_chunks_expected": 36,
    "final_chunk_index": 35,
    "stopped_at": "2026-11-15T14:45:05Z",
    "capture_stop_reason": "STUDENT_SUBMIT"
  }
  ```
- **Responses:** `HTTP 200 OK`: `{"status": "FINALIZING_INITIATED", "chunks_received": 36}`.

---

### 3.6 Recording Playback and Download

#### 1. Initialize Playback Session
- **Method & Route:** `POST /api/v1/recordings/:id/playback-session`
- **Purpose:** Verify permissions and issue ephemeral playback token.
- **Auth / Role:** `INSTRUCTOR` (must own `exam.instructor_id`), specifically authorized `ADMINISTRATOR` (with logged incident ticket), or `INTEGRITY_OFFICER` (assigned to formal dispute). *Governance Note: The DPO role does NOT grant video streaming rights by default.*
- **Responses:**
  - `HTTP 201 Created`:
    ```json
    {
      "playback_token": "ephemeral_playback_token_string",
      "expires_in": 900,
      "stream_url": "/api/v1/recordings/f9e8d7c6.../stream?token=ephemeral_playback_token_string"
    }
    ```
  - `HTTP 403 Forbidden`: Cross-tenant instructor access, missing grant, or unauthorized administrative attempt.

#### 2. Stream Media (HTTP Range Proxy)
- **Method & Route:** `GET /api/v1/recordings/:id/stream`
- **Purpose:** Stream media slices with active token verification on every Range request.
- **Headers:** `Range: bytes=0-524287`
- **Query / Header:** `?token=...`
- **Responses:**
  - `HTTP 206 Partial Content`:
    - Headers: `Content-Range: bytes 0-524287/18874368`, `Content-Type: video/webm`.
  - `HTTP 403 Forbidden`: Revoked session or role reassigned.
  - `HTTP 503 Service Unavailable`: Fail-closed policy during database/cache outage.

#### 3. Download Recording (Separately Authorized)
- **Method & Route:** `GET /api/v1/recordings/:id/download`
- **Purpose:** Export raw media container.
- **Auth / Role:** Requires explicit, separately authorized `recordings:download` capability (dual-signature authorization by Dean and DPO for formal appeal). Standard instructors, administrators, and DPOs are denied by default.
- **Responses:**
  - `HTTP 200 OK`: Binary download stream with high-severity audit logging.
  - `HTTP 403 Forbidden`: Standard instructor, admin, or DPO attempting download without explicit elevation grant.

---

### 3.7 Instructor Dashboards and Risk Investigation

#### 1. List Exam Attempts
- **Method & Route:** `GET /api/v1/instructor/exams/:id/attempts`
- **Purpose:** Overview table for instructor review.
- **Auth / Role:** `INSTRUCTOR` (must own `exam.instructor_id`) or `ADMINISTRATOR`.
- **Query Params:** `risk_tier=HIGH`, `page=1`, `limit=25`.
- **Responses:**
  - `HTTP 200 OK`:
    ```json
    {
      "data": [
        {
          "attempt_id": "a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d",
          "student_name": "Jan Kowalski",
          "attempt_number": 1,
          "score_percentage": 78.50,
          "is_passed": true,
          "common_risk_score": 56.20,
          "common_risk_band": "HIGH",
          "telemetry_completeness": "COMPLETE",
          "camera_coverage": "AVAILABLE",
          "camera_risk_band": "LOW",
          "recording_status": "COMPLETED",
          "recording_validation_tier": "AVAILABLE"
        }
      ],
      "pagination": {"page": 1, "limit": 25, "total": 1}
    }
    ```

#### 2. Detailed Attempt Investigation View
- **Method & Route:** `GET /api/v1/instructor/attempts/:id/investigation`
- **Purpose:** Synchronized event timeline, question navigation, risk breakdown, and media session metadata.
- **Auth / Role:** `INSTRUCTOR` (must own exam) or `ADMINISTRATOR`.
- **Responses:**
  - `HTTP 200 OK`:
    ```json
    {
      "attempt": {
        "id": "a1b2c3d4-...",
        "student_name": "Jan Kowalski",
        "started_at": "2026-11-15T14:00:00Z",
        "submitted_at": "2026-11-15T14:45:00Z"
      },
      "risk_assessment": {
        "common_risk_score": 56.20,
        "common_risk_band": "HIGH",
        "telemetry_completeness": "COMPLETE",
        "disclaimer": "The behavioral risk score indicates potentially anomalous telemetry patterns and DOES NOT prove cheating. It is an advisory index intended solely to guide human instructor review.",
        "category_breakdown": {
          "tab_score": 32.50,
          "clipboard_score": 15.00,
          "time_score": 8.70
        },
        "camera_monitoring": {
          "coverage": "AVAILABLE",
          "status": "MONITORED",
          "camera_score": 18.00,
          "camera_risk_band": "MEDIUM",
          "notice": null
        },
        "reference_composite_score": 74.20
      },
      "timeline_events": [
        {
          "seq_num": 14,
          "event_type": "WINDOW_BLUR",
          "question_order": 1,
          "offset_seconds": 920,
          "duration_ms": 1250
        }
      ]
    }
    ```

---

### 3.8 Administrative Actions

#### 1. Quarantine Recording Override
- **Method & Route:** `POST /api/v1/admin/recordings/:id/quarantine`
- **Purpose:** Manually place recording under administrative quarantine.
- **Auth / Role:** `ADMINISTRATOR`, `INTEGRITY_OFFICER`.
- **Request Body:**
  ```json
  {
    "action": "QUARANTINE",
    "reason": "Suspected container tampering flagged by automated checksum analysis"
  }
  ```
- **Responses:** `HTTP 200 OK`: `{"status": "QUARANTINED_TECHNICAL_VALIDATION"}`.

#### 2. Force Partial Media Assembly
- **Method & Route:** `POST /api/v1/admin/recordings/:id/force-assembly`
- **Purpose:** Assemble incomplete recording chunks following unrecovered client disconnect.
- **Auth / Role:** `ADMINISTRATOR`.
- **Responses:** `HTTP 200 OK`: `{"validation_tier": "AVAILABLE_WITH_WARNING", "warning": "INCOMPLETE RECORDING"}`.

#### 3. Toggle Recording Legal Hold
- **Method & Route:** `POST /api/v1/admin/recordings/:id/legal-hold`
- **Purpose:** Set or release legal hold on an exam recording to protect media from scheduled retention purging during grade appeals or formal investigations.
- **Auth / Role:** `ADMINISTRATOR`, `INTEGRITY_OFFICER`.
- **Request Body:**
  ```json
  {
    "legal_hold": true,
    "reason": "Student formal grade dispute under review by Academic Integrity Committee (Case #2026-DISP-089)"
  }
  ```
- **Responses:**
  - `HTTP 200 OK`:
    ```json
    {
      "recording_id": "f9e8d7c6-b5a4-3210-fedc-ba9876543210",
      "legal_hold": true,
      "updated_at": "2026-11-15T15:00:00Z"
    }
    ```
  - `HTTP 400 Bad Request`: Missing mandatory justification `reason`.
  - `HTTP 403 Forbidden`: Insufficient privilege (instructors cannot toggle legal holds).
  - `HTTP 404 Not Found`: Recording does not exist.

#### 4. Configure Retention Policy Settings
- **Method & Route:** `PUT /api/v1/admin/settings/retention`
- **Purpose:** Update institution-wide recording retention defaults and acceptable policy bounds.
- **Auth / Role:** Elevated `ADMINISTRATOR` or `DPO` role only (`INSTRUCTOR` denied with `HTTP 403 Forbidden`).
- **Request Body:**
  ```json
  {
    "system_retention_days": 90,
    "min_retention_days": 30,
    "max_retention_days": 180,
    "legal_basis_reference": "DPO-POL-2026-04"
  }
  ```
- **Validation Rules:**
  - Requires `min_retention_days <= system_retention_days <= max_retention_days`.
  - All values must be positive integers within institutional DPO guidelines.
- **Responses:**
  - `HTTP 200 OK`: `{"status": "UPDATED", "system_retention_days": 90, "audit_id": 842}`.
  - `HTTP 403 Forbidden`: User lacks elevated administrative or DPO capability.
  - `HTTP 422 Unprocessable Entity`: Bounds constraint violation (`min_retention_days > max_retention_days`).