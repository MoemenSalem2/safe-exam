# Recording Architecture and Sequence Diagrams

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 2 — System Architecture, Database Design & REST API Contracts  
**Document ID:** REC-SEQ-01  
**Status:** Approved Architectural Baseline  

---

## 1. Core Design Questions & Architectural Resolutions

### 1.1 Decoupled Recording Lifecycle vs. Examination Attempt Lifecycle
The student examination attempt and the media recording ingestion pipeline run as decoupled state machines. Exam submission closes answer inputs, but **does not** mark recordings abandoned or make media chunks eligible for garbage collection:
- `exam_attempts`: `NOT_STARTED → IN_PROGRESS → SUBMITTED / AUTO_SUBMITTED / ABANDONED`
- `exam_recordings`: `INITIATED → UPLOADING → FINALIZING → FINALIZING_RETRY → COMPLETED / FAILED / EXPIRED / ABANDONED / DELETED`

### 1.2 Configurable Finalization Grace Period
Following exam completion, the client enters a protected finalization window governed by `recording_finalization_grace_period_seconds` (proposed engineering target: **300 seconds / 5 minutes**, subject to institutional policy and network benchmarking). During this window, the client halts recording, flushes unacknowledged chunks from `IndexedDB`, and sends the stop signal.

### 1.3 Unambiguous Chunk Numbering & Manifest Reconcilement
- `chunk_index`: Monotonic, zero-indexed integer ($0, 1, \dots, N-1$).
- `total_chunks_expected`: Integer count $N$.
- `final_chunk_index`: Exactly $N - 1$.
- **Handling Chunk Anomalies:**
  - *Duplicate Chunks:* Step 4 database lookup checks `(recording_id, chunk_index)`. If identical SHA-256 hash exists, returns idempotent `HTTP 200 OK` without re-inserting or overwriting storage.
  - *Conflicting Chunks:* If row exists with differing SHA-256 hash, returns `HTTP 409 Conflict` (rejecting overwrite; preserving original immutable chunk).
  - *Out-of-Order Chunks:* Ingested and stored by index in PostgreSQL and storage. Re-ordered into monotonic sequence $0..N-1$ during concatenation.
  - *Missing Chunks:* Triggers `FINALIZING_RETRY` awaiting IndexedDB backlog flush. If unrecovered after grace period, classified via the decision table (`INCOMPLETE` or `QUARANTINED_TECHNICAL_VALIDATION`).

### 1.4 Recoverable Storage Ingestion vs. Non-Atomic Database Boundaries
Filesystem writes and PostgreSQL commits reside in separate failure domains and **CANNOT form a single distributed atomic transaction**. Holding an advisory lock or relational database transaction across streaming network uploads causes database connection starvation, worker thread exhaustion, and high lock contention.

To eliminate lock contention while ensuring strict serializability and crash durability, the system implements a **multi-phase recoverable ingestion protocol** with decoupled network streaming, transaction serialization, atomic publication, and coordinated cleanup:

1. **Unique Temporary Staging Filenames (Pre-Transaction Streaming):**
   - Client sends binary chunk via `PUT /api/v1/recordings/:id/chunks/:index`.
   - The server generates a cryptographically secure random UUID (`upload_uuid = crypto.randomUUID()`).
   - The incoming binary payload streams directly into an isolated staging path:
     `staging_path = /vault/recordings/:id/staging/chunk_:index_:upload_uuid.part`
   - Network streaming and disk staging occur **entirely outside of database transactions and advisory locks**. Concurrent upload attempts targeting the same chunk index write to distinct files and never collide, truncate, or starve each other.
2. **Authoritative Server Hashing vs. Diagnostic Client Digest:**
   - As binary octets stream through memory into the staging file, the server computes a streaming cryptographic SHA-256 digest (`server_sha256`).
   - The **server-calculated digest is the SOLE AUTHORITATIVE CHECKSUM** for chunk integrity, conflict detection, and final assembly.
   - The client may optionally supply a diagnostic header: `X-Client-Checksum: <hex_sha256>`.
   - *Diagnostic Comparison Policy:*
     - If `X-Client-Checksum` is supplied but is malformed (e.g., not a valid 64-character hexadecimal string), the server immediately aborts and returns `HTTP 400 Bad Request` (`INVALID_HEADER_SYNTAX`).
     - If `X-Client-Checksum` is syntactically valid but differs from `server_sha256`, the server **DOES NOT reject the chunk**. Rejecting validly received bytes would erroneously grant the untrusted client authority over server ingestion.
     - Instead, the server logs a diagnostic warning (`DIAGNOSTIC_CHECKSUM_MISMATCH: {chunk_index, client_hash, server_hash}`) in application logs/telemetry and proceeds with ingestion using its **authoritative server-calculated hash**.
3. **Per-Chunk Concurrency Control (PostgreSQL Advisory Lock):**
   - Once the network stream finishes and `server_sha256` is fully computed, the server opens a short-lived PostgreSQL transaction and acquires an advisory lock scoped strictly to the chunk:
     ```sql
     BEGIN;
     SELECT pg_advisory_xact_lock(hashtext(:recording_id::text), :chunk_index);
     ```
   - This advisory lock serializes all concurrent publication attempts targeting the exact same `(recording_id, chunk_index)`, guaranteeing atomicity across the pre-check, filesystem publication, and database insertion.
4. **Serialized Pre-Check (Duplicate vs. Conflict vs. Crash Recovery):**
   - While holding the advisory lock, the server inspects both database state and disk storage:
     ```sql
     SELECT server_verified_checksum, storage_path FROM recording_chunks 
     WHERE recording_id = $1 AND chunk_index = $2;
     ```
   - *Case A (Idempotent Retry / Duplicate Match):* If a row already exists in `recording_chunks` and its `server_verified_checksum` equals `server_sha256`, the server immediately unlinks its temporary staging file (`.part`), commits the transaction (releasing the lock), and returns idempotent `HTTP 200 OK`.
   - *Case B (Conflicting Upload / Differing Bytes):* If a row already exists and its `server_verified_checksum` differs from `server_sha256`, the server unlinks its temporary staging file (`.part`), logs a `MEDIA_CHUNK_CONFLICT` security alert, commits the transaction, and returns `HTTP 409 Conflict` (preserving the existing immutable chunk without overwriting).
   - *Case C (Crash Recovery - Disk File Exists Without DB Row):* If no database row exists, but canonical file `/chunks/chunk_:index.chk` exists on disk (indicating a previous node crash between rename and commit):
     - Compute SHA-256 of the existing disk file.
     - If disk file hash equals `server_sha256`: insert missing DB row, unlink staging `.part` file, commit transaction, and return idempotent `HTTP 200 OK`.
     - If disk file hash differs from `server_sha256`: log `ORPHAN_FILE_COLLISION`, overwrite target with new staged chunk, insert DB row, commit transaction, and return `HTTP 201 Created`.
5. **Filesystem Durability & Atomic Publication (under lock):**
   - **Same-Filesystem Mount Verification & EXDEV Fallback:** Verify `/staging` and `/chunks` reside on the same filesystem mount to guarantee atomic `fs.rename`. If staging and destination reside on separate mounts (triggering `EXDEV: cross-device link not permitted`), copy the `.part` file to a temporary file on the destination mount (`/chunks/chunk_:index_:upload_uuid.dest_part`), flush with `fsync`, atomically rename within the destination mount, and unlink the source staging file.
   - Flush file bytes to physical storage: `fsync(fd)`.
   - Atomic rename: The server moves the unique staged file to the canonical permanent path:
     `fs.rename(/staging/chunk_:index_:upload_uuid.part, /chunks/chunk_:index.chk)`
   - Directory commit: `fsync(parent_dir_fd)` flushes directory inode entry changes to disk.
6. **Relational Metadata Transaction Phase (releasing lock on commit):**
   - While still holding the advisory lock, the server inserts relational metadata and refreshes session activity:
     ```sql
     INSERT INTO recording_chunks (
         recording_id, chunk_index, storage_path, chunk_size_bytes,
         client_declared_checksum, server_verified_checksum, uploaded_at
     ) VALUES (
         $1, $2, $storage_path, $size_bytes,
         $client_checksum, $server_sha256, NOW()
     );
     UPDATE exam_recordings 
     SET lease_expires_at = NOW() + INTERVAL '2 minutes', 
         updated_at = NOW() 
     WHERE id = $1;
     COMMIT;
     ```
   - Relational commit automatically releases `pg_advisory_xact_lock` and completes the chunk lifecycle. Server returns `HTTP 200 OK`.
7. **Coordinated Background Orphan Sweeper Protocol:**
   - Background cleanup workers must **never** unlink files solely based on filesystem modification timestamps (`mtime > 24 hours`).
   - **Active Session Guard:** Inspect `exam_recordings.recording_status`. If status is `INITIATED` or `UPLOADING` and `lease_expires_at >= NOW()`, the worker skips the recording entirely.
   - **Recovery Grace Period (2 Hours):** Unreferenced staging `.part` files and orphaned chunks are subject to a mandatory 2-hour grace period beyond lease expiration or finalization failure before unlinking, ensuring in-flight retries and client reconnection procedures are not disrupted.
   - **Advisory-Locked Sweeping:** For every candidate file eligible for removal:
     ```sql
     BEGIN;
     SELECT pg_advisory_xact_lock(hashtext(:recording_id::text), :chunk_index);
     -- Re-query under lock: verify chunk has not been committed by a concurrent worker
     SELECT 1 FROM recording_chunks WHERE recording_id = $1 AND chunk_index = $2;
     ```
     - If row exists: abort deletion, commit (release lock).
     - If row does not exist AND recording is in a terminal or expired state: unlink file, record entry in `recording_cleanup_audits`, commit.

#### 1.4.7 Failure-Injection Scenarios & Resilience Matrix

The following matrix documents the exact behavior, recovery mechanism, and resulting state invariants for all eleven critical failure-injection scenarios:

| # | Failure Scenario / Race Condition | System State at Failure | Resolution & Recovery Mechanism | Resulting HTTP Status & Invariant |
| :- | :--- | :--- | :--- | :--- |
| **1** | **Two identical uploads for one chunk index** | Upload 1 and Upload 2 stream concurrently; both compute identical `server_sha256`. | Both stream to separate `.part` files without locks. Upload 1 acquires advisory lock first, publishes to `/chunks/chunk_:k.chk`, inserts DB row, and commits. Upload 2 then acquires advisory lock, pre-check finds existing DB row with matching `server_verified_checksum`, unlinks its own `.part` file, commits, and returns. | Upload 1: `HTTP 200 OK`<br>Upload 2: `HTTP 200 OK`<br>**Invariant:** Exactly one file on disk, one DB row, no data corruption. |
| **2** | **Two conflicting uploads for one chunk index** | Upload 1 and Upload 2 stream different bytes for same `(recording_id, index)`. | Both stream to distinct `.part` files. Upload 1 acquires advisory lock first, publishes, inserts DB row, and commits. Upload 2 acquires lock, pre-check discovers existing DB row with differing checksum. Upload 2 unlinks its `.part` file, emits `MEDIA_CHUNK_CONFLICT` audit warning, commits, and rejects. | Upload 1: `HTTP 200 OK`<br>Upload 2: `HTTP 409 Conflict`<br>**Invariant:** First published chunk is strictly immutable; conflicting chunk rejected. |
| **3** | **Process crash while streaming to staging** | Node crashes or network drops mid-stream. Partial `.part` file left on disk. | No database connection or advisory lock was held. Zero database impact. The partial staging file `/staging/chunk_:k_:uuid.part` sits unreferenced on disk. Background orphan sweeper reclaims it after the 2-hour recovery grace period. Client retries upload under normal exponential backoff. | Client: Socket error / Retry<br>**Invariant:** No partial or corrupt bytes ever reach `/chunks/` or `recording_chunks`. |
| **4** | **Process crash after staging & hashing (before lock)** | Full `.part` file exists on disk with computed hash; node crashes before `BEGIN` transaction. | No lock was acquired. File remains in staging directory. Client retry generates a new `upload_uuid` and streams to a new `.part` file. The original unreferenced `.part` file is ignored and safely cleaned up by the orphan sweeper after the 2-hour grace period. | Client: Network timeout / Retry<br>**Invariant:** Zero database state modified; uncommitted file safely reclaimed. |
| **5** | **Process crash after final rename but before DB commit** | File moved to `/chunks/chunk_:k.chk`, but node crashes before SQL `COMMIT`. | PostgreSQL transaction aborts, releasing advisory lock. File exists on disk without a DB row. On client retry, server streams to staging, computes hash, acquires advisory lock, and discovers Case C (file exists on disk without DB row). Hash matches: server commits DB row, unlinks staging file, returns success. If client never retries, orphan sweeper handles after grace period. | Retry: `HTTP 200 OK`<br>**Invariant:** Transient storage-database discrepancy reconciled automatically on retry without data loss. |
| **6** | **Database commit failure (e.g. disk full, unique violation)** | File renamed to `/chunks/chunk_:k.chk`; SQL `COMMIT` fails or database disconnects. | Transaction rolls back automatically, releasing advisory lock. Server catch-block catches failure, unlinks the published `/chunks/chunk_:k.chk` file to prevent orphan accumulation, and returns `HTTP 500 Internal Server Error`. Client initiates retry. | Client: `HTTP 500 Internal Server Error`<br>**Invariant:** Clean rollback of both filesystem and relational layers. |
| **7** | **Retry while previous finalization is active** | Client sends finalization stop signal while previous chunk uploads or remuxing are executing. | Finalization worker checks `exam_recordings.recording_status` and active chunk count. If status is already `FINALIZING` and `lease_expires_at > NOW()`, endpoint returns `HTTP 409 Conflict` or idempotent `HTTP 200 OK` (`FINALIZATION_IN_PROGRESS`). Background finalization runs to completion. | Endpoint: `HTTP 200 OK` (Progress: In-Flight)<br>**Invariant:** Finalization executes exactly once per recording session. |
| **8** | **Cleanup worker racing with finalization** | Scheduled orphan cleanup job triggers while a student's session is finalizing chunks. | Cleanup worker checks `recording_status`. Because status is `UPLOADING` or `FINALIZING` and `lease_expires_at > NOW()`, recording is bypassed. Even for expired leases, cleanup acquires `pg_advisory_xact_lock(hashtext(recording_id), chunk_index)` and verifies the 2-hour grace period, serializing against finalization. | Cleanup worker: Skips active files<br>**Invariant:** In-flight or finalizing media is never unlinked or corrupted by sweepers. |
| **9** | **Missing final file with existing DB row** | DB row exists in `recording_chunks`, but disk file `/chunks/chunk_:k.chk` is deleted or corrupted by underlying OS failure. | Pre-finalization integrity sweep inspects filesystem existence and SHA-256 for all chunks $0 \dots N-1$. When chunk $k$ is missing, finalizer marks recording `FAILED` with validation tier `QUARANTINED_TECHNICAL_VALIDATION`, emits critical alert `STORAGE_FILE_MISSING`, and preserves attempt answers without penalty. | System: Mark `FAILED`, Alert Admin<br>**Invariant:** Student never penalized for backend infrastructure storage faults. |
| **10** | **Existing final file without DB row** | Residual `.chk` file exists in storage vault from aborted session with no database record. | When client uploads chunk $k$, Step 4 Case C detects existing file, compares hash, resolves collision deterministically, and inserts DB row. If no client upload occurs, background orphan sweeper acquires advisory lock after 2-hour grace period, confirms absence of database record, unlinks file, and logs audit entry. | Cleanup: Unlink after grace period<br>**Invariant:** Storage vault leaks zero permanent disk space; audits recorded. |
| **11** | **Redis or PostgreSQL unavailability** | Primary database or Redis cache drops connection during chunk upload or validation. | For PostgreSQL failure: chunk upload fails at Step 3/5 with `HTTP 503 Service Unavailable`; staging `.part` file remains in staging and client retries with exponential backoff. For Redis failure: authentication token validation falls back to stateless JWT verification where configured, or fails closed (`HTTP 503`) to protect private storage. | Client: `HTTP 503 Service Unavailable`<br>**Invariant:** Fail-closed security; client IndexedDB retains chunk for offline reconnect. |

---

### 1.5 Object Storage and ETag Reality
In S3-compatible APIs, `ETag` is an opaque provider string, not a universal SHA-256 or MD5 hash. The platform independently computes an authoritative SHA-256 over received bytes and requires provider-supported checksum headers (`x-amz-checksum-sha256`) where available.

### 1.6 Retention Governance, Legal Hold & Safe Cleanup

The examination platform implements a comprehensive data retention and cleanup engine governed by strict legal boundaries and multi-tier safeguards:

#### 1.6.1 Strict Policy Boundary: Illustrative Defaults vs. Mandatory Legal Ratification (Rules 1 & 2)
1. **Unapproved Illustrative Defaults:** The platform specifications and configuration files cite default retention numbers (e.g., 90-day recording retention, 14-day rolling backups, 1-to-5-year audit trail preservation). These durations are **strictly illustrative, non-normative, and unapproved**. The engineering architecture cannot unilaterally establish statutory retention periods.
2. **Mandatory DPO & Legal Approval:** The definitive data retention schedules must be formally established and legally ratified by the university Data Protection Officer (DPO) and institutional legal counsel prior to production operation, in accordance with applicable regional data protection statutes (e.g., GDPR Article 5(1)(e) storage limitation).

#### 1.6.2 Role Elevation & Policy Boundaries for Retention Overrides (Rules 3 & 4)
3. **Elevated Administrative Role Authorization (Separation of Governance from Playback):** Configuration of baseline retention parameters (`SYSTEM_RECORDING_RETENTION_DAYS`) and management of legal holds is strictly restricted to elevated administrative roles (`ADMINISTRATOR`, `DPO`). **Instructors are categorically denied access** to modify global or per-exam retention schedules. Conversely, **the DPO role enforces retention governance but DOES NOT grant media playback or download permissions**; access to watch or export recordings requires separate course assignment or explicit appeal authorization.
4. **Constrained Per-Exam Overrides:** Per-exam overrides (`exams.retention_period_days`) may be configured only by authorized administrators and must be strictly validated against DPO-ratified institutional bounds (`SYSTEM_MIN_RETENTION_DAYS <= retention_period_days <= SYSTEM_MAX_RETENTION_DAYS`). Attempts to set retention outside these bounds fail with `HTTP 422 Unprocessable Entity`.

#### 1.6.3 Legal-Hold Mechanics & Justification (Rule 5)
5. **Legal-Hold Handling:** When an examinee lodges a formal grade appeal, academic grievance, integrity dispute, or subject access request, an authorized Administrator or DPO flags `legal_hold = TRUE` on `exam_recordings` via `POST /api/v1/admin/recordings/:id/legal-hold`. A mandatory textual legal justification (`hold_reason`) is required and logged. While `legal_hold = TRUE`, automated retention cleanup workers **strictly bypass the recording**, regardless of whether `NOW() > retention_expiration`. Releasing a legal hold (`DELETE /api/v1/admin/recordings/:id/legal-hold`) requires administrative authentication, a mandatory justification, and an append-only log entry in `audit_logs`.

#### 1.6.4 Idempotent 3-Tier Deletion Lifecycle & Metadata Preservation (Rules 6 & 7)
6. **Idempotent 3-Tier Deletion Lifecycle:** When `NOW() > retention_expiration` AND `legal_hold = FALSE` AND `recording_status != 'DELETED'`:
   - **Tier 1 (Physical Media Unlink):** All binary media files stored in the private vault (intermediate `.chk` chunks, assembled `.webm` video, and temporary remuxing files) are permanently unlinked from disk (`fs.unlink()`) or purged via object storage APIs (`DeleteObjects`). Unlinking is idempotent; missing files do not halt the deletion transaction.
   - **Tier 2 (Relational Status Transition):** The recording row in `exam_recordings` transitions to `recording_status = 'DELETED'`, `is_playable = FALSE`, and `updated_at = NOW()`.
   - **Tier 3 (Chunk Record Purge):** Relational rows in `recording_chunks` are permanently deleted (`DELETE FROM recording_chunks WHERE recording_id = $id`).
7. **Metadata Preservation & Scrubbing Boundary:** 
   - Sensitive storage pointers are completely erased: `exam_recordings.storage_path` is updated to `NULL`.
   - To satisfy statutory institutional accountability requirements (demonstrating that an exam was monitored and subsequently purged per policy), the platform preserves a stripped, non-identifying relational shell: `id`, `attempt_id`, `student_id`, `exam_id`, `created_at`, `finalized_at`, `purged_at = NOW()`, and the final manifest SHA-256 digest (`final_composite_sha256`). No media bytes or playable paths remain.

#### 1.6.5 Rolling Backup Lifecycles, Audit Schedules & Deletion Verification (Rules 8, 9 & 10)
8. **Disaster Recovery Backup Rolling Cycles:** Encrypted database and storage snapshots follow rolling expiration lifecycles (e.g., illustrative 14-day rolling cycle). Primary media unlinked from the live vault is not actively pruned from existing append-only backup snapshots; instead, backup data automatically rolls off and is overwritten as older snapshot tiers age out per institutional backup policy.
9. **Separate Statutory Audit Preservation:** Audit log tables (`audit_logs`, `video_playback_audits`, and `recording_cleanup_audits`) are governed by separate statutory examination archive schedules (e.g., illustrative 1 to 5 years, subject to institutional charter). Audit trails prove that recordings existed, who accessed them, and when they were destroyed, without retaining the sensitive video media.
10. **Deletion Verification & Append-Only Auditing:** Every deletion executed by automated cleanup workers or administrators is verified and recorded into `recording_cleanup_audits` (`recording_id`, `storage_path`, `reason = 'RETENTION_SCHEDULED_PURGE'`, `reclaimed_bytes`, `deleted_at`). This table is protected by PostgreSQL rules (`ON UPDATE/DELETE DO INSTEAD NOTHING`) and restricted database roles, providing application-level tamper resistance (bounded by superuser access).

#### 1.6.6 Concurrency-Safe Cleanup & Double-Check Pattern
- Active uploads and finalization hold `lease_expires_at` in PostgreSQL (`+ 2 minutes` per chunk).
- Cleanup workers hold a distributed advisory lock (`pg_try_advisory_lock(hashtext('recording_cleanup'))`) to ensure only one cleaner runs globally.
- For each candidate file on disk, cleanup enforces:
  1. **Active Session Guard:** If `exam_recordings.recording_status` is `INITIATED` or `UPLOADING` and `lease_expires_at >= NOW()`, skip immediately.
  2. **Mandatory 2-Hour Recovery Grace Period:** Staging files and unreferenced chunks must be at least 2 hours older than the session expiration timestamp before removal.
  3. **Advisory-Locked Double-Check:** Before unlinking, the worker opens an isolated SQL transaction and acquires `SELECT pg_advisory_xact_lock(hashtext(:recording_id::text), :chunk_index)`. Under this lock, the worker queries `recording_chunks` and `exam_recordings`. Only if the file remains uncommitted, unreferenced, and eligible is it unlinked.
  4. Unlinking is logged to `recording_cleanup_audits` and the transaction commits.

### 1.7 Separate Upload Lifecycle vs. Media Validation Tier
`recording_status` tracks binary pipeline state (`INITIATED`, `UPLOADING`, `FINALIZING`, `FINALIZING_RETRY`, `COMPLETED`, `FAILED`, `EXPIRED`, `ABANDONED`, `DELETED`), while `validation_tier` tracks passive inspection findings (`AVAILABLE`, `AVAILABLE_WITH_WARNING`, `QUARANTINED_TECHNICAL_VALIDATION`, `UNAVAILABLE_CORRUPTED`). They are distinct database fields.

### 1.8 Playback Revocation Latency, Failure Domains & Fail-Closed Semantics
PostgreSQL is the single source of truth for permissions. The Transactional Outbox pattern guarantees at-least-once invalidation delivery to Redis with idempotent consumer processing. 

- **Target Latency vs. Tested Latency:** The system establishes an **UNVERIFIED engineering target** of revoking active video streams within $\le 5\text{ seconds}$. This is an architectural performance objective, **NOT a tested or mathematically proven guarantee**. Code-level latency verification and empirical benchmarking are scheduled for Phase 6.5 and Phase 8.
- **Cache Invalidation Propagation:** Invalidation events committed to `authorization_outbox` are read by an outbox poller (500 ms interval) and published to Redis via Pub/Sub and direct key eviction (`DEL playback_sessions:{session_id}`).
- **Maximum Cache Staleness:** In the worst-case scenario where Redis invalidation messages drop or worker execution is delayed, unauthorized stream continuation is strictly bounded by the **60-second fallback cache TTL**.
- **Active Stream Slicing:** HTML5 players issue HTTP Range requests for 256KB–1MB chunks every 1–3 seconds. On every Range request, the proxy verifies permissions against Redis. Revocation destroys the in-flight TCP socket (`res.destroy()`) and halts streaming.
- **Redis Failure Behavior:** If Redis is down, proxy queries PostgreSQL (`recording_access_grants` + `exams.instructor_id`) under `READ COMMITTED` with monotonic `token_version` check.
- **PostgreSQL Failure Behavior & Fail-Closed Rule:** If PostgreSQL is unreachable or times out (> 500 ms), **AUTHORIZATION FAILS CLOSED**. The proxy immediately terminates streaming and returns `HTTP 503 Service Unavailable` or `HTTP 403 Forbidden`. The platform **never** streams video bytes when access rights cannot be confirmed.

---

## 2. Complete Recording Lifecycle Sequence Diagrams

### 2.1 Browser Permission Request (Camera & Mic)
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant ClientApp as React Client
    participant Navigator as Browser MediaDevices API

    Note over Student,ClientApp: Pre-Exam Briefing & Informed Consent Acknowledged
    ClientApp->>Navigator: navigator.mediaDevices.getUserMedia({video: {width: 640, height: 480, frameRate: 15}, audio: {echoCancellation: true}})
    alt Student Grants Permission
        Navigator-->>ClientApp: MediaStream (Active Video & Audio Tracks)
        ClientApp->>ClientApp: Verify both tracks are present & unmuted
        ClientApp->>ClientApp: Render live local preview mirror & audio VU meter
        ClientApp->>Student: Enable "Launch Examination" Button
    else Student Denies Permission
        Navigator-->>ClientApp: NotAllowedError / PermissionDenied
        ClientApp->>Student: Block exam launch; render hardware diagnostic instructions
        Note over ClientApp: Student may proceed only if recording_exempt = true
    end
```

### 2.2 Starting Audio/Video Capture & Student Notification
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant ClientApp as React Client
    participant MediaRecorder as Browser MediaRecorder API
    participant UI as React UI Component

    ClientApp->>MediaRecorder: new MediaRecorder(stream, {mimeType: 'video/webm;codecs=vp8,opus'})
    ClientApp->>MediaRecorder: MediaRecorder.start(10000) [10-Second Timeslice]
    ClientApp->>UI: Render Persistent Badge: ● REC [VIDEO + AUDIO]
    ClientApp->>UI: Mount Active Mic VU Meter & Camera Status Indicator
    UI-->>Student: Clear, unambiguous visual notice of ongoing active recording
```

### 2.3 Chunk Creation and Slicing (10-Second Timeslices)
```mermaid
sequenceDiagram
    autonumber
    participant MediaRecorder as Browser MediaRecorder API
    participant ClientBuffer as IndexedDB Local Buffer
    participant Uploader as Upload Queue Manager

    loop Every 10 Seconds
        MediaRecorder->>MediaRecorder: timeslice event: ondataavailable(e.data)
        MediaRecorder->>ClientBuffer: Store binary Blob in IndexedDB: (recording_id, chunk_index, blob, status='PENDING')
        ClientBuffer-->>Uploader: Trigger queue worker for chunk_index k
    end
```

### 2.4 Chunk Upload (Multi-Stage Recoverable Acceptance Pipeline)
```mermaid
sequenceDiagram
    autonumber
    participant Uploader as Client Uploader
    participant API as Ingestion Endpoint
    participant Storage as Storage Driver (Local / S3)
    participant DB as PostgreSQL Database

    Uploader->>Uploader: Calculate diagnostic SHA-256 over Blob (Optional)
    Uploader->>API: PUT /api/v1/recordings/:id/chunks/:k (Binary Payload + Optional X-Client-Checksum Header)
    Note over API: Step 1: Verify Upload Session Token & Attempt Binding
    Note over API: Step 2: Enforce Limit (Size <= 10MB)
    Note over API: Step 3: Stream to Unique Temporary Staging File & Compute Authoritative Server SHA-256
    API->>Storage: Pipe bytes to /staging/chunk_k_upload_uuid.part
    Storage-->>API: Stream Complete & server_sha256 Calculated
    alt X-Client-Checksum Header Malformed (Not 64-char hex)
        API-->>Uploader: HTTP 400 Bad Request (INVALID_HEADER_SYNTAX)
    else X-Client-Checksum Valid But Differs from server_sha256
        Note over API: Step 4: Log DIAGNOSTIC_CHECKSUM_MISMATCH warning (server_sha256 remains authoritative)
    end
    Note over API,DB: Step 5: Acquire Per-Chunk Advisory Lock & Pre-Check
    API->>DB: BEGIN TRANSACTION; SELECT pg_advisory_xact_lock(hashtext(recording_id), chunk_index);
    API->>DB: SELECT server_verified_checksum FROM recording_chunks WHERE recording_id = $1 AND chunk_index = $2;
    alt Hash Matches Existing (Duplicate Concurrent/Retry Upload)
        API->>Storage: Unlink unique staging .part file
        API->>DB: COMMIT TRANSACTION (Releases lock)
        API-->>Uploader: HTTP 200 OK (Idempotent Ack)
    else Hash Conflicts (Conflicting Concurrent Upload)
        API->>Storage: Unlink unique staging .part file
        Note over API: Log MEDIA_CHUNK_CONFLICT in audit_logs
        API->>DB: COMMIT TRANSACTION (Releases lock)
        API-->>Uploader: HTTP 409 Conflict (Rejection; Existing Immutable Chunk Preserved)
    else New Valid Chunk
        Note over Storage: Filesystem Durability Phase
        API->>Storage: Step 6a: fsync(fd) [Flush file data to disk]
        API->>Storage: Step 6b: Atomic Rename (/staging/...part -> /chunks/chunk_k.chk)
        API->>Storage: Step 6c: fsync(parent_dir_fd) [Flush directory entry to disk]
        Storage-->>API: Durably Persisted on Physical Media
        Note over DB: SQL Transaction Commit Phase
        API->>DB: Step 7: INSERT INTO recording_chunks (server_verified_checksum=server_sha256, client_declared_checksum)
        API->>DB: UPDATE exam_recordings SET lease_expires_at = NOW() + INTERVAL '2 minutes'
        API->>DB: COMMIT TRANSACTION (Releases advisory lock)
        DB-->>API: Relational Metadata Committed
        API-->>Uploader: HTTP 200 OK (Committed)
        Uploader->>Uploader: Delete chunk from IndexedDB buffer
    end
```

### 2.5 Failed Upload and Exponential Retry
```mermaid
sequenceDiagram
    autonumber
    participant Uploader as Client Uploader
    participant API as Ingestion Endpoint
    participant Buffer as Client IndexedDB

    Uploader->>API: PUT /api/v1/recordings/:id/chunks/:k
    API--xUploader: Network Timeout / Connection Reset
    Uploader->>Buffer: Mark chunk_k status = 'RETRY_PENDING'
    Uploader->>Uploader: Backoff: delay = min(30s, 2^retry_count * 1000ms) + jitter
    Note over Uploader: Wait backoff interval
    Uploader->>API: PUT /api/v1/recordings/:id/chunks/:k (Retry Attempt #1)
    API-->>Uploader: HTTP 200 OK (Success)
    Uploader->>Buffer: DELETE chunk_k from IndexedDB
```

### 2.6 IndexedDB Backlog Recovery Upon Reconnect
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant Uploader as Client Uploader
    participant Buffer as Client IndexedDB
    participant API as Ingestion Endpoint

    Note over Student,Uploader: Student reconnects after 45-second network drop
    Uploader->>Buffer: Query all records WHERE status IN ('PENDING', 'RETRY_PENDING') ORDER BY chunk_index ASC
    Buffer-->>Uploader: Backlog List: [Chunk 4, Chunk 5, Chunk 6]
    loop For Each Backlog Chunk
        Uploader->>API: PUT /api/v1/recordings/:id/chunks/:index
        API-->>Uploader: HTTP 200 OK
        Uploader->>Buffer: DELETE Chunk from IndexedDB
    end
    Uploader->>Uploader: Backlog fully drained; resume standard 10s streaming
```

### 2.7 Client Stop Signal & Server Reconcilement
```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser
    participant ClientApp as React Client
    participant API as Ingestion Endpoint
    participant DB as PostgreSQL Database

    Note over Student,ClientApp: Exam Submitted (or Timer Expired)
    ClientApp->>ClientApp: Stop MediaRecorder capture; flush final partial chunk
    ClientApp->>API: POST /api/v1/recordings/:id/stop (total_chunks_expected: 36, final_chunk_index: 35, reason: 'STUDENT_SUBMIT')
    API->>DB: UPDATE exam_recordings SET total_chunks_expected = 36 WHERE id = $1
    API->>DB: SELECT COUNT(*) FROM recording_chunks WHERE recording_id = $1 AND chunk_index BETWEEN 0 AND 35
    DB-->>API: Count = 36 (All Chunks Present)
    API->>DB: Acquire Exclusive Lock (SELECT ... FOR UPDATE) & UPDATE recording_status = 'FINALIZING', lease_expires_at = NOW() + 5m
    DB-->>API: Status FINALIZING Committed
    API-->>ClientApp: HTTP 200 OK (Finalization Initiated)
```

### 2.8 Recording Finalization, Remuxing & Sandboxed Inspection
```mermaid
sequenceDiagram
    autonumber
    participant Worker as Finalization Worker
    participant Storage as Storage Driver
    participant Sandbox as Sandboxed ffprobe
    participant DB as PostgreSQL Database

    Worker->>Storage: Concatenate chunks 0..N-1 in monotonic sequence to assembly.webm
    Worker->>Storage: Execute ffmpeg -f webm -i assembly.webm -c copy output_normalized.webm (Rebuild EBML headers)
    Storage-->>Worker: Normalized Container Produced
    Worker->>Sandbox: Execute ffprobe on RAM tmpfs mount (execFile, --net=none, media-sandbox user)
    Sandbox-->>Worker: Parsed Stream Timestamps & Opus Packet Durations
    Worker->>Worker: Evaluate 7-Condition Decision Table (Initial offset, duration delta, regression drift slope)
    Worker->>Storage: Calculate Server Composite SHA-256 over output_normalized.webm
    Worker->>DB: UPDATE exam_recordings SET recording_status = 'COMPLETED', validation_tier = 'AVAILABLE', is_playable = TRUE, composite_sha256 = $hash, duration_seconds = $dur
    Worker->>Storage: Unlink intermediate chunk files 0..N-1
    DB-->>Worker: Finalized & Committed
```

### 2.9 Private Playback Authorization & Session Token Issuance
```mermaid
sequenceDiagram
    autonumber
    actor Instructor as Course Instructor
    participant Gateway as API Gateway
    participant MediaService as Media Service
    participant DB as PostgreSQL Database
    participant Redis as Redis Cache

    Instructor->>Gateway: POST /api/v1/recordings/:id/playback-session [Bearer JWT]
    Gateway->>MediaService: initPlaybackSession(recording_id, instructor_id)
    MediaService->>DB: SELECT r.*, e.instructor_id FROM exam_recordings r JOIN exams e ON r.exam_id = e.id WHERE r.id = $1
    DB-->>MediaService: Record & Ownership
    Note over MediaService: Ownership Check: e.instructor_id == req.user.id AND r.is_playable == TRUE
    MediaService->>MediaService: Generate Playback Token (bound to session_id, client_ip, user_agent, auth_version, access_type='STREAM')
    MediaService->>Redis: HSET playback_sessions:{session_id} (auth_version, user_id, recording_id) EX 900
    MediaService->>DB: INSERT INTO video_playback_audits (action='STREAM_INITIALIZED', result='SUCCESS')
    DB-->>MediaService: Audited
    MediaService-->>Instructor: HTTP 201 Created (playback_token, stream_url)
```

### 2.10 Authenticated HTTP Range Streaming Proxy
```mermaid
sequenceDiagram
    autonumber
    actor Player as HTML5 Video Player
    participant Proxy as Media Streaming Proxy
    participant Redis as Redis Cache
    participant Vault as Private Media Storage Vault

    Player->>Proxy: GET /api/v1/recordings/:id/stream?token=... (Headers: Range: bytes=0-524287)
    Proxy->>Proxy: Cryptographically verify token signature & expiry
    Proxy->>Redis: HGET playback_sessions:{session_id} auth_version
    Redis-->>Proxy: Valid Session (auth_version matches token)
    Proxy->>Vault: Open ReadStream(storage_path, {start: 0, end: 524287})
    Vault-->>Proxy: Binary Media Slices
    Proxy-->>Player: HTTP 206 Partial Content (Content-Range: bytes 0-524287/18874368, Content-Type: video/webm)
    Note over Player: Browser decodes and renders 512KB slice in RAM
```

### 2.11 Separate Download Authorization (Administrative Elevation)
```mermaid
sequenceDiagram
    autonumber
    actor DPO as Integrity Officer / Dean
    participant Gateway as API Gateway
    participant MediaService as Media Service
    participant DB as PostgreSQL Database
    participant Vault as Private Media Vault

    DPO->>Gateway: GET /api/v1/recordings/:id/download [Bearer JWT + TOTP MFA Token]
    Gateway->>MediaService: downloadRecording(recording_id, user_id)
    MediaService->>DB: SELECT * FROM recording_access_grants WHERE recording_id = $1 AND user_id = $2 AND permission = 'DOWNLOAD' AND is_revoked = FALSE AND expires_at > NOW()
    DB-->>MediaService: Explicit Download Grant Confirmed
    MediaService->>DB: INSERT INTO video_playback_audits (action='DOWNLOAD_SUCCESS', result='SUCCESS')
    DB-->>MediaService: Audited
    MediaService->>Vault: Open Full ReadStream(storage_path)
    Vault-->>MediaService: Binary Stream
    MediaService-->>DPO: HTTP 200 OK (Content-Disposition: attachment; filename="exam_recording_uuid.webm")
```

### 2.12 Permission Revocation During Active Playback
```mermaid
sequenceDiagram
    autonumber
    actor Admin as Academic Department
    participant DB as PostgreSQL Database
    participant OutboxWorker as Outbox Dispatcher
    participant Redis as Redis Cache
    participant Proxy as Streaming Proxy
    actor Instructor as Disconnected Instructor

    Admin->>DB: Reassign Course: UPDATE exams SET instructor_id = $new, access_version = access_version + 1
    DB->>DB: INSERT INTO authorization_outbox (event_type='EXAM_INSTRUCTOR_REASSIGNED', version)
    Note over DB: Committed in Single SQL Transaction

    OutboxWorker->>DB: Read Outbox (SELECT ... FOR UPDATE SKIP LOCKED)
    OutboxWorker->>Redis: DEL playback_sessions:{session_id} & PUBLISH auth_invalidations
    OutboxWorker->>DB: UPDATE authorization_outbox SET processed_at = NOW()

    Note over OutboxWorker,Proxy: Unverified Target Latency <= 5s (Bounded by 60s fallback TTL)
    Instructor->>Proxy: GET /api/v1/recordings/:id/stream (Next Range Request: bytes=1048576-1572863)
    Proxy->>Redis: HGET playback_sessions:{session_id}
    Redis-->>Proxy: Key Missing (Cache Miss / Invalidation Succeeded)
    Proxy->>DB: Query Authoritative State (Timeout <= 500ms)
    alt Authoritative State Shows Revoked / Mismatch
        DB-->>Proxy: Access Revoked / Mismatch
        Proxy->>Proxy: Active TCP Socket Termination: res.destroy()
        Proxy-->>Instructor: HTTP 403 Forbidden (Buffer Halts Immediately)
    else DB Query Fails or Times Out (> 500ms)
        Note over Proxy: FAIL-CLOSED SEMANTICS ENFORCED
        Proxy->>Proxy: Active TCP Socket Termination: res.destroy()
        Proxy-->>Instructor: HTTP 503 Service Unavailable (Refuse Bytes Without Verification)
    end
```

### 2.13 Retention Expiration & Multi-Tier Deletion
```mermaid
sequenceDiagram
    autonumber
    participant Cron as Daily Retention Sweeper
    participant DB as PostgreSQL Database
    participant Storage as Private Media Vault

    Cron->>DB: SELECT id, storage_path FROM exam_recordings WHERE retention_expiration < NOW() AND legal_hold = FALSE AND recording_status != 'DELETED'
    DB-->>Cron: Expired Recordings List
    loop For Each Expired Recording
        Cron->>Storage: unlink(storage_path) [Delete Binary Container]
        Storage-->>Cron: Unlinked
        Cron->>DB: UPDATE exam_recordings SET recording_status = 'DELETED', storage_path = 'DELETED_RETENTION_EXPIRED', updated_at = NOW() WHERE id = $id
        Cron->>DB: INSERT INTO recording_cleanup_audits (recording_id, storage_path, reason, reclaimed_bytes) VALUES (...)
        Cron->>DB: INSERT INTO video_playback_audits (recording_id, action='RETENTION_CHANGE', details='{"result": "PERMANENT_PURGE"}')
    end
    DB-->>Cron: Retention Purge Cycle Committed
```

### 2.14 Safe Orphaned-File Cleanup (Leases, Grace Period & Double-Check)
```mermaid
sequenceDiagram
    autonumber
    participant Sweeper as Background Orphan Sweeper
    participant DB as PostgreSQL Database
    participant Storage as Storage Vault

    Sweeper->>DB: SELECT pg_try_advisory_lock(hashtext('recording_cleanup_worker'))
    DB-->>Sweeper: Lock Granted (Single Worker Running)

    Sweeper->>Storage: Scan staging files (*.part) and abandoned recordings
    Storage-->>Sweeper: Candidate Orphan List

    loop For Each Candidate Abandoned Recording
        Note over Sweeper,DB: Pre-Deletion Transactional Double-Check
        Sweeper->>DB: BEGIN; SELECT recording_status, lease_expires_at FROM exam_recordings WHERE id = $candidate_id FOR UPDATE;
        alt Lease Extended OR Status FINALIZING/COMPLETED
            Note over Sweeper: State Changed! Abort Deletion!
            Sweeper->>DB: ROLLBACK;
        else Still Abandoned (Lease Expired > 2h AND Attempt Finished > 2h past grace)
            Sweeper->>Storage: unlink(candidate_path)
            Storage-->>Sweeper: Unlinked
            Sweeper->>DB: INSERT INTO recording_cleanup_audits (...) VALUES (...)
            Sweeper->>DB: UPDATE exam_recordings SET recording_status = 'ABANDONED', updated_at = NOW() WHERE id = $candidate_id;
            Sweeper->>DB: COMMIT;
        end
    end
    Sweeper->>DB: SELECT pg_advisory_unlock(hashtext('recording_cleanup_worker'))
```

---

## 3. Summary of Sequence Safeguards

| Scenario / Flow | Primary Failure Hazard | Architectural Defense Mechanism |
| :--- | :--- | :--- |
| **A/V Permission** | Student camera/mic blocked | Pre-exam setup blocks attempt launch; accommodation flag bypasses capture without penalty. |
| **Chunk Upload** | Network drop mid-upload | Ephemeral `.part` unlinked; client buffers in `IndexedDB` and retries with exponential backoff. |
| **Exam Submit** | Uploads in transit at submit | Decoupled state machines; `recording_finalization_grace_period_seconds` preserves upload pipeline. |
| **Parser Exploit** | Weaponized container | Sandboxed `ffprobe` execution (`media-sandbox`, `--net=none`, RAM tmpfs, memory/CPU caps). |
| **Revocation Race** | Unauthorized playback continues | Transactional Outbox + Redis invalidation; socket destruction (`res.destroy()`); fail-closed direct DB fallback. |
| **Orphan Sweeper** | Active upload deleted | Active leases (`lease_expires_at`), 2-hour grace period, and transactional double-check under lock. |