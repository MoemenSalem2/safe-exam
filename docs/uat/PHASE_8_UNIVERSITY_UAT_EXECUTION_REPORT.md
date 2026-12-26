# SafeExam — Phase 8: University UAT Execution Report

**Date:** 2026-11-30  
**Roles:** Lead DevOps Engineer, QA Manager, Security Engineer & Technical Release Manager  
**Scope:** Institutional Deployment Activation & University UAT Launch (`docker-compose.uat.yml`, `SAFEEXAM_UAT_TEST_CASES.md`, `OFFSITE_BACKUP_AND_RESTORE.md`)

---

## 1. Executive Summary

- **Institutional Governance Position Noted:** Institutional authorization, DPO/Legal GDPR approval, Academic Senate approval, and testing authorization are recorded as granted per Phase 8 direction.
- **Actual Infrastructure Discovery Outcome:** On-host inspection confirmed that **no dedicated university staging VM, SSH access, university DNS FQDN, trusted CA-issued TLS certificate, remote S3-compatible bucket/credentials, monitoring/alert endpoint, or written DPO/DPIA identifier values (`lawful_basis_reference`, `dpia_reference`, approved retention window/scope)** exist in this environment.
- **Privacy & Proctoring Configuration:** Because formal scope identifiers (`lawful_basis_reference`, `dpia_reference`, approved cohort list, and retention days) are not present on disk—and non-camera UAT must stay isolated from any camera-enabled scope—both `ALLOW_PRIVACY_GATE_ACTIVATION=false` and `recording_privacy_policies.privacy_gate_approved=false` remain locked fail-closed with `0` video playback access and `0` `getUserMedia` requests.
- **Remote Off-Site Backup Activation:** **Not activated** (`BLOCKED` awaiting real university S3 endpoint, bucket, and credentials). Local `restic 0.20.0` + PostgreSQL `16.16` toolchain and disposable S3 integration drill remain verified locally (`6s` stream backup, `4s` cold restore), but cannot substitute for real off-site upload/restore.
- **Human UAT Execution Status:** **`0 / 35` human UAT scenarios executed.** Zero scenarios in [SAFEEXAM_UAT_TEST_CASES.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_TEST_CASES.md) have been marked `PASS` without real university user evidence; [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md) preserves all 35 rows unexecuted for human participants.

---

## 2. Infrastructure Discovery Findings (Verified Non-Secret Check)

| Resource | Discovery Result | Blocking Item Required |
| :--- | :--- | :--- |
| University Staging VM & SSH | **Unavailable locally** (`docker context ls` local Desktop only; `ssh` CLI absent, `~/.ssh/config` absent) | Provision staging VM + restricted SSH operator access |
| University Staging DNS FQDN | **Unavailable locally** (only `https://localhost:8443` in `.env.uat.staging`) | DNS A/AAAA record (e.g., `uat-safeexam.university.example`) |
| Trusted CA TLS Certificate | **Unavailable locally** (`uat-certs/fullchain.pem` & `certs/fullchain.pem` are self-signed `CN=localhost`) | Institutional CA / ACME `fullchain.pem` & `privkey.pem` |
| S3-Compatible Remote Storage & Keys | **Unavailable locally** (`infrastructure/backup/secrets/` absent; zero `AWS_*`/`S3_*`/`RESTIC_*` env vars) | Private HTTPS-only S3 bucket, IAM writer/reader keys, `restic.pass` escrow |
| Approved Retention & Alerting Config | **Unavailable locally** (`AUTO_PRUNE_ENABLED=false`; no alert webhook/SIEM endpoint configured) | Written retention schedule (days) & monitoring alert destination |
| Approved DPO/DPIA Scope Artifact | **Not present on disk** (no reference numbers or cohort specification stored locally) | Exact `lawful_basis_reference`, `dpia_reference`, `system_retention_days`, and exam scope specification |

---

## 3. UAT Scenario Coverage & Evidence Summary (`0 / 35` Human Tests Run)

Per Phase 8 rules, human interaction tests and stakeholder sign-offs were **not** simulated or forged:

| Section | Scenarios | Human Executed | Passed | Blocked / Not Run | Technical Automated Pre-Check Equivalent |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **A. Authentication & Authorization (`UAT-AUTH-01`..`06`)** | 6 | 0 | 0 | **6** | Automated backend MFA (`81`), RBAC (`16`), & Phase 7.1 `https://localhost:8443` smoke passed |
| **B. Instructor Workflow (`UAT-INST-01`..`07`)** | 7 | 0 | 0 | **7** | Automated `instructor-exam-management` (`31`), `grading-and-results` (`9`), & Playwright grading E2E passed |
| **C. Student Workflow (`UAT-STU-01`..`07`)** | 7 | 0 | 0 | **7** | Automated `student-exam-attempt` (`33`), `worker-reliability` (`5`), & Playwright student E2E passed |
| **D. Examination Integrity (`UAT-INT-01`..`05`)** | 5 | 0 | 0 | **5** | Automated `telemetry-and-risk` (`4`), `audit-integrity` (`10`), & Playwright product E2E passed |
| **E. Technical Incident Recovery (`UAT-TECH-01`..`05`)** | 5 | 0 | 0 | **5** | Automated `intelligent-proctoring-incidents` (`3`) verified server pause/extension/timeout bounds |
| **F. Administrative Workflow (`UAT-ADMIN-01`..`05`)** | 5 | 0 | 0 | **5** | Automated `admin-and-audit` (`10`), `media-recording-lifecycle` (`7`) passed |
| **TOTAL** | **35** | **0** | **0** | **35** | Automated regression covers code paths locally; human staging execution pending external infra |

---

## 4. Technical Security & Environment Preservation Checks Verified

Executed live read-only security probes without modifying `safe-exam-infra`, `safeexam-prod-validation`, or `safe-exam-uat-staging`:

- **CORS Enforcement (`https://127.0.0.1:8443/api/v1/health` with untrusted `Origin`):** Rejected with HTTP `403 CORS_FORBIDDEN`.
- **Unauthenticated Admin Guard (`https://127.0.0.1:8443/api/v1/admin/users`):** Rejected with HTTP `401 UNAUTHORIZED`.
- **Production Rehearsal Health (`https://127.0.0.1/api/v1/health`):** Returned HTTP `200` (`"status":"ok"`, `"services":{"database":"connected"}`).
- **Redis Auth Isolation:** Both `safe_exam_uat_redis` and `safe_exam_prod_redis` reject unauthenticated pings (`NOAUTH Authentication required.`).
- **Privacy Policy State:** Both `safe_exam_prod_postgres` (`safe_exam_db`) and `safe_exam_uat_postgres` (`safe_exam_uat_db`) confirm `SYSTEM_DEFAULT` at `privacy_gate_approved = false`.
- **Full Monorepo Regression Suite & Dependency Audits:** Verified post-edit (`485/485` tests across `43` files, `0` lint/typecheck/format errors, `0` vulnerabilities across `npm audit` and `npm audit --omit=dev`).
