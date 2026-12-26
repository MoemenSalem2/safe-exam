# SafeExam — Off-Site Encrypted Backup & Restore Operations Guide

> **REMOTE STORAGE STATUS: `BLOCKED / PREPARED FOR UNIVERSITY IT ACTIVATION`**  
> No real external S3 provider credentials or remote buckets exist in the development environment. All off-site backup scripts, container runners, and SQL role procedures were tested locally against an ephemeral S3-compatible integration harness (`rclone serve s3`) and disposable PostgreSQL containers. Real remote backups must **not** be declared active until University IT provisions environment-separated S3 storage, credentials, and repeats the restore drill against the real remote endpoint.

---

## 1. Architecture Overview

SafeExam streams encrypted logical PostgreSQL backups (`pg_dump -Fc --no-owner --no-acl`, client `16.16`) directly from a least-privilege read-only database account (`safe_exam_backup`) into **Restic `0.20.0`** inside a dedicated, hardened, non-root one-shot container (`safeexam-backup-runner:restic-0.20.0-pg16.16` built from [Dockerfile.backup](file:///f:/work/Projects/safe%20exam/infrastructure/docker/Dockerfile.backup)):

1. **Client-Side Encryption Before Egress:** Restic encrypts all backup chunks locally in memory using AES-256/Poly1305 before uploading over HTTPS (`443`) to Amazon S3 or any S3-compatible object store (Backblaze B2, Cloudflare R2, institutional Ceph/S3 gateway).
2. **Zero Plaintext Disk Spills:** `pg_dump -Fc` pipes directly into `restic backup --stdin`; no temporary unencrypted `.dump` files are written to host storage.
3. **Strict Scope Exclusion:** Database stream dumps cover ONLY PostgreSQL domain tables (`25` application tables) and migration metadata (`_migrations`). Backup archives exclude `.env*` files, TLS private keys, S3/Restic passwords, and unapproved camera recordings (`privacy_gate_approved=false`).
4. **Fail-Loud Pipeline (`bash` + `set -o pipefail`):** Preflight runs `pg_isready` and `psql` auth checks before touching Restic. Any failure in `pg_dump`, encryption, network upload, or post-backup `restic check` causes non-zero exit (`!= 0`), logs structured redacted JSON, writes `"status":"FAILED"`, and never promotes the snapshot with `verified:true`.

---

## 2. Environment Separation (`UAT` vs. `Production`)

| Setting | UAT Staging ([docker-compose.backup.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/backup/docker-compose.backup.uat.yml)) | Production ([docker-compose.backup.prod.yml](file:///f:/work/Projects/safe%20exam/infrastructure/backup/docker-compose.backup.prod.yml)) |
| :--- | :--- | :--- |
| **Database Target** | `safe_exam_uat_db` (synthetic UAT data only) | `safe_exam_db` (University Production Postgres) |
| **Docker Network** | `safe_exam_uat_internal` + `safe_exam_backup_egress` | `safe_exam_internal` + `safe_exam_prod_backup_egress` |
| **Secrets Directory (Host)** | `infrastructure/backup/secrets/uat/` (gitignored) | `infrastructure/backup/secrets/production/` (gitignored) |
| **Remote S3 Repository** | Dedicated UAT bucket/prefix (`s3:https://.../safeexam-uat-backups/postgres`) | Dedicated Production bucket/prefix (`s3:https://.../safeexam-prod-backups/postgres`) |
| **Restic Repository Key** | Independent UAT passphrase (`restic.pass`) | Independent Production passphrase (`restic.pass`) |

**Never share repositories, bucket paths, IAM credentials, or Restic passphrases between UAT and Production.** Local dev (`safe-exam-infra`) and local prod rehearsal (`safeexam-prod-validation`) must never write to university production backup repositories.

---

## 3. Initial Setup Commands for University IT

### Step 3.1 — Provision the Least-Privilege PostgreSQL Backup Role

Execute [provision-backup-role.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/provision-backup-role.sql) on the target PostgreSQL database as `safe_exam_dev` (schema owner) after migrations `001`–`015` are applied:

```bash
psql -U safe_exam_dev -d <TARGET_DB> \
  -v db_name=<TARGET_DB> \
  -v backup_password='<STRONG_BACKUP_ROLE_PASSWORD>' \
  -f infrastructure/backup/sql/provision-backup-role.sql
```

### Step 3.2 — Create Read-Only Secret Files (`chmod 600`)

Prepare per-environment secret directories (`uat` or `production`) outside Git (`infrastructure/backup/secrets/<env>/`, already ignored by [.gitignore](file:///f:/work/Projects/safe%20exam/.gitignore)):

```bash
umask 077
mkdir -p infrastructure/backup/secrets/<env>

# 1. Copy environment backup settings template and fill remote bucket/HTTPS endpoint
cp .env.offsite-backup.example infrastructure/backup/secrets/<env>/backup.env

# 2. Copy S3 credentials template and fill dedicated least-privilege IAM service keys
cp infrastructure/backup/s3_credentials.example infrastructure/backup/secrets/<env>/s3.env

# 3. Store strong PostgreSQL safe_exam_backup password cleanly (no trailing spaces)
printf '%s\n' '<STRONG_BACKUP_ROLE_PASSWORD>' > infrastructure/backup/secrets/<env>/pg_backup.pass

# 4. Generate independent 256-bit+ Restic repository passphrase & archive offline break-glass copy
node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))" \
  > infrastructure/backup/secrets/<env>/restic.pass
```

### Step 3.3 — Build Verified Backup Image & Initialize Remote Repository (Once Only)

1. Build [Dockerfile.backup](file:///f:/work/Projects/safe%20exam/infrastructure/docker/Dockerfile.backup) (uses `postgres:16.16-alpine`, downloads Restic `0.20.0`, and verifies SHA-256 `0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7`):
   ```bash
   docker compose -f infrastructure/backup/docker-compose.backup.prod.yml build
   ```
2. Verify whether an existing repository unlocks first (`cat config`), and **only** initialize if empty/new:
   ```bash
   docker compose -f infrastructure/backup/docker-compose.backup.prod.yml run --rm --entrypoint restic backup cat config \
     || docker compose -f infrastructure/backup/docker-compose.backup.prod.yml run --rm --entrypoint restic backup init
   ```

---

## 4. Running Manual & Pre-Migration Backups

- **Manual Production Backup (Includes Mandatory Post-Backup Integrity Verification):**
  ```bash
  docker compose -f infrastructure/backup/docker-compose.backup.prod.yml run --rm backup
  ```
- **Manual UAT Staging Backup:**
  ```bash
  docker compose -f infrastructure/backup/docker-compose.backup.uat.yml run --rm backup
  ```
- **Pre-Migration / Pre-Release Gate:** Always execute the manual backup command and confirm `"event":"BACKUP_COMPLETED"` (`exit 0`) immediately **before** running `migrator.js` or upgrading backend images.

---

## 5. Verification, Status & Automated Scheduling

### Standalone Verification & Freshness Probe

Run [verify.sh](file:///f:/work/Projects/safe%20exam/infrastructure/backup/scripts/verify.sh) to verify that a tagged `verified:true` snapshot exists within `VERIFY_MAX_AGE_HOURS` (`26h` default) and passes `restic check --read-data-subset`:

```bash
docker compose -f infrastructure/backup/docker-compose.backup.prod.yml run --rm \
  --entrypoint /app/backup/scripts/verify.sh backup
```

### Automated Daily Scheduler Templates (Prepared, Not Yet Activated)

On the Linux deployment host, select **either** `systemd` timers (`infrastructure/backup/systemd/`) **or** cron (`infrastructure/backup/cron/`):

```bash
# Option A: systemd timers (recommended)
sudo cp infrastructure/backup/systemd/safeexam-backup@.service /etc/systemd/system/
sudo cp infrastructure/backup/systemd/safeexam-backup@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now safeexam-backup@prod.timer

# Option B: cron (alternative)
sudo cp infrastructure/backup/cron/safeexam-backup.cron /etc/cron.d/safeexam-backup
sudo chmod 644 /etc/cron.d/safeexam-backup
```

Both schedules enforce `flock -n` overlap prevention and timeouts. **Do not report scheduling as active until `systemctl list-timers` (or cron execution logs) verifies live runs on the target university host.**

---

## 6. Monitoring & Alerting Integration

Every run emits redacted JSON logs to container stdout/journald and atomically updates `/var/lib/safeexam-backup/last-status.json` (`status`, `snapshot_id`, `total_bytes_processed`, `duration_seconds`, `exit_code`). University IT monitoring (Zabbix, Prometheus node-exporter textfile collector, Grafana Loki, or Nagios/systemd `OnFailure=`) should trigger an immediate alert whenever:

1. `safeexam-backup@prod.service` exits non-zero, **or**
2. `verify.sh` exits non-zero (`VERIFY_NO_SNAPSHOT` / `VERIFY_STALE_BACKUP` / `restic check` failure), **or**
3. `last-status.json` shows `status != "SUCCESS"` or `timestamp` older than the approved RPO window (`26` hours for daily runs).
