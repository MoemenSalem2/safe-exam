# SafeExam — Database Backup, Recovery & Operations Runbook

> **CRITICAL SEPARATION RULE:** Never run destructive restore tests against the live production database or the active local development database (`safe_exam_db`). Always use a separate disposable database or isolated staging container for recovery verification.

---

## 1. Database Roles & Least-Privilege Separation

Migrations `001`–`015` (incorporating Phase 6/6.1 proctoring schema `014` and durable privacy policy singleton `015`) enforce strict role separation:

- **`safe_exam_dev` (Schema Owner / Migration Role, or `MIGRATION_POSTGRES_USER` in production):** Owns tables, applies forward-only migrations (`001`–`015`), and invokes `SECURITY DEFINER` role-assignment functions (`assign_student_role`, `assign_privileged_role`).
- **`safe_exam_app` (Application Runtime Role):** Granted least-privilege DML on the **25 application tables** (including `technical_incidents`, `recording_privacy_policies`, and `authorization_outbox`); `UPDATE`, `DELETE`, and `TRUNCATE` are explicitly revoked on append-only audit tables (`audit_logs`, `attempt_grade_history`, `video_playback_audits`, `recording_cleanup_audits`), and `DELETE`/`TRUNCATE` are revoked on `recording_privacy_policies`. `_migrations` (`26`th public table) is excluded from `safe_exam_app` privileges.

---

## 2. Applying & Verifying Migrations

1. Rebuild/deploy updated backend images (preserving database volumes) and execute the compiled migrator:
   ```bash
   docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec backend \
     node apps/backend/dist/config/migrator.js
   ```
2. Verify all 15 migrations (`001`–`015`) are recorded and **26 public tables** exist (`24` domain tables + `authorization_outbox` = `25` application tables, plus `_migrations`):
   ```bash
   docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec postgres \
     psql -U "$MIGRATION_POSTGRES_USER" -d "$POSTGRES_DB" \
     -c "SELECT id, name, applied_at FROM _migrations ORDER BY id;" \
     -c "SELECT count(*) AS total_public_tables FROM pg_tables WHERE schemaname = 'public';" \
     -c "SELECT id, privacy_gate_approved FROM recording_privacy_policies;"
   ```
   Expected:
   - `15` rows (`001_migration_framework_init.sql` through `015_recording_privacy_policy.sql`).
   - `total_public_tables = 26`.
   - `SYSTEM_DEFAULT` policy row exists with `privacy_gate_approved = f` unless formally authorized and ratified.

---

## 3. Automated Encrypted Backup Schedule

Schedule daily logical backups (`pg_dump -Fc`) encrypted with AES-256 / GPG or `age` before storing off-host:

```bash
#!/usr/bin/env bash
set -euo pipefail
TIMESTAMP=$(date -u +%Y%m%dT%H%M%SZ)
BACKUP_FILE="/var/backups/safeexam/safe_exam_db_${TIMESTAMP}.dump"
mkdir -p /var/backups/safeexam

docker compose -f /opt/safeexam/infrastructure/docker/docker-compose.prod.yml --env-file /opt/safeexam/.env.production exec -T postgres \
  pg_dump -U "$MIGRATION_POSTGRES_USER" -d "$POSTGRES_DB" -Fc --no-acl --no-owner > "${BACKUP_FILE}"

# Encrypt backup at rest using institutional public key or symmetric passphrase file
gpg --batch --yes --symmetric --cipher-algo AES256 --passphrase-file /etc/safeexam/backup.key "${BACKUP_FILE}"
rm -f "${BACKUP_FILE}"
chmod 600 "${BACKUP_FILE}.gpg"
```

Retain encrypted daily backups for at least the maximum exam grade-appeal & retention window (e.g., 90–180 days), and store a copy off-host.

---

## 4. Restore Procedure & Disposable Recovery Testing

Test recovery monthly against a **disposable** database (`safe_exam_restore_test`):

```bash
# 1. Decrypt backup to temporary file
gpg --batch --yes --decrypt --passphrase-file /etc/safeexam/backup.key \
  /var/backups/safeexam/safe_exam_db_YYYYMMDDTHHMMSSZ.dump.gpg > /tmp/restore_test.dump

# 2. Create disposable test database
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec -T postgres \
  psql -U "$MIGRATION_POSTGRES_USER" -d postgres -c "DROP DATABASE IF EXISTS safe_exam_restore_test;" -c "CREATE DATABASE safe_exam_restore_test;"

# 3. Restore dump into disposable database
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec -T postgres \
  pg_restore -U "$MIGRATION_POSTGRES_USER" -d safe_exam_restore_test --no-owner /tmp/restore_test.dump

# 4. Verify row counts, migrations & privacy policy state
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec -T postgres \
  psql -U "$MIGRATION_POSTGRES_USER" -d safe_exam_restore_test \
  -c "SELECT count(*) AS migrations_count FROM _migrations;" \
  -c "SELECT count(*) AS users FROM users; SELECT count(*) AS audit_logs FROM audit_logs; SELECT id, privacy_gate_approved FROM recording_privacy_policies;"

# 5. Clean up temporary files and disposable DB
rm -f /tmp/restore_test.dump
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production exec -T postgres \
  psql -U "$MIGRATION_POSTGRES_USER" -d postgres -c "DROP DATABASE safe_exam_restore_test;"
```

---

## 5. Health & Saturation Monitoring Queries

- Active connections & pool saturation:
  ```sql
  SELECT state, count(*) FROM pg_stat_activity WHERE datname = 'safe_exam_db' GROUP BY state;
  ```
- Long-running queries (> 5 seconds):
  ```sql
  SELECT pid, now() - query_start AS duration, left(query, 80) FROM pg_stat_activity WHERE state = 'active' AND now() - query_start > interval '5 seconds';
  ```
