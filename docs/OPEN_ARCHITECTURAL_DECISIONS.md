# Open Architectural Decisions & Trade-Off Register

This document provides a structured analysis of all strategic architectural, cryptographic, and algorithmic decisions for the **Secure Smart Examination Platform**. Each decision details available options, trade-offs, security implications, complexity, recommendations, and whether it must be decided now or deferred to implementation benchmarks.

---

## Decision 1: Password Hashing Algorithm (Argon2id vs. bcrypt)
- **Available Options:**
  - *Option A:* Argon2id (via `argon2` native package).
  - *Option B:* bcrypt (work factor >= 12 via `bcrypt` / `bcryptjs`).
- **Advantages & Disadvantages:**
  - *Option A (Argon2id):* Winner of the Password Hashing Competition; state-of-the-art memory-hard resistance against GPU/ASIC cracking. Disadvantage: Requires native C++ compilation (`node-gyp`), which can encounter environment issues on Windows.
  - *Option B (bcrypt):* Universally supported, rock-solid stability, zero-friction installation on Windows. Disadvantage: Susceptible to FPGA/ASIC acceleration compared to memory-hard Argon2id.
- **Security Implications:** Both provide robust defense-in-depth when properly salted; Argon2id provides superior resistance against high-budget hardware cracking.
- **Development Complexity:** Argon2id is Moderate (due to Windows build tools); bcrypt is Low.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Argon2id) with Option B (bcrypt) as an automatic pre-approved fallback** if native Windows compilation fails.

---

## Decision 2: Webcam & Microphone Media Container and Codecs
- **Available Options:**
  - *Option A:* WebM container with VP8 video and Opus audio (`video/webm;codecs=vp8,opus`).
  - *Option B:* MP4 container with H.264 video and AAC audio (`video/mp4;codecs=avc1,mp4a`).
  - *Option C:* Dynamic client negotiation (Option A primary, Option B fallback for Safari).
- **Advantages & Disadvantages:**
  - *Option A:* Open-source, royalty-free, native streaming support across Chromium/Firefox, superior voice quality at low bitrates via Opus.
  - *Option B:* Universal hardware acceleration on Apple devices.
  - *Option C:* Ensures 100% browser compatibility without requiring server-side real-time transcoding.
- **Security Implications:** Handled by standard browser HTML5 `<video>` elements without external plugins.
- **Development Complexity:** Low (simple MIME negotiation check).
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option C (WebM/Opus primary, MP4/AAC Safari fallback).**

---

## Decision 3: Audio/Video Playback Delivery Architecture (Proxied vs. Presigned URLs)
- **Available Options:**
  - *Option A:* Backend-proxied HTTP Range streaming (`GET /api/recordings/:id/stream`).
  - *Option B:* Short-lived presigned S3 object storage URLs.
- **Advantages & Disadvantages:**
  - *Option A:* Real-time authorization on every byte slice; zero storage bucket exposure; immediate revocation if role changes; detailed seek auditing. Disadvantage: Proxies stream bytes through Node.js process.
  - *Option B:* Direct client-to-bucket transfer; offloads server network. Disadvantage: URL remains valid until expiration even if user is logged out; less granular playback auditing.
- **Security Implications:** Option A eliminates public URL leakage and guarantees strict IDOR/BOLA prevention.
- **Development Complexity:** Option A is Moderate (implementing HTTP 206 range piping); Option B is Low.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Backend-Proxied HTTP Range Streaming).**

---

## Decision 4: Recording Download Permission Control
- **Available Options:**
  - *Option A:* Separate download permission (`recordings:download`) distinct from streaming (`recordings:stream`); download disabled by default for instructors.
  - *Option B:* Bundled permission (any user who can view a recording can also download the raw media file).
- **Advantages & Disadvantages:**
  - *Option A:* Strongly mitigates the risk of sensitive domestic student recordings leaking onto unmanaged personal instructor laptops.
  - *Option B:* Convenient for instructors. Disadvantage: Severe GDPR liability and student privacy backlash.
- **Security Implications:** Critical data loss prevention control.
- **Development Complexity:** Low (separate RBAC permission check).
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Strictly Separated Download Permission).**

---

## Decision 5: Camera & Microphone Exempt Accommodation Workflow
- **Available Options:**
  - *Option A:* Functional administrative boolean flag (`recording_exempt: true`) without storing medical or disability data.
  - *Option B:* Storing disability classification, medical justification, or supporting documents directly in the platform database.
- **Advantages & Disadvantages:**
  - *Option A:* Fully compliant with GDPR Article 9 (Data Minimization); zero sensitive medical data stored; simple database schema.
  - *Option B:* Violates data minimization, creates massive liability if database is leaked.
- **Security Implications:** Option A completely eliminates special category health data exposure risks.
- **Development Complexity:** Low.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Functional Administrative Flag Only).**

---

## Decision 6: Telemetry and Chunk Ingestion Transport
- **Available Options:**
  - *Option A:* Batched REST API endpoints (`PUT /api/recordings/:id/chunks/:index` and `POST /api/attempts/:id/events`) every 10s with client-side buffer.
  - *Option B:* Persistent bidirectional WebSockets (`ws://` / Socket.io).
- **Advantages & Disadvantages:**
  - *Option A:* Stateless, resilient to temporary network drops, easy to scale across multiple instances, trivial idempotent deduplication via SHA-256 chunk digests and event UUIDs.
  - *Option B:* Sub-second real-time streaming, but requires stateful reconnect handling, sticky sessions, and complex clustering.
- **Security Implications:** REST is easier to rate-limit, validate, and protect.
- **Development Complexity:** Option A is Low; Option B is High.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Batched REST API with Local Buffer).**

---

## Decision 7: Telemetry & Media Retention Schedule
- **Available Options:**
  - *Option A:* Configurable retention framework: Active media files purged after an institutionally approved window (e.g. 30–90 days) unless paused by an active legal hold; summary scores and verified checksums retained per institutional exam record policies.
  - *Option B:* Indefinite retention of media.
  - *Option C:* Immediate deletion upon exam submission.
- **Advantages & Disadvantages:**
  - *Option A:* Balances student domestic privacy (GDPR storage limitation) with due process during grade appeals. Requires institutional DPO approval.
  - *Option B:* High GDPR liability under Article 5(1)(e).
  - *Option C:* Destroys evidentiary records, leaving faculty defenseless during student grade appeals.
- **Decision Timing:** **Decide Now as Configurable Architecture; Finalize Parameters with DPO.**
- **Recommended Choice:** **Option A (Configurable Retention Architecture with DPO Ratification).**

---

## Decision 8: Numerical Performance Targets Governance
- **Available Options:**
  - *Option A:* Strict tiering: classify targets into Agreed Requirements, Proposed Engineering Targets, and Unverified Assumptions with Phase 8 load testing.
  - *Option B:* Asserting unverified performance benchmarks as fixed factual requirements.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Tiered Performance Governance).**

---

## Decision 9: Chunk Upload Durability & Storage/DB Coordination Protocol
- **Available Options:**
  - *Option A:* Multi-stage durable acceptance transaction across separate failure domains: Stream to temporary staging file (`.part`); confirm durability via POSIX `fsync()` and parent directory `fsync()` where supported (or S3 PUT write ACK without ETag hash reliance); execute atomic rename/promotion; check for identical hash (idempotent HTTP 200) or hash conflict (HTTP 409 rejection with no overwrite); and commit PostgreSQL `recording_chunks` metadata before returning HTTP 200.
  - *Option B:* Client-driven hash acceptance: Trust client-declared SHA-256 header and immediately acknowledge before storage confirmation or database commit.
- **Advantages & Disadvantages:**
  - *Option A:* Prevents data loss, corrupt chunk persistence, and race-condition chunk clobbering. Guarantees consistency between storage driver and PostgreSQL without requiring impossible cross-system atomic transactions.
  - *Option B:* Slightly faster upload response times, but high vulnerability to client tampering, silent network corruption, and storage/DB desynchronization.
- **Security Implications:** Option A eliminates tampering and ensures verifiable audit integrity.
- **Development Complexity:** Moderate.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Multi-Stage Durable Acceptance with PostgreSQL Commit Ordering).**

---

## Decision 10: Media Parser Sandboxing Architecture
- **Available Options:**
  - *Option A:* Fully sandboxed `ffprobe` execution: dedicated unprivileged OS user (`media-sandbox`), read-only root, RAM-backed `tmpfs`, disabled network (`--net=none`), strict resource limits (256MB RAM, 20s timeout), array-based invocation via `execFile` without shell interpretation.
  - *Option B:* Direct shell execution of `ffprobe` via standard `child_process.exec` using default application user privileges.
- **Advantages & Disadvantages:**
  - *Option A:* Defends host infrastructure against malicious media container exploits (buffer overflows, heap corruption, SSRF, or shell injection). Isolates parser failures into status `QUARANTINED`.
  - *Option B:* Simpler to code, but introduces severe Remote Code Execution (RCE) and local denial-of-service risks.
- **Security Implications:** Option A provides vital defense-in-depth against weaponized media files.
- **Development Complexity:** Moderate.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Fully Sandboxed Media Parser via execFile).**

---

## Decision 11: Playback Revocation on HTTP Range Requests & Fail-Closed Semantics
- **Available Options:**
  - *Option A:* Ephemeral playback session tokens verified against a fast session cache / Redis store and authorization version counter on every HTTP Range slice. Active invalidation targets $\le 5\text{ seconds}$ revocation delay (unverified engineering target), bounded by a 60-second fallback cache TTL upon network partition. Active sockets are terminated (`res.destroy()`) and unconfirmed sessions fail closed (HTTP 503/403).
  - *Option B:* Self-contained stateless JWT checked only at initial player load.
- **Advantages & Disadvantages:**
  - *Option A:* Enforces strict least privilege with bounded revocation delay if an instructor is reassigned, an account is suspended, or an admin revokes access, without making unachievable instantaneous claims. Fail-closed posture ensures unconfirmed sessions cannot stream.
  - *Option B:* Simpler stateless architecture, but permits unauthorized playback to continue until token expiration even after permissions are revoked.
- **Security Implications:** Option A strictly enforces least privilege and prompt session revocation.
- **Development Complexity:** Moderate.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Bounded Cache-Validated Playback Tokens with Fail-Closed Semantics).**

---

## Decision 12: Safe Orphan Cleanup, Lease Coordination, and Concurrency Control
- **Available Options:**
  - *Option A:* Multi-layered concurrency control with decoupled attempt and recording state machines, explicit upload states (`INITIATED`, `UPLOADING`, `FINALIZING`, `COMPLETED`, `FAILED`, `EXPIRED`, `ABANDONED`), configurable post-exam finalization window (`recording_finalization_grace_period_seconds`, default 300s), client stop signal reporting `total_chunks_expected`, active PostgreSQL leases (`lease_expires_at`), exclusive locks during finalization (`SELECT ... FOR UPDATE`), distributed advisory locks for cleanup workers (`pg_try_advisory_lock`), a mandatory 2-hour grace period past lease expiry and attempt completion, an immediate transactional double-check under lock prior to unlinking storage objects, and an administrative intervention console for unrecovered finalizations.
  - *Option B:* Simple cron job unlinking files older than 24 hours based on filesystem timestamps without database lease verification or row locks.
- **Advantages & Disadvantages:**
  - *Option A:* Mathematically eliminates race conditions where an active slow upload or late finalization assembly is clobbered by background sweepers. Ensures that student attempt submission never triggers premature media cleanup. Guarantees safety across clustered workers.
  - *Option B:* Trivial to implement, but suffers severe race conditions during slow uploads, finalization retries, or server clock drifts, risking permanent media loss.
- **Security Implications:** Eliminates accidental evidence destruction and maintains verifiable audit trails via `recording_cleanup_audits`.
- **Development Complexity:** Moderate.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Decoupled Lifecycles & Lease-Coordinated Concurrency with Pre-Deletion Double-Check).**

---

## Decision 13: Transactional Outbox for Authoritative Authorization Propagation
- **Available Options:**
  - *Option A:* Transactional Outbox pattern where permission changes (reassignments, suspensions, quarantines) write invalidation events to an `authorization_outbox` table in the same SQL transaction, drained by an asynchronous retry worker publishing to Redis. Delivers at-least-once semantics with idempotent consumers, marks outbox events processed strictly after Redis succeeds, recovers from worker crashes, incorporates Dead-Letter Queue (DLQ) handling after 10 retries, and enforces atomic Redis Lua version checks to prevent stale database reads from overwriting fresher cache invalidations.
  - *Option B:* Direct dual-write where backend controllers update PostgreSQL and immediately attempt `redis.publish()`.
- **Advantages & Disadvantages:**
  - *Option A:* Guarantees consistency between PostgreSQL (authoritative source of truth) and Redis (acceleration cache). If Redis fails, the DB commit succeeds and invalidations are reliably retried once Redis recovers. Monotonic versioning discards delayed or out-of-order events.
  - *Option B:* Fragile dual-write. If Redis is down or network drops during commit, Redis retains stale authorized state, leading to critical unauthorized playback leaks.
- **Security Implications:** Eliminates authorization desynchronization and unauthorized media access.
- **Development Complexity:** Moderate.
- **Decision Timing:** **Decide Now.**
- **Recommended Choice:** **Option A (Transactional Outbox Pattern with At-Least-Once Delivery and Monotonic Lua Guard).**
