# SafeExam — Phase 8: Defect & Re-Test Register

**Date:** 2026-11-30  
**Scope:** Tracking open application defects, environmental blockers, and prior resolved defects entering Phase 8 University UAT.

---

## 1. Open External Deployment Blockers (Infrastructure / Operational)

| ID | Category | Severity | Description | Required Action & Owner | Status |
| :-: | :--- | :--- | :--- | :--- | :--- |
| `BLK-001` | Infrastructure | **CRITICAL (Blocker)** | Dedicated university staging VM & authorized SSH access are not available on the current workspace host. | Provision staging VM with Docker Engine + Compose v2 and restricted SSH (`University IT`). | `OPEN` |
| `BLK-002` | Networking / TLS | **CRITICAL (Blocker)** | University staging FQDN DNS and institutional CA/ACME TLS certificate + renewal hook are not provisioned (local stacks use self-signed `CN=localhost` certs). | Assign DNS record, issue trusted TLS cert/key, update `CORS_ORIGIN` and `TLS_CERT_DIR` (`University IT`). | `OPEN` |
| `BLK-003` | Remote Backup / DR | **CRITICAL (Blocker)** | Genuine remote S3-compatible bucket, HTTPS endpoint, dedicated IAM writer/reader credentials, and key escrow for `restic.pass` are not configured; real external upload/restore is unexecuted. | Provision S3 bucket with versioning/Object Lock, install secrets, and run 13-step remote DR drill (`University IT`). | `OPEN` |
| `BLK-004` | Privacy Scope Parameters | **HIGH (Blocker for Camera Scope)** | While institutional approvals are stated as granted, exact written `lawful_basis_reference`, `dpia_reference`, approved `system_retention_days`, and approved camera-exam cohort rules are not present on disk to apply cleanly. | Supply verified identifier strings and retention bounds cleanly before enabling any separate camera UAT scope (`DPO / Release Manager`). | `OPEN` |
| `BLK-005` | Human UAT & Security Gate | **CRITICAL (Blocker)** | `0 / 35` human university UAT scenarios executed (`SAFEEXAM_UAT_TEST_CASES.md`); independent third-party penetration testing has not been performed. | Execute Phase 8 human UAT once staging VM is live; commission external pentest before production cutover (`QA / Faculty / Security`). | `OPEN` |

---

## 2. Application Software Defects

- **Open Application Code Defects (`CRITICAL` / `HIGH` / `MEDIUM` / `LOW`):** `0` observed during Phase 8 automated regression (`485/485` tests passing cleanly after retry).
- **Operational Observation Logged (`LOW`, Non-Blocking):** Under heavy 16-worker parallel jsdom test initialization (`task-12091`), `apps/frontend/tests/studentExam.test.tsx:188` showed a pre-existing timing race asserting `All Examinations (4)` before mocked async state flush (`task-12102` re-run passed `117/117` frontend tests cleanly with `0` code changes). No application defect exists in runtime `StudentDashboardPage.tsx`.

---

## 3. Previously Remediated Defects Verified Closed (Pre-Phase 8)

| Defect ID | Summary | Verification Status |
| :-: | :--- | :--- |
| `PRE-DEF-001` | Production Compose `docker-compose.prod.yml` hardcoded container/network/volume/port bindings preventing side-by-side UAT isolation. | `VERIFIED CLOSED` — Resolved via isolated [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) and running `safe-exam-uat-staging`. |
| `PRE-DEF-002` | Initial `safe_exam_app` password from Migration `008` requires explicit alignment when bootstrapping fresh DB with unique passwords. | `VERIFIED CLOSED` — Documented `ALTER ROLE safe_exam_app` step in [PHASE_7_2_UNIVERSITY_IT_HANDOVER.md](file:///f:/work/Projects/safe%20exam/docs/uat/PHASE_7_2_UNIVERSITY_IT_HANDOVER.md) and verified in live `safe_exam_uat_db`. |
| `PRE-DEF-003` | Backup failure path (`restic backup --stdin` writing empty 0-byte snapshot on upstream `pg_dump` error; tmpfs cache UID ownership). | `VERIFIED CLOSED` — Resolved via `psql` preflight check, `verified:true` snapshot tagging, and `uid=1002,gid=1002` tmpfs mounts; verified across invalid-cred & timeout tests (`task-12026`). |
