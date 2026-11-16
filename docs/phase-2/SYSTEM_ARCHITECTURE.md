# System Architecture Specification

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 2 — System Architecture, Database Design & REST API Contracts  
**Document ID:** ARCH-01  
**Status:** Approved Architectural Baseline  

---

## 1. Architectural Principles and Design Philosophy

The **Secure Smart Examination Platform** is engineered as a robust, privacy-centric, and defensible academic examination platform. The architecture is guided by five foundational engineering principles:

1. **Security & Privacy by Design:** The client environment (student browser) is treated as an untrusted, adversarial boundary. Security enforcement, grading, timestamping, access control, and telemetry verification occur strictly on the backend. Private audio/video media is isolated from public network routes and protected with granular, role-based authorization.
2. **Defensible Modular Monolith:** To balance architectural rigor, operational simplicity, and feasibility for a university graduation project, the system is designed as a **Modular Monolith**. Rather than introducing distributed microservices—which introduce network partitioning risks, distributed transaction complexities, and high operational overhead—the platform organizes domains into distinct, loosely coupled in-process modules with well-defined interface contracts.
3. **Storage and Database Coordination (Recoverable Multi-Stage Durability):** Binary media streams and relational metadata exist in separate failure domains and **do not form a single distributed atomic transaction**. The architecture coordinates these domains through a multi-stage recoverable workflow (unique staging file `staging/chunk_:index_:upload_uuid.part`, streaming authoritative server SHA-256 calculation, PostgreSQL transactional advisory lock `pg_advisory_xact_lock` for chunk concurrency, serialized duplicate/conflict pre-checks, POSIX crash-durability guarantees via file descriptor `fsync` + parent directory `fsync`, atomic rename to `.chk`, followed by an isolated relational SQL commit), eliminating partial failures through lease mechanisms, duplicate pre-checks, and crash reconciliation.
4. **Authoritative State & Bounded Cache Invalidation:** PostgreSQL serves as the sole authoritative persistence layer for access rights and versioning. An ephemeral Redis cache accelerates playback authorization, synchronized via the **Transactional Outbox Pattern** to ensure at-least-once delivery, idempotent consumer handling, and an **unverified engineering target** of sub-5-second revocation latency (strictly bounded by the 60-second fallback cache TTL; proxy fails closed during outages).
5. **Decoupled Lifecycles & Non-Biometric Human Oversight:** The student examination lifecycle and media upload ingestion lifecycle are strictly decoupled state machines. Technical recording failures or synchronization anomalies never trigger automated disciplinary punishment or automatic exam failure. Telemetry and video evidence exist exclusively to assist human instructors. Telemetry is untrusted client-reported data; face presence detection (MediaPipe BlazeFace in browser RAM) is strictly separated from biometric identification. Stored recordings relate to identified or identifiable students and constitute personal data under GDPR Article 4(1). The platform strictly prohibits processing for unique biometric identification (no facial recognition, biometric template extraction, voiceprints, speaker identification, or emotion recognition); therefore, recordings do NOT constitute Article 9(1) or Article 4(14) biometric data processed for unique identification. Their precise legal classification, lawful processing basis under GDPR Article 6, and retention schedules are unapproved illustrative defaults subject to formal university DPO and legal review.

---

## 2. High-Level Architecture & C4 System Context

### 2.1 System Context Diagram (C4 Level 1)

```mermaid
C4Context
    title System Context Diagram - Secure Smart Examination Platform

    Person(student, "Student / Examinee", "Authenticates, takes timed examinations, receives real-time monitoring notifications, and records webcam/microphone streams.")
    Person(instructor, "Course Instructor", "Authors questions, publishes exams, reviews student attempts, inspects behavioral risk timelines, and streams examination recordings.")
    Person(admin, "System Administrator / DPO", "Manages platform configuration, institutional policies, course enrollments, recording quarantine reviews, and audits.")

    Enterprise_Boundary(b0, "Secure Smart Examination Platform Boundary") {
        System(exam_platform, "Secure Smart Examination Platform", "Provides secure browser-based exam delivery, ephemeral face presence detection, chunked media ingestion, mathematical risk scoring, and backend-proxied media playback.")
    }

    System_Ext(smtp, "Institutional SMTP Server", "Delivers transactional authentication emails, password reset links, and critical security alerts.")
    System_Ext(time_server, "Authoritative NTP Server", "Provides synchronized network clock reference for server-authoritative attempt timing.")

    Rel(student, exam_platform, "Takes exams, submits answers, streams telemetry & video chunks", "HTTPS / TLS 1.3")
    Rel(instructor, exam_platform, "Manages exams, reviews attempts, streams recordings via Range proxy", "HTTPS / TLS 1.3")
    Rel(admin, exam_platform, "Conducts compliance audits, reviews quarantined media, manages users", "HTTPS / TLS 1.3")
    Rel(exam_platform, smtp, "Sends notification emails & security alerts", "SMTPS / TLS")
    Rel(exam_platform, time_server, "Synchronizes system clock", "NTP / UDP 123")
```

---

## 3. Container and Component Architecture (C4 Level 2 & 3)

### 3.1 Container Diagram (C4 Level 2)

```mermaid
graph TD
    subgraph Client Tier ["Client Tier (Untrusted Boundary)"]
        SPA["React SPA Frontend<br/>(JavaScript / React Router)<br/>• Exam UI & Authoritative Timer<br/>• MediaRecorder A/V Slicing<br/>• MediaPipe Face Presence (WASM)<br/>• IndexedDB Transient Backlog"]
    end

    subgraph Edge & Ingress ["Edge & Security Ingress"]
        Proxy["Reverse Proxy / Nginx / TLS Terminator<br/>• TLS 1.3 Termination<br/>• Security Headers (CSP, HSTS)<br/>• Rate Limiting & DoS Shield"]
    end

    subgraph Application Tier ["Application Tier (Node.js / Express Modular Monolith)"]
        API["REST API & Gateway Layer<br/>• Input Validation (Zod Schemas)<br/>• JWT & Ephemeral Token Auth<br/>• RBAC & OWASP Ownership Guards"]
        
        subgraph Core Modules ["In-Process Modular Services"]
            AuthMod["Auth & Session Module<br/>(Argon2id, Refresh Rotation)"]
            ExamMod["Exam Lifecycle Module<br/>(Attempts, Answers, Grading)"]
            MonMod["Telemetry Ingestion Module<br/>(Events, Deduplication, Gaps)"]
            RiskMod["Risk Scoring Engine<br/>(Universal Common Index [0-70] + Camera Mon)"]
            MediaMod["Media Ingestion & Stream Proxy<br/>(7-Step Acceptance, Range Stream)"]
            AuditMod["Audit & Outbox Module<br/>(Outbox Publisher, Append-Only Logger)"]
        end

        Worker["Asynchronous Background Workers<br/>• Outbox Event Dispatcher<br/>• Safe Orphan Cleanup Sweeper<br/>• Finalization Watchdog & Recovery"]
    end

    subgraph Sandbox Tier ["Sandboxed Execution Tier"]
        Parser["Sandboxed Media Parser<br/>• User: media-sandbox (No Sudo)<br/>• RAM tmpfs Volume Mount<br/>• Network: --net=none<br/>• Cgroups: 256MB RAM, 20s SIGKILL<br/>• Executable: ffprobe (execFile)"]
    end

    subgraph Data & Storage Tier ["Data & Persistence Tier"]
        PG[("Authoritative PostgreSQL 16+<br/>• Relational Metadata & Schemas<br/>• Transactional Authorization Outbox<br/>• Append-Only Audit Tables & Rules<br/>• Row Locks & Advisory Locks")]
        Redis[("Redis 7+ In-Memory Cache<br/>• Ephemeral Playback Sessions<br/>• Token Blacklists & Cache Keys<br/>• Pub/Sub Invalidation Bus")]
        Vault[("Private Media Storage Vault<br/>• LocalDiskStorageDriver (Non-Webroot)<br/>• S3-Compatible Driver Interface<br/>• Encrypted at Rest (AES-256)<br/>• Zero Public URLs")]
    end

    SPA -->|HTTPS / REST API| Proxy
    Proxy -->|Reverse Proxy / HTTP| API
    API --> CoreModules
    CoreModules --> PG
    CoreModules --> Redis
    MediaMod -->|Direct Staging Write| Vault
    MediaMod -->|Isolated execFile| Parser
    Worker --> PG
    Worker --> Redis
    Worker --> Vault
```

---

## 4. Module Decomposition & Interface Contracts

The backend modular monolith strictly partitions operational domains into decoupled service layers:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        BACKEND MODULAR MONOLITH BOUNDARIES                             │
├───────────────────┬──────────────────────────────────┬─────────────────────────────────┤
│ MODULE            │ IN-PROCESS SERVICE RESPONSIBILITY│ CORE DATA ENTITIES ACCESSED     │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ `auth-module`     │ User registration, login,        │ `users`, `roles`, `user_roles`, │
│                   │ Argon2id password verification,  │ `refresh_tokens`                │
│                   │ JWT & refresh token rotation.    │                                 │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ `exam-module`     │ Exam creation, question authoring│ `exams`, `exam_assignments`,    │
│                   │ attempt initialization, autosave,│ `questions`, `answer_options`,  │
│                   │ timer watchdog, server grading.  │ `exam_attempts`, `attempt_answers`
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ `telemetry-module`│ Batch ingestion of DOM blurs,    │ `attempt_events`,               │
│                   │ clipboard actions, camera events,│ `behavioral_events`             │
│                   │ deduplication, heartbeat checks. │                                 │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ `risk-module`     │ Execution of formal mathematical │ `risk_assessments`,             │
│                   │ risk formula, category bounds,   │ `risk_assessment_factors`       │
│                   │ interval merging, attributions.  │                                 │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ `media-module`    │ 7-step chunk acceptance, private │ `exam_recordings`,              │
│                   │ storage staging, container copy, │ `recording_chunks`,             │
│                   │ sandboxed ffprobe inspection,    │ `recording_cleanup_audits`      │
│                   │ backend HTTP Range proxying.     │                                 │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ `security-module` │ Granular permission verification,│ `authorization_outbox`,         │
│                   │ Transactional Outbox dispatcher, │ `video_playback_audits`,        │
│                   │ Redis cache sync, fail-closed bus│ `audit_logs`                    │
└───────────────────┴──────────────────────────────────┴─────────────────────────────────┘
```

### 4.1 Detailed Module Specifications

#### 1. Authentication & Session Module (`auth-module`)
- **Responsibility:** Secure credential verification, password hashing, session lifecycle, and token issuance.
- **Inputs:** User credentials (`email`, `password`), refresh token cookies, password reset tokens.
- **Outputs:** Ephemeral signed access JWTs (15-minute lifetime), cryptographically secure refresh token cookies (7-day lifetime), user profiles.
- **Dependencies:** PostgreSQL (`users`, `refresh_tokens`), Argon2id native library, crypto subsystem.
- **Security Boundary:** Validates credentials; enforces password complexity; implements refresh token family rotation; invalidates all family tokens upon reuse detection.
- **Failure Behavior:** Rejects invalid credentials with generic error messages (`HTTP 401 Unauthorized`) to prevent account enumeration. Returns `HTTP 429 Too Many Requests` on brute-force threshold exceedance.

#### 2. Examination Lifecycle Module (`exam-module`)
- **Responsibility:** Exam configuration, student attempt initialization, authoritative countdown tracking, answer autosave, and deterministic grading.
- **Inputs:** Exam configurations, student start requests, question navigation events, answer submission payloads.
- **Outputs:** Sanitized question lists (excluding answer keys), attempt timestamps, autosave acknowledgments, final grades, score summaries.
- **Dependencies:** PostgreSQL (`exams`, `questions`, `exam_attempts`, `attempt_answers`), `auth-module`.
- **Security Boundary:** Enforces PostgreSQL partial unique index (`idx_one_active_attempt_per_student`) ensuring at most one active attempt; strictly validates attempt ownership and server-authoritative submission deadlines (`NOW() <= expires_at + 15s`).
- **Failure Behavior:** If autosave fails due to transient lock contention, returns `HTTP 409 Conflict` allowing client retry from local cache. Automatically transitions expired attempts to `AUTO_SUBMITTED` via background watchdog.

#### 3. Behavioral Telemetry Module (`telemetry-module`)
- **Responsibility:** Ingestion, validation, and deduplication of client-reported behavioral events and server-verified heartbeats.
- **Inputs:** Batched telemetry payloads (`WINDOW_BLUR`, `TAB_HIDDEN`, `CLIPBOARD_COPY`, `FACE_ABSENT`), periodic heartbeats.
- **Outputs:** Idempotently persisted event records in PostgreSQL, gap detection alerts (`TELEMETRY_STREAM_GAP`).
- **Dependencies:** PostgreSQL (`attempt_events`), `exam-module`.
- **Security Boundary:** Treats client payloads as Tier 1 (untrusted); validates `seq_num` monotonicity; deduplicates on `(attempt_id, client_event_id)`; sanitizes diagnostic parameters. Never reads or records clipboard textual payloads.
- **Failure Behavior:** If network disconnects, client buffers events in memory/IndexedDB. Server handles batch insertions using `ON CONFLICT DO NOTHING`, maintaining idempotent resilience.

#### 4. Behavioral Risk Scoring Module (`risk-module`)
- **Responsibility:** Mathematical evaluation of behavioral anomalies upon exam attempt submission.
- **Inputs:** Final attempt telemetry records, exam duration, question switch counts, accommodation flags, camera stream availability.
- **Outputs:** Universal Common Behavioral Risk Index ($R_{\text{common}} \in [0.00, 70.00]$), qualitative risk band (`LOW`, `MEDIUM`, `HIGH`), separated camera observation score ($S_{\text{FACE}} \in [0.00, 30.00]$), camera coverage (`AVAILABLE`, `EXEMPT`, `UNAVAILABLE`), camera monitoring status (`MONITORED`, `NOT_MONITORED`), and JSON factor attributions.
- **Dependencies:** PostgreSQL (`attempt_events`, `risk_assessments`, `risk_assessment_factors`).
- **Security Boundary:** Server-side execution only. Strictly bounded by category caps ($C_{\text{TAB}} = 35$, $C_{\text{CLIP}} = 20$, $C_{\text{TIME}} = 15$). Merges overlapping blur intervals via interval union ($\bigcup I$). Universal non-camera scoring applies identical mathematical thresholds ($[0, 21)$ LOW, $[21, 49)$ MEDIUM, $[49, 70]$ HIGH) for all students without camera-based scaling or contradictory baseline carve-outs.
- **Camera Observation Reporting:** Face telemetry is scored independently ($S_{\text{FACE}} \in [0, 30]$) and presented alongside the common score as a distinct observational dimension. Exempt or unavailable camera states are explicitly flagged as `NOT_MONITORED` with a mandatory non-punitive notice and never contaminate or inflate the common score. Telemetry gaps generate diagnostic audit records but do not fabricate score penalties.

#### 5. Media Ingestion & Playback Module (`media-module`)
- **Responsibility:** 7-step chunk acceptance pipeline, non-atomic storage coordination, container normalization (`ffmpeg -c copy`), sandboxed inspection (`ffprobe`), and authenticated HTTP Range streaming proxy.
- **Inputs:** Binary media chunk PUT requests, client stop signals (`POST /api/recordings/:id/stop`), playback token verification requests, HTTP Range headers (`Range: bytes=start-end`).
- **Outputs:** Chunk acknowledgments (`HTTP 200 OK`), normalized WebM containers, sandboxed validation metrics, streaming media byte slices (`HTTP 206 Partial Content`).
- **Dependencies:** Storage Driver (`LocalDiskStorageDriver`), Sandboxed Parser (`ffprobe`), PostgreSQL (`exam_recordings`, `recording_chunks`), `security-module`.
- **Security Boundary:** Direct binary writes to private vault outside web root; zero public URLs; sandboxed media inspection under dedicated `media-sandbox` user (`--net=none`, RAM tmpfs); active TCP socket destruction (`res.destroy()`) upon permission revocation.
- **Failure Behavior:** Ingestion errors trigger idempotent client retry from IndexedDB. Storage driver unavailability returns `HTTP 507 Insufficient Storage` while preserving relational text answer saving.

#### 6. Security, Authorization & Outbox Module (`security-module`)
- **Responsibility:** Cryptographic token binding, granular RBAC verification, Transactional Outbox event publishing, Redis cache synchronization, and fail-closed authorization enforcement.
- **Inputs:** API request headers, permission change events (instructor reassignments, account suspensions, recording quarantines).
- **Outputs:** Signed ephemeral playback tokens, Redis invalidation broadcasts, authoritative permission decisions.
- **Dependencies:** PostgreSQL (`authorization_outbox`, `video_playback_audits`), Redis 7+ cache/pub-sub.
- **Security Boundary:** PostgreSQL is authoritative source of truth; Transactional Outbox ensures at-least-once invalidation; monotonic version guards (`auth_version`) prevent stale cache overwrites; proxy fails closed (`HTTP 503`/`403`) during infrastructure outages.
- **Failure Behavior:** If Redis is down, permissions commit successfully in PostgreSQL; the outbox worker applies exponential backoff retries. The streaming proxy falls back to direct database queries ($\le 500\text{ ms}$ timeout) and fails closed if the database cannot positively verify rights.

---

## 5. Trust Boundaries and Threat Zones

```mermaid
graph LR
    subgraph Zone0 ["Zone 0: Untrusted Client Boundary"]
        Browser["Student Browser / OS Profile<br/>• Vulnerable to DevTools inspection<br/>• Subject to OS process tampering<br/>• WebCam / Mic capture hardware"]
    end

    subgraph Zone1 ["Zone 1: DMZ & Security Perimeter"]
        Nginx["Reverse Proxy / WAF<br/>• IP Rate Limiting<br/>• TLS 1.3 Termination<br/>• Strict CORS & CSP Header Injection"]
    end

    subgraph Zone2 ["Zone 2: Application Trust Domain"]
        NodeApp["Node.js Application Monolith<br/>• Parameterized SQL queries ($1)<br/>• Cryptographic token signing<br/>• Authorization RBAC & Ownership"]
    end

    subgraph Zone3 ["Zone 3: Media Parser Sandbox"]
        Sandbox["Isolated Parser Sandbox<br/>• User: media-sandbox (No login)<br/>• RAM tmpfs volume only<br/>• Network: --net=none<br/>• CPU/Memory quotas"]
    end

    subgraph Zone4 ["Zone 4: Secure Data Storage Domain"]
        Postgres[("PostgreSQL 16 Database<br/>• Least-privilege app role<br/>• Append-only audit tables<br/>• Defense-in-depth SQL rules")]
        RedisCache[("Redis Session Cache<br/>• Ephemeral session state<br/>• Monotonic version guards")]
        MediaVault[("Private Media Storage Vault<br/>• Non-executable filesystem<br/>• AES-256 encryption at rest<br/>• Zero web server access")]
    end

    Browser -->|Untrusted Network / HTTPS| Nginx
    Nginx -->|Sanitized HTTP Forwarding| NodeApp
    NodeApp -->|Restricted execFile (No Shell)| Sandbox
    NodeApp -->|TCP Connection Pool / SSL| Postgres
    NodeApp -->|TCP Socket / Auth Password| RedisCache
    NodeApp -->|POSIX System Calls (fsync)| MediaVault
```

---

## 6. Detailed Data Flow Architecture

### 6.1 End-to-End Examination Execution Data Flow

```mermaid
sequenceDiagram
    autonumber
    actor Student as Student (Browser)
    participant API as Node.js API Gateway
    participant ExamService as Exam Lifecycle Service
    participant DB as PostgreSQL Database
    participant Cache as Redis Cache

    Student->>API: POST /api/auth/login (email, password)
    API->>DB: Query User & Verify Argon2id Hash
    DB-->>API: User Record & Role (STUDENT)
    API-->>Student: HTTP 200 OK + JWT Access Token + httpOnly Refresh Cookie

    Student->>API: POST /api/attempts (exam_id)
    API->>ExamService: initializeAttempt(student_id, exam_id)
    Note over ExamService,DB: Enforce Partial Unique Index
    ExamService->>DB: INSERT INTO exam_attempts (status='IN_PROGRESS', started_at=NOW(), expires_at=NOW()+duration)
    DB-->>ExamService: Attempt Initialized (attempt_id, expires_at)
    ExamService-->>Student: HTTP 201 Created (Questions without answers, authoritative expires_at)

    loop Every Question Answered
        Student->>API: PUT /api/attempts/:id/answers/:questionId (selected_options)
        API->>ExamService: saveAnswer(attempt_id, questionId, selected_options)
        ExamService->>DB: SELECT status, expires_at FROM exam_attempts WHERE id = $1 FOR UPDATE
        Note over ExamService: Verify attempt is IN_PROGRESS and NOW() <= expires_at + 15s
        ExamService->>DB: UPSERT INTO attempt_answers (attempt_id, question_id, selected_options, saved_at=NOW())
        DB-->>ExamService: Persisted
        ExamService-->>Student: HTTP 200 OK (Autosaved)
    end

    alt Manual Student Submission
        Student->>API: POST /api/attempts/:id/submit
        API->>ExamService: submitAttempt(attempt_id)
        ExamService->>DB: UPDATE exam_attempts SET status='SUBMITTED', submitted_at=NOW() WHERE id=$1
        ExamService->>DB: Execute Deterministic Grading Calculation
        ExamService->>DB: INSERT INTO risk_assessments (Execute Math Formula)
        DB-->>ExamService: Graded & Evaluated
        ExamService-->>Student: HTTP 200 OK (Attempt Finalized)
    else Watchdog Timer Expiration
        Note over ExamService,DB: Background Watchdog detects NOW() > expires_at + 15s
        ExamService->>DB: UPDATE exam_attempts SET status='AUTO_SUBMITTED', submitted_at=expires_at WHERE id=$1
        ExamService->>DB: Execute Grading & Risk Evaluation
    end
```

### 6.2 Chunked Media Ingestion, Sandboxing & Storage Data Flow

```mermaid
sequenceDiagram
    autonumber
    actor Student as Student Browser (MediaRecorder)
    participant API as Ingestion Endpoint
    participant Storage as Local Disk / S3 Driver
    participant Sandbox as Sandboxed ffprobe
    participant DB as PostgreSQL Database

    loop Every 10-Second Timeslice
        Student->>API: PUT /api/v1/recordings/:id/chunks/:index (Binary Payload + Optional X-Client-Checksum)
        Note over API: Step 1: Validate Auth Token & Content-Length <= 10MB
        API->>Storage: Step 2: Stream to Unique Staging File (chunk_:index_:upload_uuid.part) & Compute server_sha256
        Storage-->>API: Staged Bytes & Authoritative server_sha256
        Note over API: Step 3: Diagnostic Check (syntax error -> 400; mismatch -> log warning, proceed with server hash)
        API->>DB: Step 4: BEGIN & SELECT pg_advisory_xact_lock(hashtext(recording_id), chunk_index)
        API->>DB: Step 5: Serialized Pre-Check on (recording_id, chunk_index)
        alt Identical Server Hash Exists
            API->>Storage: Unlink unique staging .part file
            API->>DB: COMMIT (Releases Advisory Lock)
            API-->>Student: HTTP 200 OK (Idempotent Ack)
        else Conflicting Hash Exists
            API->>Storage: Unlink unique staging .part file
            API->>DB: COMMIT (Releases Advisory Lock)
            API-->>Student: HTTP 409 Conflict (Rejection; Existing Immutable Chunk Retained)
        else New Chunk
            API->>Storage: Step 6: fsync() + Atomic Rename (.part -> .chk) + Parent Dir fsync()
            Storage-->>API: Durably Committed to Storage Vault
            API->>DB: Step 7: INSERT INTO recording_chunks (server_verified_checksum) & Extend Lease (+2m)
            API->>DB: COMMIT (Releases Advisory Lock)
            API-->>Student: HTTP 200 OK (Chunk Acknowledged)
        end
    end

    Student->>API: POST /api/recordings/:id/stop (total_chunks_expected: N)
    API->>DB: Verify Chunks 0..N-1 Present & Acquire Exclusive Row Lock (SELECT ... FOR UPDATE)
    API->>DB: UPDATE exam_recordings SET recording_status='FINALIZING', lease_expires_at=NOW()+5m
    API->>Storage: Concatenate Monotonic Chunks 0..N-1 to Raw Assembly Container
    API->>Storage: Normalize Container via ffmpeg -c copy (Rebuild EBML/MP4 headers)
    API->>Sandbox: Execute Sandboxed ffprobe on tmpfs Mount (execFile, --net=none)
    Sandbox-->>API: Stream Metadata (PTS Timestamps, Video VFR steps, Opus Packet Durations)
    Note over API: Evaluate 7-Condition Classification Decision Table
    API->>DB: UPDATE exam_recordings SET recording_status='COMPLETED', validation_tier='AVAILABLE', is_playable=TRUE
    DB-->>API: Finalized
    API-->>Student: HTTP 200 OK (Recording Complete)
```

---

## 7. Operational Resilience and Failure Modes

The platform handles failure scenarios through strictly coordinated defensive mechanisms:

| Subsystem | Potential Failure Mode | Architectural Defense & Recovery Protocol |
| :--- | :--- | :--- |
| **Answer Autosave** | Network dropped during question submission. | Client buffers answer in `LocalStorage`/`IndexedDB`. Autosave retries with exponential backoff. UI renders persistent `"Reconnecting..."` indicator. Server enforces authoritative deadline; student answers preserved. |
| **Media Chunk Ingestion** | Database commit fails after storage write succeeds. | Transaction rolls back cleanly. Storage file remains without database reference (orphan). Server returns `HTTP 500`. Client retains chunk in `IndexedDB` buffer and retries. Orphan sweeper unlinks unreferenced files after 2-hour recovery grace period under per-chunk advisory lock double-check. |
| **Exam Finalization** | Browser tab closed before final chunks upload. | Decoupled lifecycles: Attempt status transitions to `SUBMITTED`, but recording enters `FINALIZING_RETRY`. Configurable `recording_finalization_grace_period_seconds` (default 300s) permits client reconnect and backlog flush. |
| **Media Parser** | Maliciously crafted container attempting parser exploit. | Sandboxed parser runs under non-privileged user `media-sandbox` with `--net=none`, RAM tmpfs mount, 256MB memory cap, and 20s timeout. Malformed payloads crash cleanly, transitioning recording status to `QUARANTINED_TECHNICAL_VALIDATION`. |
| **Authorization Invalidation** | Redis pub/sub broker offline during role change. | Transactional Outbox pattern guarantees that permission mutations and invalidation events commit in the same relational SQL transaction. Outbox worker retries delivery with exponential backoff. Range streaming proxy fails closed (`HTTP 503`/`403`). |
| **Orphan Garbage Collection** | Background cleanup sweeper races with active slow upload. | Multi-layered concurrency safety: active uploads hold `lease_expires_at` in PostgreSQL; finalization acquires row locks (`FOR UPDATE`); cleanup worker enforces 2-hour grace period, acquires per-chunk advisory lock (`pg_advisory_xact_lock`), and executes transactional double-check under lock immediately prior to unlinking. |

---

## 8. Graduation Project Scope Boundaries and Technology Commitments

To guarantee academic delivery without engineering overreach, the architecture establishes strict scope boundaries:

- **Approved Core Technologies:** React (JavaScript SPA), Node.js / Express.js (Modular Monolith), PostgreSQL 16+ (Relational Database & Outbox), Redis 7+ (Session Cache & Invalidation Pub/Sub), `ffmpeg`/`ffprobe` (CLI binaries for remuxing and sandboxed parsing).
- **Approved Capabilities Under Approved Project Policy:**
  - On-device face-presence detection (0.5–1.0 Hz ephemeral WASM in client RAM).
  - Multiple-face presence detection (flags potential second person on screen).
  - Synchronized webcam video recording (local capture via MediaRecorder API).
  - Synchronized microphone audio recording (ambient sound review for human auditors).
  - Post-exam human review of authorized recordings by assigned instructors.
- **Explicit Technical Prohibitions (Zero Implementation):**
  - Facial recognition (matching faces against photo databases or IDs).
  - Identity matching or verification.
  - Biometric template extraction or embedding vector storage.
  - Voice recognition, speaker identification, or voice biometrics.
  - Emotion recognition or sentiment analysis.
  - Speech transcription (Speech-to-Text) or natural language processing (NLP).
  - Automated disciplinary punishments, exam cancellations, or grade changes.
- **Privacy and Data Protection Architecture:**
  - Client-side execution of face detection minimizes network telemetry, but does **NOT** make stored recordings privacy-free or eliminate GDPR personal-data obligations.
  - Stored webcam and audio files relate to identified or identifiable students and constitute personal data under GDPR Article 4(1), but do NOT constitute special-category biometric data under Article 9(1) or Article 4(14) because the platform strictly prohibits processing for the purpose of uniquely identifying a natural person (prohibiting facial recognition, biometric template extraction, voiceprints, speaker identification, and emotion recognition).
  - **Unresolved Institutional & DPO Ratification Boundaries:** The engineering specifications designate lawful basis selection (GDPR Article 6), formal Data Protection Impact Assessment (DPIA), privacy notices, student informed consent workflows, accommodation exemption procedures, and retention schedules as **PENDING FORMAL DPO AND LEGAL RATIFICATION**. The engineering architecture provides technical safeguards and configurable policy bounds, but cannot unilaterally declare statutory legal compliance.
  - Browser telemetry is fundamentally untrusted and client-reported; the backend cannot verify honest execution. Missing face events, camera dropouts, and network interruptions are technical anomalies, not proof of academic misconduct.
- **Architectural Integrity:** Every architectural interface defined in this document is traced directly to the frozen Phase 1 requirements, database designs, and REST contracts.