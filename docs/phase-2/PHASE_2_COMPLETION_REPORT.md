# Phase 2 Completion Report: System Architecture, Database Design & API Specifications

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 2 — System Architecture, Database Design & REST API Contracts  
**Status:** **PHASE 2 COMPLETED — READY FOR PHASE 3 AUTHORIZATION**  
**Author:** Software Architecture & Engineering Team  
**Date of Completion:** November 16, 2026  

---

## 1. Executive Summary

Phase 2 of the graduation project **"Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring"** has been executed to completion under strict documentation-only boundaries. 

The approved and frozen Phase 1 requirements baseline has been translated into an exhaustive, technically implementable, and mathematically verified architectural blueprint. All deliverables reside exclusively under the `docs/phase-2/` directory and encompass:
- Complete system architecture diagrams and modular monolith topology.
- A fully normalized PostgreSQL 16 schema with 19 tables, explicit foreign keys, indexes, partial unique constraints, and database-level immutability rules.
- Comprehensive OpenAPI-style REST API specifications covering 14 distinct functional domains.
- A dual-token authentication and authorization architecture with token family rotation and sub-5-second revocation.
- End-to-end Mermaid sequence diagrams for examination lifecycles and media recording pipelines.
- A deterministic behavioral monitoring and mathematical risk engine with interval union merging and 8 synthetic test scenarios.
- A 19-vector STRIDE security threat model with concrete preventive controls and verification scenarios.
- A full bidirectional requirements traceability matrix verifying 100% coverage of functional requirements, non-functional requirements, and project risks.
- Formal Architecture Decision Records (ADRs) justifying all core trade-offs.

---

## 2. Complete Phase 2 Document Inventory

Every document has been authored, verified, and linked below:

| # | Document Title | File Path & Link | Core Scope & Deliverables |
| :-: | :--- | :--- | :--- |
| **1** | System Architecture | [SYSTEM_ARCHITECTURE.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/SYSTEM_ARCHITECTURE.md) | Modular monolith topology, C4 Context & Container diagrams, 6 internal service modules, trust boundaries, end-to-end data flows, and failure recovery matrices. |
| **2** | Database Design | [DATABASE_DESIGN.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/DATABASE_DESIGN.md) | PostgreSQL 16 schema with 19 normalized tables, ER diagram, partial unique indexes for single active attempt enforcement, append-only audit rules, and zero binary blob storage. |
| **3** | REST API Specification | [REST_API_SPECIFICATION.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/REST_API_SPECIFICATION.md) | Complete OpenAPI-style API contracts across 14 domains with request/response schemas, validation rules, HTTP status codes, rate limits, and audit triggers. |
| **4** | Authentication & Authorization | [AUTHENTICATION_AND_AUTHORIZATION.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/AUTHENTICATION_AND_AUTHORIZATION.md) | Argon2id password hashing, 15m Ed25519 JWT in RAM, `__Host-` rotating refresh cookies, token reuse detection, TOTP MFA, granular RBAC, and negative authorization tests. |
| **5** | Exam Lifecycle & Sequence Diagrams | [EXAM_LIFECYCLE_AND_SEQUENCE_DIAGRAMS.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/EXAM_LIFECYCLE_AND_SEQUENCE_DIAGRAMS.md) | Server-authoritative clocks, state machine transitions, and 10 detailed Mermaid sequence diagrams covering student auth, attempt start, autosave, navigation, and grading. |
| **6** | Recording Architecture & Diagrams | [RECORDING_ARCHITECTURE_AND_SEQUENCE_DIAGRAMS.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/RECORDING_ARCHITECTURE_AND_SEQUENCE_DIAGRAMS.md) | Technical resolution to 8 core media design questions and 14 Mermaid sequence diagrams detailing chunk slicing, 7-step atomic ingestion, stop signals, sandboxed `ffprobe` inspection, Range streaming, and outbox revocation. |
| **7** | Behavioral Monitoring & Risk Engine | [BEHAVIORAL_MONITORING_AND_RISK_ENGINE.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/BEHAVIORAL_MONITORING_AND_RISK_ENGINE.md) | Telemetry pipeline (zero clipboard reading, micro-blur filter), MediaPipe BlazeFace (0.5–1.0 Hz in RAM), formal math formula ($C_k$ caps sum to 100, interval union), 8 synthetic test scenarios, and ethical disclaimers. |
| **8** | Security Threat Model | [SECURITY_THREAT_MODEL.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/SECURITY_THREAT_MODEL.md) | Practical STRIDE threat model detailing 19 attack vectors, impact, preventive controls, detective controls, residual risk ratings, and security verification test scenarios. |
| **9** | Traceability Matrix | [PHASE_2_TRACEABILITY_MATRIX.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/PHASE_2_TRACEABILITY_MATRIX.md) | Full bidirectional traceability matrix mapping all 34 FRs, 8 NFRs, and 19 Risk Register items directly to modules, DB entities, API endpoints, controls, and test cases. |
| **10** | Architectural Decision Records | [PHASE_2_ARCHITECTURAL_DECISIONS.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/PHASE_2_ARCHITECTURAL_DECISIONS.md) | Structured ADRs (Problem, Options, Choice, Rationale, Trade-offs) covering 11 foundational architectural decisions. |
| **11** | Phase 2 Completion Report | [PHASE_2_COMPLETION_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/PHASE_2_COMPLETION_REPORT.md) | Executive sign-off report, consistency audit findings, risk review, and proposed Phase 3 scope. |
| **12** | Phase 2.1 Validation Report | [PHASE_2_1_ARCHITECTURAL_VALIDATION_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/PHASE_2_1_ARCHITECTURAL_VALIDATION_REPORT.md) | Corrective audit resolving route standardization, multi-stage durability, revocation qualification, and formula verification. |
| **13** | Phase 2.2 Corrections Report | [PHASE_2_2_FINAL_CORRECTIONS_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/PHASE_2_2_FINAL_CORRECTIONS_REPORT.md) | Final data integrity, client checksum authority, risk fairness, concurrent upload races, and GDPR classification corrections. |

---

## 3. Architecture & Design Highlights

### 3.1 System Topology & Persistence
- **Modular Monolith Topology:** A unified Node.js / Express deployment partitioned into six distinct internal modules (`auth`, `exam`, `telemetry`, `risk`, `media`, `security`). Avoids microservice orchestration overhead while maintaining clean separation of concerns and enabling atomic transactions.
- **ACID Relational Integrity:** PostgreSQL 16 serves as the single source of truth. Attempt concurrency is strictly governed by `SELECT FOR UPDATE` and a partial unique index (`idx_one_active_attempt_per_student`) that allows sequential historical retakes without violating the single active attempt invariant.
- **Zero Binary Blobs:** Surveillance video and audio chunks are stored strictly in a private disk vault outside the web root (`/vault/recordings/`), never inside PostgreSQL bytea columns.

### 3.2 Media Recording Pipeline & Access Control
- **Multi-Stage Recoverable Ingestion Protocol:** Chunks stream to unique temporary staging files (`staging/chunk_:index_:upload_uuid.part`), server-verified via streaming SHA-256 (client checksum is diagnostic only; mismatch logs warning but does not reject). Concurrent chunk races targeting the same index are serialized via PostgreSQL transactional advisory locks (`pg_advisory_xact_lock`). Staged files are flushed via `fsync` + directory `fsync`, atomically renamed to `.chk`, followed by an isolated relational PostgreSQL commit. Duplicate chunks receive idempotent `HTTP 200 OK`; hash conflicts return `HTTP 409 Conflict`.
- **Decoupled Exam vs Recording Lifecycles:** Exam submission finalizes student answers, but does NOT mark recordings as abandoned. A configurable grace period (`recording_finalization_grace_period_seconds`, default 300s) allows client backlog flushing and stop-signal delivery.
- **Bounded Mid-Stream Revocation:** The Transactional Outbox pattern writes revocation events in the same transaction as permission changes. Monotonic Redis Lua scripts invalidate caches, targeting sub-5-second stream revocation (**unverified engineering target** bounded by 60s fallback TTL; fail-closed enforcement) during active HTTP Range playback.
- **Separation of Capabilities:** Distinct granular permissions for streaming (`recordings:stream`) and downloading (`recordings:download`). Raw video downloading is restricted exclusively to institution-level Admins with signed DPO justification.

### 3.3 Behavioral Telemetry & Deterministic Risk Scoring
- **Privacy by Design & Ephemeral WASM:** DOM listeners capture event metadata only; clipboard contents are strictly unread. MediaPipe BlazeFace runs in client RAM at 0.5–1.0 Hz, emitting discrete presence events (`FACE_ABSENT`, `MULTIPLE_FACES`) with zero facial recognition, biometric template extraction, or voice biometrics. Stored recordings relate to identified or identifiable students and constitute personal data under GDPR Article 4(1), though NOT special-category biometric data under Article 9(1) or Article 4(14) because unique identification processing is strictly prohibited.
- **Strict Bounded Mathematics & Risk Fairness:** Category caps strictly sum to 100 ($C_{\text{TAB}}=35, C_{\text{CLIP}}=20, C_{\text{FACE}}=30, C_{\text{TIME}}=15$). Overlapping blur and tab-away intervals are merged via mathematical union ($\bigcup I$). Correlated copy-blur sequences act as $1.5\times$ multipliers within category caps. All examinees are evaluated on ONE universal common behavioral index ($R_{\text{common}} = S_{\text{TAB}} + S_{\text{CLIP}} + S_{\text{TIME}} \in [0.00, 70.00]$) across identical thresholds ($[0, 21)$ LOW, $[21, 49)$ MEDIUM, $[49, 70]$ HIGH) with explicit `telemetry_completeness` tracking; camera observations ($S_{\text{FACE}} \in [0, 30]$) are reported separately without score contamination or naive scaling.
- **Ethical Human-in-the-Loop Governance:** Permanent UI disclaimer clarifies that risk scores are advisory heuristics that never prove cheating. Missing telemetry and technical dropouts contribute 0 points to the risk formula. Zero automated punishment pathways exist.

---

## 4. Unresolved Institutional Decisions & External Dependencies

The following governance items are intentionally flagged as requiring institutional ratification prior to production deployment:

1. **DPO Sign-Off on Statutory Processing Basis:** While the technical architecture implements remote examination authority under state higher education statutes (e.g., Art. 76a BayHIG) and provides on-campus in-person alternatives, formal legal sign-off by the university Data Protection Officer (DPO) on the institutional DPIA is required (`RSK-PRIV-01`).
2. **Household Collateral Capture Policy:** Pre-exam environmental briefing and policy sign-off for incidental audio/video recording of household third parties (`RSK-PRIV-02`).
3. **Surveillance Media Retention Windows:** The software architecture provides a configurable retention engine (`SYSTEM_RECORDING_RETENTION_DAYS`, `exams.retention_period_days`). Any default retention figures (such as 90 days) cited in templates are strictly illustrative and unapproved; exact retention schedules must be confirmed by university legal counsel based on local student appeal deadlines. Legal holds protect disputed recordings.
4. **Stream Revocation Empirical Benchmarking:** Sub-5-second playback revocation remains an unverified engineering target; formal benchmarking is scheduled for Phase 6.5 and Phase 8.
5. **Emergency Disciplinary Escalation Protocols:** Offline university procedures governing the convening of the academic integrity board following a high-risk instructor investigation remain within university administration purview.

---

## 5. Technical Consistency Audit

A comprehensive internal consistency audit was conducted across all Phase 2 documents:
- **Terminology Alignment:** State machine values (`INITIATED`, `UPLOADING`, `FINALIZING`, `FINALIZING_RETRY`, `COMPLETED`, `FAILED`, `EXPIRED`, `ABANDONED`, `DELETED`) and validation tiers (`PENDING_VALIDATION`, `AVAILABLE`, `AVAILABLE_WITH_WARNING`, `QUARANTINED_TECHNICAL_VALIDATION`, `UNAVAILABLE_CORRUPTED`) are identical across architecture, database, API, and sequence diagrams.
- **Mathematical Uniformity:** Category caps ($35, 20, 30, 15$) and drift regression arithmetic ($0.5\text{ ms/s} \times 900\text{ s} = 450\text{ ms}$ over 15 minutes) are consistently formulated in all documents.
- **Database & API Parity:** Every endpoint in [REST_API_SPECIFICATION.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/REST_API_SPECIFICATION.md) maps directly to verified columns and relationships in [DATABASE_DESIGN.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/DATABASE_DESIGN.md).

---

## 6. Recommended Phase 3 Scope & Readiness

With Phase 2 fully documented and frozen, the project is architecturally ready to enter **Phase 3: Database Implementation & Authentication Infrastructure**.

### Recommended Phase 3 Implementation Steps:
1. **Repository & Workspace Setup:** Initialize the Node.js backend workspace (`package.json`, TypeScript configuration, ESLint/Prettier, folder structure mirroring the modular monolith).
2. **PostgreSQL Database Migrations:** Author executable SQL migration scripts implementing the 19 tables, indexes, partial unique constraints, and append-only database rules specified in `DATABASE_DESIGN.md`.
3. **Database Connection Pool & Health Check:** Implement robust PostgreSQL connection pooling (`pg-pool`) and Redis client connection management.
4. **Authentication & Identity Service Implementation:** Implement Argon2id password hashing, Ed25519 JWT issuance, `__Host-refresh_token` cookie management, token family rotation, and TOTP MFA verification.
5. **Role-Based Access Control Middleware:** Implement `verifyJwt`, `requireRole`, and resource ownership guards.
6. **Integration & Security Test Suite:** Author automated integration tests verifying the security test scenarios (`SEC-VAL-01` through `SEC-VAL-10`).

---

## 7. Strict Execution Boundary Confirmation

**Formal Sign-off Statement:**  
In strict compliance with the execution boundaries of Phase 2:
- **NO** application source code has been written.
- **NO** React components or pages have been created.
- **NO** Express routes or services have been implemented.
- **NO** database migrations or SQL scripts have been executed.
- **NO** npm packages or project dependencies have been installed.
- **NO** work on Phase 3 has been initiated.

The team has ceased execution and awaits explicit user review and approval before proceeding to Phase 3.
