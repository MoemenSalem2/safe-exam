# Requirements Specification: Secure Smart Examination Platform

## 1. Introduction and Architectural Purpose
This document specifies the authoritative operational architecture, state lifecycles, telemetry integrity mechanisms, synchronized audio/video recording pipeline, and formal risk scoring methodology for the **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring**.

---

## 2. Examination and Attempt Lifecycles

### 2.1 Examination Entity Lifecycle (Administrative)
An examination object created by an instructor moves through three distinct administrative phases:
- **DRAFT:** Exam is being configured; questions and options may be added, edited, or reordered. The exam is completely invisible to students.
- **PUBLISHED:** Exam is locked against structural modifications and visible to enrolled students. Students may start attempts only when `NOW()` falls within `[start_window, end_window]`.
- **CLOSED:** Exam deadline has passed or instructor manually closed the assessment. No new attempts may be initiated. Existing in-progress attempts may continue until their individual timers expire.

```
  ┌─────────┐      publish()      ┌───────────┐      close()      ┌──────────┐
  │  DRAFT  │ ──────────────────► │ PUBLISHED │ ────────────────► │  CLOSED  │
  └─────────┘                     └───────────┘                   └──────────┘
       │                                │                               │
 (Editable)                   (Structure FROZEN)               (No new attempts)
```

### 2.2 Examination Attempt Lifecycle (Student)
Each student attempt follows an authoritative, server-enforced state machine:

```mermaid
stateDiagram-v2
    [*] --> NOT_STARTED: Student Enrolled / Exam Published
    NOT_STARTED --> IN_PROGRESS: startAttempt() [Within Window & Under Attempt Limit]
    IN_PROGRESS --> IN_PROGRESS: saveAnswer() [Authoritative Timer & Ownership Validated]
    IN_PROGRESS --> IN_PROGRESS: logTelemetryBatch() / uploadAudioVideoChunks()
    IN_PROGRESS --> SUBMITTED: submitAttempt() [Manual submission before expires_at]
    IN_PROGRESS --> AUTO_SUBMITTED: timerExpired() [NOW() > expires_at + 15s grace]
    IN_PROGRESS --> ABANDONED: gracePeriodElapsed() [Session severed > 15m past expiry]
    SUBMITTED --> GRADED: executeServerGrading()
    AUTO_SUBMITTED --> GRADED: executeServerGrading()
    ABANDONED --> GRADED: executeServerGrading() [Graded on persisted answers]
    GRADED --> REVIEWED: instructorAudit() [Grade override logged if applicable]
    REVIEWED --> [*]
    GRADED --> [*]
```

### 2.3 Detailed State Transition Table

| Current State | Action / Trigger | Required Conditions | Next State | Server-Side Validation & Concurrency Control |
| :--- | :--- | :--- | :--- | :--- |
| **NOT_STARTED** | `startAttempt()` | Exam is `PUBLISHED`; `start_window <= NOW() <= end_window`; `completed_attempts < max_attempts`; no active attempt exists. | **IN_PROGRESS** | PostgreSQL Partial Unique Index enforces at most one `IN_PROGRESS` attempt per `(exam_id, student_id)`. Computes authoritative `started_at = NOW()` and `expires_at = NOW() + INTERVAL 'duration_minutes'`. Increments `attempt_number`. Initializes recording session. |
| **IN_PROGRESS** | `saveAnswer()` | Attempt is `IN_PROGRESS`; `NOW() <= expires_at + 15s`. | **IN_PROGRESS** | Validates `attempt.student_id == req.user.id`, `attempt.exam_id == question.exam_id`, and `option.question_id == question.id`. Uses optimistic concurrency / timestamp check (`client_timestamp >= existing.updated_at`) to resolve race conditions. |
| **IN_PROGRESS** | `disconnect` | Network disconnect or browser closure. | **IN_PROGRESS** | Attempt remains `IN_PROGRESS` on server. Server timer continues running uninterrupted. Video/audio chunks buffered in client `IndexedDB`. |
| **IN_PROGRESS** | `reconnect` | `NOW() <= expires_at + 15s`. | **IN_PROGRESS** | Returns current attempt state, saved answers, and remaining time (`expires_at - NOW()`). Flushes buffered media and telemetry. |
| **IN_PROGRESS** | `submitAttempt()` | Attempt is `IN_PROGRESS`; `NOW() <= expires_at + 15s`. | **SUBMITTED** | Sets `submitted_at = NOW()`. Flushes final media chunk and telemetry buffer. Locks all answers. Consumes 1 attempt. Finalizes recording. |
| **IN_PROGRESS** | `timerExpiry` | `NOW() > expires_at + 15s`. | **AUTO_SUBMITTED** | Triggered by server watchdog or next incoming student request. Locks answers. Consumes 1 attempt. Initiates recording finalization. |
| **IN_PROGRESS** | `abandonTimeout`| `NOW() > expires_at + 15m` without submit or heartbeat. | **ABANDONED** | Server watchdog closes orphaned attempt. Locks answers as-is. Consumes 1 attempt. |
| **SUBMITTED / AUTO_SUBMITTED / ABANDONED** | `grade()` | Attempt state is terminal (`SUBMITTED`, `AUTO_SUBMITTED`, `ABANDONED`). | **GRADED** | Evaluates answers against database keys. Computes `total_score` and percentage. |
| **GRADED** | `review()` | Instructor audits report; optional grade adjustment. | **REVIEWED** | If score is modified, records `original_score`, `final_score`, `reason`, and `overridden_by_id` in `grade_override_audits`. |

---

## 3. Synchronized Audio/Video Recording and Ingestion Architecture

### 3.1 Media Capture and Codec Specifications
In accordance with the **Approved Recording Policy Addendum**, the platform captures synchronized webcam video and microphone audio:
- **Video:** Resolution 480p/720p, 15 fps.
- **Audio:** Monophonic, 64 kbps, echo-cancellation enabled.
- **Unified Containers:** `video/webm;codecs=vp8,opus` or `video/mp4;codecs=avc1,mp4a`.
- **Audio Restrictions:** Audio is retained strictly for authorized human review. Zero voice recognition, speaker identification, or automated speech analysis is performed.

### 3.2 Chunked Upload, Assembly, & Server Integrity Verification
- Sliced into 10-second chunks client-side via MediaRecorder.
- **Media Chunk Semantics:** MediaRecorder output depends on browser engine, requested MIME type, and container behavior. Individual timeslice blobs are not guaranteed to be independently playable. Chunks must be preserved in original sequential order under the same recording session, with finalization validating the actual assembled media. Browser/codec compatibility must be empirically verified via implementation tests.
- **Non-Atomic Distributed Transaction Model:** Private storage (local disk / S3) and PostgreSQL do not share an atomic transaction. Ingestion coordinates via staging files (`.part`), durable confirmation (`fsync` + parent directory `fsync` on POSIX filesystem / S3 PUT write ACK without ETag hash reliance), atomic rename/promotion, and PostgreSQL metadata commit. Previously accepted chunks are never overwritten (identical hash $\to$ idempotent 200; differing hash $\to$ 409 Conflict).
- **Durable Upload Acceptance Contract (7-Step Transaction):**
  1. Authenticate token and student attempt ownership.
  2. Enforce limits (chunk size $\le 10$ MB, rate limits).
  3. Server independently computes SHA-256 over raw binary payload in staging file.
  4. Compare with diagnostic client header (mismatch $\to$ `HTTP 400 Bad Request`).
  5. Idempotent deduplication and conflict check:
     - Existing chunk with identical server hash $\to$ `HTTP 200 OK` (idempotent ack).
     - Existing chunk with different server hash $\to$ `HTTP 409 Conflict` (rejection; no overwrite).
  6. Flush file descriptor (`fsync`), atomically rename, and synchronize parent directory on POSIX (or verify provider S3 PUT write ACK).
  7. Commit metadata transaction in PostgreSQL (`recording_chunks`).
  *`HTTP 200 OK` is returned strictly after Step 7 commits.*
- **Safe Concurrency & Decoupled Lifecycles:** The exam attempt and recording upload lifecycles are decoupled state machines. Exam submission closes answer inputs, but does not mark recordings abandoned or eligible for cleanup. Following attempt completion, a configurable window (`recording_finalization_grace_period_seconds`, default 300s) allows clients to stop capture, flush IndexedDB buffers, and dispatch an end-of-recording signal (`POST /api/recordings/:id/stop`) reporting `total_chunks_expected`. Active sessions maintain PostgreSQL leases (`lease_expires_at`). Finalization acquires exclusive row locks (`FOR UPDATE`). Cleanup workers coordinate via distributed advisory locks (`pg_try_advisory_lock`), enforce a 2-hour grace period past lease expiry and attempt completion, and execute an immediate transactional double-check under lock prior to unlinking storage objects. Unrecovered sessions enter `QUARANTINED_TECHNICAL_VALIDATION` with flag `RECOVERY_EXHAUSTED` for manual administrative intervention.
- **IndexedDB Buffering:** The client buffers unacknowledged chunks in `IndexedDB` strictly as a transient network retry cache (protected by SOP, but subject to local OS profile access). Chunks are purged immediately upon receiving server HTTP 200 acknowledgment.
- **Sandboxed Normalization & Deterministic Classification:** Recording state transitions: `INITIATED → UPLOADING → FINALIZING → FINALIZING_RETRY → COMPLETED`. Assembled media is normalized via `ffmpeg -c copy` (rebuilding headers/indexes without lossy re-encoding) and inspected in sandboxed `ffprobe` (unprivileged `media-sandbox` user, RAM-backed `tmpfs`, `--net=none`, memory/CPU caps). Audio/video timestamps are normalized to milliseconds. Drift is evaluated by pairing video keyframes with active audio packet intervals, calculating the OLS regression slope ($|\beta| \le 0.5\text{ ms/s}$, which equals $\le 450\text{ ms}$ accumulated drift over 15 minutes / $900\text{ s}$). Opus packet durations are parsed directly from container metadata (RFC 6716 variable frames), flagging acoustic discontinuities when gaps exceed $200\text{ ms}$. Media is deterministically classified with strict precedence: `UNAVAILABLE_CORRUPTED` > `QUARANTINED_TECHNICAL_VALIDATION` > `AVAILABLE_WITH_WARNING` > `AVAILABLE`. Technical recording failure never constitutes proof of cheating.

### 3.3 Authoritative Playback Access & Bounded Revocation Protocol
- **Authoritative Persistence:** PostgreSQL is the sole authoritative persistence layer for permissions and monotonic version counters (`users.token_version`, `exams.access_version`). Redis functions as an ephemeral read-through acceleration cache.
- **Transactional Outbox Pattern (At-Least-Once Delivery):** All permission changes, instructor reassignments, or quarantines insert invalidation events into `authorization_outbox` in the same SQL transaction. Events provide at-least-once delivery; consumers process idempotently. An outbox event is marked processed (`processed_at = NOW()`) strictly after Redis invalidation succeeds. Retries use exponential backoff; dead-letter state is triggered after 10 failures. Cache repopulation executes an atomic Redis Lua script verifying version monotonicity to prevent stale reads from overwriting fresher invalidations.
- **Granular Token Binding & Separation:** Short-lived tokens distinguish `recordings:stream` from `recordings:download`. Students have zero playback access.
- **Bounded Revocation on Range Streaming:** Evaluated on every discrete HTTP Range request. Target $\le 5\text{ seconds}$ unverified engineering target under active Redis invalidation; bounded by fallback 60-second cache TTL upon message drop. In-flight active streams are destroyed (`res.destroy()`) and unconfirmed requests fail closed (HTTP 503/403).

---

## 4. Behavioral Telemetry Architecture

### 4.1 Three-Tier Telemetry Taxonomy
Telemetry data is explicitly separated into three trust tiers to prevent unverified client data from being treated as authoritative proof:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              TELEMETRY DATA TAXONOMY                                   │
├─────────────────────────┬──────────────────────────────┬───────────────────────────────┤
│         TIER 1          │            TIER 2            │            TIER 3             │
│ CLIENT-REPORTED EVENTS  │   SERVER-VERIFIED EVENTS     │  PROCESSED BEHAVIORAL METRICS │
├─────────────────────────┼──────────────────────────────┼───────────────────────────────┤
│ • Origin: Browser DOM / │ • Origin: Server runtime /   │ • Origin: Risk Engine         │
│   MediaPipe Model       │   Database transactions      │ • Trust: DERIVED HEURISTIC    │
│ • Trust: UNTRUSTED /    │ • Trust: AUTHORITATIVE /     │ • Examples:                   │
│   ADVISORY              │   GROUND TRUTH               │   - merged_time_away_seconds  │
│ • Examples:             │ • Examples:                  │   - blur_count_filtered       │
│   - WINDOW_BLUR         │   - ATTEMPT_INITIALIZED      │   - face_absence_ratio        │
│   - TAB_HIDDEN          │   - ANSWER_PERSISTED         │   - question_dwell_outliers   │
│   - CLIPBOARD_COPY      │   - HEARTBEAT_RECEIVED       │   - normalized_risk_score     │
│   - FACE_ABSENT         │   - ATTEMPT_SUBMITTED        │   - factor_breakdown          │
│   - MULTIPLE_FACES      │   - TELEMETRY_STREAM_GAP     │                               │
└─────────────────────────┴──────────────────────────────┴───────────────────────────────┘
```

---

## 5. Formal Behavioral Risk Scoring Methodology

### 5.1 Category Formulation ($S_k$)
Category caps sum strictly to 100:
$$C_{\text{TAB}} + C_{\text{CLIP}} + C_{\text{FACE}} + C_{\text{TIME}} = 35 + 20 + 30 + 15 = \mathbf{100}$$

1. **Tab & Window Score ($S_{\text{TAB}}$):**
   $$S_{\text{TAB}} = \min\left(35, \; \sum_{e \in E_{\text{TAB}}} \left[\text{Severity}(e) \times 2.5\right] + 20 \times \min\left(1.0, \frac{T_{\text{away}}}{0.10 \times T_{\text{exam}} \times 60}\right)\right)$$
   - *Interval Union Merging:* $T_{\text{away}} = |\bigcup I_{\text{away}}|$, merging overlapping blur and visibility intervals.
   - *Micro-blur filter:* $< 1000$ ms blurs have $\text{Severity} = 0.2$.
2. **Clipboard Score ($S_{\text{CLIP}}$):**
   $$S_{\text{CLIP}} = \min\left(20, \; \sum_{e \in E_{\text{CLIP}}} \left[\text{Severity}(e) \times 3.0\right]\right)$$
   - Copy/Cut: $\text{Severity} = 1.0$; Paste: $\text{Severity} = 1.5$.
3. **Face Presence Score ($S_{\text{FACE}}$):**
   $$S_{\text{FACE}} = \min\left(30, \; \sum_{e \in E_{\text{FACE}}} \left[\text{Severity}(e) \times 3.0\right] + 15 \times \min\left(1.0, \frac{T_{\text{absent}}}{0.10 \times T_{\text{exam}} \times 60}\right)\right)$$
   - Absence: $\ge 3$ consecutive seconds; Multi-face: $\ge 2$ consecutive samples.
4. **Timing Analysis Score ($S_{\text{TIME}}$):**
   $$S_{\text{TIME}} = \min\left(15, \; N_{\text{rapid\_anomalies}} \times 2.0 + N_{\text{excessive\_switches}} \times 1.5\right)$$
   - Rapid anomaly: $\ge 50$ words answered in $< 3.0$ seconds. High overall completion speed without anomalies is classified as mastery (0 points).

### 5.2 Non-Additive Cross-Category Coupling
If `CLIPBOARD_COPY` is followed by `WINDOW_BLUR` within 10 seconds, the events represent a correlated sequence. Rather than adding an unconstrained bonus, their severity multipliers are elevated by $1.5\times$ within their respective categories, remaining strictly bounded by $C_{\text{CLIP}}$ and $C_{\text{TAB}}$.

### 5.3 Accommodated / Inactive Categories
When camera monitoring or audio recording is deactivated for accessibility:
$$R_{\text{accommodated}} = \min\left(100, \; \frac{S_{\text{TAB}} + S_{\text{CLIP}} + S_{\text{TIME}}}{70} \times 100\right)$$

### 5.4 Standard Final Score & Risk Bands
$$R = \min\left(100, \; S_{\text{TAB}} + S_{\text{CLIP}} + S_{\text{FACE}} + S_{\text{TIME}}\right)$$
- **LOW ($0 \le R < 30$):** Normal noise. No manual review recommended.
- **MEDIUM ($30 \le R < 70$):** Notable anomalies. Manual review recommended.
- **HIGH ($70 \le R \le 100$):** Extensive anomalies. Prioritized manual review advised.

### 5.5 Mandatory System Disclaimer
> *"The behavioral risk score indicates potentially anomalous telemetry patterns and DOES NOT prove cheating. It is an advisory index intended solely to guide human instructor review."*
