# Authentication and Authorization Architecture

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 2 — System Architecture, Database Design & REST API Contracts  
**Document ID:** SEC-AUTH-01  
**Status:** Approved Architectural Baseline  

---

## 1. Authentication Architecture & Token Lifecycle

The platform enforces a state-of-the-art dual-token authentication model combining short-lived stateless JWT access tokens with cryptographically rotated refresh tokens:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              DUAL-TOKEN ARCHITECTURE                                   │
├──────────────────────────┬─────────────────────────────┬───────────────────────────────┤
│ TOKEN TYPE               │ STORAGE & CARRIER           │ LIFETIME & ROTATION POLICY    │
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┤
│ **Access Token (JWT)**   │ Volatile frontend memory    │ **15 minutes** (strictly      │
│                          │ (Authorization: Bearer)     │ stateless verification).      │
├──────────────────────────┼─────────────────────────────┼───────────────────────────────┤
│ **Refresh Token**        │ `__Host-refresh_token`      │ **7 days** (one-time use;     │
│                          │ HttpOnly, Secure, SameSite  │ rotated on every issuance).   │
└──────────────────────────┴─────────────────────────────┴───────────────────────────────┘
```

### 1.1 Access Token (JWT) Lifecycle
- **Payload Structure:**
  ```json
  {
    "sub": "e2b3c4d5-6a7b-8c9d-0e1f-2a3b4c5d6e7f",
    "email": "jan.kowalski@student.put.poznan.pl",
    "roles": ["STUDENT"],
    "token_version": 1,
    "session_id": "a9f4c2b1-...",
    "iat": 1795000000,
    "exp": 1795000900
  }
  ```
- **Signing Algorithm:** Asymmetric ECDSA (ES256) or HMAC-SHA256 using a high-entropy 256-bit server secret.
- **Client Storage:** Maintained strictly in JavaScript runtime memory (never written to `localStorage` or `sessionStorage` to eliminate token theft via Cross-Site Scripting).

### 1.2 Refresh Token Rotation and Reuse Detection
Refresh tokens follow RFC 6749 Section 6 security best practices:
1. **Cryptographic Randomness:** Tokens are 256-bit cryptographically secure pseudorandom strings (`crypto.randomBytes(32).toString('hex')`).
2. **Server-Side Hashing:** Raw refresh tokens are never persisted in plain text. PostgreSQL stores the SHA-256 digest in `refresh_tokens.token_hash`.
3. **Token Family Grouping:** Each login session initiates a unique `family_id`. Every `/api/v1/auth/refresh` exchange invalidates the incoming token (`is_revoked = TRUE`), creates a replacement token linked via `replaced_by`, and updates the browser cookie.
4. **Automatic Breach Invalidation:** If a consumed or revoked refresh token is presented to `/api/v1/auth/refresh`, the system detects an active token replay or session hijack:
   ```sql
   -- Security Breach Detection: Invalidate Entire Family Immediately
   UPDATE refresh_tokens 
   SET is_revoked = TRUE 
   WHERE family_id = $presented_family_id;
   ```
   All tokens belonging to that `family_id` are instantaneously revoked, logging an emergency audit event.

### 1.3 Cookie Hardening and CSRF Mitigation
Refresh tokens are transported exclusively via hardened HTTP response cookies:
- **Prefix:** `__Host-` prefix enforces that the cookie is secure, originates from the exact host domain, and has `Path=/api/v1/auth`.
- **Directives:** `HttpOnly; Secure; SameSite=Strict; Path=/api/v1/auth; Max-Age=604800`.
- **CSRF Defense:** State-changing API endpoints (`POST`, `PUT`, `DELETE`) require a Bearer token in the `Authorization` header. Browsers never attach Authorization headers to ambient cross-site requests, completely eliminating Cross-Site Request Forgery (CSRF).

### 1.4 Multi-Factor Authentication (MFA)
Instructors, Administrators, and Data Protection Officers must complete Time-Based One-Time Password (TOTP / RFC 6238) verification using an authenticator application (Google Authenticator, Aegis) before gaining access to:
- Examination publishing.
- Grade override.
- Recording playback and streaming proxy endpoints.
- Recording download elevation.
- Data retention and deletion controls.

---

## 2. Role-Based Access Control (RBAC) & Ownership Guards

The system enforces authorization across two distinct architectural layers:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                          AUTHORIZATION LAYER SEPARATION                                │
├─────────────────────────┬──────────────────────────────┬───────────────────────────────┤
│ ROLE-BASED GUARD (RBAC) │ RESOURCE-LEVEL GUARD (OWASP) │ CAPABILITY CHECK              │
├─────────────────────────┼──────────────────────────────┼───────────────────────────────┤
│ Validates global role   │ Enforces tenant ownership    │ Distinguishes specific action │
│ in JWT (`req.user.role`)│ in SQL query predicate:      │ permissions (e.g. Stream vs.  │
│                         │ `WHERE exam.instructor_id    │ Download).                    │
│                         │  = req.user.id`              │                               │
└─────────────────────────┴──────────────────────────────┴───────────────────────────────┘
```

### 2.1 Standard Platform Role Definitions
- **`STUDENT`:** Permitted to register, view assigned published exams, take timed attempts, autosave answers, submit attempts, stream client telemetry, and upload raw media chunks for their own attempt. **Zero access to playback, download, or recording administrative endpoints.**
- **`INSTRUCTOR`:** Permitted to author questions, publish owned exams, review student attempts for owned exams, inspect behavioral risk timelines, and stream recorded sessions of enrolled students within their own assigned courses (`exam.instructor_id = user.id`). Categorically denied raw video download, retention schedule modifications, legal hold toggles, manual media deletion, and system-wide audit log access.
- **`ADMINISTRATOR`:** Manages users, course enrollments, technical system parameters, institution-level retention bounds, and system audit logs. Administrative role **does not silently imply unrestricted media playback or download**; media streaming or download requires an explicit, audited assignment grant.
- **`DPO` (Data Protection Officer):** Institutional privacy officer responsible for GDPR compliance oversight, ratification of retention policies, management of legal holds, and inspection of privacy and cleanup audit logs. **CRITICAL POLICY INVARIANT: The DPO role DOES NOT automatically grant video playback or download access.** Any visual inspection of student domestic surveillance recordings by a DPO requires a separate, explicit access authorization bound to a documented investigation or formal subject access request, preventing administrative overreach.
- **`INTEGRITY_OFFICER` (Dean / Academic Board):** Specialized academic integrity officer presiding over formal student cheating disputes and appeals. May inspect attempt metadata, review risk timelines, manage legal holds, and request elevated download authorization for formal disciplinary hearings.

---

## 3. Governance vs. Recording Access Permission Matrix

To enforce the principle of least privilege and strict separation of duties, the platform rigorously decouples regulatory/retention governance from operational media access:

```
┌────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                               GOVERNANCE VS. RECORDING ACCESS PERMISSION MATRIX                        │
├───────────────────────────────┬─────────┬────────────┬─────────────┬─────────────┬─────────────────────┤
│ PERMISSION CAPABILITY         │ STUDENT │ INSTRUCTOR │ ADMIN (SYS) │ DPO         │ INTEGRITY OFFICER   │
├───────────────────────────────┼─────────┼────────────┼─────────────┼─────────────┼─────────────────────┤
│ Recording Metadata Access     │ ❌ Deny │ ✅ Own Exam│ ⚠️ Audited  │ ✅ Allowed  │ ✅ Assigned Case    │
│ (`recordings:metadata:view`)  │         │            │             │             │                     │
├───────────────────────────────┼─────────┼────────────┼─────────────┼─────────────┼─────────────────────┤
│ Recording Playback (Stream)   │ ❌ Deny │ ✅ Own Exam│ ❌ Deny *   │ ❌ Deny **  │ ⚠️ Case Assignment  │
│ (`recordings:stream`)         │         │            │             │             │                     │
├───────────────────────────────┼─────────┼────────────┼─────────────┼─────────────┼─────────────────────┤
│ Recording Download (Export)   │ ❌ Deny │ ❌ Deny    │ ❌ Deny     │ ❌ Deny **  │ ⚠️ Explicit Grant   │
│ (`recordings:download`)       │         │            │             │             │    (Dean/DPO Signed)│
├───────────────────────────────┼─────────┼────────────┼─────────────┼─────────────┼─────────────────────┤
│ Retention Configuration       │ ❌ Deny │ ❌ Deny    │ ⚠️ Bounded  │ ✅ Allowed  │ ❌ Deny             │
│ (`retention:config`)          │         │            │   by Policy │  (Ratifier) │                     │
├───────────────────────────────┼─────────┼────────────┼─────────────┼─────────────┼─────────────────────┤
│ Legal-Hold Creation & Release │ ❌ Deny │ ❌ Deny    │ ⚠️ With     │ ✅ Allowed  │ ✅ Allowed          │
│ (`legal_hold:manage`)         │         │            │   Justified │  (Appeals)  │  (Formal Dispute)   │
├───────────────────────────────┼─────────┼────────────┼─────────────┼─────────────┼─────────────────────┤
│ Deletion Authorization        │ ❌ Deny │ ❌ Deny    │ ⚠️ Policy   │ ⚠️ Multi-Sig│ ❌ Deny             │
│ (`recordings:delete`)         │         │            │   Purge Job │   Override  │                     │
├───────────────────────────────┼─────────┼────────────┼─────────────┼─────────────┼─────────────────────┤
│ Audit-Log Access              │ ❌ Deny │ ❌ Deny    │ ✅ System   │ ✅ Privacy  │ ⚠️ Case Audits Only │
│ (`audit:view`)                │         │            │    Audits   │    Audits   │                     │
└───────────────────────────────┴─────────┴────────────┴─────────────┴─────────────┴─────────────────────┘
*  System Administrators cannot stream media unless granted explicit emergency review capability recorded in audit_logs.
** The DPO role enforces privacy governance and retention compliance; it DOES NOT grant media consumption rights. Viewing or exporting domestic surveillance video requires a separate, explicit access grant bound to a formal grievance or legal mandate.
```

### 3.1 Strict Separation of Streaming and Download
- **Streaming Permission (`recordings:stream`):** Grants the ability to initialize an ephemeral HTML5 playback session and fetch Range slices via the backend proxy. Media bytes are decoded in browser RAM. Restricted to the assigned course instructor and specifically authorized investigators.
- **Download Permission (`recordings:download`):** Grants binary file export. Raw download permission is **denied by default** to all instructors, system administrators, and privacy officers to prevent sensitive student domestic video from leaking onto unmanaged personal workstations. Exporting media requires explicit dual-elevation (formal appeal ticket signed by Dean and DPO), persists a dedicated high-severity audit record, and issues an ephemeral download token bound to `access_type = 'DOWNLOAD'`.

---

## 4. Playback Token Binding & Bounded Revocation Protocol

### 4.1 Cryptographic Binding Tuple
When an authorized user initializes a playback session (`POST /api/v1/recordings/:id/playback-session`), the backend verifies permissions and issues an ephemeral token bound to an immutable tuple:
$$\text{PlaybackToken} = \text{Sign}\Big(\text{recording\_id}, \text{exam\_id}, \text{student\_id}, \text{user\_id}, \text{session\_id}, \text{client\_ip}, \text{user\_agent}, \text{auth\_version}, \text{exp}, \text{nonce}, \text{access\_type}\Big)$$
- `access_type`: Strictly distinguishes `'STREAM'` from `'DOWNLOAD'`. A stream token cannot invoke `/download`.
- `exp`: Maximum 15-minute token lifetime.
- `auth_version`: Bound to `exams.access_version` and `users.token_version`.

### 4.2 Revocation Triggers & Propagation Mechanics
Playback access is revoked upon:
1. **Course Reassignment:** Academic department reassigns exam instructor (`exam.instructor_id != req.user.id`).
2. **Administrative Revocation:** Dean, DPO, or Admin revokes an active grant.
3. **Account Suspension:** Reviewer's account is disabled or demoted.
4. **Recording State Change:** Recording placed in quarantine or marked deleted.

```mermaid
sequenceDiagram
    autonumber
    actor Admin as Academic Department
    participant DB as PostgreSQL Database
    participant Outbox as Outbox Dispatcher
    participant Redis as Redis Cache
    participant Proxy as Media Streaming Proxy
    actor Instructor as Revoked Instructor

    Admin->>DB: Reassign Exam Instructor (UPDATE exams SET instructor_id = $new, access_version = access_version + 1)
    DB->>DB: INSERT INTO authorization_outbox (event_type='EXAM_INSTRUCTOR_REASSIGNED', version)
    Note over DB: Committed in Single SQL Transaction

    Outbox->>DB: Drain Outbox (SELECT ... FOR UPDATE SKIP LOCKED)
    Outbox->>Redis: DEL playback_sessions & PUBLISH invalidation
    Outbox->>DB: UPDATE authorization_outbox SET processed_at = NOW()

    Instructor->>Proxy: GET /api/v1/recordings/:id/stream (Next Range Request: bytes=1048576-1572863)
    Proxy->>Redis: HGET playback_sessions:{session_id}
    Redis-->>Proxy: Key Deleted (Cache Miss)
    Proxy->>DB: Authoritative Verification (Timeout <= 500ms)
    DB-->>Proxy: Check Fails: instructor_id mismatch!
    Proxy->>Proxy: Destroy Active TCP Socket (res.destroy())
    Proxy-->>Instructor: HTTP 403 Forbidden (Buffer Halts)
```

### 4.3 Revocation Latency, Failure Domains & Fail-Closed Guarantees

The platform enforces explicit boundaries across its cache, persistence, and network transport layers:

1. **Target Latency vs. Tested Latency:**
   - **Target Revocation Latency:** $\le 5.0\text{ seconds}$ total propagation and socket termination. This represents an **UNVERIFIED engineering target**, NOT a tested or verified SLA.
   - **Tested Latency:** Untested in code at Phase 2 design baseline. Empirical benchmarking is scheduled for Phase 6.5 and Phase 8 under simulated network load.
2. **Cache Invalidation Propagation:**
   - Database mutations write invalidation rows into `authorization_outbox` in the same SQL transaction as the permission change.
   - The outbox worker polls `authorization_outbox` every 500 ms and delivers invalidations to Redis via Pub/Sub and atomic key deletion (`DEL playback_sessions:{session_id}`).
3. **Maximum Cache Staleness:**
   - If Redis Pub/Sub messages are dropped or the outbox worker encounters processing delays, unauthorized stream continuation is strictly bounded by the **60-second fallback cache TTL**.
4. **Active HTTP Range Slicing & Termination:**
   - Standard browser HTML5 video players request media in 256KB–1MB byte slices every 1–3 seconds.
   - On each Range request, the proxy verifies permissions against Redis. Revocation immediately invokes `res.destroy()`, severing the underlying TCP connection and halting video playback.
5. **Redis Failure Behavior:**
   - If Redis is down, partitioned, or unresponsive, the streaming proxy falls back directly to PostgreSQL under `READ COMMITTED` isolation, executing a monotonic version check against `token_version`.
6. **PostgreSQL Failure Behavior & Fail-Closed Rule:**
   - If PostgreSQL is also unavailable or the query exceeds a strict 500 ms timeout, **AUTHORIZATION FAILS CLOSED**.
   - The proxy immediately halts streaming and returns `HTTP 503 Service Unavailable` or `HTTP 403 Forbidden`. The platform strictly prohibits transmitting video bytes when authorization cannot be positively verified.

---

## 5. Negative Authorization Test Scenarios

The authorization subsystem is verified against three mandatory negative test cases:

### Scenario 1: Cross-Tenant Instructor Access Attempt (IDOR / BOLA)
- **Actor:** Instructor B (`user_id: 2222-bbbb`).
- **Target:** Exam attempt #1 belonging to Course CS501 owned by Instructor A (`instructor_id: 1111-aaaa`).
- **Action:** Instructor B submits `GET /api/v1/instructor/attempts/attempt-001/investigation`.
- **System Defense:**
  ```sql
  SELECT a.id FROM exam_attempts a 
  JOIN exams e ON a.exam_id = e.id 
  WHERE a.id = $attempt_id AND e.instructor_id = $req_user_id;
  ```
  Query returns zero rows.
- **Outcome:** Controller returns `HTTP 403 Forbidden` (`INSUFFICIENT_RESOURCE_PRIVILEGE`). High-priority security alert logged in `audit_logs`.

### Scenario 2: Student Attempting Peer Recording Playback
- **Actor:** Student A (`user_id: 3333-cccc`).
- **Target:** Video recording for Student B (`student_id: 4444-dddd`).
- **Action:** Student A submits `POST /api/v1/recordings/rec-002/playback-session`.
- **System Defense:** RBAC guard intercepts request: `req.user.roles` contains only `STUDENT`. Playback endpoint requires `recordings:stream` capability, which is strictly denied to students.
- **Outcome:** Request rejected at router middleware with `HTTP 403 Forbidden` before querying database or storage vault.

### Scenario 3: Instructor Attempting Raw Video Download
- **Actor:** Instructor A (`user_id: 1111-aaaa`, authorized owner of exam).
- **Target:** Raw video download endpoint `GET /api/v1/recordings/rec-001/download`.
- **Action:** Instructor A attempts direct download of student recording.
- **System Defense:** Route middleware checks for `recordings:download` capability. While Instructor A possesses `recordings:stream`, `recordings:download` is absent.
- **Outcome:** Returns `HTTP 403 Forbidden` (`DOWNLOAD_CAPABILITY_REQUIRED`). Instructions display message indicating that raw media download requires Dean/DPO elevation. An unauthorized download attempt is persisted to `video_playback_audits`.