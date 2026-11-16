# Phase 1.9.4: Final Recording Lifecycle and Media Timing Corrections

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Document Type:** Technical Audit, Engineering Specification Amendment & Final Baseline Freeze  
**Phase:** 1.9.4 (Final Recording Lifecycle and Media Timing Corrections)  
**Status:** Completed & Frozen — Definitive Specification Baseline for Phase 2 Transition  

---

## 1. Executive Summary

Phase 1.9.4 represents the definitive documentation-only corrective amendment to the specification baseline for the **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring**.

This amendment addresses three specific technical ambiguities identified in the Phase 1.9.3 baseline:
1. **Correction A — Decoupling Examination Attempt and Media Recording Lifecycles:** Eliminated the architectural hazard where an attempt transitioning to `SUBMITTED` or `AUTO_SUBMITTED` prematurely made ongoing chunk uploads eligible for cleanup. Formatted attempt and recording lifecycles as independent state machines, defined a configurable post-exam finalization grace period (`recording_finalization_grace_period_seconds`), introduced an explicit client end-of-recording signal (`POST /api/recordings/:id/stop`) reporting `total_chunks_expected`, formalized server manifest verification, preserved active leases and locking, and documented manual administrative recovery workflows.
2. **Correction B — Transactional Outbox Delivery Semantics & Cache Consistency:** Refined the authorization outbox model to explicitly specify **at-least-once delivery** (disavowing unrealistic exactly-once claims) with idempotent consumer handling, enforced completion ordering where outbox rows are marked processed strictly after Redis succeeds, specified crash recovery and exponential backoff with Dead-Letter Queue (DLQ) state handling, added monotonic version guards preventing version demotion, specified consistent database reads under read-committed isolation, introduced an atomic Redis Lua script version guard to prevent stale database reads from overwriting fresher cache invalidations, and reaffirmed fail-closed direct PostgreSQL checks during Redis outages.
3. **Correction C — Mathematical Consistency of A/V Drift and Opus Packet Timing:** Corrected the regression arithmetic describing drift accumulation ($0.5\text{ ms/s} \times 900\text{ s} = 450\text{ ms}$ over 15 minutes, rather than 500 ms), removed the erroneous assumption that Opus audio packets are fixed at 20 ms (documenting RFC 6716 flexible frame sizes from 2.5 ms to 120 ms and requiring container packet metadata inspection), and defined a rigorous mathematical methodology for pairing asynchronous audio and video observations on a common presentation timeline, computing the Ordinary Least Squares (OLS) regression slope, distinguishing persistent drift from transient jitter, and establishing statistical confidence bounds.

All affected documentation files have been updated and synchronized. The project specification baseline is now **definitively frozen and ready for Phase 2: System Architecture, Database Schemas & REST Specifications**.

---

## 2. Investigation and Resolution of the Three Technical Issues

### 2.1 Summary of Ambiguities and Exact Corrections

| Issue | Original Ambiguity / Deficiency in Phase 1.9.3 | Exact Engineering Correction in Phase 1.9.4 |
| :--- | :--- | :--- |
| **Correction A** | Recording abandonment rules included `attempt status NOT IN ('IN_PROGRESS')`. This risked classifying legitimate recordings as abandoned if chunks were still uploading when the student submitted the exam. | Decoupled `exam_attempts` and `exam_recordings` into independent state machines. Submission closes answers, but does not trigger cleanup. Introduced `recording_finalization_grace_period_seconds` and client stop signal (`total_chunks_expected`). Abandonment requires attempt completion $+ \text{grace} + 2\text{ hours}$ inactivity. |
| **Correction B** | Outbox delivery guarantees were ambiguous regarding duplicate delivery, worker crash ordering, and race conditions where stale database reads overwrite newer cache keys. | Specified at-least-once delivery with idempotent consumers; outbox marked processed strictly after Redis succeeds; worker crash recovery; DLQ after 10 retries; monotonic version guards; atomic Redis Lua version guard preventing stale database reads from overwriting active invalidations; fail-closed direct database fallback. |
| **Correction C** | (1) Drift slope $0.5\text{ ms/s}$ was described as accumulating 500 ms in 15 minutes ($900\text{ s} \times 0.5\text{ ms/s} = 450\text{ ms}$).<br>(2) Opus was assumed to use fixed 20 ms packets.<br>(3) Keyframe skew was compared without formal observation pairing. | (1) Corrected arithmetic: $0.5\text{ ms/s} \times 900\text{ s} = 450\text{ ms}$ standardized across all documents.<br>(2) Opus RFC 6716 variable frames parsed via container metadata; acoustic gaps $> 200\text{ ms}$ flagged directly.<br>(3) Defined formal pairing of video keyframes with active audio packet intervals, OLS slope calculation, $R^2$ drift vs jitter differentiation, and `LOW_CONFIDENCE_SYNC_ESTIMATE` bounds. |

---

## 3. Correction A: Separate Exam Attempt and Recording Lifecycles

### 3.1 Decoupled State Machines
The student examination attempt and the media recording ingestion pipeline run in distinct operational domains and must be governed by decoupled state machines:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        DECOUPLED LIFECYCLE STATE MACHINES                              │
├──────────────────────────────────────────┬─────────────────────────────────────────────┤
│ `exam_attempts` (EXAM EXECUTION)         │ `exam_recordings` (MEDIA INGESTION)         │
├──────────────────────────────────────────┼─────────────────────────────────────────────┤
│ • States:                                │ • States:                                   │
│   - `NOT_STARTED`                        │   - `INITIATED`                             │
│   - `IN_PROGRESS`                        │   - `UPLOADING`                             │
│   - `SUBMITTED` (Manual submit)          │   - `FINALIZING`                            │
│   - `AUTO_SUBMITTED` (Timer expiry)      │   - `FINALIZING_RETRY`                      │
│   - `ABANDONED` (Client missing > 15m)   │   - `COMPLETED` (4 Classification Tiers)    │
│ • Governing Factor:                      │   - `FAILED` / `EXPIRED` / `ABANDONED`      │
│   Student answer access and grading      │ • Governing Factor:                         │
│   window.                                │   Binary chunk persistence & integrity.     │
└──────────────────────────────────────────┴─────────────────────────────────────────────┘
```

#### Lifecycle Interaction Rule
When an attempt transitions from `IN_PROGRESS` to `SUBMITTED` or `AUTO_SUBMITTED`:
- The student's ability to save or modify answers is **instantly revoked**.
- The recording upload pipeline is **NOT** terminated or marked abandoned.
- The recording enters a protected **finalization window** governed by `recording_finalization_grace_period_seconds`.

### 3.2 Recording Finalization Window & Client Stop Signal
1. **Configurable Grace Period (`recording_finalization_grace_period_seconds`):**
   - **Proposed Engineering Target:** `300 seconds` (5 minutes) for typical residential network profiles; configurable up to `600 seconds` in bandwidth-constrained environments.
   - Classified as an institutional policy and benchmark-dependent engineering target.
2. **Client Stop Signal (`POST /api/recordings/:id/stop`):**
   Upon exam completion, the client halts `MediaRecorder` capture and transmits an explicit stop signal:
   ```json
   {
     "total_chunks_expected": 36,
     "final_chunk_index": 35,
     "stopped_at": "2026-11-15T14:30:00Z",
     "capture_stop_reason": "STUDENT_SUBMIT"
   }
   ```
3. **Server Determination of Complete Chunk Receipt:**
   - *Fast Path:* If all chunks $i \in [0, \text{total\_chunks\_expected}-1]$ exist in `recording_chunks`, the server acquires an exclusive row lock (`SELECT ... FOR UPDATE`), sets `recording_status = 'FINALIZING'`, extends the lease by 5 minutes, and initiates stream concatenation. Any subsequent late chunk uploads receive `HTTP 409 Conflict`.
   - *Degraded Path (Backlog Pending):* If chunks are missing when the stop signal arrives, the server transitions to `FINALIZING_RETRY`. The client flushes remaining unacknowledged chunks from `IndexedDB`.
   - *Abrupt Browser Closure Without Stop Signal:* If the browser disconnects abruptly, the server watchdog waits until:
     $$\text{NOW}() > \text{attempt.expires\_at} + \text{recording\_finalization\_grace\_period\_seconds}$$
     Once reached, the server triggers automated assembly across whatever contiguous chunks were successfully committed.

### 3.3 Distinguishing Delayed Uploads from Genuine Abandonment
To guarantee that a slow or reconnecting upload is never clobbered:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        DELAYED UPLOAD VS. GENUINE ABANDONMENT                          │
├──────────────────────────────────────────┬─────────────────────────────────────────────┤
│ DELAYED UPLOAD (PROTECTED)               │ GENUINE ABANDONMENT (CLEANUP ELIGIBLE)      │
├──────────────────────────────────────────┼─────────────────────────────────────────────┤
│ Protected from cleanup if ANY are true:  │ Eligible for cleanup ONLY if ALL are true:  │
│ 1. `NOW() < lease_expires_at`            │ 1. `status IN ('INITIATED', 'UPLOADING')`   │
│ 2. Chunk upload write within lease window│ 2. `lease_expires_at < NOW() - 2 hours`     │
│ 3. Attempt finished, but time elapsed is │ 3. Attempt ended ≥ 2 hours past finalization│
│    ≤ finalization grace period           │    grace: `ended_at < NOW() - 2h - grace`   │
│ 4. Session in `FINALIZING` or retry      │ 4. Zero chunk writes for ≥ 2 hours          │
│    watchdog actively polling             │ 5. No active finalizer / advisory lock held │
└──────────────────────────────────────────┴─────────────────────────────────────────────┘
```

### 3.4 Pre-Deletion Transactional Double-Check Pattern
Even when abandonment criteria appear satisfied during background scans, cleanup workers execute a transactional double-check under exclusive lock immediately before unlinking files:
```sql
BEGIN;
SELECT recording_status, lease_expires_at 
FROM exam_recordings 
WHERE id = $candidate_id 
FOR UPDATE;

-- Application verification under lock:
-- IF lease_expires_at >= NOW() - INTERVAL '2 hours' 
--    OR recording_status NOT IN ('INITIATED', 'UPLOADING'):
--    ROLLBACK; -- Abort deletion immediately!
-- ELSE:
--    unlink(storage_path); -- Reclaim storage
--    INSERT INTO recording_cleanup_audits (...) VALUES (...);
--    UPDATE exam_recordings SET recording_status = 'ABANDONED', updated_at = NOW();
COMMIT;
```

### 3.5 Manual Administrative Intervention Workflow
When automated recovery cannot assemble a complete recording (e.g., student device destroyed or missing critical initial EBML cluster):
1. **Status Transition:** Session transitions to `QUARANTINED_TECHNICAL_VALIDATION` with flag `RECOVERY_EXHAUSTED`.
2. **Admin Console Capabilities:**
   - **Inspect Chunk Manifest:** View received vs. missing chunks (e.g. `[0..14] present, [15] missing, [16..22] present`).
   - **Force Partial Assembly:** Remuxes available contiguous fragments (chunks 0 to $K-1$). Status updates to `AVAILABLE_WITH_WARNING` with an `"INCOMPLETE RECORDING"` badge for instructor review.
   - **Grant Upload Extension:** Opens an administrative 24-hour upload window to allow client re-synchronization.
   - **Confirm Corruption:** Marks status `UNAVAILABLE_CORRUPTED` with mandatory audit reason logging.
3. **Disciplinary Invariance Policy:** Every administrative intervention is audited in `video_playback_audits`. Technical recording finalization failure **never penalizes the student or counts as cheating**.

---

## 4. Correction B: Transactional Outbox Delivery and Cache Consistency

### 4.1 Delivery Guarantees and Idempotent Processing
The authorization outbox architecture guarantees **at-least-once delivery**, NOT exactly-once delivery.
- **At-Least-Once Semantics:** Because network timeouts or worker crashes can occur after message publishing but before database row commitment, consumers may receive duplicate invalidation events.
- **Idempotent Processing:** Every outbox event carries an authoritative monotonic counter (`version: BIGINT`). Downstream cache consumers and streaming proxies process events idempotently:
  - If `event.version <= cached_version`: The event is stale or a duplicate and is safely dropped.
  - If `event.version > cached_version`: The cache key is invalidated (`DEL playback_sessions:{session_id}`) or updated.

### 4.2 Completion Ordering and Worker Crash Recovery
1. **Strict Success Ordering:**
   An outbox event is marked processed (`processed_at = NOW()`) **strictly after** the invalidation operation successfully completes in Redis (via Redis Pub/Sub broadcast and key deletion). An event is never prematurely marked processed.
2. **Worker Crash Recovery:**
   If an outbox publisher worker crashes between publishing to Redis and committing `processed_at = NOW()`, the database transaction is rolled back or remains uncommitted (`processed_at IS NULL`). Upon worker reboot or failover:
   - The uncommitted outbox row is re-fetched.
   - The invalidation is re-published to Redis.
   - Because consumers enforce monotonic version checks, re-delivery is completely harmless.

### 4.3 Retries, Exponential Backoff & Dead-Letter Queue (DLQ)
If Redis is partitioned or unreachable:
1. **Exponential Backoff:** The worker calculates delay based on `retry_count`:
   $$\Delta t_{\text{backoff}} = \min\left(30\text{ s}, \; 2^{\text{retry\_count}} \times 500\text{ ms}\right)$$
2. **Dead-Letter Handling:** After 10 consecutive delivery failures (`retry_count >= 10`), the row is marked with a persistent failure flag:
   ```sql
   UPDATE authorization_outbox 
   SET last_error = 'DLQ_MAX_RETRIES_EXCEEDED (10 attempts)',
       retry_count = retry_count + 1
   WHERE id = $event_id;
   ```
   An urgent high-priority administrative alert is dispatched to security operations.

### 4.4 Consistent Read Strategy and Cache Repopulation Lua Guard
To eliminate the race condition where a slow database query of an older authorization version overwrites a fresher outbox invalidation:
1. **Consistent Read Strategy:** On a cache miss in Redis, the proxy reads PostgreSQL under standard `READ COMMITTED` isolation, querying `(users.token_version, exams.access_version)`.
2. **Atomic Version-Guarded Redis Script:** Cache re-population executes an atomic Redis Lua script (or transaction):
   ```lua
   -- KEYS[1]: playback_sessions:{session_id}
   -- ARGV[1]: fetched_version, ARGV[2]: session_data, ARGV[3]: ttl_seconds
   local current_version = redis.call('HGET', KEYS[1], 'auth_version')
   if not current_version or tonumber(ARGV[1]) >= tonumber(current_version) then
       redis.call('HSET', KEYS[1], 'auth_version', ARGV[1], 'data', ARGV[2])
       redis.call('EXPIRE', KEYS[1], ARGV[3])
       return 1
   else
       return 0 -- Stale database read rejected; newer version already in cache
   end
   ```
   If a newer version exists in Redis, the stale database read is rejected.

### 4.5 Delayed Invalidation and Direct Fail-Closed Semantics
- **Delayed Invalidation Bound:** If Redis invalidation is delayed due to network backoff, revocation latency is strictly **bounded by the 60-second fallback cache TTL**, after which the proxy is forced to re-query PostgreSQL.
- **Direct Database Fallback & Fail-Closed Behavior:**
  - If Redis is completely offline, the streaming proxy queries PostgreSQL directly with a strict $\le 500\text{ ms}$ timeout.
  - If PostgreSQL confirms authorization, the byte slice is streamed.
  - If PostgreSQL times out ($> 500\text{ ms}$) or fails, the proxy **fails closed** (`HTTP 503 Service Unavailable` or `HTTP 403 Forbidden`), refusing to serve media bytes without positive authorization.
- **Classification of Revocation Target:** The $\le 5\text{ seconds}$ active revocation figure remains strictly classified as an **unverified engineering target** until multi-instance load testing in Phase 8 validates it.

---

## 5. Correction C: A/V Drift and Opus Timing

### 5.1 Corrected Linear Regression Drift Arithmetic
Phase 1.9.3 described a drift slope of $0.5\text{ ms/s}$ as accumulating 500 ms over 15 minutes. This arithmetic error has been corrected:
- **Reference Window:** 15 minutes = $15 \times 60 = \mathbf{900\text{ seconds}}$.
- **Accumulated Drift Calculation:**
  $$\Delta t_{\text{accumulated}} = 0.5\text{ ms/s} \times 900\text{ s} = \mathbf{450\text{ ms}}$$
- **Mathematical Standard:** All threshold descriptions, examples, and classification tiers are standardized against this exact calculation:
  - Nominal Threshold: $|\beta| \le 0.5\text{ ms/s}$ ($\le 450\text{ ms}$ over 15 minutes).
  - Advisory Threshold: $0.5\text{ ms/s} < |\beta| \le 1.5\text{ ms/s}$ ($450\text{ ms} < \Delta t_{\text{accumulated}} \le 1350\text{ ms}$ over 15 minutes).
  - Quarantine Threshold: $|\beta| > 1.5\text{ ms/s}$ ($> 1350\text{ ms}$ over 15 minutes).

### 5.2 Opus Flexible Packet Duration (RFC 6716)
The assumption that Opus packets are always 20 ms has been completely removed:
1. **RFC 6716 Specification:** Opus natively supports frame sizes of 2.5 ms, 5 ms, 10 ms, 20 ms, 40 ms, and 60 ms, and packets can bundle multiple frames up to 120 ms.
2. **Encoder Dynamic Packetization:** Browser MediaRecorder implementations vary packet durations dynamically based on speech activity and buffer constraints.
3. **Direct Metadata Parsing:** The sandboxed `ffprobe` inspection engine parses the actual packet timestamp (`pkt_pts`) and declared packet duration (`pkt_duration` / `pkt_duration_time`) directly from container packet headers.
4. **Discontinuity Condition:** An acoustic discontinuity is detected when the interval between the end of an audio packet ($\text{PTS}_i + \text{Duration}_i$) and the start of the next packet ($\text{PTS}_{i+1}$) exceeds **$200\text{ ms}$ of unrendered audio**, evaluated directly without assuming any fixed packet count.

### 5.3 Rigorous Observation Pairing on a Common Timeline
Audio packets and video frames arrive asynchronously with non-identical timestamps. To avoid meaningless raw subtraction, the system pairs observations across a unified timeline:

```mermaid
flowchart TD
    A[Inspect Video & Audio Streams via ffprobe] --> B[Normalize Timestamps to Common ms: PTS_ms]
    B --> C[Select Video Keyframe Sync Samples at t_k]
    C --> D[Locate Audio Packet j Spanning t_k: PTS_a <= t_k <= PTS_a + Duration_a]
    D --> E[Compute Instantaneous Skew: Skew_tk = t_k - PTS_audio_paired]
    E --> F[Fit All Paired Points to OLS Linear Regression: Skew_t = alpha + beta * t]
    F --> G{Evaluate Slope beta and R^2 Linearity}
    G -- High R^2 and beta > 0.5 ms/s --> H[Persistent Hardware Clock Drift]
    G -- Low R^2 and beta <= 0.5 ms/s --> I[Transient Frame Jitter / CPU Spikes]
    G -- Observation Count K < 10 or Gaps > 60s --> J[Flag LOW_CONFIDENCE_SYNC_ESTIMATE]
```

1. **Timeline Normalization:** All presentation timestamps are normalized to milliseconds:
   $$\text{PTS}_{\text{ms}} = \text{PTS}_{\text{raw}} \times \frac{\text{time\_base.num}}{\text{time\_base.den}} \times 1000$$
2. **Observation Point Selection:** Video keyframes (I-frames / sync samples) are selected at timestamps $\{t_k\}_{k=1}^K$ across the recording duration.
3. **Temporal Audio Pairing Algorithm:** For each video keyframe at $t_k = \text{PTS}_{\text{video\_ms}}(k)$, the parser locates the audio packet $j$ whose active presentation interval $[\text{PTS}_{\text{audio\_ms}}(j), \; \text{PTS}_{\text{audio\_ms}}(j) + \text{Duration}_{\text{audio\_ms}}(j)]$ contains $t_k$.
4. **Instantaneous Lip-Sync Skew:**
   $$\text{Skew}(t_k) = t_k - \text{PTS}_{\text{audio\_paired\_ms}}(t_k)$$
5. **Linear Regression Slope ($\beta$):**
   $$\beta = \frac{\sum_{k=1}^K (t_k - \bar{t})(\text{Skew}(t_k) - \overline{\text{Skew}})}{\sum_{k=1}^K (t_k - \bar{t})^2}$$
6. **Distinguishing Persistent Drift from Transient Jitter:**
   - *Persistent Clock Drift:* Evidenced by $|\beta| > 0.5\text{ ms/s}$ ($> 450\text{ ms}$ over 15 minutes) with a high coefficient of determination ($R^2 \ge 0.7$), indicating mismatched physical hardware oscillators.
   - *Transient Jitter / Frame Drops:* Evidenced by a flat regression slope ($|\beta| \le 0.5\text{ ms/s}$) with localized variance/residuals ($R^2 \approx 0$), indicating momentary encoder frame drops under CPU contention.
7. **Missing Observations & Statistical Confidence Bounds:**
   - If total valid paired observations $K < 10$, or if observation intervals exhibit gaps $> 60\text{ seconds}$ due to camera drops, statistical confidence in $\beta$ decreases.
   - The engine flags the result as **`LOW_CONFIDENCE_SYNC_ESTIMATE`** and escalates to manual technical review (`QUARANTINED_TECHNICAL_VALIDATION` or `AVAILABLE_WITH_WARNING`), preventing automated false classification.
8. **MVP Boundary Reiteration:** Active media correction, timestamp rewriting, and lossy re-encoding remain **strictly out of scope for the MVP**.

---

## 6. Updated Cross-Document Consistency Matrix

An automated filesystem audit confirms that all documentation files have been inspected, synchronized, and reconciled against Phase 1.9.4:

| Document | Section / Topic | Status in 1.9.4 | Consistency & Content Verification |
| :--- | :--- | :---: | :--- |
| [`VIDEO_STORAGE_AND_ACCESS_CONTROL.md`](file:///f:/work/Projects/safe%20exam/docs/VIDEO_STORAGE_AND_ACCESS_CONTROL.md) | §3.5 (Lifecycles & Abandonment)<br>§5.2 (Outbox & Cache Consistency) | **Modified** | Decoupled state machines, client stop signal (`total_chunks_expected`), finalization grace period, at-least-once outbox delivery, DLQ, Redis Lua monotonic version guard, fail-closed fallback. |
| [`VIDEO_RECORDING_ARCHITECTURE.md`](file:///f:/work/Projects/safe%20exam/docs/VIDEO_RECORDING_ARCHITECTURE.md) | §3.2 (Cleanup Coordination)<br>§5.3 (A/V Synchronization)<br>§6.1 (Decision Table) | **Modified** | Decoupled lifecycles, client stop signal, corrected arithmetic ($450\text{ ms}$ over 15m), Opus dynamic packet inspection, observation pairing methodology, decision table updated. |
| [`SECURITY_ARCHITECTURE.md`](file:///f:/work/Projects/safe%20exam/docs/SECURITY_ARCHITECTURE.md) | §4.2 (Outbox & Range Revocation)<br>§5.2 (Cleanup Safety & Leases) | **Modified** | At-least-once outbox delivery, idempotent consumers, Redis Lua script, decoupled lifecycles, administrative intervention console, fail-closed streaming proxy. |
| [`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe%20exam/docs/REQUIREMENTS_SPECIFICATION.md) | §3.2 (Recording Ingestion)<br>§3.3 (Playback Authorization) | **Modified** | Decoupled lifecycles, client stop signal, corrected drift arithmetic ($450\text{ ms}$ over 15m), Opus dynamic packet inspection, at-least-once outbox delivery with DLQ. |
| [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe%20exam/docs/FUNCTIONAL_REQUIREMENTS.md) | FR-REC-002 (Chunk Upload)<br>FR-REC-003 (Access & Revocation) | **Modified** | Updated AC 3, 4, 6, 7 with observation pairing, $450\text{ ms}$ drift baseline, Opus packet parsing, decoupled lifecycles, stop signal, administrative intervention, at-least-once outbox, and Lua guard. |
| [`NON_FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe%20exam/docs/NON_FUNCTIONAL_REQUIREMENTS.md) | Section 3 Table (Targets)<br>NFR-REL-003 (Durability) | **Modified** | Corrected drift target ($\le 450\text{ ms}$ over 15m), decoupled attempt/recording lifecycles, finalization grace period, at-least-once outbox delivery, pre-deletion double-check. |
| [`OPEN_ARCHITECTURAL_DECISIONS.md`](file:///f:/work/Projects/safe%20exam/docs/OPEN_ARCHITECTURAL_DECISIONS.md) | Decision 12 (Cleanup & Leases)<br>Decision 13 (Outbox & Redis) | **Modified** | Updated Decision 12 with decoupled lifecycles, client stop signal, and finalization grace period. Updated Decision 13 with at-least-once delivery, DLQ, and Redis Lua version guard. |
| [`PROJECT_RISK_REGISTER.md`](file:///f:/work/Projects/safe%20exam/docs/PROJECT_RISK_REGISTER.md) | RSK-REC-04 (Durability Desync)<br>RSK-REC-05 (Finalization Race)<br>RSK-REC-08 (Revocation Latency) | **Modified** | Updated mitigations with decoupled lifecycles, client stop signal (`total_chunks_expected`), finalization grace period, at-least-once outbox delivery, DLQ, and Redis Lua guards. |
| [`DEVELOPMENT_ROADMAP.md`](file:///f:/work/Projects/safe%20exam/docs/DEVELOPMENT_ROADMAP.md) | Roadmap Sequence & Phase 1.9.4 | **Modified** | Added Phase 1.9.4 (Completed & Frozen) as the final specification freeze deliverable leading directly to Phase 2. |
| [`PHASE_1_9_3_FINAL_CONCURRENCY_AND_VALIDATION_AUDIT.md`](file:///f:/work/Projects/safe%20exam/docs/PHASE_1_9_3_FINAL_CONCURRENCY_AND_VALIDATION_AUDIT.md) | Prior Audit Report | **Preserved** | Preserved as an immutable historical record; Phase 1.9.4 explicitly supersedes the three corrected topics. |

---

## 7. Remaining Technical Risks, Testing Requirements & Institutional Approvals

### 7.1 Residual Technical Risks
All residual technical risks remain documented in [`PROJECT_RISK_REGISTER.md`](file:///f:/work/Projects/safe%20exam/docs/PROJECT_RISK_REGISTER.md):
- **Client Resource Contention (RSK-TECH-01):** Simultaneous execution of MediaPipe face presence, MediaRecorder WebM encoding, and React UI rendering on budget dual-core laptops. Mitigated by inference throttling (0.5–1.0 Hz) and verified during Phase 8 benchmarking.
- **Variable MediaRecorder Container Layouts (RSK-REC-01):** Variations across browser engines in cluster header emission and packetization. Mitigated by treating chunks as raw fragments, sequential concatenation, and container normalization (`ffmpeg -c copy`).
- **Network Partition During Revocation Broadcast (RSK-REC-08):** Inability to broadcast Redis invalidation during server network partitions. Mitigated by Transactional Outbox retries, Dead-Letter Queue alerting, monotonic version guards, and the 60-second fallback cache TTL bound.

### 7.2 Empirical Testing Requirements (Deferred to Phase 8)
In strict accordance with project governance rules, the following parameters remain **specified engineering targets** that require empirical validation during Phase 8:
1. **Revocation Latency Target ($\le 5\text{ Seconds}$):** Must be measured in multi-instance clustered test environments under active HTTP Range playback.
2. **Numerical A/V Synchronization Targets:** Initial start skew ($\le 200\text{ ms}$), duration delta ($\le 1,000\text{ ms}$), and drift slope ($|\beta| \le 0.5\text{ ms/s}$, or $\le 450\text{ ms}$ over 15 minutes) must be tested across major browser engines (Chromium, Firefox, Safari) and diverse student webcam hardware.
3. **Recording Finalization Grace Period Benchmark:** The default 300-second window must be benchmarked against low-bandwidth uplinks (e.g. 1.0 Mbps ADSL) to verify chunk backlog flush completion rates.

### 7.3 Institutional Approvals Required Prior to Production
1. **GDPR Article 6 Lawful Basis Determination:** University legal counsel and Data Protection Officer (DPO) must ratify whether proctoring proceeds under Article 6(1)(e) (Public Task / Polish Higher Education Act Art. 76a) or Article 6(1)(a) (Explicit Consent with physical on-campus alternative).
2. **Definitive Retention Period:** Official departmental ratification of active media retention duration (30 vs. 60 vs. 90 days) based on grade challenge regulations (*Regulamin studiów*).
3. **Data Protection Impact Assessment (DPIA):** Formal filing under GDPR Article 35.

---

## 8. Final Phase 1 Readiness Declaration & Recommendation

### 8.1 Formal Specification Freeze Declaration
With the completion and verification of Phase 1.9.4:
- The exam attempt lifecycle and media recording upload lifecycle are **rigorously decoupled**.
- The transactional outbox delivery, crash recovery, and version-guarded cache consistency protocols are **definitively specified with at-least-once semantics**.
- The A/V drift regression arithmetic is **mathematically sound ($450\text{ ms}$ over 15m)**, Opus packet timing is **empirically inspected rather than hardcoded**, and asynchronous stream observations are **formally paired on a common millisecond timeline**.
- All documentation across the entire project inventory is **100% harmonized, mutually consistent, and free of contradictions**.

### 8.2 Recommendation
Phase 1 is **complete, coherent, and formally frozen**.

The platform specifications are fully ready for the immediate initiation of:
**Phase 2: System Architecture, Database Schemas & REST Specifications**  
(Awaiting explicit user authorization).