# SafeExam — Phase 7.2: University IT Provisioning & Phase 8 UAT Handover

**Prepared For:** Vistula University IT Infrastructure Team, QA Lead, Participating Instructors, and Exam Governance Stakeholders  
**Target Next Milestone:** **Phase 8 — Human University UAT (35 Prepared Scenarios)** under non-camera mode (`ALLOW_PRIVACY_GATE_ACTIVATION=false`, `privacy_gate_approved=false`)

---

## 1. Exact Inputs Required from University IT (Unblocking Checklist)

| # | Missing Resource | Exact Specification Required | Action Once Provided |
| :-: | :--- | :--- | :--- |
| **1** | **Dedicated University Staging VM/Host** | Linux x86_64 host with Docker Engine + Compose v2, isolated from dev and production DBs, SSH restricted to IT admin CIDR, host firewall allowing only `80/tcp` and `443/tcp` (campus/VPN restricted for UAT). | Clone/deploy SafeExam repo build onto `/opt/safeexam` under a dedicated Linux service account (no root Docker socket mount). |
| **2** | **University Staging FQDN DNS** | Dedicated DNS A/AAAA record (e.g., `uat-safeexam.university.example`) resolving to staging VM IP. | Update `CORS_ORIGIN=https://uat-safeexam.university.example` in staging `.env.uat.staging`. |
| **3** | **Trusted TLS Certificate + Auto-Renewal** | Institutional CA-issued or ACME `fullchain.pem` and `privkey.pem` (`chmod 600`) for staging FQDN (plus documented/cron/certbot renewal hook). | Mount certificate directory via `TLS_CERT_DIR` in `.env.uat.staging` and verify green padlock HTTPS from external university browser. |
| **4** | **Remote S3-Compatible UAT Bucket & IAM** | Private HTTPS-only S3 bucket/prefix dedicated strictly to UAT, versioning + Object Lock/audit logs enabled, and restricted backup service IAM credentials (`s3.env`). | Populate `infrastructure/backup/secrets/uat/`, initialize Restic `0.20.0` repo, execute 13-step remote verify + cold DR restore in [PHASE_7_2_REMOTE_BACKUP_VERIFICATION.md](file:///f:/work/Projects/safe%20exam/docs/uat/PHASE_7_2_REMOTE_BACKUP_VERIFICATION.md). |
| **5** | **Key Escrow & Monitoring Destination** | University hardware vault/dual-custody archive for offline `restic.pass` recovery copy; alert webhook/SIEM/email target for backup failure notifications; ratified UAT/Prod RPO & RTO SLAs. | Archive break-glass `restic.pass`, configure monitoring alert check against `verify.sh` / `last-status.json`, and enable daily `safeexam-backup@uat.timer`. |

---

## 2. Exact University Staging Deployment Commands (Execute on Staging VM)

Run strictly inside `/opt/safeexam` on the university staging host:

```bash
# 1. Create unique .env.uat.staging (chmod 600) from .env.uat.staging.example
cp .env.uat.staging.example .env.uat.staging && chmod 600 .env.uat.staging
# Edit .env.uat.staging:
#   - Set UAT_BIND_ADDR=0.0.0.0, UAT_HTTP_PORT=80, UAT_HTTPS_PORT=443
#   - Set CORS_ORIGIN=https://<exact-staging-fqdn>
#   - Set TLS_CERT_DIR=<path-to-ca-issued-certs>
#   - Replace ALL passwords & generate 3 fresh 256-bit base64url keys via:
#     node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
#   - Confirm ALLOW_PRIVACY_GATE_ACTIVATION=false

# 2. Deploy isolated containers using existing docker-compose.uat.yml
docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging up -d --build

# 3. Apply migrations 001-015, align runtime safe_exam_app password, and provision read-only backup role
docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec -T backend \
  node apps/backend/dist/config/migrator.js
docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec -T postgres \
  psql -U safe_exam_dev -d safe_exam_uat_db \
  -c "ALTER ROLE safe_exam_app WITH PASSWORD '<UAT_RUNTIME_PG_PASSWORD>';"
docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec -T postgres \
  psql -U safe_exam_dev -d safe_exam_uat_db \
  -v db_name=safe_exam_uat_db -v backup_password='<UAT_BACKUP_PG_PASSWORD>' \
  -f - < infrastructure/backup/sql/provision-backup-role.sql
docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging restart backend
docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging up -d

# 4. Provision initial synthetic UAT Administrator (zero real PII)
docker compose -f infrastructure/docker/docker-compose.uat.yml --env-file .env.uat.staging exec \
  -e ADMIN_EMAIL=uat-admin1@staging.safeexam.test \
  -e ADMIN_PASSWORD='<STRONG_UAT_ADMIN_PASSWORD>' \
  -e ADMIN_FIRST_NAME='UAT' -e ADMIN_LAST_NAME='Administrator' \
  backend node apps/backend/dist/scripts/provision-admin.js
```

> **Campus NAT / Rate-Limit Reminder:** `loginRateLimiter` restricts logins to `5` requests/min per client IP and `authRateLimiter` restricts `/register` and `/mfa/*` to `10` requests/min per IP. Ensure `TRUSTED_PROXY_IPS` trusts your reverse proxy/campus load balancer subnet and stagger simultaneous registrations from shared lab NAT gateways cleanly.

---

## 3. Verification & UAT Handover Workflow for Phase 8

Once **Sections 1 & 2** plus the **13-step remote backup verification** in [PHASE_7_2_REMOTE_BACKUP_VERIFICATION.md](file:///f:/work/Projects/safe%20exam/docs/uat/PHASE_7_2_REMOTE_BACKUP_VERIFICATION.md) pass:

1. **University IT Gate Check:**
   - Open `https://<exact-staging-fqdn>/` from a standard university laptop off-host -> verify valid trusted CA green padlock, HTTP `80 -> 443` redirect, and `/api/v1/health` HTTP `200` (`"database":"connected"`).
   - Confirm `SELECT id, privacy_gate_approved FROM recording_privacy_policies;` returns `SYSTEM_DEFAULT | f`.
   - Confirm pre-UAT remote encrypted backup succeeded (`snapshot_id` + `verified:true` recorded).
2. **Account & Access Handover to QA Team & Instructors:**
   - Securely distribute staging URL and synthetic-only credentials (`uat-admin1`, `uat-inst1`..`2`, `uat-stu1`..`5` `@staging.safeexam.test`) through University IT's encrypted password sharing tool (never email plaintext passwords or reuse production secrets).
   - Have each tester/instructor immediately complete `/mfa/enroll` and save synthetic recovery codes cleanly as part of `UAT-AUTH-01`..`03`.
3. **Execute Phase 8 Human UAT:**
   - Instructors execute Section B (`UAT-INST-01`..`07`), integrity review (`UAT-INT-04`), and incident resolution (`UAT-TECH-03`..`04`).
   - QA testers execute Sections A, C, D, E, and F (`UAT-AUTH-*`, `UAT-STU-*`, `UAT-INT-*`, `UAT-TECH-*`, `UAT-ADMIN-*`) using synthetic datasets only and confirming **zero browser camera/microphone prompts**.
   - Record all evidence, defect severities, and final sign-offs in [SAFEEXAM_UAT_RESULTS_TEMPLATE.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_RESULTS_TEMPLATE.md) and [SAFEEXAM_UAT_SIGNOFF.md](file:///f:/work/Projects/safe%20exam/docs/uat/SAFEEXAM_UAT_SIGNOFF.md).
