# Security Threat Model & Vulnerability Analysis

**Document Version:** 2.0.0  
**Phase:** 2 — System Architecture & Detailed Design  
**Status:** Approved Architectural Specification Baseline  
**Classification:** Security Architecture & Threat Modeling  

---

## 1. Threat Modeling Methodology & Scope

This document specifies the comprehensive security threat model for the **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring**. The threat modeling process follows the **STRIDE** methodology (Spoofing, Tampering, Repudiation, Information Disclosure, Denial of Service, Elevation of Privilege) combined with qualitative **DREAD** risk scoring (Damage, Reproducibility, Exploitability, Affected Users, Discoverability).

### 1.1 Threat Actor Personas
1. **Unprepared Student (Opportunistic):** Seeks to exploit browser interfaces, tamper with local JavaScript clocks, switch tabs to browse answers, or disable behavioral telemetry without being caught.
2. **Technically Sophisticated Student (Targeted):** Uses web proxies (Burp Suite, OWASP ZAP), script automation, browser developer tools, modified client code, or manipulated network packets to forge answers, bypass timers, or spoof telemetry streams.
3. **Malicious External Attacker:** Has no valid institutional credentials; attempts credential stuffing, automated API fuzzing, denial of service, injection attacks, or media parser exploits.
4. **Compromised / Rogue Instructor:** Possesses valid staff credentials; attempts to view or download recordings of unassigned courses, tamper with grading logs, or access raw media without authorization.
5. **Privileged Insider / Rogue System Administrator:** Has infrastructure or database access; risks exfiltrating student surveillance media or attempting to alter audit tables by bypassing application controls.

### 1.2 System Trust Boundaries
- **TB-1 (Browser Boundary):** Separation between untrusted client execution (DOM, React, MediaPipe) and the public Internet.
- **TB-2 (Ingress Perimeter):** Reverse proxy / API gateway terminating TLS 1.3 and applying edge rate limiting before internal backend routing.
- **TB-3 (Application / Service Boundary):** In-process isolation between authenticated application modules (Auth, Exam, Telemetry, Risk, Media, Security).
- **TB-4 (Data Storage Boundary):** Internal private network separating the backend application from PostgreSQL, Redis, and the private disk vault.

---

## 2. Comprehensive 19-Vector Threat Analysis Matrix

The system explicitly identifies, analyzes, and mitigates nineteen critical attack vectors:

| Threat ID | Threat Vector | STRIDE Category | Primary Asset | Threat Actor | Residual Risk |
| :---: | :--- | :--- | :--- | :--- | :---: |
| **T-01** | Account Takeover / Credential Stuffing | Spoofing | User Identity & Auth Credentials | External Attacker | **LOW** |
| **T-02** | Vertical Privilege Escalation | Elevation of Privilege | RBAC Role Assignments | Malicious Student | **LOW** |
| **T-03** | Insecure Direct Object References (BOLA) | Information Disclosure | Exams, Attempts, Recordings | Student / Instructor | **LOW** |
| **T-04** | Session Hijacking & Token Theft | Spoofing | JWT Access & Refresh Tokens | External / Peer Attacker | **LOW** |
| **T-05** | Cross-Site Request Forgery (CSRF) | Tampering | State-Changing REST Endpoints | External Attacker | **LOW** |
| **T-06** | Cross-Site Scripting (Stored & Reflected) | Tampering / Info Disc | DOM Execution Context | Instructor / Student | **LOW** |
| **T-07** | SQL Injection | Tampering / Info Disc | PostgreSQL Database Engine | External / Student | **LOW** |
| **T-08** | Unauthorized Exam Answer Manipulation | Tampering | Student Attempt Answers | Malicious Student | **LOW** |
| **T-09** | Client Clock & Timer Manipulation | Tampering | Exam Duration & Deadlines | Malicious Student | **LOW** |
| **T-10** | Token Replay & Race Conditions | Tampering / Spoofing | Refresh Tokens & Submissions | Malicious Student | **LOW** |
| **T-11** | Behavioral Telemetry Spoofing | Tampering | Behavioral Event Stream | Tech Student | **MEDIUM** |
| **T-12** | Recording Chunk Tampering & Overwrites | Tampering | Media Chunk Files & Hashes | Malicious Student | **LOW** |
| **T-13** | Malicious Media Exploits (Parser Bombs) | Denial of Service / EoP | Media Sandbox & Backend Host | Tech Student | **LOW** |
| **T-14** | Unauthorized Media Playback & Download | Information Disclosure | Surveillance Video & Audio | Student / Instructor | **LOW** |
| **T-15** | Mid-Stream Revocation Race Conditions | Information Disclosure | Media Stream Chunks | Revoked Instructor | **LOW** |
| **T-16** | Unauthenticated Direct Storage Exposure | Information Disclosure | Private Storage Vault | External Attacker | **LOW** |
| **T-17** | Forensic Audit-Log Tampering | Repudiation | System Audit Trails | Rogue Admin / Attacker | **LOW** |
| **T-18** | Denial of Service / Resource Exhaustion | Denial of Service | API Availability & Disk Vault | External / Student | **LOW** |
| **T-19** | Insider Misuse & Bulk Exfiltration | Information Disclosure | Student Video Vault & DB | Rogue Staff / Admin | **MEDIUM** |

---

## 3. Detailed Threat Vector Specifications

### T-01: Account Takeover / Credential Stuffing & Password Spraying
- **STRIDE:** Spoofing
- **Target Asset:** User authentication credentials (`users` table).
- **Attack Path:** Attacker uses credential dumps from external breaches or automated wordlists against `POST /api/auth/login`.
- **Impact:** Unauthorized access to student exam attempts or instructor evaluation panels.
- **Preventive Controls:**
  - Password hashing via **Argon2id** (memory: 64MB, iterations: 3, parallelism: 4).
  - Rate limiting on `POST /api/auth/login`: strict 5 failed attempts per IP / account per 15-minute sliding window via Redis sliding-window log.
  - Enforced strong password policy: minimum 12 characters, uppercase, lowercase, numbers, and symbols.
  - Mandatory TOTP MFA for `INSTRUCTOR` and `ADMIN` roles.
- **Detective Controls:** Failed login threshold triggers `SECURITY_ALERT` in `audit_logs` and emits administrative alert.
- **Residual Risk:** **LOW**
- **Verification Test:** Rapidly submit 10 consecutive incorrect password attempts for a user; verify request 6 returns `HTTP 429 Too Many Requests` and account remains unlocked against brute force.

---

### T-02: Vertical Privilege Escalation
- **STRIDE:** Elevation of Privilege
- **Target Asset:** Role-Based Access Control (`user_roles` table, JWT claims).
- **Attack Path:** Attacker tampers with `POST /api/v1/auth/register` payload by adding `{"role": "ADMINISTRATOR"}` or attempts to modify role claims in JWT.
- **Impact:** Student gains administrative or instructor capabilities.
- **Preventive Controls:**
  - Registration endpoint hardcodes role assignment strictly to `STUDENT`; any client-supplied role parameter is discarded by Zod schema validation.
  - Role management restricted to dedicated `PUT /api/v1/users/:id/roles` requiring `ADMINISTRATOR` token and valid MFA.
  - JWT signed with asymmetric Ed25519; server verifies signature with public key.
- **Detective Controls:** Audit logging on all role modification endpoints.
- **Residual Risk:** **LOW**
- **Verification Test:** Send `POST /api/v1/auth/register` with `{"role": "ADMINISTRATOR"}`; query database and verify user is assigned `STUDENT` only.

---

### T-03: Insecure Direct Object References (BOLA / IDOR)
- **STRIDE:** Information Disclosure
- **Target Asset:** Exam questions, student attempts, behavioral scores, media recordings.
- **Attack Path:** Attacker modifies URL parameters (e.g., `GET /api/attempts/:id`) to request attempts or recordings belonging to another student.
- **Impact:** Breach of student privacy, leak of confidential exam questions or grading rubrics.
- **Preventive Controls:**
  - Mandatory Ownership Enforcement: Every data query joins against `student_id = req.user.id` or verifies instructor course assignment via `exams.created_by = req.user.id`.
  - Non-sequential UUIDv4 identifiers preventing sequential enumeration.
- **Detective Controls:** Access attempts with mismatched ownership log `IDOR_ATTEMPT` warning in `audit_logs`.
- **Residual Risk:** **LOW**
- **Verification Test:** Student A authenticates and requests `GET /api/attempts/:student_b_attempt_id`; verify server returns `HTTP 403 Forbidden` (or `404 Not Found`).

---

### T-04: Session Hijacking & Token Theft
- **STRIDE:** Spoofing
- **Target Asset:** User authentication sessions.
- **Attack Path:** Attacker intercepts tokens via MITM, steals cookies via XSS, or accesses tokens in local storage.
- **Impact:** Attacker impersonates the victim until session expiry.
- **Preventive Controls:**
  - Short-lived Access Token: 15-minute JWT stored in client memory (React state), never written to localStorage or IndexedDB.
  - Refresh Token stored in **`__Host-refresh_token`** cookie with `HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/api/auth`.
  - TLS 1.3 enforced with HTTP Strict Transport Security (HSTS, max-age: 31536000).
- **Detective Controls:** Anomalous client IP or User-Agent shifts on refresh trigger session termination.
- **Residual Risk:** **LOW**
- **Verification Test:** Attempt to access `document.cookie` in browser DevTools; verify `__Host-refresh_token` is inaccessible to JavaScript.

---

### T-05: Cross-Site Request Forgery (CSRF)
- **STRIDE:** Tampering
- **Target Asset:** State-changing REST endpoints.
- **Attack Path:** Attacker lures authenticated user to malicious website that triggers background POST/PUT requests to the examination platform.
- **Impact:** Unauthorized exam submission, account modification, or settings alteration.
- **Preventive Controls:**
  - Cookie security: Refresh token cookie uses `SameSite=Strict`.
  - Primary API endpoints require `Authorization: Bearer <access_token>` header; browsers do not attach custom headers on cross-site requests.
  - Custom header validation (`X-Requested-With: XMLHttpRequest` or strict `Origin` header checking).
- **Detective Controls:** Requests lacking expected origin or headers are rejected and logged.
- **Residual Risk:** **LOW**
- **Verification Test:** Submit HTML form from external origin targeting `/api/attempts/:id/submit`; verify browser blocks request or server rejects with `HTTP 401/403`.

---

### T-06: Cross-Site Scripting (Stored & Reflected XSS)
- **STRIDE:** Tampering / Information Disclosure
- **Target Asset:** Student / Instructor browser DOM execution context.
- **Attack Path:** Instructor inserts malicious `<script>` tags into exam question stems; student submits XSS payload in essay answers.
- **Impact:** Session token exfiltration, keylogging, or student interface disruption.
- **Preventive Controls:**
  - Content-Security-Policy (CSP) headers: `default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; object-src 'none';`.
  - All input sanitized using DOMPurify on client and strict server-side HTML entity encoding.
  - React JSX default context escaping for all rendered variables.
- **Detective Controls:** CSP violation reporting endpoint (`/api/csp-report`) logging anomalous script execution attempts.
- **Residual Risk:** **LOW**
- **Verification Test:** Submit question stem with `<script>alert('XSS')</script>`; verify text is escaped and renders as literal text without execution.

---

### T-07: SQL Injection
- **STRIDE:** Tampering / Information Disclosure
- **Target Asset:** PostgreSQL database tables and metadata.
- **Attack Path:** Attacker inputs `' OR 1=1 --` into search bars, login fields, or telemetry metadata.
- **Impact:** Complete database compromise, authentication bypass, data exfiltration.
- **Preventive Controls:**
  - 100% parameterized queries via PostgreSQL prepared statements (using `pg` driver or typed query builder).
  - Absolute prohibition of dynamic string concatenation in SQL queries.
  - Least-privilege PostgreSQL application user (`exam_app_user`) restricted from administrative catalog modifications.
- **Detective Controls:** Query parser syntax errors trigger database alerts.
- **Residual Risk:** **LOW**
- **Verification Test:** Send `POST /api/auth/login` with email `' OR 1=1 --`; verify query executes parameter binding literally and returns `HTTP 401 Unauthorized`.

---

### T-08: Unauthorized Exam Answer Manipulation
- **STRIDE:** Tampering
- **Target Asset:** `attempt_answers` table.
- **Attack Path:** Student attempts to modify answers after exam time expires, or submits answers for an attempt they do not own.
- **Impact:** Unfair exam scores and invalid assessment results.
- **Preventive Controls:**
  - Concurrency Lock & State Guard: `PUT /api/attempts/:id/answers/:questionId` executes under transaction with `SELECT status, server_end_time FROM exam_attempts WHERE id = $1 FOR UPDATE`.
  - Server rejects updates if `status != 'IN_PROGRESS'` or `NOW() > server_end_time`.
- **Detective Controls:** All answer modifications write to `attempt_answers` with server-authoritative `saved_at` timestamp.
- **Residual Risk:** **LOW**
- **Verification Test:** Send answer update request with valid token after `server_end_time`; verify server returns `HTTP 409 Conflict` (`EXAM_TIME_EXPIRED`).

---

### T-09: Client Clock & Timer Manipulation
- **STRIDE:** Tampering
- **Target Asset:** Exam attempt duration and deadlines.
- **Attack Path:** Student changes local machine clock backwards by 1 hour to bypass client-side countdown timer.
- **Impact:** Student attempts to take additional time beyond permitted duration.
- **Preventive Controls:**
  - Server-Authoritative Clocks: Exam start time (`server_start_time`) and deadline (`server_end_time`) are computed and stored exclusively by the PostgreSQL server using `NOW()`.
  - Client clock differences have zero effect on backend deadline enforcement.
  - Heartbeat synchronization calculates clock skew ($\Delta t$) and alerts if skew exceeds 5000 ms.
- **Detective Controls:** Automated server watchdog sweeps expire attempts where `NOW() > server_end_time + 15s`.
- **Residual Risk:** **LOW**
- **Verification Test:** Offset local operating system clock by -60 minutes; attempt to submit answer past authoritative `server_end_time`; verify rejection.

---

### T-10: Token Replay & Refresh Race Conditions
- **STRIDE:** Tampering / Spoofing
- **Target Asset:** Refresh token family integrity.
- **Attack Path:** Attacker intercepts an old refresh token and attempts to exchange it for a new access token, or submits concurrent refresh requests.
- **Impact:** Unauthorized session extension.
- **Preventive Controls:**
  - Strict Refresh Token Rotation: Every token refresh generates a new cryptographically random token and updates `token_hash`.
  - Token Family Reuse Detection: If an already-consumed refresh token is presented, the system flags token reuse, immediately invalidates the entire `family_id` in PostgreSQL and Redis, and terminates all active sessions for that user.
- **Detective Controls:** `REFRESH_TOKEN_REUSE_DETECTED` logged as critical security event in `audit_logs`.
- **Residual Risk:** **LOW**
- **Verification Test:** Issue refresh request using Token A (yielding Token B); replay Token A; verify server returns `HTTP 401` and subsequent requests with Token B are rejected.

---

### T-11: Behavioral Telemetry Spoofing & Suppression
- **STRIDE:** Tampering
- **Target Asset:** Behavioral event stream (`attempt_events`).
- **Attack Path:** Student blocks network requests to `/api/v1/attempts/:id/events` using ad-blockers or local proxies, or writes scripts to emit continuous synthetic heartbeats while browsing answers in another window.
- **Impact:** Subversion of anti-cheat telemetry and artificially deflated risk scores.
- **Architectural Context & Policy Boundaries:**
  - Browser telemetry is client-side code and inherently untrusted; the backend cannot verify honest client execution.
  - Telemetry feeds the **Universal Common Behavioral Risk Index** ($R_{\text{common}} = S_{\text{TAB}} + S_{\text{CLIP}} + S_{\text{TIME}} \in [0.00, 70.00]$), evaluated identically for all students under strict mathematical thresholds: LOW ($[0, 21)$), MEDIUM ($[21, 49)$), HIGH ($[49, 70]$).
  - MediaPipe BlazeFace performs face-presence and multiple-face detection in client RAM; it does **NOT** extract or store biometric templates. Facial recognition, emotion analysis, and voice recognition are strictly prohibited.
  - Camera observations are reported separately ($S_{\text{FACE}} \in [0, 30]$) with explicit coverage states (`AVAILABLE`, `EXEMPT`, `UNAVAILABLE`) and monitoring status (`MONITORED`, `NOT_MONITORED`).
  - Missing face events or camera dropouts are **NOT** proof of misconduct. Exempt or unavailable camera sessions are flagged as `NOT_MONITORED` with a mandatory non-punitive notice and contribute 0 points to the common score.
- **Preventive Controls:**
  - Monotonic Sequence Numbers: Telemetry events must have strictly sequential `seq_num`.
  - Heartbeat & Telemetry Stream Gap Watchdog: If answers are submitted while telemetry is missing for $> 45\text{ seconds}$, server synthesizes `TELEMETRY_STREAM_GAP` event.
  - Independent Media Recording: Video and audio recordings run on a separate media pipeline; gaps in telemetry are audited by the human instructor against actual video playback.
- **Detective Controls:**
  - The watchdog logs `TELEMETRY_STREAM_GAP` as an audit warning.
  - To prevent false accusations from network glitches, **stream gap events contribute 0 points to the mathematical risk formula ($S_k$)**.
- **Residual Risk:** **MEDIUM** (Local client is inherently untrusted; mitigated by video recording and human instructor review).
- **Verification Test:** Block `/api/v1/attempts/:id/events` while answering questions; verify attempt is flagged with `TELEMETRY_STREAM_GAP` in audit log without automated score inflation.

---

### T-12: Recording Chunk Tampering & Overwrites
- **STRIDE:** Tampering
- **Target Asset:** Uploaded video chunks (`recording_chunks`).
- **Attack Path:** Student attempts to overwrite an incriminating video chunk by re-uploading an index with different content, submits concurrent racing uploads, or uploads corrupt files.
- **Impact:** Corrupted forensic evidence or falsified video stream.
- **Preventive Controls:**
  - Pre-Transaction Streaming to Unique Staging Paths: Incoming chunk payload streams to `/vault/recordings/:id/staging/chunk_:index_:upload_uuid.part` (using server-generated UUID `crypto.randomUUID()`), completely outside database transactions or locks.
  - Authoritative Server Hashing: The server calculates SHA-256 on the fly as bytes stream to disk. Server-computed hash is the sole authoritative checksum for chunk integrity and conflict detection; client-supplied digest is diagnostic only (mismatch logs `DIAGNOSTIC_CHECKSUM_MISMATCH` but does not reject valid bytes).
  - Per-Chunk Concurrency Lock: Database transaction acquires `pg_advisory_xact_lock(hashtext(:recording_id::text), :chunk_index)`, serializing publication pre-check, rename, and SQL insertion.
  - Immutability & Conflict Detection: While holding the advisory lock, the server inspects database and storage state:
    - *Idempotent Retry:* Existing matching checksum returns `HTTP 200 OK` and unlinks staging file.
    - *Conflict:* Existing differing checksum rejects with `HTTP 409 Conflict` (preserving existing immutable chunk).
    - *Crash Recovery:* Orphan file on disk reconciled with missing database row.
  - POSIX filesystem durability & atomic publication: Verifies same-mount filesystem (with `EXDEV` cross-device copy/rename fallback), flushes file data (`fsync`), atomically renames to canonical `.chk` path, flushes parent directory, and commits relational metadata.
  - Coordinated Orphan Cleanup: Sweeper enforces active session guards, a mandatory 2-hour recovery grace period, and per-chunk advisory locking double-checks prior to unlinking.
  - Resilient against all 11 failure-injection scenarios documented in the recording specification matrix.
- **Detective Controls:** Checksum discrepancies between client header and server hash log `DIAGNOSTIC_CHECKSUM_MISMATCH` telemetry warnings; byte conflicts log `MEDIA_CHUNK_CONFLICT` security alerts.
- **Residual Risk:** **LOW**
- **Verification Test:** Upload chunk 3 with dummy content; re-upload chunk 3 with different bytes; verify server returns `HTTP 409 Conflict`.

---

### T-13: Malicious Media Exploits (Parser Bombs)
- **STRIDE:** Denial of Service / Elevation of Privilege
- **Target Asset:** Server host infrastructure, `ffmpeg`/`ffprobe` processes.
- **Attack Path:** Student uploads specially crafted WebM/Matroska or MP4 file with corrupt EBML tree designed to exploit memory vulnerabilities (buffer overflow, heap corruption) in media parsers.
- **Impact:** Server crash, memory corruption, or remote code execution.
- **Preventive Controls:**
  - Sandboxed Execution: `ffprobe` executed strictly under isolated unprivileged OS user (`media-sandbox`, no sudo, no login shell).
  - Containerization: `--net=none` (zero network access), read-only root filesystem, memory capped at 256MB, CPU capped at 50%.
  - Strict timeout: Process killed forcefully via `SIGKILL` after 10 seconds.
- **Detective Controls:** Non-zero exit code or timeout flags recording as `QUARANTINED_TECHNICAL_VALIDATION`.
- **Residual Risk:** **LOW**
- **Verification Test:** Feed an invalid, cyclic EBML chunk to the finalizer; verify parser terminates safely within timeout and recording is quarantined without crashing the host.

---

### T-14: Unauthorized Media Playback & Raw Download
- **STRIDE:** Information Disclosure
- **Target Asset:** Video and audio surveillance recordings.
- **Attack Path:** Student requests video stream; or instructor with basic view rights attempts to download the raw media file; or retention schedules fail to purge domestic surveillance footage.
- **Impact:** Severe violation of student privacy (domestic video leakage or excessive storage).
- **Personal Data Status & Legal Boundary:** Stored video and audio recordings relate to identified or identifiable students and constitute personal data under GDPR Article 4(1). They do NOT constitute special-category biometric data under Article 9(1) or Article 4(14) because the platform strictly prohibits processing for unique biometric identification (prohibiting facial recognition, biometric template extraction, voiceprints, speaker identification, and emotion recognition). Stored media requires strict vault isolation, parameterized retention schedules (any figures such as 90 days are strictly illustrative and unapproved defaults subject to institutional DPO and legal ratification), and no download rights by default. All data protection positions (Article 6 lawful basis, DPIA, student notice, retention periods) are designated as **PENDING FORMAL DPO AND LEGAL RATIFICATION**.
- **Preventive Controls:**
  - Complete Student Prohibition: Students have **zero** access to recording endpoints (`GET /api/v1/recordings/:id/stream` returns `HTTP 403 Forbidden`).
  - Separation of Capabilities: Distinct permissions for streaming (`recordings:stream`) and downloading (`recordings:download`). Download is denied by default and restricted to institution-level Admins with signed DPO justification.
  - Role Elevation for Retention & Legal Holds: Retention settings and legal hold toggles are strictly restricted to `ADMINISTRATOR` and `DPO` roles (instructors denied). DPO role does not grant media playback or download rights.
  - Ephemeral Playback Tokens: Streaming requires short-lived (60s) HMAC playback tokens validated per byte range.
  - Idempotent 3-Tier Deletion Lifecycle: Automated purging unlinks binary files, anonymizes metadata shell, and logs append-only verification records into `recording_cleanup_audits`.
- **Detective Controls:** Every video stream session and byte range request is logged in `video_playback_audits`. Every deletion is recorded in `recording_cleanup_audits`.
- **Residual Risk:** **LOW**
- **Verification Test:** Authenticate as Student; send `GET /api/v1/recordings/:id/stream`; verify rejection with `HTTP 403 Forbidden`. Authenticate as assigned Instructor; send `GET /api/v1/recordings/:id/download`; verify rejection with `HTTP 403 Forbidden`.

---

### T-15: Mid-Stream Revocation Race Conditions
- **STRIDE:** Information Disclosure
- **Target Asset:** Active video stream session.
- **Attack Path:** Instructor's course assignment is revoked while they are actively watching a student video; instructor continues issuing HTTP Range requests.
- **Impact:** Unauthorized video consumption post-revocation.
- **Preventive Controls:**
  - Transactional Outbox + Monotonic Redis Invalidation: Revocation transaction writes invalidation event to `authorization_outbox`. Worker immediately revokes cache in Redis.
  - Streaming pipeline validates token against Redis cache on byte-range requests; missing cache entry queries PostgreSQL with monotonic version check.
  - **Revocation Latency Bound:** The platform establishes an **UNVERIFIED engineering target** of revoking active streams within $\le 5.0\text{ seconds}$ (tested latency is currently unverified until Phase 6 integration benchmarks). Max worst-case staleness is strictly bounded by the **60-second fallback cache TTL**.
  - **Fail-Closed Semantics:** If Redis or PostgreSQL cannot be reached, authorization fails closed (`HTTP 503`/`403`) and underlying TCP sockets are destroyed (`res.destroy()`).
- **Detective Controls:** Stream termination logged in `video_playback_audits`.
- **Residual Risk:** **LOW**
- **Verification Test:** Start streaming video; invoke role revocation API; send next HTTP Range request; verify request returns `HTTP 403 Forbidden` and socket is destroyed.

---

### T-16: Unauthenticated Direct Storage Exposure
- **STRIDE:** Information Disclosure
- **Target Asset:** Raw recording storage volume (`/vault/recordings/`).
- **Attack Path:** Attacker probes public web server or misconfigured S3 bucket to download video files directly.
- **Impact:** Massive data breach of student video surveillance.
- **Preventive Controls:**
  - Private Vault Architecture: Storage directory is strictly outside web server document root (`/var/www`).
  - Reverse proxy blocks direct URL mapping to storage paths.
  - All access mediated exclusively through Node.js backend streaming controller with mandatory auth checks.
  - Zero public presigned URLs; all media piped through authenticated streaming proxy.
- **Detective Controls:** Web server logs monitored for 404/403 path traversal scans.
- **Residual Risk:** **LOW**
- **Verification Test:** Send direct HTTP request `GET /vault/recordings/test.webm`; verify web server returns `HTTP 404 Not Found`.

---

### T-17: Forensic Audit-Log Tampering
- **STRIDE:** Repudiation
- **Target Asset:** `audit_logs`, `video_playback_audits`, `attempt_events`.
- **Attack Path:** Rogue admin or attacker attempts `UPDATE` or `DELETE` on audit tables to cover illicit activity.
- **Impact:** Loss of forensic integrity; inability to investigate security breaches.
- **Preventive Controls:**
  - PostgreSQL Least-Privilege Grants: Application user granted `SELECT` and `INSERT` only; no `UPDATE` or `DELETE` grants on audit tables.
  - PostgreSQL Rules:
    ```sql
    CREATE RULE prevent_audit_delete AS ON DELETE TO audit_logs DO INSTEAD NOTHING;
    CREATE RULE prevent_audit_update AS ON UPDATE TO audit_logs DO INSTEAD NOTHING;
    ```
- **Detective Controls:** Trigger alerts on attempted write violations.
- **Residual Risk:** **LOW**
- **Verification Test:** Execute `DELETE FROM audit_logs WHERE id = '...'`; verify operation completes with 0 affected rows and records remain unchanged.

---

### T-18: Denial of Service / Resource Exhaustion
- **STRIDE:** Denial of Service
- **Target Asset:** Application memory, CPU, storage disk space.
- **Attack Path:** Attacker floods login with expensive Argon2id hashes, or uploads millions of video chunks to fill server disk.
- **Impact:** Platform outage, exam failure for all students.
- **Preventive Controls:**
  - Rate limiting: Login throttled to 5/15min; chunk uploads throttled to 30/min per attempt.
  - Pre-upload Quota Check: Chunk upload enforces per-exam max chunk ceiling ($N_{\text{max}} = \frac{T_{\text{exam}}}{10} \times 1.2$).
  - Storage quotas: Uploads rejected if available disk space drops below 10GB.
  - Orphan cleanup cron deletes abandoned chunks older than 24 hours.
- **Detective Controls:** Disk utilization and worker queue depth alerting via Prometheus/Grafana.
- **Residual Risk:** **LOW**
- **Verification Test:** Rapidly emit 50 chunk upload requests in 5 seconds; verify rate limiter halts requests with `HTTP 429 Too Many Requests`.

---

### T-19: Insider Misuse & Bulk Exfiltration
- **STRIDE:** Information Disclosure
- **Target Asset:** Complete student recording database and video files.
- **Attack Path:** System administrator directly clones disk volume or dumps database containing sensitive student surveillance.
- **Impact:** Systemic breach of student privacy under GDPR Art. 6 / Art. 9.
- **Preventive Controls:**
  - Transparent Data Encryption: Storage volume encrypted at rest using AES-256 (LUKS on Linux / dm-crypt).
  - Infrastructure Separation: Database credentials and volume encryption keys managed in dedicated secret manager.
  - Institutional DPIA and DPO dual-custody access policies.
  - Separation of privileges: Developers have zero access to production surveillance keys.
- **Detective Controls:** OS-level auditd logging for disk access and database export commands.
- **Residual Risk:** **MEDIUM** (Physical/cloud host access remains an inherent risk in all IT architectures; mitigated by encryption at rest and legal contracts).
- **Verification Test:** Inspect encrypted volume while unmounted; verify raw sectors are undecipherable without KMS keys.

---

## 4. Defense-in-Depth Architectural Enforcement

```
+-------------------------------------------------------------------------------+
| LAYER 1: NETWORK & PERIMETER                                                  |
|  - TLS 1.3 Strict, HSTS (max-age 1yr)                                         |
|  - Cloudflare / Nginx Rate Limiting (5 login/15min, 60 api/min)               |
|  - WAF Filtering (SQLi, XSS, Path Traversal)                                  |
+-------------------------------------------------------------------------------+
                                        |
+-------------------------------------------------------------------------------+
| LAYER 2: IDENTITY & ACCESS MANAGEMENT                                         |
|  - Argon2id Password Hashing (64MB, 3 iterations)                             |
|  - 15-Minute Asymmetric JWT (Ed25519) in RAM                                  |
|  - Rotating __Host- HttpOnly SameSite=Strict Refresh Cookies                  |
|  - Token Family Invalidation on Reuse                                         |
|  - Mandatory TOTP MFA for Instructors and Admins                              |
+-------------------------------------------------------------------------------+
                                        |
+-------------------------------------------------------------------------------+
| LAYER 3: APPLICATION LOGIC & BOUNDARIES                                       |
|  - Strict Input Validation via Zod Schemas                                    |
|  - Multi-Tenant Ownership Verification on Every Query (student_id / instructor)|
|  - Decoupled State Machines (Exam Attempt vs Recording vs Validation)        |
|  - Transactional Outbox + Redis Lua Monotonic Invalidation                    |
+-------------------------------------------------------------------------------+
                                        |
+-------------------------------------------------------------------------------+
| LAYER 4: MEDIA & STORAGE HARDENING                                            |
|  - Unprivileged Sandbox (media-sandbox, --net=none, 256MB RAM cap, 10s kill)  |
|  - SHA-256 Chunk Integrity Verification with 409 Conflict Detection          |
|  - Private Vault Outside Web Root, Zero Public Presigned URLs                |
|  - Strict Separation of Streaming vs Download Rights                          |
+-------------------------------------------------------------------------------+
                                        |
+-------------------------------------------------------------------------------+
| LAYER 5: DATABASE & FORENSIC AUDIT TRAILS                                     |
|  - Parameterized Queries 100% (No SQL Concat)                                |
|  - Least-Privilege SQL Grants (No UPDATE/DELETE on Audits)                    |
|  - PostgreSQL Append-Only Audit Rules & Role Separation                       |
|  - AES-256 Transparent Data Encryption at Rest                                |
+-------------------------------------------------------------------------------+
```

---

## 5. Security Testing & Verification Summary

All 19 threat mitigations are validated through automated integration tests and security verification suites:

| Test ID | Targeted Threat | Test Description | Success Criteria |
| :--- | :---: | :--- | :--- |
| `SEC-VAL-01` | T-01 | Rate limit 10 failed logins | Returns `HTTP 429` on 6th request. |
| `SEC-VAL-02` | T-02 | Role injection on registration | Role defaults strictly to `STUDENT`. |
| `SEC-VAL-03` | T-03 | Request peer student's attempt | Returns `HTTP 403 Forbidden`. |
| `SEC-VAL-04` | T-04 | JavaScript cookie access | `document.cookie` cannot read refresh token. |
| `SEC-VAL-05` | T-05 | Cross-origin POST without bearer token | Returns `HTTP 401 Unauthorized`. |
| `SEC-VAL-06` | T-06 | XSS payload injection in question stem | Stored and rendered as sanitized text. |
| `SEC-VAL-07` | T-07 | SQL injection `' OR 1=1 --` | Treated as literal string; query safe. |
| `SEC-VAL-08` | T-08 | Answer submission after deadline | Returns `HTTP 409 Conflict`. |
| `SEC-VAL-09` | T-09 | Client machine clock shifted backwards | Server rejects past authoritative deadline. |
| `SEC-VAL-10` | T-10 | Refresh token replay | Invalidates entire token family. |
| `SEC-VAL-11` | T-11 | Telemetry blocking during exam | Logs `TELEMETRY_STREAM_GAP` event. |
| `SEC-VAL-12` | T-12 | Duplicate chunk upload with different hash | Returns `HTTP 409 Conflict`. |
| `SEC-VAL-13` | T-13 | Corrupt EBML chunk parsed by `ffprobe` | Quarantines recording safely within 10s. |
| `SEC-VAL-14` | T-14 | Student requests recording stream | Returns `HTTP 403 Forbidden`. |
| `SEC-VAL-15` | T-15 | Stream byte range after role revocation | Revokes stream within 5 seconds. |
| `SEC-VAL-16` | T-16 | Direct HTTP request to `/vault/recordings` | Web server returns `HTTP 404 Not Found`. |
| `SEC-VAL-17` | T-17 | SQL `DELETE` query on `audit_logs` | Blocked by PostgreSQL rule (0 rows affected). |
| `SEC-VAL-18` | T-18 | Chunk upload flood exceeding quota | Returns `HTTP 429 Too Many Requests`. |
| `SEC-VAL-19` | T-19 | Access disk storage without decryption key | Raw encrypted volume unreadable. |
