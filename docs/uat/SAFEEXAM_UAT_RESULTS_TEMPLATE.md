# SafeExam — Controlled University UAT Results Log (Template)

> **Instructions for Testers & QA Lead:** Complete one copy of this sheet per staging UAT cycle. Record actual observed outputs, exact timestamps (UTC), environment build/tag, and file names/links for screenshots or JSON evidence. **Do NOT mark UAT passed unless all Critical and High items pass with `0` open blockers.**
>
> **Phase 8 Current Execution Status (2026-11-30):** `0 / 35` human scenarios executed (`35` Blocked / Not Run — awaiting university staging VM, DNS/CA TLS, remote S3 bucket/credentials, and human UAT participants). Do not pre-fill pass statuses.

---

## 1. Test Execution Metadata

| Field | Entry |
| :--- | :--- |
| **UAT Cycle ID** | `UAT-CYCLE-____` |
| **Staging URL** | `https://________________________________` |
| **Git Tag / Build Identifier** | `________________________________` |
| **Staging Database Host / Name** | `________________ / safe_exam_db` (Verified separate from dev/prod: `[ ] YES`) |
| **`ALLOW_PRIVACY_GATE_ACTIVATION` Verified `false`** | `[ ] YES` |
| **`privacy_gate_approved` Verified `false`** | `[ ] YES` (`SELECT id, privacy_gate_approved FROM recording_privacy_policies;`) |
| **Pre-UAT Backup Filename & Checksum** | `________________________________` |
| **Test Window (Start — End UTC)** | `____-__-__ __:__Z` to `____-__-__ __:__Z` |
| **QA Lead** | `________________________________` |
| **Participating Testers / Browsers** | `________________________________` |

---

## 2. Summary Scorecard

| Area | Total Cases | Passed | Failed | Blocked | Not Run | Open Critical/High |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **A. Authentication & Authorization (`UAT-AUTH`)** | 6 | | | | | |
| **B. Instructor Workflow (`UAT-INST`)** | 7 | | | | | |
| **C. Student Workflow (`UAT-STU`)** | 7 | | | | | |
| **D. Examination Integrity (`UAT-INT`)** | 5 | | | | | |
| **E. Technical Incident Recovery (`UAT-TECH`)** | 5 | | | | | |
| **F. Administrative Workflow (`UAT-ADMIN`)** | 5 | | | | | |
| **TOTAL** | **35** | | | | | |

---

## 3. Detailed Test Execution Log

| Test ID | Tester Alias | Browser / OS | Actual Result Summary | Status (`PASS`/`FAIL`/`BLOCKED`) | Evidence Artifact / Ref | Defect ID (if Fail) | Failure Severity |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `UAT-AUTH-01` | | | | | | | |
| `UAT-AUTH-02` | | | | | | | |
| `UAT-AUTH-03` | | | | | | | |
| `UAT-AUTH-04` | | | | | | | |
| `UAT-AUTH-05` | | | | | | | |
| `UAT-AUTH-06` | | | | | | | |
| `UAT-INST-01` | | | | | | | |
| `UAT-INST-02` | | | | | | | |
| `UAT-INST-03` | | | | | | | |
| `UAT-INST-04` | | | | | | | |
| `UAT-INST-05` | | | | | | | |
| `UAT-INST-06` | | | | | | | |
| `UAT-INST-07` | | | | | | | |
| `UAT-STU-01` | | | | | | | |
| `UAT-STU-02` | | | | | | | |
| `UAT-STU-03` | | | | | | | |
| `UAT-STU-04` | | | | | | | |
| `UAT-STU-05` | | | | | | | |
| `UAT-STU-06` | | | | | | | |
| `UAT-STU-07` | | | | | | | |
| `UAT-INT-01` | | | | | | | |
| `UAT-INT-02` | | | | | | | |
| `UAT-INT-03` | | | | | | | |
| `UAT-INT-04` | | | | | | | |
| `UAT-INT-05` | | | | | | | |
| `UAT-TECH-01` | | | | | | | |
| `UAT-TECH-02` | | | | | | | |
| `UAT-TECH-03` | | | | | | | |
| `UAT-TECH-04` | | | | | | | |
| `UAT-TECH-05` | | | | | | | |
| `UAT-ADMIN-01` | | | | | | | |
| `UAT-ADMIN-02` | | | | | | | |
| `UAT-ADMIN-03` | | | | | | | |
| `UAT-ADMIN-04` | | | | | | | |
| `UAT-ADMIN-05` | | | | | | | |

---

## 4. Defect & Re-Test Register

| Defect ID | Related Test ID(s) | Severity (`CRITICAL`/`HIGH`/`MEDIUM`/`LOW`) | Summary & Reproduction Steps | Owner | Status (`OPEN`/`FIXED`/`VERIFIED`) | Re-Test Date & Evidence |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `DEF-001` | | | | | | |
| `DEF-002` | | | | | | |
| `DEF-003` | | | | | | |

---

## 5. Non-Camera Compliance Check

- [ ] **Zero browser camera/microphone prompts observed** across all 35 UAT scenarios.
- [ ] **`ALLOW_PRIVACY_GATE_ACTIVATION=false`** confirmed unchanged in staging environment after final test case.
- [ ] **`privacy_gate_approved=false`** (`DISABLED_PENDING_DPO_APPROVAL`) confirmed in PostgreSQL `recording_privacy_policies` and `/admin/recordings` UI after final test case.
- [ ] **Zero real student PII** stored in staging database or attached evidence files.
