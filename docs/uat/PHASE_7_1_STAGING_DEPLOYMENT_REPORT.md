# SafeExam — Phase 7.1: Isolated UAT Staging Deployment Rehearsal Report

**Date:** 2026-11-30  
**Role:** DevOps Engineer & Technical Release Manager  
**Scope:** Infrastructure and deployment readiness rehearsal for an isolated, non-camera institutional UAT environment (`ALLOW_PRIVACY_GATE_ACTIVATION=false`, `privacy_gate_approved=false`). No application features were added, no UI was modified, and existing development/production databases and volumes remain untouched.

---

## Status Classification Overview

| Status Category | Covered Items |
| :--- | :--- |
| **Successfully Deployed & Tested (Local Rehearsal Host)** | Dedicated [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) and [.env.uat.staging.example](file:///f:/work/Projects/safe%20exam/.env.uat.staging.example); 5 isolated containers running cleanly alongside dev & prod-validation stacks; Migrations `001`–`015` applied once (`26` tables); `safe_exam_app` least-privilege grants & password rotation; cross-environment DB/network isolation (`ENOTFOUND`); HTTPS (`127.0.0.1:8443`) + NGINX security headers; `SYSTEM_DEFAULT` privacy lock (`false`); provisioning of 8 synthetic accounts (`1` Admin, `2` Instructors, `5` Students) + live MFA enrollment/verify/disable check; API & headless Chrome UI smoke checks with `0` `getUserMedia` calls. |
| **Prepared but Not Executed** | All 35 institutional human UAT test scenarios in [SAFEEXAM_UAT_TEST_CASES.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_TEST_CASES.md); evidence logging in [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md); encrypted host-level pre-UAT `pg_dump -Fc` backup schedule on university backup storage; formal institutional sign-off in [SAFEEXAM_UAT_SIGNOFF.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_SIGNOFF.md). |
| **Blocked by Missing External Infrastructure** | Dedicated university staging VM/host (`0.0.0.0:80`/`443` public/VPN ingress); institutional DNS record (e.g., `uat-safeexam.university.example`); university CA-trusted or ACME staging TLS certificate (local rehearsal used self-signed `CN=localhost` cert); university firewall/campus IP allowlist rules. |

---

## 1. Collision Analysis of Production Compose & Environment Architecture

Inspection of [docker-compose.prod.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.prod.yml) established that reusing it directly—even with `-p safeexam-uat-staging` and a separate `--env-file`—**cannot guarantee isolation** on a shared host due to seven hardcoded bindings:

1. Hardcoded Compose project name `name: safe-exam-prod`.
2. Hardcoded `container_name` on all five services (`safe_exam_prod_postgres`, `safe_exam_prod_redis`, `safe_exam_prod_backend`, `safe_exam_prod_frontend`, `safe_exam_prod_proxy`).
3. Hardcoded internal Docker network `name: safe_exam_internal`.
4. Hardcoded Docker volume names (`safe_exam_prod_pg_data`, `safe_exam_prod_redis_data`, `safe_exam_prod_media_vault`), which risk attaching staging containers to production rehearsal volumes.
5. Hardcoded host proxy ports (`80:80` and `443:443`).
6. Hardcoded `env_file: ../../.env.production` inside `backend`.
7. **Database role bootstrap detail:** Migration `008_audit_security_and_role_privileges.sql` initializes `safe_exam_app` with a default password; therefore any fresh PostgreSQL instance using unique runtime `POSTGRES_PASSWORD` requires executing `ALTER ROLE safe_exam_app WITH PASSWORD '<UAT_PASSWORD>'` immediately after `migrator.js` before `backend` health checks turn healthy.

To eliminate all collision vectors cleanly, this rehearsal introduced [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) and [.env.uat.staging.example](file:///f:/work/Projects/safe%20exam/.env.uat.staging.example):

```text
University / Local Host
  ├── safe-exam-infra (Dev: 127.0.0.1:5432, :6379 — UNTOUCHED)
  ├── safeexam-prod-validation (Prod Rehearsal: :80, :443, safe_exam_internal — UNTOUCHED)
  └── safe-exam-uat-staging (Isolated UAT Rehearsal — NEW)
        ├── reverse-proxy (nginx:1.27-alpine -> 127.0.0.1:8088->80, 127.0.0.1:8443->443)
        ├── frontend      (safe-exam-uat-staging-frontend -> :8080 internal SPA)
        ├── backend       (safe-exam-uat-staging-backend -> :4000, NODE_ENV=production, ALLOW_PRIVACY_GATE_ACTIVATION=false)
        ├── postgres      (postgres:16-alpine -> db: safe_exam_uat_db, vol: safe_exam_uat_pg_data)
        └── redis         (redis:7-alpine -> AOF + noeviction + unique pass, vol: safe_exam_uat_redis_data)
```

---

## 2. Deployment Commands Used & Exact Bootstrap Sequence

1. **Create gitignored `.env.uat.staging` from template** with unique 256-bit base64url secrets (`JWT_ACCESS_SECRET`, `MEDIA_PLAYBACK_SIGNING_SECRET`, `MFA_ENCRYPTION_KEY_PRIMARY`), unique `POSTGRES_PASSWORD` / `MIGRATION_POSTGRES_PASSWORD` / `REDIS_PASSWORD`, `POSTGRES_DB=safe_exam_uat_db`, `CORS_ORIGIN=https://localhost:8443`, `ALLOW_PRIVACY_GATE_ACTIVATION=false`, and `TLS_CERT_DIR=../nginx/uat-certs`.
2. **Generate local rehearsal TLS certificate** (`CN=localhost`, SAN `DNS:localhost,IP:127.0.0.1`) in gitignored `infrastructure/nginx/uat-certs/`.
3. **Build and start database/backend stack:**
   ```bash
   docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging up -d --build
   ```
4. **Apply migrations (`001`–`015`), align unique `safe_exam_app` password, and verify idempotency:**
   ```bash
   docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec -T backend node apps/backend/dist/config/migrator.js
   # Rotate safe_exam_app password inside safe_exam_uat_postgres to match .env.uat.staging POSTGRES_PASSWORD
   docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec -T backend node apps/backend/dist/config/migrator.js
   # Restart backend and bring up reverse-proxy once healthy
   docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging restart backend
   docker compose -f infrastructure/docker/docker-compose.uat.staging up -d
   ```

---

## 3. Container, Network & Volume Isolation Verification

Verified concurrently across all running Compose stacks (`docker compose ls`, `docker volume ls`, `docker network ls`):

| Stack | Compose File | Volumes | Network | Exposed Ports |
| :--- | :--- | :--- | :--- | :--- |
| `safe-exam-infra` (Dev) | `infrastructure/docker/docker-compose.yml` | `safe_exam_pg_data`, `safe_exam_redis_data` | `safe-exam-infra_default` | `127.0.0.1:5432`, `127.0.0.1:6379` |
| `safeexam-prod-validation` | `infrastructure/docker/docker-compose.prod.yml` | `safe_exam_prod_pg_data`, `safe_exam_prod_redis_data`, `safe_exam_prod_media_vault` | `safe_exam_internal` | `0.0.0.0:80`, `0.0.0.0:443` |
| **`safe-exam-uat-staging`** | **`infrastructure/docker/docker-compose.uat.yml`** | **`safe_exam_uat_pg_data`, `safe_exam_uat_redis_data`, `safe_exam_uat_media_vault`** | **`safe_exam_uat_internal`** | **`127.0.0.1:8088`, `127.0.0.1:8443`** |

- **Cross-Environment DB Reachability Test (`safe_exam_uat_backend`):** Attempting TCP `5432` connections to `safe_exam_postgres` and `safe_exam_prod_postgres` failed cleanly with `ENOTFOUND` (`CROSS_ENV_DB_CHECK: ["ISOLATED_OK:ENOTFOUND","ISOLATED_OK:ENOTFOUND"]`).

---

## 4. Database Migration & Least-Privilege Security Verification

Executed directly against `safe_exam_uat_postgres` (`safe_exam_uat_db`) and `safe_exam_uat_backend` runtime `pool`:

- **Migrations Applied Exactly Once:** `SELECT count(*) FROM _migrations` returned `15`; second execution logged `All migrations are up to date. (0 migrations pending)`.
- **Schema Parity:** `SELECT count(*) FROM pg_tables WHERE schemaname = 'public'` returned `26` (`25` application tables + `_migrations`).
- **Least-Privilege Runtime Role Confirmed:** `SELECT current_user, current_database()` returned `{"current_user":"safe_exam_app","current_database":"safe_exam_uat_db"}`.
- **Negative Privilege Checks as `safe_exam_app`:**
  - `DELETE FROM audit_logs` -> `permission denied for table audit_logs`
  - `DELETE FROM recording_privacy_policies` -> `permission denied for table recording_privacy_policies`
  - `SELECT assign_privileged_role(...)` -> `permission denied for function assign_privileged_role`

---

## 5. Synthetic Test Accounts Provisioned (`safe_exam_uat_db` Only)

All 8 required synthetic accounts were provisioned cleanly inside `safe_exam_uat_db` (`0` real student PII, `ADMIN_DASHBOARD_OK: {"total":8,"students":5,"instructors":2,"administrators":1,...}`):

| Role | Synthetic Accounts Provisioned | Provisioning Method | MFA Status |
| :--- | :--- | :--- | :--- |
| **Administrator (`1`)** | `uat-admin1@staging.safeexam.test` | `provision-admin.js` via `safe_exam_dev` (`assign_privileged_role`) | Ready for tester `/mfa/enroll` |
| **Instructors (`2`)** | `uat-inst1@staging.safeexam.test`, `uat-inst2@staging.safeexam.test` | Registered via `/api/v1/auth/register` -> elevated via `PUT /api/v1/admin/users/:id/roles` | Ready for tester `/mfa/enroll` |
| **Students (`5`)** | `uat-stu1` through `uat-stu5@staging.safeexam.test` | Registered via `/api/v1/auth/register` (`assign_student_role`) | End-to-end MFA `enroll -> confirm -> verify -> disable` verified on `uat-stu4`; all ready for tester `/mfa/enroll` |

### Documented Account-Provisioning Procedure (Fresh Staging Reset/Host)

```bash
# 1. Bootstrap initial staging administrator
docker exec \
  -e ADMIN_EMAIL=uat-admin1@staging.safeexam.test \
  -e ADMIN_PASSWORD='<STRONG_UAT_ADMIN_PASSWORD>' \
  -e ADMIN_FIRST_NAME='UAT' -e ADMIN_LAST_NAME='Administrator' \
  safe_exam_uat_backend node apps/backend/dist/scripts/provision-admin.js

# 2. Register synthetic instructor & student accounts via https://<staging-fqdn>/register
#    (Wait >= 60s between batches of >10 registrations due to authRateLimiter max 10/min per IP)
#    Promote uat-inst1 and uat-inst2 via Admin UI /admin/users/:userId -> Save Roles -> INSTRUCTOR.
```

---

## 6. HTTPS, NGINX Security Headers & Git Hygiene Verification

- **HTTPS Health Response (`curl.exe -s -k -D - https://127.0.0.1:8443/api/v1/health`):** `HTTP/1.1 200 OK` with `{"status":"ok",...,"services":{"database":"connected"}}`.
- **Verified Response Security Headers:**
  - `Strict-Transport-Security: max-age=31536000; includeSubDomains`
  - `X-Content-Type-Options: nosniff`
  - `X-Frame-Options: DENY`
  - `Referrer-Policy: strict-origin-when-cross-origin`
  - `Permissions-Policy: geolocation=(), payment=(), usb=(), camera=(self), microphone=(self)`
  - `Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self';`
- **HTTP Redirect Observation:** `http://127.0.0.1:8088/api/v1/health` returned `301 Moved Permanently -> https://127.0.0.1/api/v1/health` (`$host` target assumes standard port `443` in university VM deployment; on shared loopback port `8443`, connect directly via `https://localhost:8443`).
- **Git Secret/Certificate Check:** Verified `.env.uat.staging`, `.env.production`, `infrastructure/nginx/uat-certs/*.pem`, and `infrastructure/nginx/certs/*.pem` are excluded from Git (`git ls-files` and `git status -uall` returned zero tracked or untracked secrets/certs). Added `!.env.uat.staging.example` to [.gitignore](file:///f:/work/Projects/safe%20exam/.gitignore).

---

## 7. Privacy Gate Verification

- Container runtime env confirmed `ALLOW_PRIVACY_GATE_ACTIVATION=false` (additionally enforced inside [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml)).
- Database `recording_privacy_policies` row `SYSTEM_DEFAULT` confirmed `privacy_gate_approved = f`, `system_retention_days = 90`.
- Authenticated `GET https://127.0.0.1:8443/api/v1/recordings/policy-status` returned HTTP `200` with `{"privacy_gate_approved":false,"status_code":"DISABLED_PENDING_DPO_APPROVAL"}`.
- Headless Chrome UI navigation across Admin, Instructor, and Student exam instructions recorded **`0` `navigator.mediaDevices.getUserMedia` calls**.

---

## 8. Deployment Smoke-Test Results (Rehearsal Only — 35 UAT Scenarios NOT Marked Passed)

All deployment smoke checks executed cleanly against live `https://localhost:8443` and exited `0` (closing the temporary smoke exam afterwards):

| Smoke Check | Observed Result |
| :--- | :--- |
| Health endpoint (`GET /api/v1/health`) | Passed (`200 OK`, `"database":"connected"`) |
| Recording policy endpoint (`GET /api/v1/recordings/policy-status`) | Passed (`200 OK`, `DISABLED_PENDING_DPO_APPROVAL`) |
| Administrator login, `/api/v1/admin/dashboard`, Chrome `/app -> /admin/dashboard -> /admin/recordings` | Passed (`200 OK`, `pageErrors: []`) |
| Instructor login, `/api/v1/exams/dashboard`, Chrome `/app -> /instructor/dashboard` | Passed (`200 OK`, `pageErrors: []`) |
| Student login, `/api/v1/student/exams`, Chrome `/app -> /student/dashboard -> /student/exams/:id/instructions` | Passed (`200 OK`, `pageErrors: []`) |
| MFA capability (`enroll -> confirm (8 recovery codes) -> challenge login -> mfa/verify -> disable`) | Passed (`200 OK` on each step) |
| Cross-role RBAC denial (`Student -> /admin/users`, `Student -> /exams`, `Instructor -> /admin/users`, Student browser `/admin/dashboard`) | Passed (`403`, Chrome redirected to `/unauthorized`) |
| Exam creation, `TRUE_FALSE` question creation, student assignment (`uat-stu1`), publish & close | Passed (`201`/`200`) |
| Browser camera/microphone permission check (`getUserMedia` spy) | Passed (`0` calls across all 3 role sessions) |

*(Note: All 35 scenarios in [SAFEEXAM_UAT_TEST_CASES.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_TEST_CASES.md) intentionally remain unexecuted `[ ] PASS / [ ] FAIL / [ ] BLOCKED` for human UAT evidence collection.)*

---

## 9. Outstanding External Infrastructure Prerequisites

Before inviting university testers onto a shared institutional staging URL, University IT must still complete:

1. **Dedicated Staging Host / VM & Firewall:** Provision an isolated university staging Linux host reachable by testers over campus network/VPN on `80/tcp` and `443/tcp`.
2. **Institutional DNS & Trusted Certificate:** Map staging FQDN (e.g., `uat-safeexam.university.example`), issue CA-signed/ACME `fullchain.pem` & `privkey.pem`, set `UAT_BIND_ADDR=0.0.0.0`, `UAT_HTTP_PORT=80`, `UAT_HTTPS_PORT=443`, and `CORS_ORIGIN=https://uat-safeexam.university.example` in staging `.env.uat.staging`.
3. **Campus NAT / Rate-Limit Awareness:** Remember `loginRateLimiter` limits logins to `5` requests/min per client IP and `authRateLimiter` limits `/register` and `/mfa/*` to `10` requests/min per IP. If multiple UAT testers sit behind a single university NAT gateway during simultaneous testing, distribute logins or configure trusted reverse-proxy forwarding (`TRUSTED_PROXY_IPS`) appropriately.
4. **Encrypted Pre-UAT Host Backup:** Capture the `pg_dump -Fc` encrypted baseline dump into `/var/backups/safeexam-uat/` immediately before opening the UAT window.

---

## 10. Exact Instructions for Starting the First Institutional UAT Session

1. Follow Sections 1–5 of [SAFEEXAM_UAT_DEPLOYMENT_CHECKLIST.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_DEPLOYMENT_CHECKLIST.md) on the university staging VM using [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) and staging `.env.uat.staging` (`ALLOW_PRIVACY_GATE_ACTIVATION=false`).
2. Rotate passwords for `safe_exam_app` (DB role) and all 8 synthetic staging accounts (`uat-admin1`, `uat-inst1`..`2`, `uat-stu1`..`5`), distribute staging-only credentials securely to testers, and have each participant enroll TOTP MFA at `/mfa/enroll` when executing `UAT-AUTH-01`..`03`.
3. Capture the encrypted pre-UAT database backup and confirm `privacy_gate_approved = f` on `/admin/recordings`.
4. Have Instructors, QA Testers, and Admin execute the 35 scenarios in [SAFEEXAM_UAT_TEST_CASES.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_TEST_CASES.md), log evidence in [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md), and collect final stakeholder approvals in [SAFEEXAM_UAT_SIGNOFF.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_SIGNOFF.md).
