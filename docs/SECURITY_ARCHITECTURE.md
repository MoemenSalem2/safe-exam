# System Security Architecture & Threat Model

## 1. Security-First Architecture & Engineering Controls Status
The **Secure Smart Examination Platform** operates under a zero-trust, defense-in-depth architecture. Security is an intrinsic property enforced across every tier: client runtime, network transport, application gateway, business logic, storage repository, and relational persistence.

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        SECURITY CONTROLS IMPLEMENTATION STATUS                         │
├─────────────────────┬────────────────────────────────┬─────────────────────────────────┤
│ ARCHITECTURAL TIER  │ DEFINED CONTROL                │ CURRENT ENGINEERING STATUS      │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Authentication      │ Argon2id password hashing      │ Specified; Requires Impl (Ph 3) │
│                     │ JWT + Refresh Token Rotation   │ Specified; Requires Impl (Ph 3) │
│                     │ Privileged MFA (TOTP)          │ Specified; Requires Impl (Ph 3) │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Authorization       │ RBAC + Resource-Ownership SQL  │ Specified; Requires Impl (Ph 3) │
│                     │ Stream vs. Download separation │ Specified; Requires Impl (Ph 6.5)│
│                     │ Playback-token dynamic revoke  │ Specified; Requires Impl (Ph 6.5)│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ API Protection      │ Zod Schema Validation & CORS   │ Specified; Requires Impl (Ph 3) │
│                     │ Rate Limiting & Size Caps      │ Specified; Requires Impl (Ph 3) │
│                     │ 7-Step Durable Upload Acks     │ Specified; Requires Impl (Ph 6.5)│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Media Protection    │ Server SHA-256 Verification    │ Specified; Requires Impl (Ph 6.5)│
│                     │ Fully Sandboxed Media Parser   │ Specified; Requires Impl (Ph 6.5)│
│                     │ Backend HTTP Range Proxy       │ Specified; Requires Impl (Ph 6.5)│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Persistence         │ Parameterized SQL queries      │ Specified; Requires Impl (Ph 3) │
│                     │ Restricted DB user privileges  │ Specified; Requires Impl (Ph 3) │
│                     │ Append-only audit architecture │ Specified; Requires Impl (Ph 3) │
└─────────────────────┴────────────────────────────────┴─────────────────────────────────┘
```

---

## 2. Comprehensive System Threat Model (STRIDE Methodology)

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              STRIDE THREAT MODEL SUMMARY                               │
├─────────────────────┬────────────────────────────────┬─────────────────────────────────┤
│ THREAT CATEGORY     │ POTENTIAL ATTACK VECTOR        │ MITIGATION & SECURITY CONTROL   │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Spoofing**        │ • Student impersonating peer   │ • Argon2id salted credentials   │
│                     │ • Forged telemetry payloads    │ • Cryptographic JWT (RS256/HS256)│
│                     │ • Stolen refresh tokens        │ • Refresh token rotation + reuse│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Tampering**       │ • Modifying exam answers       │ • Server-authoritative grading  │
│                     │ • Aligned clock tampering      │ • Server clock governs timers   │
│                     │ • Media chunk replacement      │ • Server-calculated SHA-256 hash│
│                     │ • Conflicting chunk injections │ • 409 Conflict reject on mismatch│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Repudiation**     │ • Student denies submitting    │ • Append-only database logs     │
│                     │ • Instructor denies overriding │ • Defensible audit trail with   │
│                     │   exam scores or downloading   │   IP, timestamp, and user context│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Information**     │ • Intercepting domestic audio  │ • Mandatory TLS 1.3 in transit  │
│ **Disclosure**      │ • Storing recordings in web root│ • Private storage isolation     │
│                     │ • Database dump exposure       │ • AES-256 encryption at rest    │
│                     │ • Unauthorized video streaming │ • Ephemeral signed tokens + RBAC│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Denial of**       │ • Flooding chunk uploads       │ • Strict rate limiting (express)│
│ **Service (DoS)**   │ • Exhausting server disk space │ • Max chunk/session size caps   │
│                     │ • Media parser buffer crashes  │ • Parser RAM/CPU caps + timeout │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Elevation of**    │ • Injected role: "INSTRUCTOR"  │ • Self-registration locked to   │
│ **Privilege**       │ • Downloading raw recordings   │   STUDENT role strictly         │
│                     │ • IDOR accessing foreign exams │ • Separate download permissions │
│                     │ • Shell injection via parser   │ • execFile with array arguments │
└─────────────────────┴────────────────────────────────┴─────────────────────────────────┘
```

---

## 3. Authentication Subsystem Hardening

### 3.1 Cryptographic Password Security
- **Algorithm:** Argon2id (Memory cost: 64 MB, Time cost: 3 iterations, Parallelism: 1).
- **Fallback Policy:** If native Windows compilation encounters build toolchain barriers during Phase 3 setup, `bcrypt` (work factor $\ge 12$) is designated as the pre-approved zero-risk fallback.
- **Salting:** Cryptographically random 16-byte salt per user.

### 3.2 Token Architecture and Token Family Rotation
1. **Access Tokens:** Stateless JWT containing `user_id`, `role`, and `session_id`. Signed with HMAC-SHA256 (256-bit secret) or asymmetric RSA/ECDSA. **Lifetime:** Strictly 15 minutes.
2. **Refresh Tokens & Family Rotation:** 256-bit cryptographically random tokens stored hashed in PostgreSQL. Stored in an `httpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/auth` cookie. Every refresh call consumes the old token and issues a new pair. If a revoked token is presented, the system flags a session hijack and revokes all tokens within that `family_id`.
3. **Multi-Factor Authentication (MFA) for Privileged Roles:** Instructors and administrators must configure Time-Based One-Time Passwords (TOTP / RFC 6238) via authenticator apps before accessing grade modification, recording playback, downloading, or deletion endpoints.

---

## 4. Authorization and Resource-Level Ownership Guards

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                          AUTHORIZATION LAYER SEPARATION                                │
├─────────────────────────┬──────────────────────────────┬───────────────────────────────┤
│ ROLE-BASED GUARD (RBAC) │ RESOURCE-LEVEL GUARD (OWASP) │ GRANULAR PERMISSION CHECKS    │
├─────────────────────────┼──────────────────────────────┼───────────────────────────────┤
│ • Validates token role  │ • Enforces resource ownership│ • Streaming vs. Download are  │
│   (STUDENT, INSTRUCTOR, │   in SQL query predicate:    │   strictly separated          │
│   ADMIN)                │   WHERE id = $1 AND          │ • Stream permission does NOT  │
│ • Rejects unauthorized  │   instructor_id = req.user.id│   grant download permission!  │
│   HTTP verb calls (403) │ • Blocks IDOR / BOLA attacks │ • Denied by default           │
└─────────────────────────┴──────────────────────────────┴───────────────────────────────┘
```

### 4.1 Strict Resource Scoping Rules
- **Students:** Restricted strictly to examinations they are enrolled in, and to attempts where `attempt.student_id == req.user.id`. Students have zero API access to video/audio playback endpoints.
- **Instructors:** Restricted strictly to examinations where `exam.instructor_id == req.user.id`. An instructor cannot view attempts, answers, or recordings belonging to courses taught by other faculty members.
- **Administrators:** Granted institutional oversight for compliance, audit reviews, and system maintenance, but subject to mandatory audit logging on every action.

### 4.2 Playback-Token Cryptographic Binding & Bounded Revocation Protocol
1. **Cryptographic Binding Tuple:**
   $$\text{PlaybackToken} = \text{Sign}\Big(\text{recording\_id}, \text{exam\_id}, \text{student\_id}, \text{user\_id}, \text{session\_id}, \text{client\_ip}, \text{user\_agent}, \text{auth\_version}, \text{exp}, \text{nonce}, \text{access\_type}\Big)$$
   - The token explicitly separates `access_type: 'STREAM'` from `access_type: 'DOWNLOAD'`. A stream token cannot invoke download endpoints.
2. **Authoritative Persistence & Transactional Outbox Propagation:**
   - PostgreSQL is the sole authoritative persistence layer for permissions and monotonic version counters (`users.token_version`, `exams.access_version`). Redis serves as an ephemeral read-through acceleration cache.
   - Any state change revoking access writes an invalidation event to `authorization_outbox` in the **same database transaction** as the permission change, eliminating distributed dual-write inconsistencies.
   - The platform provides **at-least-once delivery** (not exactly-once). An outbox event is marked processed (`processed_at = NOW()`) **strictly after** the invalidation operation successfully completes in Redis.
   - If an outbox worker crashes between executing the Redis invalidation and marking the outbox row processed, uncommitted rows remain `processed_at IS NULL` and are safely re-published upon worker recovery. Downstream consumers and cache scripts enforce idempotent processing and monotonic version checks (`payload.version`), safely discarding duplicate or out-of-order deliveries.
   - Retries apply exponential backoff ($\min(30\text{ s}, 2^{\text{retry\_count}} \times 500\text{ ms})$). After 10 consecutive failures, the row moves to Dead-Letter status (`FAILED_DLQ`) and triggers an urgent administrative alert.
   - To prevent race conditions where a slow database read of an older authorization version overwrites a fresher outbox invalidation, cache re-population executes an atomic Redis Lua script verifying that the fetched version is greater than or equal to any currently cached version.
3. **Bounded Revocation Enforcement & Cache Reconciliation:**
   - Active playback sessions are tracked in Redis (`playback_sessions:{session_id}`) alongside user/exam version counters (`auth_version`).
   - Revocation propagation is **bounded by active cache invalidation ($\le 100\text{ ms}$) and the client's HTTP Range polling interval**, targeting $\le 5\text{ seconds}$ under normal conditions (classified as an **unverified engineering target**). If invalidation messages are delayed or network-partitioned, delay is **guaranteed bounded by the fallback cache TTL ($60\text{ seconds}$)**.
   - **Active Stream Halting:** In-flight short Range transfers (< 512 KB) complete in milliseconds; for long-running streaming sockets, the server invokes `res.destroy()`. Subsequent Range requests fail with `HTTP 403 Forbidden`, starving the client player buffer.
   - **Fail-Closed Policy:** If Redis or the authorization cache is offline and PostgreSQL cannot confirm valid authorization within 500 ms, the proxy rejects requests with `HTTP 503` or `HTTP 403`, refusing to stream bytes without positive authorization.

---

## 5. API Protection, Media Parser Sandboxing & Durable Upload Security

### 5.1 API Input Validation & Defense
1. **Input Validation:** All incoming request bodies, query strings, and headers are parsed and sanitized using strict Zod schemas before reaching business logic controllers.
2. **SQL Injection Elimination:** 100% of database queries utilize parameterized prepared statements (`$1, $2, ...` via the `pg` driver).
3. **Cross-Site Scripting (XSS) Mitigation:** React's JSX auto-escaping sanitizes dynamic text rendering. Content Security Policy (CSP) headers disallow inline scripts.
4. **Cross-Site Request Forgery (CSRF) Mitigation:** API mutations (`POST`, `PUT`, `DELETE`) require a Bearer token in the `Authorization` header. State-changing requests cannot be triggered by ambient browser form posts.
5. **CORS Configuration:** Locked to the exact frontend origin domain. Wildcard `Access-Control-Allow-Origin: *` is rejected.

### 5.2 Storage and Relational Database Coordination (Non-Atomic Multi-Stage Durability)
1. **Non-Atomic Transaction Reality:** Private binary storage and PostgreSQL reside in separate failure domains. Consistency is coordinated via a multi-stage protocol: staging to ephemeral `.part` files, durability confirmation (`fsync` + parent directory `fsync` on POSIX filesystem / S3 PutObject write ACK), atomic rename, followed by relational commit in PostgreSQL.
2. **Crash Durability vs. Atomic Visibility:** Atomic rename visibility on POSIX does not equal crash durability without directory fsync. The platform enforces parent directory fsync on Linux/ext4/xfs where supported.
3. **Client SHA-256 Untrusted & ETag Reality:** The server independently calculates SHA-256 over received bytes. S3 `ETag` is not treated as a universal SHA-256 or MD5 hash; provider-supported checksums (`x-amz-checksum-sha256`) or server hashes are strictly required.
4. **Safe Deduplication & Conflict Prevention (No Overwrites):**
   - If chunk index already exists with identical server SHA-256: Return `HTTP 200 OK` (idempotent retry).
   - If chunk index already exists with different server SHA-256: Return `HTTP 409 Conflict`. **Previously accepted chunks are never overwritten**; security alert logged.
5. **Safe Orphan Cleanup, Lease Verification & Decoupled Lifecycles:**
   - Attempt submission (`SUBMITTED`/`AUTO_SUBMITTED`) closes student answers, but does NOT make recordings eligible for cleanup. The attempt and recording lifecycles are decoupled state machines.
   - A configurable grace period (`recording_finalization_grace_period_seconds`, default 300s) allows clients to stop capture, flush IndexedDB buffers, and dispatch an end-of-recording signal (`POST /api/recordings/:id/stop`) reporting `total_chunks_expected`.
   - Active uploads maintain a lease in PostgreSQL (`lease_expires_at`). Finalization acquires an exclusive row lock (`SELECT ... FOR UPDATE`), transitioning to `FINALIZING`.
   - Cleanup workers operate under a PostgreSQL distributed advisory lock (`pg_try_advisory_lock`), enforce a 2-hour safety grace window past lease expiration and attempt completion, and execute a **transactional double-check pattern under row lock** immediately prior to unlinking storage objects.
   - If automated finalization cannot recover, recordings enter `QUARANTINED_TECHNICAL_VALIDATION` with flag `RECOVERY_EXHAUSTED` for manual administrative review (force assembly, grace extension, or corruption marking). Technical recording failures never penalize students.
   - All deletions are logged in `recording_cleanup_audits`. Database records pointing to missing media are flagged `CORRUPT_METADATA_RECORD` and quarantined rather than pruned.

### 5.3 Fully Sandboxed Media Parser (`ffprobe`)
To prevent malicious media container exploits (buffer overflows, heap corruption, SSRF, or arbitrary code execution) from threatening host infrastructure:
1. **Dedicated Unprivileged OS User:** Executed strictly under an isolated user account (`media-sandbox`, no login shell, no sudo privileges).
2. **Filesystem Isolation:** Read-only root filesystem; isolated scratch volume on RAM-backed `tmpfs` containing only the target media file. Zero access to application code, `.env` files, database credentials, or permanent media archives.
3. **Complete Network Isolation:** Network namespace enforced with `--net=none`, blocking all outbound and inbound socket connections (eliminating SSRF and data exfiltration).
4. **Strict Resource Caps:** Memory limited to `256 MB` via cgroups/RLIMIT; CPU throttled; strict 20-second timeout terminating runaway processes with `SIGKILL`.
5. **No Shell Invocation:** Executed strictly via `child_process.execFile` with explicit argument arrays. Invoking shell interpreters (`sh -c`, `bash`, `cmd.exe`) is **strictly forbidden**, eliminating command injection vulnerabilities.
6. **Automatic Defensive Quarantine:** Any crash, segmentation fault (`SIGSEGV`), memory abort (`SIGABRT`), or non-zero exit code immediately marks the recording as **`QUARANTINED`** and notifies system administrators. Quarantined media cannot be streamed by instructors.

---

## 6. Database and Infrastructure Hardening

1. **Least-Privilege Database Accounts:**
   - The application connects using a restricted PostgreSQL role (`exam_app_user`) possessing only `SELECT`, `INSERT`, `UPDATE` permissions on operational tables.
   - Audit tables (`audit_logs`, `video_playback_audits`) grant **only `INSERT` and `SELECT`** to `exam_app_user`. `UPDATE` and `DELETE` are omitted from the SQL `GRANT` statement.
2. **Secrets Management:**
   - All cryptographic keys, database passwords, and storage secrets reside in protected environment variables (`.env`). Commit hooks prevent accidental version-control leaks.
3. **Dependency Scanning:**
   - Automated `npm audit` and vulnerability scanning integrated into CI pipelines to detect known Common Vulnerabilities and Exposures (CVEs).

---

## 7. Security Acceptance Criteria & Verification Tests

Prior to deployment, the security architecture must pass the following verifiable automated tests:

| Test Case ID | Vulnerability Targeted | Test Procedure | Acceptance Criteria |
| :--- | :--- | :--- | :--- |
| `SEC-TEST-01` | BOLA / IDOR (Video Stream) | Instructor A requests stream of Instructor B's exam recording. | Returns `HTTP 403 Forbidden`; security audit log recorded. |
| `SEC-TEST-02` | Unauthorized Playback | Student sends request to `/api/recordings/:id/stream`. | Returns `HTTP 403 Forbidden`; stream blocked. |
| `SEC-TEST-03` | Privilege Escalation | Signup payload includes `{"role": "INSTRUCTOR"}` or `"ADMIN"`. | Account created with role `STUDENT`; injected role ignored. |
| `SEC-TEST-04` | Download Separation | Instructor with `stream` permission requests raw download. | Returns `HTTP 403 Forbidden` (`DOWNLOAD_NOT_PERMITTED`). |
| `SEC-TEST-05` | Refresh Token Replay | Replays an already-consumed refresh token. | Returns `HTTP 401`; all tokens in `family_id` revoked. |
| `SEC-TEST-06` | Path Traversal | Upload specifies chunk index `../../etc/passwd`. | Validator rejects with `HTTP 400 Bad Request`. |
| `SEC-TEST-07` | Malformed Media Exploit | Attacker uploads crafted media with corrupt EBML header. | Parser rejects container; recording marked `QUARANTINED`. |
| `SEC-TEST-08` | SQL Injection | Injects `' OR 1=1 --` into exam search endpoint. | Prepared statement treats input as literal string; zero leakage. |
| `SEC-TEST-09` | Rate Limiting | Fuzzing tool executes 20 login attempts in 10 seconds. | Requests 6–20 throttled with `HTTP 429 Too Many Requests`. |
| `SEC-TEST-10` | Audit Log Protection | Direct application query attempts `DELETE FROM video_playback_audits`. | Fails at SQL grant level and cancels via rule; zero rows deleted. |
| `SEC-TEST-11` | Mid-Stream Token Revoke | Session revoked during active streaming; next HTTP Range sent. | Subsequent byte request returns `HTTP 403`; stream halts. |
| `SEC-TEST-12` | Chunk Conflict Detection| Client uploads chunk index $i$ with differing hash than existing. | Server rejects with `HTTP 409 Conflict`; existing chunk preserved. |
| `SEC-TEST-13` | Parser Network Sandbox | Malicious media container triggers network socket request. | Network call blocked by sandbox `--net=none`; process quarantined. |
