# Non-Functional Requirements Specification

This document defines the non-functional requirements (NFRs), security controls, performance classifications, benchmark methodologies, and testing architecture for the Secure Smart Examination Platform.

---

## 1. Security Architecture and Defense-in-Depth Controls (NFR-SEC)

### 1.1 Defense-in-Depth Web Security Matrix

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        DEFENSE-IN-DEPTH WEB SECURITY ROLES                             │
├─────────────────────┬────────────────────────────────┬─────────────────────────────────┤
│ MECHANISM           │ PRIMARY THREAT MITIGATED       │ BOUNDARY & LIMITATION           │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ HttpOnly Cookies    │ Automated script-based token   │ Does NOT prevent XSS; attackers │
│                     │ theft via document.cookie      │ can still execute actions via XSS│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ SameSite=Strict     │ Cross-Site Request Forgery     │ Applies only to cookie-bearing  │
│                     │ (CSRF) on ambient requests     │ browser requests.               │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Secure Flag         │ Man-in-the-Middle (MitM) token │ Requires valid TLS certificates;│
│                     │ interception over plain HTTP   │ inactive on localhost dev.      │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ CORS Policies       │ Restricts browser cross-origin │ NOT an authorization control;   │
│                     │ reading of API responses       │ curl, Postman, & bots ignore it.│
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Authorization Guards│ Enforces RBAC, SQL ownership,  │ Server-side application logic   │
│ (RBAC / Ownership)  │ and granular stream/download   │ must authorize every request.   │
└─────────────────────┴────────────────────────────────┴─────────────────────────────────┘
```

### 1.2 Threat-to-Control Matrix

| Threat Description | Attack Vector | Engineering Security Control | Verification Method |
| :--- | :--- | :--- | :--- |
| **Credential Stuffing / Brute Force** | Automated dictionary attacks against `/api/auth/login`. | Express rate limiting: 5 req/min per IP/account; progressive delay. | Automated brute-force script testing 429 response. |
| **Offline Password Cracking** | Compromised database dump. | Memory-hard salted hashing via Argon2id (or bcrypt work factor >= 12). | Hash format unit tests. |
| **Token Theft via XSS** | Injected malicious script reading session storage. | Refresh tokens stored exclusively in `httpOnly` cookie; access tokens kept in memory. | Automated DOM security tests. |
| **Refresh Token Replay / Theft** | Stolen refresh token used to sustain unauthorized access. | Refresh token rotation on every use; token family invalidation upon reuse detection. | Replay simulation integration test. |
| **CSRF on State Mutations** | Malicious third-party site triggering exam answer save. | State-changing endpoints require Bearer JWT in `Authorization` header; `SameSite=Strict` on refresh. | Cross-origin POST test. |
| **Privilege Escalation at Signup**| Attacker injecting `role: "INSTRUCTOR"` into registration. | Registration endpoint strictly hardcoded to default to `STUDENT`. | Payload injection test. |
| **Unauthorized Media Download** | Instructor with stream permission attempting raw download. | Separate `recordings:download` permission check; download endpoint blocked by default. | RBAC permission test. |
| **Cross-Tenant Resource Tampering**| Instructor attempting to view or edit another instructor's exam/recording. | Server-side authorization in SQL queries: `WHERE id = $1 AND instructor_id = req.user.id`. | RBAC isolation test. |
| **Account Enumeration** | Timing or error discrepancies revealing enrolled emails. | Generic error messages on login, signup, and password reset endpoints. | Response diff comparison test. |
| **Media Parser Compromise** | Malformed media container exploiting parser buffer overflow. | Dedicated unprivileged user (`media-sandbox`), tmpfs, `--net=none`, 256MB RAM cap, 20s timeout, array args via `execFile`. | Parser exploit test / sandbox boundary test. |
| **Mid-Stream Playback Hijack** | Playback continues after instructor reassignment or token revocation. | Playback token evaluated on every HTTP Range request; Transactional Outbox pattern propagates invalidations to Redis; $\le 5$s unverified target under active invalidation; bounded by 60s TTL on partition; socket destroyed (`res.destroy()`); fail-closed on outage. | Mid-stream revocation integration test (`SEC-TEST-11`). |

---

## 2. Privacy and Data Protection by Design (NFR-PRIV)

### NFR-PRIV-001: Media Storage Isolation and Zero Database Blobs
- **Requirement:** Video and audio binaries must never reside inside PostgreSQL.
- **Specification:** Relational tables store metadata, checksums, and private storage references. Media containers reside in encrypted private storage (`LOCAL_DISK` outside web root or S3-compatible bucket) enforcing AES-256 at rest and TLS 1.3 in transit.

### NFR-PRIV-002: Clipboard Payload Secrecy
- **Requirement:** Clipboard monitoring must detect event intent without inspecting clipboard text.
- **Specification:** Event listeners intercept `copy`, `paste`, and `cut` occurrences, logging target question IDs. The `navigator.clipboard.readText()` API must never be invoked to harvest external text.

### NFR-PRIV-003: Purpose Limitation & Proposed Retention Windows
- **Requirement:** Recordings and telemetry logs must be subject to institutional retention and deletion policies.
- **Specification:** Audio/video files are proposed for automatic cryptographic purging 30–90 days post-exam finalization (pending university DPO policy sign-off), with legal hold overrides for active grade contestations.

---

## 3. Performance, Scalability, and Resource Classifications (NFR-PERF)

All numerical targets are classified into their engineering confidence tiers:

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        PERFORMANCE TARGET CLASSIFICATION                               │
├─────────────────────────┬──────────────────────────────┬───────────────────────────────┤
│    AGREED REQUIREMENT   │ PROPOSED ENGINEERING TARGET  │     UNVERIFIED ASSUMPTION     │
│   (Mandatory for UX)    │   (Subject to local tests)   │   (Requires lab validation)   │
├─────────────────────────┼──────────────────────────────┼───────────────────────────────┤
│ • Autosave response     │ • Autosave p95 < 200 ms      │ • MediaPipe CPU <= 15%        │
│   feedback < 500 ms     │ • Chunk upload p95 < 1000 ms │   on budget dual-core laptops │
│ • Token refresh < 300 ms│ • Initial exam load < 300 ms │ • WebGL acceleration on older │
│ • Zero media loss on    │ • Concurrent users: 100 on   │   integrated mobile GPUs      │
│   network drop          │   2 vCPU / 4GB RAM instance  │ • Universal container header  │
│                         │ • A/V start skew <= 200 ms;  │   behavior on obscure mobile  │
│                         │   duration delta <= 1000 ms; │   MediaRecorder builds        │
│                         │   drift <= 450 ms (15m target)│ • Strict 5-second revocation │
│                         │                              │   delay on lost cache messages│
└─────────────────────────┴──────────────────────────────┴───────────────────────────────┘
```

### 3.1 MediaRecorder and Upload Bandwidth Baselines
- Video: 640x480 resolution at 15 fps (VP8/H.264) $\approx 250–600\text{ kbps}$.
- Audio: Monophonic Opus at 64 kbps.
- Total Bandwidth Footprint: $\approx 350–700\text{ kbps}$ ($\approx 44–88\text{ KB/s}$).
- 10-second chunk size: $\approx 440–880\text{ KB}$. Upstream bandwidth requirements are modest and compatible with standard residential broadband connections ($\ge 1.5\text{ Mbps}$ uplink).

---

## 4. Reliability, Crash Recovery, and Fault Tolerance (NFR-REL)

### NFR-REL-001: Network Interruption Resilience
- **Requirement:** Transient Wi-Fi drops or network latency spikes must not cause data loss.
- **Specification:** The React client maintains an offline queue in `IndexedDB` / `LocalStorage`. Unacknowledged answers and video/audio chunks retry with exponential backoff. The UI renders clear sync state badges ("Saved", "Reconnecting...").

### NFR-REL-002: Crash Recovery and Session Continuity
- **Requirement:** Accidental browser closure, tab refresh, or OS reboot during an active attempt must not forfeit student work or previous video chunks.
- **Specification:** Re-authenticating and navigating to the exam URL within the valid window re-populates all persisted answers, resumes media chunking with a new segment index, and recalculates remaining time from the server's `expires_at` timestamp.

### NFR-REL-003: Two-Phase Upload Transaction Durability & Storage/DB Coordination
- **Requirement:** Media chunk uploads must maintain distributed consistency across independent failure domains (filesystem/object storage and PostgreSQL metadata) without relying on shared atomic transactions.
- **Specification:** The backend enforces a 7-step pipeline: streaming into temporary staging files (`.part`), durable write confirmation (`fsync` + parent directory `fsync` on POSIX filesystem / S3 PUT write ACK without ETag hash reliance), atomic rename/promotion, followed by PostgreSQL metadata transaction commit. HTTP 200 is returned strictly after the database commit succeeds. Identical duplicate chunks receive idempotent HTTP 200 acknowledgments; conflicting chunk indices receive HTTP 409 Conflict without overwriting previously accepted data. Exam attempt and recording lifecycles are decoupled; attempt submission does not trigger recording cleanup. A configurable post-exam grace period (`recording_finalization_grace_period_seconds`) permits client backlog flushes and stop-signal delivery. Active upload and finalization sessions maintain PostgreSQL leases (`lease_expires_at`). Cleanup workers execute under PostgreSQL distributed advisory locks (`pg_try_advisory_lock`), enforce a 2-hour grace period past lease expiration and attempt completion, and execute an immediate transactional double-check under lock prior to unlinking storage objects. All cleanup actions are audited in `recording_cleanup_audits`. Authorization outbox propagation guarantees at-least-once delivery with idempotent consumer handling and fail-closed Range streaming.

---

## 5. Comprehensive Quality Assurance and Testing Strategy

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                TESTING ARCHITECTURE                                    │
├─────────────────────┬────────────────────────────────┬─────────────────────────────────┤
│    TEST LEVEL       │          PRIMARY SCOPE         │         TOOLING & FOCUS         │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ 1. Unit Tests       │ Pure logic: Risk Scoring,      │ Vitest / Jest: 100% branch      │
│                     │ Grading engine, Checksums      │ coverage on risk formula        │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ 2. Integration Tests│ API controllers, Chunk upload, │ Supertest, Testcontainers/pg    │
│                     │ Storage driver, RBAC guards    │ Verify 401/403/409 error paths  │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ 3. Media Tests      │ A/V chunk concatenation,       │ FFprobe test runner, container  │
│                     │ Range requests, stream sync    │ bitstream integrity validator   │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ 4. Frontend Tests   │ UI rendering, timer sync,      │ React Testing Library           │
│                     │ recording badges, meters       │ Mock API & timer ticks          │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ 5. End-to-End Tests │ Full student/instructor flows, │ Playwright                      │
│                     │ camera/mic checks, submissions │ Headless browser automation     │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ 6. Security Tests   │ OWASP Top 10, IDOR, Download   │ OWASP ZAP, manual parameter     │
│                     │ permission checks, token replay│ tampering scripts               │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ 7. Performance Tests│ Autosave & chunk uploads under │ k6 / Artillery                  │
│                     │ concurrent student load        │ Measure p95, p99, error rate    │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ 8. Edge / Hardware  │ Camera/mic denial, disconnect, │ Browser DevTools throttling,    │
│    Fault Tests      │ battery drain, slow reconnect  │ mock network disconnects        │
└─────────────────────┴────────────────────────────────┴─────────────────────────────────┘
```
