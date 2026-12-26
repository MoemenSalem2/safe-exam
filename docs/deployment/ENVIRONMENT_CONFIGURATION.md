# SafeExam — Environment & Secret Configuration Reference

## 1. Secret Management Rules

- Never commit `.env.production`, `.pem`, or `.key` files to Git (`.gitignore` excludes `.env.*` except `.env.production.example`).
- Generate cryptographic keys on the deployment host at deploy time, never at container build time.
- SafeExam validates all required variables in `apps/backend/src/config/env.ts` at startup and **exits immediately with code 1** if any production secret is missing, non-canonical, shorter than 32 bytes, or matches a development default.

Generate canonical 256-bit `base64url` keys with:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
```

---

## 2. Production Environment Variables (`.env.production`)

| Variable | Required in Prod | Purpose & Validation |
| :--- | :--- | :--- |
| `NODE_ENV` | Yes | Must be `production`. Enables `Secure` refresh cookies (`__Host-refresh_token` / `safe_exam_refresh_prod`), strict secret strength checks, and disables dev defaults. |
| `PORT` | Yes | Internal Express listen port (`4000`). |
| `LOG_LEVEL` | No | `debug`, `info` (default), `warn`, or `error`. |
| `CORS_ORIGIN` | Yes | Comma-separated trusted HTTPS origins (e.g. `https://exam.your-institution.edu`). |
| `TRUSTED_PROXY_IPS` | Yes | Reverse-proxy IP/CIDR list (`172.16.0.0/12,10.0.0.0/8`) for accurate `X-Forwarded-For` audit logging and rate limiting. |
| `POSTGRES_HOST` | Yes | Internal Docker service hostname (`postgres`). |
| `POSTGRES_PORT` | Yes | `5432`. |
| `POSTGRES_DB` | Yes | Target database name (`safe_exam_db`). |
| `POSTGRES_USER` | Yes | Least-privilege runtime role (`safe_exam_app`). |
| `POSTGRES_PASSWORD` | Yes | Strong runtime password. Startup fails if set to `safe_exam_app_runtime_secret` or other dev placeholders. |
| `MIGRATION_POSTGRES_USER` | Yes | Schema-owner role (`safe_exam_dev`) used for migrations and `assign_privileged_role`. |
| `MIGRATION_POSTGRES_PASSWORD` | Yes | Strong schema-owner password. Startup fails if set to `safe_exam_dev_secret_change_me`. |
| `DATABASE_POOL_MIN` / `MAX` | No | Runtime pool sizing (defaults: `2` / `10`; recommended prod: `2` / `20`). |
| `DATABASE_STATEMENT_TIMEOUT_MS` | No | Query timeout safeguard in milliseconds (`10000`). |
| `REDIS_HOST` / `REDIS_PORT` | Yes | `redis` / `6379`. |
| `REDIS_PASSWORD` | Yes | Strong Redis `requirepass` password used by `docker-compose.prod.yml`. |
| `REDIS_URL` | Yes | Authenticated URL: `redis://:<REDIS_PASSWORD>@redis:6379`. |
| `JWT_ACCESS_SECRET` | Yes | Canonical unpadded `base64url`, >= 32 bytes (256 bits). Signs short-lived access JWTs. |
| `JWT_ACCESS_EXPIRY` | No | Default `15m`. |
| `JWT_REFRESH_EXPIRY` | No | Default `7d`. Refresh tokens are stored hashed in PostgreSQL `refresh_tokens` and delivered via `HttpOnly; Secure; SameSite=Strict` cookies. |
| `JWT_ISSUER` / `JWT_AUDIENCE` | No | Defaults: `safe-exam-platform` / `safe-exam-api`. |
| `MEDIA_PLAYBACK_SIGNING_SECRET` | Yes | Dedicated canonical `base64url` (>= 32 bytes) key signing ephemeral playback stream tokens. |
| `MFA_ENCRYPTION_KEY_PRIMARY` | Yes | Canonical `base64url` (>= 32 bytes) AES-256-GCM key encrypting TOTP secrets at rest. |
| `MFA_ENCRYPTION_KEY_RING` | No | Optional comma-separated older keys for zero-downtime key rotation. |
| `STORAGE_VAULT_PATH` | Yes | Persistent recording vault path (`/var/lib/safeexam/storage/vault`). |
| `STORAGE_TEMP_PATH` | Yes | Temporary `.part` staging path (`/var/lib/safeexam/storage/staging`). |
| `TLS_CERT_DIR` | Yes | Host directory containing `fullchain.pem` and `privkey.pem` mounted read-only into `reverse-proxy`. |

---

## 3. Startup Failure Verification

When `NODE_ENV=production` is set with a missing/weak secret or dev DB password, the backend logs a structured Zod validation error (without printing the secret value) and exits with code `1`.
