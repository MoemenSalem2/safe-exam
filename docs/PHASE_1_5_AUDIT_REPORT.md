# Phase 1.5 Engineering Audit & Correction Report

**Project Title:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Audit Conducted By:** Principal Software Architect, Senior Cybersecurity Engineer, Database Architect, QA Engineer, Privacy-by-Design Reviewer  
**Audit Target:** Phase 1 Requirements, Feasibility, Security, and Architectural Documentation Suite  
**Date:** November 2026  

---

## 1. Executive Summary of Audit Findings
A comprehensive engineering and legal audit was conducted across the initial Phase 1 documentation. While the foundational concepts (privacy-first, web-based, client-side ML, explainable heuristic) were conceptually sound, the audit identified **7 critical and high-severity weaknesses** spanning GDPR interpretation, database concurrency, telemetry trust boundaries, mathematical scoring transparency, authentication vulnerabilities, and unverified performance assertions.

All identified weaknesses have been systematically remediated across the project documentation. No application source code has been written, preserving strict adherence to incremental project governance.

---

## 2. Issues Discovered and Remediation Matrix

### Issue 1: Overstated GDPR Compliance of Client-Side Video Processing
- **Severity:** **High (Legal / Institutional Risk)**
- **Original Specification:** Claimed that because video frames are processed on-device via WebAssembly and discarded immediately, "no personal data or biometric data is processed by the university, completely avoiding Art. 9 violations" and guaranteeing GDPR compliance.
- **Audit Finding:** Local execution in browser memory does **not** exempt the platform from GDPR. Video streams rendered into browser memory by university code constitute processing of personal data under GDPR Art. 4(1). Furthermore, webcam feeds can capture special category data (religious attire, visible medical devices, physical disabilities). Additionally, the system failed to identify that systematic monitoring and automated evaluation trigger a mandatory **Data Protection Impact Assessment (DPIA)** under GDPR Art. 35 and Polish UODO guidelines.
- **Remediation:**
  - Qualified all legal claims: clarified that webcam feeds in browser RAM are personal data under Art. 4(1).
  - Explicitly differentiated between Face Detection (bounding boxes / count) vs. Biometric Identification (prohibited templates).
  - Added formal requirement for an institutional DPIA prior to deployment.
  - Positioned data retention periods as proposed institutional policies rather than arbitrary technical constants.
- **Files Modified:** [`PRIVACY_AND_ETHICS.md`](file:///f:/work/Projects/safe exam/docs/PRIVACY_AND_ETHICS.md), [`FEASIBILITY_ANALYSIS.md`](file:///f:/work/Projects/safe exam/docs/FEASIBILITY_ANALYSIS.md).

---

### Issue 2: Flawed Database Uniqueness Constraint Breaking Multi-Attempt Exams
- **Severity:** **Critical (Database Integrity & Functional Blocker)**
- **Original Specification:** Specified a unique constraint on `(exam_id, student_id)` where `status IN ('IN_PROGRESS', 'SUBMITTED', 'GRADED')`.
- **Audit Finding:** This constraint fundamentally breaks exams configured to permit multiple attempts (e.g. `max_attempts = 2` or makeup exam sessions), because the student's first submitted attempt would permanently block any subsequent attempt from being recorded in the database.
- **Remediation:**
  - Replaced the blanket unique constraint with a PostgreSQL **partial unique index** enforcing exactly one *active* attempt:
    ```sql
    CREATE UNIQUE INDEX idx_one_active_attempt_per_student
    ON exam_attempts(exam_id, student_id)
    WHERE status = 'IN_PROGRESS';
    ```
  - Added an incrementing `attempt_number` column to track historical attempts.
  - Added `max_attempts` configuration to the `exams` entity.
- **Files Modified:** [`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe exam/docs/REQUIREMENTS_SPECIFICATION.md), [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/FUNCTIONAL_REQUIREMENTS.md), [`OPEN_ARCHITECTURAL_DECISIONS.md`](file:///f:/work/Projects/safe exam/docs/OPEN_ARCHITECTURAL_DECISIONS.md).

---

### Issue 3: Inadequate Validation of Question/Answer Ownership
- **Severity:** **High (Security / Data Integrity)**
- **Original Specification:** Autosave endpoint specified saving answers by `attempt_id` and `question_id` without explicit ownership trees.
- **Audit Finding:** Without strict multi-tier ownership validation, a malicious client could submit answer payloads referencing question IDs or option IDs from a different exam, corrupting grading and database consistency.
- **Remediation:**
  - Enforced strict relational verification:
    1. `attempt.student_id == req.user.id`
    2. `attempt.exam_id == question.exam_id`
    3. `option.question_id == question.id`
  - Added structural freezing: once an exam transitions to `PUBLISHED` and attempts exist, questions, options, points, and durations become strictly read-only.
- **Files Modified:** [`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe exam/docs/REQUIREMENTS_SPECIFICATION.md), [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/FUNCTIONAL_REQUIREMENTS.md).

---

### Issue 4: Naive Telemetry Trust Assumption (Client Event Tampering)
- **Severity:** **High (Security / Telemetry Integrity)**
- **Original Specification:** Assumed browser-reported telemetry events were reliable indicators of behavior without accounting for network retries, dropped batches, or deliberate client-side tampering.
- **Audit Finding:** Students with basic browser DevTools can block telemetry scripts, alter timestamps, or flood the API with duplicated events. Conversely, network latency could cause legitimate events to arrive out of order or duplicate on retry.
- **Remediation:**
  - Established a 3-Tier Telemetry Taxonomy: Tier 1 (Client-Reported / Untrusted), Tier 2 (Server-Verified / Authoritative Ground Truth), and Tier 3 (Processed Metrics).
  - Enforced unique client event IDs (`client_event_id`) and sequence numbers (`seq_num`) with idempotent database persistence (`ON CONFLICT DO NOTHING`).
  - Added server-side heartbeat gap detection (`TELEMETRY_STREAM_GAP`) if answers are submitted while telemetry is missing for > 45 seconds.
- **Files Modified:** [`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe exam/docs/REQUIREMENTS_SPECIFICATION.md), [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/FUNCTIONAL_REQUIREMENTS.md).

---

### Issue 5: Underspecified Mathematical Scoring Model
- **Severity:** **High (Academic Defensibility / QA)**
- **Original Specification:** Presented an abstract summation formula without defining variable weights, duration scaling curves, category score caps, cooldowns, or cross-category correlation bonuses.
- **Audit Finding:** An underspecified scoring formula would be vulnerable to academic criticism during thesis defense and could easily lead to score inflation (e.g., a student with bad lighting triggering 100 face absence events getting a 100 risk score from a single glitch).
- **Remediation:**
  - Formulated a complete mathematical model with explicit category caps ($C_{\text{TAB}}=40$, $C_{\text{CLIP}}=25$, $C_{\text{FACE}}=35$, $C_{\text{TIME}}=20$).
  - Added duration normalization relative to exam length.
  - Added a 5-second cooldown deduplication window.
  - Added a cross-category correlation bonus ($+5.0$ pts) for sequences like copy-then-blur within 10s.
  - Provided a step-by-step worked example and unit-testing scenarios.
  - Added explicit scientific disclaimers regarding heuristic nature.
- **Files Modified:** [`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe exam/docs/REQUIREMENTS_SPECIFICATION.md), [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/FUNCTIONAL_REQUIREMENTS.md), [`NON_FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/NON_FUNCTIONAL_REQUIREMENTS.md).

---

### Issue 6: Authentication Vulnerabilities & Privilege Escalation
- **Severity:** **Critical (Security / Authorization)**
- **Original Specification:** Allowed self-registration with role selection (`STUDENT` or `INSTRUCTOR`), used static refresh tokens without rotation, and lacked multi-tenant resource boundaries.
- **Audit Finding:** Allowing self-registration of instructor accounts represents an immediate critical privilege escalation vulnerability. Furthermore, static refresh tokens are vulnerable to replay attacks if stolen.
- **Remediation:**
  - Hardcoded public self-registration to the `STUDENT` role strictly.
  - Restricted `INSTRUCTOR` and `ADMIN` roles to administrative invitation or database seeding.
  - Implemented refresh token rotation with token family revocation upon reuse detection.
  - Enforced strict instructor resource ownership checks (`exam.instructor_id == req.user.id`).
- **Files Modified:** [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/FUNCTIONAL_REQUIREMENTS.md), [`NON_FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/NON_FUNCTIONAL_REQUIREMENTS.md), [`OPEN_ARCHITECTURAL_DECISIONS.md`](file:///f:/work/Projects/safe exam/docs/OPEN_ARCHITECTURAL_DECISIONS.md).

---

### Issue 7: Unqualified Numerical Performance Assertions
- **Severity:** **Medium (QA / Engineering Rigor)**
- **Original Specification:** Presented metrics like "Autosave latency < 150 ms" and "MediaPipe CPU overhead <= 15%" as verified facts without clarifying test assumptions or hardware baselines.
- **Audit Finding:** In an engineering specification, unverified claims undermine technical credibility. MediaPipe performance varies drastically across browser engines and GPU hardware.
- **Remediation:**
  - Classified all performance metrics into three distinct tiers: Agreed Requirements, Proposed Engineering Targets, and Unverified Assumptions.
  - Defined a comprehensive multi-tiered testing strategy spanning unit, integration, database, frontend, E2E, security, load, and hardware fault injection testing.
- **Files Modified:** [`NON_FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/NON_FUNCTIONAL_REQUIREMENTS.md).

---

## 3. Comprehensive Documentation Modification Inventory

| Document Name | Primary Modifications | Motivation / Justification |
| :--- | :--- | :--- |
| [`PRIVACY_AND_ETHICS.md`](file:///f:/work/Projects/safe exam/docs/PRIVACY_AND_ETHICS.md) | Corrected personal data definitions; added DPIA analysis (GDPR Art. 35); analyzed limitations of consent; proposed retention schedule as policy. | Address legal realities under GDPR, Polish Law on Higher Ed Art. 76a, and UODO guidelines. |
| [`REQUIREMENTS_SPECIFICATION.md`](file:///f:/work/Projects/safe exam/docs/REQUIREMENTS_SPECIFICATION.md) | Added complete exam state transitions; added partial unique index; established 3-tier telemetry taxonomy; detailed formal mathematical risk scoring model with worked example. | Fix multi-attempt locking bug; formalize risk calculation; guarantee telemetry integrity. |
| [`FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/FUNCTIONAL_REQUIREMENTS.md) | Locked self-registration to `STUDENT`; added refresh token rotation; added ownership validation; added heartbeat & telemetry gap detection; added structural freezing. | Close critical privilege escalation; protect against token replay; prevent cross-exam tampering. |
| [`NON_FUNCTIONAL_REQUIREMENTS.md`](file:///f:/work/Projects/safe exam/docs/NON_FUNCTIONAL_REQUIREMENTS.md) | Classified performance metrics into confidence tiers; detailed complete QA testing architecture across 8 levels; specified test scenarios for risk engine and database. | Replace unverified claims with rigorous engineering targets and a verifiable testing strategy. |
| [`FEASIBILITY_ANALYSIS.md`](file:///f:/work/Projects/safe exam/docs/FEASIBILITY_ANALYSIS.md) | Added hardware variability analysis for MediaPipe; documented micro-blur filters; detailed failure modes for camera permission denial and offline sync. | Accurately reflect client-side browser limits and practical mitigations. |
| [`MVP_SCOPE.md`](file:///f:/work/Projects/safe exam/docs/MVP_SCOPE.md) | Updated MVP matrix with partial unique index, refresh token rotation, student-only self-registration, and idempotent telemetry batching. | Maintain 1:1 alignment between MVP scope and corrected requirements. |
| [`PROJECT_RISK_REGISTER.md`](file:///f:/work/Projects/safe exam/docs/PROJECT_RISK_REGISTER.md) | Added `RSK-DB-01` (retake blocking), `RSK-SEC-02` (privilege escalation), `RSK-SEC-03` (token replay); updated legal and technical mitigations. | Capture newly identified failure modes in the project risk tracking matrix. |
| [`OPEN_ARCHITECTURAL_DECISIONS.md`](file:///f:/work/Projects/safe exam/docs/OPEN_ARCHITECTURAL_DECISIONS.md) | Added Decision 6 (Attempt Concurrency Model), Decision 7 (Role Provisioning), and Decision 8 (Legal Basis Strategy); expanded existing decisions. | Ensure no architectural assumptions remain implicit or undocumented. |
| [`DEVELOPMENT_ROADMAP.md`](file:///f:/work/Projects/safe exam/docs/DEVELOPMENT_ROADMAP.md) | Formally added Phase 1.5; aligned Phase 2, 3, and 8 deliverables with corrected specifications. | Guarantee strict technical dependency sequencing. |
| [`PROJECT_OVERVIEW.md`](file:///f:/work/Projects/safe exam/docs/PROJECT_OVERVIEW.md) | Preserved. Verified fully consistent with corrected specifications. | Project topology and problem statement remain accurate. |

---

## 4. Remaining Uncertainties and Open Decisions Requiring Approval

1. **Password Hashing Native Toolchain:** Final decision on whether to attempt `argon2` first with `bcrypt` fallback, or standardize directly on `bcrypt` (work factor 12) for Windows development consistency.
2. **Webcam Sampling Frequency Baseline:** Whether to standardize on 0.5 Hz (1 sample every 2 seconds) or 1.0 Hz (1 sample every 1 second) during Phase 6 lab benchmarks.
3. **Institutional Accommodated Mode UI:** Confirmation that instructors should have a per-student toggle to exempt examinees with disabilities or missing hardware from camera checks.
4. **Approval of Phase 1.5 Findings:** Formal sign-off on the corrected specifications before initiating Phase 2.
