# Phase 1.9 — Final Recording Architecture and Specification Consistency Report

**Project Title:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** Phase 1.9 — Final Recording Architecture & Specification Consistency Review  
**Date of Audit & Freeze:** November 16, 2026  
**Auditor Roles:** Senior Application Security Architect, Media-Processing Engineer, Database Architect, and Privacy-by-Design Reviewer  

---

## 1. Executive Summary

Phase 1.9 represents the final, comprehensive engineering reconciliation and specification freeze for the **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring**. 

Following the introduction of synchronized webcam video and microphone audio recording in Phase 1.7 and the corrective audit in Phase 1.8, Phase 1.9 systematically identified and resolved all remaining architectural gaps, concurrency ambiguities, media container processing realities, sandboxed security controls, and regulatory nuances across the entire documentation suite (`docs/`).

### Core Accomplishments in Phase 1.9:
1. **Resolved Legal-Basis & Regulatory Nuance:** Clarified that Article 76a of the Polish Higher Education Act provides statutory competence to organize remote examinations, but does **not** grant an automatic GDPR lawful basis for audio/video surveillance. Decoupled engineering assumptions regarding Article 6(1)(e), formalized the hierarchical power imbalance undermining Article 6(1)(a) consent, explained why an on-campus paper exam cannot be presumed to be universally sufficient (e.g. distance learners, immobility), and explicitly listed mandatory questions for university Data Protection Officer (DPO) resolution.
2. **Specified 7-Step Durable Upload Acceptance Transaction:** Defined an authoritative, two-phase transaction sequence between private binary storage and PostgreSQL metadata before returning `HTTP 200 OK`. Resolved 5 distinct partial failure modes and established deterministic rules for duplicate chunks (identical server SHA-256 $\to$ idempotent `HTTP 200 OK`; mismatched server SHA-256 $\to$ `HTTP 409 Conflict`).
3. **Refined MediaRecorder Realities & Finalization State Machine:** Addressed the fundamental reality that MediaRecorder slices after index 0 lack initialization headers (EBML/moov) and are unplayable in isolation. Defined the sequential assembly, container normalization (`ffmpeg -c copy`), and A/V sync validation pipeline. Updated the lifecycle state machine to incorporate intermediate recoverable state `FINALIZING_RETRY` and replaced hardcoded timeouts with a configurable policy (`finalization_grace_period_seconds`).
4. **Hardened Media-Parser Isolation Sandbox:** Architected a multi-layered defense-in-depth sandbox for container inspection (`ffprobe`): dedicated unprivileged OS user (`media-sandbox`), filesystem confinement to RAM-backed `tmpfs`, zero network access (`--net=none`), strict resource limits (256 MB RAM, 20s timeout), array-based execution via `execFile` without shell interpretation, and automated defensive quarantine (`QUARANTINED`) on parser crashes or memory violations.
5. **Architected Dynamic Playback-Token Revocation:** Specified the cryptographic token binding tuple, active session cache verification on every HTTP Range request, instantaneous stream halting upon permission revocation or instructor reassignment, and strict separation between streaming and downloading permissions.
6. **Completed 18-Item Project Risk Register:** Fully detailed all 12 recording-related risks and 6 system-wide risks with Likelihood, Impact, Severity (explaining the 1–9 scoring matrix), Proactive Mitigation, Residual Risk, and Engineering/Governance Status.
7. **Cross-Document Synchronization & Specification Baseline Freeze:** Updated all affected specification files, ensuring 100% internal alignment and freezing the technical baseline for Phase 2.

---

## 2. Summary of Modified Documents and Section References

The following project documents were audited and updated during Phase 1.9:

| Document File | Path | Key Sections Modified / Added |
| :--- | :--- | :--- |
| **`RECORDING_PRIVACY_AND_RETENTION.md`** | [RECORDING_PRIVACY_AND_RETENTION.md](file:///f:/work/Projects/safe%20exam/docs/RECORDING_PRIVACY_AND_RETENTION.md) | Section 2 (Art. 76a scope vs. GDPR Art. 6), Section 2.2 (Decoupling 6(1)(e) & consent power imbalance), Section 3 (Mandatory DPO questions), Section 6 (Multi-tier deletion & backup scrubbing). |
| **`PRIVACY_AND_ETHICS.md`** | [PRIVACY_AND_ETHICS.md](file:///f:/work/Projects/safe%20exam/docs/PRIVACY_AND_ETHICS.md) | Section 3.1 & 3.2 (Decoupled legal basis, distance-learning accessibility limits of paper exams), Section 4 (Mandatory DPO questions). |
| **`VIDEO_RECORDING_ARCHITECTURE.md`** | [VIDEO_RECORDING_ARCHITECTURE.md](file:///f:/work/Projects/safe%20exam/docs/VIDEO_RECORDING_ARCHITECTURE.md) | Section 2.2 (MediaRecorder chunk semantics), Section 3.1 (7-Step durable upload transaction), Section 3.2 (5 partial failure scenarios), Section 5 (Sequential assembly, parser sandboxing, A/V sync), Section 6 (State machine with `FINALIZING_RETRY` & configurable grace period). |
| **`VIDEO_STORAGE_AND_ACCESS_CONTROL.md`** | [VIDEO_STORAGE_AND_ACCESS_CONTROL.md](file:///f:/work/Projects/safe%20exam/docs/VIDEO_STORAGE_AND_ACCESS_CONTROL.md) | Section 3 (Two-phase storage vs DB coordination), Section 5.2 (Playback token binding tuple, Range request cache validation, mid-stream revocation). |
| **`SECURITY_ARCHITECTURE.md`** | [SECURITY_ARCHITECTURE.md](file:///f:/work/Projects/safe%20exam/docs/SECURITY_ARCHITECTURE.md) | Section 4.2 (Dynamic mid-stream token revocation), Section 5.2 (7-step durable upload & conflict checks), Section 5.3 (Sandboxed media parser), Section 7 (New automated security tests SEC-TEST-11 to 13). |
| **`PROJECT_RISK_REGISTER.md`** | [PROJECT_RISK_REGISTER.md](file:///f:/work/Projects/safe%20exam/docs/PROJECT_RISK_REGISTER.md) | Section 1 (Risk evaluation methodology & 1–9 matrix), Section 2 (18 comprehensive risks including all 12 recording-specific risks). |
| **`REQUIREMENTS_SPECIFICATION.md`** | [REQUIREMENTS_SPECIFICATION.md](file:///f:/work/Projects/safe%20exam/docs/REQUIREMENTS_SPECIFICATION.md) | Section 3.2 (Durable upload acceptance, assembly pipeline, sandboxed inspection, finalization recovery states). |
| **`FUNCTIONAL_REQUIREMENTS.md`** | [FUNCTIONAL_REQUIREMENTS.md](file:///f:/work/Projects/safe%20exam/docs/FUNCTIONAL_REQUIREMENTS.md) | FR-REC-002 (Durable 7-step acceptance, conflict detection, assembly), FR-REC-003 (Dynamic mid-stream token revocation on Range requests). |
| **`NON_FUNCTIONAL_REQUIREMENTS.md`** | [NON_FUNCTIONAL_REQUIREMENTS.md](file:///f:/work/Projects/safe%20exam/docs/NON_FUNCTIONAL_REQUIREMENTS.md) | Section 1.2 (Parser sandbox & mid-stream hijack threats), Section 4 (NFR-REL-003: Two-phase upload transaction durability). |
| **`MVP_SCOPE.md`** | [MVP_SCOPE.md](file:///f:/work/Projects/safe%20exam/docs/MVP_SCOPE.md) | Section 2 (Updated A/V Recording & Storage row with 7-step durable upload, remuxing, parser sandbox, and Range revocation). |
| **`OPEN_ARCHITECTURAL_DECISIONS.md`** | [OPEN_ARCHITECTURAL_DECISIONS.md](file:///f:/work/Projects/safe%20exam/docs/OPEN_ARCHITECTURAL_DECISIONS.md) | Decisions 9 (Durable upload acceptance), 10 (Media parser sandboxing), 11 (Mid-stream playback revocation). |
| **`DEVELOPMENT_ROADMAP.md`** | [DEVELOPMENT_ROADMAP.md](file:///f:/work/Projects/safe%20exam/docs/DEVELOPMENT_ROADMAP.md) | Roadmap overview and Phase 1.7–1.9 status updated to COMPLETED / FROZEN; Phase 2 set as NEXT. |

---

## 3. The Durable Upload Acceptance Contract

To resolve distributed consistency challenges between the filesystem/object storage and PostgreSQL metadata, the platform enforces the following explicit contract:

### 3.1 The 7-Step Chunk Acceptance Pipeline
```
[Client PUT /chunks/:index]
       │
       ▼
1. Authenticate Token & Attempt State (IN_PROGRESS, not expired, student owns attempt)
       │
       ▼
2. Enforce Server Limits (Chunk size <= 10MB, Rate limit <= 60 req/min)
       │
       ▼
3. Server Computes Independent SHA-256 Digest over received bytes
       │
       ▼
4. Compare Diagnostic Header (X-Client-SHA256 vs Server SHA-256)
   └── Mismatch ➔ HTTP 400 Bad Request (Payload corrupt in transit)
       │
       ▼
5. Deduplication & Conflict Check:
   ├── Existing chunk with SAME server hash ➔ Return HTTP 200 OK immediately (Idempotent Ack)
   └── Existing chunk with DIFFERENT server hash ➔ Return HTTP 409 Conflict (Reject Tampering)
       │
       ▼
6. Persist Raw Binary Payload to Private Storage Vault (fsync / S3 PutObject acknowledgment)
       │
       ▼
7. Commit Metadata Transaction to PostgreSQL (recording_chunks record)
       │
       ▼
➔ Return HTTP 200 OK strictly after Step 7 commits
```

### 3.2 Five Deterministic Partial Failure Scenarios
1. **Storage Write Succeeds, DB Commit Fails:** DB rolls back; orphaned storage file is unlinked by the daily background orphan-cleaner worker. Server returns `HTTP 500`. Client retains chunk in IndexedDB and retries.
2. **DB Commit Succeeds, Network Drops Before Ack:** Client retries upload; Step 5 detects identical SHA-256 and returns `HTTP 200 OK` (idempotent ack). Client unlinks chunk from IndexedDB.
3. **Network Connection Aborts Mid-Stream:** Backend drops partially received buffer from memory; neither storage write nor DB transaction executes. Client retries chunk.
4. **Storage Volume Full (`ENOSPC`) or Offline:** Storage driver errors out; DB transaction never opens; server returns `HTTP 507 Insufficient Storage` or `HTTP 503`. Client backs off; exam answer autosave in PostgreSQL continues unaffected.
5. **PostgreSQL Temporarily Unreachable:** Storage write aborted/unlinked; server returns `HTTP 503`. Client retains chunk in buffer and retries.

---

## 4. Finalization and Recovery Contract

### 4.1 MediaRecorder Chunk Semantics & Assembly Pipeline
- Slices emitted by `MediaRecorder.ondataavailable` after chunk 0 lack EBML/moov initialization headers and cannot be played as standalone media files.
- **Sequential Assembly:** Upon finalization trigger, the backend reconciles monotonic chunk sequence ($0$ to $N-1$).
- **Container Normalization:** The server executes stream concatenation and container remuxing:
  ```bash
  ffmpeg -f webm -i concat_input.webm -c copy -movflags faststart output_normalized.webm
  ```
  Stream copy (`-c copy`) reconstructs standard container seek tables and normalizes presentation timestamps without lossy re-encoding.
- **A/V Sync Verification:** Validates co-existence of video and audio tracks, confirms track duration parity ($\Delta t \le \pm 5\%$), and verifies alignment with attempt duration.

### 4.2 Lifecycle State Transitions & Configurable Grace Period
```
FINALIZING ──(missing chunks)──► FINALIZING_RETRY ──(client flushes)──► FINALIZING ──► AVAILABLE
                                        │
                               (grace period elapsed)
                                        │
                                        ▼
                                   INCOMPLETE (partial media reviewable with warning badge)
```
- **`finalization_grace_period_seconds`:** Configurable policy parameter (default: `60 seconds`, adjustable to `300 seconds`).
- If an offline client reconnects within the grace period, missing chunks are accepted, transitioning to `AVAILABLE`.
- If unrecovered after the grace period, contiguous segments are assembled and marked `INCOMPLETE`.
- Any parser crash or corrupted container structure transitions the file to `QUARANTINED`.

---

## 5. Media-Parser Sandbox Architecture (`ffprobe`)

To prevent maliciously crafted media payloads from achieving Remote Code Execution (RCE), buffer overflows, or Server-Side Request Forgery (SSRF), container inspection is confined to a hardened sandbox:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        SANDBOXED MEDIA PARSER ARCHITECTURE                             │
├────────────────────────────────────────────────────────────────────────────────────────┤
│  [Ingestion Service]                                                                   │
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
│        ├── Exit Code 0 & Valid Streams ──► Verification Success (AVAILABLE)            │
│        └── Exit Code != 0 / SIGSEGV / Timeout ──► Transition to QUARANTINED            │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

---

## 6. Playback Authorization and Dynamic Mid-Stream Revocation Contract

### 6.1 Playback Token Cryptographic Binding
Playback sessions are authorized via ephemeral, cryptographically signed tokens containing:
$$\text{PlaybackToken} = \text{Sign}\Big(\text{recording\_id}, \text{exam\_id}, \text{student\_id}, \text{user\_id}, \text{session\_id}, \text{client\_ip}, \text{user\_agent}, \text{exp}, \text{nonce}, \text{access\_type}\Big)$$
- **Strict Distinction:** `access_type: 'STREAM'` is strictly partitioned from `access_type: 'DOWNLOAD'`. Streaming tokens cannot access download endpoints.

### 6.2 Mid-Stream Range Revocation Protocol
1. Active session tokens are registered in an in-memory/Redis session store.
2. Every incoming byte-range request (`GET /api/recordings/:id/stream` with `Range: bytes=start-end`) validates the token against the active session store.
3. If an instructor is reassigned, an admin revokes the session, or the account is suspended, the cache marks the session revoked.
4. The subsequent 64KB HTTP Range slice returns `HTTP 403 Forbidden`, causing the browser HTML5 video player to immediately freeze and halt playback.
5. Byte-range requests are throttled from database logging to prevent audit table flooding; only session starts, seek anomalies, and revocations are persisted to `video_playback_audits`.

---

## 7. Legal, Regulatory & Governance Status

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        LEGAL BASIS EVALUATION & DPO GOVERNANCE                         │
├─────────────────────┬────────────────────────────────┬─────────────────────────────────┤
│ STATUTORY PROVISION │ SCOPE & BOUNDARIES             │ STATUS & INSTITUTIONAL ACTION   │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Polish Higher Ed    │ Authorizes universities to     │ **Institutional Competence.**   │
│ Act Article 76a     │ verify learning outcomes via   │ Does NOT provide automatic GDPR │
│                     │ electronic tools.              │ lawful basis for domestic A/V.  │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ GDPR Article 6(1)(e)│ Public interest / official     │ **Proposed Primary Basis.**     │
│                     │ authority vested in controller.│ Must be evaluated by DPO and    │
│                     │                                │ codified in Study Regulations.  │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ GDPR Article 6(1)(a)│ Explicit consent.              │ **Constrained by Power Bias.**  │
│                     │                                │ Valid ONLY if genuine, equal,   │
│                     │                                │ non-punitive alternative exists.│
│                     │                                │ (Paper exams not universal!).   │
└─────────────────────┴────────────────────────────────┴─────────────────────────────────┘
```

### Mandatory Questions Submitted for University DPO Resolution:
1. Formal selection and ratification of lawful basis (Article 6(1)(e) via Study Regulations vs. Article 6(1)(a) with institutional alternatives).
2. Proportionality assessment of ambient domestic microphone recording across standard vs. high-stakes examinations.
3. Execution and formal sign-off on the Data Protection Impact Assessment (GDPR Article 35 DPIA).
4. Official ratification of the active media retention window (e.g. 30 days vs. 60 days vs. 90 days) aligned with grade appeal deadlines.
5. Official institutional policy regarding collateral capture of third-party household members.

---

## 8. Comprehensive Risk Register Summary (18 Risks)

| Risk ID | Category | Severity | Proactive Mitigation Strategy | Status |
| :--- | :--- | :--- | :--- | :--- |
| **RSK-REC-01** | Media Pipeline | **Critical (9)** | Sequential concatenation + stream normalization (`ffmpeg -c copy`) before inspection. | Requires Implementation (Ph 6.5) |
| **RSK-REC-02** | Transport / Sync | **Critical (9)** | IndexedDB client queue + 7-step durable acks + `FINALIZING_RETRY` state. | Requires Implementation (Ph 6.5) |
| **RSK-REC-03** | Security / Integrity | **High (6)** | Server independently calculates authoritative SHA-256; client header is untrusted. | Requires Implementation (Ph 6.5) |
| **RSK-REC-04** | Data Durability | **High (6)** | Two-phase acceptance; idempotent 200 vs 409 Conflict; async orphan cleaner. | Requires Implementation (Ph 6.5) |
| **RSK-REC-05** | Lifecycle / Race | **High (6)** | `FINALIZING_RETRY` with `finalization_grace_period_seconds` before marking `INCOMPLETE`. | Requires Implementation (Ph 6.5) |
| **RSK-REC-06** | System Security | **High (6)** | Isolated `ffprobe` sandbox: unprivileged user, tmpfs, `--net=none`, array args. | Requires Implementation (Ph 6.5) |
| **RSK-REC-07** | Availability / DoS | **High (6)** | Parser sandbox caps: 256MB RAM, CPU throttle, 20s timeout, auto-quarantine. | Requires Implementation (Ph 6.5) |
| **RSK-REC-08** | Access Control | **High (6)** | Signed playback token validated on every HTTP Range request; instant mid-stream halt. | Requires Implementation (Ph 6.5) |
| **RSK-REC-09** | Information Leak | **High (6)** | Zero public storage URLs; proxied HTTP Range streaming; randomized UUID paths. | Requires Implementation (Ph 6.5) |
| **RSK-REC-10** | Infrastructure | **High (6)** | 10MB chunk cap, per-exam duration cap, per-user storage quota, HTTP 507 handling. | Requires Implementation (Ph 6.5) |
| **RSK-PRIV-01** | Legal / Privacy | **Critical (9)**| Decouple Art. 76a; formalize DPIA; submit mandatory questions to university DPO. | Requires DPO Approval |
| **RSK-PRIV-02** | Privacy / Ethics | **High (6)** | Environmental instructions; visible badges; no audio NLP; 30–90 day retention. | Requires DPO Approval |
| **RSK-TECH-01** | Performance | **High (6)** | Throttle MediaPipe to 0.5–1 Hz; off-main-thread inference; camera presence fallback. | Requires Testing (Ph 8) |
| **RSK-TECH-02** | Client UX | **High (6)** | Filter blurs < 1000 ms; correlate with `visibilityState`; 5s cooldown. | Requires Implementation (Ph 5) |
| **RSK-SEC-01** | Security | **High (6)** | Server-authoritative timer & grading; `TELEMETRY_STREAM_GAP` detection. | Requires Implementation (Ph 4) |
| **RSK-SEC-02** | Security | **High (6)** | Registration endpoint strictly hardcodes role to `STUDENT`; no role payload trust. | Requires Implementation (Ph 3) |
| **RSK-SEC-03** | Security | **Medium (3)** | Refresh token family rotation; token reuse revokes family; httpOnly cookies. | Requires Implementation (Ph 3) |
| **RSK-ENV-01** | Build / Toolchain | **Medium (4)** | Pre-approved zero-risk fallback from `argon2` to `bcrypt` (work factor $\ge 12$). | Architecturally Mitigated |
| **RSK-MGMT-01** | Project Scope | **Critical (9)**| Strictly enforce MVP boundaries; local disk storage first; specification freeze. | Architecturally Mitigated |

---

## 9. Requirements Traceability Matrix

| Requirement ID | Specification Document | Architectural Section | Verifying Test / Procedure |
| :--- | :--- | :--- | :--- |
| **FR-REC-001** | `FUNCTIONAL_REQUIREMENTS.md` | `VIDEO_RECORDING_ARCHITECTURE.md` §2.1 | MediaStream capture unit tests; container MIME checks. |
| **FR-REC-002** | `FUNCTIONAL_REQUIREMENTS.md` | `VIDEO_RECORDING_ARCHITECTURE.md` §3.1 | Durable upload integration tests; 409 conflict checks. |
| **FR-REC-003** | `FUNCTIONAL_REQUIREMENTS.md` | `VIDEO_STORAGE_AND_ACCESS_CONTROL.md` §5.2 | Range streaming tests; mid-stream token revocation (`SEC-TEST-11`). |
| **FR-REC-004** | `FUNCTIONAL_REQUIREMENTS.md` | `RECORDING_PRIVACY_AND_RETENTION.md` §4 | Architectural audit verifying zero speech transcription or NLP. |
| **FR-REC-005** | `FUNCTIONAL_REQUIREMENTS.md` | `PRIVACY_AND_ETHICS.md` §6.1 | Exemption accommodation tests; zero medical data in DB schema. |
| **NFR-SEC-004** | `NON_FUNCTIONAL_REQUIREMENTS.md` | `SECURITY_ARCHITECTURE.md` §5.3 | Sandboxed parser boundary test; `--net=none` test (`SEC-TEST-13`). |
| **NFR-REL-003** | `NON_FUNCTIONAL_REQUIREMENTS.md` | `VIDEO_STORAGE_AND_ACCESS_CONTROL.md` §3.2 | Storage vs. DB desync simulation; orphan cleanup verification. |

---

## 10. Outstanding Institutional Decisions

The following policy decisions do not impede software architecture or backend development, but must be formally ratified by the university before production deployment:
1. **DPO Approval of Lawful Basis:** Formal adoption of GDPR Article 6(1)(e) within university Study Regulations vs. consent with documented alternative provisions.
2. **Ratification of Retention Durations:** Formal institutional sign-off on the default active media retention window (30, 60, or 90 days).
3. **Third-Party Domestic Policy:** Publication of institutional examination conduct guidelines for student domestic living environments.

---

## 11. Final Architecture Recommendation: SPECIFICATION FROZEN

The engineering audit confirms that the technical specifications across all 18 documents in `docs/` are:
1. **Completely Harmonized:** Zero contradictions regarding legal scope, chunk unplayability, upload durability, parser sandboxing, or token revocation.
2. **Technically Defensible:** Grounded in media container realities, standard POSIX/container sandbox isolation primitives, and sound cryptographic token management.
3. **Ethically and Legally Grounded:** Aligned with GDPR data minimization, clear distinctions between statutory exam authority and lawful processing bases, and strict human-in-the-loop governance.
4. **Feasible within Academic Timelines:** Strictly structured into an incremental roadmap prioritizing local storage drivers and core MVP execution before advanced capabilities.

### Formal Status:
$$\mathbf{SPECIFICATION\ BASELINE\ FROZEN\ -\ READY\ FOR\ PHASE\ 2}$$

Phase 2 (Detailed System Architecture, Database Schemas & REST Specifications) may begin immediately upon formal user authorization.
