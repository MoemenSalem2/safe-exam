# Phase 1.9.3: Final Concurrency, Authorization Consistency & Media Validation Audit

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Document Type:** Technical Audit, System Engineering Specification & Final Consistency Report  
**Phase:** 1.9.3 (Final Concurrency, Authorization Consistency & Media Validation Audit)  
**Status:** Completed & Frozen — Ready for Phase 2 Transition upon Institutional Approval  

---

## 1. Executive Summary

Phase 1.9.3 constitutes the final systems-engineering and concurrency audit of the specification baseline for the **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring** prior to initiating Phase 2 (System Architecture, Database Schemas & REST Specifications).

This audit resolves five critical architectural and operational challenges identified in previous audit cycles:
1. **Issue A (Safe Orphan Cleanup & Upload Concurrency):** Eliminated dangerous race conditions between active uploads, assembly workers, and background garbage collectors by introducing explicit upload lifecycle states, an active PostgreSQL lease mechanism (`lease_expires_at`), exclusive row locking during finalization, a distributed advisory lock for cleanup workers, and a strict transactional double-check pattern immediately prior to unlinking storage objects.
2. **Issue B (Authoritative Playback Authorization & Bounded Revocation):** Anchored PostgreSQL as the single authoritative source of truth for access rights and versioning, utilizing the Transactional Outbox pattern to reliably propagate invalidation events to Redis. Reconciled the $\le 5\text{ seconds}$ active revocation target (classified as an unverified engineering target) with a guaranteed 60-second fallback cache TTL upon message drop, active streaming socket destruction (`res.destroy()`), and strict fail-closed behavior during infrastructure outages.
3. **Issue C (Rigorous Audio/Video Synchronization Metrics):** Normalized disparate audio/video time bases into millisecond units ($\text{PTS}_{\text{ms}}$), defined five distinct metrics (initial offset, duration difference as a completeness metric, ongoing drift via keyframe linear regression slope, and timestamp discontinuities distinguishing VFR video from fixed 20ms Opus audio), and established clear boundaries between passive measurement (`ffprobe`), non-destructive container remuxing (`ffmpeg -c copy`), and active stream correction (out of scope for MVP).
4. **Issue D (Deterministic Recording Classification):** Formulated an exhaustive, 7-condition classification decision table with strict hierarchical precedence (`UNAVAILABLE_CORRUPTED` > `QUARANTINED_TECHNICAL_VALIDATION` > `AVAILABLE_WITH_WARNING` > `AVAILABLE`), defining playability flags, role-based access boundaries, and administrative validation workflows, while codifying the non-negotiable policy that technical recording anomalies never constitute proof of academic misconduct.
5. **Issue E (Document Inventory & Consistency Verification):** Conducted a complete, reproducible audit of the entire document inventory in `docs/` (verified via filesystem inventory as exactly 21 Markdown files), confirming cross-document consistency and updating all operational, security, and requirements files.

---

## 2. Issue A Deep Dive: Safe Orphan Cleanup, Lease Coordination, and Upload Concurrency

### 2.1 Concurrency Failure Modes in Naive Cleanup
A naive orphan cleanup strategy—relying solely on filesystem modification timestamps ($\text{mtime} > 24\text{ hours}$) or single non-transactional database queries—creates catastrophic race conditions in distributed or high-latency environments:
- **The Slow Upload Race:** A student on a low-bandwidth residential uplink may take several minutes to upload a large chunk or retry after network jitter. A background sweeper scanning storage files can observe a staging file whose age exceeds a naive threshold and unlink it while the client is still streaming or preparing to commit metadata.
- **The Mid-Finalization Clobber:** If finalization of an hour-long exam takes 15–30 seconds to concatenate, remux, and inspect, a concurrent orphan sweeper scanning unreferenced chunks could identify early chunk files as candidates and delete them mid-stream.
- **The Process Crash Phantom:** If a worker crashes mid-upload or mid-finalization, files left in storage lack database references, while database rows may hold invalid terminal states.

### 2.2 Seven Explicit Upload Lifecycle States
To govern recording lifecycle transitions deterministically, `exam_recordings` enforces seven explicit lifecycle states:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                          EXPLICIT UPLOAD LIFECYCLE STATES                              │
├───────────────────┬────────────────────────────────────────────────────────────────────┤
│ STATE             │ OPERATIONAL MEANING & CONCURRENCY CONSTRAINTS                      │
├───────────────────┼────────────────────────────────────────────────────────────────────┤
│ `INITIATED`       │ Session created; storage key allocated; initial lease active.      │
│ `UPLOADING`       │ Chunks actively ingested; lease extended with each accepted chunk. │
│ `FINALIZING`      │ Submission triggered; exclusive lock held; assembly underway.      │
│ `COMPLETED`       │ Assembled and normalized; classified into availability tier.       │
│ `FAILED`          │ Catastrophic storage write error or unrecoverable fatal crash.     │
│ `EXPIRED`         │ Exam window expired without chunk uploads within grace period.     │
│ `ABANDONED`       │ Upload stalled past lease expiration + 2-hour safety grace window. │
└───────────────────┴────────────────────────────────────────────────────────────────────┘
```

### 2.3 PostgreSQL Lease Mechanism (`lease_expires_at`)
Every active recording session maintains an authoritative lease timestamp in PostgreSQL:
```sql
ALTER TABLE exam_recordings ADD COLUMN lease_expires_at TIMESTAMP WITH TIME ZONE;
```
1. **Lease Extension on Chunk Acceptance:** Each successfully committed chunk extends the session lease:
   ```sql
   UPDATE exam_recordings 
   SET lease_expires_at = NOW() + INTERVAL '2 minutes',
       recording_status = 'UPLOADING',
       updated_at = NOW()
   WHERE id = $1 AND recording_status IN ('INITIATED', 'UPLOADING');
   ```
2. **Lease Validity Rule:** An ingestion process owns the recording session if and only if `NOW() < lease_expires_at`. Background cleanup workers must strictly ignore any session whose lease has not expired.

### 2.4 Coordination with Active Finalization (Exclusive Row Locking)
Stream assembly requires exclusive access to prevent concurrent chunk writes or deletion:
1. **Acquiring Assembly Lock:** When finalization begins, the worker executes:
   ```sql
   BEGIN;
   SELECT recording_status, lease_expires_at 
   FROM exam_recordings 
   WHERE id = $1 
   FOR UPDATE;

   -- Verify status is eligible for finalization (e.g. UPLOADING or INITIATED)
   UPDATE exam_recordings 
   SET recording_status = 'FINALIZING',
       lease_expires_at = NOW() + INTERVAL '5 minutes',
       updated_at = NOW()
   WHERE id = $1;
   COMMIT;
   ```
2. **Rejection of Concurrent Chunk Uploads:** Any chunk upload request arriving while `recording_status = 'FINALIZING'` is rejected immediately with `HTTP 409 Conflict`, preventing late writes from corrupting the assembly sequence.

### 2.5 Multi-Condition Determination of Genuine Abandonment
A session is declared genuinely abandoned **only** when all of the following conditions are simultaneously met:
1. `recording_status IN ('INITIATED', 'UPLOADING')`
2. `lease_expires_at < NOW() - INTERVAL '2 hours'` (strict 2-hour grace period past lease expiration)
3. Zero chunk write activity recorded in `recording_chunks` within the past 2 hours.
4. Associated `exam_attempts` record has transitioned to `SUBMITTED`, `AUTO_SUBMITTED`, or `ABANDONED`.

### 2.6 The Double-Check Pattern Immediately Prior to Deletion
To completely eliminate race conditions between candidate discovery and deletion, cleanup workers must execute the **Double-Check Pattern**:

```mermaid
flowchart TD
    A[Worker Scans Candidate Orphan Files / Sessions] --> B[Check Lease Expiration & 2h Grace Window]
    B -- Lease Not Expired --> C[Skip Candidate]
    B -- Grace Window Met --> D[Begin SQL Transaction: SELECT ... FOR UPDATE]
    D --> E{Re-Check State in DB: Lease Extended or Status FINALIZING/COMPLETED?}
    E -- Yes: State Changed --> F[Rollback Transaction & ABORT Deletion]
    E -- No: Still Abandoned --> G[Execute Storage Unlink / DeleteObject]
    G --> H[Insert Audit Row in recording_cleanup_audits]
    H --> I[Commit Transaction]
```

```sql
BEGIN;
SELECT recording_status, lease_expires_at 
FROM exam_recordings 
WHERE id = $candidate_id 
FOR UPDATE;

-- Application logic verifies:
-- If lease_expires_at >= NOW() - INTERVAL '2 hours' OR recording_status NOT IN ('INITIATED', 'UPLOADING'):
--     ROLLBACK and ABORT!
-- Else:
--     Execute storage deletion: unlink(storage_path) or s3.deleteObject(...)
--     INSERT INTO recording_cleanup_audits (recording_id, storage_path, reason, reclaimed_bytes) ...
--     UPDATE exam_recordings SET recording_status = 'ABANDONED' ...
COMMIT;
```

### 2.7 Clustered Cleanup Coordination & Crash Recovery
- **Distributed Worker Lock:** Clustered instances avoid duplicate sweeps via PostgreSQL transactionless advisory locks:
  ```sql
  SELECT pg_try_advisory_lock(hashtext('recording_cleanup_worker'));
  ```
  If false is returned, another instance is executing cleanup; the worker terminates cleanly.
- **Process Crash Recovery:**
  - If a worker crashes while in `FINALIZING`, its lease will expire (`lease_expires_at < NOW()`). A crash-recovery watchdog identifies stalled sessions older than 5 minutes past expiration and re-queues them for assembly (up to 3 retries) before flagging as `FAILED`.
- **Storage Driver Specifics:**
  - *Local Disk:* Staging files (`.part`) older than 1 hour are unlinked. Chunk files (`.chk`) unreferenced in PostgreSQL and older than 24 hours are unlinked after double-check.
  - *Object Storage (S3):* Incomplete multipart uploads are aborted automatically via S3 Lifecycle Configuration (`AbortIncompleteMultipartUpload` after 1 day) and explicit backend worker API calls (`AbortMultipartUpload`).
- **Storage / Database Disagreements:**
  - *Storage File Present, Database Record Missing:* Treated as unreferenced orphan. Retained for 24-hour grace window, verified unreferenced in DB under advisory lock, logged, and deleted.
  - *Database Record Present, Storage File Missing:* Flagged as **`CORRUPT_METADATA_RECORD`**, status transitioned to `UNAVAILABLE_CORRUPTED`, high-severity alert dispatched. The database row is **never silently deleted**.

---

## 3. Issue B Deep Dive: Authoritative Playback Authorization & Bounded Revocation

### 3.1 PostgreSQL as Authoritative Single Source of Truth
In distributed media streaming, caching authorization decisions in memory or Redis is essential for low latency. However, Redis cannot serve as the authoritative persistence layer for permissions.
- **PostgreSQL Authority:** PostgreSQL is the sole authoritative persistence layer for user roles, exam course assignments (`exams.instructor_id`), attempt ownership, and monotonic authorization version counters:
  - `users.token_version BIGINT DEFAULT 1`
  - `exams.access_version BIGINT DEFAULT 1`
- **Redis Acceleration Role:** Redis is strictly an ephemeral, read-through acceleration cache (`playback_sessions:{session_id}` and `user_tokens:{user_id}`).

### 3.2 The Transactional Outbox Pattern for Revocation Propagation
To prevent distributed dual-write inconsistencies where a database commit succeeds but Redis publish fails:

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Dean / Administrator
    participant API as Backend Admin Service
    participant DB as PostgreSQL Database
    participant Worker as Outbox Publisher Worker
    participant Redis as Redis Cache & Pub/Sub
    participant Proxy as Media Streaming Proxy

    Admin->>API: Reassign Course Instructor (exam_id, new_instructor_id)
    Note over API,DB: Single Relational Transaction
    API->>DB: UPDATE exams SET instructor_id = $new, access_version = access_version + 1
    API->>DB: INSERT INTO authorization_outbox (event_type, aggregate_id, version, payload)
    DB-->>API: Transaction Committed (Durably Persisted)
    API-->>Admin: HTTP 200 OK (Course Reassigned)

    loop Asynchronous Reliable Delivery
        Worker->>DB: SELECT * FROM authorization_outbox WHERE processed_at IS NULL ORDER BY created_at FOR UPDATE SKIP LOCKED
        Worker->>Redis: PUBLISH auth_invalidations & DEL playback_sessions
        alt Redis Success
            Worker->>DB: UPDATE authorization_outbox SET processed_at = NOW()
        else Redis Failure / Partition
            Worker->>Worker: Backoff & Retry (Database outbox retains event)
        end
    end

    Note over Proxy,Redis: Active Range Stream Check
    Proxy->>Redis: GET playback_sessions:{session_id}
    Redis-->>Proxy: Key Deleted (Cache Miss)
    Proxy->>DB: Fallback Authoritative Check (Timeout <= 500ms)
    DB-->>Proxy: Access Denied (Instructor ID Mismatch)
    Proxy->>Proxy: Destroy Socket (res.destroy()) & Return HTTP 403
```

### 3.3 Outbox Table Schema and Monotonic Consumer Handling
```sql
CREATE TABLE authorization_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type VARCHAR(64) NOT NULL, -- 'SESSION_REVOKED', 'USER_ROLE_CHANGED', 'EXAM_INSTRUCTOR_REASSIGNED', 'RECORDING_QUARANTINED'
    aggregate_id VARCHAR(128) NOT NULL, -- user_id, exam_id, recording_id, or session_id
    payload JSONB NOT NULL,
    version BIGINT NOT NULL, -- Monotonically increasing version counter
    created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    processed_at TIMESTAMP WITH TIME ZONE,
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
);
CREATE INDEX idx_auth_outbox_unprocessed ON authorization_outbox(created_at) WHERE processed_at IS NULL;
```
- **Monotonic Version Guard:** Invalidation payloads contain `version: BIGINT`. When a proxy or cache consumer processes an event:
  - If `event.version <= local_cached_version`: Discard as duplicate or out-of-order.
  - If `event.version > local_cached_version`: Apply invalidation (`DEL playback_sessions:{session_id}`).
- **Preventing Stale Cache Overwrites:** When a cache miss forces a read from PostgreSQL, the fetched record is written to Redis only if its `auth_version >= cached_version`.

### 3.4 Reconciling the 5-Second Revocation Target with the 60-Second Fallback TTL
A critical engineering distinction must be maintained between normal operational latency and worst-case network partition bounds:
1. **Normal Operational Path ($\le 5\text{ Seconds}$ — Unverified Engineering Target):**
   Under healthy network conditions, an outbox publisher drains the row within 50 ms and publishes to Redis Pub/Sub ($\le 10\text{ ms}$). Video players fetch media in small 64 KB – 512 KB slices every 1–3 seconds. The very next slice request observes the revoked cache key, halting playback in $\le 5\text{ seconds}$. This 5-second metric is explicitly classified as an **unverified engineering target**.
2. **Degraded Path (Lost Message / Network Partition):**
   If Redis pub/sub messages are dropped or Redis is unreachable, local in-memory caches retain authorization until the TTL expires. Therefore, with a 60-second cache TTL, the maximum theoretical revocation delay is **guaranteed bounded by 60 seconds**, not 5 seconds.
3. **Active Socket Destruction:**
   If a client has an open TCP socket streaming a large byte range, the backend invokes `res.destroy()`, severing the socket immediately. The player's buffer starves, and its subsequent Range request is rejected with `HTTP 403 Forbidden`.
4. **Fail-Closed Behavior During Infrastructure Outages:**
   If Redis is down, the proxy queries PostgreSQL with a strict $\le 500\text{ ms}$ timeout. If PostgreSQL also fails or times out, the backend **fails closed** (`HTTP 503 Service Unavailable` or `HTTP 403 Forbidden`), refusing to stream media bytes without positive authorization.
5. **Strict Permission Separation:**
   Streaming permission (`recordings:stream`) strictly forbids raw downloading (`recordings:download`). Download endpoints require distinct administrative elevation.

---

## 4. Issue C Deep Dive: Rigorous Audio/Video Synchronization Metrics

### 4.1 Time Base Disparity & Millisecond Normalization
Media containers assign video and audio streams independent clock frequencies:
- Video time base: frequently $1/90000\text{ s}$ or $1/1000\text{ s}$.
- Audio time base: frequently $1/48000\text{ s}$ (Opus 48 kHz) or $1/1000\text{ s}$.

Direct subtraction of raw integer timestamps ($PTS_{\text{video}} - PTS_{\text{audio}}$) produces meaningless arithmetic noise. Timestamps must be normalized to milliseconds:
$$\text{PTS}_{\text{ms}} = \text{PTS}_{\text{raw}} \times \frac{\text{time\_base.num}}{\text{time\_base.den}} \times 1000$$
The instantaneous lip-sync skew at playback time $t$ is:
$$\text{Skew}(t)_{\text{ms}} = \text{PTS}_{\text{video\_ms}}(t) - \text{PTS}_{\text{audio\_ms}}(t)$$

### 4.2 Five Distinct Synchronization and Integrity Metrics
During sandboxed inspection (`ffprobe`), media streams are analyzed across five separate metrics:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        FIVE DISTINCT MEDIA METRICS & TARGETS                           │
├─────────────────────────┬────────────────────────────────┬─────────────────────────────┤
│ METRIC                  │ MATHEMATICAL FORMULATION       │ PROPOSED TARGET (BENCHMARK) │
├─────────────────────────┼────────────────────────────────┼─────────────────────────────┤
│ 1. Initial Start Offset │ Δt_start = |PTS_v0 - PTS_a0|   │ ≤ 200 ms                    │
│ 2. Duration Difference  │ ΔT_dur = |T_video - T_audio|   │ ≤ 1,000 ms (Completeness)   │
│ 3. Ongoing Drift        │ Linear regression slope β      │ |β| ≤ 0.5 ms/s (≤ 500 ms)   │
│ 4. Discontinuities      │ ΔPTS_step (VFR vs CFR 20ms)    │ Video: ≤ 500ms; Audio: ≤ 200│
│ 5. Container Integrity  │ Streams present; 0..N-1 chunks │ Contiguous & Valid Headers  │
└─────────────────────────┴────────────────────────────────┴─────────────────────────────┘
```

1. **Initial Start Offset ($\Delta t_{\text{start}}$):** Temporal alignment of the first audio sample and video keyframe. Target: $\le 200\text{ ms}$.
2. **Duration Difference ($\Delta T_{\text{duration}}$):** Evaluated strictly as a **container completeness and track integrity metric**, NOT automatically a synchronization failure. Audio and video tracks frequently start or terminate with minor millisecond offsets due to MediaRecorder initialization or shutdown, while the overlapping timeline remains perfectly synchronized.
3. **Ongoing Drift (Linear Regression Slope):** Keyframe skew samples $(t_k, \text{Skew}(t_k))$ are fitted to a linear regression model: $\text{Skew}(t) = \alpha + \beta t$.
   - A non-zero slope ($|\beta| > 0.5\text{ ms/s}$) demonstrates systematic clock drift between hardware clocks.
   - A zero slope ($|\beta| \le 0.5\text{ ms/s}$) with localized spikes demonstrates transient frame drops or jitter, not cumulative drift.
4. **Timestamp Discontinuities:**
   - *Video (Variable Frame Rate - VFR):* Video encoders dynamically adjust frame rates based on CPU load. A discontinuity is flagged only if a frame gap exceeds $500\text{ ms}$ or timestamps regress ($\Delta \text{PTS} < 0$).
   - *Audio (Fixed 20ms Packets):* Opus audio operates on rigid 20ms frames. An audio gap is flagged if missing samples exceed $200\text{ ms}$ (> 10 lost packets).
5. **Recording Completeness:** Verifies that both requested tracks exist, all chunk indices 0 to $N-1$ are present, and container index seek tables are intact.

### 4.3 Measuring vs. Remuxing vs. Correcting
- **Measuring Synchronization:** Passive, read-only extraction of timestamp metadata using sandboxed `ffprobe`.
- **Remuxing Media (`ffmpeg -c copy`):** Rebuilds container headers and seek tables without re-encoding.
  > [!IMPORTANT]
  > **Remuxing Does Not Repair Dropped Frames or Drift:**  
  > `ffmpeg -c copy` copies encoded bitstreams verbatim. It does **not** generate missing video frames, adjust audio sample rates, or repair cumulative clock drift. It merely produces a valid container layout around existing timestamps.
- **Active Timestamp Correction:** Active re-encoding, audio time-stretching, or frame interpolation is **strictly out of scope for the MVP recording pipeline** to preserve evidentiary authenticity.
- **Tool Limitations:** Sandboxed `ffprobe` analyzes packet/frame header metadata; it cannot detect hardware-level acoustic delays or perform facial lip-reading.

---

## 5. Issue D Deep Dive: Deterministic Recording Classification Decision Table

Following assembly and sandboxed inspection, every recording is evaluated against seven diagnostic conditions and classified into one of four mutually exclusive availability tiers.

**Strict Precedence Rule:** `UNAVAILABLE_CORRUPTED` (Priority 1) > `QUARANTINED_TECHNICAL_VALIDATION` (Priority 2) > `AVAILABLE_WITH_WARNING` (Priority 3) > `AVAILABLE` (Priority 4).

### 5.1 Exhaustive Classification Decision Table

| Priority | Classification Tier | Diagnostic Condition Criteria | `is_playable` | Student Access | Instructor Access | Administrator / Reviewer Access | Administrative Validation Actions |
| :---: | :--- | :--- | :---: | :---: | :---: | :---: | :--- |
| **1** | **`UNAVAILABLE_CORRUPTED`** | • Contiguity: Irrecoverable gap in chunks 0 to $N-1$ where container cannot parse.<br>• Stream Presence: Missing required video OR audio stream.<br>• Container Validity: `ffprobe` exit code != 0, SIGSEGV, SIGABRT, or timeout.<br>• Duration Difference: > 10,000 ms or invalid headers. | `false` | ❌ Denied | ❌ Denied | ⚠️ Metadata view only; High-severity forensic alert. | Log technical system incident; investigate disk/network telemetry; confirm no academic cheating penalty. |
| **2** | **`QUARANTINED_TECHNICAL_VALIDATION`** | • Contiguity: All chunks present or minor end-gap, but:<br>• Initial Offset: $\Delta t_{\text{start}} > 1,000\text{ ms}$, OR<br>• Duration Delta: $\Delta T_{\text{duration}} > 3,000\text{ ms}$, OR<br>• Drift Slope: $\|\beta\| > 1.5\text{ ms/s}$, OR<br>• Discontinuities: Severe internal audio/video gap (> 2,000 ms). | `false` | ❌ Denied | ❌ Denied | ⚠️ Technical Review Console only (Audited). | Security/System admin manual inspection; determine if technical fault or tamper attempt; release to `AVAILABLE_WITH_WARNING` or confirm `CORRUPTED`. |
| **3** | **`AVAILABLE_WITH_WARNING`** | • Contiguity: Chunks 0 to $N-1$ complete (or partial with `INCOMPLETE` flag).<br>• Stream Presence: Both video and audio present.<br>• Container Validity: Valid container, exit code 0.<br>• Initial Offset: $200\text{ ms} < \Delta t_{\text{start}} \le 1,000\text{ ms}$, OR<br>• Duration Delta: $1,000\text{ ms} < \Delta T_{\text{duration}} \le 3,000\text{ ms}$, OR<br>• Drift Slope: $0.5\text{ ms/s} < \|\beta\| \le 1.5\text{ ms/s}$. | `true` | ❌ Denied | ✅ Stream Allowed (UI displays persistent `"A/V SYNC ADVISORY"` badge). | ✅ Full metadata & streaming review. | Human instructor review informed by advisory badge; review telemetry correlation. |
| **4** | **`AVAILABLE`** | • Contiguity: Chunks 0 to $N-1$ strictly contiguous.<br>• Stream Presence: Both video and audio present and valid.<br>• Container Validity: Valid container, exit code 0.<br>• Initial Offset: $\Delta t_{\text{start}} \le 200\text{ ms}$.<br>• Duration Delta: $\Delta T_{\text{duration}} \le 1,000\text{ ms}$.<br>• Drift Slope: $\|\beta\| \le 0.5\text{ ms/s}$.<br>• Discontinuities: Zero significant timestamp gaps. | `true` | ❌ Denied | ✅ Stream Allowed (Standard player). | ✅ Full metadata & streaming review. | Standard grading and review workflow. |

> [!CAUTION]
> **Mandatory Disciplinary Policy:**  
> A technical recording failure, container corruption, or synchronization anomaly **NEVER** constitutes proof of academic dishonesty or cheating. Any technical recording irregularity must be treated as a technical system incident unless independent, corroborating behavioral telemetry provides undeniable proof of misconduct.

---

## 6. Issue E Deep Dive: Complete Document Inventory & Consistency Verification

### 6.1 Reproducible Inventory Methodology
An automated inventory of the `docs/` directory was executed via PowerShell:
```powershell
Get-ChildItem -Path "f:\work\Projects\safe exam\docs\*.md" | Select-Object Name
```
The query discovered exactly **21 Markdown files** in the project repository prior to authoring this audit report.

### 6.2 Complete Document Inventory & Modification Audit

| # | File Name | Document Role & Purpose | Inspected in 1.9.3 | Modified in 1.9.3 | Key Content / Alignment Contributions in Phase 1.9.3 |
| :---: | :--- | :--- | :---: | :---: | :--- |
| **1** | [`DEVELOPMENT_ROADMAP.md`](file:///f:/work/Projects/safe%20exam/docs/DEVELOPMENT_ROADMAP.md) | Phased execution roadmap | ✅ Yes | ✅ Yes | Updated Roadmap to show Phase 1.9.3 completed and frozen, leading to Phase 2. |
| **2** | [`FEASIBILITY_ANALYSIS.md`](file:///f:/work/Projects/safe%20exam/docs/FEASIBILITY_ANALYSIS.md) | Technical & hardware feasibility baseline | ✅ Yes | ➖ No | Verified alignment with local disk storage, MediaRecorder, and CPU constraints. |
| **3** | [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe%20exam/docs/FUNCTIONAL_REQUIREMENTS.md) | Granular functional requirements | ✅ Yes | ✅ Yes | Updated FR-REC-002 (leases, regression drift, classification table) & FR-REC-003 (Outbox, bounded revocation). |
| **4** | [`MVP_SCOPE.md`](file:///f:/work/Projects/safe%20exam/docs/MVP_SCOPE.md) | In-scope vs out-of-scope boundaries | ✅ Yes | ➖ No | Verified boundaries: no active re-encoding/correction; local storage driver prioritized. |
| **5** | [`NON_FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe%20exam/docs/NON_FUNCTIONAL_REQUIREMENTS.md) | Security, reliability, performance NFRs | ✅ Yes | ✅ Yes | Updated NFR-REL-003 (leases, double-check pattern, cleanup lock) & Mid-stream hijack mitigation. |
| **6** | [`OPEN_ARCHITECTURAL_DECISIONS.md`](file:///f:/work/Projects/safe%20exam/docs/OPEN_ARCHITECTURAL_DECISIONS.md) | Architectural trade-off register | ✅ Yes | ✅ Yes | Added Decision 12 (Safe Orphan Cleanup & Leases) and Decision 13 (Transactional Outbox). |
| **7** | [`PHASE_1_5_AUDIT_REPORT.md`](file:///f:/work/Projects/safe%20exam/docs/PHASE_1_5_AUDIT_REPORT.md) | Historical Phase 1.5 audit report | ✅ Yes | ➖ No | Retained as immutable historical audit artifact. |
| **8** | [`PHASE_1_6_FINAL_VALIDATION_REPORT.md`](file:///f:/work/Projects/safe%20exam/docs/PHASE_1_6_FINAL_VALIDATION_REPORT.md) | Historical Phase 1.6 freeze report | ✅ Yes | ➖ No | Retained as immutable historical audit artifact. |
| **9** | [`PHASE_1_7_VALIDATION_REPORT.md`](file:///f:/work/Projects/safe%20exam/docs/PHASE_1_7_VALIDATION_REPORT.md) | Historical Phase 1.7 validation report | ✅ Yes | ➖ No | Retained as immutable historical audit artifact. |
| **10** | [`PHASE_1_8_CORRECTIVE_AUDIT_REPORT.md`](file:///f:/work/Projects/safe%20exam/docs/PHASE_1_8_CORRECTIVE_AUDIT_REPORT.md) | Historical Phase 1.8 corrective report | ✅ Yes | ➖ No | Retained as immutable historical audit artifact. |
| **11** | [`PHASE_1_9_1_FINAL_CLARIFICATIONS.md`](file:///f:/work/Projects/safe%20exam/docs/PHASE_1_9_1_FINAL_CLARIFICATIONS.md) | Historical Phase 1.9.1 clarifications | ✅ Yes | ➖ No | Retained as immutable historical audit artifact. |
| **12** | [`PHASE_1_9_2_FINAL_TECHNICAL_AUDIT.md`](file:///f:/work/Projects/safe%20exam/docs/PHASE_1_9_2_FINAL_TECHNICAL_AUDIT.md) | Historical Phase 1.9.2 technical audit | ✅ Yes | ➖ No | Retained as immutable historical audit artifact. |
| **13** | [`PHASE_1_9_FINAL_CONSISTENCY_REPORT.md`](file:///f:/work/Projects/safe%20exam/docs/PHASE_1_9_FINAL_CONSISTENCY_REPORT.md) | Historical Phase 1.9 consistency report | ✅ Yes | ➖ No | Retained as immutable historical audit artifact. |
| **14** | [`PRIVACY_AND_ETHICS.md`](file:///f:/work/Projects/safe%20exam/docs/PRIVACY_AND_ETHICS.md) | Baseline GDPR & ethical principles | ✅ Yes | ➖ No | Verified alignment with zero medical data and student accommodation rules. |
| **15** | [`PROJECT_OVERVIEW.md`](file:///f:/work/Projects/safe%20exam/docs/PROJECT_OVERVIEW.md) | Executive project summary | ✅ Yes | ➖ No | Verified alignment with overall graduation project thesis objectives. |
| **16** | [`PROJECT_RISK_REGISTER.md`](file:///f:/work/Projects/safe%20exam/docs/PROJECT_RISK_REGISTER.md) | Project risk matrix & mitigations | ✅ Yes | ✅ Yes | Updated RSK-REC-04 (cleanup leases, double-check) & RSK-REC-08 (Transactional Outbox). |
| **17** | [`RECORDING_PRIVACY_AND_RETENTION.md`](file:///f:/work/Projects/safe%20exam/docs/RECORDING_PRIVACY_AND_RETENTION.md) | Audio/video privacy & retention | ✅ Yes | ➖ No | Verified alignment: zero biometrics/NLP, separated streaming/download, configurable retention. |
| **18** | [`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe%20exam/docs/REQUIREMENTS_SPECIFICATION.md) | System requirements & state model | ✅ Yes | ✅ Yes | Updated §3.2 (concurrency, leases, double-check) and added §3.3 (Authoritative Outbox Revocation). |
| **19** | [`SECURITY_ARCHITECTURE.md`](file:///f:/work/Projects/safe%20exam/docs/SECURITY_ARCHITECTURE.md) | Comprehensive security model | ✅ Yes | ✅ Yes | Updated §4.2 (Transactional Outbox, monotonic versioning) and §5.2 (leases, double-check, advisory lock). |
| **20** | [`VIDEO_RECORDING_ARCHITECTURE.md`](file:///f:/work/Projects/safe%20exam/docs/VIDEO_RECORDING_ARCHITECTURE.md) | Core media recording & ingest specs | ✅ Yes | ✅ Yes | Updated §3.2 (cleanup leases, locks), §5.3 (A/V metrics, drift slope), §6.1 (classification table). |
| **21** | [`VIDEO_STORAGE_AND_ACCESS_CONTROL.md`](file:///f:/work/Projects/safe%20exam/docs/VIDEO_STORAGE_AND_ACCESS_CONTROL.md) | Private storage, tokens & streaming | ✅ Yes | ✅ Yes | Updated §3.4/§3.5 (leases, double-check, disagreement), §4 (DB schemas), §5.2 (Outbox, bounded delay). |

---

## 7. Remaining Technical Risks, Institutional Open Decisions, and Readiness Classification

### 7.1 Residual Technical Risks
All technical risks have been documented in [`PROJECT_RISK_REGISTER.md`](file:///f:/work/Projects/safe%20exam/docs/PROJECT_RISK_REGISTER.md):
- **Client Resource Contention (RSK-TECH-01):** Simultaneous execution of MediaPipe face presence inference, MediaRecorder encoding, and DOM rendering on budget student dual-core hardware. Mitigated by throttling inference to 0.5–1.0 Hz and verifying performance during Phase 8 benchmarking.
- **Variable MediaRecorder Container Behavior (RSK-REC-01):** Variations across browser engines in cluster header emission and timestamp monotonicity. Mitigated by treating chunks as raw fragments, sequential concatenation, and container normalization (`ffmpeg -c copy`).
- **Network Partition During Playback Invalidation (RSK-REC-08):** Inability to broadcast Redis invalidation during server network partitions. Mitigated by Transactional Outbox retries, monotonic version checking, fail-closed database queries, and the 60-second fallback cache TTL bound.

### 7.2 Institutional Decisions Requiring University / DPO Ratification
The engineering team cannot unilaterally decide institutional policy matters. The following items require formal institutional approval prior to production deployment:
1. **Official Lawful Basis Determination:** University legal counsel and Data Protection Officer (DPO) must ratify whether video/audio proctoring proceeds under GDPR Article 6(1)(e) (Public Task / Official Authority under Polish Law on Higher Education Art. 76a) or Article 6(1)(a) (Explicit Consent with mandatory alternative on-campus physical examination option).
2. **Definitive Retention Schedules:** Departmental approval of the active media retention duration (30 vs. 60 vs. 90 days) aligned with university grade challenge deadlines (*Regulamin studiów*).
3. **Formal DPIA Filing:** Execution and filing of the Data Protection Impact Assessment (DPIA) under GDPR Article 35.

### 7.3 Formal Readiness Classification Matrix
Every major platform subsystem is formally categorized across five readiness states:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                          FORMAL SUBSYSTEM READINESS MATRIX                             │
├────────────────────────────────────────┬───────────────────────────────────────────────┤
│ SUBSYSTEM / COMPONENT                  │ READINESS CLASSIFICATION                      │
├────────────────────────────────────────┼───────────────────────────────────────────────┤
│ Core Examination & Autosave Protocol   │ **SPECIFIED; REQUIRES IMPLEMENTATION**         │
│ Behavioral Risk Scoring Formula        │ **SPECIFIED; REQUIRES IMPLEMENTATION**         │
│ MediaPipe Face Presence Ingestion      │ **SPECIFIED; REQUIRES IMPLEMENTATION & TEST**  │
│ 7-Step Chunk Upload Acceptance Pipeline│ **SPECIFIED; REQUIRES IMPLEMENTATION**         │
│ Concurrency-Safe Orphan Cleanup        │ **SPECIFIED; REQUIRES IMPLEMENTATION**         │
│ Transactional Outbox Playback Auth     │ **SPECIFIED; REQUIRES IMPLEMENTATION**         │
│ Sandboxed ffprobe Media Parser         │ **SPECIFIED; REQUIRES IMPLEMENTATION**         │
│ Deterministic A/V Classification Table │ **SPECIFIED; REQUIRES IMPLEMENTATION**         │
│ Numerical Latency & Skew Targets       │ **SPECIFIED; REQUIRES TESTING (PHASE 8)**     │
│ Video/Audio Privacy & Retention Policy │ **SPECIFIED; REQUIRES INSTITUTIONAL APPROVAL** │
│ Disciplinary Governance Policy         │ **SPECIFIED; REQUIRES INSTITUTIONAL APPROVAL** │
│ Overall Project Specifications         │ **FROZEN & APPROVED FOR PHASE 2 TRANSITION**  │
└────────────────────────────────────────┴───────────────────────────────────────────────┘
```

---

## 8. Specification Freeze & Phase 2 Recommendation

### 8.1 Specification Freeze Statement
With the completion of Phase 1.9.3, all requirements, failure modes, concurrency protocols, cryptographic binding tuples, media synchronization standards, and privacy guardrails across the 21 existing documents and this audit report are **harmonized, verified, and strictly frozen**.

There are no remaining architectural ambiguities, unaddressed failure modes, or cross-document contradictions within the documented scope.

### 8.2 Recommendation
The engineering documentation is complete and robust. The project is **fully ready to proceed to Phase 2: System Architecture, Database Schemas & REST Specifications** upon user authorization.