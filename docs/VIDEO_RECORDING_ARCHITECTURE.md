# Video and Audio Recording Architecture Specification

## 1. System Overview & Approved Recording Scope
This document specifies the authoritative engineering architecture for synchronized **webcam video and microphone audio recording** during examinations on the **Secure Smart Examination Platform**.

In accordance with institutional requirements:
- The platform records synchronized webcam video and microphone audio during active examination sessions.
- Media streams are sliced and uploaded to backend infrastructure in continuous chunks.
- Recordings are stored in private server-side storage and made accessible strictly to the assigned instructor and authorized administrators.
- The platform strictly enforces **separation between playback and download permissions**.
- **Prohibited Capabilities:** The platform executes **zero voice recognition, speaker identification, acoustic voice biometrics, emotion recognition from voice, automatic transcription, natural language speech analysis, or automated cheating conclusions based on audio or video.**

---

## 2. Browser Recording Architecture & MediaRecorder Realities

### 2.1 Media Stream Capture & Audio/Video Constraints
The browser captures synchronized media streams via `navigator.mediaDevices.getUserMedia()`:
```javascript
const constraints = {
  video: {
    width: { ideal: 640, max: 1280 },
    height: { ideal: 480, max: 720 },
    frameRate: { ideal: 15, max: 24 }
  },
  audio: {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  }
};
```
- **Codec Negotiation Sequence:** Tested in priority sequence via `MediaRecorder.isTypeSupported()`:
  1. `video/webm;codecs=vp8,opus` (Primary standard for Chromium / Firefox).
  2. `video/webm;codecs=vp9,opus` (High-compression WebM standard).
  3. `video/mp4;codecs=avc1.42E01E,mp4a.40.2` (Primary standard for Safari / Apple WebKit).
  4. `video/webm` / `video/mp4` (Browser default container fallback).

### 2.2 Critical MediaRecorder Chunk Semantics
> [!IMPORTANT]
> **Variable Container Behavior & Assembly Mandate:**  
> MediaRecorder output is heavily dependent on browser engine (Chromium/Blink, Mozilla/Gecko, Apple/WebKit), requested MIME type, and underlying container encapsulation behavior.
>
> 1. **Header Placement & Fragment Playability:** While initial blobs typically contain container initialization metadata (such as EBML headers for WebM or initialization atoms for MP4), individual blobs emitted by `MediaRecorder.ondataavailable` at timeslice intervals are **not guaranteed to be independently playable** by standard media players or parsers.
> 2. **Session & Sequence Preservation:** Chunks must be preserved in their exact original sequential order and bound strictly to the same recording session ID.
> 3. **Validation of Assembled Media:** The backend finalization pipeline must inspect and validate the actual assembled and normalized media stream, rather than assuming a universal container layout across all client browsers.
> 4. **Empirical Compatibility Verification:** Supported browser and codec combinations must be systematically validated through implementation and end-to-end integration tests (Phase 6.5 and Phase 8) rather than assumed a priori.

### 2.3 Pre-Exam Transparency & Continuous Recording Indicators
1. **Explicit Pre-Exam Disclosure:** Before recording initialization, the student is presented with an unskippable disclosure explaining:
   - That both video and audio are actively recorded.
   - The academic integrity verification purpose.
   - That recordings are uploaded to private server storage.
   - Exactly who can access recordings (assigned instructor and specifically authorized administrators).
   - The retention schedule and legal hold policy.
   - That technical recording failures are handled gracefully and **will not automatically be treated as cheating**.
2. **Persistent In-Exam Indicators:**
   - A persistent visual badge displays in the application header: `● REC [VIDEO + AUDIO]` with an animated red pulse and live timer.
   - An audio input volume meter (RMS visualizer) confirms active microphone capture without audio feedback loop.
   - Silent or unannounced recording activation is strictly prohibited.

---

## 3. Resilient Chunked Upload & Durable Acceptance Architecture

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                      CHUNKED UPLOAD & SERVER INTEGRITY VERIFICATION                    │
├────────────────────────────────────────────────────────────────────────────────────────┤
│  [Browser MediaRecorder] (slices every 10,000 ms)                                      │
│        │                                                                               │
│        ▼                                                                               │
│  [MediaBlob Chunk] ──► [Client SHA-256 (Diagnostic)] ──► [IndexedDB Buffer Queue]     │
│                                                                 │                      │
│                                                                 ▼                      │
│  [HTTP PUT Chunk Upload] (PUT /api/recordings/:id/chunks/:index)                       │
│        │ (Headers: X-Upload-Session-Token, X-Client-SHA256, Content-Type)              │
│        ▼                                                                               │
│  [Backend Ingestion Guard: 7-Step Durable Acceptance Transaction]                      │
│        ├── 1. Cryptographic Token Binding & Attempt Validity Check                     │
│        ├── 2. Enforce Strict Server-Side Limits (Chunk size <= 10MB, rate limit)       │
│        ├── 3. Server Independently Computes SHA-256 Digest over Received Payload      │
│        ├── 4. Diagnostic Hash Comparison (Client Header vs Server SHA-256)             │
│        │      - Mismatch: Return HTTP 400 Bad Request (Transit corruption)             │
│        ├── 5. Idempotent Deduplication & Conflict Check:                               │
│        │      - Chunk exists & server hash matches: Return HTTP 200 OK (Idempotent Ack)│
│        │      - Chunk exists & server hash differs: Return HTTP 409 Conflict (Reject)  │
│        ├── 6. Write Raw Binary to Private Server Storage Vault (fsync / S3 PutObject)  │
│        ├── 7. Commit Metadata Transaction to PostgreSQL (recording_chunks record)      │
│        └── ➔ Return HTTP 200 OK ONLY AFTER STEP 7 COMMITS SUCCESSFULLY                 │
│                                                                                        │
│  [Exam Submission / Grace Watchdog Trigger]                                            │
│        │                                                                               │
│        ▼                                                                               │
│  [Finalize Recording Pipeline] (POST /api/recordings/:id/finalize)                     │
│        ├── 1. Reconcile Chunks (0 to N-1). Missing? ➔ Enter FINALIZING_RETRY           │
│        ├── 2. Sequential Stream Concatenation (Chunknames ordered monotonically)        │
│        ├── 3. Container Remuxing & Stream Normalization (ffmpeg stream copy)           │
│        ├── 4. Sandboxed Container Inspection (ffprobe in isolated unprivileged worker) │
│        ├── 5. A/V Stream Alignment & Duration Sync Verification                        │
│        ├── 6. Calculate Final Recording SHA-256 Integrity Baseline                     │
│        └── 7. Transition Status: FINALIZING ──► AVAILABLE (or INCOMPLETE/QUARANTINED)  │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 3.1 Distributed Storage and Database Transaction Coordination
> [!IMPORTANT]
> **Non-Atomic Transaction Reality:**  
> Filesystem / object storage and PostgreSQL reside in separate architectural domains and **do not participate in a single atomic transaction** (absence of distributed 2PC/XA). Distributed consistency is achieved through an explicit multi-stage coordination pipeline combining temporary staging files, storage durability confirmation, atomic finalization, strict metadata commit ordering, and automated background reconciliation.

#### 1. The 7-Step Chunk Acceptance Pipeline
1. **Step 1: Authorization & Token Verification:**
   - Authenticate student session and validate `X-Upload-Session-Token`.
   - Verify `attempt.student_id == req.user.id`, `attempt.status == 'IN_PROGRESS'`, and `NOW() <= attempt.expires_at + 15s`.
   - Verify `recording.status IN ('CREATED', 'RECORDING', 'UPLOADING')`.
2. **Step 2: Server-Side Limit Enforcement:**
   - Enforce maximum chunk size cap (`<= 10 MB`).
   - Enforce upload rate limit (`<= 60 requests/minute` per session).
3. **Step 3: Independent Server Digest Computation & Staging:**
   - Server streams incoming payload to an ephemeral temporary staging file (`tmp_${recording_id}_${chunk_index}_${uuid}.part`) on the same filesystem mount and computes `server_sha256 = crypto.createHash('sha256').update(chunkBuffer).digest('hex')`.
4. **Step 4: Diagnostic Hash Verification:**
   - If client supplied `X-Client-SHA256`, compare with `server_sha256`.
   - If hashes differ: reject immediately with `HTTP 400 Bad Request` (payload corrupted in transit). Staging file is unlinked. Client retains chunk in IndexedDB for retry.
5. **Step 5: Safe Deduplication & Conflict Check (No Overwrites):**
   - Query `recording_chunks` for existing `(recording_id, chunk_index)`:
     - **Case A (Identical Chunk / Idempotent Retry):** If existing record exists and `existing.chunk_checksum == server_sha256`, the chunk is already durably stored. Unlink the temporary staging file and return `HTTP 200 OK` immediately without re-writing storage or creating duplicate DB records.
     - **Case B (Conflicting Chunk):** If existing record exists and `existing.chunk_checksum != server_sha256`, unlink temporary staging file and reject immediately with `HTTP 409 Conflict`. **Previously accepted chunks are never overwritten**; log a critical security warning.
6. **Step 6: Storage Durability & Finalization (Driver-Specific Contract):**
   - **Local Filesystem Driver (`LocalDiskStorageDriver`):**
     a. Flush and synchronize file data to disk via `fsync()` / `fdatasync()` on the open file descriptor.
     b. Close file descriptor.
     c. Atomically rename the staging file to its final immutable path (`chunks/${chunk_index}.chk`) via same-filesystem POSIX `rename()`.
     d. Flush and synchronize the containing directory via `fsync()` on the parent directory file descriptor (on POSIX systems where supported) to guarantee that the directory entry modification is committed to non-volatile storage.
   - **Object Storage Driver (`S3CompatibleStorageDriver`):**
     a. Transmit payload stream using provider-supported checksum verification (e.g. `x-amz-checksum-sha256`) or independently calculated SHA-256 digest.
     b. Complete object upload or multipart upload completion. Confirm write durability via API response acknowledgment (do not rely on `ETag` as a generic SHA-256 hash).
7. **Step 7: Commit PostgreSQL Metadata Transaction:**
   - Execute SQL transaction:
     ```sql
     INSERT INTO recording_chunks (
       id, recording_id, chunk_index, storage_path, chunk_size_bytes,
       chunk_checksum, is_client_hash_matched, created_at
     ) VALUES (
       gen_random_uuid(), $1, $2, $3, $4, $5, $6, NOW()
     );
     UPDATE exam_recordings SET status = 'UPLOADING', updated_at = NOW() WHERE id = $1;
     ```
   - **Durability Guarantee:** The backend returns `HTTP 200 OK` **strictly after** the database transaction successfully commits.

### 3.2 Storage Driver Contracts, Durability Guarantees & Crash Recovery

#### 1. Local Filesystem Crash Durability vs. Atomic Visibility
- **Atomic Visibility:** In POSIX, `rename(old, new)` provides atomic visibility to concurrent readers on the same filesystem mount (readers observe either the old path or the new path, never a partial file).
- **Crash Durability:** Atomic visibility does **not** equal crash durability. Operating system page caches buffer directory entry changes in volatile RAM. A system crash, kernel panic, or sudden power interruption occurring immediately after `rename()` can cause the directory entry to be lost on reboot even if file blocks were flushed.
- **Parent Directory Synchronization:** To make a rename crash-durable on POSIX systems (Linux ext4, XFS), the application must open the containing parent directory and execute `fsync()` on the directory file descriptor.
- **Operating System and Filesystem Limitations:**
  - *Same Mount Requirement:* Staging files and final chunk directories must reside on the exact same filesystem mount; cross-device renames (`EXDEV`) fail.
  - *Windows / NTFS Differences:* On Windows/NTFS, directory file descriptors cannot be synchronized via POSIX `fsync()`. Metadata durability relies on NTFS journal write-through and OS file flush mechanisms (`FlushFileBuffers`).
  - *Underlying Hardware Caches:* True crash durability depends on underlying hardware write caches (write barriers or battery-backed cache controllers).

#### 2. Object Storage Integrity & Provider Contracts
- **Distinct Semantics:** Object storage does not provide POSIX filesystem semantics, hard links, or atomic directory renames. Finalization occurs via atomic single-key `PutObject` acknowledgment or multipart upload completion tokens. Copy-and-delete workflows (`CopyObject` followed by `DeleteObject`) are non-atomic and should be avoided in favor of direct write-to-final-key with client-controlled idempotency.
- **The ETag Checksum Reality:**
  > [!WARNING]
  > **ETag Is Not a Universal SHA-256 or MD5 Digest:**  
  > In S3-compatible APIs, an `ETag` is an opaque provider string. For single-part PUTs without customer encryption, it often represents an MD5 hex string. For multipart uploads, it is typically formatted as `MD5(part_md5s)-part_count`. When Server-Side Encryption (SSE-KMS) or custom algorithms are used, it is completely opaque and unrelated to content hashes.
  > 
  > The platform **never relies on `ETag` as a SHA-256 integrity digest**. Instead, the server calculates an independent SHA-256 digest over the stream and utilizes provider-supported checksum headers (`x-amz-checksum-sha256`) where supported.

#### 3. Recovery Across 6 Partial Failure & Crash Scenarios

| Scenario | Incident Description | Coordination & Recovery Protocol | Client / State Impact |
| :--- | :--- | :--- | :--- |
| **A** | Storage write succeeds, but DB commit fails or throws. | DB transaction rolls back cleanly. Final storage file remains in vault without DB pointer (orphan). Staging files (`.part`) are unlinked. Server returns `HTTP 500`. Scheduled orphan-cleaner worker unlinks unreferenced storage objects during daily reconciliation. | Client retains chunk in IndexedDB buffer and retries upload. |
| **B** | DB commit succeeds, but network drops before client receives HTTP 200. | Chunk is safely in storage and metadata is committed. Client times out and resends the chunk. | Step 5 detects identical `server_sha256`, unlinks duplicate staging file, and returns idempotent `HTTP 200 OK`. Client removes chunk from IndexedDB. |
| **C** | Process crashes mid-write or mid-commit. | Staging `.part` file remains on disk/storage. Database transaction is rolled back automatically by PostgreSQL crash recovery. | On reboot/restart, orphan sweeper purges any `.part` files older than 1 hour. Client retries chunk upload upon reconnection. |
| **D** | Network connection aborts mid-upload. | Partial payload stream terminates. Server unlinks ephemeral `.part` file. Storage finalization and DB transaction never execute. | Server connection closes. Client catches network error, keeps chunk in IndexedDB, and retries. |
| **E** | Storage volume is full or storage backend is unreachable. | Storage driver throws `ENOSPC` or connection timeout. Ephemeral `.part` file unlinked. DB transaction never opens. Server returns `HTTP 507 Insufficient Storage` or `HTTP 503`. | Client retains chunk in IndexedDB buffer, pauses queue, and retries with exponential backoff. Admin alerted. Exam answer autosave in PostgreSQL continues. |
| **F** | Incomplete metadata detected (DB row exists but file missing). | Storage volume corruption or accidental file deletion occurs. Reconciliation worker detects `recording_chunks` row pointing to non-existent storage path. | Background watchdog flags record as `CORRUPT_METADATA_RECORD`. Finalization identifies missing chunk and transitions recording to `FINALIZING_RETRY` or `INCOMPLETE`. |

#### 4. Orphan Cleanup Safety, Lease Coordination & Decoupled Lifecycles
To guarantee that background reconciliation workers never delete an active upload, clobber an in-flight assembly, or leave phantom records:
1. **Independent State Machines:** The examination attempt lifecycle (`exam_attempts`) and recording upload lifecycle (`exam_recordings`) are strictly decoupled. An attempt transitioning to `SUBMITTED` or `AUTO_SUBMITTED` closes answer submissions, but **does not** mark the recording abandoned or eligible for cleanup.
2. **Recording Finalization Grace Period (`recording_finalization_grace_period_seconds`):** A dedicated post-exam window (proposed default: `300 seconds` / `5 minutes`, configurable per institutional policy and network benchmarks) allows the client to stop capture, flush buffered chunks from IndexedDB, and send an end-of-recording signal.
3. **Client Capture Termination Signal (`POST /api/recordings/:id/stop`):** Client reports `total_chunks_expected: N`, `final_chunk_index: N-1`, `stopped_at`, and `capture_stop_reason`.
4. **Server Determination of Complete Receipt:**
   - If chunks 0 through $N-1$ are present, server immediately acquires an exclusive row lock (`SELECT ... FOR UPDATE`), transitions to `FINALIZING`, and extends lease (`NOW() + 5 minutes`). Late chunks during finalization receive `HTTP 409 Conflict`.
   - If chunks are missing, server enters `FINALIZING_RETRY` and polls/awaits client backlog flushes until `recording_finalization_grace_period_seconds` expires.
   - If the browser closes abruptly without sending the stop signal, the server watchdog detects `NOW() > attempt.expires_at + recording_finalization_grace_period_seconds` and triggers automated finalization on all received contiguous chunks.
5. **Determination of Genuine Abandonment:** A session is classified as genuinely abandoned **only** when:
   - `status IN ('INITIATED', 'UPLOADING')`
   - `lease_expires_at < NOW() - INTERVAL '2 hours'` (2-hour safety grace window past lease expiration)
   - The associated attempt ended $\ge 2$ hours ago: `attempt.ended_at < NOW() - INTERVAL '2 hours' - (recording_finalization_grace_period_seconds * INTERVAL '1 second')`
   - Zero chunk writes occurred within 2 hours, and no finalization job or retry watchdog is active.
6. **Double-Check Pattern Prior to Deletion:** Background cleanup workers select candidate orphan objects, but re-verify status and lease under `SELECT ... FOR UPDATE` immediately prior to issuing filesystem `unlink()` or S3 `DeleteObject`. If the session was resumed or finalized, deletion is aborted.
7. **Manual Administrative Intervention:** If automated recovery cannot complete, the recording transitions to `QUARANTINED_TECHNICAL_VALIDATION` with flag `RECOVERY_EXHAUSTED`. Administrators can inspect the chunk inventory, trigger **Force Partial Assembly** (classifying as `AVAILABLE_WITH_WARNING` with an incomplete warning badge), grant an upload grace extension, or confirm `UNAVAILABLE_CORRUPTED` with mandatory audit logs. Technical recording failures never penalize the student.
8. **Distributed Lock for Cleanup Workers:** Clustered instances coordinate via PostgreSQL advisory lock (`pg_try_advisory_lock(hashtext('recording_cleanup_worker'))`) ensuring only a single cleanup worker executes.
9. **Process Crash Recovery:** If an upload or finalization process crashes, its lease expires, allowing recovery monitors to re-queue finalization or transition stalled sessions to `FAILED`.
10. **Storage Backend Specifics & Audits:** Ephemeral POSIX `.part` files are purged after 1 hour; unreferenced `.chk` files after 24 hours. For S3, incomplete multipart uploads are aborted via S3 bucket lifecycle rules (`AbortIncompleteMultipartUpload` after 1 day) and explicit backend `AbortMultipartUpload` calls. All deletions are logged in `recording_cleanup_audits`. Missing storage files with DB records are flagged `CORRUPT_METADATA_RECORD` and quarantined rather than pruned.

### 3.3 Authorization Binding & Server-Enforced Limits
Every upload request is cryptographically and relationally bound:
- **Binding Tuple:** `(authenticated_user_id, active_attempt_id, recording_id, upload_session_token)`.
- **Validation Rules:**
  1. Client cannot specify file paths, file extensions, or destination buckets. Storage keys are generated strictly server-side using cryptographically secure UUIDs.
  2. The `upload_session_token` is an ephemeral cryptographically signed token generated at attempt creation.
- **Configurable Limits (Subject to Phase 8 Benchmarking):**
  - **Maximum Chunk Size:** `10 MB` hard cap (target chunk size is ~400 KB – 1.4 MB).
  - **Maximum Total Recording Size:** Configurable target: `500 MB per exam hour`.
  - **Maximum Recording Duration:** `exam.duration_minutes + 15 minutes` grace period.
  - **Upload Rate Limit:** `60 chunk requests per minute` per authenticated session.
  - **Per-User Storage Quota:** Hard cap enforced before attempt initialization.

---

## 4. Safe Browser-Side Buffering Architecture

To recover from temporary network drops without losing recording segments, the client maintains a transient local buffer using `IndexedDB`.

### 4.1 Storage Scope & Operating System Limitations
- **Data Stored:** Only unacknowledged binary chunks awaiting HTTP 200 server acknowledgment are retained in `IndexedDB`.
- **Browser Security Boundary (SOP):** IndexedDB is protected by the browser's Same-Origin Policy (SOP), preventing other websites or cross-origin scripts from reading stored media.
- **Shared OS Profile Limitation:**
  > [!WARNING]
  > **Shared Profile Vulnerability:**  
  > IndexedDB is **NOT** an encrypted operating system vault by default. Any individual with physical access to the student's operating system user profile or browser developer tools can inspect IndexedDB contents.
  >
  > **Engineering Mitigations:**
  > 1. *Ephemeral Lifetime:* Chunks are deleted immediately from IndexedDB upon receiving an HTTP 200 acknowledgment from the server.
  > 2. *Session Termination Purge:* When an examination is submitted, or when the student logs out, the client executes an explicit purge of all object stores associated with that exam attempt.

### 4.2 Storage Quota & Buffer Lifecycle
- **Session Binding:** Buffer records are keyed by `(recording_id, chunk_index)`. Chunks from invalid or expired sessions cannot be retried.
- **Quota Handling (`QuotaExceededError`):** If client browser storage is exhausted, the uploader pauses new buffer writes, drops the lowest-priority diagnostic data, and attempts an immediate network flush of existing buffered chunks. An alert is logged to the server.

---

## 5. Media Assembly, Parser Sandboxing & Finalization Pipeline

### 5.1 Sequential Assembly & Container Normalization
Upon examination completion or finalization trigger:
1. **Contiguity Verification:** The reconciliation worker queries `recording_chunks` for all indices $i \in [0, N-1]$:
   - If any chunk index is missing and the grace window has not expired, the system enters `FINALIZING_RETRY` and signals the client to flush missing segments.
2. **Stream Concatenation:** Contiguous raw binary chunks are concatenated in strict monotonic order into an intermediate assembly file on a secure temporary volume.
3. **Container Remuxing & Normalization:** Because raw concatenation of MediaRecorder clusters can result in non-linear presentation timestamps (PTS) or missing index seek-tables, the backend performs stream normalization:
   ```bash
   # Remux without re-encoding (stream copy) to repair container headers and index tables:
   ffmpeg -f webm -i concat_input.webm -c copy -movflags faststart output_normalized.webm
   ```
   *Stream copy preserves original audio/video data bit-for-bit without lossy transcoding.*

### 5.2 Sandboxed Media Parser Architecture (`ffprobe`)
To prevent maliciously crafted media payloads from compromising the backend infrastructure (e.g. buffer overflows, heap corruption, or arbitrary code execution in media parsing libraries), container inspection is strictly isolated:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        SANDBOXED MEDIA PARSER ARCHITECTURE                             │
├────────────────────────────────────────────────────────────────────────────────────────┤
│  [Node.js Ingestion Service]                                                           │
│        │                                                                               │
│        ▼ (Direct execFile invocation with array arguments; NO shell / no sh -c)        │
│  [Isolated Child Process / Container Sandbox]                                          │
│        ├── OS User: Non-privileged dedicated user (media-sandbox, no shell, no sudo)   │
│        ├── Network Isolation: Strictly disabled (--net=none; zero sockets allowed)     │
│        ├── Filesystem: Read-only root; RAM-backed tmpfs mount for target media only    │
│        │               Zero access to app code, database credentials, or env secrets   │
│        ├── Resource Caps: Hard memory ceiling (256 MB); CPU quota; 20-second timeout   │
│        └── Executable: ffprobe -v error -show_format -show_streams -print_format json  │
│                                                                                        │
│  [Inspection Evaluation Engine]                                                        │
│        ├── Exit Code 0 & Valid Streams ──► Verification Success                        │
│        └── Exit Code != 0 / SIGSEGV / Timeout ──► Transition to QUARANTINED            │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

- **Sandbox Confinement Controls:**
  1. **Non-Privileged Execution:** The parser runs under a dedicated operating system user account (`media-sandbox`) with no administrative privileges, no login shell, and restricted home directory.
  2. **Filesystem Isolation:** The parser has no access to the application source tree, database connection strings, `.env` configuration files, or persistent storage vaults. The input media file is staged in an isolated, temporary, RAM-backed volume (`tmpfs`).
  3. **Zero Network Connectivity:** Network namespaces enforce `--net=none`, preventing SSRF, external socket binds, or data exfiltration.
  4. **Strict Resource Quotas:** Memory is capped at `256 MB` via cgroups/RLIMIT_AS. CPU execution is throttled, and a strict timeout (`20 seconds`) terminates runaway processes with `SIGKILL`.
  5. **No Shell Interpretation:** Process invocation uses `child_process.execFile` with an explicit argument array (`['ffprobe', '-v', 'error', ... , filePath]`). Invoking shell interpreters (`/bin/sh`, `bash`, `cmd.exe`) is **strictly forbidden**, eliminating command injection vulnerabilities.
- **Defensive Error Handling:**
  - Any segmentation fault (`SIGSEGV`), memory abort (`SIGABRT`), abnormal termination, or schema parsing failure immediately halts processing.
  - The recording is assigned status **`QUARANTINED`**.
  - An urgent security alert is dispatched to system administrators. Quarantined media cannot be streamed or downloaded by instructors.

### 5.3 Audio/Video Synchronization & Timestamp Processing

#### 1. Defining Audio/Video Synchronization & Time Base Normalization
Audio/video synchronization defines the temporal alignment between the visual presentation timestamps (PTS) of video frames and the acoustic presentation timestamps (PTS) of corresponding audio samples across the playback timeline.
> [!WARNING]
> **Stream Time Base Disparity & Raw Subtraction Fallacy:**  
> Video and audio streams utilize independent clock time bases (e.g. video time base $1/90000\text{ s}$ or $1/1000\text{ s}$ vs. audio sample clock $1/48000\text{ s}$ or $1/1000\text{ s}$). Directly subtracting raw integer timestamp counters is mathematically invalid.
> 
> All presentation timestamps must be normalized to a common millisecond unit before evaluation:
> $$\text{PTS}_{\text{ms}} = \text{PTS}_{\text{raw}} \times \frac{\text{time\_base.num}}{\text{time\_base.den}} \times 1000$$

#### 2. Rigorous Drift Observation Pairing on a Common Timeline
Video frames (nominal ~15 fps, frame period $\approx 66.7\text{ ms}$) and Opus audio packets (variable duration) do not arrive at identical millisecond timestamps. To avoid comparing unrelated asynchronous samples, the system pairs observations across a unified timeline:
1. **Observation Point Selection:**
   Inspection parses video sync samples (keyframes / I-frames) or uniformly spaced video frames at timestamps $\{t_k\}_{k=1}^K$ across the full duration of the recording.
2. **Temporal Audio Pairing Algorithm:**
   For each sampled video frame at presentation timestamp $t_k = \text{PTS}_{\text{video\_ms}}(k)$, the parser identifies the audio packet $j$ whose active playback interval $[\text{PTS}_{\text{audio\_ms}}(j), \; \text{PTS}_{\text{audio\_ms}}(j) + \text{Duration}_{\text{audio\_ms}}(j)]$ contains $t_k$ (or the closest audio packet if an acoustic gap occurs).
3. **Instantaneous Lip-Sync Skew:**
   The instantaneous temporal skew at observation point $t_k$ is calculated as:
   $$\text{Skew}(t_k) = t_k - \text{PTS}_{\text{audio\_paired\_ms}}(t_k)$$
4. **Linear Regression Drift Slope ($\beta$):**
   Ongoing drift is evaluated across all $K$ paired observations $\{(t_k, \text{Skew}(t_k))\}_{k=1}^K$ using Ordinary Least Squares (OLS) linear regression:
   $$\text{Skew}(t) = \alpha + \beta \cdot t$$
   $$\beta = \frac{\sum_{k=1}^K (t_k - \bar{t})(\text{Skew}(t_k) - \overline{\text{Skew}})}{\sum_{k=1}^K (t_k - \bar{t})^2}$$
   - **Corrected Regression Arithmetic:**
     - Over a 15-minute examination interval ($15 \times 60 = 900\text{ seconds}$), a drift slope of $\beta = 0.5\text{ ms/s}$ produces:
       $$\Delta t_{\text{accumulated}} = 0.5\text{ ms/s} \times 900\text{ s} = \mathbf{450\text{ ms}}$$
     - Over a 1000-second interval, $0.5\text{ ms/s} \times 1000\text{ s} = 500\text{ ms}$. All threshold descriptions and warning classifications are mathematically standardized against the $0.5\text{ ms/s}$ ($\le 450\text{ ms}$ per 15 minutes) baseline.
5. **Distinguishing Persistent Drift from Transient Jitter:**
   - *Persistent Clock Drift:* Evidenced by $|\beta| > 0.5\text{ ms/s}$ ($> 450\text{ ms}$ over 15 minutes) accompanied by a high coefficient of determination ($R^2 \ge 0.7$). This indicates differing physical clock crystals between the webcam sensor and the audio analog-to-digital converter.
   - *Transient Jitter / Frame Drops:* Characterized by a flat regression slope ($|\beta| \le 0.5\text{ ms/s}$) with localized high residuals (isolated spikes in $\text{Skew}(t_k)$ caused by momentary encoder delay under CPU load).
6. **Missing or Irregular Observations & Confidence Bounds:**
   - Chromium and Firefox produce Variable Frame Rate (VFR) video where frame intervals vary.
   - If total valid paired observations $K < 10$, or if observation intervals exhibit gaps $> 60\text{ seconds}$, statistical confidence in the regression slope decreases.
   - The inspection engine tags such recordings as **`LOW_CONFIDENCE_SYNC_ESTIMATE`** and routes them to manual administrative review (`QUARANTINED_TECHNICAL_VALIDATION` or `AVAILABLE_WITH_WARNING`), preventing automated false classification.

#### 3. Five Distinct Synchronization and Integrity Metrics
Synchronization and stream integrity are evaluated during sandboxed inspection (`ffprobe`) across five distinct metrics:
1. **Initial Stream Offset ($\Delta t_{\text{start}}$):**
   The absolute temporal delta between the first valid video frame presentation timestamp and the first valid audio sample presentation timestamp at stream inception:
   $$\Delta t_{\text{start}} = |\text{PTS}_{\text{video\_start\_ms}} - \text{PTS}_{\text{audio\_start\_ms}}| \quad (\text{target: } \le 200\text{ ms})$$
2. **Duration Difference ($\Delta T_{\text{duration}}$):**
   The absolute delta between total video stream duration and total audio stream duration:
   $$\Delta T_{\text{duration}} = |T_{\text{video\_duration\_ms}} - T_{\text{audio\_duration\_ms}}| \quad (\text{target: } \le 1,000\text{ ms})$$
   > [!IMPORTANT]
   > **Duration Difference is an Integrity/Completeness Metric, Not a Sync Failure:**  
   > Audio and video tracks frequently have slightly different overall durations because MediaRecorder starts or stops media capture pipelines with minor millisecond offsets, or drops trailing video frames during browser shutdown while audio continues buffering. A duration delta does **not** imply that the overlapping media was out of sync.
3. **Ongoing Drift Slope ($\beta$):**
   The regression slope of paired skew observations across time. Target: $|\beta| \le 0.5\text{ ms/s}$ ($\le 450\text{ ms}$ accumulated drift over 15 minutes).
4. **Timestamp Discontinuity (Inspected Packet Durations):**
   Gaps or non-monotonic sequence steps within a single stream's timeline:
   - *Video (Variable Frame Rate - VFR):* A discontinuity is flagged only if $\Delta \text{PTS}_{\text{video\_step}} > 500\text{ ms}$ or if timestamps regress ($\Delta \text{PTS} < 0$).
   - *Audio (Opus Flexible Packet Durations):*
     > [!NOTE]
     > **Opus Supports Variable Packet Durations:**  
     > Under RFC 6716, Opus supports frame sizes from 2.5 ms to 60 ms (and multi-frame packets up to 120 ms). MediaRecorder packetization varies dynamically. The system **does not assume fixed 20ms packets**. Instead, `ffprobe` parses the actual packet timestamp (`pkt_pts`) and declared duration (`pkt_duration`). An acoustic discontinuity is flagged when the gap between the end of packet $i$ and start of packet $i+1$ exceeds **$200\text{ ms}$ of unrendered audio**, regardless of packet count.
5. **Recording Completeness:**
   Verification that both requested streams (video and audio) are present in the container, chunk sequence $0$ to $N-1$ is contiguous, and container finalization metadata (EBML/MP4 headers, track durations, index seek-tables) is structurally valid.

#### 4. Distinct Processing Operations: Measuring vs. Remuxing vs. Correcting
The architecture strictly distinguishes three separate media operations:
- **Measuring Synchronization:** Passive, read-only inspection of container and stream metadata using sandboxed `ffprobe` to compute skew, drift, and durations without modifying the file.
- **Remuxing Media Without Re-encoding:** Packaging raw stream bitstreams into a clean container (`ffmpeg -c copy`), reconstructing container headers, seek tables, and interleaved clusters.
  > [!IMPORTANT]
  > **Remuxing Does Not Repair Timing:**  
  > `ffmpeg -c copy` copies encoded packets verbatim. It **does NOT** automatically repair dropped video frames, eliminate acoustic gaps, or fix cumulative clock drift. It merely establishes a structurally valid container format around the existing timestamps.
- **Correcting Timestamps or Media Timing:** Active media stream alteration (e.g. audio resampling, frame duplication, or PTS rewriting). **This is strictly out of scope for the MVP recording pipeline** to preserve evidentiary authenticity.
- **Tool Limitations:** Sandboxed `ffprobe` inspects packet and frame header timestamps. It cannot detect acoustic delay caused by OS microphone drivers or analyze facial lip movement for acoustic-visual correspondence.

#### 5. Tolerances as Benchmark-Dependent Engineering Targets
All numerical limits above are **benchmark-dependent engineering targets**, NOT established empirical results or universal performance guarantees. Final production thresholds must be measured and validated during Phase 8 testing across major browser engines and hardware profiles.

---

## 6. Comprehensive Lifecycle State Machine & Availability Gate

```mermaid
stateDiagram-v2
    [*] --> INITIATED: startExamAttempt()
    INITIATED --> UPLOADING: firstChunkReceived() [Lease extended]
    UPLOADING --> UPLOADING: chunkUploaded() [Lease extended]
    UPLOADING --> FINALIZING: submitExamAttempt() / timerExpiry() [Row lock acquired]
    FINALIZING --> FINALIZING_RETRY: missingChunksDetected() [Grace window active]
    FINALIZING_RETRY --> FINALIZING: clientFlushesMissingChunks()
    FINALIZING_RETRY --> COMPLETED: gracePeriodExpired() [Classify via decision table]
    FINALIZING --> COMPLETED: assembleAndValidate() [Classify via decision table]
    UPLOADING --> ABANDONED: leaseExpiredPastGrace() [Cleanup double-check]
    UPLOADING --> FAILED: unrecoverableStorageError()
    COMPLETED --> DELETED: retentionExpired() / authorizedPurge()
    DELETED --> [*]
```

### 6.1 Deterministic Recording Classification Decision Table
Following media assembly and sandboxed inspection, every recording is evaluated against seven diagnostic conditions and classified into one of four mutually exclusive, deterministic availability tiers.

**Strict Precedence Rule:** `UNAVAILABLE_CORRUPTED` (Priority 1) > `QUARANTINED_TECHNICAL_VALIDATION` (Priority 2) > `AVAILABLE_WITH_WARNING` (Priority 3) > `AVAILABLE` (Priority 4).

| Priority | Classification Status | Diagnostic Condition Criteria | `is_playable` | Student Access | Instructor Access | Administrator / Reviewer Access | Administrative Validation Actions |
| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **1** | **`UNAVAILABLE_CORRUPTED`** | • Contiguity: Irrecoverable gap in chunks 0 to $N-1$ where container cannot parse.<br>• Stream Presence: Missing required video OR audio stream.<br>• Container Validity: `ffprobe` exit code != 0, SIGSEGV, SIGABRT, or timeout.<br>• Duration Difference: > 10,000 ms or invalid headers. | `false` | ❌ Denied | ❌ Denied | ⚠️ Metadata view only; High-severity forensic alert. | Log technical failure; investigate disk/network telemetry; confirm no student cheating penalty. |
| **2** | **`QUARANTINED_TECHNICAL_VALIDATION`** | • Contiguity: All chunks present or minor end-gap, but:<br>• Initial Offset: $\Delta t_{\text{start}} > 1,000\text{ ms}$, OR<br>• Duration Delta: $\Delta T_{\text{duration}} > 3,000\text{ ms}$, OR<br>• Drift Slope: $|\beta| > 1.5\text{ ms/s}$ ($> 1350\text{ ms}$ over 15m), OR<br>• Discontinuities: Severe internal audio/video gap (> 2,000 ms), OR<br>• Confidence: `LOW_CONFIDENCE_SYNC_ESTIMATE` with anomalies. | `false` | ❌ Denied | ❌ Denied | ⚠️ Technical Review Console only (Audited). | Security/System admin manual inspection; determine if technical fault or tamper attempt; release to `AVAILABLE_WITH_WARNING` or confirm `CORRUPTED`. |
| **3** | **`AVAILABLE_WITH_WARNING`** | • Contiguity: Chunks 0 to $N-1$ complete (or partial with `INCOMPLETE` flag).<br>• Stream Presence: Both video and audio present.<br>• Container Validity: Valid container, exit code 0.<br>• Initial Offset: $200\text{ ms} < \Delta t_{\text{start}} \le 1,000\text{ ms}$, OR<br>• Duration Delta: $1,000\text{ ms} < \Delta T_{\text{duration}} \le 3,000\text{ ms}$, OR<br>• Drift Slope: $0.5\text{ ms/s} < |\beta| \le 1.5\text{ ms/s}$ ($450\text{ ms} < \Delta t_{\text{drift}} \le 1350\text{ ms}$ over 15m), OR<br>• Discontinuities: Acoustic gap between $200\text{ ms}$ and $2,000\text{ ms}$. | `true` | ❌ Denied | ✅ Stream Allowed (UI displays persistent `"A/V SYNC ADVISORY"` badge). | ✅ Full metadata & streaming review. | Human instructor review informed by advisory badge; review telemetry correlation. |
| **4** | **`AVAILABLE`** | • Contiguity: Chunks 0 to $N-1$ strictly contiguous.<br>• Stream Presence: Both video and audio present and valid.<br>• Container Validity: Valid container, exit code 0.<br>• Initial Offset: $\Delta t_{\text{start}} \le 200\text{ ms}$.<br>• Duration Delta: $\Delta T_{\text{duration}} \le 1,000\text{ ms}$.<br>• Drift Slope: $|\beta| \le 0.5\text{ ms/s}$ ($\le 450\text{ ms}$ over 15m).<br>• Discontinuities: Zero significant timestamp gaps (audio gap $\le 200\text{ ms}$, video step $\le 500\text{ ms}$). | `true` | ❌ Denied | ✅ Stream Allowed (Standard player). | ✅ Full metadata & streaming review. | Standard grading and review workflow. |

> [!CAUTION]
> **Mandatory Disciplinary Policy:**  
> A technical recording failure, container corruption, or synchronization anomaly **NEVER** constitutes proof of academic dishonesty or cheating. Any technical recording irregularity must be treated as a technical system incident unless independent, corroborating behavioral telemetry provides undeniable proof of misconduct.

### 6.2 State Definitions & Transition Criteria
- **`INITIATED`:** Recording session initialized; camera/mic permissions granted; initial lease active.
- **`UPLOADING`:** Media chunks actively being ingested, verified, and committed; lease continuously extended.
- **`FINALIZING`:** Exam submitted or attempt timer expired; exclusive lock acquired; reconciliation worker assembling stream.
- **`FINALIZING_RETRY`:** Missing chunks detected; system polling client buffer until `finalization_grace_period_seconds` expires.
- **`COMPLETED`:** Media assembled and normalized; classified into one of the four tiers (`AVAILABLE`, `AVAILABLE_WITH_WARNING`, `QUARANTINED_TECHNICAL_VALIDATION`, or `UNAVAILABLE_CORRUPTED`).
- **`FAILED`:** Catastrophic storage or unrecoverable infrastructure failure occurred.
- **`EXPIRED`:** Student attempt expired without chunks uploaded within grace window.
- **`ABANDONED`:** Session stalled with expired lease past 2-hour grace period; swept by cleanup worker.
- **`DELETED`:** Storage files permanently purged upon retention expiry or authorized administrative deletion. Audit record preserved.

### 6.2 Configurable Finalization Recovery Policy
The reconciliation recovery window is controlled by a configurable parameter:
- **`finalization_grace_period_seconds`:** Default: `60 seconds` (configurable up to `300 seconds` for low-bandwidth environments).
- If the browser client is offline when the exam timer expires, the server remains in `FINALIZING_RETRY` for the configured duration before defaulting to `INCOMPLETE`.

---

## 7. Detailed Failure and Recovery Workflows (16 Scenarios)

The platform defines deterministic procedures for all sixteen operational and hardware failure modes:

| Scenario # | Triggering Incident | Immediate System Response | Examination Flow | Academic Integrity Outcome |
| :--- | :--- | :--- | :--- | :--- |
| **1** | Student denies microphone permission. | Pre-exam setup blocks exam launch; diagnostic instructions displayed. | Exam cannot start unless student has approved `recording_exempt` flag. | Technical incident; **not** scored as cheating. |
| **2** | Student denies camera permission. | Pre-exam setup blocks exam launch; diagnostic instructions displayed. | Exam cannot start unless student has approved `recording_exempt` flag. | Technical incident; **not** scored as cheating. |
| **3** | Camera disconnects mid-exam. | Video track terminates; non-blocking alert prompts student reconnection. | Exam continues; answer autosave active; microphone continues recording. | Telemetry logs `CAMERA_DISCONNECTED`; flagged for manual review; **no** auto-fail. |
| **4** | Microphone disconnects mid-exam. | Audio track terminates; non-blocking alert prompts student reconnection. | Exam continues; answer autosave active; camera continues recording. | Telemetry logs `MIC_DISCONNECTED`; flagged for manual review; **no** auto-fail. |
| **5** | Browser crashes during recording. | Chunks uploaded prior to crash are preserved in private storage. | Student re-logs in within window; resumes attempt; new recording segment initialized. | Gap verified against server heartbeat logs; attempt resumes safely. |
| **6** | Internet connection interrupted. | HTTP PUT requests fail; chunks buffer locally in `IndexedDB`. | Exam continues; server countdown timer advances; autosave retries. | Chunks flush automatically upon reconnection. |
| **7** | Browser closed before upload completes. | Chunks remain in local `IndexedDB` on client machine. | On next browser launch, client script checks IndexedDB backlog and flushes. | Server enters `FINALIZING_RETRY`; awaits final chunks during grace period. |
| **8** | Missing chunks at finalization. | Server chunk reconciliation detects missing index (e.g. chunk 3 missing). | Server enters `FINALIZING_RETRY`; requests chunk 3 from client within `finalization_grace_period_seconds`. | If unrecoverable after grace period, transitions to **`INCOMPLETE`** with review badge. |
| **9** | Chunk fails server checksum check. | Payload corrupt in transit; server SHA-256 != client SHA-256. | Server responds with `HTTP 400 Bad Request`; chunk is not committed to DB. | Client re-reads chunk from `IndexedDB` and retries upload. |
| **10** | Recording finalization fails / parser crash. | Assembled file cannot be parsed or container assembly throws SIGSEGV/error. | Recording marked **`QUARANTINED`**; raw chunks preserved. | High-priority administrator alert logged; instructor notified of container quarantine. |
| **11** | Storage full / unavailable. | Backend storage driver returns `HTTP 507 Insufficient Storage`. | Exam answer autosave in PostgreSQL continues; chunk uploads pause. | System admin alerted; attempt marked `STORAGE_OVERFLOW_FLAG`. |
| **12** | Recording quarantined. | Media parser detects malformed container or exploit signature. | Video playback is blocked in instructor UI; raw file isolated. | Admin notified; file isolated for forensic analysis. |
| **13** | Instructor assignment changes. | Dean reassigns course to a different faculty member. | Access token and resource ownership check re-evaluated on next API call. | Previous instructor immediately receives `HTTP 403 Forbidden` on playback. |
| **14** | Admin permission revoked / Instructor reassigned. | User's role or course ownership revoked. | Active playback token invalidated in session cache. Next HTTP Range request checks cache (bounded delay $\le 5$s). Fail-closed if cache offline. | Subsequent HTTP Range byte requests fail with `HTTP 403`; client player halts buffer playback within bounded window. |
| **15** | Retention deadline reached. | Automated daily cleanup cron detects `NOW() > retention_expiration`. | If `legal_hold == false`, primary files and chunk caches are purged. | Status becomes **`DELETED`**; audit record preserved without media files. |
| **16** | Student has approved exemption. | Examinee has verified disability or hardware accommodation. | Pre-exam setup bypasses camera/mic capture; `recording_status: EXEMPT`. | Standard exam taken; risk engine normalizes over active telemetry categories. |
