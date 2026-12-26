# SafeExam — Phase 7.2: Remote Backup Activation & Verification Procedure

**Current Remote Backup Status:** `BLOCKED BY MISSING UNIVERSITY INFRASTRUCTURE`  
**Verified Toolchain Baseline:** `safeexam-backup-runner:restic-0.20.0-pg16.16` (`restic 0.20.0` SHA-256 `0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7`, `pg_dump` & `pg_restore` `16.16`, non-root UID `1002`, `read_only`, `cap_drop: [ALL]`)

> **HONEST VERIFICATION NOTICE:** Because no genuine external S3 provider endpoint, bucket, or credentials exist on this workstation, **remote off-site backup activation and remote retrieval are NOT verified yet**. Prior drills (`4s` cold restore, invalid-credential `exit=12`/`exit=13`, interrupted-stream `exit=124`) ran against an isolated local S3-compatible integration harness (`rclone serve s3`) and do **not** satisfy real off-site storage acceptance.

---

## 1. Existing Backup Implementation Retained

All backup components under `infrastructure/backup/` and [Dockerfile.backup](file:///f:/work/Projects/safe%20exam/infrastructure/docker/Dockerfile.backup) remain ready for University IT activation:

- **Least-Privilege DB Role:** [provision-backup-role.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/provision-backup-role.sql) (`safe_exam_backup` — `NOSUPERUSER`, `NOBYPASSRLS`, `NOCREATEDB`, `NOCREATEROLE`, no DB ownership, `SELECT`-only across `25` app tables + `_migrations` + sequences).
- **Encrypted Streaming Pipeline:** [backup.sh](file:///f:/work/Projects/safe%20exam/infrastructure/backup/scripts/backup.sh) + [common.sh](file:///f:/work/Projects/safe%20exam/infrastructure/backup/scripts/common.sh) enforce `s3:https://` transport, preflight `psql` auth verification, `pg_dump -Fc --no-owner --no-acl | restic backup --stdin`, mandatory [verify.sh](file:///f:/work/Projects/safe%20exam/infrastructure/backup/scripts/verify.sh) integrity validation, `verified:true` snapshot tagging, `flock` overlap prevention, execution timeouts, and redacted JSON logging.
- **Cold DR Restore Tooling:** [restore.sh](file:///f:/work/Projects/safe%20exam/infrastructure/backup/scripts/restore.sh) + [recover-roles-template.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/recover-roles-template.sql) + [restore-role-grants.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/restore-role-grants.sql).
- **Environment Isolation:** Separate templates & Compose runners for UAT ([docker-compose.backup.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/backup/docker-compose.backup.uat.yml)) and Production ([docker-compose.backup.prod.yml](file:///f:/work/Projects/safe%20exam/infrastructure/backup/docker-compose.backup.prod.yml)). Never share UAT and Production buckets, IAM keys, or `restic.pass` files. Auto-pruning stays disabled (`AUTO_PRUNE_ENABLED=false`).

---

## 2. Remote UAT S3 Bucket Security Requirements (For University IT)

Before activating UAT backups on the university staging host, University IT must configure a dedicated private UAT bucket/prefix:

1. **Private Access & HTTPS Only:** Block all public ACLs/policies and deny non-HTTPS requests (`aws:SecureTransport == false`).
2. **Dedicated Least-Privilege IAM / Service Account (`safeexam-uat-backup-writer`):**
   - Scope strictly to `<uat-bucket>/postgres/*`.
   - Allow ONLY: `s3:ListBucket` (scoped prefix), `s3:GetObject`, `s3:PutObject` (and optional `s3:DeleteObject` scoped solely to Restic lock cleanup if needed, or deny delete while Object Lock protects versions).
   - **Never** grant `s3:DeleteBucket`, `s3:PutBucketPolicy`, `s3:PutBucketVersioning`, IAM admin permissions, or access to any Production bucket.
3. **Separate Recovery Credential (`safeexam-uat-backup-reader`):** Read-only (`s3:ListBucket`, `s3:GetObject`) stored separately offline for DR verification drills.
4. **Versioning, Object Lock/WORM & Audit Logging:** Enable bucket versioning, server-side encryption (SSE), bucket access audit logs, and Object Lock (where supported and institutionally approved).

---

## 3. Exact 13-Step Real Remote Backup & Restore Verification Procedure

Once University IT installs UAT secrets in `infrastructure/backup/secrets/uat/` (`backup.env`, `s3.env`, `pg_backup.pass`, `restic.pass`, `chmod 600` — archiving an offline break-glass copy of `restic.pass`), execute **all 13 steps** on the university staging host and record timings/IDs:

1. **Inspect or Initialize Remote Repository Safely (Never Overwrite Existing Repo):**
   ```bash
   docker compose -f infrastructure/backup/docker-compose.backup.uat.yml run --rm --entrypoint restic backup cat config \
     || docker compose -f infrastructure/backup/docker-compose.backup.uat.yml run --rm --entrypoint restic backup init
   ```
2. **Confirm Client-Side Repository Encryption Config:**
   ```bash
   docker compose -f infrastructure/backup/docker-compose.backup.uat.yml run --rm --entrypoint restic backup cat config
   ```
   Verify JSON contains `"id"` and valid chunker/cipher metadata (cannot be opened without `restic.pass`).
3. **Execute Real UAT PostgreSQL Streaming Backup (`pg_dump -Fc` -> `restic backup --stdin` -> `verify.sh`):**
   ```bash
   docker compose -f infrastructure/backup/docker-compose.backup.uat.yml run --rm backup
   ```
4. **Confirm Zero Plaintext Host Spills & Redacted Logs:** Inspect stdout JSON (`BACKUP_STARTED` -> `BACKUP_UPLOADED` -> `VERIFY_PASSED` -> `BACKUP_COMPLETED`), record `snapshot_id`, `total_bytes_processed`, and `duration_seconds`, and confirm no temporary `.dump` files exist on host.
5. **Confirm Snapshot & Environment Tags in Remote Provider:**
   ```bash
   docker compose -f infrastructure/backup/docker-compose.backup.uat.yml run --rm \
     --entrypoint restic backup snapshots --tag env:uat --tag db:safe_exam_uat_db --tag verified:true
   ```
6. **Confirm Repository Read-Data Integrity (`100%` Remote Check):**
   ```bash
   RESTIC_CHECK_SUBSET=100% docker compose -f infrastructure/backup/docker-compose.backup.uat.yml run --rm \
     --entrypoint /app/backup/scripts/verify.sh backup
   ```
7. **Prepare Fresh Disposable Restore PostgreSQL Container (Never Touch Active UAT/Dev/Prod DB):**
   ```bash
   docker run -d --name uat_dr_verify_pg --network safe_exam_uat_internal \
     -e POSTGRES_USER=postgres -e POSTGRES_PASSWORD='<TEMP_DISPOSABLE_PG_PW>' -e POSTGRES_DB=postgres \
     postgres:16.16-alpine
   ```
8. **Load Cluster Roles & Create Empty Disposable Target Database (`safe_exam_uat_dr_test`):**
   ```bash
   docker exec -i uat_dr_verify_pg psql -U postgres -d postgres < infrastructure/backup/sql/recover-roles-template.sql
   docker exec -i uat_dr_verify_pg psql -U postgres -d postgres \
     -c "ALTER ROLE safe_exam_dev WITH PASSWORD '<TEMP_DEV_PW>';" \
     -c "ALTER ROLE safe_exam_app WITH PASSWORD '<TEMP_APP_PW>';" \
     -c "ALTER ROLE safe_exam_backup WITH PASSWORD '<TEMP_BKP_PW>';" \
     -c "CREATE DATABASE safe_exam_uat_dr_test OWNER safe_exam_dev;"
   ```
9. **Retrieve & Restore Using Independently Stored Recovery Credentials:**
   Mount break-glass `restic.pass`, read-only recovery `s3_ro.env`, and `restore_dev.pass` into a fresh container:
   ```bash
   docker run --rm --network safe_exam_uat_internal \
     --user 1002:1002 --read-only --cap-drop=ALL --security-opt=no-new-privileges:true \
     --tmpfs /tmp:rw,noexec,nosuid,size=64m,uid=1002,gid=1002 \
     --tmpfs /var/cache/restic:rw,noexec,nosuid,size=256m,uid=1002,gid=1002 \
     -e SAFEEXAM_ENV=uat -e POSTGRES_DB=safe_exam_uat_db \
     -e RESTIC_REPOSITORY='s3:https://<UNIVERSITY_UAT_S3_ENDPOINT>/<UAT_BUCKET>/postgres' \
     -e RESTORE_TARGET_HOST=uat_dr_verify_pg -e RESTORE_TARGET_DB=safe_exam_uat_dr_test \
     -e RESTORE_TARGET_USER=safe_exam_dev \
     -v /secure/recovery/uat/restic.pass:/run/secrets/restic_password:ro \
     -v /secure/recovery/uat/s3_ro.env:/run/secrets/s3_credentials:ro \
     -v /secure/recovery/uat/restore_dev.pass:/run/secrets/restore_target_password:ro \
     --entrypoint /app/backup/scripts/restore.sh \
     safeexam-backup-runner:restic-0.20.0-pg16.16 latest
   ```
   Record download + restore `duration_seconds` from `RESTORE_COMPLETED`.
10. **Re-Apply Least-Privilege Runtime & Audit Grants:**
    ```bash
    docker exec -i uat_dr_verify_pg psql -U safe_exam_dev -d safe_exam_uat_dr_test < infrastructure/backup/sql/restore-role-grants.sql
    ```
11. **Validate Migrations `001`–`015`, Schema Objects, Indexes, Triggers & Synthetic Data:**
    ```bash
    docker exec -i uat_dr_verify_pg psql -U safe_exam_dev -d safe_exam_uat_dr_test \
      -c "SELECT count(*) AS migrations FROM _migrations;" \
      -c "SELECT min(name), max(name) FROM _migrations;" \
      -c "SELECT count(*) AS tables FROM pg_tables WHERE schemaname='public';" \
      -c "SELECT count(*) AS indexes FROM pg_indexes WHERE schemaname='public';" \
      -c "SELECT id, privacy_gate_approved FROM recording_privacy_policies;" \
      -c "SELECT count(*) AS users FROM users;"
    ```
    Expected: `migrations = 15`, `tables = 26`, `SYSTEM_DEFAULT | f`.
12. **Validate Least-Privilege Runtime Role Isolation (`safe_exam_app`):**
    Confirm `safe_exam_app` reads `users` cleanly and receives `permission denied` on `SELECT * FROM _migrations` and `DELETE FROM audit_logs`.
13. **Tear Down Only Disposable Restore Test Container:** `docker rm -f uat_dr_verify_pg`.

---

## 4. Scheduling, Alerting & Evidence Log Template

Install daily UAT schedule ONLY after Steps 1–13 pass:

```bash
sudo cp infrastructure/backup/systemd/safeexam-backup@.service /etc/systemd/system/
sudo cp infrastructure/backup/systemd/safeexam-backup@.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now safeexam-backup@uat.timer
```

Wire University IT monitoring (`systemd` `OnFailure=` unit or metrics scraper reading `/var/lib/safeexam-backup/last-status.json` via volume `safe_exam_uat_backup_state`) to send alerts to the University IT On-Call mailbox/SIEM whenever `verify.sh` exits non-zero or `last-status.json` exceeds `26` hours. Record remote execution metrics below when run:

| Metric | Remote UAT Verification Run *(To Be Recorded)* |
| :--- | :--- |
| **Remote S3 Provider / Endpoint** | `https://________________________________` |
| **Remote Snapshot ID** | `________________________________` |
| **Upload Backup Size / Duration** | `________ bytes` / `____ s` |
| **Remote Restore Duration** | `____ s` |
| **Schema / Migrations (`001`–`015`) / Policy `f` Verified** | `[ ] PASS  [ ] FAIL` |
| **Alert Destination Configured & Tested** | `[ ] YES (Channel: ______________)` |
