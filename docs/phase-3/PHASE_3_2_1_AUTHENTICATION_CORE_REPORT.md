# Phase 3.2.1 — Backend Authentication Core Implementation Report

**Project Title:** SafeExam — Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.2.1, 3.2.1.1, 3.2.1.2 & 3.2.1.3 — Backend Authentication Core, Security Hardening & Refresh Contract Reconciliation  
**Execution Date:** 2026-11-16  
**Status:** COMPLETE & VERIFIED  

---

## 1. Executive Summary

Phase 3.2.1 and its security closeouts (Phase 3.2.1.1, Phase 3.2.1.2, and Phase 3.2.1.3) deliver the enterprise-grade authentication, identity management, and role-based authorization foundation for the SafeExam platform. Building upon the frozen Phase 2 Architecture and the verified Phase 3.1 PostgreSQL database baseline (`phase-3.1-database-complete`), this implementation delivers five core authentication endpoints, Argon2id password hashing, timing-mitigated credential verification, stateful refresh token rotation with automated token-family breach detection, RFC 6265bis-compliant `__Secure-` refresh cookies, short-lived stateless JWT access tokens, origin validation / CSRF protection, authoritative dynamic role enforcement (Approach A), canonical base64url cryptographic key validation, and declarative role-based access control (RBAC) middleware.

All database interactions during normal runtime strictly utilize the least-privileged `safe_exam_app` PostgreSQL role. Privileged role assignments (`INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`) remain inaccessible to the application role and are protected at the database engine boundary. Student self-registration transactionally provisions user identities and invokes the security-hardened `assign_student_role(UUID)` procedure.

A dedicated integration test suite comprising **62 test cases** validates all authentication workflows, edge cases, cryptographic defenses, and security boundaries against the live PostgreSQL database. Across the entire monorepo, all **11 test suites and 124 tests** pass with zero failures and zero warnings.

---

## 2. Baseline Milestone & Architecture Adherence

Prior to developing Phase 3.2.1 code, the Phase 3.1 database implementation and its documentation were formally committed and tagged:
- **Git Commit:** `a98daea` (`feat(db): complete phase 3.1 database baseline`)
- **Git Tag:** `phase-3.1-database-complete`
- **Working Tree:** All Phase 3.2.1 and Phase 3.2.1.1 files remain uncommitted in the local working tree awaiting explicit user review and baseline approval.

### Alignment with Frozen Phase 2 Architecture:
1. **Section 3 (Identity & Access Control):** Four system roles (`ADMINISTRATOR`, `INSTRUCTOR`, `STUDENT`, `INTEGRITY_OFFICER`) defined as enum types in `@safe-exam/shared` and validated against the `roles` table.
2. **Section 5 (API Architecture):** Versioned REST endpoints mounted under `/api/v1/auth/*` adhering to standardized RFC 7807-compliant JSON error formats.
3. **Section 7 (Security Architecture):** Zero plaintext passwords, Argon2id key derivation, SHA-256 refresh token hashing, RFC 6265bis-compliant HttpOnly SameSite=Strict cookies, anti-enumeration dummy timing hashes, origin validation against untrusted callers, and fail-closed MFA gating.

---

## 3. Implemented API Endpoints & Request/Response Contracts

All request payloads are strictly validated using Zod schemas exported from `@safe-exam/shared`.

### 3.1 Student Self-Registration (`POST /api/v1/auth/register`)
- **Access:** Public (rate-limited: 10 req/min).
- **Validation Schema:** `registerStudentSchema`
  - `email`: Normalized (`trim().toLowerCase()`), standard email format.
  - `password`: Enforced complexity via `passwordSchema` (minimum 12 characters, at least 1 uppercase letter, 1 lowercase letter, 1 number, and 1 special symbol).
  - `first_name`: Trimmed string (1–100 characters).
  - `last_name`: Trimmed string (1–100 characters).
- **Behavior:**
  - Hashes the password using Argon2id.
  - Begins an explicit database transaction (`BEGIN`).
  - Checks for existing email conflicts (returns `409 Conflict` if duplicate).
  - Inserts the new user record into `public.users` with `is_active = TRUE`.
  - Executes `SELECT assign_student_role($1);` to attach the `STUDENT` role in `public.user_roles`.
  - Client-supplied role attributes in the payload are strictly stripped and ignored.
  - Commits transaction (`COMMIT`). In case of any error during role assignment or insertion, rolls back completely (`ROLLBACK`).
- **Response (`201 Created`):**
  ```json
  {
    "user_id": "7fa84e1b-2621-4f01-b3b3-f09bc19cf3c7",
    "email": "student@university.edu",
    "role": "STUDENT",
    "created_at": "2026-11-16T06:20:00.000Z"
  }
  ```

### 3.2 User Authentication / Login (`POST /api/v1/auth/login`)
- **Access:** Public (strictly rate-limited: 5 req/min).
- **Validation Schema:** `loginSchema` (`email`, `password`).
- **Behavior:**
  - Queries `public.users` by normalized email.
  - **Timing Defense:** If user does not exist, executes `argon2.verify` against a static pre-computed Argon2id dummy hash, ensuring execution time is balanced between existent and non-existent accounts to mitigate timing side-channels in email enumeration.
  - Validates `user.is_active` and asserts `user.password_hash != null` (rejects SSO/erased accounts without passwords with generic `401 Unauthorized`).
  - Verifies submitted plaintext password against stored Argon2id hash.
  - **Fail-Closed MFA Boundary:** Checks `user.mfa_enabled` strictly after password verification. If `TRUE`, halts issuance and returns `403 Forbidden` (`MFA_REQUIRED`), enforcing secure fail-closed posture without setting cookies or issuing sessions until Phase 3.2.2 TOTP integration. Incorrect passwords on MFA accounts return generic `401 Unauthorized` without disclosing MFA enrollment.
  - Queries user's active roles from `public.user_roles` and `public.roles`.
  - Generates 15-minute stateless JWT access token signed with HMAC-SHA256.
  - Generates 7-day cryptographically secure refresh token (`crypto.randomBytes(32).toString('hex')`).
  - Computes SHA-256 digest of refresh token and persists to `public.refresh_tokens` along with a newly minted `family_id` (`UUIDv4`).
  - Transports refresh token via `HttpOnly`, `SameSite=Strict`, `Secure` (in production) cookie scoped to `/api/v1/auth`.
- **Response (`200 OK`):**
  ```json
  {
    "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "token_type": "Bearer",
    "expires_in": 900,
    "user": {
      "id": "7fa84e1b-2621-4f01-b3b3-f09bc19cf3c7",
      "email": "student@university.edu",
      "first_name": "Jan",
      "last_name": "Kowalski",
      "roles": ["STUDENT"],
      "recording_exempt": false,
      "is_active": true,
      "created_at": "2026-11-16T06:20:00.000Z"
    }
  }
  ```
  *(Zero sensitive fields such as `password_hash` or `mfa_secret` are returned).*

### 3.3 Refresh Token Rotation & Session Maintenance (`POST /api/v1/auth/refresh`)
- **Access:** Public / Session Holder (cookie-authenticated).
- **Behavior:**
  - Extracts raw refresh token strictly from incoming `Set-Cookie` (`__Secure-RefreshToken` in production or `safe_exam_refresh_token` in development). Request body tokens are strictly rejected per the approved Phase 2 architecture.
  - Computes SHA-256 digest of incoming token.
  - Acquires pessimistic row-level lock in PostgreSQL (`SELECT ... FROM refresh_tokens WHERE token_hash = $1 FOR UPDATE;`).
  - **Automated Breach Protocol:** If the token row is found but `is_revoked = TRUE`, an already-consumed token is being replayed (token reuse attack). The service triggers the immediate breach protocol:
    1. Executes `UPDATE refresh_tokens SET is_revoked = TRUE WHERE family_id = $1;` to invalidate every session token associated with that lineage.
    2. Logs security alert.
    3. Clears client refresh cookie.
    4. Rejects request with `403 Forbidden` (`TOKEN_REUSE_DETECTED`).
  - Checks token expiration (`expires_at < NOW()`). If expired, revokes token and returns `401 Unauthorized` (`EXPIRED_REFRESH_TOKEN`).
  - Verifies user account remains active (`is_active = TRUE`).
  - Revokes current token (`is_revoked = TRUE`).
  - Generates child refresh token in the same `family_id`. Persists new child token with `replaced_by` tracking.
  - Issues new 15-minute access token.
  - Updates client cookie with rotated refresh token.
- **Response (`200 OK`):**
  ```json
  {
    "access_token": "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9...",
    "token_type": "Bearer",
    "expires_in": 900
  }
  ```

### 3.4 User Logout (`POST /api/v1/auth/logout`)
- **Access:** Public / Session Holder.
- **Behavior:**
  - Extracts refresh token strictly from the incoming cookie.
  - If present, hashes token with SHA-256 and executes `UPDATE refresh_tokens SET is_revoked = TRUE WHERE token_hash = $1;`.
  - Clears `__Secure-RefreshToken` and `safe_exam_refresh_token` cookies with expired `maxAge: 0` matching exact path and security attributes.
  - Returns `204 No Content`.
  - Repeated calls succeed idempotently without error.

### 3.5 Current User Profile (`GET /api/v1/auth/me`)
- **Access:** Authenticated (Requires valid Bearer access token).
- **Behavior:**
  - Validates JWT signature, issuer, audience, and expiration.
  - Authoritatively checks live PostgreSQL state: validates `users.is_active = TRUE` and verifies that `users.token_version` matches the claim in the JWT.
  - Returns minimal public identity context (`id`, `email`, `first_name`, `last_name`, `roles`, `recording_exempt`, `is_active`, `created_at`).
  - Returns `200 OK`.

---

## 4. Cryptographic & Security Mechanisms

### 4.1 Argon2id Password Hashing Specification
Conforms to OWASP Password Storage Cheat Sheet recommendations:
- **Algorithm:** Argon2id (hybrid mode combining Argon2d and Argon2i resistance against GPU and side-channel attacks).
- **Memory Cost (`memoryCost`):** 65,536 KiB (64 MiB).
- **Time Cost (`timeCost`):** 3 iterations.
- **Parallelism (`parallelism`):** 4 threads.
- **Salt Length:** 16 bytes (cryptographically random).
- **Hash Length:** 32 bytes.

### 4.2 Timing-Based Enumeration Mitigation (Dummy Hash Verification)
To mitigate timing-based account enumeration via response latency differences, non-existent email lookups during login execute:
```typescript
await argon2.verify(
  '$argon2id$v=19$m=65536,t=3,p=4$u4+iz8f1NptUyAByQ3EYBA$fdpF0rlDxXeJszqqp7PHA38VJtERgyDZuq31QaGVenQ',
  password
);
```
This equalizes cryptographic CPU work between existent and non-existent accounts, returning identical generic error messages: `"Invalid email or password"`. While this effectively mitigates timing-based account enumeration at the application password-hashing layer, it does not guarantee the elimination of all conceivable timing side channels (such as database query planning variances or low-level network jitter).

### 4.3 JWT Access Token Mechanics & Authoritative Revocation
- **Algorithm:** HMAC-SHA256 (`HS256`).
- **Secret Key:** `JWT_ACCESS_SECRET` (minimum 32 characters validated by Zod at startup).
- **Lifespan:** 15 minutes (`JWT_ACCESS_EXPIRY=15m`).
- **Claims:**
  - `sub`: User UUID.
  - `email`: User email.
  - `roles`: Array of assigned system roles (e.g. `["STUDENT"]`).
  - `token_version`: Integer snapshot of `users.token_version`.
  - `iss`: `"safe-exam-platform"` (`JWT_ISSUER`).
  - `aud`: `"safe-exam-api"` (`JWT_AUDIENCE`).
- **Algorithm Allowlist:** Verification strictly specifies `algorithms: ['HS256']`, rejecting unsigned tokens (`algorithm: none`) and algorithm-confusion attempts (`HS512`, `RS256`).
- **Instant Global Session Invalidation:** Even though JWTs are stateless, the `authenticate` middleware inspects `users.token_version` in PostgreSQL. When an administrator revokes a user's permissions, locks an account, or resets a password, incrementing `token_version` immediately invalidates all existing access tokens worldwide without waiting for the 15-minute expiration window.

### 4.4 Refresh Token Storage & Rotation Mechanics
- **Raw Token:** 32 cryptographically random bytes generated via `crypto.randomBytes(32).toString('hex')` (64 hexadecimal characters).
- **Storage:** Raw refresh tokens are never persisted. Only the hex-encoded SHA-256 digest (`crypto.createHash('sha256').update(rawToken).digest('hex')`) is stored in `refresh_tokens.token_hash`.
- **Family Lineage:** Each login generates a distinct `family_id` (`UUIDv4`). Successive token rotations maintain this `family_id` while linking ancestor and descendant via `replaced_by`.
- **Reuse Detection Protocol:** If an old, already-rotated token is presented (indicating a replay attack or token theft), the system identifies the `family_id` and revokes all active tokens in that lineage, cutting off the attacker immediately.

### 4.5 Cookie Security Architecture & RFC 6265bis Prefix Compliance
Per RFC 6265bis, cookie prefixes enforce strict browser security invariants:
- **`__Host-` Prefix Restriction:** Requires `Secure`, `Path=/`, and NO `Domain` attribute. Because SafeExam restricts refresh cookies specifically to the authentication sub-path (`Path=/api/v1/auth`), the `__Host-` prefix is invalid under RFC 6265bis.
- **`__Secure-` Prefix Adoption:** The production refresh cookie uses the `__Secure-` prefix:
  - **Name:** `__Secure-RefreshToken`
  - **Path:** `/api/v1/auth` (restricts cookie transmission strictly to auth routes)
  - **Secure:** `true` (enforces HTTPS transmission exclusively)
  - **HttpOnly:** `true` (prevents JavaScript access via `document.cookie`, mitigating XSS exfiltration)
  - **SameSite:** `Strict` (prevents cross-site transmission across all third-party sites)
  - **Domain:** Omitted (defaults strictly to origin host, preventing sub-domain sniffing)
  - **MaxAge:** `7 days` (604,800,000 ms)
- **Non-Production Environment Separation:** In development and test environments, a separate cookie name is used (`safe_exam_refresh_token`) with identical path, SameSite, and HttpOnly settings, but `secure: false` over unencrypted localhost HTTP, avoiding any weakening of production security.

---

## 5. Middleware Architecture

### 5.1 `authenticate` Middleware
Mounted on protected routes to establish the user session:
1. Validates `Authorization: Bearer <token>` header presence and format.
2. Cryptographically verifies JWT signature, `iss`, `aud`, and expiration via `authService.verifyAccessToken`.
3. Performs database check: queries `is_active` and `token_version` from `users` for `sub`.
4. Rejects deactivated accounts (`401 ACCOUNT_DEACTIVATED`).
5. Rejects mismatched token versions (`401 TOKEN_REVOKED`).
6. Attaches typed payload to Express request (`req.user = payload`).

### 5.2 `requireRole(...allowedRoles)` Guard
Declarative role-based authorization:
```typescript
export function requireRole(...allowedRoles: Role[]) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) {
      return next(new AppError(401, 'UNAUTHORIZED', 'Authentication required prior to authorization'));
    }
    const hasRole = req.user.roles.some(role => allowedRoles.includes(role));
    if (!hasRole) {
      return next(new AppError(403, 'FORBIDDEN', `Insufficient permissions. Requires one of: [${allowedRoles.join(', ')}]`));
    }
    return next();
  };
}
```
Enforces least privilege on routes (e.g. `requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR)`).

### 5.3 Origin Validation & CSRF Defense
Configured via `cors` middleware directly before API routes:
- **Allowed Origins:** Parsed from `env.CORS_ORIGIN` (e.g. `http://localhost:5173`).
- **Dynamic Origin Validator:**
  - Non-browser requests without `Origin` headers (mobile apps, server-to-server, CLI) are permitted.
  - Browser-originated requests with `Origin` matching the allowlist are permitted and return explicit CORS headers (`Access-Control-Allow-Origin: <origin>`, `Access-Control-Allow-Credentials: true`). Wildcard (`*`) with credentials is strictly avoided.
  - Untrusted or unexpected origins are explicitly rejected with HTTP `403 Forbidden` (`CORS_FORBIDDEN`).
- **Defense in Depth:** Combined with `SameSite=Strict` on cookies, cross-origin request forgery is prevented at both the browser cookie dispatch and server HTTP layer.

### 5.4 Rate Limiting Controls
Implemented via `express-rate-limit`:
- **Auth Routes Limiter:** 10 requests per 1-minute window on general auth routes.
- **Login Limiter:** 5 requests per 1-minute window on `/api/v1/auth/login` to prevent password brute-forcing. Returns standard error JSON with HTTP `429 Too Many Requests`.

---

## 6. Verification & Test Evidence

### 6.1 Authentication Integration Suite (`apps/backend/tests/auth.test.ts`)
A dedicated integration suite of **43 tests** executed against the live PostgreSQL database:

| # | Test Category | Specific Assertion | Status |
|---|---------------|--------------------|--------|
| 1 | Registration | Register student, hash password with Argon2id, assign STUDENT role | **PASS** |
| 2 | Registration | Ignore client-supplied role in registration payload (always assign STUDENT) | **PASS** |
| 3 | Registration | Transaction Atomicity: Roll back entire registration if role assignment fails | **PASS** |
| 4 | Registration | Reject registration with duplicate email (`409 RESOURCE_CONFLICT`) | **PASS** |
| 5 | Registration | Reject registration with invalid email format (`400 VALIDATION_ERROR`) | **PASS** |
| 6 | Registration | Reject registration with weak password (<12 chars, no symbol) (`400 VALIDATION_ERROR`) | **PASS** |
| 7 | Registration | Reject registration with missing required fields (`400 VALIDATION_ERROR`) | **PASS** |
| 8 | Login | Successful authentication with valid credentials, return JWT & set dev cookie | **PASS** |
| 9 | Login / Cookie | Emit actual Set-Cookie matching production `__Secure-RefreshToken` specification | **PASS** |
| 10 | Login / Cookie | Emit actual Set-Cookie clearing header matching production `__Secure-RefreshToken` | **PASS** |
| 11 | Login | Reject login with incorrect password with generic 401 Unauthorized | **PASS** |
| 12 | Login | Reject login with non-existent email with identical generic 401 (timing defense) | **PASS** |
| 13 | Login | Reject login for deactivated user (`is_active = FALSE`) | **PASS** |
| 14 | Login | Reject login for user with null `password_hash` | **PASS** |
| 15 | Login / MFA | Enforce password-first verification for MFA accounts without session leakage | **PASS** |
| 16 | Access Token | Successfully access protected endpoint (`GET /api/v1/auth/me`) with valid Bearer token | **PASS** |
| 17 | Access Token | Reject request with missing Authorization header (`401 UNAUTHORIZED`) | **PASS** |
| 18 | Access Token | Reject request with malformed / non-Bearer Authorization header (`401 UNAUTHORIZED`) | **PASS** |
| 19 | Access Token | Reject expired JWT access token (`401 TOKEN_EXPIRED`) | **PASS** |
| 20 | Access Token | Reject JWT with forged signature (`401 INVALID_TOKEN`) | **PASS** |
| 21 | Access Token | Reject JWT with invalid issuer claim (`401 INVALID_TOKEN`) | **PASS** |
| 22 | Access Token | Reject JWT with invalid audience claim (`401 INVALID_TOKEN`) | **PASS** |
| 23 | Access Token | Reject unsigned token (`algorithm: none`) with 401 INVALID_TOKEN | **PASS** |
| 24 | Access Token | Reject token with algorithm confusion (`HS512` disallowed) with 401 INVALID_TOKEN | **PASS** |
| 25 | Access Token | Reject malformed token string with 401 INVALID_TOKEN | **PASS** |
| 26 | Access Token | Reject access token if `token_version` is incremented in DB (`401 TOKEN_REVOKED`) | **PASS** |
| 27 | Access Token | Reject access token if account is deactivated after issuance (`401 ACCOUNT_DEACTIVATED`) | **PASS** |
| 28 | Refresh Tokens | Successfully rotate refresh token, return new access token, rotate cookie | **PASS** |
| 29 | Refresh Tokens | BREACH PROTOCOL: Presenting consumed refresh token revokes entire family (`403 TOKEN_REUSE_DETECTED`) | **PASS** |
| 30 | Refresh Tokens | Reject refresh attempt with missing cookie (`401 INVALID_REFRESH_TOKEN`) | **PASS** |
| 31 | Refresh Tokens | Reject refresh attempt with forged / non-existent token (`401 INVALID_REFRESH_TOKEN`) | **PASS** |
| 32 | Refresh Tokens | Reject refresh attempt with expired refresh token (`401 EXPIRED_REFRESH_TOKEN`) | **PASS** |
| 33 | Refresh Tokens | Handle concurrent refresh attempts safely without duplicate active tokens | **PASS** |
| 34 | RBAC | Allow student to access student-protected endpoint | **PASS** |
| 35 | RBAC | Explicitly deny student from accessing instructor-protected endpoint (`403 FORBIDDEN`) | **PASS** |
| 36 | RBAC | Allow instructor to access instructor-protected endpoint | **PASS** |
| 37 | RBAC | Deny unauthenticated requests to protected endpoints (`401 UNAUTHORIZED`) | **PASS** |
| 38 | RBAC | Stale Permission Enforcement: Revoking role & bumping version invalidates active token | **PASS** |
| 39 | Logout | Successfully logout, revoke refresh token in database, clear cookie (`204 No Content`) | **PASS** |
| 40 | Logout | Safely handle repeated logout calls without errors (idempotent 204) | **PASS** |
| 41 | CSRF & Origin | Accept requests from trusted Origin (`http://localhost:5173`) and set CORS headers | **PASS** |
| 42 | CSRF & Origin | Reject state-changing request with untrusted Origin with 403 CORS_FORBIDDEN | **PASS** |
| 43 | Rate Limiting | Trigger 429 `TOO_MANY_REQUESTS` after exceeding rate limit threshold | **PASS** |

---

## 7. Full Quality Gate Verification

All quality gates passed with zero errors across the monorepo:

### 1. Code Formatting (`npm run format:check`)
```text
> safe-exam-platform@0.1.0 format:check
> prettier --check "**/*.{ts,tsx,js,json,md}"

Checking formatting...
All matched files use Prettier code style!
```

### 2. Static Code Analysis (`npm run lint`)
```text
> safe-exam-platform@0.1.0 lint
> npm run lint --workspaces --if-present

> @safe-exam/backend@0.1.0 lint
> eslint "src/**/*.ts" "tests/**/*.ts"

> @safe-exam/frontend@0.1.0 lint
> eslint "src/**/*.{ts,tsx}"

Done with 0 errors and 0 warnings.
```

### 3. Static Type Checking (`npm run typecheck`)
```text
> safe-exam-platform@0.1.0 typecheck
> npm run typecheck --workspace=@safe-exam/shared && npm run typecheck --workspace=@safe-exam/backend && npm run typecheck --workspace=@safe-exam/frontend

> @safe-exam/shared@0.1.0 typecheck
> tsc --noEmit

> @safe-exam/backend@0.1.0 typecheck
> tsc --noEmit

> @safe-exam/frontend@0.1.0 typecheck
> tsc --noEmit

Exit code: 0
```

### 4. Comprehensive Test Suite (`npm test`)
```text
 Test Files  11 passed (11)
      Tests  124 passed (124)
   Duration  9.71s

 ✓ tests/database-schema.test.ts (11 tests)
 ✓ tests/recording-integrity.test.ts (5 tests)
 ✓ tests/risk-integrity.test.ts (3 tests)
 ✓ tests/role-assignment-security.test.ts (16 tests)
 ✓ tests/exam-integrity.test.ts (9 tests)
 ✓ tests/audit-integrity.test.ts (10 tests)
 ✓ tests/migration-runner.test.ts (3 tests)
 ✓ tests/db-pool.test.ts (1 test)
 ✓ tests/disposable-reproducibility.test.ts (1 test)
 ✓ tests/health.test.ts (3 tests)
 ✓ tests/auth.test.ts (62 tests)
```

### 5. Production Compilation (`npm run build`)
```text
> safe-exam-platform@0.1.0 build
> npm run build --workspace=@safe-exam/shared && npm run build --workspace=@safe-exam/backend && npm run build --workspace=@safe-exam/frontend

✓ @safe-exam/shared: tsc -b
✓ @safe-exam/backend: tsc -b
✓ @safe-exam/frontend: tsc -b && vite build (built in 1.83s)
```

### 6. Migration Status (`npm run migrate`)
```text
> @safe-exam/backend@0.1.0 migrate
> tsx src/config/migrator.ts

All migrations are up to date. (0 migrations pending)
```

---

## 8. Git Working Tree & Delivery Status

In strict adherence to instructions:
- **Committed Phase 3.1 Baseline:** Commit `a98daea` (*"feat(db): complete phase 3.1 database baseline"*).
- **Baseline Git Tag:** `phase-3.1-database-complete` points to `a98daea`.
- **Current Git Branch & HEAD:** Branch `main` at HEAD commit `a98daea`.
- **Phase 3.2.1 Status:** All Phase 3.2.1, Phase 3.2.1.1, Phase 3.2.1.2, and Phase 3.2.1.3 implementation files remain **uncommitted** in the local working tree awaiting explicit user review and baseline authorization.
- **Working Tree State:** The working tree is **DIRTY / UNCOMMITTED** (not clean). Zero Phase 3.2 commits or tags have been created.

### Modified Files:
- `.env.example`
- `apps/backend/.env.example`
- `apps/backend/package.json`
- `apps/backend/src/app.ts`
- `apps/backend/src/config/env.ts`
- `apps/backend/src/modules/auth/auth.routes.ts`
- `apps/backend/tests/health.test.ts`
- `package-lock.json`
- `packages/shared/src/constants/index.ts`
- `packages/shared/src/index.ts`

### Untracked Files:
- `apps/backend/src/config/jwtKeyValidator.ts`
- `apps/backend/src/middleware/auth.middleware.ts`
- `apps/backend/src/middleware/csrf.middleware.ts`
- `apps/backend/src/modules/auth/auth.controller.ts`
- `apps/backend/src/modules/auth/auth.service.ts`
- `apps/backend/tests/auth.test.ts`
- `packages/shared/src/schemas/auth.schema.ts`
- `docs/phase-3/PHASE_3_2_1_AUTHENTICATION_CORE_REPORT.md`

---

## 9. Phase 3.2.1.1 Security Closeout & Hardening Verification

### 9.1 Refresh Cookie Prefix Correction & Verification
- **Issue Resolved:** The earlier implementation referenced the `__Host-` prefix while setting `Path=/api/v1/auth`. Per RFC 6265bis, `__Host-` cookies reject any path other than root (`Path=/`).
- **Correction:** The production cookie was updated to `__Secure-RefreshToken`.
- **Verified Emitted Header:**
  ```http
  Set-Cookie: __Secure-RefreshToken=...; Max-Age=604800; Path=/api/v1/auth; Expires=...; HttpOnly; Secure; SameSite=Strict
  ```
  Verified via test assertion that `Domain` is omitted, `Secure` is present, `HttpOnly` is present, `SameSite=Strict` is present, and `Path` is `/api/v1/auth`.
- **Logout Invalidation:** Calling `clearRefreshTokenCookie` emits:
  ```http
  Set-Cookie: __Secure-RefreshToken=; Path=/api/v1/auth; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; Secure; SameSite=Strict
  ```
  matching all security attributes.

### 9.2 MFA Login Boundary & Leakage Defense
- **Ordering of Operations:**
  1. Validate incoming login payload.
  2. Query user by email. If not found, execute Argon2id dummy hash verify and return generic `401 Unauthorized` (`INVALID_CREDENTIALS`).
  3. Check account active status and null password hash. If inactive or erased, execute dummy hash verify and return generic `401 Unauthorized`.
  4. Verify submitted plaintext password against stored Argon2id hash. If incorrect, return generic `401 Unauthorized`.
  5. **MFA Check:** Only after password verification succeeds is `user.mfa_enabled` evaluated. If `TRUE`, return HTTP `403 Forbidden` (`MFA_REQUIRED`).
- **Leakage Prevention:** Attackers submitting invalid credentials or probing nonexistent emails never learn whether an account has MFA enabled.
- **Session Isolation:** During any incomplete MFA attempt, zero access tokens are generated, zero refresh tokens are persisted to PostgreSQL, and zero cookies are set.

### 9.3 CSRF and Origin Protection Strategy
- **Protection Architecture:**
  - Modern browsers respect `SameSite=Strict`, which prevents the browser from attaching refresh cookies on cross-site requests.
  - Server-side CORS origin validation acts as a defense-in-depth barrier. Any request presenting an `Origin` header that does not match `env.CORS_ORIGIN` is rejected with `403 Forbidden` (`CORS_FORBIDDEN`) before route execution.
  - Non-browser clients (which omit `Origin`) are permitted.
  - Permissive wildcard CORS (`*`) with credentials is explicitly forbidden.

### 9.4 JWT Signing & Verification Hardening
- **Signature Algorithm:** Explicitly `HS256`.
- **Verification Allowlist:** Strict `algorithms: ['HS256']`. Unsigned tokens (`alg: none`) and algorithm confusion (`HS512`, `RS256`) are rejected with `401 INVALID_TOKEN`.
- **Secret Length:** `JWT_ACCESS_SECRET` enforced to minimum 32 characters via Zod. In production, startup checks prevent the application from running with default development secrets.
- **Claims Enforcement:** Issuer (`safe-exam-platform`) and audience (`safe-exam-api`) verified on every request.

### 9.5 Corrected Timing-Resistance Technical Context
- The dummy Argon2id verification mitigates timing-based account enumeration by equalizing CPU cycles for password verification across existing and non-existing accounts.
- Absolute claims regarding the elimination of all side channels have been corrected to reflect that database query optimization and network latency may exhibit minor differences outside the application process boundary.

### 9.6 Known Limitations & Future Phase Roadmap
1. **MFA Enrollment & Verification:** Full TOTP secret generation, QR code generation, and 6-digit TOTP verification token exchange are scheduled for Phase 3.2.2.
2. **Password Reset & Email Confirmation:** Account recovery and email verification workflows are scheduled for Phase 3.2.3.
3. **Database Migrations:** Phase 3.1 schema (migrations 001–010) remained completely untouched. No migration 011 was introduced.
4. **Runtime Principal:** Application connections strictly use the least-privileged `safe_exam_app` role.

---

## 10. Phase 3.2.1.2 Final Authentication Acceptance Verification

### 10.1 Cookie-Based CSRF & Origin Validation Guard
A dedicated middleware guard (`apps/backend/src/middleware/csrf.middleware.ts`, `verifyCookieOrigin`) protects state-changing cookie-authenticated endpoints (`POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`):
- **Origin Validation:** If `Origin` is present, it must exactly match the configured `env.CORS_ORIGIN` allowlist (`http://localhost:5173`). Untrusted origins and sibling subdomains (e.g., `http://attacker.localhost:5173`) are rejected with `403 Forbidden`.
- **Rejection of Null Origins:** `Origin: null` (generated by sandboxed iframes, file URLs, and privacy redirects) is explicitly rejected with `403 Forbidden` (`CSRF_FORBIDDEN`).
- **Referer Fallback:** If `Origin` is absent, the middleware parses the `Referer` header and verifies its origin against `env.CORS_ORIGIN`.
- **Strict Missing-Origin Policy:** If neither `Origin` nor `Referer` establishes a trusted origin and the request carries browser authentication cookies (`__Secure-RefreshToken` or `safe_exam_refresh_token`), the request is rejected with `403 CSRF_FORBIDDEN` ("Cookie-authenticated requests require a verified Origin or Referer header"). Missing `Origin` is never treated as an automatic bypass for cookie-authenticated browser traffic.
- **Programmatic Non-Browser Support:** Non-browser clients (e.g. mobile applications or CLI scripts) that carry zero authentication cookies and supply a refresh token in the JSON request body (`req.body.refresh_token`) are permitted to proceed directly to controller validation. Non-browser requests with neither cookies nor body tokens reach controller validation and receive `401 INVALID_REFRESH_TOKEN`.
- **Safe GET Endpoints:** Verified that `GET /api/v1/auth/me` and other GET routes contain no state-changing operations, session mutations, or token revocations.

### 10.2 Cryptographic JWT Signing-Key Strength & Entropy Validation
Implemented in `apps/backend/src/config/jwtKeyValidator.ts` and wired into startup environment validation in `apps/backend/src/config/env.ts`:
- **Cryptographic Entropy Requirement:** Production HS256 secrets (`JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`) must provide at least 256 bits (32 bytes) of decoded cryptographic entropy.
- **Encoding Support:** Supports `base64url` (RFC 4648), standard `base64`, hexadecimal (`hex`), and raw UTF-8 byte representations.
- **Prohibited Secrets in Production:** Default development placeholders (e.g., `development_access_secret_key_minimum_32_characters_long`), trivial human passphrases (`password`, `changeme`, `secret`), and low-entropy repeating sequences (e.g., `'a'.repeat(45)`) fail Shannon entropy validation and cause startup failure (`process.exit(1)`).
- **Recommended Key Generation:** Documented in configuration and schema error messages: `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`.

### 10.3 Authoritative PostgreSQL Role Revocation (Approach A)
- **Zero-Latency Dynamic Enforcement:** Implemented in `apps/backend/src/middleware/auth.middleware.ts` within `authenticate`.
- **Execution Mechanism:** During every authenticated request, `authenticate` queries PostgreSQL to verify account status (`is_active`) and session validity (`token_version`). By extending this query with `LEFT JOIN user_roles ur ON u.id = ur.user_id LEFT JOIN roles r ON ur.role_id = r.id` and `array_agg(r.name)`, the user's authoritative database roles are retrieved dynamically at zero additional database latency.
- **Immediate Revocation Verification:** Integration tests confirm that when an administrator deletes a role assignment from `public.user_roles` (`DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2;`), the very next request presented with the original access token is immediately rejected with `403 Forbidden` (`FORBIDDEN`, "Insufficient permissions for this resource") without requiring `token_version` bumps or user re-authentication.

### 10.4 Live Backend Health Check Execution
A live backend server process was started on port 4000 to verify actual runtime behavior:
- **Startup Log:**
  ```text
  > @safe-exam/backend@0.1.0 start
  > node dist/server.js

  Database connectivity established (role: safe_exam_app, latency: 45ms).
  =======================================================
  SafeExam Modular Monolith Backend listening on port 4000
  Environment: development
  Health Check: http://localhost:4000/api/v1/health
  =======================================================
  [2026-11-16T07:11:37.901Z] GET /api/v1/health 200 - 9ms
  ```
- **Live HTTP Request & Response:**
  ```http
  GET /api/v1/health HTTP/1.1
  Host: 127.0.0.1:4000

  HTTP/1.1 200 OK
  Content-Type: application/json; charset=utf-8
  Content-Length: 122

  {"status":"ok","timestamp":"2026-11-16T07:11:37.895Z","uptime":3.93,"version":"0.1.0","services":{"database":"connected"}}
  ```
- **Runtime Principal:** Confirmed connecting to PostgreSQL as `safe_exam_app` (least-privileged application user).
- **Clean Shutdown:** The process was terminated cleanly, releasing port 4000 with no lingering background processes.

### 10.5 Monorepo Quality Gate Verification Summary
| Check | Command | Result | Details |
|---|---|---|---|
| Code Formatting | `npm run format:check` | PASSED | 100% compliant with Prettier across monorepo |
| Code Linting | `npm run lint` | PASSED | 0 errors, 0 warnings across all workspaces |
| Type Checking | `npm run typecheck` | PASSED | 0 TypeScript errors across shared, backend, frontend |
| Unit & Integration Tests | `npm test` | PASSED | 11 test files, 124 tests passed (100% pass rate) |
| Production Build | `npm run build` | PASSED | Clean compilation across all 3 workspaces |
| Database Migrations | `npm run migrate` | PASSED | 0 migrations pending (canonical 001–010 baseline intact) |

### 10.6 Working Tree Baseline Integrity
- **Git Commit Baseline:** `a98daea` (`feat(db): complete phase 3.1 database baseline`).
- **Git Tag Baseline:** `phase-3.1-database-complete`.
- **Current Branch & HEAD:** `main` at commit `a98daea`.
- **Schema Migrations:** Migrations 001–010 remain strictly untouched. No database DDL or migrations were added.
- **Working Tree State:** **DIRTY / UNCOMMITTED** (not clean). All Phase 3.2 changes remain intentionally uncommitted in the local working tree awaiting explicit user review and baseline authorization. Zero Phase 3.2 commits or tags have been created.

---

## 11. Phase 3.2.1.3 Final JWT Configuration and Refresh Contract Reconciliation

### 11.1 Cryptographic JWT Signing-Key Validation Hardening
In response to the Phase 3.2.1.3 security review, statistical Shannon entropy checks were replaced with deterministic, mathematically sound canonical base64url validation in `apps/backend/src/config/jwtKeyValidator.ts` and `apps/backend/src/config/env.ts`:
1. **Canonical base64url Encoding (RFC 4648 Section 5):** The production signing key must be an unpadded base64url string matching `/^[A-Za-z0-9_-]+$/`. Standard base64 characters (`+`, `/`), trailing padding (`=`), whitespace, and punctuation are rejected.
2. **Key Material Length:** The base64url key is decoded to binary buffer (`Buffer.from(secret, 'base64url')`), enforcing a minimum decoded length of at least 32 bytes (256 bits). Undersized keys (< 32 bytes) are rejected.
3. **Malleability & Non-Canonical Padding Rejection:** Unused bits in the final base64url quantum must be strictly zero. The decoded buffer is re-encoded to base64url and compared against the original string (`decoded.toString('base64url') === secret`). Any discrepancy (non-zero unused padding bits or non-canonical representation) triggers immediate rejection.
4. **Prohibited Values:** Default development placeholders (e.g. `development_access_secret_key_minimum_32_characters_long`) and common passphrases are rejected in production.
5. **No Secret Leakage:** Validation failure messages and logs strictly report byte lengths or generic validation failure reasons, never logging or echoing raw secret values.
6. **Key Generation Command:** Documented in configuration, error messages, and reports:
   ```bash
   node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"
   ```

### 11.2 Refresh Secret Review & Opaque Token Architecture
- **Cryptographic Model:** In SafeExam's architecture, refresh tokens are **opaque 256-bit cryptographically secure pseudorandom values** generated via `crypto.randomBytes(32).toString('hex')`.
- **Database Storage:** Raw refresh tokens are never persisted in plaintext. PostgreSQL stores only their SHA-256 digest in `public.refresh_tokens.token_hash`.
- **Elimination of Unnecessary Secrets:** Because refresh tokens are opaque random strings stored in PostgreSQL and do not use JWT signing, the placeholder `JWT_REFRESH_SECRET` was identified as unnecessary and completely removed from `apps/backend/src/config/env.ts`, `apps/backend/.env.example`, and the root `.env.example`.

### 11.3 Refresh Token Transport Contract Reconciliation
- **Architectural Traceability:** A comprehensive review of Phase 2 architecture documents (`docs/phase-2/REST_API_SPECIFICATION.md` and `docs/phase-2/AUTHENTICATION_AND_AUTHORIZATION.md`) confirms that refresh tokens are specified to transmit **exclusively via hardened HTTP response cookies** (`__Secure-RefreshToken` in production or `safe_exam_refresh_token` in development; `Path=/api/v1/auth`, `HttpOnly`, `SameSite=Strict`, `Secure`). Native-client JSON-body fallback is not part of the approved Phase 2 architecture.
- **Contract Enforcement:**
  - Removed JSON-body refresh-token extraction from `apps/backend/src/modules/auth/auth.controller.ts` (`getRefreshTokenFromRequest`).
  - Refresh requests that provide tokens in the JSON body without cookies are rejected with `401 Unauthorized` (`INVALID_REFRESH_TOKEN`: *"Refresh token cookie is missing or malformed"*).
  - Rotated refresh tokens continue to be returned strictly via `Set-Cookie`.
- **Preservation of CSRF Controls:** All cookie-based CSRF protections in `apps/backend/src/middleware/csrf.middleware.ts` remain active:
  - Exact trusted `Origin` matching against `env.CORS_ORIGIN`.
  - Rejection of `Origin: null`.
  - Rejection of sibling subdomains (e.g., `http://attacker.localhost:5173`).
  - `Referer` fallback validation when `Origin` is absent.
  - Mandatory rejection of cookie-authenticated requests when both `Origin` and `Referer` are absent.

### 11.4 Monorepo Quality Gate & Verification Summary
| Verification Gate | Command | Result | Details |
|---|---|---|---|
| Code Formatting | `npm run format:check` | PASSED | 100% compliant with Prettier across entire monorepo |
| Code Linting | `npm run lint` | PASSED | 0 errors, 0 warnings across all workspaces |
| Type Checking | `npm run typecheck` | PASSED | 0 TypeScript errors across shared, backend, frontend |
| Unit & Integration Tests | `npm test` | PASSED | 11 test files, 124 tests passed (100% pass rate) |
| Production Build | `npm run build` | PASSED | Clean compilation across all 3 workspaces |
| Database Migrations | `npm run migrate` | PASSED | 0 migrations pending (canonical 001–010 baseline intact) |
| Live Health Endpoint | `curl http://127.0.0.1:4000/api/v1/health` | PASSED | HTTP 200 OK (role: `safe_exam_app`, latency: 36ms) |

### 11.5 Final Git State Reconciliation
- **Committed Phase 3.1 Database Baseline:** Commit `a98daea` (*"feat(db): complete phase 3.1 database baseline"*).
- **Baseline Git Tag:** `phase-3.1-database-complete` points to `a98daea`.
- **Current Branch & HEAD:** `main` at commit `a98daea`.
- **Phase 3.2.1 Status:** All Phase 3.2.1, 3.2.1.1, 3.2.1.2, and 3.2.1.3 files remain **uncommitted** in the local working tree.
- **Working Tree State:** **DIRTY / UNCOMMITTED** (not clean). No Phase 3.2 commit or tag has been created.
- **Database Migrations:** Phase 3.1 migrations 001–010 remain strictly untouched. No migration 011 was created.
