# SafeExam — Final Local Production Deployment Rehearsal Report

**Date:** 2026-11-29  
**Host Environment:** Windows 11 + Docker Desktop (`safeexam-prod-validation`)  
**Compose File:** `infrastructure/docker/docker-compose.prod.yml`  
**Final Deployment Rehearsal Verdict:** **CONDITIONAL GO (Local Production Rehearsal Verified)**

> **Summary:** The isolated production stack (`safeexam-prod-validation`) launched cleanly alongside the untouched development environment (`safe_exam_postgres`, `safe_exam_redis`), applied all 13 migrations (`001`–`013`), provisioned a temporary administrator via `provision-admin.js`, served the React/Vite SPA and Express API over HTTPS (`https://localhost`) via Nginx TLS termination, passed all role-based browser smoke tests (Administrator, Instructor, Student) and recording privacy-gate checks (`403 RECORDING_PRIVACY_GATE_LOCKED`), and passed container restart, persistence, backup, and disposable restore verification. The stack remains running for inspection.

---

## 1. Exact Commands Executed (Secrets Redacted)

1. **Git-Ignored Production Environment & Localhost Self-Signed TLS Certificate:**
   - Generated `.env.production` (verified ignored by `.gitignore` via `git check-ignore -v .env.production`) with unique 256-bit canonical `base64url` secrets (`JWT_ACCESS_SECRET`, `MEDIA_PLAYBACK_SIGNING_SECRET`, `MFA_ENCRYPTION_KEY_PRIMARY`) and unique PostgreSQL/Redis passwords.
   - Generated temporary self-signed `localhost` certificate (`CN=localhost`, SAN `DNS:localhost,IP:127.0.0.1`, 30-day validity) in `infrastructure/nginx/certs/{fullchain,privkey}.pem` (verified ignored via `git check-ignore -v`).
2. **Data Services & Migrations:**
   ```bash
   docker compose -p safeexam-prod-validation -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production up -d --wait postgres redis
   docker compose -p safeexam-prod-validation -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production run --rm backend node apps/backend/dist/config/migrator.js
   ```
3. **Runtime Role Password Alignment & Administrator Provisioning:**
   - Aligned `safe_exam_app` PostgreSQL password with `POSTGRES_PASSWORD` from `.env.production`.
   - Provisioned `rehearsal-admin@safeexam.local` using `node apps/backend/dist/scripts/provision-admin.js` (zero hardcoded credentials or logged passwords).
4. **Full Stack Launch:**
   ```bash
   docker compose -p safeexam-prod-validation -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production up -d --wait
   ```

---

## 2. Compose Project, Service Status & Production Images

- **Compose Project:** `safeexam-prod-validation` on isolated internal bridge network `safe_exam_internal`
- **Production Images Built:**
  - `safeexam-prod-validation-backend:latest` (`node:20-slim`, non-root user `safeexam:1001`, zero devDependencies/build tools)
  - `safeexam-prod-validation-frontend:latest` (`nginx:1.27-alpine` serving Vite production bundle on internal port `8080`)
- **Verified Container Status & Port Isolation:**
  - `safe_exam_prod_proxy` (`nginx:1.27-alpine`): `0.0.0.0:80->80/tcp`, `0.0.0.0:443->443/tcp` (only public entry point)
  - `safe_exam_prod_backend` (`safeexam-prod-validation-backend`): `healthy`, internal `4000/tcp` only
  - `safe_exam_prod_frontend` (`safeexam-prod-validation-frontend`): `healthy`, internal `8080/tcp` only
  - `safe_exam_prod_postgres` (`postgres:16-alpine`): `healthy`, internal `5432/tcp` only (separate volume `safe_exam_prod_pg_data`)
  - `safe_exam_prod_redis` (`redis:7-alpine`): `healthy`, internal `6379/tcp` only (separate volume `safe_exam_prod_redis_data`)
- **Untouched Development Stack:** `safe_exam_postgres` (`127.0.0.1:5432`) and `safe_exam_redis` (`127.0.0.1:6379`) remained running and healthy (`Up 14 hours`) throughout the rehearsal.

---

## 3. Defects Caught & Fixed During Rehearsal

1. **Redis Healthcheck Auth (`docker-compose.prod.yml`):** `redis-cli -a $${REDIS_PASSWORD}` failed because `REDIS_PASSWORD` was not exported into the `redis` container environment. Fixed by setting `REDISCLI_AUTH: ${REDIS_PASSWORD}` in `redis.environment` and `test: ["CMD", "redis-cli", "ping"]`.
2. **Audit Parameter Deduction (`provision-admin.ts`):** `VALUES ($1, 'USER', $1::text, ...)` caused PostgreSQL `inconsistent types deduced for parameter $1`. Fixed by casting `$1::uuid` explicitly.
3. **Runtime Role Password Alignment (`PRODUCTION_DEPLOYMENT_GUIDE.md`):** Documented `ALTER ROLE safe_exam_app` after migration `008` initializes the role.
4. **Disposable Restore Script (`DATABASE_BACKUP_AND_RECOVERY.md`):** Separated `DROP DATABASE` and `CREATE DATABASE` into separate `psql -c` flags to avoid implicit transaction-block errors.

---

## 4. HTTPS Verification

- `http://localhost/` -> `301 Moved Permanently` redirecting to `https://localhost/`.
- `https://localhost/api/v1/health` -> `200 OK`, `{"status":"ok","services":{"database":"connected"}}`.
- Verified reverse-proxy headers: `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Content-Security-Policy`.
- **TLS Distinction:** This local rehearsal used a temporary self-signed `localhost` certificate (`NODE_TLS_REJECT_UNAUTHORIZED=0` / Playwright `ignoreHTTPSErrors: true`); production deployment requires a CA-signed institutional certificate.

---

## 5. Database Migration & Runtime Principal

- **Migrations Applied:** `13` (`001_migration_framework_init.sql` through `013_grading_and_results.sql`), verified via `SELECT COUNT(*) FROM _migrations` (`13`).
- **Least-Privilege Separation:** Verified in `pg_roles` that `safe_exam_app` has `rolsuper: false`, `rolinherit: false`, `rolcreaterole: false`, `rolcreatedb: false`, while `safe_exam_dev` is isolated to migrations and `provision-admin.js`.

---

## 6. Initial Administrator Provisioning

- Provisioned `rehearsal-admin@safeexam.local` (`id: c98db033-06f4-4b44-b59a-edd6d2b60ce1`) via `provision-admin.js` with zero hardcoded credentials and zero logged secrets.
- Verified `rehearsal-admin@safeexam.local` successfully signed in over `https://localhost` and accessed `/admin/dashboard`, `/admin/users`, `/admin/audit-logs`, and `/admin/recordings`.

---

## 7. Browser Smoke Test Results (Playwright Headless Chrome over `https://localhost`)

All 7 smoke stages executed end-to-end against the live production containers:
1. HTTPS landing page and Vite static assets loaded cleanly.
2. Public `/register` created temporary `rehearsal-student-*` and `rehearsal-instructor-*` accounts (`STUDENT` role only).
3. Administrator signed in, verified `/admin/dashboard`, promoted `rehearsal-instructor-*` to `INSTRUCTOR` via `/admin/users/:userId`, verified `VERIFIED INTACT` on `/admin/audit-logs`, and verified `DISABLED_PENDING_DPO_APPROVAL` on `/admin/recordings`.
4. Unauthorized `/admin/*` access by both `INSTRUCTOR` and `STUDENT` was rejected and redirected to `/unauthorized`.
5. Instructor created a Single Choice exam, assigned the student, and published the exam.
6. Student took and submitted the exam with live autosave (`✓ All Answers Saved`).
7. Instructor published results and student viewed the published result breakdown.
- Zero JavaScript runtime errors and zero `500` responses occurred.

---

## 8. Recording Privacy-Gate Verification

- `privacy_gate_approved` remained `false` (`DISABLED_PENDING_DPO_APPROVAL`).
- Student Exam Instructions displayed `Webcam & Microphone Capture Disabled Pending DPO Approval`.
- Exam Taking interface displayed `Recording: Disabled (Pending DPO Approval)` without requesting browser camera or microphone permissions.
- Direct `POST /api/v1/recordings/sessions` call returned `403 Forbidden` with `error.code = "RECORDING_PRIVACY_GATE_LOCKED"`.

---

## 9. Persistence, Media Vault & Backup/Restore Verification

- **Restart & Persistence:** Restarted `safe_exam_prod_backend`; container returned `healthy`, `https://localhost/api/v1/health` returned `200 OK`, and `safe_exam_prod_redis` responded `PONG` with AOF enabled.
- **Media Storage Volume:** Verified `/var/lib/safeexam/storage/vault` and `/var/lib/safeexam/storage/staging` exist with `drwx------` (`0700`) permissions owned by `safeexam:safeexam`.
- **Backup & Disposable Restore Drill:** Executed `pg_dump -Fc` on `safe_exam_prod_postgres`, restored into disposable `safe_exam_restore_test`, verified restored counts (`users: 16`, `exams: 4`, `attempts: 3`, `audit_logs: 24`), and dropped `safe_exam_restore_test`.

---

## 10. Verification Boundary Classification

- **Successfully Verified in Local Production Rehearsal:** Full 5-container `docker-compose.prod.yml` stack, HTTP->HTTPS redirect, Nginx security headers, migrations `001`–`013`, `safe_exam_app` least-privilege role, `provision-admin.js`, multi-role Playwright workflow over HTTPS, privacy-gate `403` lock, container restart, media vault permissions, Redis connectivity, and disposable DB backup/restore.
- **Inspected Only (Not Exercised in Rehearsal):** S3-compatible object storage migration path (evaluated in docs only), physical webcam/microphone hardware capture (intentionally blocked by `DISABLED_PENDING_DPO_APPROVAL`), and multi-day automated retention purge cron execution.
- **University Infrastructure Tasks Not Yet Performed:** Institutional DNS assignment, CA-signed TLS certificate installation, host-level LUKS/KMS disk encryption and off-host GPG backup cron setup, institutional UAT sign-off, and formal DPO + Academic Senate ratification of the 5 recording governance decisions.

---

## 11. Commands to Start and Stop the Production Rehearsal

- **Start / Resume Rehearsal Stack:**
  ```bash
  docker compose -p safeexam-prod-validation -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production up -d
  ```
- **Inspect Status & Logs:**
  ```bash
  docker compose -p safeexam-prod-validation -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production ps
  docker compose -p safeexam-prod-validation -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production logs -f backend
  ```
- **Stop Rehearsal Stack (Preserving Volumes):**
  ```bash
  docker compose -p safeexam-prod-validation -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production down
  ```
