# Secure Video & Audio Storage and Access Control Architecture

## 1. Storage Infrastructure Architecture

Webcam video and microphone audio recordings must **NEVER** be stored directly inside the relational database (PostgreSQL). PostgreSQL stores strictly structured metadata, integrity checksums, and storage references. The binary media containers (encapsulating synchronized video and audio) are persisted in a dedicated, private storage repository.

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                          STORAGE ABSTRACTION ARCHITECTURE                              │
├────────────────────────────────────────────────────────────────────────────────────────┤
│                           [Express Application Layer]                                  │
│                                       │                                                │
│                                       ▼                                                │
│                    [IStorageService Interface (Abstraction)]                          │
│                                       │                                                │
│                 ┌─────────────────────┴─────────────────────┐                          │
│                 ▼                                           ▼                          │
│     [LocalDiskStorageDriver]                     [S3CompatibleStorageDriver]           │
│   • Private OS Directory                       • MinIO (Local / On-Prem)               │
│   • Outside Web Document Root                  • AWS S3 / Cloudian                     │
│   • File Permissions: 0700                     • Bucket Policy: Block All Public Access│
│   • Development / Single-Node                  • Production / Multi-Node               │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 1.1 Storage Infrastructure Drivers
- **Option 1: Private Server-Side Filesystem (`LocalDiskStorageDriver`):**
  - Recommended for local development, testing, and single-node instances.
  - Media resides outside the web document root (e.g. `/var/app/storage/recordings/`) with strict POSIX permissions `0700`.
  - Underlying volume is encrypted via OS-level full disk encryption (LUKS on Linux / BitLocker on Windows).
- **Option 2: Private S3-Compatible Object Storage (`S3CompatibleStorageDriver`):**
  - Recommended for multi-node academic production environments using on-premise MinIO or private cloud buckets.
  - Enforces Server-Side Encryption (`SSE-S3` / AES-256), bucket policies blocking 100% public access, and strict IAM access keys.
- **Vendor-Neutral Abstraction:** The Express server interacts with media storage exclusively via the `IStorageService` interface.

---

## 2. Storage Security Controls & Encryption

1. **Encryption in Transit:** All chunk uploads and playback streams enforce **TLS 1.3** (minimum TLS 1.2 with ECDHE cipher suites). Plain HTTP is permanently disabled.
2. **Encryption at Rest:** Storage buckets enforce AES-256 (`SSE-S3` or `SSE-KMS`). Local storage volumes enforce full-disk encryption (LUKS / BitLocker).
3. **Zero Public Access & Document Root Isolation:** Storage buckets and file paths have zero public read permissions. Files are placed outside `/public` or `/static`. Direct URL requests return HTTP 404.
4. **Path Traversal Prevention:** Storage keys are generated strictly from cryptographic UUIDs:
   `storage_key = "recordings/${exam_id}/${attempt_id}/${recording_id}.webm"`
   Client-supplied filenames or relative paths (`../`) are never accepted.

---

## 3. Storage vs. Relational Database Coordination & Durability

### 3.1 Non-Atomic Transaction Coordination Model
> [!IMPORTANT]
> **Absence of Shared Atomic Transactions:**  
> Storage subsystems (POSIX filesystem or S3 object storage) and relational databases (PostgreSQL) operate in independent failure domains. They **do not share a single atomic transaction** (no distributed 2PC/XA transaction manager).
>
> System-wide consistency is achieved via an explicit multi-stage coordination pipeline:
> 1. Ingestion of chunk stream to an ephemeral staging file (`.part`).
> 2. Checksum verification over the received bytes.
> 3. Durability confirmation (`fsync` / object store ACK).
> 4. Atomic rename or object promotion.
> 5. Directory metadata synchronization (where required).
> 6. PostgreSQL relational metadata transaction commit.
> 7. HTTP 200 acknowledgment returned **strictly after** the relational commit succeeds.

### 3.2 Storage Driver Contracts & Durability Guarantees

#### 1. Local Filesystem Driver (`LocalDiskStorageDriver`)
- **Staging and Digesting:** Incoming chunks stream to an ephemeral staging file on the same filesystem mount (`tmp_${recording_id}_${index}_${uuid}.part`). Server independently computes SHA-256.
- **Crash Durability vs. Atomic Visibility:**
  - *Atomic Visibility:* POSIX `rename(old, new)` provides atomic visibility to concurrent readers on the same mount (readers observe either old or new, never a partial file).
  - *Crash Durability Gap:* Atomic rename visibility does **not** guarantee crash durability. Operating system page caches buffer directory entry changes in volatile memory. A crash or power loss right after `rename()` can cause the directory entry to vanish upon reboot even if file blocks reached disk.
- **Seven-Step Ingestion Sequence:**
  1. Write complete staging file.
  2. Verify server-computed SHA-256 digest against client header (reject with 400 on mismatch).
  3. Flush and synchronize file data to physical storage via `fsync()` or `fdatasync()` on the file descriptor.
  4. Close file descriptor.
  5. Atomically rename staging file to final path (`chunks/${index}.chk`) via same-filesystem `rename()`.
  6. On POSIX systems (e.g. Linux ext4/xfs), synchronize the containing directory by executing `fsync()` on the parent directory file descriptor, ensuring the directory entry modification is written to non-volatile storage.
  7. Commit PostgreSQL metadata transaction (`recording_chunks`).
  8. Return HTTP 200 strictly after the database commit completes.
- **Assumptions and Limitations:**
  - *Same Mount Requirement:* Staging and final directories must reside on the exact same mount; cross-device renames (`EXDEV`) fail.
  - *Windows / NTFS Differences:* On Windows/NTFS, directory file descriptors cannot be synchronized via POSIX directory `fsync()`. Durability relies on NTFS journal write-through and OS file flush mechanisms (`FlushFileBuffers`).
  - *Hardware Caches:* True crash durability assumes underlying disk write caches honor flush commands (write barriers enabled, non-volatile or battery-backed cache).

#### 2. S3-Compatible Object Storage Driver (`S3CompatibleStorageDriver`)
- **Distinct Semantics from Filesystems:** Object storage does not provide POSIX filesystem semantics, hard links, or atomic directory renames. Finalization is achieved via atomic single-key `PutObject` acknowledgment or multipart upload completion tokens. Copy-and-delete workflows (`CopyObject` followed by `DeleteObject`) are non-atomic and should be avoided in favor of direct write-to-final-key with client-controlled idempotency.
- **The ETag Checksum Reality:**
  > [!WARNING]
  > **ETag Is Not a Universal SHA-256 or MD5 Digest:**  
  > In S3-compatible APIs, an `ETag` is an opaque provider string. For single-part PUTs without customer encryption, it often represents an MD5 hex string. For multipart uploads, it is formatted as `MD5(part_md5s)-part_count`. When Server-Side Encryption (SSE-KMS) or custom algorithms are used, it is completely opaque and unrelated to content hashes.
  > 
  > The platform **never relies on `ETag` as a SHA-256 integrity digest**. Instead, the server calculates an independent SHA-256 digest over the stream and utilizes provider-supported checksum headers (`x-amz-checksum-sha256`) where supported.

### 3.3 Recovery Across 6 Partial Failure & Crash Modes

| Scenario | Incident Description | Coordination & Recovery Protocol | Client / State Impact |
| :--- | :--- | :--- | :--- |
| **1** | Storage write succeeds, but DB commit fails or throws. | DB transaction rolls back cleanly. The persisted storage file has no DB reference (orphan). The staging `.part` file is unlinked if still present. Server returns `HTTP 500`. A scheduled orphan-cleaner worker unlinks unreferenced storage objects during daily reconciliation. | Client retains chunk in IndexedDB buffer and retries upload. |
| **2** | DB commit succeeds, but network drops before client receives HTTP 200. | Storage file and DB record are both committed. Client times out and resends chunk. Server queries `(recording_id, chunk_index)`, finds identical `server_verified_checksum`, unlinks redundant staging file, and returns idempotent `HTTP 200 OK` without rewriting. | Client marks chunk acknowledged and unlinks from IndexedDB. |
| **3** | Server process crashes mid-write or mid-commit. | Staging `.part` file remains in storage. Uncommitted PostgreSQL transaction is rolled back by database crash recovery. Orphan sweeper purges any `.part` files older than 1 hour upon reboot. | Client connection resets. Client retains chunk in IndexedDB and retries upon server recovery. |
| **4** | Network aborts mid-upload during stream. | Server discards partial payload from memory and unlinks ephemeral `.part` file. Neither storage finalization nor DB transaction executes. Server connection closes. | Client catches socket error, retains chunk in buffer, and retries. |
| **5** | Storage volume is full or storage driver offline. | Storage driver throws `ENOSPC` or connection timeout. Ephemeral `.part` file unlinked. DB transaction is never opened. Server returns `HTTP 507 Insufficient Storage` or `HTTP 503`. | Client pauses upload queue, backs off exponentially, and notifies user. Exam answers continue saving in PostgreSQL. |
| **6** | Incomplete metadata detected (DB row exists but file missing). | Underlying disk corruption or accidental manual deletion occurs. Background reconciliation worker detects `recording_chunks` row pointing to non-existent storage path. | Background watchdog flags record as `CORRUPT_METADATA_RECORD`. Finalization detects missing segment and transitions recording to `FINALIZING_RETRY` or `INCOMPLETE`. |

### 3.4 Safe Retries & Conflict Prevention (No Overwrite Rule)
When an incoming chunk upload arrives for an existing index `(recording_id, chunk_index)`:
- *Identical Hash:* If `existing.server_verified_checksum == server_sha256`, the chunk is already durable. Return `HTTP 200 OK` (idempotent acknowledgment).
- *Conflicting Hash:* If `existing.server_verified_checksum != server_sha256`, reject immediately with `HTTP 409 Conflict`. **Previously accepted chunks are never overwritten**; a high-priority security alert is logged.

### 3.5 Safe Orphan Cleanup, Lease Coordination, and Concurrency Control
To guarantee that background reconciliation workers never delete an active upload, clobber an in-flight assembly, or leave phantom records:

1. **Explicit Upload Lifecycle States:**
   The recording lifecycle enforces seven explicit states:
   - `INITIATED`: Upload session initialized; storage path reserved; lease active.
   - `UPLOADING`: Sequential chunks actively being received and durably written.
   - `FINALIZING`: Examination ended; exclusive lock acquired; stream assembly in progress.
   - `COMPLETED`: Media assembled, normalized, and validated; marked available according to validation tier.
   - `FAILED`: Unrecoverable storage, parser, or infrastructure failure occurred.
   - `EXPIRED`: Student session expired without uploading chunks within the grace window.
   - `ABANDONED`: Upload stalled or student disconnected permanently past timeout thresholds.

2. **Lease and Active Ownership Mechanism:**
   - Every active recording session maintains an authoritative lease column in PostgreSQL: `lease_expires_at TIMESTAMP WITH TIME ZONE`.
   - During active chunk uploads, each accepted chunk automatically extends the lease:
     ```sql
     UPDATE exam_recordings 
     SET lease_expires_at = NOW() + INTERVAL '2 minutes',
         recording_status = 'UPLOADING',
         updated_at = NOW()
     WHERE id = $1 AND recording_status IN ('INITIATED', 'UPLOADING');
     ```
   - An active upload or finalization process holds valid ownership as long as `NOW() < lease_expires_at`.

3. **Coordination with Active Finalization & Independent Lifecycles:**
   - **Independent State Machines:** The examination attempt lifecycle (`exam_attempts`: `NOT_STARTED`, `IN_PROGRESS`, `SUBMITTED`, `AUTO_SUBMITTED`, `ABANDONED`) and recording upload lifecycle (`exam_recordings`: `INITIATED`, `UPLOADING`, `FINALIZING`, `FINALIZING_RETRY`, `COMPLETED`, `FAILED`, `EXPIRED`, `ABANDONED`, `DELETED`) are strictly independent state machines.
   - **Attempt Submission Does Not Make Recordings Eligible for Cleanup:** An exam attempt transitioning to `SUBMITTED` or `AUTO_SUBMITTED` represents the closure of the student's answer submission window. It **does NOT** immediately terminate or abandon the media recording ingestion pipeline, nor does it make media chunks eligible for garbage collection.
   - **Configurable Finalization Grace Period (`recording_finalization_grace_period_seconds`):** Following exam completion (manual submission or timer expiry), the client enters a dedicated recording-finalization window (proposed default: `300 seconds` / `5 minutes`, subject to institutional policy and network benchmarking). During this window, the client stops MediaRecorder capture, flushes remaining IndexedDB buffered chunks, and issues an explicit end-of-recording signal.
   - **Client Capture Termination Signal (`POST /api/recordings/:id/stop`):**
     When the client stops recording, it sends a cryptographically bound payload:
     ```json
     {
       "total_chunks_expected": 36,
       "final_chunk_index": 35,
       "stopped_at": "2026-11-15T14:30:00Z",
       "capture_stop_reason": "STUDENT_SUBMIT"
     }
     ```
   - **Server Determination of Complete Chunk Receipt:**
     - *Fast Path:* Upon receiving the stop signal, the server queries `recording_chunks` for $i \in [0, \text{total\_chunks\_expected}-1]$. If all chunks are committed, the server immediately acquires an exclusive row lock and transitions to `FINALIZING`:
       ```sql
       BEGIN;
       SELECT * FROM exam_recordings WHERE id = $1 FOR UPDATE;
       UPDATE exam_recordings 
       SET recording_status = 'FINALIZING',
           lease_expires_at = NOW() + INTERVAL '5 minutes',
           updated_at = NOW()
       WHERE id = $1;
       COMMIT;
       ```
     - *Degraded Path (Missing Chunks):* If chunks are missing when the stop signal arrives, the server transitions to `FINALIZING_RETRY`, keeping the session alive and awaiting client buffer flushes until `recording_finalization_grace_period_seconds` expires.
     - *Abrupt Browser Disconnect Without Stop Signal:* If the browser closes abruptly without sending the stop signal, the server watchdog detects `NOW() > attempt.expires_at + recording_finalization_grace_period_seconds` and triggers automated finalization across whatever contiguous chunks were successfully committed.
   - While `recording_status = 'FINALIZING'`, chunk upload handlers reject late chunks with `HTTP 409 Conflict`, preventing race conditions during stream concatenation.

4. **Distinguishing Delayed Uploads from Genuine Abandonment:**
   To guarantee that a slow, delayed, or reconnecting student upload is never misclassified or deleted:
   - *Delayed Upload (Active & Eligible for Finalization/Recovery):*
     A recording is actively protected from cleanup if:
     1. It holds an active lease (`NOW() < lease_expires_at`), OR
     2. Upload activity occurred within the active lease window, OR
     3. The associated attempt finished, but elapsed time is within `recording_finalization_grace_period_seconds`, OR
     4. The recording is in `FINALIZING` or `FINALIZING_RETRY` with a recovery watchdog active.
   - *Genuine Abandonment (Eligible for Cleanup):*
     A recording session is classified as genuinely abandoned **only** when all of the following conditions are simultaneously met:
     1. `recording_status IN ('INITIATED', 'UPLOADING')`
     2. `lease_expires_at < NOW() - INTERVAL '2 hours'` (strict 2-hour grace period past lease expiration)
     3. The associated `exam_attempts` completed or expired at least 2 hours ago:  
        `attempt.ended_at < NOW() - INTERVAL '2 hours' - (recording_finalization_grace_period_seconds * INTERVAL '1 second')`
     4. Zero chunk write activity recorded in `recording_chunks` within the past 2 hours.
     5. The recording is NOT currently locked or undergoing active retry.

5. **Manual Administrative Intervention for Unrecovered Finalizations:**
   When automated finalization and client reconnect fail (e.g. permanent client hardware loss or unrecoverable network partition):
   - The recording transitions to `QUARANTINED_TECHNICAL_VALIDATION` with flag `RECOVERY_EXHAUSTED`.
   - In the Administrative Console, authorized administrators and technical reviewers can:
     1. Inspect the exact chunk manifest (e.g. "Chunks 0–14 present, Chunk 15 missing, Chunks 16–20 present").
     2. Trigger a **Force Partial Assembly** action: concatenates and remuxes available contiguous segments (0 to $K-1$), classifies the recording as `AVAILABLE_WITH_WARNING` with an `"INCOMPLETE - MISSING INTERVALS"` badge.
     3. Grant an administrative upload grace extension window to allow the student to reconnect from an alternate network.
     4. Classify the recording as `UNAVAILABLE_CORRUPTED` with mandatory audit reason logging.
   - **Disciplinary Invariance:** Every manual administrative action is recorded in `video_playback_audits`, and technical recording finalization failure never penalizes the student or counts as cheating.

6. **Double-Check Pattern Immediately Prior to Deletion:**
   Background cleanup workers operate under a strict two-stage verification protocol:
   - *Stage 1 (Candidate Identification):* Worker scans for candidate orphan storage objects or abandoned sessions older than grace thresholds.
   - *Stage 2 (Authoritative Re-Check Under Lock):* Immediately prior to invoking filesystem `unlink()` or object storage `DeleteObject`, the worker executes a transactional re-check:
     ```sql
     BEGIN;
     SELECT recording_status, lease_expires_at 
     FROM exam_recordings 
     WHERE id = $1 
     FOR UPDATE;
     
     -- If lease was extended, or status changed to FINALIZING/COMPLETED, ABORT DELETION!
     -- Otherwise, proceed with deletion and log audit row:
     COMMIT;
     ```
   - This eliminates race conditions where an upload resumed or a late finalization job started during the cleanup scan.

7. **Distributed Lock for Cleanup Workers:**
   - Background cleanup workers execute under a PostgreSQL distributed advisory lock to prevent multiple worker instances from running concurrent sweeps:
     ```sql
     SELECT pg_try_advisory_lock(hashtext('recording_cleanup_worker'));
     ```
   - If the lock is not obtained, the worker exits immediately without performing cleanup.

8. **Process Crash Recovery:**
   - If a finalization or upload process crashes while holding state `FINALIZING` or `UPLOADING`, its lease will naturally expire (`NOW() > lease_expires_at`).
   - A dedicated watchdog worker scans for expired leases:
     - Crashed `FINALIZING` sessions with `lease_expires_at < NOW() - INTERVAL '5 minutes'` are transitioned to `FINALIZING_RETRY` (up to 3 attempts) or flagged for administrative investigation.
     - Crashed `UPLOADING` sessions are evaluated for abandonment or recovery upon student reconnect.

8. **Storage Backend Specifics (Local Filesystem vs. Object Storage):**
   - *Local Filesystem:* Ephemeral staging files (`.part`) are purged if file modification time is older than 1 hour. Committed chunk files (`.chk`) are swept only if unreferenced in PostgreSQL and older than 24 hours.
   - *S3 / Object Storage:* Incomplete multipart uploads are automatically aborted via S3 bucket lifecycle rules (`AbortIncompleteMultipartUpload` after 1 day) and explicit backend worker invocation of `AbortMultipartUpload` upon session failure. Unreferenced object keys are cross-referenced against `recording_chunks.storage_path` before deletion.

9. **Cleanup Audit Logging:**
   - Every file deletion performed by cleanup workers is recorded in an append-only audit table (`recording_cleanup_audits`), documenting:
     - `storage_path`, `recording_id`, `chunk_index` (if applicable)
     - `reason` (e.g. `'ORPHAN_STAGING_EXPIRED'`, `'ABANDONED_SESSION_PURGED'`, `'RETENTION_SCHEDULED_PURGE'`)
     - `reclaimed_bytes` and `deleted_at` timestamp.

10. **Handling Database and Storage State Disagreements:**
    - *Storage Object Present, Database Row Missing:* The object is an unreferenced orphan (e.g. from a rolled-back DB transaction). It is preserved for the 24-hour grace window, verified absent from PostgreSQL via read-committed isolation under advisory lock, logged in `recording_cleanup_audits`, and unlinked.
    - *Database Row Present, Storage Object Missing:* The record points to non-existent media (storage volume failure or manual deletion). It is immediately flagged as **`CORRUPT_METADATA_RECORD`**, the recording status transitions to `FAILED` or `UNAVAILABLE_CORRUPTED`, a high-severity alert is dispatched to administrators, and the record is never silently pruned.

---

## 4. Database Metadata Model (PostgreSQL)

```sql
-- Main Examination Recordings Table
CREATE TABLE exam_recordings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL UNIQUE REFERENCES exam_attempts(id) ON DELETE RESTRICT,
    student_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE RESTRICT,
    storage_backend VARCHAR(32) NOT NULL DEFAULT 'LOCAL_DISK', -- 'LOCAL_DISK', 'S3_COMPATIBLE'
    storage_path VARCHAR(512) NOT NULL,
    recording_status VARCHAR(32) NOT NULL DEFAULT 'INITIATED', 
    -- 'INITIATED', 'UPLOADING', 'FINALIZING', 'FINALIZING_RETRY', 'COMPLETED', 'AVAILABLE_WITH_WARNING', 'QUARANTINED_TECHNICAL_VALIDATION', 'UNAVAILABLE_CORRUPTED', 'FAILED', 'EXPIRED', 'ABANDONED', 'DELETED'
    lease_expires_at TIMESTAMP WITH TIME ZONE DEFAULT NOW() + INTERVAL '10 minutes',
    has_audio BOOLEAN NOT NULL DEFAULT TRUE,
    has_video BOOLEAN NOT NULL DEFAULT TRUE,
    started_at TIMESTAMP WITH TIME ZONE,
    ended_at TIMESTAMP WITH TIME ZONE,
    duration_seconds INTEGER,
    mime_type VARCHAR(64) NOT NULL DEFAULT 'video/webm',
    video_codec VARCHAR(64) DEFAULT 'vp8',
    audio_codec VARCHAR(64) DEFAULT 'opus',
    file_size_bytes BIGINT DEFAULT 0,
    chunk_count INTEGER DEFAULT 0,
    integrity_checksum VARCHAR(128), -- Server-calculated composite SHA-256
    is_playable BOOLEAN DEFAULT FALSE,
    retention_expiration TIMESTAMP WITH TIME ZONE NOT NULL,
    legal_hold BOOLEAN DEFAULT FALSE,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Granular Video Chunks Table
CREATE TABLE recording_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recording_id UUID NOT NULL REFERENCES exam_recordings(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    storage_path VARCHAR(512) NOT NULL,
    chunk_size_bytes INTEGER NOT NULL,
    client_declared_checksum VARCHAR(128), -- Diagnostic hash from client header
    server_verified_checksum VARCHAR(128) NOT NULL, -- Authoritative server-computed SHA-256
    checksum_match BOOLEAN NOT NULL DEFAULT TRUE,
    uploaded_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    UNIQUE (recording_id, chunk_index)
);

-- Transactional Authorization Outbox Table
CREATE TABLE authorization_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type VARCHAR(64) NOT NULL, -- 'SESSION_REVOKED', 'USER_ROLE_CHANGED', 'EXAM_INSTRUCTOR_REASSIGNED', 'RECORDING_QUARANTINED'
    aggregate_id VARCHAR(128) NOT NULL, -- user_id, exam_id, recording_id, or session_id
    payload JSONB NOT NULL,
    version BIGINT NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    processed_at TIMESTAMP WITH TIME ZONE,
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
);

-- Cleanup & Reconcilement Audit Table
CREATE TABLE recording_cleanup_audits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recording_id UUID REFERENCES exam_recordings(id) ON DELETE SET NULL,
    storage_path VARCHAR(512) NOT NULL,
    chunk_index INTEGER,
    reason VARCHAR(64) NOT NULL, -- 'ORPHAN_STAGING_EXPIRED', 'ABANDONED_SESSION_PURGED', 'RETENTION_SCHEDULED_PURGE'
    reclaimed_bytes BIGINT NOT NULL DEFAULT 0,
    deleted_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Performance and Query Optimization Indexes
CREATE INDEX idx_recordings_exam_id ON exam_recordings(exam_id);
CREATE INDEX idx_recordings_student_id ON exam_recordings(student_id);
CREATE INDEX idx_recordings_status ON exam_recordings(recording_status);
CREATE INDEX idx_recordings_lease ON exam_recordings(lease_expires_at) WHERE recording_status IN ('INITIATED', 'UPLOADING', 'FINALIZING');
CREATE INDEX idx_recordings_retention ON exam_recordings(retention_expiration) WHERE recording_status != 'DELETED';
CREATE INDEX idx_recording_chunks_lookup ON recording_chunks(recording_id, chunk_index);
CREATE INDEX idx_auth_outbox_unprocessed ON authorization_outbox(created_at) WHERE processed_at IS NULL;
```

---

## 5. Authorized Recording Playback & Granular Permission Matrix

### 5.1 Strict Access Policy & Permission Separation
Access is **denied by default**. Under no circumstances may a student view another student's recording or access raw storage URLs.

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        GRANULAR RECORDING PERMISSIONS MATRIX                           │
├───────────────────────────────┬─────────┬────────────┬─────────────┬───────────────────┤
│ PERMISSION                    │ STUDENT │ INSTRUCTOR │ ADMIN (REG) │ INTEGRITY OFFICER │
├───────────────────────────────┼─────────┼────────────┼─────────────┼───────────────────┤
│ `recordings:metadata:view`    │ ❌ Deny │ ✅ Own Exam│ ⚠️ Audited  │ ✅ Allowed        │
├───────────────────────────────┼─────────┼────────────┼─────────────┼───────────────────┤
│ `recordings:stream`           │ ❌ Deny │ ✅ Own Exam│ ⚠️ Audited  │ ✅ Allowed        │
├───────────────────────────────┼─────────┼────────────┼─────────────┼───────────────────┤
│ `recordings:download`         │ ❌ Deny │ ❌ Deny    │ ❌ Deny     │ ⚠️ Explicit Grant │
├───────────────────────────────┼─────────┼────────────┼─────────────┼───────────────────┤
│ `recordings:delete`           │ ❌ Deny │ ❌ Deny    │ ⚠️ Multi-Sig│ ⚠️ Multi-Sig      │
├───────────────────────────────┼─────────┼────────────┼─────────────┼───────────────────┤
│ `recordings:retention:modify` │ ❌ Deny │ ❌ Deny    │ ⚠️ Legal Hol│ ⚠️ Legal Hold     │
├───────────────────────────────┼─────────┼────────────┼─────────────┼───────────────────┤
│ `recordings:access:manage`    │ ❌ Deny │ ❌ Deny    │ ✅ Allowed  │ ❌ Deny           │
└───────────────────────────────┴─────────┴────────────┴─────────────┴───────────────────┘
```

> [!IMPORTANT]
> **Separation of Streaming and Download:**  
> Playback permission (`recordings:stream`) does **NOT** grant download permission (`recordings:download`). Instructors can inspect synchronized audio and video in their browser via the streaming proxy, but cannot download raw media files to personal workstations. Raw export requires explicit administrative role elevation and generates a distinct, high-severity audit record.

### 5.2 Playback Token Binding & Bounded Revocation Protocol
To allow seeking via HTTP Range requests without opening unauthenticated holes or flooding database audit logs:

#### 1. Playback Token Binding Tuple
When an authorized user initializes a playback session (`POST /api/recordings/:id/playback-session`), the backend verifies permissions and issues an ephemeral, cryptographically signed token bound to:
$$\text{PlaybackToken} = \text{Sign}\Big(\text{recording\_id}, \text{exam\_id}, \text{student\_id}, \text{user\_id}, \text{session\_id}, \text{client\_ip}, \text{user\_agent}, \text{auth\_version}, \text{exp}, \text{nonce}, \text{access\_type}\Big)$$
- **`access_type`:** Strictly distinguishes `'STREAM'` from `'DOWNLOAD'`. A stream token cannot be used to invoke download endpoints.
- **Token Lifetime:** Short-lived (default: `15 minutes`).

#### 2. Revocation Triggers
A playback session is marked revoked upon:
1. **Course Reassignment:** The course instructor is reassigned by the academic department (`exam.instructor_id != req.user.id`).
2. **Administrative Revocation:** An administrator or DPO explicitly terminates active playback sessions.
3. **Account Suspension / Demotion:** The reviewer's account is disabled, suspended, or demoted.
4. **Recording State Change:** The target recording is deleted, placed in quarantine, or removed from active availability.
5. **Token Expiration / Nonce Reuse:** The token expires or fails cryptographic validation.

#### 3. Revocation Propagation, Cache Reconcilement & Bounded Delay
> [!IMPORTANT]
> **Reconciling the 5-Second Target with the 60-Second Cache TTL:**  
> A fundamental tension exists between cache lifetime and revocation latency:
> - **Normal Path (Active Invalidation):** Under normal operations, session revocation broadcasts immediately via Redis pub/sub and deletes the session key (`DEL playback_sessions:{session_id}`), propagating within $\le 100\text{ ms}$. Subsequent HTTP Range requests (issued every 1–3 seconds by HTML5 video players) observe the revocation, delivering a typical delay of $\le 5\text{ seconds}$. This 5-second objective is classified as an **unverified engineering target**.
> - **Degraded Path (Lost Message / Network Partition):** If an active invalidation broadcast is dropped or network partitioned, the local cache retains the authorized state until the cache TTL expires. Therefore, with a 60-second TTL, worst-case revocation latency is **bounded by the 60-second TTL**, not 5 seconds.
> - **Tighter Bound Strategy:** In high-security configurations, the cache TTL may be tuned down to $5–10\text{ seconds}$ to guarantee the 5-second bound even upon message loss, at the cost of higher query load on Redis/PostgreSQL.

1. **Authoritative Persistence & Transactional Outbox Propagation:**
   - **PostgreSQL as Authoritative Source of Truth:** PostgreSQL is the sole authoritative persistence layer for permissions, course assignments, and monotonic version counters (`users.token_version`, `exams.access_version`). Redis serves strictly as an ephemeral, read-through acceleration cache.
   - **Transactional Outbox Pattern (At-Least-Once Delivery):** To eliminate distributed dual-write inconsistency where a database commit succeeds but Redis publish fails, any state change modifying access rights (e.g. instructor reassignment, role change, account suspension, recording quarantine) writes an event to the `authorization_outbox` table **in the exact same relational SQL transaction**. The platform provides **at-least-once delivery** (not exactly-once); events may occasionally be re-delivered upon worker crash or retry.
   - **Completion Condition (Strict Success Ordering):** An outbox event is marked processed (`processed_at = NOW()`) **strictly after** the invalidation operation successfully completes in Redis (via Redis Pub/Sub publication and cache key eviction/update). An event is never marked processed beforehand.
   - **Worker Crash Recovery:** If an outbox worker crashes between executing the Redis invalidation and marking the outbox row processed, the uncommitted outbox row remains `processed_at IS NULL`. On worker restart or failover, the event is re-read and re-published. Because downstream consumers and cache scripts enforce idempotent processing and monotonic version checks, re-delivery is completely harmless.
   - **Retry, Exponential Backoff & Dead-Letter Queue (DLQ):** If Redis is partitioned or throws connection errors, the outbox worker retries with exponential backoff:
     $$\Delta t_{\text{backoff}} = \min(30\text{ s}, \; 2^{\text{retry\_count}} \times 500\text{ ms})$$
     If an event fails after 10 consecutive attempts (`retry_count >= 10`), the row is flagged with a permanent error status (`processed_at = NULL, last_error = 'DLQ_MAX_RETRIES_EXCEEDED'`) and triggers an urgent high-priority administrative alert.
   - **Monotonic Version Guard (Preventing Stale/Out-of-Order Overwrites):** Every outbox event carries a monotonically increasing version number (`version: BIGINT`). The Redis consumer and streaming proxy evaluate incoming versions against the currently known version:
     - If `event.version <= cached_version`: The event is stale or a duplicate and is safely dropped. A stale event can **never demote or lower an authorization version**.
     - If `event.version > cached_version`: The cache key is updated or evicted (`DEL playback_sessions:{session_id}`).
   - **Consistent Read Strategy for Cache Repopulation:** When a cache miss occurs in Redis, the proxy executes a read against PostgreSQL under standard read-committed isolation, fetching the requested record along with its authoritative `auth_version`.
   - **Redis Version-Guarded Write (Atomic Lua Script):** To prevent a race condition where a slow database read of an older version overwrites a fresher outbox invalidation that just committed, cache re-population executes an atomic Redis script (or `WATCH`/multi transaction) that only writes if `fetched_version >= current_redis_version`. If a newer version already exists in Redis, the stale database read is discarded.
   - **Delayed Invalidation Bound:** If Redis invalidation is delayed due to network backoff, active sessions continue checking the token. Revocation latency in this degraded path is strictly **bounded by the 60-second fallback cache TTL**, after which the proxy is forced to re-query PostgreSQL.

2. **Fail-Closed Behavior During Cache / Redis Outage:**
   - If Redis or the session cache is unavailable, the backend **fails closed**:
     - The streaming proxy executes an authoritative fallback query against PostgreSQL with a strict timeout ($\le 500\text{ ms}$).
     - If the database query times out ($> 500\text{ ms}$) or fails to confirm valid authorization, the request is rejected with `HTTP 503 Service Unavailable` or `HTTP 403 Forbidden`.
     - **Under no circumstances does the streaming proxy serve media byte streams when authorization cannot be positively verified.**

3. **Handling Active HTTP Range Transfers & Active Socket Destruction:**
   - HTML5 video playback fetches media via discrete HTTP Range requests (typically 64 KB – 512 KB per slice).
   - *In-Flight Slice:* An active TCP socket transfer of an already-authorized 64 KB slice completes in milliseconds. If an active transfer exceeds 1 MB or is long-lived, the server terminates the socket connection immediately (`res.destroy()`).
   - *Subsequent Slices:* The browser video player issues repeated Range requests as its playback buffer advances. The very next byte-range request receives `HTTP 403 Forbidden`, causing the player buffer to starve and halt playback.

4. **Audit Throttling:**
   - Repetitive 64KB byte-range queries do not generate individual database audit rows. Only session initialization, significant seek jumps ($\ge 60$ seconds), and revocation events are persisted to `video_playback_audits`.

---

## 6. Defensible Audit Logging Architecture

### 6.1 Realistic Immutability Analysis
> [!NOTE]
> **Clarification of Immutability Claims:**  
> A PostgreSQL database rule (`DO INSTEAD NOTHING`) or trigger prevents standard application-level `UPDATE` or `DELETE` queries. However, it does **not** provide cryptographic immutability against database superusers, DBA administrators, or compromised database servers.
>
> **Defensible Security Controls:**
> 1. *Least-Privilege Database Role:* The application connects using a role granted **only `INSERT` and `SELECT`** on the audit tables. `UPDATE`, `DELETE`, `TRUNCATE`, and `ALTER` are explicitly omitted from the SQL `GRANT` statement.
> 2. *Application-Level Append-Only Enforcement:* The application repository layer contains no update or delete methods for audit logs.
> 3. *Tamper-Evidence & External Export:* In production environments, audit events are asynchronously forwarded to a centralized, write-once log collector (WORM storage / Syslog server).

```sql
CREATE TABLE video_playback_audits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recording_id UUID NOT NULL REFERENCES exam_recordings(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    action VARCHAR(32) NOT NULL, -- 'METADATA_VIEW', 'PLAYBACK_SESSION_INIT', 'STREAM_REVOKED', 'DOWNLOAD_ATTEMPT', 'DELETE_ATTEMPT', 'RETENTION_CHANGE'
    result VARCHAR(16) NOT NULL, -- 'SUCCESS', 'DENIED', 'ERROR'
    ip_address INET NOT NULL,
    user_agent TEXT NOT NULL,
    session_token_id UUID,
    details JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Defense-in-depth rules canceling modification attempts
CREATE RULE no_update_playback_audit AS ON UPDATE TO video_playback_audits DO INSTEAD NOTHING;
CREATE RULE no_delete_playback_audit AS ON DELETE TO video_playback_audits DO INSTEAD NOTHING;
```

---

## 7. Retention, Deletion, and Backup Lifecycle

### 7.1 Policy Proposals Subject to Institutional Ratification
All retention windows are **configurable institutional policy parameters**, not legally mandated constants:
- **Configurable Active Media Retention:** Proposed default: **30 to 90 days** post-exam finalization, aligned with the institution's official grade appeal window.
- **Criteria for Institutional Determination:**
  - University Study Regulations (*Regulamin studiów*) grade challenge deadlines.
  - Disciplinary committee scheduling timelines.
  - Data minimization requirements under GDPR Article 5(1)(c).
- **Legal Hold Override:** Setting `legal_hold = true` pauses automated purge routines indefinitely for sessions under formal academic or legal dispute.

### 7.2 Multi-Tier Deletion and Backup Scrubbing
When a recording reaches its approved retention expiration:
1. **Primary Storage Purge:** The primary media container in private storage is deleted via unrecoverable unlink.
2. **Chunk & Cache Purge:** Temporary chunks in scratch storage and intermediate transcode caches are permanently purged.
3. **Backup Lifecycle Reality:**
   - Database and storage backups captured during active retention will contain media archives.
   - These cannot be surgically excised from immutable snapshot tapes/volumes without compromising backup integrity.
   - **Policy:** Backups are subject to an automated backup rotation schedule (e.g. 30-day snapshot expiration). Once the backup cycle completes, the data expires naturally from all backup media.
4. **Retention of Checksums and Metadata:**
   - Even after binary media files are deleted, the metadata row in `exam_recordings` is preserved with `recording_status: 'DELETED'` and `storage_path: NULL`.
   - The server integrity checksum is retained to serve as non-biometric, tamper-evident proof that the examination was authentically completed and recorded.
   - All deletion actions are logged in `video_playback_audits`.
