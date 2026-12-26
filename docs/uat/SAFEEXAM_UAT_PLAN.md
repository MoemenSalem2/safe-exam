# SafeExam — Controlled University User Acceptance Test (UAT) Plan

**Document Status:** Preparation Complete — Pending UAT Execution  
**Target Scope:** Controlled, Non-Camera Institutional UAT (`ALLOW_PRIVACY_GATE_ACTIVATION=false`, `privacy_gate_approved=false`)  
**Baseline Release:** Post-Governance-Hardening Milestone (Migrations `001`–`015`, 485 Automated Tests Passing, 0 `npm audit` Vulnerabilities)

> **CRITICAL SAFETY & PRIVACY RULES:**
>
> 1. **Non-Camera UAT Only:** `ALLOW_PRIVACY_GATE_ACTIVATION` MUST remain `'false'` and `recording_privacy_policies.privacy_gate_approved` MUST remain `FALSE` (`DISABLED_PENDING_DPO_APPROVAL`) throughout UAT. Browsers must never request camera (`getUserMedia`) or microphone permissions.
> 2. **Strict Database & Environment Isolation:** UAT MUST run on a dedicated staging host/Compose stack with isolated PostgreSQL, Redis, TLS certificates, and storage volumes. **NEVER** point UAT testers or automated UAT scripts at the local development database (`safe_exam_db` on dev host) or any live production environment.
> 3. **Synthetic Data Only:** Use exclusively synthetic test accounts (`*.test` / `@staging.safeexam.test`) and synthetic exam content. Never enter real university student personal data (names, student IDs, emails, grades).

---

## 1. Purpose & Objectives

This UAT plan validates SafeExam end-to-end in an institution-representative HTTPS staging environment across **Student**, **Instructor**, and **Administrator** roles before controlled university pilot sign-off. It verifies functional workflows, MFA/RBAC security enforcement, optimistic-concurrency autosave, grading & results disclosure controls, behavioral telemetry & integrity review, non-camera technical incident recovery governance, and immutable audit trail integrity.

### Out-of-Scope for This UAT

- Live webcam/microphone recording, WebRTC streaming, or playback (`privacy_gate_approved=false`).
- Client-side MediaPipe WASM/TFLite camera diagnostics (`useCameraDiagnostics` stays locked in `CAMERA_NOT_CONFIGURED`).
- Any codebase changes, UI redesigns, or database schema alterations during UAT execution (defects discovered are triaged and fixed outside UAT via controlled release patches).

---

## 2. Staging Environment Requirements

The university staging deployment uses [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) and staging `.env.uat.staging` ([.env.uat.staging.example](file:///f:/work/Projects/safe%20exam/.env.uat.staging.example)) on an isolated university VM or host:

| Component | Requirement & Verification Standard |
| :--- | :--- |
| **Container Orchestration** | Docker Engine + Compose v2 running [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) (`name: safe-exam-uat-staging`) with `.env.uat.staging` (`chmod 600`), isolated volumes (`safe_exam_uat_pg_data`, `safe_exam_uat_redis_data`, `safe_exam_uat_media_vault`), and internal bridge network `safe_exam_uat_internal`. |
| **PostgreSQL 16** | `postgres:16-alpine` (`safe_exam_uat_db`) initialized with Migrations `001`–`015` (`node apps/backend/dist/config/migrator.js`). Verify `15` applied migrations, `26` total public tables (`25` app tables + `_migrations`), `safe_exam_app` password rotated (`ALTER ROLE safe_exam_app`), `safe_exam_backup` provisioned via [provision-backup-role.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/provision-backup-role.sql), and `SYSTEM_DEFAULT` policy row with `privacy_gate_approved = f`. |
| **Redis 7** | `redis:7-alpine` with `--appendonly yes`, `--maxmemory 256mb`, `--maxmemory-policy noeviction`, and dedicated staging `REDIS_PASSWORD` + `REDIS_URL`. Never share Redis keys/databases with dev or prod. |
| **HTTPS & Trusted Staging TLS** | `nginx:1.27-alpine` (`UAT_BIND_ADDR=0.0.0.0`, `UAT_HTTP_PORT=80` -> `301` redirect, `UAT_HTTPS_PORT=443`) using university internal-CA-trusted or ACME TLS certificates mounted at `/etc/nginx/certs/fullchain.pem` and `/etc/nginx/certs/privkey.pem` (via `TLS_CERT_DIR`). `CORS_ORIGIN` set strictly to the exact staging origin (e.g., `https://uat-safeexam.university.example`). |
| **Secrets & Privacy Lock** | Freshly generated 256-bit base64url secrets (`JWT_ACCESS_SECRET`, `MEDIA_PLAYBACK_SIGNING_SECRET`, `MFA_ENCRYPTION_KEY_PRIMARY`) distinct from development/production. **`ALLOW_PRIVACY_GATE_ACTIVATION=false`** (also enforced in `docker-compose.uat.yml`). `TRUSTED_PROXY_IPS` scoped to Docker proxy bridge subnet. |
| **Mail & External Integrations** | **None required.** Codebase inspection confirms SafeExam sends no SMTP/email notifications (`nodemailer` / `MAIL_*` absent). TOTP MFA enrollment renders secrets/QR codes in-browser (`/mfa/enroll`), student self-registration uses `/register`, Administrator bootstrap uses CLI `provision-admin.js`, and role elevation uses Admin `/admin/users/:userId`. |
| **Pre-UAT Database Backup** | Mandatory encrypted baseline captured via [docker-compose.backup.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/backup/docker-compose.backup.uat.yml) (Restic `0.20.0` + PostgreSQL `16.16` -> remote UAT S3 repository) or GPG-encrypted `pg_dump -Fc` immediately after provisioning, before any tester logs in (see [SAFEEXAM_UAT_DEPLOYMENT_CHECKLIST.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_DEPLOYMENT_CHECKLIST.md)). |

---

## 3. Staging Test Accounts & Synthetic Examination Data

### Required Synthetic User Accounts (No Real Student PII)

Provisioned in staging only (passwords `>= 12` characters; all accounts enroll TOTP MFA via `/mfa/enroll` during setup or `UAT-AUTH-01`..`03`):

| Alias | Role | Suggested Email | Provisioning Path | Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `UAT-ADMIN-1` | `ADMINISTRATOR` | `uat-admin1@staging.safeexam.test` | `node apps/backend/dist/scripts/provision-admin.js` | User/role management, audit log integrity, privacy policy lock check |
| `UAT-INST-1` | `INSTRUCTOR` | `uat-inst1@staging.safeexam.test` | Self-register at `/register` -> promoted by `UAT-ADMIN-1` at `/admin/users` | Primary instructor creating, publishing, grading, and reviewing integrity/incidents |
| `UAT-INST-2` | `INSTRUCTOR` | `uat-inst2@staging.safeexam.test` | Self-register at `/register` -> promoted by `UAT-ADMIN-1` at `/admin/users` | Cross-instructor isolation & RBAC negative testing |
| `UAT-STU-1` | `STUDENT` | `uat-stu1@staging.safeexam.test` | Self-register at `/register` | Primary student workflow, all 4 question types, integrity events, autosave recovery |
| `UAT-STU-2` | `STUDENT` | `uat-stu2@staging.safeexam.test` | Self-register at `/register` | Concurrent attempt, expiry auto-submit, staged technical incident drill, grade comparison |
| `UAT-STU-3` | `STUDENT` | `uat-stu3@staging.safeexam.test` | Self-register at `/register` | Unassigned student negative check + role elevation test target (`UAT-ADMIN-02`) |
| `UAT-STU-4` / `UAT-STU-5` | `STUDENT` | `uat-stu4` / `uat-stu5@staging.safeexam.test` | Self-register at `/register` | Additional multi-tester concurrency & reserve MFA verification accounts |

### Synthetic Examination Datasets

| Exam Alias | Configuration Highlights | Assigned To | Test Scenarios |
| :--- | :--- | :--- | :--- |
| `UAT-EXAM-01` | Standard non-camera exam (`duration_minutes: 30`, `max_attempts: 2`, `passing_score: 50`, `require_recording: false`, `require_face_detection: false`, `require_fullscreen: true`, `allow_solution_review: true`). Contains `SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, and `WRITTEN_RESPONSE` questions (created live in `UAT-INST-01`/`02`). | `UAT-STU-1`, `UAT-STU-2` (`UAT-STU-3` excluded) | `UAT-INST-*`, `UAT-STU-01`..`06`, `UAT-INT-*`, `UAT-TECH-01` |
| `UAT-EXAM-02` | Short-duration auto-submit & withheld-solution exam (`duration_minutes: 5`, `max_attempts: 1`, `require_recording: false`, `require_face_detection: false`, `require_fullscreen: false`, `allow_solution_review: false`). | `UAT-STU-2` | `UAT-STU-07` (`AttemptAutoSubmitWorker` expiry) & pre/post solution disclosure check |
| `UAT-EXAM-03` | Staging API-only technical recovery dataset (`require_recording: true`, `require_face_detection: false`, `duration_minutes: 20`). Because `privacy_gate_approved=false`, browser NEVER calls `getUserMedia`. Used strictly via authenticated staging API trigger + Instructor/Student UI verification. | `UAT-STU-2` | `UAT-TECH-02`..`05` |

---

## 4. Roles & Responsibilities (RACI)

| Stakeholder Group | Key Responsibilities Before, During, and After UAT |
| :--- | :--- |
| **Development Team** | Freeze release branch/build; ensure zero unresolved critical bugs; support staging deployment debugging; provide API helper commands for non-camera `UAT-TECH-02`..`05` staged incident triggers; triage defect reports without altering production code mid-UAT. |
| **University IT / Infrastructure** | Provision isolated staging VM/Docker host, DNS entry, and trusted staging TLS certificate; enforce firewall/CORS separation; execute pre-UAT encrypted `pg_dump` backup; monitor Postgres/Redis health and disk usage during UAT; retain logs for UAT archive. |
| **Participating Instructors** | Execute `UAT-INST-*` authoring, assignment, publishing, monitoring, manual written-response grading, publication, integrity review (`UAT-INT-04`), and incident resolution (`UAT-TECH-03`/`04`) from university-standard laptops/browsers. |
| **QA Lead & UAT Testers** | Coordinate schedule; execute `UAT-AUTH-*`, `UAT-STU-*`, `UAT-INT-*`, `UAT-TECH-*`, and `UAT-ADMIN-*` scripts systematically; verify zero camera/mic prompts; capture screenshots/HAR/audit IDs in [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md); classify severity accurately. |
| **Institutional Stakeholders (DPO, Academic Senate, Release Manager / Exam Committee)** | Confirm UAT privacy boundary (`ALLOW_PRIVACY_GATE_ACTIVATION=false`, zero real student PII); review completed UAT evidence and blocker resolution in [SAFEEXAM_UAT_SIGNOFF.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_SIGNOFF.md); issue pilot Go/No-Go decision for non-camera academic exams. |

---

## 5. Defect Severity & Release Acceptance Criteria

### Severity Classification

| Severity | Definition | Release Impact |
| :--- | :--- | :--- |
| **CRITICAL (Blocker)** | Security/RBAC bypass, MFA circumvention, answer/solution disclosure before publication, lost/corrupted student answers, privacy gate unlock without DPO approval, browser camera/mic permission request during non-camera UAT, data loss across DB restart, or audit hash chain failure. | **Immediate Halt / Release Blocked** |
| **HIGH** | Core workflow broken without clean UI recovery (cannot publish exam, cannot save written grade, timer drift > 15s vs server, autosave conflict unrecoverable, incident resolution does not update DB/UI). | **Release Blocked until resolved & re-tested** |
| **MEDIUM** | Non-blocking workflow friction, confusing error copy, minor filter/pagination mismatch, or responsive layout quirk with clear workaround. | Documented; fix scheduled prior to broad rollout |
| **LOW** | Cosmetic typography/spacing polish or minor non-functional enhancement request. | Logged for backlog; does not block non-camera pilot |

### Exit Criteria for UAT Sign-Off

Controlled University UAT passes **only when ALL criteria below are satisfied**:

1. **100% Execution:** Every scenario in [SAFEEXAM_UAT_TEST_CASES.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_TEST_CASES.md) is executed against the isolated HTTPS staging deployment and logged in [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md).
2. **Zero Open Critical or High Defects:** `0` unresolved CRITICAL or HIGH failures remain. Every failure fixed during UAT has documented re-test pass evidence.
3. **Privacy Lock Verified:** Staging database and `/admin/recordings` confirm `privacy_gate_approved = false` (`DISABLED_PENDING_DPO_APPROVAL`) and `ALLOW_PRIVACY_GATE_ACTIVATION = false` before, during, and after UAT, with `0` browser camera/microphone prompts observed.
4. **Automated Baseline Preserved:** Post-UAT regression baseline (`npm run lint`, `npm run typecheck`, `npm run build`, `npm test`, `npm audit --omit=dev`) remains clean.
5. **Formal Sign-Off:** All stakeholder signatures recorded in [SAFEEXAM_UAT_SIGNOFF.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_SIGNOFF.md).
