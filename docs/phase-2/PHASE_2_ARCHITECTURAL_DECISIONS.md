# Phase 2 Architectural Decision Records (ADRs)

**Document Version:** 2.0.0  
**Phase:** 2 — System Architecture & Detailed Design  
**Status:** Approved Architectural Specification Baseline  
**Classification:** Architectural Governance & Decision Records  

---

## 1. Overview & ADR Governance

This document records the foundational architectural decisions made during Phase 2 of the **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring**. Every architectural decision is evaluated across technical feasibility, security guarantees, maintainability, and alignment with graduation project delivery deadlines.

### ADR Index:
- [ADR-001: System Architecture Topology (Modular Monolith vs. Microservices)](#adr-001-system-architecture-topology-modular-monolith-vs-microservices)
- [ADR-002: Primary Persistence Engine (Normalized PostgreSQL vs. Document Store)](#adr-002-primary-persistence-engine-normalized-postgresql-vs-document-store)
- [ADR-003: Examination Concurrency Control (Row-Level Locking vs. Optimistic Locking)](#adr-003-examination-concurrency-control-row-level-locking-vs-optimistic-locking)
- [ADR-004: Surveillance Video Streaming Architecture (Authenticated Range Proxy vs. Presigned URLs)](#adr-004-surveillance-video-streaming-architecture-authenticated-range-proxy-vs-presigned-urls)
- [ADR-005: Authorization Invalidation Propagation (Transactional Outbox vs. Direct Dual-Write)](#adr-005-authorization-invalidation-propagation-transactional-outbox-vs-direct-dual-write)
- [ADR-006: Media Assembly Pipeline (Remuxing Stream-Copy vs. Full Video Re-Encoding)](#adr-006-media-assembly-pipeline-remuxing-stream-copy-vs-full-video-re-encoding)
- [ADR-007: Behavioral Computer Vision Processing (Client-Side Ephemeral WASM vs. Server-Side CV)](#adr-007-behavioral-computer-vision-processing-client-side-ephemeral-wasm-vs-server-side-cv)
- [ADR-008: Forensic Audit Log Immutability (PostgreSQL Database Rules vs. Blockchain Ledger)](#adr-008-forensic-audit-log-immutability-postgresql-database-rules-vs-blockchain-ledger)
- [ADR-009: Accessibility Accommodation Privacy (Functional Boolean Flags vs. Medical Data Storage)](#adr-009-accessibility-accommodation-privacy-functional-boolean-flags-vs-medical-data-storage)
- [ADR-010: Legal Processing Basis & Retention Schedule (Institutional DPIA Submission vs. Unilateral Assumption)](#adr-010-legal-processing-basis--retention-schedule-institutional-dpia-submission-vs-unilateral-assumption)
- [ADR-011: Chunk Upload Concurrency & Checksum Authority (PostgreSQL Advisory Locks vs. Client Checksum Authority)](#adr-011-chunk-upload-concurrency--checksum-authority-postgresql-advisory-locks-vs-client-checksum-authority)

---

## ADR-001: System Architecture Topology (Modular Monolith vs. Microservices)

- **Decision ID:** `ADR-001`
- **Status:** **APPROVED**
- **Context:** The examination platform requires high-speed coordination between authentication, exam lifecycles, answer submissions, telemetry ingestion, media storage, and risk scoring. We must select a system topology balancing scalability, development speed, and operational complexity.
- **Options Considered:**
  1. *Microservices Architecture:* Independent deployment units for Auth, Exam Engine, Telemetry, and Media Services communicating via gRPC/RabbitMQ.
  2. *Modular Monolith:* A single Node.js/Express deployment unit with strictly partitioned internal modules (`auth`, `exam`, `telemetry`, `risk`, `media`, `security`) sharing a normalized database and Redis cache.
- **Selected Option:** **Option 2: Modular Monolith**
- **Rationale:**
  - Microservices introduce distributed transactions, network partitioning latency, complex container orchestration (Kubernetes), and operational failure modes disproportionate to a graduation project scope.
  - A modular monolith enforces strict architectural boundaries in-process while enabling immediate atomic transactions across exam attempts and audit logs.
  - Horizontal scaling is straightforward: multiple stateless monolithic instances run behind an Nginx load balancer, sharing PostgreSQL and Redis.
- **Security Impact:** Eliminates inter-service network attack surfaces and complex mTLS certificate management between internal microservices.
- **Complexity Impact:** Drastically reduces deployment and local testing friction; developer setup requires only Node.js, PostgreSQL, and Redis.
- **MVP Impact:** Guarantees on-time project completion within academic scheduling constraints.
- **Trade-offs:** Scaling is coarse-grained (scaling media ingestion scales the whole monolith), but easily managed by provisioning modest compute nodes or worker process flags.

---

## ADR-002: Primary Persistence Engine (Normalized PostgreSQL vs. Document Store)

- **Decision ID:** `ADR-002`
- **Status:** **APPROVED**
- **Context:** The platform manages relational entities (users, roles, exams, attempts, questions, answers) alongside high-throughput telemetry and media chunk metadata.
- **Options Considered:**
  1. *NoSQL Document Store (MongoDB):* Flexible schemas for questions and telemetry; loose relationships.
  2. *Relational PostgreSQL 16 (Normalized with JSONB):* ACID compliance, foreign key integrity, row-level locks, partial unique indexes, and native JSONB indexing.
- **Selected Option:** **Option 2: Normalized PostgreSQL 16**
- **Rationale:**
  - Academic examinations demand absolute transactional integrity (ACID). An answer submission or attempt finalization cannot tolerate eventual consistency anomalies.
  - PostgreSQL partial unique indexes (`idx_one_active_attempt_per_student`) provide ironclad enforcement of the single active attempt constraint at the database engine level.
  - PostgreSQL JSONB columns provide full document flexibility for polymorphic question metadata and telemetry payloads while retaining relational referential integrity.
- **Security Impact:** Strong role-based table permissions, native parameterized prepared statements, and SQL injection immunity.
- **Complexity Impact:** Requires structured schema migrations, but avoids manual data integrity reconciliation code.
- **MVP Impact:** Highly stable and verifiable data layer for automated testing and academic grading defense.
- **Trade-offs:** Slightly higher write latency compared to unindexed document appends, fully mitigated by connection pooling (`pg-pool`) and batched telemetry inserts.

---

## ADR-003: Examination Concurrency Control (Row-Level Locking vs. Optimistic Locking)

- **Decision ID:** `ADR-003`
- **Status:** **APPROVED**
- **Context:** Multiple concurrent requests can target an active examination attempt: simultaneous autosave requests, countdown auto-submission sweeps, manual student submissions, and heartbeat updates. Race conditions could permit answers to be recorded after time expiry or corrupt attempt status.
- **Options Considered:**
  1. *Optimistic Concurrency Control (Version Counters):* Each write checks `WHERE version = expected_version`; conflicts abort and retry on client.
  2. *Pessimistic Row-Level Locking (`SELECT FOR UPDATE`):* Critical state transitions lock the attempt row for the duration of the database transaction.
- **Selected Option:** **Option 2: Pessimistic Row-Level Locking (`SELECT FOR UPDATE`)**
- **Rationale:**
  - In high-stress examination scenarios (e.g., student spamming answer saves in the final 5 seconds), optimistic lock retries create client jitter, failed answer writes, and student panic.
  - Row locks on `exam_attempts` are held for milliseconds during in-memory answer validation and upsert, eliminating race conditions between manual submission and automated deadline sweeps.
- **Security Impact:** Prevents post-expiration answer injection and double-submission exploits.
- **Complexity Impact:** Minimal; implemented directly in service transaction handlers.
- **MVP Impact:** Zero data loss or corruption during boundary-condition exam submissions.
- **Trade-offs:** Contention on a single attempt row if client emits overlapping requests, mitigated by client-side debouncing (500 ms) on answer inputs.

---

## ADR-004: Surveillance Video Streaming Architecture (Authenticated Range Proxy vs. Presigned URLs)

- **Decision ID:** `ADR-004`
- **Status:** **APPROVED**
- **Context:** Recorded student webcam and microphone media contains sensitive domestic surveillance. We must choose how authorized instructors stream video during post-exam forensic review.
- **Options Considered:**
  1. *S3 Presigned URLs:* Backend generates a pre-authenticated direct bucket URL valid for 15–60 minutes; client browser streams directly from object storage.
  2. *Authenticated Backend HTTP Range Proxy:* Media storage volume is completely private (zero public access); backend authenticates every HTTP Range request, verifies course ownership, checks active revocation, and streams byte buffers.
- **Selected Option:** **Option 2: Authenticated Backend HTTP Range Proxy**
- **Rationale:**
  - Presigned URLs cannot be revoked mid-playback once issued. If an instructor's course assignment is revoked or an administrator account is suspended, a presigned URL remains valid until expiration.
  - Presigned URLs expose underlying storage domain names, bucket names, and internal path structures to client browsers.
  - The authenticated backend proxy targets sub-5-second playback revocation (**unverified engineering target**, bounded by the 60-second fallback cache TTL), validates ephemeral (60s) HMAC playback tokens on every Range request, logs fine-grained byte-level playback audits (`video_playback_audits`), enforces fail-closed semantics upon cache/DB failure, and ensures zero public ingress to video storage.
- **Security Impact:** Absolute confidentiality of student surveillance; zero unauthenticated storage exposure.
- **Complexity Impact:** Backend must handle HTTP 206 Partial Content range slicing and stream piping, a standard, robust Node.js feature.
- **MVP Impact:** Completely eliminates third-party cloud vendor lock-in; works identically on local disk storage or private S3 buckets.
- **Trade-offs:** Video traffic passes through backend compute bandwidth, acceptable for post-exam asynchronous instructor reviews (typically 1–5 concurrent instructor streams).

---

## ADR-005: Authorization Invalidation Propagation (Transactional Outbox vs. Direct Dual-Write)

- **Decision ID:** `ADR-005`
- **Status:** **APPROVED**
- **Context:** When an instructor's exam assignment is revoked or an account is suspended, the revocation must propagate immediately to Redis cache to terminate active video streaming sessions.
- **Options Considered:**
  1. *Direct Dual-Write:* Backend updates PostgreSQL and immediately calls `redis.del()` in the same route handler.
  2. *Transactional Outbox with Monotonic Redis Lua Scripts:* Revocation writes an invalidation event to `authorization_outbox` within the PostgreSQL transaction; a dedicated worker dispatches invalidations to Redis with at-least-once delivery, idempotent consumer handling, and atomic Lua monotonic version guards.
- **Selected Option:** **Option 2: Transactional Outbox with Monotonic Redis Lua Scripts**
- **Rationale:**
  - Direct dual-writes inevitably desynchronize if the database commits but Redis is unreachable, or if the process crashes between operations, leaving zombie permissions in cache.
  - The Transactional Outbox guarantees that permission changes and outbox records commit atomically.
  - Monotonic version checking in Redis Lua scripts (`fetched_version >= current_redis_version`) prevents slow database reads from overwriting newer cache invalidations.
- **Security Impact:** Guarantees bounded revocation ($\le 5.0\text{ seconds}$ unverified engineering target; 60s fallback TTL) without distributed cache corruption; enforces fail-closed semantics (`HTTP 503/403`) if database or cache cannot verify access.
- **Complexity Impact:** Introduces a lightweight background outbox poller and Redis Lua script.
- **MVP Impact:** Bulletproof access control defensible in academic and industry evaluations.
- **Trade-offs:** Invalidation has a slight async polling latency (target $\le 5$s unverified target), well within security requirements.

---

## ADR-006: Media Assembly Pipeline (Remuxing Stream-Copy vs. Full Video Re-Encoding)

- **Decision ID:** `ADR-006`
- **Status:** **APPROVED**
- **Context:** Client browsers upload 10-second MediaRecorder chunks (WebM/Opus or MP4). Upon exam completion, chunks must be assembled into a single playable archival video file.
- **Options Considered:**
  1. *Full Video Re-Encoding (`ffmpeg -c:v libvpx -c:a libopus`):* Transcodes all audio/video packets from raw bitstreams.
  2. *Stream-Copy Remuxing (`ffmpeg -c copy`):* Concatenates chunk containers, rewrites container headers/cues, and validates timestamps without re-encoding bitstreams.
- **Selected Option:** **Option 2: Stream-Copy Remuxing (`ffmpeg -c copy`)**
- **Rationale:**
  - Full video transcoding is extremely CPU- and memory-intensive; transcoding a 60-minute 720p video takes 5–15 minutes of 100% CPU utilization per student, crashing the server during batch exam submissions.
  - Stream-copy remuxing simply repacks existing H.264/VP8 and Opus packets into a continuous WebM/Matroska container, completing in **$< 3\text{ seconds}$** with negligible CPU overhead.
  - Container header inspection and PTS timestamp analysis identify drift or packet loss without re-encoding.
- **Security Impact:** Minimizes CPU Denial of Service vulnerability during exam conclusion periods.
- **Complexity Impact:** Significantly simpler and more reliable than complex transcoding pipelines.
- **MVP Impact:** Enables high-concurrency exam completion on standard developer workstations or modest VPS instances.
- **Trade-offs:** If a client browser produces inconsistent codecs mid-session, remuxing will flag the file for review; however, since the MediaRecorder session is continuous, codec parameters remain identical across all chunks.

---

## ADR-007: Behavioral Computer Vision Processing (Client-Side Ephemeral WASM vs. Server-Side CV)

- **Decision ID:** `ADR-007`
- **Status:** **APPROVED**
- **Context:** The platform requires face presence monitoring (detecting student absence or multi-person collusion) during examination sessions.
- **Options Considered:**
  1. *Server-Side Computer Vision:* Client streams live video frames to backend; server executes OpenCV/YOLO inference pipelines.
  2. *Client-Side Ephemeral WASM (MediaPipe BlazeFace):* Inference executes in student browser memory at 0.5–1.0 Hz; only discrete telemetry state events are transmitted to backend.
- **Selected Option:** **Option 2: Client-Side Ephemeral WASM (MediaPipe BlazeFace)**
- **Rationale:**
  - Server-side CV requires enormous GPU/CPU infrastructure, massive real-time network bandwidth, and creates severe single-point-of-failure bottlenecks.
  - Ephemeral client-side inference respects privacy-by-design: no facial images or biometric embeddings leave browser RAM.
  - Throttling to 0.5–1.0 Hz consumes $< 5\%$ CPU on modern client devices.
  - Backend is protected from heavy computational load, receiving only lightweight JSON telemetry events (`FACE_ABSENT`, `MULTIPLE_FACES`).
  - **Explicit Boundaries:** Prohibits facial recognition, biometric template extraction, emotion recognition, voice recognition, and speech transcription; permits face-presence detection and multiple-face detection.
- **Security & Privacy Impact:**
  - Eliminates centralized storage of biometric templates; complies with GDPR data minimization.
  - Browser-side processing does **NOT** make stored recordings privacy-free or eliminate GDPR personal-data obligations. Stored media files relate to identified or identifiable students and constitute personal data under GDPR Article 4(1), though NOT special-category biometric data under Article 9(1) or Article 4(14) because unique identification processing is strictly prohibited. Stored media requires strict vault storage, parameterized retention purges (with figures such as 90 days being strictly illustrative and unapproved defaults subject to DPO ratification), and access controls.
  - Browser telemetry is untrusted client-reported data; missing face events are not proof of misconduct, and technical dropouts do not add penalty points.
- **Complexity Impact:** Shifts inference execution to client WebAssembly bundle, keeping backend lean.
- **MVP Impact:** Allows scalable proctoring on standard web hosting without expensive GPU clusters.
- **Trade-offs:** Client-side execution can theoretically be blocked by technical students; this is mitigated by heartbeat stream gap detection and triangulated review against recorded video.

---

## ADR-008: Audit Log Tamper Resistance (PostgreSQL Append-Only Rules & Role Separation vs. External WORM/Ledger)

- **Decision ID:** `ADR-008`
- **Status:** **APPROVED**
- **Context:** System events (logins, answer submissions, role modifications, video streaming, risk assessments) must be recorded with strong tamper resistance and audit integrity.
- **Options Considered:**
  1. *Blockchain / Distributed Ledger (Hyperledger / Ethereum):* Commits audit hashes to a decentralized ledger.
  2. *PostgreSQL Append-Only Rules, Role Separation & Periodic Batch Verification:* Application database role granted `SELECT` and `INSERT` only; database rules cancel any attempted `UPDATE` or `DELETE`; periodic SHA-256 batch digests detect retroactive alterations.
- **Selected Option:** **Option 2: PostgreSQL Append-Only Rules, Role Separation & Periodic Batch Verification**
- **Rationale:**
  - Blockchain introduces excessive computational overhead, external node dependencies, transaction fees, and immense operational fragility without providing commensurate academic value.
  - Relational database rules (`DO INSTEAD NOTHING` on UPDATE/DELETE) combined with PostgreSQL role permissions provide strong application-level tamper resistance against compromised services, operator mistakes, and SQL injection attacks.
  - Database WAL archiving supports point-in-time recovery and continuous backup.
  - Periodic cryptographic batch hashing (SHA-256 chained hashes over exported audit dumps) provides tamper-evident detection of retroactive record modification.
- **Security Impact:** Protects forensic audit history against application-level compromises.
- **Complexity Impact:** Low; configured via native SQL DDL scripts and standard role management.
- **MVP Impact:** Reliable, native relational logging with sub-millisecond write latency.
- **Trade-offs & Explicit Limitations:**
  - **Limits of Database Protection:** Database-level rules and role separation protect against application users, but **do not prevent tampering by a PostgreSQL superuser (`postgres`) or an infrastructure administrator with root filesystem access**, who can disable database rules or alter storage blocks.
  - **Prospective Future Control (External WORM Destination):** If institutional compliance requires hardware-enforced immutability against root insiders, streaming audit records to an independently managed Write-Once-Read-Many (WORM) storage destination (such as AWS S3 Object Lock in Compliance mode) is designated as a prospective future architectural enhancement, not an already-implemented database feature.

---

## ADR-009: Accessibility Accommodation Privacy & Risk Fairness (Universal Common Index vs. Medical Storage & Scaled Inflation)

- **Decision ID:** `ADR-009`
- **Status:** **APPROVED**
- **Context:** Students with disabilities or medical conditions may require accommodations (e.g., webcam monitoring exemption, extended time). We must decide: (1) how accommodations are stored without medical privacy violations, and (2) how behavioral risk is calculated without discriminating against accommodated examinees.
- **Options Considered:**
  1. *Medical Record Storage & Proportional Risk Scaling ($100/70$):* Upload medical notes; scale remaining category points by $1.43\times$.
  2. *Single Universal Common Behavioral Index & Separated Camera Reporting:* Store only functional flags (`is_recording_exempt: true`); evaluate ONE common non-camera index ($R_{\text{common}} = S_{\text{TAB}} + S_{\text{CLIP}} + S_{\text{TIME}} \in [0.00, 70.00]$) identically for all students under strict mathematical thresholds ($[0, 21)$ LOW, $[21, 49)$ MEDIUM, $[49, 70]$ HIGH); report camera observation separately ($S_{\text{FACE}} \in [0, 30]$) with explicit coverage (`AVAILABLE`, `EXEMPT`, `UNAVAILABLE`) and non-punitive notice.
- **Selected Option:** **Option 2: Single Universal Common Behavioral Index & Separated Camera Reporting**
- **Rationale:**
  - Storing medical diagnoses violates GDPR Article 9 "Special Category Data" and privacy by design. The platform stores only the functional technical flag.
  - Naively multiplying non-camera points by $100/70$ artificially inflated raw baseline activity (e.g. 21.56 points jumping to 30.80 points, escalating an accommodated student from LOW to MEDIUM risk purely due to their accommodation).
  - Similarly, contradictory "LOW (BASELINE)" exception carve-outs created arbitrary dual standards where identical event telemetry yielded different classifications.
  - Evaluating ONE common score across identical thresholds ($[0, 21)$ LOW, $[21, 49)$ MEDIUM, $[49, 70]$ HIGH) guarantees absolute mathematical parity. A student with 21.56 points is classified as MEDIUM regardless of accommodation or camera presence.
  - Camera telemetry is isolated into an independent observational dimension ($S_{\text{FACE}} \in [0, 30]$). Exempt or unavailable sessions are flagged `NOT_MONITORED` with a non-punitive notice and contribute zero points to the common score.
- **Security & Ethical Impact:** Eliminates high-risk biometric and health data from application database; guarantees strict mathematical fairness under accessibility nondiscrimination mandates.
- **Complexity Impact:** Simplifies risk schema and scoring engine; eliminates discriminatory scaling multipliers.
- **MVP Impact:** Ethically defensible, privacy-first design adhering to strict data minimization.
- **Trade-offs:** Offline coordination required between university disability office and platform administrator, which aligns with standard institutional governance.

---

## ADR-010: Legal Processing Basis & Retention Schedule (Institutional DPIA Submission vs. Unilateral Assumption)

- **Decision ID:** `ADR-010`
- **Status:** **APPROVED (PENDING DPO RATIFICATION)**
- **Context:** Continuous video/audio recording of students in domestic environments touches sensitive personal privacy. An engineering team cannot unilaterally declare lawful data processing basis or definitive legal retention policies.
- **Options Considered:**
  1. *Unilateral Engineering Assumption:* Hardcode GDPR Article 6(1)(f) "Legitimate Interest" and an arbitrary 30-day retention period without institutional consultation.
  2. *Institutional DPIA Submission with Configurable Architecture:* Architect a configurable retention engine (with illustrative default parameters such as 90 days explicitly disclaimed as unapproved) and submit a formal Data Protection Impact Assessment (DPIA) questionnaire to institutional Data Protection Officers (DPO) and university legal counsel for formal ratification.
- **Selected Option:** **Option 2: Institutional DPIA Submission with Configurable Architecture**
- **Rationale:**
  - Under GDPR, universities cannot rely on "consent" (Article 6(1)(a)) due to the clear power imbalance between student and institution, nor on unilateral legitimate interest where national higher education laws govern remote examinations.
  - The platform implements statutory remote exam authority under Higher Education Acts (e.g., Art. 76a BayHIG) and provides on-campus in-person alternatives for students unwilling or unable to be recorded.
  - Stored video and audio files relate to identified or identifiable students and constitute personal data under GDPR Article 4(1), but do NOT constitute special-category biometric data under Article 9(1) or Article 4(14) because the platform strictly prohibits processing for unique biometric identification. Definite legal classification, Article 6 lawful basis, and retention schedules are unapproved illustrative defaults subject to formal university DPO and legal review.
  - While DPO and Administrators manage retention policies and legal holds, the DPO role does not grant video playback or download permissions by default.
  - All retention periods (e.g., 90 days), rolling backup lifecycles (e.g., 14 days), and audit preservation schedules (e.g., 1–5 years) are strictly illustrative, unapproved defaults subject to formal DPO and legal ratification.
  - Configuration of retention parameters and legal holds is elevated to `ADMINISTRATOR` and `DPO` roles (instructors denied), with per-exam overrides constrained by DPO-ratified minimum and maximum bounds.
  - Legal holds protect disputed recordings from automated purging during appeals or investigations.
- **Security Impact:** Complete regulatory defensibility; clear boundary between software engineering and institutional legal governance.
- **Complexity Impact:** Parameterized retention cleaner worker in background with advisory-locked double-check cleanup pattern and 3-tier deletion lifecycle.
- **MVP Impact:** Realistic, enterprise-grade governance expected in professional engineering and graduation project defenses.
- **Trade-offs:** Requires explicit disclaimer in documentation that final retention periods and lawful bases are subject to institutional DPO sign-off prior to production deployment.

---

## ADR-011: Chunk Upload Concurrency & Checksum Authority (PostgreSQL Advisory Locks vs. Client Checksum Authority)

- **Decision ID:** `ADR-011`
- **Status:** **APPROVED**
- **Context:** Concurrent requests targeting `(recording_id, chunk_index)` can race across filesystem staging, deduplication pre-checks, and relational database insertion. Furthermore, untrusted clients supply checksum headers that could be spoofed or out of sync. Holding locks across streaming network uploads causes database connection exhaustion.
- **Options Considered:**
  1. *Client Checksum Authority & Optimistic Database Retries:* Server trusts client-declared hash; rejects upload on hash mismatch (HTTP 400); relies solely on SQL unique constraint violation for concurrency control.
  2. *Pre-Transaction Streaming, Authoritative Server Hashing & Scoped Transactional Advisory Locking:* Server generates unique staging path (`staging/chunk_:index_:upload_uuid.part`) and streams bytes outside database locks while computing authoritative SHA-256 (client header is diagnostic only; mismatch logs warning but does not reject); opens database transaction and acquires `pg_advisory_xact_lock(hashtext(recording_id), chunk_index)` only during publication; performs serialized pre-check, atomic publication (with same-filesystem check and `EXDEV` cross-device fallback), and relational commit; coordinates cleanup with active session guards, 2-hour recovery grace periods, and advisory locking double-checks.
- **Selected Option:** **Option 2: Pre-Transaction Streaming, Authoritative Server Hashing & Scoped Transactional Advisory Locking**
- **Rationale:**
  - Client-supplied checksums are untrusted telemetry. Making client checksums authoritative or rejecting mismatched hashes (HTTP 400) creates fragile client dependency and allows client-controlled denial of service. Authoritative server hashing guarantees verifiable integrity.
  - Streaming to unique staging filenames (`upload_uuid.part`) completely outside database transactions eliminates database connection starvation and lock contention during slow client uploads.
  - Scoped PostgreSQL transactional advisory locks (`pg_advisory_xact_lock`) serialize concurrent duplicate/conflict pre-checks, ensuring clean idempotent ACKs (HTTP 200) for identical uploads, security conflict rejection (HTTP 409) for conflicting uploads, crash recovery reconciliation for existing unreferenced files, and zero race conditions during filesystem rename.
  - Provides deterministic recovery across all 11 failure-injection scenarios.
- **Security Impact:** Eliminates filesystem race conditions, prevents chunk tampering/overwriting, guarantees crash durability, and protects database connections from denial-of-service starvation.
- **Complexity Impact:** Requires wrapping chunk publication and orphan cleanup in advisory-locked database transactions.
- **MVP Impact:** High-reliability chunked media pipeline impervious to client retries, network flakiness, and concurrent worker races.
- **Trade-offs:** Advisory locks serialize uploads targeting the exact same chunk index; different chunks or different recordings execute completely in parallel without contention.

---

## 2. Summary Table of Architectural Decisions

| Decision ID | Domain | Chosen Solution | Core Benefit |
| :--- | :--- | :--- | :--- |
| **ADR-001** | System Topology | Modular Monolith | Rapid delivery, zero distributed transaction overhead, low operational friction. |
| **ADR-002** | Persistence | Normalized PostgreSQL 16 | ACID guarantees, partial unique indexes for single-attempt rules, native JSONB. |
| **ADR-003** | Concurrency | Row-Level Locks (`FOR UPDATE`) | Eliminates race conditions between student submit and automated time expiry. |
| **ADR-004** | Video Playback | Authenticated Backend Range Proxy | Sub-5s revocation target, zero public URLs, detailed byte-level audit logging. |
| **ADR-005** | Invalidation | Transactional Outbox + Redis Lua | Monotonic, atomic cache invalidations without distributed dual-write corruption. |
| **ADR-006** | Media Assembly | Stream-Copy Remuxing (`ffmpeg -c copy`)| Completes in $< 3\text{s}$, eliminates CPU DoS, preserves original packet bitstreams. |
| **ADR-007** | Computer Vision| Client-Side WASM (MediaPipe) | Volatile RAM execution, zero biometric template leaks, lightweight backend. |
| **ADR-008** | Audit Integrity| PostgreSQL Rules & Role Separation | Native database append-only protection; bounded by superuser access. |
| **ADR-009** | Accessibility | Functional Flags & Dual-Index Reporting | Excludes Art. 9 medical data; eliminates artificial risk score inflation. |
| **ADR-010** | Legal Basis | Configurable Retention + DPIA Submission| Legally sound separation of engineering mechanisms from institutional DPO policy. |
| **ADR-011** | Chunk Ingestion | Advisory Locks & Server Checksum Authority| Serializes concurrent chunk races; prevents filesystem collisions; ensures data integrity. |
