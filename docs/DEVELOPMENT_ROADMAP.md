# Incremental Development Roadmap

This roadmap organizes the development of the **Secure Smart Examination Platform** into distinct, sequential, and testable phases. In accordance with project governance rules, each phase requires explicit review and approval before subsequent phases are initiated.

---

## Roadmap Overview

```
Phase 1: Requirements Analysis & Feasibility (COMPLETED)
   │
   ▼
Phase 1.5: Technical Audit, Requirements Correction & Validation (COMPLETED)
   │
   ▼
Phase 1.6: Final Technical Corrections & Specification Freeze (COMPLETED)
   │
   ▼
Phase 1.7: Secure Video/Audio Recording Architecture & Security Hardening (COMPLETED)
   │
   ▼
Phase 1.8: Recording Security, Media Integrity & Privacy Validation (COMPLETED)
   │
   ▼
Phase 1.9: Final Recording Architecture & Specification Consistency Review (COMPLETED)
   │
   ▼
Phase 1.9.1: Final Technical Clarifications Before Specification Freeze (COMPLETED)
   │
   ▼
Phase 1.9.2: Final Storage Durability, Media Synchronization & Revocation Audit (COMPLETED)
   │
   ▼
Phase 1.9.3: Final Concurrency, Authorization Consistency & Media Validation Audit (COMPLETED)
   │
   ▼
Phase 1.9.4: Final Recording Lifecycle and Media Timing Corrections (COMPLETED - FROZEN)
   │
   ▼
Phase 2: System Architecture, Database Schemas & REST Specifications (NEXT)
   │
   ▼
Phase 3: Database Foundation & Core Backend Services (Auth, RBAC, Exam CRUD)
   │
   ▼
Phase 4: Core Student Examination Execution & Grading Engine
   │
   ▼
Phase 5: Client-Side Behavioral Telemetry Pipeline (Tab, Clipboard, Timing)
   │
   ▼
Phase 6: Computer Vision Integration (MediaPipe Face Detection)
   │
   ▼
Phase 6.5: Synchronized Audio/Video Recording, Chunked Upload & Storage Pipeline
   │
   ▼
Phase 7: Behavioral Risk Scoring Engine & Instructor Audit Dashboard
   │
   ▼
Phase 8: Security Hardening, Verification & Full Testing Strategy
   │
   ▼
Phase 9: Academic Documentation, Thesis Alignment & Defense Preparation
```

---

## Detailed Phase Breakdown

### Phase 1 to Phase 1.6: Requirements, Audits & Freezes (COMPLETED)
- Baseline requirements, telemetry trust models, formal risk engine mathematics, state transitions, and preliminary legal assessments completed and verified.

---

### Phase 1.7 to Phase 1.9.4: Recording Architecture, Security Hardening & Final Consistency (COMPLETED)
- **Phase 1.7:** Incorporated mandatory synchronized webcam video and microphone audio recording, private server storage, 10-second chunking, and separate streaming vs. download permissions.
- **Phase 1.8:** Corrected media integrity models, eliminated unverified biometric/retention claims, added 16 deterministic failure recovery workflows, and established strict least-privilege DB audit logging.
- **Phase 1.9:** Finalized durable upload acceptance contract (7-step transaction with server SHA-256 and conflict detection), fully isolated media-parser sandbox architecture (`ffprobe`), mid-stream playback token revocation on HTTP Range requests, decoupled Polish Act Art. 76a from blanket GDPR lawful basis, expanded project risk register to 18 comprehensively scored risks, and froze all specification baselines.
- **Phase 1.9.1:** Resolved variable MediaRecorder chunk semantics, millisecond-based A/V sync definition and benchmark targets, multi-stage durability across non-atomic storage and PostgreSQL failure domains, bounded playback revocation propagation ($\le 5$s), and fail-closed authorization semantics.
- **Phase 1.9.2:** Reconciled crash durability (parent directory `fsync` vs atomic visibility) and object store ETag reality; normalized A/V timestamps across differing time bases with 5 distinct metrics and 4 anomaly classification states; resolved cache TTL vs. 5-second unverified revocation target, active socket destruction (`res.destroy()`), and fail-closed semantics.
- **Phase 1.9.3:** Specified concurrency-safe orphan cleanup with explicit states, active PostgreSQL leases, finalization row locks, and double-check patterns; established PostgreSQL authoritative persistence with Transactional Outbox pattern for Redis invalidation; normalized A/V metrics with linear regression drift slope and 7-condition deterministic classification table; verified total document inventory.
- **Phase 1.9.4:** Decoupled exam attempt and recording lifecycles, established post-exam finalization window and client stop signal (`total_chunks_expected`), refined outbox to at-least-once delivery with idempotent consumers, DLQ, and atomic Redis Lua version guards, corrected drift regression arithmetic ($0.5\text{ ms/s} \times 900\text{ s} = 450\text{ ms}$ over 15m), eliminated Opus fixed 20ms packet assumption in favor of dynamic container header inspection, and defined observation pairing on a common presentation timeline.
- **Completed Deliverables:**
  - `docs/VIDEO_RECORDING_ARCHITECTURE.md`
  - `docs/VIDEO_STORAGE_AND_ACCESS_CONTROL.md`
  - `docs/SECURITY_ARCHITECTURE.md`
  - `docs/RECORDING_PRIVACY_AND_RETENTION.md`
  - `docs/PROJECT_RISK_REGISTER.md`
  - `docs/REQUIREMENTS_SPECIFICATION.md`
  - `docs/FUNCTIONAL_REQUIREMENTS.md`
  - `docs/NON_FUNCTIONAL_REQUIREMENTS.md`
  - `docs/MVP_SCOPE.md`
  - `docs/OPEN_ARCHITECTURAL_DECISIONS.md`
  - `docs/PHASE_1_9_FINAL_CONSISTENCY_REPORT.md`
  - `docs/PHASE_1_9_1_FINAL_CLARIFICATIONS.md`
  - `docs/PHASE_1_9_2_FINAL_TECHNICAL_AUDIT.md`
  - `docs/PHASE_1_9_3_FINAL_CONCURRENCY_AND_VALIDATION_AUDIT.md`
  - `docs/PHASE_1_9_4_FINAL_LIFECYCLE_AND_TIMING_CORRECTIONS.md`
- **Definition of Done:** All documentation fully harmonized; specifications frozen; ready for Phase 2 initiation upon user approval.

---

### Phase 2: System Architecture and Detailed Design
- **Objective:** Produce comprehensive architectural blueprints: relational database schema (ERD), OpenAPI/Swagger REST specifications, attempt state machine diagrams, media chunking contracts, and mathematical risk-scoring formula.
- **Expected Deliverables:**
  - `docs/DATABASE_DESIGN.md` (PostgreSQL schema with `exam_recordings`, `recording_chunks`, `video_playback_audits`, partial unique indexes, check constraints, foreign key cascades).
  - `docs/API_SPECIFICATION.md` (REST endpoint contracts including chunk upload and HTTP Range streaming).
  - `docs/RISK_SCORING_FORMULA.md` (formal implementation specification for the risk scoring engine).
  - `docs/ARCHITECTURE_DIAGRAMS.md` (sequence and component diagrams).
- **Dependencies:** Approval of Phase 1.7.
- **Definition of Done:** Architectural blueprints finalized and approved; zero application implementation code written.

---

### Phase 3: Database Implementation & Core Backend Services
- **Objective:** Initialize backend workspace, configure PostgreSQL connection pooling, apply migrations, and implement secure authentication, refresh token rotation, RBAC, and examination/question management APIs.
- **Expected Deliverables:**
  - Node.js/Express workspace with PostgreSQL migrations.
  - Auth module (Registration locked to `STUDENT`, Login, Rotating Refresh Tokens with reuse invalidation, Argon2/bcrypt).
  - Exam & Question CRUD endpoints with resource-ownership guards (`exam.instructor_id == req.user.id`).
- **Dependencies:** Approval of Phase 2.
- **Definition of Done:** All auth and CRUD endpoints functional, passing 100% of integration tests with database persistence verified.

---

### Phase 4: Core Student Examination Execution & Grading Engine
- **Objective:** Build the student examination interface and backend state machine for running timed exams, handling autosave, and executing server-side grading.
- **Expected Deliverables:**
  - React SPA with React Router, student exam viewer, and instructor management views.
  - Server-authoritative timer with auto-submission upon expiration.
  - Answer autosave pipeline (`PUT /api/attempts/:id/answers/:questionId`) with local offline recovery.
  - Automated grading engine calculating student scores and recording attempt completion.
- **Dependencies:** Approval of Phase 3.
- **Definition of Done:** An end-to-end exam can be created by an instructor, taken by a student, automatically graded, and results displayed.

---

### Phase 5: Client-Side Behavioral Telemetry Pipeline
- **Objective:** Implement the first three behavioral monitoring components: tab/window visibility monitoring, clipboard monitoring, and question timing telemetry.
- **Expected Deliverables:**
  - React telemetry hooks tracking `visibilitychange`, `window.blur/focus`, `copy/paste/cut`, and question dwell times.
  - Client-side event batching queue with automatic retry and sequence numbering.
  - Backend event ingestion endpoint (`POST /api/attempts/:id/events`) with idempotent deduplication.
- **Dependencies:** Approval of Phase 4.
- **Definition of Done:** All non-camera behavioral events accurately captured, transmitted in batches, and stored in the database.

---

### Phase 6: Computer Vision Integration (MediaPipe Face Detection)
- **Objective:** Integrate on-device, client-side face presence and multi-face detection using MediaPipe Face Detection (BlazeFace) running via WebAssembly/WebGL.
- **Expected Deliverables:**
  - Pre-exam camera check component in React (verifying permission, framing, and light).
  - Throttled sampling loop with empirical benchmarking (0.5–1.0 Hz) running inference in browser memory.
  - Face absence and multiple-face event dispatcher integrating with the Phase 5 telemetry queue.
- **Dependencies:** Approval of Phase 5.
- **Definition of Done:** Webcam presence detection operational entirely in-browser; events correctly logged in database upon trigger.

---

### Phase 6.5: Synchronized Audio/Video Recording, Chunked Upload & Storage Pipeline
- **Objective:** Implement synchronized webcam video and microphone audio capture using MediaRecorder API, resilient 10-second chunk uploads, private storage drivers, and HTTP Range streaming.
- **Expected Deliverables:**
  - Browser MediaRecorder integration capturing synchronized WebM/MP4 chunks.
  - Client-side SHA-256 chunk hashing and `IndexedDB` retry buffer.
  - Backend chunk ingestion endpoint with idempotency and container validation.
  - Private filesystem / MinIO storage driver (`IStorageService`).
  - Backend-proxied HTTP Range streaming endpoint (`GET /api/recordings/:id/stream`).
  - Strict separation of download permissions and immutable playback audit logging.
- **Dependencies:** Approval of Phase 6.
- **Definition of Done:** Synchronized video and audio recorded, uploaded in chunks, assembled, stored in private storage, and playable via authorized instructor stream.

---

### Phase 7: Behavioral Risk Scoring Engine & Instructor Dashboard
- **Objective:** Implement the isolated Behavioral Risk Scoring Engine and the rich instructor investigation dashboard with synchronized audio/video playback.
- **Expected Deliverables:**
  - Standalone Risk Scoring Service module calculating 0–100 score, category, and factor breakdown.
  - Instructor dashboard with attempt filtering, risk score badges, interactive chronological event timelines, and synchronized video/audio player.
- **Dependencies:** Approval of Phase 6.5.
- **Definition of Done:** Instructors can inspect any completed attempt, review the explainable risk score calculation, and review the synchronized media recording.

---

### Phase 8: Security Hardening, Verification & Full Testing Strategy
- **Objective:** Conduct rigorous end-to-end security audits, automated stress testing, and edge-case verification across all test tiers.
- **Expected Deliverables:**
  - OWASP Top 10 automated and manual security verification.
  - IDOR and recording download permission penetration tests.
  - Performance load test (k6/Artillery) evaluating p95 chunk upload latency under concurrent load.
- **Dependencies:** Approval of Phase 7.
- **Definition of Done:** Zero high/critical vulnerabilities identified; all automated test suites passing cleanly; comprehensive test report generated.

---

### Phase 9: Academic Documentation, Thesis Alignment & Defense Prep
- **Objective:** Synthesize architectural documentation, performance benchmarks, and user guides into ready-to-defend university thesis materials.
- **Expected Deliverables:**
  - Complete thesis technical chapters (Architecture, Security, GDPR Compliance, Heuristic Evaluation).
  - Installation and deployment manual (Docker Compose or local setup instructions).
  - Live graduation demonstration script.
- **Dependencies:** Approval of Phase 8.
- **Definition of Done:** Complete project ready for university defense, fully documented, reproducible, and verifiable.
