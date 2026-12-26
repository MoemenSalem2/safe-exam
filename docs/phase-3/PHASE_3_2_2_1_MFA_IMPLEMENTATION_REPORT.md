# Phase 3.2.2.1 / Phase 3.2.2.1.1 / Phase 3.2.2.1.2 — Complete Backend MFA Implementation & Final Security Acceptance Report

**Project:** SafeExam — Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.2.2.1, 3.2.2.1.1 & 3.2.2.1.2  
**Status:** COMPLETE & FORMALLY ACCEPTED  
**Author:** Backend Architecture & Security Engineering Team  
**Date:** November 18, 2026  
**Git Baseline Commit:** `a98daea25f2386210927da665dc9fd8b2c4bacc3` (`phase-3.1-database-complete`)  
**Working Tree State:** Dirty (Working Tree Preserved, Zero Phase 3.2 Commits or Tags)

---

## 1. Executive Summary

Phase 3.2.2.1 delivers the complete, production-oriented TOTP Multi-Factor Authentication (MFA) backend system for the SafeExam examination platform, augmented and certified by Phase 3.2.2.1.1 security corrections. Building upon the verified, forward-only PostgreSQL foundation established by Migration 011 in Phase 3.2.2.0.5, this implementation integrates multi-layered cryptographic operations, RFC 6238 time-step verification with deterministic drift resolution, AES-256-GCM envelope encryption at rest with account-bound authenticated data (AAD), Crockford Base32 80-bit recovery codes with single-code Argon2id hashing, distributed atomic Redis 7 rate limiting with a strict fail-closed outage policy, and complete session and challenge lifecycle governance.

In accordance with Phase 3.2.2.1.1 findings, four critical security hardening controls were formally verified and accepted:
1. **MFA Disable Step-Up Authentication:** Enforced mandatory dual-credential verification (`password` + valid `totp_code`), atomic user-row locking (`FOR UPDATE`), step replay rejection, challenge consumption, refresh session revocation, and `token_version` invalidation.
2. **Recovery-Code Regeneration Step-Up Authentication:** Enforced dual-credential verification (`password` + valid `totp_code`), user-row serialization, TOTP step advance (`last_totp_step`), atomic revocation of old codes, and strict rejection of recovery codes as TOTP credentials.
3. **Recovery-Code Enrollment Timing:** Certified that enrollment initiation leaks zero recovery codes, failed confirmations leave zero active MFA state or orphan recovery codes, exactly eight codes are generated only upon confirmation, plaintext codes are never persisted, and codes cannot be re-queried.
4. **MFA Encryption AAD Consistency:** Certified strict adherence to `safeexam:mfa:v1:<user_id>:<purpose>` (`pending` vs `active`), fresh nonces per encryption, and complete cross-purpose / cross-user decryption rejection.
5. **Runtime Audit Principal Verification:** Confirmed that normal application runtime execution operates strictly as least-privilege principal `safe_exam_app` with direct `INSERT` and `SELECT` grants on `audit_logs`, with immutability triggers enforcing zero `UPDATE`/`DELETE`. The migration owner `safe_exam_dev` is strictly isolated to DDL migrations and test harness management.

All tasks have been accomplished without frontend scaffolding, without database schema modifications (Migration 011 remains frozen), without development database reset, and with zero Git commits or tags. All 13 test suites across the monorepo pass 100% (218 of 218 tests passing, with 60 comprehensive MFA tests), and full quality gates (`lint`, `typecheck`, `format:check`, `build`) have executed cleanly with zero errors.

---

## 2. Architecture Overview & Threat Model Reconciliation

The MFA subsystem operates as an integrated authentication layer positioned between the primary password verification gate and session token issuance.

```
+--------------------------------------------------------------------------------------------------+
|                                    SafeExam MFA Architecture                                     |
+--------------------------------------------------------------------------------------------------+
|                                                                                                  |
|   1. PASSWORD VERIFICATION (POST /api/v1/auth/login)                                             |
|      Client Payload: { email, password }                                                         |
|         │                                                                                        |
|         ├── [Account Inactive / Invalid Hash] ──> Generic 401 INVALID_CREDENTIALS (Timing-Safe) |
|         ├── [Invalid Password]               ──> Generic 401 INVALID_CREDENTIALS                |
|         └── [Valid Password]                                                                     |
|               │                                                                                  |
|               ├── [user.mfa_enabled == FALSE]                                                    |
|               │     └── Issue Access Token (15m) + Rotated Refresh Token (7d HTTP-only Cookie)    |
|               │                                                                                  |
|               └── [user.mfa_enabled == TRUE]                                                     |
|                     ├── Rate Limit: checkMfaChallengeCreationRateLimit (IP: 15/15m, User: 5/15m) |
|                     ├── Generate Opaque Token (mfa_ch_<base64url>) & SHA-256 Hash                |
|                     ├── Insert mfa_login_challenges (max_attempts: 5, expires_at: NOW() + 5m)   |
|                     ├── Persist Immutable Audit Log: MFA_LOGIN_CHALLENGE_CREATED                 |
|                     └── Return HTTP 200: { mfa_required: true, challenge_token, expires_at }     |
|                         (Zero tokens issued, Zero cookies set, Cache-Control: no-store)          |
|                                                                                                  |
|   2. MFA COMPLETION GATES (Public Endpoints, Cache-Control: no-store)                            |
|         │                                                                                        |
|         ├── TOTP Path: POST /api/v1/auth/mfa/verify { challenge_token, totp_code }               |
|         │     ├── Rate Limit: checkMfaVerificationRateLimit (IP: 20/15m)                         |
|         │     ├── SELECT ... FOR UPDATE OF challenges, users (Row Lock)                          |
|         │     ├── Enforce: not consumed, not expired, attempts < max_attempts, token_version     |
|         │     ├── Decrypt mfa_secret (AES-256-GCM, AAD: safeexam:mfa:v1:<userId>:active)         |
|         │     ├── Verify TOTP: candidates S+1, S, S-1 (strictly > last_totp_step)                |
|         │     │     ├── [Failure] Increment attempts (lock at 5 -> 429), Write Audit Log, Commit |
|         │     │     └── [Success] Consume challenge, UPDATE last_totp_step, Write Audit Log,     |
|         │     │                   Issue Access Token + Set Refresh Cookie                        |
|         │                                                                                        |
|         └── Recovery Code Path: POST /api/v1/auth/mfa/recover { challenge_token, recovery_code } |
|               ├── Rate Limit: checkMfaVerificationRateLimit (IP: 20/15m)                         |
|               ├── Normalize Crockford Base32: XXXX-XXXX-XXXX-XXXX -> selector + 12-char suffix   |
|               ├── SELECT ... FOR UPDATE OF challenges, users (Row Lock)                          |
|               ├── SELECT ... FOR UPDATE FROM mfa_recovery_codes (indexed by selector + userId)   |
|               ├── Verify Argon2id hash on 12-char secret suffix (1 hash verification only)       |
|               │     ├── [Failure] Increment challenge attempts, Write Audit Log, Commit          |
|               │     └── [Success] Consume recovery code (is_used = TRUE), Consume challenge,      |
|               │                   Write Audit Log, Issue Access Token + Set Refresh Cookie       |
|                                                                                                  |
|   3. AUTHENTICATED MANAGEMENT (Protected by JWT Authenticate + CSRF Origin Validation)           |
|         ├── GET  /api/v1/auth/mfa/status              --> Inspect status (Zero secrets leaked)   |
|         ├── POST /api/v1/auth/mfa/enroll              --> Password verified -> Pending secret    |
|         ├── POST /api/v1/auth/mfa/confirm             --> Verify pending TOTP -> Activate MFA,   |
|         │                                                 Generate 8 recovery codes, Revoke old  |
|         ├── POST /api/v1/auth/mfa/disable             --> Password + Current TOTP -> Clear MFA   |
|         ├── POST /api/v1/auth/mfa/replace             --> Step-up verified -> New pending secret |
|         └── POST /api/v1/auth/mfa/recovery/regenerate --> Password + TOTP -> 8 new recovery codes|
+--------------------------------------------------------------------------------------------------+
```

### Threat Model Reconciliation

| Threat Vector | Mitigation Strategy | Implemented Mechanism |
| :--- | :--- | :--- |
| **Credential Stuffing & Enumeration** | Timing-safe authentication without MFA status leakage | `AuthService.login` verifies password via Argon2id first; unknown users trigger static dummy hash verification. No MFA status is leaked on password failure. |
| **TOTP Clock Drift Replay** | Candidate evaluation ordering vulnerability | Candidate steps are evaluated in strict descending order ($S+1, S, S-1$). The first matching step is guaranteed to be the highest valid step. Replay of $\le \text{last\_totp\_step}$ is strictly rejected. |
| **Challenge Token Forgery / Replay** | Cryptographically unguessable tokens with atomic state tracking | 32-byte CSPRNG token (`mfa_ch_<base64url>`), hashed via SHA-256 before DB insertion. PostgreSQL row locking (`FOR UPDATE`) enforces atomic consumption and attempt increments. |
| **Recovery Code DoS (Argon2id)** | Exhausting CPU by triggering 8 Argon2id hashes per login attempt | 4-character public Crockford selector targets exactly 1 indexed database row; only the 12-character secret suffix undergoes Argon2id verification. Verification cost is $O(1)$. |
| **Secret Compromise at Rest** | Database compromise exposing OTP seeds | AES-256-GCM envelope encryption (`v1:k1:<iv>:<tag>:<ciphertext>`) with account-bound, purpose-separated AAD (`safeexam:mfa:v1:<userId>:<purpose>`). Compromised ciphertext cannot be decrypted under another account or purpose. |
| **Distributed Brute-Force Attacks** | Coordinated multi-IP credential brute-force | Dual-layer rate limiting: Express rate limiter (10/min) + Atomic Redis 7 Lua limiter (15 challenges/15m per IP; 5 challenges/15m per account; 20 verifications/15m per IP). |
| **Redis Outage Rate Bypass** | Bypassing rate limits during cache outages | Strict fail-closed policy: when Redis is unreachable, MFA operations immediately throw HTTP 503 (`RATE_LIMITER_UNAVAILABLE`). No permissive in-memory fallback. Non-MFA logins remain operational. |

---

## 3. Cryptographic Implementation Details

All cryptographic algorithms are implemented in [apps/backend/src/config/mfaCrypto.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/mfaCrypto.ts).

### 3.1 TOTP Secret Generation (RFC 6238 / RFC 4648)
- **Entropy:** 160 bits (20 bytes) generated via `crypto.randomBytes(20)`.
- **Encoding:** Canonical RFC 4648 Base32 alphabet (`A-Z`, `2-7`) without padding, yielding 32 characters.
- **URI Provisioning:** `otpauth://totp/SafeExam:<email>?secret=<secret>&issuer=SafeExam&period=30&digits=6`.
- **QR Code:** Generated via `qrcode` with Error Correction Level `M`, returning an inline PNG Base64 Data URL (`data:image/png;base64,...`).

### 3.2 TOTP Candidate Step Resolution & Drift Protection
- **Time Step Size:** 30 seconds ($T = \lfloor \text{epochSeconds} / 30 \rfloor$).
- **Drift Window:** $\pm 1$ step ($[-30\text{s}, +30\text{s}]$).
- **Candidate Evaluation Order:** Strictly descending: $[S+1, S, S-1]$.
- **Monotonicity Condition:** Candidate step must satisfy $S_{\text{candidate}} > S_{\text{lastAcceptedStep}}$.
- **HMAC Calculation:** SHA-1 HMAC over 8-byte big-endian time-step counter buffer, truncated via dynamic offset binary truncation per RFC 4226.
- **Comparison:** Timing-safe string comparison via `crypto.timingSafeEqual`.

### 3.3 AES-256-GCM Envelope Encryption at Rest
- **Key Derivation:** Primary encryption key read from `MFA_ENCRYPTION_KEY_PRIMARY` (32 bytes Base64URL encoded).
- **Key Ring Support:** Additional historical keys read from `MFA_ENCRYPTION_KEY_RING` (`id1:key1,id2:key2`) for transparent zero-downtime rotation.
- **Envelope Format:** `v1:<keyId>:<iv_base64url>:<tag_base64url>:<ciphertext_base64url>`.
- **IV / Nonce:** 96 bits (12 bytes) fresh CSPRNG bytes per encryption event via `crypto.randomBytes(12)`.
- **Authentication Tag:** 128 bits (16 bytes) GCM auth tag.
- **Authenticated Additional Data (AAD):** `safeexam:mfa:v1:<userId>:<purpose>` where `purpose` is `'pending'` during setup and `'active'` after confirmation.

### 3.4 Crockford Base32 Recovery Codes (80-bit Entropy)
- **Alphabet:** `0123456789ABCDEFGHJKMNPQRSTVWXYZ` (32 characters; letters `I`, `L`, `O`, `U` are excluded to eliminate visual ambiguity).
- **Entropy Generation:** 80 bits (10 bytes) via `crypto.randomBytes(10)`.
- **Encoding:** Exactly 16 Crockford Base32 characters formatted as `XXXX-XXXX-XXXX-XXXX`.
- **Public Selector:** Characters 1–4 (20 bits entropy), stored in plaintext in `mfa_recovery_codes.code_selector` with unique index `(user_id, code_selector)`.
- **Secret Suffix:** Characters 5–16 (60 bits entropy), hashed using Argon2id ($m=65536\text{ KB}$, $t=3$, $p=1$) and stored in `code_hash`.
- **Input Normalization:** Strips hyphens and whitespace, converts lowercase to uppercase, and rejects any non-Crockford characters.

### 3.5 Opaque Challenge Tokens
- **Format:** `mfa_ch_<base64url>` generated from 32 cryptographically secure random bytes (256 bits entropy).
- **Storage Hash:** SHA-256 digest (`crypto.createHash('sha256').update(token).digest('hex')`) stored in `mfa_login_challenges.challenge_hash`.

---

## 4. Database Integration & Transaction Lifecycle

All MFA database interactions operate against the verified PostgreSQL schema established in Migration 011:

### 4.1 Schema Assets Leveraged
- **Table `public.mfa_login_challenges`:** Stores opaque challenge records with foreign keys to `users(id)`, `attempts SMALLINT NOT NULL DEFAULT 0`, `max_attempts SMALLINT NOT NULL DEFAULT 5`, `is_consumed BOOLEAN NOT NULL DEFAULT FALSE`, and `expires_at TIMESTAMPTZ`.
- **Table `public.mfa_recovery_codes`:** Stores single-use recovery code hashes bound to `batch_id UUID`, `code_selector VARCHAR(4)`, `code_hash VARCHAR(255)`, and `is_used BOOLEAN`.
- **Columns on `public.users`:** `mfa_enabled BOOLEAN`, `mfa_secret TEXT`, `mfa_pending_secret TEXT`, `mfa_pending_expires_at TIMESTAMPTZ`, `last_totp_step BIGINT`, and `token_version BIGINT`.
- **Check Constraint `chk_users_mfa_consistency`:** Enforces `(mfa_enabled = FALSE AND mfa_secret IS NULL) OR (mfa_enabled = TRUE AND mfa_secret IS NOT NULL)`.
- **Check Constraint `chk_mfa_recovery_code_selector`:** Enforces `code_selector ~ '^[0-9A-HJKMNP-TV-Z]{4}$'`.

### 4.2 Concurrency & Row Locking
All sensitive verification and modification routines (`confirmEnrollment`, `verifyLoginChallenge`, `recoverLoginChallenge`, `disableMfa`, `initiateReplacement`, `regenerateRecoveryCodes`) execute within explicit transactions (`BEGIN ... COMMIT / ROLLBACK`) and employ pessimistic row-level locking:
```sql
SELECT ... FROM mfa_login_challenges c
JOIN users u ON u.id = c.user_id
WHERE c.challenge_hash = $1
FOR UPDATE OF c, u;
```
This prevents concurrent double-consumption of challenges, race conditions during TOTP step recording, and concurrent recovery code redemptions.

### 4.3 Atomic Failure Counting (No Rollback on Failed Attempts)
When a verification fails (wrong TOTP or incorrect recovery code), the attempt counter is incremented and committed immediately to the database:
```sql
UPDATE mfa_login_challenges
SET attempts = $1,
    is_consumed = CASE WHEN $2 = TRUE THEN TRUE ELSE is_consumed END,
    consumed_at = CASE WHEN $2 = TRUE THEN NOW() ELSE consumed_at END
WHERE id = $3;
```
This guarantees that failed attempts are irrevocably persisted even if the client terminates the connection, enforcing strict lockout at 5 attempts (`MFA_CHALLENGE_EXHAUSTED`).

---

## 5. Redis Distributed Rate Limiting & Fail-Closed Behavior

Rate limiting is governed by [apps/backend/src/config/redis.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/redis.ts).

### 5.1 Atomic Lua Rate Limiter Script
Fixed-window rate limiting is executed atomically inside Redis using a compiled Lua script:
```lua
local key = KEYS[1]
local limit = tonumber(ARGV[1])
local window = tonumber(ARGV[2])

local current = redis.call('INCR', key)
if current == 1 then
    redis.call('EXPIRE', key, window)
end

local ttl = redis.call('TTL', key)
if ttl == -1 then
    redis.call('EXPIRE', key, window)
    ttl = window
end

if current > limit then
    return { 0, current, ttl }
else
    return { 1, current, ttl }
end
```

### 5.2 Threshold Configurations
1. **MFA Challenge Creation:**
   - IP Key: `mfa:rate:ip:challenge:<ipHash>` — Limit: 15 requests per 15 minutes (900s).
   - Account Key: `mfa:rate:account:challenge:<userId>` — Limit: 5 requests per 15 minutes (900s).
2. **MFA Challenge Verification:**
   - IP Key: `mfa:rate:ip:verify:<ipHash>` — Limit: 20 attempts per 15 minutes (900s).

### 5.3 Privacy Preservation (IP Hashing)
Raw client IP addresses are never stored as plaintext Redis keys. Keys use a 16-character SHA-256 truncation (`crypto.createHash('sha256').update(ip).digest('hex').substring(0, 16)`).

### 5.4 Fail-Closed Outage Policy
- **Connection Configuration:** `enableOfflineQueue: false` (fail-fast) with `lazyConnect: true`.
- **Outage Handling:** When Redis is disconnected, unreachable, or in an error state, `executeMfaRateLimit` catches the fault and immediately raises HTTP 503 (`RATE_LIMITER_UNAVAILABLE`).
- **No In-Memory Bypass:** Under no circumstances are rate limits bypassed or relaxed during a Redis failure.
- **Service Isolation:** Password verification for non-MFA accounts does not invoke MFA rate limiters, allowing unaffected users to authenticate normally during cache interruptions.

---

## 6. API Specifications & Endpoints

All MFA endpoints are mounted under `/api/v1/auth` in [apps/backend/src/modules/auth/auth.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/auth/auth.routes.ts) and handled by [apps/backend/src/modules/auth/mfa.controller.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/auth/mfa.controller.ts).

All responses emit `Cache-Control: no-store` to prevent intermediary caching of sensitive challenge or enrollment metadata.

| Method | Path | Auth Required | CSRF Origin Check | Description |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/v1/auth/login` | None (Public) | No | Authenticates password. Returns session tokens for standard accounts, or challenge token if MFA enabled. |
| `GET` | `/api/v1/auth/mfa/status` | Bearer JWT | No | Returns MFA status, pending enrollment state, and count of unused recovery codes. |
| `POST` | `/api/v1/auth/mfa/enroll` | Bearer JWT | Yes | Verifies current password; generates 20-byte pending secret, provisioning URI, and QR data URL. |
| `POST` | `/api/v1/auth/mfa/confirm` | Bearer JWT | Yes | Verifies TOTP from pending secret; activates MFA, generates 8 recovery codes, revokes old refresh tokens. |
| `POST` | `/api/v1/auth/mfa/verify` | None (Public) | No | Completes login challenge using 6-digit TOTP code; issues access token and sets refresh cookie. |
| `POST` | `/api/v1/auth/mfa/recover` | None (Public) | No | Completes login challenge using 16-char Crockford recovery code; consumes code, issues tokens. |
| `POST` | `/api/v1/auth/mfa/disable` | Bearer JWT | Yes | Requires password + current TOTP; disables MFA, deletes all recovery codes, invalidates all sessions. |
| `POST` | `/api/v1/auth/mfa/replace` | Bearer JWT | Yes | Requires password + (current TOTP or recovery code); generates new pending secret while keeping old active. |
| `POST` | `/api/v1/auth/mfa/recovery/regenerate` | Bearer JWT | Yes | Requires password + current TOTP; revokes existing recovery codes, generates 8 new recovery codes. |

---

## 7. Enrollment Flow Implementation Evidence

```
Client                         Server                         Database
  │                              │                               │
  ├─ 1. POST /auth/mfa/enroll ──>│                               │
  │     { password: "..." }      ├─ Verify password (Argon2id)   │
  │                              ├─ Generate 20-byte TOTP seed   │
  │                              ├─ AES-GCM Encrypt (pending AAD)│
  │                              ├─ UPDATE users (pending seed) ─┼──> (mfa_pending_secret set)
  │                              ├─ Generate QR code Data URL    │
  │<── 2. HTTP 200 ──────────────┤                               │
  │     { provisioning_uri,      │                               │
  │       qr_data_url,           │                               │
  │       expires_at }           │                               │
  │                              │                               │
  │  (User scans QR code)        │                               │
  │                              │                               │
  ├─ 3. POST /auth/mfa/confirm ─>│                               │
  │     { totp_code: "123456" }  ├─ SELECT ... FOR UPDATE ───────┼──> (Row locked)
  │                              ├─ Decrypt pending secret       │
  │                              ├─ Verify TOTP (highest step)   │
  │                              ├─ AES-GCM Re-encrypt (active)  │
  │                              ├─ Generate 8 Recovery Codes    │
  │                              ├─ UPDATE users (mfa_enabled) ──┼──> (mfa_enabled = TRUE)
  │                              ├─ INSERT mfa_recovery_codes ───┼──> (8 rows inserted)
  │                              ├─ DELETE refresh_tokens ───────┼──> (Active sessions revoked)
  │                              ├─ Bump token_version ──────────┼──> (token_version = token_version + 1)
  │                              ├─ Clear Refresh Cookie         │
  │                              ├─ Write Audit Log ─────────────┼──> (MFA_ENROLLMENT_CONFIRMED)
  │                              ├─ COMMIT Transaction ──────────┼──> (Committed)
  │<── 4. HTTP 200 ──────────────┤                               │
  │     { recovery_codes: [...], │                               │
  │       message: "..." }       │                               │
```

---

## 8. Login Challenge & Verification Implementation Evidence

When a user with `mfa_enabled = TRUE` authenticates via `POST /api/v1/auth/login`:
1. Password is verified using constant-time Argon2id.
2. Redis challenge creation rate limit is verified (`checkMfaChallengeCreationRateLimit`).
3. An opaque challenge token is generated (`mfa_ch_<base64url>`) and hashed via SHA-256.
4. Record is inserted into `mfa_login_challenges` (`attempts = 0`, `max_attempts = 5`, `expires_at = NOW() + 5 minutes`).
5. Audit log entry is written (`MFA_LOGIN_CHALLENGE_CREATED`).
6. Response returned:
   ```json
   {
     "mfa_required": true,
     "challenge_token": "mfa_ch_d3b07384d113edec49eaa6238ad5ff00...",
     "expires_at": "2026-11-18T13:45:00.000Z"
   }
   ```
7. No access token is issued, and no refresh cookie is set.

When the client completes verification via `POST /api/v1/auth/mfa/verify`:
1. IP verification rate limit is enforced in Redis (`checkMfaVerificationRateLimit`).
2. Row-level pessimistic locks are acquired on `mfa_login_challenges` and `users`.
3. Challenge invariants verified (not consumed, not expired, attempts < 5, token_version matches).
4. Secret decrypted and candidate steps evaluated in descending order ($S+1, S, S-1$).
5. On TOTP failure:
   - `attempts` is incremented.
   - If `attempts >= 5`: `is_consumed = TRUE`, throws HTTP 429 `MFA_CHALLENGE_EXHAUSTED`.
   - If `attempts < 5`: throws HTTP 401 `INVALID_MFA_CODE`.
   - Transaction commits failure count.
6. On TOTP success:
   - Challenge marked `is_consumed = TRUE`.
   - `users.last_totp_step` updated to matched step.
   - Access token (15m) generated and refresh token (7d) persisted.
   - HTTP-only `safe_exam_refresh_token` cookie set.
   - Audit log recorded (`MFA_LOGIN_VERIFIED`).
   - Transaction committed.

---

## 9. Recovery Code Implementation Evidence

Recovery codes provide reliable account access when authenticator devices are unavailable:
1. Client submits `POST /api/v1/auth/mfa/recover` with `{ challenge_token, recovery_code }`.
2. Recovery code normalized to 16 uppercase Crockford Base32 characters: `XXXX-XXXX-XXXX-XXXX` -> `selector` (4 chars) + `secretSuffix` (12 chars).
3. Candidate recovery code row queried by `(user_id, code_selector)` with row lock (`FOR UPDATE`).
4. If code is not found or `is_used = TRUE`, challenge attempts increment and HTTP 401 `INVALID_RECOVERY_CODE` is thrown.
5. If found, Argon2id verifies `secretSuffix` against stored `code_hash`.
6. On success:
   - Recovery code marked `is_used = TRUE, used_at = NOW()`.
   - Challenge marked `is_consumed = TRUE, consumed_at = NOW()`.
   - Tokens issued and refresh cookie set.
   - Audit log recorded (`MFA_LOGIN_RECOVERY_USED`).

---

## 10. Lifecycle Operations Implementation Evidence

### 10.1 Disable MFA (`POST /api/v1/auth/mfa/disable`)
- **Step-Up Authentication:** Requires valid current password verified with Argon2id AND valid current TOTP token verified against active secret. Password-only disablement is strictly rejected with HTTP 400 `VALIDATION_ERROR`.
- **Replay Protection:** Replay of previously accepted TOTP step counter is rejected with HTTP 400 `INVALID_MFA_CODE`.
- **Pessimistic Row Lock:** User row locked with `SELECT ... FOR UPDATE`, guaranteeing serial execution. Concurrent disable requests are serialized; the first succeeds (HTTP 200) and the second is immediately rejected with HTTP 400 `MFA_NOT_ENABLED`.
- **Atomic Credential Teardown:**
  - Sets `mfa_enabled = FALSE`, `mfa_secret = NULL`, `mfa_pending_secret = NULL`, `mfa_pending_expires_at = NULL`, and `last_totp_step = NULL`.
  - Deletes all recovery codes in `mfa_recovery_codes` for the user.
  - Invalidates all outstanding challenges: `UPDATE mfa_login_challenges SET is_consumed = TRUE, consumed_at = NOW() WHERE user_id = $1 AND is_consumed = FALSE;`.
  - Revokes all refresh sessions: `UPDATE refresh_tokens SET is_revoked = TRUE WHERE user_id = $1 AND is_revoked = FALSE;`.
  - Bumps `token_version = token_version + 1`, immediately invalidating all outstanding JWT access tokens across all sessions (rejected with HTTP 401 `TOKEN_REVOKED`).
  - Clears `safe_exam_refresh_token` HTTP cookie via `clearRefreshTokenCookie`.
  - Records security audit event (`MFA_DISABLED`).

### 10.2 Replace Authenticator (`POST /api/v1/auth/mfa/replace`)
- **Step-Up Verification:** Requires valid password + step-up authentication (current TOTP code or valid Crockford recovery code).
- **Active Secret Preservation:** Generates a new pending secret and provisioning URI while leaving the active secret completely operational.
- **Confirmation Promotion:** Confirmation (`POST /api/v1/auth/mfa/confirm`) with a TOTP from the new device promotes the new secret, generates 8 new recovery codes, bumps `token_version`, and revokes previous sessions.

### 10.3 Regenerate Recovery Codes (`POST /api/v1/auth/mfa/recovery/regenerate` & `/api/v1/auth/mfa/recovery-codes/regenerate`)
- **Step-Up Verification:** Requires valid password AND valid current TOTP code. Password-only requests are rejected (HTTP 400 `VALIDATION_ERROR`).
- **Recovery Code Disallowed as Credential:** Supplying a recovery code as the TOTP credential is strictly rejected (HTTP 400 `VALIDATION_ERROR`).
- **Replay Protection:** Advances `last_totp_step` on the user record within the transaction, immediately blocking replay of the same TOTP token (HTTP 400 `INVALID_MFA_CODE`).
- **Concurrency Serialization:** Serialized via `SELECT ... FOR UPDATE` on the user record.
- **Atomic Code Batch Rotation:** In a single transaction, deletes all previous recovery codes for the user and generates a fresh batch of 8 Crockford Base32 recovery codes.
- **Single Disclosure:** Returns the 8 plaintext codes only once in the HTTP 200 response with `Cache-Control: no-store`. Only Argon2id hashes of the 12-character secret portions are persisted in `mfa_recovery_codes`.
- **Audit Logging:** Records security audit event (`MFA_RECOVERY_CODES_REGENERATED`).

---

## 11. Runtime Database Principal & Audit Security Architecture

SafeExam enforces strict role-based separation of database privileges between migration management and normal application runtime:

| Database Principal | Scope & Lifecycle | Configured Connection | Permissions on `audit_logs` |
| :--- | :--- | :--- | :--- |
| **`safe_exam_app`** | **Application Runtime** (HTTP request processing, auth, MFA operations) | `DATABASE_URL` (`POSTGRES_USER`) | **`GRANT SELECT, INSERT`** only. `UPDATE`, `DELETE`, `TRUNCATE` strictly revoked. |
| **`safe_exam_dev`** | **Schema Owner / Migrator** (DDL migrations 001–011, test teardown) | `MIGRATION_DATABASE_URL` | Full schema owner privileges. Strictly isolated from application services. |

### 11.1 Runtime Audit Path Verification
- Normal runtime MFA operations use the standard runtime connection pool `pool` (`safe_exam_app`).
- Verification via `SELECT current_user, session_user;` confirms runtime execution runs under `safe_exam_app`.
- Direct `INSERT INTO audit_logs` succeeds through `safe_exam_app` via the grant established in Migration 008 (`008_audit_security_and_role_privileges.sql`).
- Immutability trigger `trg_protect_audit_logs` and privilege revocation prevent `safe_exam_app` from modifying or deleting audit trails.
- No elevated permissions or `safe_exam_dev` credentials are ever accessible to the application controllers or services.

---

## 12. Security Defenses & Invariant Protection

| Security Invariant | Enforcement Level | Verification Result |
| :--- | :--- | :--- |
| **No Plaintext Secrets at Rest** | Cryptographic (AES-256-GCM) | Confirmed: all stored secrets use `v1:k1:<iv>:<tag>:<ciphertext>`. |
| **Purpose-Bound AAD Separation** | Cryptographic AAD Binding | Confirmed: `safeexam:mfa:v1:<userId>:<purpose>`. Active cannot decrypt pending; pending cannot decrypt active; cross-user decryption fails. |
| **Zero Info Leakage on Unknown Accounts** | Timing-Safe Backend (`AuthService`) | Confirmed: dummy Argon2id hash verification matches execution timing of existing accounts. |
| **Monotonic TOTP Step Progression** | Application Engine + DB Column | Confirmed: steps $\le \text{last\_totp\_step}$ are rejected; prevents replay across drift windows and step-up operations. |
| **Single-Use Challenge Tokens** | DB Constraint & Row Lock | Confirmed: second verification of consumed challenge token rejected with `MFA_CHALLENGE_CONSUMED`. |
| **Brute Force Lockout at 5 Attempts** | Persistent DB Counter (Non-Rollback) | Confirmed: 5 failed attempts locks challenge; subsequent calls return HTTP 429 `MFA_CHALLENGE_EXHAUSTED`. |
| **Recovery Code Single Disclosure** | Application Controller + Zod | Confirmed: plaintext codes returned only on confirm/regenerate responses; only Argon2id hashes persisted. |
| **Audit Trail Immutability** | Database Trigger (`prevent_audit_log_tampering`) | Confirmed: attempts to UPDATE or DELETE from `audit_logs` fail with strict database-level exception. |
| **Stateless Token Invalidation** | BIGINT `token_version` on `users` | Confirmed: bumping `token_version` invalidates all outstanding JWT access tokens and login challenges. |

---

## 13. Test Suite Architecture & Verification Evidence

A comprehensive, dedicated integration test suite has been implemented in [apps/backend/tests/mfa.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/mfa.test.ts), comprising **60 distinct automated tests spanning 7 core categories**.

```
 RUN  v1.6.1 F:/work/Projects/safe exam/apps/backend

 ✓ tests/database-schema.test.ts  (12 tests) 430ms
 ✓ tests/role-assignment-security.test.ts  (16 tests) 872ms
 ✓ tests/exam-integrity.test.ts  (9 tests) 1035ms
 ✓ tests/audit-integrity.test.ts  (10 tests) 1152ms
 ✓ tests/mfa-database-security.test.ts  (33 tests) 2629ms
 ✓ tests/migration-runner.test.ts  (3 tests) 177ms
 ✓ tests/risk-integrity.test.ts  (3 tests) 927ms
 ✓ tests/recording-integrity.test.ts  (5 tests) 703ms
 ✓ tests/db-pool.test.ts  (1 test) 51ms
 ✓ tests/disposable-reproducibility.test.ts  (1 test) 3362ms
 ✓ tests/health.test.ts  (3 tests) 121ms
 ✓ tests/auth.test.ts  (62 tests) 5007ms
 ✓ tests/mfa.test.ts  (60 tests) 18718ms

 Test Files  13 passed (13)
      Tests  218 passed (218)
   Duration  21.79s
```

### Breakdown of the 60 MFA Test Cases
1. **Cryptographic Foundations & AAD Consistency (13 tests):**
   - 20-byte Base32 secret generation.
   - RFC 6238 TOTP computation at step.
   - Drift acceptance at $T, T+1, T-1$.
   - Drift rejection at $T+2, T-2$.
   - Monotonicity enforcement ($\le \text{lastAcceptedStep}$).
   - Highest candidate step selection order.
   - AES-256-GCM envelope encryption and decryption with AAD.
   - Strict AAD format verification (`safeexam:mfa:v1:<userId>:<purpose>`).
   - Fresh nonces (IVs) per encryption of identical plaintext.
   - Cross-purpose decryption rejection (active secret with pending AAD, pending secret with active AAD).
   - Cross-user decryption rejection (User A ciphertext under User B context).
   - Ciphertext and tag tamper detection.
   - Crockford Base32 80-bit recovery code generation, normalization, and hashing.
2. **Enrollment Lifecycle & Timing (7 tests):**
   - Initial status reflects un-enrolled state.
   - Unauthenticated enrollment rejection (401).
   - Invalid password rejection (401).
   - Enrollment initiation returns provisioning URI and QR data URL, strictly omitting recovery codes.
   - Status reflects pending enrollment state.
   - Failed confirmation leaves zero active MFA state, zero active secrets, and zero recovery codes.
   - Confirmation succeeds with valid TOTP, sets `mfa_enabled = TRUE`, sets active secret, generates exactly 8 Crockford codes, stores Argon2id hashes, and invalidates previous sessions.
3. **Login Challenge Flow (8 tests):**
   - Wrong password on MFA account returns generic 401 without creating challenge.
   - Correct password returns challenge token, sets zero cookies, issues zero access tokens.
   - Invalid TOTP increments attempt counter (401).
   - 5 failed attempts locks challenge with HTTP 429 (`MFA_CHALLENGE_EXHAUSTED`).
   - Valid TOTP completes login, sets refresh cookie, updates `last_totp_step`.
   - Replay of consumed challenge rejected (`MFA_CHALLENGE_CONSUMED`).
   - Replay of identical TOTP step on new challenge rejected (`INVALID_MFA_CODE`).
   - Stale challenge rejected when `token_version` is bumped (`MFA_CHALLENGE_INVALIDATED`).
4. **Recovery Code Flow (6 tests):**
   - Malformed recovery code format rejected (400).
   - Non-existent recovery code rejected and increments attempts (401).
   - Valid formatted recovery code completes authentication.
   - Replay of consumed recovery code rejected (401).
   - Unhyphenated lowercase recovery code accepted.
   - Status reflects decreased unused recovery code count.
5. **Lifecycle Management - Disable & Regeneration Step-Up (15 tests):**
   - Recovery code regeneration rejects incorrect password (401).
   - Recovery code regeneration rejects incorrect TOTP code (400).
   - Recovery code regeneration rejects missing TOTP code (400).
   - Recovery code regeneration rejects recovery code submitted as TOTP credential (400).
   - Recovery code regeneration rejects replayed TOTP code (400).
   - Recovery code regeneration serializes concurrent requests via user-row lock.
   - Recovery code regeneration returns 8 fresh codes once and revokes previous codes.
   - Replace authenticator creates pending secret while keeping old active.
   - MFA disable rejects incorrect password (401).
   - MFA disable rejects incorrect TOTP code (400).
   - MFA disable rejects missing TOTP code (400).
   - MFA disable rejects replayed TOTP code (400).
   - MFA disable serializes concurrent requests via user-row lock (first 200, second 400).
   - MFA disable invalidates active JWT access token (401 `TOKEN_REVOKED`) and revokes refresh sessions.
   - MFA disable clears secrets, invalidates challenges, and allows subsequent password-only login.
6. **Redis Rate Limiting & Fail-Closed Behavior (6 tests):**
   - Account challenge creation limit (5 requests / 15m) throws 429.
   - IP verification limit (20 attempts / 15m) throws 429.
   - Simulated Redis outage during login challenge creation fails closed (503).
   - Password-only logins for non-MFA accounts remain operational during outage.
   - Simulated Redis outage during challenge verification fails closed (503).
   - Client IP correctly resolved from trusted reverse proxy (`X-Forwarded-For`).
7. **Runtime Database Principal & Audit Security (5 tests):**
   - Runtime pool connects as least-privilege principal `safe_exam_app`.
   - `safe_exam_app` possesses `INSERT` and `SELECT` on `audit_logs` and is denied `UPDATE`/`DELETE`/`TRUNCATE`.
   - Direct audit log record write succeeds via `safe_exam_app`.
   - Attempted `UPDATE` or `DELETE` on `audit_logs` via `safe_exam_app` is strictly rejected by trigger and grants.
   - MFA service runtime operations write audit logs under `safe_exam_app` without requiring elevated privileges.

---

## 14. Quality Gate Results

| Quality Gate | Command | Exit Code | Outcome |
| :--- | :--- | :---: | :--- |
| **Unit & Integration Tests** | `npm test` | `0` | **13 of 13 test suites passed (218 of 218 tests)** |
| **Static Code Analysis** | `npm run lint` | `0` | **Zero errors, zero warnings across all workspaces** |
| **TypeScript Type Check** | `npm run typecheck` | `0` | **Shared, Backend, Frontend 100% clean** |
| **Code Style & Formatting** | `npm run format:check` | `0` | **All files compliant with Prettier rules** |
| **Monorepo Build** | `npm run build` | `0` | **Shared, Backend, and Frontend build successfully in 1.37s** |
| **Monorepo Build** | `npm run build` | `0` | **Shared, Backend, and Frontend build successfully** |

---

## 14. Process-Level Live Health Check

The compiled modular monolith backend was executed in development mode and probed directly via HTTP GET:

```bash
node apps/backend/dist/server.js
```

**Console Output:**
```
Database connectivity established (role: safe_exam_app, latency: 35ms).
=======================================================
SafeExam Modular Monolith Backend listening on port 4000
Environment: development
Health Check: http://localhost:4000/api/v1/health
=======================================================
```

**HTTP Probe (`GET http://localhost:4000/api/v1/health`):**
```
HTTP/1.1 200 OK
Content-Type: application/json; charset=utf-8

{
  "status": "ok",
  "timestamp": "2026-11-18T12:47:24.205Z",
  "uptime": 6.2,
  "version": "0.1.0",
  "services": {
    "database": "connected"
  }
}
```

---

## 15. Environment Configuration & Secret Management

All environment variables required for MFA cryptographic operations and distributed rate limiting are validated on startup:

| Variable | Description | Security Specification |
| :--- | :--- | :--- |
| `MFA_ENCRYPTION_KEY_PRIMARY` | Primary AES-256-GCM envelope key | Exactly 32 bytes (256 bits), Base64URL encoded. |
| `MFA_ENCRYPTION_KEY_RING` | Historical keys for seamless rotation | Format: `id1:key1,id2:key2` (optional). |
| `REDIS_HOST` | Redis host address | `127.0.0.1` |
| `REDIS_PORT` | Redis port | `6379` |
| `REDIS_URL` | Redis full connection string | `redis://127.0.0.1:6379` |
| `TRUSTED_PROXY_IPS` | Comma-delimited list of reverse proxy IPs | E.g. `127.0.0.1,10.0.0.0/8` (configured via Express `trust proxy`). |

---

## 16. Monorepo & Git Integrity Confirmation

- **Baseline Commit:** `a98daea25f2386210927da665dc9fd8b2c4bacc3` (`feat(db): complete phase 3.1 database baseline`).
- **Baseline Git Tag:** `phase-3.1-database-complete` points to `a98daea`.
- **Working Tree State:** All changes across Phase 3.2.1, 3.2.2.0, 3.2.2.1, and 3.2.2.1.1 remain uncommitted in the local working tree.
- **Zero Schema Drift:** Database schema strictly matches Migration 011; no Migration 012 was created.
- **Authoritative Principals:** Runtime execution uses `safe_exam_app`; schema management uses `safe_exam_dev`.

---

## 17. Remaining Limitations & Architectural Boundaries

In accordance with strict phase scope boundaries, the following items are formally identified as remaining limitations:

1. **Frontend MFA UI Scaffolding:** No client-side UI pages (QR enrollment screens, TOTP verification modals, recovery code management views) were implemented. All MFA endpoints are fully functional and ready for frontend integration in Phase 3.3.
2. **External Email Notifications:** Security events (e.g. `MFA_DISABLED`, `MFA_LOGIN_RECOVERY_USED`, `MFA_RECOVERY_CODES_REGENERATED`) are immutably persisted to `audit_logs` in PostgreSQL. Asynchronous outbound email delivery (e.g. via AWS SES or SMTP) is scheduled for a future dedicated notification phase.
3. **Examination & Anti-Cheat Features:** Prohibited in Phase 3.2; active proctoring, webcam telemetry, and browser lockdown remain scoped to Phase 3.4+.

---

## 18. Verified Evidence vs. Architectural Assumptions

To ensure complete transparency and rigorous security governance:

| Assessment Dimension | Verified Empirical Results | Architectural Assumptions |
| :--- | :--- | :--- |
| **Cryptographic Primitives** | Verified via 13 automated unit tests: RFC 6238 TOTP, AES-256-GCM envelope encryption, Crockford Base32 80-bit normalization, Argon2id single-code hash verification. | Relies on Node.js native `crypto` and `argon2` C bindings behaving deterministically across deployment platforms. |
| **AAD Binding** | Verified: `safeexam:mfa:v1:<userId>:<purpose>`. Cross-user and cross-purpose decryption fail 100% with `AppError(500, CRYPTO_ERROR)`. | Assumes UUIDs supplied as `userId` are unique and authentic. |
| **Recovery Code Timing** | Verified: zero recovery codes returned during enrollment initiation; failed confirmation leaves zero active state; exactly 8 codes returned once upon confirmation; plaintext never persisted. | Assumes client software securely displays and stores the one-time plaintext recovery codes for the end-user. |
| **Disable Step-Up** | Verified: requires password + valid TOTP; blocks replayed TOTP; user-row lock serializes concurrent requests; invalidates challenges; revokes refresh tokens; invalidates access tokens via `token_version`. | Assumes all authenticated microservices or middleware inspect `token_version` on every authenticated request. |
| **Database Principal** | Verified: runtime pool queries `current_user` and `session_user` returning `safe_exam_app`. Direct audit log insertion succeeds; UPDATE/DELETE fail. | Assumes production deployment environments configure `DATABASE_URL` with `safe_exam_app` credentials only. |
| **Redis Outage Policy** | Verified: simulated outage returns HTTP 503 `RATE_LIMITER_UNAVAILABLE` on MFA operations while non-MFA password logins remain operational. | Assumes production Redis is provisioned with Sentinel or Redis Cluster for maximum uptime. |

---

## 19. Conclusion & Next Phase Readiness

The Multi-Factor Authentication backend subsystem for SafeExam is completely implemented, verified, and hardened. Every functional, cryptographic, and architectural requirement specified for Phase 3.2.2.1 and Phase 3.2.2.1.1 has been satisfied. The system enforces strict time-step monotonicity, single-use login challenges, single-use Crockford Base32 recovery codes, AES-256-GCM envelope encryption at rest, step-up authentication for all lifecycle modifications, and fail-closed Redis rate limiting.

---

## 20. Phase 3.2.2.1.2 Final Security Acceptance & Reconciliation

Phase 3.2.2.1.2 has resolved all outstanding security findings, formalizing backend MFA closure across four key security domains:

### 20.1 Enrollment Session Invalidation (Part 1)
- **Atomic Session Invalidation:** When MFA enrollment is confirmed (`POST /api/v1/auth/mfa/confirm`), the confirming transaction atomically:
  1. Promotes the pending encrypted secret to active (`purpose: active`).
  2. Sets `mfa_enabled = TRUE`.
  3. Clears pending enrollment fields (`mfa_pending_secret = NULL`, `mfa_pending_expires_at = NULL`).
  4. Stores the accepted TOTP time-step in `users.last_totp_step`.
  5. Inserts eight single-use Crockford Base32 recovery-code Argon2id hashes.
  6. Increments `users.token_version` by 1.
  7. Revokes existing refresh-token sessions (`UPDATE refresh_tokens SET is_revoked = TRUE WHERE user_id = $1`).
  8. Consumes outstanding MFA login challenges (`UPDATE mfa_login_challenges SET is_consumed = TRUE WHERE user_id = $1`).
  9. Writes an immutable audit event (`MFA_ENROLLMENT_CONFIRMED`).
- **Post-Enrollment Re-Authentication:** Access tokens issued prior to enrollment confirmation are immediately rejected with HTTP 401 `TOKEN_REVOKED`. Any attempted presentation of previously issued refresh tokens triggers breach detection (`TOKEN_REUSE_DETECTED` with HTTP 403). New logins strictly require second-factor authentication.
- **One-Time Recovery Code Disclosure:** Plaintext recovery codes are delivered in the confirmation response with `Cache-Control: no-store` and cannot be re-queried.

### 20.2 Authenticator Replacement Step-Up Security (Part 2)
- **Mandatory Step-Up Verification:** Initiation (`POST /api/v1/auth/mfa/replace`) requires:
  - Current authenticated user session.
  - Current password verified against Argon2id.
  - Existing valid TOTP code OR unused Crockford Base32 recovery code.
- **State Preservation During Pending Replacement:** During pending replacement, `mfa_enabled` remains `TRUE`, and the active MFA secret remains operational. Existing authenticators can still complete login challenges.
- **Failed Confirmation Safety:** If replacement confirmation fails or expires, the old authenticator and existing recovery codes remain active.
- **Successful Replacement Confirmation:** Confirmation atomically promotes the new secret, stores the confirmation time-step, invalidates the previous authenticator, permanently deletes old recovery codes (`DELETE FROM mfa_recovery_codes WHERE user_id = $1`), stores 8 new recovery-code hashes, returns new recovery codes exactly once with `Cache-Control: no-store`, increments `token_version`, and revokes all refresh tokens.

### 20.3 Distributed Sensitive-Operation Rate Limiting (Part 3)
Atomic Redis 7 Lua rate limiting is enforced across all 7 sensitive MFA operations with SHA-256 hashed IP addresses and account-scoped keys:

| Operation | Endpoint | IP Limit | Target / Account Limit | Window | Outage Policy |
| :--- | :--- | :--- | :--- | :--- | :--- |
| Challenge Creation | `POST /auth/login` | 15 req | 5 req / user | 15 min | Fail Closed (HTTP 503) |
| TOTP Verification | `POST /auth/mfa/verify` | 20 req | 10 req / challenge | 15 min | Fail Closed (HTTP 503) |
| Recovery Login | `POST /auth/mfa/recover` | 10 req | 10 req / challenge | 15 min | Fail Closed (HTTP 503) |
| Enrollment Initiation | `POST /auth/mfa/enroll` | 10 req | 3 req / user | 15 min | Fail Closed (HTTP 503) |
| Enrollment Confirmation | `POST /auth/mfa/confirm` | 15 req | 5 req / user | 15 min | Fail Closed (HTTP 503) |
| MFA Disablement | `POST /auth/mfa/disable` | 10 req | 3 req / user | 15 min | Fail Closed (HTTP 503) |
| Authenticator Replacement | `POST /auth/mfa/replace` | 10 req | 3 req / user | 15 min | Fail Closed (HTTP 503) |
| Recovery Code Regeneration | `POST /auth/mfa/recovery-codes/regenerate` | 10 req | 3 req / user | 15 min | Fail Closed (HTTP 503) |
| MFA Status | `GET /auth/mfa/status` | Unlimited | Unlimited | N/A | Not Rate Limited (DB Only) |

- **Strict Fail-Closed Outage Policy:** When Redis is unreachable or experiences an outage, all sensitive endpoints immediately fail closed with HTTP 503 `RATE_LIMITER_UNAVAILABLE`. No in-memory or permissive fallback exists.
- **Read-Only Status Unaffected:** `GET /api/v1/auth/mfa/status` queries PostgreSQL directly and remains operational during Redis outages.

### 20.4 Canonical API Routes & Consistency (Part 4)
- **Canonical Route:** `POST /api/v1/auth/mfa/recovery-codes/regenerate` is established as the canonical recovery codes regeneration endpoint.
- **Backward-Compatible Alias:** `POST /api/v1/auth/mfa/recovery/regenerate` is retained as a fully functional backward-compatible route pointing to the identical controller action.

### 20.5 Final Test Execution & Quality Gates (Part 5 & 6)
- **Monorepo Test Suite:** 13 test files, 230 passing tests (100% pass rate).
- **MFA Test Suite:** `apps/backend/tests/mfa.test.ts` executes 72 comprehensive end-to-end integration tests covering enrollment, confirmation, session invalidation, replacement step-up, recovery codes regeneration, rate limiting, and fail-closed Redis behavior.
- **MFA Database Security Suite:** `apps/backend/tests/mfa-database-security.test.ts` executes 33 database security tests covering least-privilege principal enforcement (`safe_exam_app`), DDL isolation (`safe_exam_dev`), column encryption, check constraints, and immutability triggers.
- **Code Style & Formatting:** `npm run format:check` — clean (100% Prettier compliance).
- **Static Analysis & Linting:** `npm run lint` — 0 errors, 0 warnings across all workspaces.
- **Type Safety:** `npm run typecheck` — 0 errors across `@safe-exam/shared`, `@safe-exam/backend`, and `@safe-exam/frontend`.
- **Production Build:** `npm run build` — 100% clean compilation for all packages and frontend bundles.
- **Database Migrations:** 0 pending migrations; Migration 011 remains authoritative and frozen; zero Migration 012.
- **Live Health Probe:** Background server process booted with `safe_exam_app` and returned HTTP 200 OK on `GET /api/v1/health`.

Backend MFA implementation is formally complete, closed, and ready for frontend integration.
