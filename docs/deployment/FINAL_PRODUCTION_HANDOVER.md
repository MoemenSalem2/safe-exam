# SafeExam — Final Production Handover & University Administrator Operations Guide

**Audience:** University IT Systems Administrators, Database Reliability Staff, and Release Operations Personnel (written for operators who did not author the SafeExam codebase).  
**Release Baseline:** Governance-Hardened SafeExam (`001`–`015` Migrations, Antislop UI Freeze, Fail-Closed Privacy Gate `DISABLED_PENDING_DPO_APPROVAL`).

---

## 1. Platform Architecture Inventory

SafeExam deploys as five application containers plus one isolated one-shot backup runner container:

| Service | Purpose | Internal Network / Port | Important Operational Notes |
| :--- | :--- | :--- | :--- |
| `reverse-proxy` (`nginx:1.27-alpine`) | Public TLS termination (`80 -> 301 HTTPS`, `443`), security headers, API & SPA routing | Exposed `80`, `443` | Mounts `/etc/nginx/certs/fullchain.pem` & `privkey.pem`. Enforce trusted university CA or ACME certs. |
| `frontend` (`nginx:1.27-alpine`) | Serves frozen compiled React Vite SPA bundle | Internal `:8080` only | No direct DB/Redis access; zero camera/mic calls while privacy gate locked. |
| `backend` (`node:20-slim`) | Express API + `AttemptAutoSubmitWorker` (`FOR UPDATE SKIP LOCKED` expiry sweeps) | Internal `:4000` only | Connects strictly as `safe_exam_app` (least privilege). `ALLOW_PRIVACY_GATE_ACTIVATION` defaults to `'false'`. |
| `postgres` (`postgres:16-alpine`) | Primary relational store (`25` app tables + `_migrations` = `26` public tables) | Internal `:5432` only | Persists on dedicated PG volume. Cluster roles: `safe_exam_dev`, `safe_exam_app`, `safe_exam_backup`, `safe_exam_unprivileged`. |
| `redis` (`redis:7-alpine`) | Rate limiting & ephemeral auth/MFA lockout state (`appendonly yes`, `noeviction`) | Internal `:6379` only | Requires dedicated `REDIS_PASSWORD` & `REDIS_URL`. |
| `backup` (`safeexam-backup-runner:restic-0.20.0-pg16.16`) | Non-root (`1002:1002`), read-only one-shot backup/verify/restore runner (`restic 0.20.0`, `pg_dump` / `pg_restore` `16.16`) | Joins target DB network + S3 HTTPS egress only | Streams `pg_dump -Fc` directly into client-side encrypted Restic remote S3 storage. |

---

## 2. Environment Separation Rules (Do Not Mix Environments)

| Environment | Compose File | Database | Backup Repository / Purpose |
| :--- | :--- | :--- | :--- |
| **Development** (`safe-exam-infra`) | `infrastructure/docker/docker-compose.yml` | `safe_exam_db` (`127.0.0.1:5432`) | Local developer machine ONLY; never backup to university off-site S3. |
| **Local Prod Rehearsal** (`safeexam-prod-validation`) | `infrastructure/docker/docker-compose.prod.yml` | `safe_exam_db` (`safe_exam_prod_pg_data`) | Pre-cutover validation stack ONLY; not live university production. |
| **UAT Staging** (`safe-exam-uat-staging`) | `infrastructure/docker/docker-compose.uat.yml` | `safe_exam_uat_db` (`safe_exam_uat_pg_data`) | Controlled non-camera university UAT using synthetic accounts (`*.test`). Dedicated UAT S3 bucket. |
| **University Production** *(Pending Cutover)* | Dedicated host copy of prod Compose + backup Compose | Production `safe_exam_db` | Dedicated Production S3 bucket + dedicated secrets + trusted university TLS. |

---

## 3. University Administrator Operational Checklist (Step-by-Step)

Complete this checklist sequentially for **each new environment** (University UAT Staging first, then University Production):

### Phase A — Host, Network & TLS Provisioning

- [ ] **1.** Provision dedicated Linux VM (`Docker Engine` + `Docker Compose v2`), firewalling all ports except `80/tcp` and `443/tcp` (or university VPN ingress for UAT).
- [ ] **2.** Configure DNS (`uat-safeexam...` or `exam...`) and install valid CA-signed/ACME TLS certificates (`fullchain.pem`, `privkey.pem` `chmod 600`) referenced by `TLS_CERT_DIR`.
- [ ] **3.** Generate fresh, environment-unique 256-bit base64url secrets (`node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`) in `.env.production` (Prod) or `.env.uat.staging` (UAT), `chmod 600`:
  - `JWT_ACCESS_SECRET`, `MEDIA_PLAYBACK_SIGNING_SECRET`, `MFA_ENCRYPTION_KEY_PRIMARY`
  - `POSTGRES_PASSWORD`, `MIGRATION_POSTGRES_PASSWORD`, `REDIS_PASSWORD`, `REDIS_URL`
  - Exact `CORS_ORIGIN=https://<fqdn>` and `TRUSTED_PROXY_IPS`.
  - Confirm **`ALLOW_PRIVACY_GATE_ACTIVATION=false`**.

### Phase B — Database Migrations, Roles & Initial Admin Bootstrap

- [ ] **4.** Start infrastructure and build application containers:
  ```bash
  docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production up -d --build
  ```
- [ ] **5.** Execute forward-only migrations (`001`–`015`):
  ```bash
  docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec -T backend \
    node apps/backend/dist/config/migrator.js
  ```
- [ ] **6.** Align `safe_exam_app` runtime password and provision least-privilege `safe_exam_backup` role cleanly (using distinct passwords!):
  ```bash
  docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec -T postgres \
    psql -U safe_exam_dev -d safe_exam_db -c "ALTER ROLE safe_exam_app WITH PASSWORD '<RUNTIME_POSTGRES_PASSWORD>';"
  docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec -T postgres \
    psql -U safe_exam_dev -d safe_exam_db -v db_name=safe_exam_db -v backup_password='<BACKUP_ROLE_PASSWORD>' \
    -f - < infrastructure/backup/sql/provision-backup-role.sql
  docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production restart backend
  ```
- [ ] **7.** Verify health & locked privacy gate:
  - `curl -fsS https://<fqdn>/api/v1/health` returns `200` (`"database":"connected"`).
  - Query `SELECT count(*) FROM _migrations;` -> `15`; `SELECT id, privacy_gate_approved FROM recording_privacy_policies;` -> `SYSTEM_DEFAULT | f`.
- [ ] **8.** Provision initial `ADMINISTRATOR` account and immediately enroll TOTP MFA in browser (`/login` -> `/mfa/enroll`):
  ```bash
  docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec \
    -e ADMIN_EMAIL=admin@university.example \
    -e ADMIN_PASSWORD='<STRONG_ADMIN_PASSWORD>' \
    -e ADMIN_FIRST_NAME='Platform' -e ADMIN_LAST_NAME='Administrator' \
    backend node apps/backend/dist/scripts/provision-admin.js
  ```

### Phase C — Off-Site Encrypted Backup & DR Activation

- [ ] **9.** Provision dedicated remote S3-compatible bucket (private, HTTPS-only, versioning + Object Lock/WORM enabled, audit logging active) with a dedicated write-restricted IAM service account.
- [ ] **10.** Populate `infrastructure/backup/secrets/<env>/` (`backup.env`, `s3.env`, `pg_backup.pass`, `restic.pass` with `chmod 600`). Archive a separate break-glass copy of `restic.pass` in the university hardware vault/safe (loss of `restic.pass` makes backups unrecoverable).
- [ ] **11.** Build backup runner, initialize repository once, run first manual backup, and verify remote snapshot:
  ```bash
  docker compose -f infrastructure/backup/docker-compose.backup.prod.yml build
  docker compose -f infrastructure/backup/docker-compose.backup.prod.yml run --rm --entrypoint restic backup init
  docker compose -f infrastructure/backup/docker-compose.backup.prod.yml run --rm backup
  ```
- [ ] **12.** Execute one remote cold DR restore drill into a **disposable** PostgreSQL container following [DISASTER_RECOVERY_RUNBOOK.md](file:///f:/work/Projects/safe%20exam/docs/deployment/DISASTER_RECOVERY_RUNBOOK.md) before declaring DR operational.
- [ ] **13.** Enable daily scheduler (`systemd` timer or `cron` from [OFFSITE_BACKUP_AND_RESTORE.md](file:///f:/work/Projects/safe%20exam/docs/deployment/OFFSITE_BACKUP_AND_RESTORE.md)) and wire university monitoring to alert if `verify.sh` exits non-zero or `/var/lib/safeexam-backup/last-status.json` becomes stale.

### Phase D — Ongoing Daily & Pre-Exam Administration Routine

- [ ] Confirm automated backup status (`last-status.json` `SUCCESS`, snapshot age `< 26h`).
- [ ] Run **Verify Audit Integrity** weekly in Admin UI (`/admin/audit-logs`).
- [ ] Confirm `/admin/recordings` stays `DISABLED_PENDING_DPO_APPROVAL` (`privacy_gate_approved = false`) unless explicit Legal/DPO + Senate ratification and deployment change are formally executed.
- [ ] Never run database migrations or upgrades without first running a manual verified off-site backup.

---

## 4. Intentionally Locked / Excluded Capabilities

- **Webcam & Audio Recording / On-Device Camera Proctoring:** Locked off (`ALLOW_PRIVACY_GATE_ACTIVATION=false`, `privacy_gate_approved=false`). Do **not** enable without formal GDPR Article 6/35 DPO sign-off, Academic Senate policy ratification, and physical-device UAT.
- **Automated Email / SMTP Delivery:** Not implemented; user provisioning, role updates, and MFA TOTP secrets operate synchronously within HTTPS web/CLI flows.
- **Backup Retention Auto-Pruning (`AUTO_PRUNE_ENABLED=false`):** Intentionally disabled until University Governance ratifies retention & deletion SLAs.
