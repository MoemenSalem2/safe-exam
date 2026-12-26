# SafeExam — Disaster Recovery (DR) Runbook

> **STRICT ISOLATION GUARD:** Never run `pg_restore` against active development (`safe-exam-infra`) or unverified production containers. [restore.sh](file:///f:/work/Projects/safe%20exam/infrastructure/backup/scripts/restore.sh) fails closed (`RESTORE_GUARD_BLOCKED`, exit `31`) if targeting `safe_exam_db` without explicit `ALLOW_PRIMARY_DB_RESTORE=true` authorization on an isolated recovery instance.

---

## 1. Recovery Objectives (Proposed Baseline — Pending University Sign-Off)

| Metric | Proposed Baseline | Current Status | Governance Action Needed |
| :--- | :--- | :--- | :--- |
| **Backup Cadence** | Daily encrypted stream (`02:15 UTC` Prod, `02:45 UTC` UAT) + pre-migration manual snapshots | Configured (`systemd`/`cron`), **not active** | University IT approval & scheduler activation on target host |
| **RPO (Recovery Point Objective)** | Up to `24 hours` (tightenable via more frequent schedules during active exam weeks) | **Pending University Approval** | Exam Committee & University IT formal SLA ratification |
| **RTO (Recovery Time Objective)** | `<= 2–4 hours` total institutional recovery (verified `4s` DB stream restore on small synthetic dataset; larger production data scales linearly with S3 download + index rebuild speed) | **Pending University Approval** | Measure full-volume staging drill & ratify formal SLA |

---

## 2. Disaster Recovery Roles & Responsibilities

- **University IT / Infrastructure Lead (Incident Commander):** Provisions replacement VM/Docker host, retrieves break-glass secrets (`restic.pass`, recovery S3 read-only credentials, TLS certs), executes database recovery, validates network/HTTPS health.
- **Database Reliability / DevOps Engineer:** Reconstructs cluster roles (`recover-roles-template.sql`), executes `restore.sh`, re-applies `restore-role-grants.sql`, verifies schema/migrations/constraints.
- **Technical Release Manager / Security Officer:** Validates audit-log hash chain (`/api/v1/admin/audit-integrity/verify`), confirms `privacy_gate_approved` lock matches ratified governance state, signs off service restoration.

---

## 3. Step-by-Step Cold Database Recovery Procedure

Logical custom-format dumps (`pg_dump -Fc --no-owner --no-acl`) intentionally exclude cluster-wide role definitions (`users`/roles in `pg_authid`) and ACLs so backups stay portable across hosts. Complete **all five steps** on a clean PostgreSQL `16-alpine` target:

### Step 1 — Bootstrap Cluster-Wide Roles & Empty Target Database

Execute [recover-roles-template.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/recover-roles-template.sql) as `postgres`, set fresh environment passwords, and create the database owned by `safe_exam_dev`:

```bash
psql -U postgres -d postgres -f infrastructure/backup/sql/recover-roles-template.sql
psql -U postgres -d postgres -c "ALTER ROLE safe_exam_dev WITH PASSWORD '<NEW_MIGRATION_PW>';"
psql -U postgres -d postgres -c "ALTER ROLE safe_exam_app WITH PASSWORD '<NEW_APP_PW>';"
psql -U postgres -d postgres -c "ALTER ROLE safe_exam_backup WITH PASSWORD '<NEW_BACKUP_PW>';"
psql -U postgres -d postgres -c "CREATE DATABASE safe_exam_restore_db OWNER safe_exam_dev;"
```

### Step 2 — Retrieve & Stream Encrypted Snapshot via [restore.sh](file:///f:/work/Projects/safe%20exam/infrastructure/backup/scripts/restore.sh)

Mount the separate recovery credential files (`restic.pass`, read-only recovery `s3.env`, and `restore_target_password` containing `safe_exam_dev`'s password) into a fresh backup-runner container:

```bash
docker run --rm \
  --network <TARGET_RECOVERY_DOCKER_NETWORK> \
  --user 1002:1002 --read-only --cap-drop=ALL --security-opt=no-new-privileges:true \
  --tmpfs /tmp:rw,noexec,nosuid,size=64m,uid=1002,gid=1002 \
  --tmpfs /var/cache/restic:rw,noexec,nosuid,size=256m,uid=1002,gid=1002 \
  -e SAFEEXAM_ENV=<uat|production> \
  -e POSTGRES_DB=<SOURCE_DB_NAME> \
  -e RESTIC_REPOSITORY='s3:https://<PROVIDER_ENDPOINT>/<BUCKET>/postgres' \
  -e RESTORE_TARGET_HOST=<RECOVERY_POSTGRES_HOST> \
  -e RESTORE_TARGET_DB=safe_exam_restore_db \
  -e RESTORE_TARGET_USER=safe_exam_dev \
  -v /path/to/recovery/restic.pass:/run/secrets/restic_password:ro \
  -v /path/to/recovery/s3_ro.env:/run/secrets/s3_credentials:ro \
  -v /path/to/recovery/restore_dev.pass:/run/secrets/restore_target_password:ro \
  --entrypoint /app/backup/scripts/restore.sh \
  safeexam-backup-runner:restic-0.20.0-pg16.16 latest
```

### Step 3 — Re-Apply Least-Privilege Runtime & Audit Grants

Run [restore-role-grants.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/restore-role-grants.sql) as `safe_exam_dev` to restore exact table/sequence privileges, append-only audit protections (`audit_logs`, `attempt_grade_history`, `video_playback_audits`, `recording_cleanup_audits`), `SECURITY DEFINER` function exclusions, and `_migrations` protections:

```bash
psql -U safe_exam_dev -d safe_exam_restore_db -f infrastructure/backup/sql/restore-role-grants.sql
```

### Step 4 — Mandatory Post-Restore Validation Queries

```sql
-- 1. Confirm 26 public tables (25 app tables + _migrations)
SELECT count(*) AS total_public_tables FROM pg_tables WHERE schemaname = 'public';
-- 2. Confirm Migrations 001-015 intact
SELECT count(*) AS migrations_count FROM _migrations;
SELECT id, name FROM _migrations ORDER BY id;
-- 3. Confirm privacy gate remains fail-closed unless formally ratified
SELECT id, privacy_gate_approved, system_retention_days FROM recording_privacy_policies;
-- 4. Test safe_exam_app least-privilege isolation (must FAIL permission denied on _migrations & audit_logs DELETE)
```

### Step 5 — Backend Cutover & Cryptographic Audit Check

Once validated on the recovery DB (if rebuilding primary production, cut database name/credentials cleanly, deploy `backend` + `frontend` + `redis` + `reverse-proxy`, confirm `/api/v1/health` returns `200`, and run `POST /api/v1/admin/audit-integrity/verify` as Administrator).

---

## 4. Verified Local DR Restore Drill Results (2026-11-30)

Executed end-to-end against isolated disposable `postgres:16.16-alpine` containers (`dr_source_pg` -> `dr_restore_pg`) using `safeexam-backup-runner:restic-0.20.0-pg16.16` (`restic 0.20.0`, `pg_dump` / `pg_restore` `16.16`) and an **ephemeral local S3-compatible integration test harness (`rclone serve s3`, `dr_s3_harness`)**:

> **Scope Caveat:** Because no real institutional S3 bucket or credentials exist yet, this drill validates the pinned Restic encryption/streaming/restore pipeline and SQL role recovery **locally** and does **not** constitute remote off-site S3 provider verification. Repeat Steps 1–4 against the real remote university S3 bucket once provisioned.

| Drill Checkpoint | Measured Outcome |
| :--- | :--- |
| `safe_exam_backup` role constraints | `rolsuper=false`, `rolbypassrls=false`, `rolcreatedb=false`, `rolcreaterole=false`, `is_db_owner=false`; `INSERT users`, `DELETE audit_logs`, `assign_privileged_role` all denied |
| Stream backup (`pg_dump -Fc \| restic backup --stdin`) | `snapshot_id: 9e8188bd...`, `total_bytes_processed: 101287`, `duration_seconds: 6`, `restic check --read-data` passed (`100%`) |
| Invalid credentials & interrupted backup verification | Wrong PostgreSQL password rejected (`exit=12`, `POSTGRES_AUTH_FAILED`); wrong Restic passphrase rejected (`exit=13`, `REPO_UNAVAILABLE`); tight timeout stream interruption exited non-zero (`exit=124`); zero corrupted snapshots promoted (`verified:true` preserved) |
| Cold restore into fresh `dr_restore_pg` (`restore.sh` using separate recovery credential files) | Completed in `4 seconds` (`snapshot_id: 3d54d00b`, `exit_code: 0`) |
| Post-restore integrity (`safe_exam_dr_restore_db`) | `26` tables, `15` migrations (`001`–`015`), `87` indexes, `8` non-internal triggers, synthetic exam/question/audit row intact, `SYSTEM_DEFAULT` `privacy_gate_approved = false` |
| Restored `safe_exam_app` verification | Read succeeded (`current_user: safe_exam_app`); denied on `_migrations` `SELECT`, `audit_logs` `DELETE`, and `recording_privacy_policies` `DELETE` |
