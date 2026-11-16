# Phase 1.9.1 — Final Technical Clarifications Before Specification Freeze

**Project Title:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** Phase 1.9.1 — Final Technical Clarifications & Baseline Freeze  
**Date:** November 16, 2026  
**Auditor Roles:** Senior Application Security Architect, Media-Processing Engineer, Database Architect, and Privacy-by-Design Reviewer  

---

## 1. Executive Summary

Phase 1.9.1 delivers a targeted documentation-only engineering amendment resolving the final four technical ambiguities across the project specification suite prior to the official freeze for Phase 2:
1. **MediaRecorder Chunk Semantics:** Eliminated categorical claims regarding container headers; codified variable browser/container encapsulation behavior, session preservation, and empirical testing mandates.
2. **Audio/Video Synchronization:** Replaced ambiguous percentage metrics with precise millisecond-based presentation timestamp (PTS) skew definitions, measurement scopes, discontinuity normalization, and benchmark-dependent engineering targets.
3. **Storage & Relational Database Failure Recovery:** Clarified that storage systems and PostgreSQL do not share atomic transactions; specified the multi-stage coordination pipeline (staging files, durability confirmation, atomic rename, and PostgreSQL commit ordering), recovery across 6 failure modes, and the strict no-overwrite conflict rule.
4. **Playback Revocation Consistency:** Replaced unachievable "instantaneous" claims with a bounded propagation model ($\le 5\text{ seconds}$ / next HTTP Range request), version-based invalidation, stale cache TTLs, and mandatory fail-closed behavior during cache/Redis outages.

---

## 2. Clarification 1: MediaRecorder Chunk Semantics & Playability

### 2.1 Correction of Categorical Container Header Claims
Prior specification drafts asserted categorically that every MediaRecorder chunk subsequent to chunk index 0 lacked container initialization headers. This claim has been corrected to reflect modern browser realities:
- **Engine & Container Dependency:** MediaRecorder output is governed by the underlying browser engine (Chromium/Blink, Mozilla/Gecko, Apple/WebKit), requested container format (WebM vs. MP4), and platform encoder implementation. In some container formats (e.g. fragmented MP4 with `moof`/`mdat` atoms or WebM with periodic Clusters), metadata blocks may or may not be emitted across timeslice boundaries.
- **Fragment Playability Reality:** Regardless of internal container framing, individual blobs emitted by `MediaRecorder.ondataavailable` at periodic intervals (e.g. 10 seconds) are **not guaranteed to be independently playable, seekable, or decodable** in isolation by standard media players or analysis tools.
- **Monotonic Ordering & Session Binding:** Raw media chunks must be collected in strict sequential index order ($0, 1, 2, \dots, N-1$) and bound immutably to the specific recording session identifier (`recording_id`).
- **Validation of Assembled Container:** The backend finalization pipeline does not make speculative assumptions about chunk-level header layout. Instead, it concatenates and remuxes the segments (`ffmpeg -c copy`) into a canonical container and validates the actual assembled media file using sandboxed media inspection tools.
- **Implementation Testing Mandate:** Supported browser engines, MIME types, and container profiles must be empirically verified through automated test suites in Phase 6.5 and Phase 8.

---

## 3. Clarification 2: Audio/Video Synchronization Specification

### 3.1 Definition of Audio/Video Synchronization
Audio/video synchronization is defined as the temporal alignment between the visual presentation timestamps (PTS) of video frames and the acoustic presentation timestamps (PTS) of corresponding audio samples across the playback timeline. Skew represents the measurable temporal offset between video and audio tracks:
$$\Delta t_{\text{skew}} = \text{PTS}_{\text{video}} - \text{PTS}_{\text{audio}} \quad (\text{measured in milliseconds})$$

### 3.2 Measurement Methodology and Scope
Synchronization is evaluated during sandboxed `ffprobe` inspection across two analytical dimensions:
1. **Stream-Level Duration Alignment (Complete Recording):** Evaluates the total duration delta between tracks over the full duration of the examination attempt:
   $$\Delta T_{\text{duration}} = |T_{\text{video\_stream}} - T_{\text{audio\_stream}}| \quad (\text{in milliseconds})$$
2. **Start-Time Offset & Keyframe Interval Skew:**
   - **Initial Offset:** Evaluates the difference in presentation start times at stream origin:
     $$\Delta t_{\text{start}} = |\text{start\_time}_{\text{video}} - \text{start\_time}_{\text{audio}}| \quad (\text{in milliseconds})$$
   - **Interval Skew:** Evaluates packet PTS progression at periodic keyframe intervals to detect non-linear clock drift between video and audio sample buffers.

### 3.3 Handling Missing Timestamps and Discontinuities
- **Discontinuity Causes:** Client CPU load spikes, hardware encoding stalls, or background tab throttling can cause skipped frames or discontinuities in presentation timestamps.
- **Normalization Pipeline:** The container remuxing stage (`ffmpeg -c copy`) reconstructs monotonically increasing container presentation timestamps without re-encoding media payloads.
- **Telemetry Tagging:** Significant timeline gaps ($> 1,000\text{ ms}$) are logged in the recording metadata as `RECORDING_TIMELINE_DISCONTINUITY` for instructor contextual reference rather than causing automatic attempt invalidation.

### 3.4 Tolerance as a Benchmark-Dependent Engineering Target
> [!IMPORTANT]
> **Engineering Targets vs. Established Empirical Facts:**  
> The platform specifies numerical synchronization tolerances as **benchmark-dependent engineering targets**, NOT established empirical results:
> - **Initial Stream Start Offset Target:** $\le 200\text{ ms}$.
> - **Total Audio/Video Track Duration Delta Target:** $\le 1,000\text{ ms}$.
> - **Attempt Duration vs. Recording Duration Delta Target:** $\le 5,000\text{ ms}$.
> 
> These targets are subject to empirical calibration and validation during Phase 8 testing across various client operating systems and hardware profiles.

---

## 4. Clarification 3: Storage and Database Failure Recovery

### 4.1 Absence of Shared Atomic Transactions
The private storage layer (POSIX filesystem or S3 object storage) and the relational database (PostgreSQL) reside in distinct failure domains. They **do not participate in a single atomic transaction** (absence of distributed 2PC/XA). Distributed consistency is enforced through a deterministic multi-stage coordination pipeline.

```
[Incoming Chunk Stream]
         │
         ▼
1. Ephemeral Staging: Stream to tmp_${recording_id}_${index}_${uuid}.part
         │
         ▼
2. Durability Confirmation: POSIX fsync() on disk  OR  S3 PUT write ACK + ETag check
         │
         ▼
3. Atomic Promotion: POSIX fs.rename() to final key  OR  S3 object finalization
         │
         ▼
4. Relational Commit: PostgreSQL INSERT INTO recording_chunks (Commit Ordering)
         │
         ▼
5. Acknowledgment: Return HTTP 200 OK strictly after PostgreSQL transaction commits
```

### 4.2 Distinguishing Filesystem vs. Object Storage Guarantees
- **Local Filesystem (`LocalDiskStorageDriver`):**
  - Modern operating systems buffer writes in kernel page cache. The storage driver must explicitly invoke `fsync()` on the open file descriptor before promoting the file to ensure bits are committed to physical non-volatile storage.
  - Finalization utilizes atomic POSIX `rename()` on the same filesystem volume, ensuring concurrent readers never observe partially written files.
- **S3-Compatible Object Storage (`S3CompatibleStorageDriver`):**
  - Provides strong read-after-write consistency for `PutObject` operations.
  - S3 lacks POSIX atomic directory renames; durability is confirmed via the HTTP 200 response and verified ETag checksum returned by the object storage API before initiating the database commit.

### 4.3 Recovery Across 6 Failure & Crash Modes
1. **Storage Persistence Succeeds, DB Commit Fails:** The PostgreSQL transaction rolls back. The unreferenced file in storage is an orphan. An asynchronous orphan-sweeper worker runs daily reconciliation, comparing storage files against `recording_chunks` and unlinking unreferenced files. The server returns `HTTP 500`. Client retains chunk in IndexedDB and retries.
2. **DB Commit Succeeds, Network Drops Before HTTP 200:** Chunk is safely stored and committed. The client times out and resends the chunk. Step 5 detects identical server SHA-256 and returns idempotent `HTTP 200 OK` immediately without writing duplicate files or records.
3. **Server Process Crashes Mid-Operation:** Ephemeral `.part` files remain on disk/storage. PostgreSQL crash recovery automatically rolls back uncommitted transactions. On service restart, the orphan sweeper deletes `.part` files older than 1 hour. Client retries chunk upload upon reconnection.
4. **Network Connection Aborts Mid-Upload:** Backend discards partial memory buffer and unlinks the incomplete `.part` file. No database transaction is opened. Client catches network disconnect and retries when reconnected.
5. **Storage Volume Full (`ENOSPC`) or Offline:** Storage driver throws an error before DB transaction begins. Server returns `HTTP 507 Insufficient Storage` or `HTTP 503`. Client pauses upload queue and retries with backoff. Examination answer autosaves in PostgreSQL continue uninterrupted.
6. **Incomplete Metadata Detected:** If a database row exists but the storage file is missing or corrupted on disk, the background reconciliation worker logs a high-severity `CORRUPT_METADATA_RECORD` audit event. During finalization, this index is flagged as missing, transitioning the attempt to `FINALIZING_RETRY` or `INCOMPLETE`.

### 4.4 Safe Retries and Conflict Prevention (No-Overwrite Rule)
When an incoming upload matches an existing `(recording_id, chunk_index)`:
- **Identical Hash:** If `existing.server_verified_checksum == server_sha256`, the chunk is already durable. Return `HTTP 200 OK` (idempotent ack).
- **Conflicting Hash:** If `existing.server_verified_checksum != server_sha256`, reject immediately with `HTTP 409 Conflict`. **Previously accepted chunks are never overwritten**; a high-priority security alert is logged.

---

## 5. Clarification 4: Playback Revocation Consistency & Fail-Closed Semantics

### 5.1 Playback Token Binding Tuple
Playback tokens are short-lived (15 minutes) cryptographically signed tokens containing:
$$\text{PlaybackToken} = \text{Sign}\Big(\text{recording\_id}, \text{exam\_id}, \text{student\_id}, \text{user\_id}, \text{session\_id}, \text{client\_ip}, \text{user\_agent}, \text{auth\_version}, \text{exp}, \text{nonce}, \text{access\_type}\Big)$$
- Strictly distinguishes `access_type: 'STREAM'` from `access_type: 'DOWNLOAD'`.

### 5.2 Bounded Revocation Propagation vs. Instantaneous Claims
> [!IMPORTANT]
> **Bounded Revocation Window:**  
> Revocation propagation is **bounded by the client's HTTP Range request cycle and cache synchronization**, NOT zero-millisecond instantaneous. The maximum acceptable revocation delay is target-bounded to **$\le 5\text{ seconds}$** under normal operating conditions.

1. **Dual Invalidation Architecture:**
   - **Session-Level Invalidation:** The specific `playback_sessions:{session_id}` key in Redis / shared cache is immediately deleted or marked `status: 'REVOKED'`.
   - **Version-Based Invalidation:** User-level or exam-level revocations increment an `auth_version` counter in Redis and PostgreSQL (`users.token_version` or `exams.access_version`). Any token containing an outdated `auth_version` is rejected regardless of session cache state.
2. **Stale Cache Handling & Short TTL:**
   - Session cache records enforce a strict maximum TTL of `60 seconds` to guarantee automatic expiration even if explicit invalidation broadcasts fail.
3. **Fail-Closed Behavior During Redis Unavailability:**
   - If Redis or the shared session cache is unavailable, the backend **fails closed**:
     - The streaming proxy attempts an authoritative read against PostgreSQL.
     - If the database query times out ($> 500\text{ ms}$) or fails to confirm active authorization, the request is rejected with `HTTP 503 Service Unavailable` or `HTTP 403 Forbidden`.
     - **Under no circumstances does the proxy stream media bytes when authorization cannot be positively verified.**
4. **HTTP Range Stream Halting:**
   - HTML5 video playback fetches media in 64KB – 512KB slices. When access is revoked, the very next range request is rejected with `HTTP 403 Forbidden`. The video buffer is exhausted within 1–5 seconds, halting playback in the browser UI.

---

## 6. Document Amendment Tracking Matrix

The four technical clarifications have been incorporated strictly into the affected sections of the project documentation:

| Document Modified | Affected Sections | Topic Resolved |
| :--- | :--- | :--- |
| [`VIDEO_RECORDING_ARCHITECTURE.md`](file:///f:/work/Projects/safe%20exam/docs/VIDEO_RECORDING_ARCHITECTURE.md) | §2.2, §3.1, §3.2, §5.3, §6.1, §7 | Variable chunk semantics, non-atomic storage/DB pipeline, A/V sync in ms, bounded revocation. |
| [`VIDEO_STORAGE_AND_ACCESS_CONTROL.md`](file:///f:/work/Projects/safe%20exam/docs/VIDEO_STORAGE_AND_ACCESS_CONTROL.md) | §3.1, §3.2, §3.3, §3.4, §5.2 | Non-atomic coordination, fsync vs object storage, orphan sweeper, bounded revocation, fail-closed policy. |
| [`SECURITY_ARCHITECTURE.md`](file:///f:/work/Projects/safe%20exam/docs/SECURITY_ARCHITECTURE.md) | §4.2, §5.2 | Versioned token binding, fail-closed Redis policy, multi-stage upload durability, no-overwrite rule. |
| [`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe%20exam/docs/REQUIREMENTS_SPECIFICATION.md) | §3.2 | Chunk semantics, non-atomic durability model, A/V sync in ms, finalization recovery. |
| [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe%20exam/docs/FUNCTIONAL_REQUIREMENTS.md) | FR-REC-002, FR-REC-003 | Acceptance criteria for non-atomic upload pipeline, A/V sync in ms, bounded revocation, fail-closed rules. |
| [`NON_FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe%20exam/docs/NON_FUNCTIONAL_REQUIREMENTS.md) | §1.2, §3, §4 (NFR-REL-003) | Threat table update, A/V sync target in ms, two-phase durability with staging files and fsync. |
| [`OPEN_ARCHITECTURAL_DECISIONS.md`](file:///f:/work/Projects/safe%20exam/docs/OPEN_ARCHITECTURAL_DECISIONS.md) | Decisions 9 & 11 | Multi-stage upload coordination decision, bounded playback revocation with fail-closed semantics. |
| [`DEVELOPMENT_ROADMAP.md`](file:///f:/work/Projects/safe%20exam/docs/DEVELOPMENT_ROADMAP.md) | Roadmap Overview & Phasing | Integrated Phase 1.9.1 as COMPLETED / FROZEN; Phase 2 set as NEXT. |

---

## 7. Formal Readiness Classification

To establish absolute transparency before starting Phase 2, all platform capabilities and architectural components are formally categorized into four governance tiers:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                             FORMAL READINESS TAXONOMY                                  │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ 1. SPECIFIED (Architecturally frozen in documentation; verified for internal harmony)  │
│ 2. REQUIRES IMPLEMENTATION (Design complete; scheduled for specific engineering phases)│
│ 3. REQUIRES TESTING (Engineering targets defined; subject to empirical lab validation) │
│ 4. REQUIRES INSTITUTIONAL APPROVAL (Policy decisions pending university DPO adoption)  │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 1. Specified
- Four-tier telemetry taxonomy (Tiers 1, 2, 3) and data minimization principles.
- Server-authoritative examination timer, attempt lifecycles, and auto-submission state machine.
- 10-second synchronized webcam and microphone recording via browser MediaRecorder.
- Media storage isolation in private storage repository (`LOCAL_DISK` outside web root and S3-compatible driver).
- 7-step durable chunk acceptance transaction with independent server SHA-256 verification and conflict detection (no overwrites).
- Non-atomic storage and PostgreSQL coordination model (ephemeral `.part` staging, `fsync` / S3 write ACK, atomic rename/promotion, PostgreSQL metadata commit ordering).
- Fully sandboxed media parser architecture (`ffprobe` with dedicated unprivileged user, RAM `tmpfs`, `--net=none`, resource caps, array args via `execFile`, auto-quarantine).
- Bounded playback token revocation protocol ($\le 5\text{ seconds}$ / next Range request) with version counters and fail-closed semantics.
- Granular permission matrix strictly separating streaming (`recordings:stream`) from downloading (`recordings:download`).
- 16 deterministic failure and recovery workflows.
- Formal mathematical risk scoring formula (0–100) with category score caps ($C_{\text{TAB}}=35, C_{\text{CLIP}}=20, C_{\text{FACE}}=30, C_{\text{TIME}}=15$).

### 2. Requires Implementation
- **Phase 3:** Node.js/Express workspace initialization, PostgreSQL connection pool, database migrations, Argon2id/bcrypt auth with refresh token rotation, exam/question CRUD APIs.
- **Phase 4:** React student exam interface, server-authoritative countdown timer, answer autosave pipeline, objective grading engine.
- **Phase 5:** Client-side telemetry event capture hooks (Visibility API, blur/focus filtering, clipboard shortcuts, dwell times), batching queue, idempotent backend ingestion.
- **Phase 6:** On-device face presence detection via MediaPipe BlazeFace (0.5–1.0 Hz in volatile browser memory).
- **Phase 6.5:** MediaRecorder capture pipeline, 7-step durable chunk uploader, `LocalDiskStorageDriver`, sandboxed `ffprobe` inspection worker, container remuxing, HTTP Range streaming proxy with cache validation.
- **Phase 7:** Pure modular risk scoring engine execution, explainable factor attribution breakdown, instructor review dashboard with synchronized media player.

### 3. Requires Testing (Empirical Calibration)
- **MediaRecorder Compatibility Tests:** Verifying chunk emission, container headers, and timeslice behavior across Chromium, Gecko, and WebKit on desktop and mobile browsers (Phase 6.5 & Phase 8).
- **Audio/Video Synchronization Calibration:** Measuring real-world stream start skew and duration delta against engineering targets ($\le 200\text{ ms}$ start skew, $\le 1,000\text{ ms}$ duration delta) under varied client CPU loads and bandwidth constraints (Phase 8).
- **Storage Durability & Concurrency Stress Tests:** Validating POSIX `fsync` throughput, staging file cleanup, orphan sweeper routines, and conflict detection under simulated high-concurrency exam submissions using k6 (Phase 8).
- **Security & Sandbox Confinement Verification:** Automated penetration test suite (`SEC-TEST-01` to `SEC-TEST-13`) verifying IDOR prevention, download permission separation, token replay revocation, mid-stream Range revocation halting, and media parser sandbox boundaries (`--net=none`, memory caps) (Phase 8).

### 4. Requires Institutional Approval
- **University DPO Formal Ratification of Lawful Basis:** Formal adoption of GDPR Article 6(1)(e) via university Study Regulations (*Regulamin studiów*) vs. Article 6(1)(a) consent with guaranteed non-punitive alternatives (e.g. on-campus paper exams, accommodating distance-learners).
- **Proportionality Sign-Off for Domestic Audio Capture:** Institutional decision on whether ambient domestic microphone recording is permissible across all assessments or restricted to high-stakes degree certifications.
- **Formal Data Protection Impact Assessment (DPIA):** Completion and sign-off on the institutional GDPR Article 35 DPIA.
- **Ratification of Retention Windows & Legal Holds:** Formal approval of the active media retention window (e.g. 30, 60, or 90 days) aligned with university grade challenge deadlines.
- **Domestic Third-Party Privacy Notice:** University guidelines issued to examinees regarding household members captured during domestic remote examinations.

---

## 8. Final Architecture Recommendation: SPECIFICATION FROZEN

With the completion of Phase 1.9.1:
1. Every technical ambiguity has been resolved with precision.
2. All 18 documentation files in `docs/` are completely consistent.
3. No application code, database migrations, or dependencies have been generated.
4. The specification baseline is **FROZEN**.

The project is **READY FOR PHASE 2** (Detailed System Architecture, Database Schemas & REST Specifications) upon formal user authorization.
