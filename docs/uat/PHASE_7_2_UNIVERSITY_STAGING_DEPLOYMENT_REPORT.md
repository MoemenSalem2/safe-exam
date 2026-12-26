# SafeExam — Phase 7.2: University Infrastructure Provisioning & Staging Deployment Report

**Date:** 2026-11-30  
**Role:** Senior DevOps Engineer, Infrastructure Security Engineer, Database Reliability Engineer & Technical Release Manager  
**Scope:** Infrastructure availability assessment, security verification, UAT documentation alignment, and readiness handoff for dedicated university staging deployment (`ALLOW_PRIVACY_GATE_ACTIVATION=false`, `privacy_gate_approved=false`). No application features were developed, UI remains frozen, and existing local environments (`safe-exam-infra`, `safeexam-prod-validation`, `safe-exam-uat-staging`) were preserved intact.

---

## 1. Final Phase 7.2 Verdict

**VERDICT: `CONDITIONAL GO FOR HUMAN UAT`**

- **Why Not Full `GO FOR HUMAN UAT` Yet:** SafeExam's software, isolated Compose architecture ([docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml)), security hardening, synthetic 8-account staging rehearsal (`https://localhost:8443`), privacy gate lock, and backup/DR toolchain (`restic 0.20.0`, PostgreSQL `16.16`) are all verified locally. However, **university-hosted staging VM/SSH access, institutional DNS FQDN, a trusted CA-issued TLS certificate, and genuine remote S3-compatible backup storage are unavailable on this host**.
- **Authorized Path Forward:** SafeExam is ready for immediate human UAT **as soon as University IT provisions those missing external resources**, deploys via [PHASE_7_2_UNIVERSITY_IT_HANDOVER.md](file:///f:/work/Projects/safe%20exam/docs/uat/PHASE_7_2_UNIVERSITY_IT_HANDOVER.md), and passes the remote S3 backup/restore gate in [PHASE_7_2_REMOTE_BACKUP_VERIFICATION.md](file:///f:/work/Projects/safe%20exam/docs/uat/PHASE_7_2_REMOTE_BACKUP_VERIFICATION.md). SafeExam must **not** be marked production-ready until Phase 8 human UAT, remote DR restore verification, independent penetration testing, and institutional governance approvals are complete.

---

## 2. Infrastructure Availability Assessment Matrix

Direct non-secret inspection of host configuration, Docker contexts, SSH settings, certificate issuers, environment variables, and backup paths produced the following verified classification:

| Prerequisite | Status | Observed Evidence on Host / Repository |
| :--- | :--- | :--- |
| **University staging server or VM** | `REQUIRES UNIVERSITY IT` *(Also `MISSING` locally)* | `docker context ls` shows only local Docker Desktop (`desktop-linux`). No remote university VM configured. |
| **Authorized SSH access** | `REQUIRES UNIVERSITY IT` *(Also `MISSING` locally)* | `ssh` CLI absent in PATH; `~/.ssh/config` absent; `known_hosts` contains only `github.com` and `192.168.0.1`. |
| **University staging DNS name** | `REQUIRES UNIVERSITY IT` *(Also `MISSING` locally)* | Only local loopback `CORS_ORIGIN=https://localhost:8443` configured in `.env.uat.staging`. No university FQDN assigned. |
| **Trusted TLS certificate & private key** | `REQUIRES UNIVERSITY IT` *(Also `MISSING` for CA certs)* | Both local `infrastructure/nginx/uat-certs/fullchain.pem` (`issuer=CN=localhost, O=SafeExam-UAT-Staging`) and `infrastructure/nginx/certs/fullchain.pem` (`issuer=CN=localhost, O=SafeExam-Local-Rehearsal`) are self-signed localhost rehearsal certs, not institutional CA/ACME certs. |
| **S3-compatible storage endpoint** | `REQUIRES UNIVERSITY IT` *(Also `MISSING` locally)* | Zero `AWS_*` / `S3_*` / `B2_*` / `R2_*` / `RESTIC_*` variables present in environment; only template [.env.offsite-backup.example](file:///f:/work/Projects/safe%20exam/.env.offsite-backup.example) exists. |
| **Remote bucket name** | `REQUIRES UNIVERSITY IT` *(Also `MISSING` locally)* | No remote UAT or production bucket provisioned or reachable. |
| **Dedicated storage credentials** | `REQUIRES UNIVERSITY IT` *(Also `MISSING` locally)* | `infrastructure/backup/secrets/` does not exist (`False`); `~/.aws` absent; no cloud CLIs (`aws`, `az`, `gcloud`) present. |
| **Restic repository password** | `REQUIRES UNIVERSITY IT` *(Process `AVAILABLE AND VERIFIED`)* | Generation procedure (`crypto.randomBytes(48).toString('base64url')`) and read-only secret-mount pipeline verified; permanent university escrow copy pending host deployment. |
| **Secure secret-management facility** | `REQUIRES UNIVERSITY IT` | No Vault/cloud KMS client configured locally; container read-only file-mount scaffolding (`chmod 600` secret mounts) is verified. |
| **Approved off-host backup destination & retention SLA** | `REQUIRES INSTITUTIONAL APPROVAL` | Destination selection, WORM lock window, RPO/RTO SLA, and pruning rules require University IT & Governance sign-off (`AUTO_PRUNE_ENABLED=false`). |
| **Isolated local UAT Compose stack (`safe-exam-uat-staging`)** | `AVAILABLE AND VERIFIED` | Dedicated [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml) running 5 healthy containers on `127.0.0.1:8088` / `8443`, separated from `safe-exam-infra` and `safeexam-prod-validation`. |
| **Backup & restore toolchain (`restic 0.20.0`, `pg 16.16`)** | `AVAILABLE AND VERIFIED` | [Dockerfile.backup](file:///f:/work/Projects/safe%20exam/infrastructure/docker/Dockerfile.backup), least-privilege SQL ([provision-backup-role.sql](file:///f:/work/Projects/safe%20exam/infrastructure/backup/sql/provision-backup-role.sql)), and DR scripts tested locally against ephemeral S3 harness. |
| **Non-camera UAT package (5 docs, 35 scenarios)** | `AVAILABLE AND VERIFIED` | Aligned under `docs/uat/` (`SAFEEXAM_UAT_*`); all 35 scenarios remain unmarked awaiting Phase 8 human UAT. |

---

## 3. Verified Security & Isolation Posture (Live Environments)

Checked live containers and endpoints without disrupting any running stack (`safe-exam-infra`, `safeexam-prod-validation`, `safe-exam-uat-staging`):

| Security Control | Verification Command / Method | Observed Result |
| :--- | :--- | :--- |
| **No default DB passwords in staging/prod** | Inspected resolved `env` in `safe_exam_uat_backend` & `safe_exam_prod_backend` | `isDefaultRuntimePw: false`, `isDefaultMigPw: false` |
| **No public PostgreSQL or Redis ports** | `docker inspect` port bindings across `safe_exam_uat_*` & `safe_exam_prod_*` | PostgreSQL `5432/tcp: null` and Redis `6379/tcp: null` (internal bridge only); Redis returns `NOAUTH Authentication required` when `REDISCLI_AUTH` is unset |
| **No Docker socket exposure & non-root execution** | `docker inspect` binds & `id` in `safe_exam_uat_backend` + backup runner image | Zero `/var/run/docker.sock` mounts; backend runs as `uid=1001(safeexam)`, backup runner runs as `uid=1002(safeexam_backup)` with `read_only: true`, `cap_drop: [ALL]` |
| **Privacy gate locked & zero camera capture** | `ALLOW_PRIVACY_GATE_ACTIVATION` & `recording_privacy_policies` queries | `ALLOW_PRIVACY_GATE_ACTIVATION='false'`; both `safe_exam_prod_postgres` (`safe_exam_db`) and `safe_exam_uat_postgres` (`safe_exam_uat_db`) confirm `SYSTEM_DEFAULT=false` (`0` `getUserMedia` calls verified) |
| **HTTPS & security headers** | `curl.exe -sk -I https://127.0.0.1:8443/` | Present: `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, `Content-Security-Policy` |
| **No committed secrets or TLS private keys** | `git status --short -uall` on secret & cert paths | `.env.uat.staging`, `.env.production`, `infrastructure/backup/secrets/`, `infrastructure/nginx/uat-certs/`, and `infrastructure/nginx/certs/` are excluded via [.gitignore](file:///f:/work/Projects/safe%20exam/.gitignore) |
| **Database & account readiness in `safe_exam_uat_db`** | `psql` check on `safe_exam_uat_postgres` | `mig=15`, `tbl=26`, `pol=false`, `usr=8` (`1` Admin, `2` Instructors, `5` synthetic `@staging.safeexam.test` students, zero real PII) |

---

## 4. UAT Document Review & Synchronization

Reviewed all five files under `docs/uat/`:

- [SAFEEXAM_UAT_PLAN.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_PLAN.md): Updated staging architecture table to reference [docker-compose.uat.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.uat.yml), `.env.uat.staging`, `safe_exam_uat_db`, `safe_exam_backup` + Restic `0.20.0` / PostgreSQL `16.16` pre-UAT baseline backup, and all 5 synthetic student aliases (`UAT-STU-1`..`5`).
- [SAFEEXAM_UAT_DEPLOYMENT_CHECKLIST.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_DEPLOYMENT_CHECKLIST.md): Fixed minor `.env.production` -> `.env.uat.staging` typo in Step 1.3 and aligned Step 4.3 with `uat-stu1`..`uat-stu5@staging.safeexam.test`.
- [SAFEEXAM_UAT_TEST_CASES.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_TEST_CASES.md), [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md), and [SAFEEXAM_UAT_SIGNOFF.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_SIGNOFF.md): Verified clean and left all **35 scenarios unmarked** for Phase 8 human execution.

---

## 5. Final Phase 7.2 Workstream Classification Matrix

| Workstream Item | Phase 7.2 Classification | Notes & Blocking Dependency |
| :--- | :--- | :--- |
| **Application codebase & test baseline** | `COMPLETED AND VERIFIED` | Monorepo build, lint, typecheck, `485/485` tests, `0` `npm audit` vulnerabilities. |
| **Local isolated UAT Compose & security verification** | `COMPLETED AND VERIFIED` | `safe-exam-uat-staging` healthy; `15` migrations, `26` tables, `8` synthetic users, non-root, private DB/Redis, privacy lock `false`. |
| **Backup toolchain (`restic 0.20.0` + `pg 16.16`) & local S3 DR drill** | `COMPLETED AND VERIFIED` *(Local Harness)* | Verified encrypted stream dump, invalid-credential/timeout fail-closed checks, and `4s` cold restore on disposable Postgres + ephemeral `rclone serve s3`. |
| **UAT operational documentation & access procedure** | `COMPLETED AND VERIFIED` | All Phase 7 + Phase 7.2 handover and deployment docs synchronized cleanly. |
| **University staging VM / SSH / firewall** | `BLOCKED BY MISSING UNIVERSITY INFRASTRUCTURE` | Requires University IT to provision isolated staging VM & restricted SSH/firewall access. |
| **University staging DNS & CA-trusted TLS + renewal** | `BLOCKED BY MISSING UNIVERSITY INFRASTRUCTURE` | Requires University IT FQDN (e.g., `uat-safeexam.university.example`) & CA-issued/ACME TLS cert. |
| **Genuine remote S3 storage, scheduling & remote restore** | `BLOCKED BY MISSING UNIVERSITY INFRASTRUCTURE` | Requires University IT remote UAT S3 bucket, HTTPS endpoint, restricted IAM keys, and live remote restore execution (`restic 0.20.0`). |
| **Monitoring / alerting destination activation** | `DEPLOYED BUT NOT FULLY VERIFIED` | JSON status metrics (`last-status.json`) and `verify.sh` failure exits exist; university alert receiver (email/SIEM/Zabbix/Prometheus) awaits host setup. |
| **Backup retention SLA & Object Lock policy ratification** | `BLOCKED BY INSTITUTIONAL APPROVAL` | `AUTO_PRUNE_ENABLED=false` stays locked until University Governance approves retention/WORM windows. |
| **Phase 8 Human University UAT (35 Scenarios)** | `NOT STARTED` *(Ready once staging VM + remote backup activated)* | All scenarios prepared cleanly; zero human UAT scenarios marked passed prematurely. |
| **Campus-wide production cutover & camera privacy gate** | `BLOCKED BY INSTITUTIONAL APPROVAL` | Out of UAT scope; requires Phase 8 sign-off, penetration test, DPO/Legal Article 6/35 sign-off, and Academic Senate ratification. |
