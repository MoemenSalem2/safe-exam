# SafeExam — Backup Security, Encryption & Retention Policy

## 1. Client-Side Encryption & Key Recovery

- **Verified Binary Pinning:** [Dockerfile.backup](file:///f:/work/Projects/safe%20exam/infrastructure/docker/Dockerfile.backup) pins `postgres:16.16-alpine` (`pg_dump` / `pg_restore` `16.16`) and `restic` `v0.20.0`, verifying the official binary archive against SHA-256 `0ccd9fa7885074a24603b051e01bf9bd8b5e45d6a1791e9d9887e9e9372107f7` at build time.
- **Restore & Chunking Security Hardening (`restic 0.17.3 -> 0.20.0`):** Upgrading to `0.20.0` incorporates restore-target symlink/duplicate-node traversal rejection (`#22180`), elimination of UID/GID `0` ownership fallback under `--ownership-by-name` (`#22178`), content-defined chunking hardening (`#5291`), safe partial hard-link rewrites (`#22085`), and tree-error protection for `restore --delete`.
- **Zero-Trust Remote Storage Model:** Restic encrypts repository chunks, filenames, and metadata client-side (`AES-256-CTR` + `Poly1305` MAC) before bytes leave the SafeExam server. Compromising the remote S3 storage provider alone does **not** expose exam questions, student grades, MFA artifacts, or audit logs.
- **Passphrase Handling:**
  - Read strictly from mounted read-only secret file `RESTIC_PASSWORD_FILE` (`/run/secrets/restic_password`).
  - Never passed on CLI (`--password` / `-p`), never embedded in Docker images, never stored inside PostgreSQL dumps, and never committed to Git.
- **Mandatory Break-Glass Key Escrow:**
  - University IT must print/archive an encrypted offline recovery copy of `restic.pass` (for example in the university hardware HSM vault / sealed IT Director & DPO dual-custody safe) **separate from the SafeExam host and separate from S3 credentials**.
  - **CRITICAL WARNING:** **Loss or corruption of the Restic repository password renders all historical encrypted backups permanently unrecoverable.**

---

## 2. Database Backup Role Security (`safe_exam_backup`)

Provisioned via [provision-backup-role.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/provision-backup-role.sql), `safe_exam_backup` obeys strict least-privilege isolation compared to `safe_exam_dev` (owner/DDL) and `safe_exam_app` (runtime DML):

| Capability | `safe_exam_dev` | `safe_exam_app` | `safe_exam_backup` |
| :--- | :---: | :---: | :---: |
| `SUPERUSER` / `BYPASSRLS` | No / No | No / No | **No / No** (`NOSUPERUSER NOBYPASSRLS`) |
| `CREATEROLE` / `CREATEDB` / DB Owner | Yes | No | **No / No / No** |
| Read `25` App Tables (`SELECT`) | Yes | Yes | **Yes** (verified) |
| Read `_migrations` (`SELECT`) | Yes | **Denied** | **Yes** (required for consistent backup) |
| `INSERT` / `UPDATE` / `DELETE` / `TRUNCATE` | Yes | Operational tables only (Audit tables write-once) | **Denied on ALL tables** (verified) |
| Execute `assign_privileged_role` / `assign_student_role` | Admin role only | `assign_student_role` only | **Denied on BOTH** |

---

## 3. Backup Container Hardening

Defined in [docker-compose.backup.prod.yml](file:///f:/work/Projects/safe%20exam/infrastructure/backup/docker-compose.backup.prod.yml) and [docker-compose.backup.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/backup/docker-compose.backup.uat.yml):

- **Non-Root Execution:** Runs strictly as `1002:1002` (`safeexam_backup`), never `root`.
- **Immutable Root Filesystem:** `read_only: true`, `cap_drop: [ALL]`, `security_opt: [no-new-privileges:true]`, `privileged: false`.
- **No Privilege Escalation Mounts:** Zero `/var/run/docker.sock`, zero repo source mounts, zero `.env` or TLS key mounts, zero exposed ports.
- **Volatile Cache Only:** `/tmp` and `/var/cache/restic` mounted as size-bounded `tmpfs` (`noexec,nosuid,uid=1002,gid=1002`). Secrets mounted strictly `:ro`.

---

## 4. Remote S3-Compatible Storage Controls (Required from University IT)

Client-side Restic permissions do not stop an attacker who possesses delete privileges on the remote S3 bucket. University IT must enforce these remote storage controls **before enabling scheduled backups**:

1. **Private Bucket & Public Access Block:** Block all public ACLs, public bucket policies, and anonymous reads globally on both UAT and Production buckets.
2. **HTTPS-Only Transport:** Enforce bucket policy denying `aws:SecureTransport == false`. SafeExam's [common.sh](file:///f:/work/Projects/safe%20exam/infrastructure/backup/scripts/common.sh) rejects non-`https://` URLs by default.
3. **Provider-Side Encryption & Audit Logging:** Enable bucket default SSE (`SSE-S3` or `SSE-KMS`) as defense-in-depth plus server access / CloudTrail data-event logging into an immutable security log bucket.
4. **Separate Service Identity vs. Admin Identity:**
   - **Daily Backup Writer Identity:** Allowed `s3:ListBucket` + `s3:GetObject` + `s3:PutObject` on its environment bucket prefix only (`safeexam-prod-backups/postgres/*`). **Deny `s3:DeleteBucket`, `s3:PutBucketPolicy`, `s3:PutBucketVersioning`, `s3:BypassGovernanceRetention`, and ideally deny `s3:DeleteObject` / `s3:DeleteObjectVersion`** on production backups while automated pruning is disabled.
   - **Storage / Lifecycle Administrator Identity:** Separate MFA-protected institutional cloud/storage admin account used solely for bucket governance and approved retention lifecycle operations.
5. **Versioning + Object Lock (WORM Ransomware Protection):** Enable S3 Bucket Versioning and Object Lock (`COMPLIANCE` or `GOVERNANCE` mode where supported and approved) with a protective lock period matching University Legal/IT policy so even compromised host credentials cannot overwrite or delete recent snapshots.

---

## 5. Retention Policy Governance (`AUTO_PRUNE_ENABLED=false`)

- **No Unapproved Auto-Deletion:** SafeExam backup scripts intentionally **do not execute `restic forget --prune` automatically**.
- Configuration placeholders (`RETENTION_KEEP_DAILY=14`, `RETENTION_KEEP_WEEKLY=8`, `RETENTION_KEEP_MONTHLY=6` in [.env.offsite-backup.example](file:///f:/work/Projects/safe%20exam/.env.offsite-backup.example)) serve strictly as parameterized targets awaiting written university approval aligned with Vistula University exam appeal statutes and GDPR storage-limitation schedules.
