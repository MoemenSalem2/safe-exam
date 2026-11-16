# Phase 1.8 Corrective Audit & Media Integrity Report

**Project Title:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Audit Role:** Senior Application Security Architect, Backend Architect, Privacy-by-Design Reviewer  
**Audit Target:** Phase 1.7 Documentation Suite & Media Architecture Specifications  
**Date:** November 2026  
**Status:** SPECIFICATION AUDITED & FROZEN  

---

## 1. Executive Summary
Phase 1.8 performed a rigorous corrective engineering audit of the Phase 1.7 audio/video recording specifications. While Phase 1.7 established the foundational pipelines for synchronized webcam video and microphone audio recording, private server storage, and restricted playback, this corrective audit resolved critical technical and legal overstatements:
1. **Legal & Privacy Grounding:** Corrected assumptions regarding Polish Higher Education Act Article 76a and GDPR Article 6(1)(e), qualifying that statutory remote exam authority does not constitute an open-ended mandate for domestic audio/video surveillance. Consent was reassessed in the context of educational power imbalances, and institutional DPO review was established as a mandatory prerequisite.
2. **Media Chunk Integrity & Reassembly:** Clarified that raw MediaRecorder slices are non-standalone stream fragments lacking initialization headers; specified server-side sequential assembly and container inspection prior to the `AVAILABLE` state; established independent server-side SHA-256 calculation over received bytes (treating client hashes as untrusted diagnostics).
3. **Upload Authorization & Binding:** Relationally bound uploads to `(user_id, attempt_id, recording_id, upload_session_token)` to eliminate IDOR and cross-student tampering; defined configurable server limits.
4. **Safe Browser Buffering:** Explicitly documented that `IndexedDB` is a transient network retry cache protected by the browser's Same-Origin Policy, but not an encrypted OS vault; defined purge triggers upon HTTP 200 acknowledgment or logout.
5. **Defensible Audit Architecture:** Replaced claims of absolute PostgreSQL rule immutability with an append-only architecture backed by restricted SQL role privileges (`INSERT`, `SELECT` only) and differentiated playback session initialization from low-level HTTP Range requests.
6. **Granular Access & Configurable Retention:** Enforced separate permissions for streaming versus downloading; framed media retention as a configurable institutional policy parameter.
7. **Comprehensive Failure Modes:** Formalized explicit recovery workflows across all 16 operational and hardware failure scenarios, enforcing that recording failures never automatically trigger academic cheating penalties.

In strict adherence to non-negotiable restrictions, **zero application source code, database migrations, or infrastructure configurations were created**.

---

## 2. Identified Issues and Remediation Matrix

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              PHASE 1.8 REMEDIATION MATRIX                              │
├────────┬───────────────────────────────────┬──────────┬────────────────────────────────┤
│ Ref    │ Discovered Weakness               │ Severity │ Technical / Legal Resolution   │
├────────┼───────────────────────────────────┼──────────┼────────────────────────────────┤
│ AUD-01 │ Overstated Statutory Basis        │ High     │ Decoupled Polish Act Art. 76a  │
│        │ (Art. 76a != blanket GDPR basis)  │          │ from GDPR Art. 6; marked legal │
│        │                                   │          │ basis as pending DPO review.   │
├────────┼───────────────────────────────────┼──────────┼────────────────────────────────┤
│ AUD-02 │ MediaRecorder Chunk Playability   │ High     │ Clarified chunks lack headers; │
│        │ (Chunks treated as standalone)    │          │ mandated sequential assembly   │
│        │                                   │          │ and full container validation. │
├────────┼───────────────────────────────────┼──────────┼────────────────────────────────┤
│ AUD-03 │ Untrusted Client Checksums        │ High     │ Server independently computes  │
│        │ (Client hash claimed as proof)    │          │ SHA-256; client hash treated   │
│        │                                   │          │ as diagnostic input only.      │
├────────┼───────────────────────────────────┼──────────┼────────────────────────────────┤
│ AUD-04 │ IndexedDB Security Overstatement  │ Medium   │ Clarified SOP boundaries and   │
│        │ (Implied encrypted vault)         │          │ shared OS profile limitations; │
│        │                                   │          │ enforced immediate purge.      │
├────────┼───────────────────────────────────┼──────────┼────────────────────────────────┤
│ AUD-05 │ Audit Log Immutability Claim      │ Medium   │ Reframed DO INSTEAD NOTHING as │
│        │ (Claimed absolute DB immutability)│          │ defense-in-depth; enforced DB  │
│        │                                   │          │ role privilege restrictions.   │
├────────┼───────────────────────────────────┼──────────┼────────────────────────────────┤
│ AUD-06 │ Audit Log Range Flooding          │ Medium   │ Audited playback session init  │
│        │ (Logging every 64KB HTTP Range)   │          │ rather than individual range   │
│        │                                   │          │ requests to avoid log flood.   │
├────────┼───────────────────────────────────┼──────────┼────────────────────────────────┤
│ AUD-07 │ Inflexible Retention Claims       │ Medium   │ Removed hardcoded retention;   │
│        │ (Treated 30-90 days as statutory) │          │ formalized configurable policy │
│        │                                   │          │ subject to institutional DPO.  │
└────────┴───────────────────────────────────┴──────────┴────────────────────────────────┘
```

---

## 3. Exact Document Sections Changed

1. **[`VIDEO_RECORDING_ARCHITECTURE.md`](file:///f:/work/Projects/safe exam/docs/VIDEO_RECORDING_ARCHITECTURE.md):**
   - *Section 2.2:* Added explicit MediaRecorder chunk semantics: slices after chunk 0 lack EBML/MP4 initialization headers; server-side assembly is mandatory.
   - *Section 3.1 & 3.2:* Redesigned chunk integrity: server independently computes SHA-256; client hash is an untrusted diagnostic. Added upload session token binding.
   - *Section 4:* Documented safe browser buffering in `IndexedDB`: transient retry cache, SOP boundaries, shared OS profile limitations, and purge upon HTTP 200 ack.
   - *Section 5 & 6:* Formalized the availability gate (complete sequence + sandboxed `ffprobe` inspection) and updated all 16 operational failure workflows.
2. **[`VIDEO_STORAGE_AND_ACCESS_CONTROL.md`](file:///f:/work/Projects/safe exam/docs/VIDEO_STORAGE_AND_ACCESS_CONTROL.md):**
   - *Section 3:* Updated `recording_chunks` schema with `client_declared_checksum` and `server_verified_checksum`.
   - *Section 4:* Hardened playback authorization: introduced short-lived Playback Session Tokens; differentiated session initialization from byte-range streaming; separated `recordings:stream` from `recordings:download`.
   - *Section 5:* Corrected audit immutability claims: specified least-privilege database user permissions (`INSERT` and `SELECT` only; no `UPDATE` or `DELETE` granted) and application append-only logic.
   - *Section 6:* Reframed media retention as a configurable policy framework; documented legal hold mechanics and backup cycle lifecycle.
3. **[`SECURITY_ARCHITECTURE.md`](file:///f:/work/Projects/safe exam/docs/SECURITY_ARCHITECTURE.md):**
   - *Section 1:* Added explicit status table distinguishing *Specified*, *Requires Implementation*, and *Requires Testing*.
   - *Section 5:* Added media parser security (sandboxed `ffprobe` execution with network protocols disabled and memory limits).
   - *Section 6 & 7:* Updated audit role privilege boundaries and security test cases.
4. **[`RECORDING_PRIVACY_AND_RETENTION.md`](file:///f:/work/Projects/safe exam/docs/RECORDING_PRIVACY_AND_RETENTION.md):**
   - *Section 2 & 3:* Decoupled Polish Act Art. 76a from GDPR Art. 6; marked lawful basis as pending formal DPO assessment; cataloged mandatory questions for university DPO resolution.
   - *Section 6:* Documented criteria for institutional retention determination and backup scrubbing reality.
5. **[`PRIVACY_AND_ETHICS.md`](file:///f:/work/Projects/safe exam/docs/PRIVACY_AND_ETHICS.md):**
   - *Section 3 & 4:* Aligned statutory remote exam authority vs. GDPR legal basis and emphasized DPIA requirement.
6. **[`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/FUNCTIONAL_REQUIREMENTS.md):**
   - *FR-REC-002:* Updated chunk upload acceptance criteria to mandate server-side SHA-256 calculation and sequential container assembly.
   - *FR-AUD-001:* Updated audit logging acceptance criteria to separate playback session init from 64KB range queries and enforce database role privilege boundaries.
7. **[`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe exam/docs/REQUIREMENTS_SPECIFICATION.md):**
   - *Section 3.2:* Synchronized chunk upload, assembly, and server integrity verification contracts.
8. **[`OPEN_ARCHITECTURAL_DECISIONS.md`](file:///f:/work/Projects/safe exam/docs/OPEN_ARCHITECTURAL_DECISIONS.md):**
   - *Decision 7:* Updated retention decision to reflect configurable architecture requiring DPO ratification.

---

## 4. Technical Decisions Made & Finalized
1. **Server-Side Integrity Baseline:** Client-declared hashes are treated as untrusted diagnostic input. The server independently calculates SHA-256 over received bytes and stores its own verified digest.
2. **Media Assembly Protocol:** Chunks are concatenated server-side in monotonic sequence (`chunk_index` 0 to N-1). Container validation (`ffprobe`) evaluates the fully assembled media file before the recording transitions to `AVAILABLE`.
3. **Two-Stage Playback Authorization:** Instructors initialize a playback session (`POST /api/recordings/:id/playback-session`), obtaining a short-lived Playback Session Token. Low-level HTTP Range requests (`GET /api/recordings/:id/stream`) authenticate against this token, avoiding audit log flooding.
4. **Separation of Permissions:** `recordings:stream` and `recordings:download` remain strictly distinct. Assigned instructors can stream recordings for their own exams only; raw media download is disabled by default.
5. **Transient Local Buffering:** `IndexedDB` acts strictly as an unacknowledged retry cache. Chunks are deleted immediately upon HTTP 200 server acknowledgment or session logout.
6. **Defensible Audit Immutability:** Immutability is enforced via database SQL grants (application user granted only `INSERT` and `SELECT`) paired with application append-only logic and rule cancels.

---

## 5. Decisions That Remain Open (Implementation & Testing)
1. **Media Slicing Interval:** Configurable default: 10,000 ms. Subject to upstream network benchmarking in Phase 6.5.
2. **Webcam Sampling Frequency:** 0.5 Hz vs. 1.0 Hz subject to client CPU load benchmarks in Phase 6.
3. **Password Hashing Windows Compilation:** Argon2id primary, bcrypt pre-approved fallback if Windows C++ build tools encounter errors during Phase 3 setup.

---

## 6. Legal and Privacy Assumptions Requiring Institutional Review
The following questions cannot be decided by engineering and **must be resolved by the university Data Protection Officer (DPO) and Academic Senate**:
1. **Adoption of Lawful Basis:** Formal confirmation of GDPR Article 6(1)(e) (grounded in Polish Law on Higher Education Art. 76a via Study Regulations) vs. Article 6(1)(a) (consent paired with an on-campus paper exam alternative).
2. **Proportionality of Audio Capture:** Whether continuous domestic audio capture is proportionate for all examinations or restricted to high-stakes final degree certifications.
3. **Ratification of Retention Window:** Institutional determination of whether active media is purged after 30, 60, or 90 days.
4. **Institutional DPIA Approval:** Formal execution and sign-off on the Data Protection Impact Assessment (Art. 35 GDPR).

---

## 7. Requirements Traceability Matrix (Recording & Security)

| Requirement ID | Functional Scope | Architectural Component | Storage / Security Control | Current Status |
| :--- | :--- | :--- | :--- | :--- |
| **FR-REC-001** | Synchronized A/V capture | Browser `MediaRecorder` | WebM/VP8/Opus or MP4/H264/AAC | **Specified; Requires Impl** |
| **FR-REC-002** | Chunked upload & integrity | Client Uploader / API | Server SHA-256; sequential assembly | **Specified; Requires Impl** |
| **FR-REC-003** | Granular access & download | Express Guard / Storage | Backend-proxied Range stream; no direct URLs | **Specified; Requires Impl** |
| **FR-REC-004** | Audio restrictions | Platform Architecture | No voice recognition, NLP, or auto-fail | **Specified (Policy Enforced)** |
| **FR-REC-005** | Recording exemption | Pre-exam setup workflow | `recording_exempt: true`; no medical data | **Specified; Requires Impl** |
| **FR-AUD-001** | Append-only audit logging | PostgreSQL DB Guard | App role has `INSERT`/`SELECT` only | **Specified; Requires Impl** |
| **FR-AUTH-004** | Resource-level ownership | Express Middleware / SQL | `WHERE exam.instructor_id = req.user.id` | **Specified; Requires Impl** |

---

## 8. Security Acceptance Criteria

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              SECURITY ACCEPTANCE CRITERIA                              │
├───────────────────┬──────────────────────────────────┬─────────────────────────────────┤
│ CONTROL AREA      │ VERIFIABLE ACCEPTANCE CRITERIA   │ TESTING PROCEDURE & TOOLING     │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ BOLA / IDOR       │ Requesting stream for an exam    │ Automated integration test      │
│ Prevention        │ not owned by instructor returns  │ sending forged recording ID via │
│                   │ HTTP 403 Forbidden.              │ Supertest.                      │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ Download          │ Instructor with streaming access │ Attempting GET request to       │
│ Permission Guard  │ cannot download raw media;       │ `/api/recordings/:id/download`  │
│                   │ returns HTTP 403 Forbidden.      │ without download permission.    │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ Upload Session    │ Submitting chunk with invalid or │ Supertest sending mismatched    │
│ Token Binding     │ cross-attempt session token      │ token; verify HTTP 401/403.     │
│                   │ returns HTTP 403 Forbidden.      │                                 │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ Server-Side SHA   │ Submitting chunk with corrupted  │ Transmit byte array with        │
│ Checksum Mismatch │ payload returns HTTP 400 Bad     │ mismatched header; verify chunk │
│                   │ Request; chunk is discarded.     │ is discarded.                   │
├───────────────────┼──────────────────────────────────┼─────────────────────────────────┤
│ Audit Role        │ Application database user cannot │ Direct SQL query testing        │
│ Immutability      │ execute UPDATE or DELETE on      │ `DELETE FROM video_playback_...`│
│                   │ audit tables; throws permission. │ throws `permission denied`.     │
└───────────────────┴──────────────────────────────────┴─────────────────────────────────┘
```

---

## 9. Recording Pipeline Acceptance Criteria

1. **Synchronized Lip-Sync Alignment:** Video frames and audio samples encapsulated within the same 10-second container fragment maintain lip-sync drift $< 100\text{ ms}$.
2. **Idempotent Duplicate Rejection:** Resending an identical chunk index with matching server-calculated SHA-256 returns `HTTP 200 OK` without duplicating storage or database records.
3. **Availability Gate Enforcement:** Calling `POST /api/recordings/:id/finalize` on an incomplete chunk sequence returns missing chunk indices. The recording transitions to `INCOMPLETE` if missing chunks are not recovered within 60 seconds, and is never marked `AVAILABLE`.
4. **Sandboxed Container Inspection:** Media containers are evaluated via restricted `ffprobe` (with `-protocol_whitelist "file"` and 5-second process timeout). Malformed containers transition to `QUARANTINED`.
5. **Clean Local Storage Purge:** When exam attempt submission succeeds, all chunk records in client `IndexedDB` are deleted immediately.

---

## 10. List of Unresolved Risks
- **`RSK-PRIV-01` (Institutional DPO Approval):** Risk of university DPO requiring adjustments to audio retention windows or mandating on-campus testing alternatives. (*Severity: High; Mitigated by configurable policy*).
- **`RSK-TECH-04` (Client Upstream Bandwidth Saturation):** Risk of residential upload bottlenecks during chunk transmission. (*Severity: High; Mitigated by 15 fps / 480p / 64 kbps compression and local IndexedDB retry queue*).
- **`RSK-ENV-01` (Windows Native Compilation):** Risk of `argon2` compilation issues on Windows development machines. (*Severity: Medium; Mitigated by pre-approved bcrypt fallback*).

---

## 11. Final Recommendation: READINESS ASSESSMENT

**FINAL RECOMMENDATION: FULLY READY FOR PHASE 2 (SYSTEM ARCHITECTURE AND DETAILED DESIGN).**

### Justification:
1. **Mathematical, Technical, and Legal Consistency:** All overstatements have been removed; statutory authorities and GDPR legal bases are correctly decoupled; media chunk reassembly and server-side checksum integrity are mathematically and architecturally specified.
2. **Preservation of Core Requirements:** Synchronized video and audio recording, private server storage, separate playback vs. download permissions, and strict audio processing prohibitions are preserved 100%.
3. **Clear Boundary of Controls:** All controls are clearly classified into *Specified*, *Requires Implementation*, and *Requires Testing*.
4. **Zero Premature Code:** Strict adherence to Phase 1 constraints was maintained; zero application source code, migrations, or dependencies were created.

Phase 2 can now proceed to produce the formal database schemas (DDL), OpenAPI REST endpoint contracts, and architectural blueprints.
