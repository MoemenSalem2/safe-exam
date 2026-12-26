# SafeExam — Operations, Monitoring & Media Storage Runbook

## 1. Service Health & Availability Checks

| Component | Endpoint / Command | Expected Output |
| :--- | :--- | :--- |
| Reverse Proxy & Backend API | `curl -sS https://<domain>/api/v1/health` | HTTP `200`, `{"status":"ok","services":{"database":"connected"}}` |
| Frontend SPA | `docker compose -f infrastructure/docker/docker-compose.prod.yml exec frontend wget -qO- http://127.0.0.1:8080/healthz` | `ok` |
| PostgreSQL 16 | `docker compose -f infrastructure/docker/docker-compose.prod.yml exec postgres pg_isready -U "$MIGRATION_POSTGRES_USER"` | `accepting connections` |
| Redis 7 | `docker compose -f infrastructure/docker/docker-compose.prod.yml exec redis redis-cli -a "$REDIS_PASSWORD" ping` | `PONG` |

---

## 2. Operational Monitoring & Alerting Targets

Monitor the following signals continuously:
1. **API Error Rates & Latency:** Watch Nginx access/error logs for `5xx` responses and elevated `401`/`403` authentication failure spikes.
2. **PostgreSQL Pool Saturation:** Alert when active connections approach `DATABASE_POOL_MAX` (`20` per backend instance) or `pg_stat_activity` shows queries exceeding `DATABASE_STATEMENT_TIMEOUT_MS` (`10000 ms`).
3. **Autonomous Attempt Expiration Worker:** Inspect backend container logs (`docker compose -f infrastructure/docker/docker-compose.prod.yml logs -f backend`) for `Auto-submit worker started` and any `Error during auto-submit sweep` warnings.
4. **Disk Space & Media Vault Capacity:** Alert when host `/` or `safe_exam_prod_media_vault` (`/var/lib/safeexam/storage`) reaches `>= 80%` utilization.
5. **Audit Integrity Status:** Periodically run `POST /api/v1/admin/audit-integrity/verify` (or inspect `/admin/audit-logs`) to confirm `is_intact: true` and all 8 append-only triggers remain active.

---

## 3. Log Hygiene & Access Restrictions

- **Zero Sensitive Payload Policy:** SafeExam never logs plaintext passwords, JWTs, refresh cookies, TOTP secrets, recovery codes, raw clipboard contents, or media binary payloads.
- **Log Retention & Access:** Restrict host Docker/Nginx log access to infrastructure administrators (`root` / `adm` group). Rotate container logs via Docker `json-file` driver (`max-size: 50m`, `max-file: 10`) and archive/purge per institutional security policy.

---

## 4. Media Storage, Retention & Privacy Gate Operations

### 4.1 Local Encrypted-at-Rest Storage Architecture
- **Paths:** `STORAGE_VAULT_PATH=/var/lib/safeexam/storage/vault` and `STORAGE_TEMP_PATH=/var/lib/safeexam/storage/staging`, backed by persistent Docker volume `safe_exam_prod_media_vault` owned by `safeexam:1001` (`chmod 700`). Host block storage must use LUKS/dm-crypt or cloud KMS volume encryption at rest.
- **Chunk Upload Limits:** Express raw/JSON body limit is `11mb` (`15m` at Nginx), supporting 10-second WebM chunks with SHA-256 checksum verification (`X-Client-Checksum`).
- **Legal Hold & 3-Tier Purge:** Recordings with `legal_hold = true` are protected from deletion (`409 LEGAL_HOLD_ACTIVE`). Once released, 3-tier retention purge removes `.chk`/assembled files and logs an immutable record in `recording_cleanup_audits`.
- **Backup Implications:** Exclude `staging/` (`.part` transient files) from backups if desired, or ensure media vault snapshots align with `recording_cleanup_audits` so deleted recordings are not inadvertently restored past retention expiry.

### 4.2 Privacy Gate Posture (`DISABLED_PENDING_DPO_APPROVAL`)
- `privacy_gate_approved` **must remain `false`** until the University DPO and Academic Senate formally ratify all 5 governance items (GDPR Art. 6 lawful basis, ambient domestic audio ruling, GDPR Art. 35 DPIA sign-off, statutory retention window, third-party household privacy guidance).
- Do not fabricate `lawful_basis_reference` or `dpia_reference` values to unlock recording.

### 4.3 Future S3-Compatible Object Storage Evaluation
- Current local filesystem storage suffices for single-node institutional deployment. Before scaling to multiple horizontally replicated backend containers, replace `fs` staging/assembly in `apps/backend/src/modules/media/media.service.ts` with S3-compatible multipart upload + SSE-KMS encryption and presigned `Range` streaming, keeping the existing PostgreSQL metadata and `video_playback_audits` tables unchanged.
