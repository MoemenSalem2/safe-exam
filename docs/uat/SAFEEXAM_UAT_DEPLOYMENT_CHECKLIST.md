# SafeExam — Controlled University UAT Staging Deployment Checklist

> **ENVIRONMENT ISOLATION WARNING:** Execute these steps ONLY on a dedicated staging host or via [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) (`safe-exam-uat-staging`) using an isolated PostgreSQL instance (`safe_exam_uat_db`), isolated Redis instance, `.env.uat.staging`, and dedicated staging TLS certificates. **NEVER** point staging variables, `psql`, or UAT browsers at local development (`safe_exam_db`) or live production infrastructure.

---

## 1. Pre-Deployment Host & Certificate Preparation (University IT)

- [ ] **1.1 Provision Isolated Host/VM:** Dedicated staging Linux VM with Docker Engine and Docker Compose v2 installed; outbound access to internal university testers only (firewall/VPN restricted).
- [ ] **1.2 DNS & Trusted Staging Certificate:** Point staging hostname (e.g., `uat-safeexam.university.example`) to staging proxy IP (`80/tcp`, `443/tcp`).
- [ ] **1.3 Install Trusted TLS Certificates:** Place institutional CA-signed or ACME staging `fullchain.pem` and `privkey.pem` inside host TLS directory (`chmod 600 privkey.pem`) referenced by `TLS_CERT_DIR` in staging `.env.uat.staging` (do NOT use untrusted browser-blocked certs for shared UAT sessions).
- [ ] **1.4 Storage Directories:** Ensure host backup path exists (`/var/backups/safeexam-uat`, `chmod 700`) and GPG/passphrase key `/etc/safeexam/uat-backup.key` (`chmod 600`) is created for pre-UAT baseline dumps.

---

## 2. Staging Secrets & Privacy Lock Configuration (University IT + Release Manager)

Copy [.env.uat.staging.example](file:///f:/work/Projects/safe%20exam/.env.uat.staging.example) to `.env.uat.staging` (`chmod 600 .env.uat.staging`) and verify EVERY item below:

- [ ] **2.1 Runtime Mode & Origin:** `NODE_ENV=production`, `PORT=4000`, `CORS_ORIGIN=https://<exact-staging-fqdn>` (never wildcard `*`; never localhost in multi-tester staging). On dedicated staging VM set `UAT_BIND_ADDR=0.0.0.0`, `UAT_HTTP_PORT=80`, `UAT_HTTPS_PORT=443`.
- [ ] **2.2 Dedicated Cryptographic Keys:** Fresh 256-bit base64url keys generated strictly on the staging host via:
  ```bash
  node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
  ```
  Set unique staging values for `JWT_ACCESS_SECRET`, `MEDIA_PLAYBACK_SIGNING_SECRET`, `MFA_ENCRYPTION_KEY_PRIMARY`, `POSTGRES_PASSWORD`, `MIGRATION_POSTGRES_PASSWORD`, `REDIS_PASSWORD`, and matching `REDIS_URL`.
- [ ] **2.3 Least-Privilege DB Accounts:** `POSTGRES_USER=safe_exam_app`, `MIGRATION_POSTGRES_USER=safe_exam_dev`, `POSTGRES_HOST=postgres`, `POSTGRES_DB=safe_exam_uat_db` (within isolated staging Postgres container).
- [ ] **2.4 Mandatory Privacy Gate Lock:** Explicitly configure **`ALLOW_PRIVACY_GATE_ACTIVATION=false`** (never `true`).
- [ ] **2.5 Mail / External Integrations:** Confirm no external SMTP server is required (SafeExam performs registration, role management, TOTP MFA provisioning, and notifications internally without outbound email).

---

## 3. Staging Stack Bring-Up & Database Migration (University IT / Dev)

Run from repository root using the dedicated [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) and `--env-file .env.uat.staging`:

- [ ] **3.1 Build & Start Isolated Stack:**
  ```bash
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging up -d --build
  ```
- [ ] **3.2 Apply Forward-Only Migrations (`001`–`015`) & Align `safe_exam_app` Password:**
  ```bash
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec -T backend \
    node apps/backend/dist/config/migrator.js
  # Migration 008 initializes safe_exam_app with a placeholder password; rotate it to match .env.uat.staging POSTGRES_PASSWORD:
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec -T postgres \
    psql -U safe_exam_dev -d safe_exam_uat_db -c "ALTER ROLE safe_exam_app WITH PASSWORD '<UAT_POSTGRES_PASSWORD>';"
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging restart backend
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging up -d
  ```
- [ ] **3.3 Verify All 5 Services Healthy:**
  ```bash
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging ps
  ```
  Expect `postgres`, `redis`, `backend`, `frontend`, and `reverse-proxy` healthy/running.
- [ ] **3.4 Verify Schema, Roles & Locked Policy State:**
  ```bash
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec postgres \
    psql -U safe_exam_dev -d safe_exam_uat_db \
    -c "SELECT count(*) AS migrations_count FROM _migrations;" \
    -c "SELECT count(*) AS total_public_tables FROM pg_tables WHERE schemaname = 'public';" \
    -c "SELECT id, privacy_gate_approved, system_retention_days FROM recording_privacy_policies;"
  ```
  Expected:
  - `migrations_count = 15` (`001_migration_framework_init.sql` through `015_recording_privacy_policy.sql`).
  - `total_public_tables = 26` (`25` application tables + `_migrations`).
  - `SYSTEM_DEFAULT` has `privacy_gate_approved = f` (`DISABLED_PENDING_DPO_APPROVAL`).
- [ ] **3.5 Verify Redis Persistence & Protection:**
  ```bash
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec redis \
    redis-cli ping
  ```
  Expected: `PONG`.

---

## 4. Synthetic UAT Account & Data Provisioning (QA Lead / Admin)

- [ ] **4.1 Provision Initial Synthetic Admin (`UAT-ADMIN-1`):**
  ```bash
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec \
    -e ADMIN_EMAIL=uat-admin1@staging.safeexam.test \
    -e ADMIN_PASSWORD='REPLACE_WITH_UAT_ADMIN_PASSWORD_12PLUS' \
    -e ADMIN_FIRST_NAME='UAT' \
    -e ADMIN_LAST_NAME='Administrator' \
    backend node apps/backend/dist/scripts/provision-admin.js
  ```
- [ ] **4.2 Enroll Admin TOTP MFA Immediately:** Sign in at `https://<staging-fqdn>/login` as `UAT-ADMIN-1`, complete `/mfa/enroll`, and record staging recovery codes in the password vault used strictly for staging QA.
- [ ] **4.3 Provision Synthetic Student & Instructor Accounts:**
  - Register `uat-inst1@staging.safeexam.test`, `uat-inst2@staging.safeexam.test`, and `uat-stu1` through `uat-stu5@staging.safeexam.test` via `/register` (note `authRateLimiter` permits 10 registrations/min per IP).
  - Sign in as `UAT-ADMIN-1` -> `/admin/users` -> promote `uat-inst1` and `uat-inst2` to `Role.INSTRUCTOR` via **Save Roles**.
  - Confirm `0` real student names, emails, or academic IDs exist in `users`.
- [ ] **4.4 Seed Quick-Expiry & Technical Recovery Staging Datasets (`UAT-EXAM-02` & `UAT-EXAM-03`):**
  - Create & publish `UAT-EXAM-02` (`duration_minutes: 5`, `require_recording: false`, `require_face_detection: false`, `allow_solution_review: false`, assigned to `UAT-STU-2`).
  - Create & publish `UAT-EXAM-03` (`duration_minutes: 20`, `require_recording: true`, `require_face_detection: false`, assigned to `UAT-STU-2`) strictly for non-camera API technical incident drill (`UAT-TECH-02`..`05`).
  - *(Note: `UAT-EXAM-01` is created interactively by participating instructors during `UAT-INST-01`..`04`.)*

---

## 5. Mandatory Pre-UAT Baseline Backup & Smoke Gate

- [ ] **5.1 Capture Encrypted Pre-UAT Baseline Backup:**
  ```bash
  STAMP=$(date -u +%Y%m%dT%H%M%SZ)
  docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec -T postgres \
    pg_dump -U safe_exam_dev -d safe_exam_uat_db -Fc --no-acl --no-owner > /var/backups/safeexam-uat/pre_uat_${STAMP}.dump
  gpg --batch --yes --symmetric --cipher-algo AES256 --passphrase-file /etc/safeexam/uat-backup.key \
    /var/backups/safeexam-uat/pre_uat_${STAMP}.dump
  rm -f /var/backups/safeexam-uat/pre_uat_${STAMP}.dump
  chmod 600 /var/backups/safeexam-uat/pre_uat_${STAMP}.dump.gpg
  ```
- [ ] **5.2 Smoke Check HTTPS Health & Locked Policy Endpoint:**
  - `curl -sS https://<staging-fqdn>/api/v1/health` -> HTTP `200`, `services.database = "connected"`.
  - Open `https://<staging-fqdn>/` and `/login` in browser -> valid green padlock TLS certificate, zero console errors.
  - Authenticated check on `GET /api/v1/recordings/policy-status` -> `privacy_gate_approved: false`, `status_code: "DISABLED_PENDING_DPO_APPROVAL"`.
- [ ] **5.3 Confirm Non-Camera Lock Before Inviting Testers:**
  - Open `/student/exams/<examId>/instructions` with `UAT-STU-2` -> confirm notice explicitly states monitoring is disabled pending DPO approval and browser displays **zero** camera/microphone permission prompts.

---

## 6. Post-UAT Closeout Check (After Execution Completes)

- [ ] Re-verify `privacy_gate_approved = f` in `recording_privacy_policies` and `ALLOW_PRIVACY_GATE_ACTIVATION=false` in staging env.
- [ ] Export completed audit logs / [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md) evidence bundle and collect signatures in [SAFEEXAM_UAT_SIGNOFF.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_SIGNOFF.md).
- [ ] Retain staging logs/backups according to university retention rules or tear down temporary staging test data cleanly **without touching dev or production environments**.
