# SafeExam — Production Deployment Guide

## 1. Architecture Overview

SafeExam deploys as a five-container Docker Compose stack (`infrastructure/docker/docker-compose.prod.yml`) connected over a private internal bridge network (`safe_exam_internal`):

- **`reverse-proxy` (`nginx:1.27-alpine`)**: Only publicly exposed service (`80/tcp`, `443/tcp`). Redirects HTTP to HTTPS, terminates TLS 1.2/1.3, enforces security headers, proxies `/api/` to `backend:4000`, and serves SPA traffic via `frontend:8080`.
- **`frontend` (`Dockerfile.frontend`)**: Multi-stage Node 20 build serving compiled React 18 / Vite static assets on internal port `8080`.
- **`backend` (`Dockerfile.backend`)**: Non-root Node 20 runtime (`safeexam:1001`) running `apps/backend/dist/server.js` on internal port `4000`, plus the autonomous attempt expiration background worker.
- **`postgres` (`postgres:16-alpine`)**: Persistent volume `safe_exam_prod_pg_data`, **no host ports exposed**. Enforces least-privilege separation between `safe_exam_dev` (schema owner/migrations) and `safe_exam_app` (runtime DML).
- **`redis` (`redis:7-alpine`)**: Persistent volume `safe_exam_prod_redis_data` with `--appendonly yes` and `--requirepass`, **no host ports exposed**.

Local development continues to use `infrastructure/docker/docker-compose.yml` (`npm run docker:up`) without affecting production volumes or configuration.

---

## 2. Host Prerequisites

- Linux x86_64 or arm64 server (or institutional VM) with Docker Engine `>= 24.0` and Docker Compose v2 (`docker compose version`).
- At least 4 GB RAM, 2 vCPU, and encrypted-at-rest block storage for PostgreSQL data and `/var/lib/safeexam/storage` (media vault).
- Institutional TLS certificate (`fullchain.pem`) and private key (`privkey.pem`) issued for your chosen examination hostname.

---

## 3. Step-by-Step Deployment Procedure

### 3.1 Clone & Prepare Production Environment

```bash
cp .env.production.example .env.production
chmod 600 .env.production
```

Generate three distinct 256-bit canonical `base64url` secrets on the deployment host and populate `JWT_ACCESS_SECRET`, `MEDIA_PLAYBACK_SIGNING_SECRET`, and `MFA_ENCRYPTION_KEY_PRIMARY` in `.env.production`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

Set strong unique passwords for `POSTGRES_PASSWORD`, `MIGRATION_POSTGRES_PASSWORD`, and `REDIS_PASSWORD`, and set `CORS_ORIGIN` to the exact institutional HTTPS origin (e.g., `https://exam.your-institution.edu`).

### 3.2 Install TLS Certificates

Place your institutional certificate files in `infrastructure/nginx/certs/` (or point `TLS_CERT_DIR` in `.env.production` to the host certificate directory):

```bash
mkdir -p infrastructure/nginx/certs
cp /path/to/fullchain.pem infrastructure/nginx/certs/fullchain.pem
cp /path/to/privkey.pem infrastructure/nginx/certs/privkey.pem
chmod 600 infrastructure/nginx/certs/privkey.pem
```

### 3.3 Build Production Images & Start Data Services

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production build
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production up -d postgres redis
```

Verify both data containers report `healthy`:

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml ps
```

### 3.4 Apply Database Migrations (001–013)

Run the compiled forward-only migration runner inside a one-off `backend` container:

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production run --rm backend node apps/backend/dist/config/migrator.js
```

Expected output:

```text
Applying migration: 001_migration_framework_init.sql...
...
Applying migration: 013_grading_and_results.sql...
Applied 13 migration(s) successfully.
```

Align the `safe_exam_app` runtime role password with `POSTGRES_PASSWORD` from `.env.production` (since migration `008` creates the role with an initial placeholder when absent):

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production run --rm backend \
  node -e "const pg = require('pg'); (async () => { const p = new pg.Pool({ host: process.env.POSTGRES_HOST, port: Number(process.env.POSTGRES_PORT), database: process.env.POSTGRES_DB, user: process.env.MIGRATION_POSTGRES_USER, password: process.env.MIGRATION_POSTGRES_PASSWORD }); const sq = String.fromCharCode(39); const esc = process.env.POSTGRES_PASSWORD.split(sq).join(sq + sq); await p.query('ALTER ROLE safe_exam_app WITH PASSWORD ' + sq + esc + sq); await p.end(); })();"
```

### 3.5 Provision the First Administrator Account

See `docs/deployment/ADMINISTRATOR_HANDOVER.md` for full details:

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production run --rm \
  -e ADMIN_EMAIL="admin@your-institution.edu" \
  -e ADMIN_PASSWORD="REPLACE_WITH_STRONG_PASSPHRASE" \
  -e ADMIN_FIRST_NAME="System" \
  -e ADMIN_LAST_NAME="Administrator" \
  backend node apps/backend/dist/scripts/provision-admin.js
```

### 3.6 Start Application & Reverse Proxy Services

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml --env-file .env.production up -d
```

Verify health from inside the reverse proxy or host:

```bash
curl -k https://127.0.0.1/api/v1/health
```

Expected JSON includes `"status":"ok"` and `"database":"connected"`.

---

## 4. Certificate Renewal & Zero-Downtime Reload

After renewing `fullchain.pem` / `privkey.pem` on the host, reload Nginx without dropping active connections:

```bash
docker compose -f infrastructure/docker/docker-compose.prod.yml exec reverse-proxy nginx -s reload
```
