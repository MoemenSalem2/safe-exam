# SafeExam — Final Release Gate & Operational Readiness Audit

**Audit Role:** Senior Security Engineer & Release Manager  
**Audit Date:** 2026-11-30  
**Scope:** Complete pre-release verification of SafeExam following Phase 6.1, covering recording privacy boundaries, fail-closed DPO gate control, technical incident recovery, on-device proctoring model limitations, local production rehearsal posture, and full monorepo regression.

---

## 1. Executive Verdict

**VERDICT: `CONDITIONAL GO`**

SafeExam is **technically ready for controlled institutional User Acceptance Testing (UAT) and non-camera behavioral telemetry pilot operation** under its currently locked institutional privacy gate (`DISABLED_PENDING_DPO_APPROVAL`).

SafeExam is **NOT cleared for unconditional campus-wide production cutover or camera/proctoring activation** until the institutional governance approvals, university infrastructure cutover steps, and physical-hardware QA prerequisites listed in Section 9 are completed.

---

## 2. Verified Security Controls

Independent source inspection and test execution confirmed the following foundational security controls remain enforced without regression:

- **Authentication, Session Security & MFA:** Argon2id password hashing, issuer/audience-pinned JWT access tokens, HTTP-only refresh token cookies, AES-256-GCM TOTP secrets with recovery codes (`81/81` tests passing in [mfa.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/mfa.test.ts)), and database `token_version` / active-status checks in [auth.middleware.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/middleware/auth.middleware.ts).
- **Database Role Separation & Immutability:** Runtime pool connects strictly as least-privilege role `safe_exam_app` (`SELECT`, `INSERT`, `UPDATE`, `DELETE` on application tables; `UPDATE`, `DELETE`, `TRUNCATE` revoked on append-only audit tables `audit_logs`, `attempt_grade_history`, `video_playback_audits`, `recording_cleanup_audits`; zero `PUBLIC` or `safe_exam_unprivileged` grants on `technical_incidents`). Verified in both `safe_exam_postgres` and `safe_exam_prod_postgres`.
- **Origin & Header Hardening:** Express applies `helmet` (`contentSecurityPolicy` in production) and strict CORS allowlist rejecting untrusted browser origins (`403 CORS_FORBIDDEN` in [app.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/app.ts)). Production secrets validation in [env.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/env.ts) blocks startup if `NODE_ENV=production` is configured with weak/default passwords or missing 256-bit keys.
- **Zero Known Dependency Vulnerabilities:** `npm audit` and `npm audit --omit=dev` both reported `0 vulnerabilities` after all edits.

---

## 3. Recording Privacy Verification

Independent inspection of [app.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/app.ts), [media.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.routes.ts), [media.controller.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.controller.ts), [media.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.service.ts), [nginx.conf](file:///f:/work/Projects/safe%20exam/infrastructure/nginx/nginx.conf), and frontend pages confirmed server-side enforcement against student and instructor video access:

| Access Vector | STUDENT | INSTRUCTOR | ADMINISTRATOR / INTEGRITY_OFFICER | Verification Basis |
| :--- | :--- | :--- | :--- | :--- |
| `POST /api/v1/recordings/:id/playback-session` | Denied (`403`) | Denied (`403`) | Allowed (`201`, audited) | Service `verifyRecordingAccess` + [media-recording-lifecycle.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/media-recording-lifecycle.test.ts) |
| `GET /api/v1/recordings/:id/stream` (Bearer auth) | Denied (`403`) | Denied (`403`) | Allowed (`206`/`200` via ephemeral token) | `MediaController.streamRecording` pre-check + immutable `DENIED` audit |
| `GET /api/v1/recordings/:id/stream?token=...` (Token bound to student/instructor UID) | Denied (`403`) | Denied (`403`) | Allowed if DB role is Admin/Integrity Officer | `MediaService.resolveStreamFile` live PostgreSQL role lookup |
| `GET /api/v1/recordings/:id/download` | Denied (`403`) | Denied (`403`) | Requires explicit non-revoked `DOWNLOAD` grant | Service `verifyRecordingAccess` (`403 RECORDING_ACCESS_PROHIBITED`) |
| `POST /api/v1/admin/recordings/:id/grants` targeting student/instructor | Denied (`403`) | Denied (`403`) | Grantable only to Admin / Integrity Officer | `MediaService.grantRecordingAccess` DB role check |
| Direct storage / static route exposure | Blocked (no route/mount) | Blocked (no route/mount) | N/A | Inspected `app.ts`, `nginx.conf`, and `docker-compose.prod.yml` (`safe_exam_prod_media_vault` mounted only in backend at `chmod 700`) |
| Dual-mount parity (`/api/v1/recordings` & `/api/v1/admin/recordings`) | Identical `mediaRouter` | Identical `mediaRouter` | Identical `mediaRouter` | Verified [app.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/app.ts#L95-L96) |

- **Metadata Observation Note:** `GET /api/v1/recordings` (`listRecordings`) still permits instructors to query non-media JSON summaries (`recording_status`, `chunk_count`, `file_size_bytes`) for their own exams, while `GET /api/v1/recordings/:id` and `GET /api/v1/recordings/attempts/:attemptId` enforce `verifyRecordingAccess` (`403` for students and instructors). No video bytes, frame buffers, chunk contents, or stream URLs are accessible to students or instructors on any endpoint or in frontend UI ([AttemptInvestigationPage.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/src/pages/instructor/AttemptInvestigationPage.tsx)).
- **Normal Exam Capture:** [ExamTakingPage.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/src/pages/student/ExamTakingPage.tsx) no longer calls recording session creation or chunk upload APIs (`0` upload calls confirmed in [e2e-browser-proctoring-camera.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/e2e-browser-proctoring-camera.test.ts)).

---

## 4. DPO Gate Verification

Inspected [media.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.service.ts), [security.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/security/security.routes.ts), and all client references to `privacy_gate_approved` across `apps/frontend/src`:

- **Verified Default Locked State:** `MediaService.policyState` initializes with `privacy_gate_approved: false` (`DISABLED_PENDING_DPO_APPROVAL`). No development test switch, query parameter, `localStorage` flag, or environment variable overrides this lock in production or development runtimes.
- **Confirmed Inactive Hardware Capture While Locked:** When `privacy_gate_approved === false`, `useCameraDiagnostics` returns `CAMERA_NOT_CONFIGURED`, never requests `navigator.mediaDevices.getUserMedia`, never captures video/audio, never initializes `@mediapipe/tasks-vision` WASM or `.tflite` models, and transmits zero media payloads (verified in [cameraDiagnostics.test.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/tests/cameraDiagnostics.test.tsx) and [e2e-browser-proctoring-camera.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/e2e-browser-proctoring-camera.test.ts)).
- **Server-Side Authority:** Approval changes are restricted exclusively to `Role.ADMINISTRATOR` via `PUT /api/v1/admin/settings/retention` or `PUT /api/v1/recordings/policy`, requiring non-empty `lawful_basis_reference` and `dpia_reference` strings and writing immutable audit entries (`RECORDING_RETENTION_POLICY_UPDATED`).
- **Operational Observation on Volatility:** `this.policyState` is held in-process in `MediaService` rather than stored in a database configuration table. Restarting the backend resets the state fail-closed to `DISABLED_PENDING_DPO_APPROVAL`, and multi-replica horizontal scaling would not share runtime policy changes without persisting policy state to PostgreSQL.

---

## 5. Technical Incident Recovery Results

Verified end-to-end across [attempt.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/attempt/attempt.service.ts), [attempt.worker.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/attempt/attempt.worker.ts), [risk.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/risk/risk.service.ts), and [intelligent-proctoring-incidents.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/intelligent-proctoring-incidents.test.ts):

- **Server-Authoritative Timer & Answer Preservation:** Transitioning to `PAUSED_TECHNICAL_INCIDENT` snapshots `remaining_seconds_at_pause` on the server while keeping autosaved `attempt_answers` intact. On verified resumption, `expires_at` is recalculated server-side as `NOW() + remaining_seconds_at_pause`.
- **Anti-Abuse Bounds Enforced:**
  - Non-camera exams reject pause requests (`400 CAMERA_NOT_REQUIRED`).
  - Cumulative pause time is capped at `MAX_TECHNICAL_PAUSE_SECONDS = 900` seconds (`409 TECHNICAL_PAUSE_LIMIT_EXCEEDED`).
  - `AttemptAutoSubmitWorker.sweep()` finalizes paused attempts whose `technical_recovery_deadline_at` has elapsed (`AUTO_SUBMITTED` + `EXPIRED` incident status).
- **Client Attestation Honesty:** `resumeAttemptFromTechnicalIncident` rejects bare `{ preflight_verified: true }` (`400 DIAGNOSTIC_ATTESTATION_REQUIRED`) and requires `diagnostic_attestation` metrics or recent persisted `CAMERA_RECOVERED` telemetry. Audit records explicitly tag `verification_source` and `client_reported_only: true`, never misrepresenting client browser telemetry as hardware-signed cryptographic proof.
- **Zero Automated Penalty & Immutable Audit:** `CAMERA_DIAGNOSTIC` and `TECHNICAL_INCIDENT` events contribute `0.00` behavioral risk points (`CAMERA_TECHNICAL_DIAGNOSTIC_OBSERVED`). Instructor actions (`RESUME_ATTEMPT`, `EXTEND_BOUNDED_TIME` clamped 1–30 minutes, `ARRANGE_ALTERNATIVE`, `MARK_INCONCLUSIVE`) preserve prior event history and insert immutable `audit_logs` records.

---

## 6. Proctoring Model Limitations & Physical Validation Plan

Inspected [presenceAnalyzer.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/proctoring/presenceAnalyzer.ts) and [cameraDiagnostics.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/proctoring/cameraDiagnostics.ts):

- **Face Detector (`blaze_face_short_range.tflite`, BlazeFace via MediaPipe WASM):** Establishes only an approximate bounding-box face count (`0`, `1`, `>1`) inside the visible camera frame with `minDetectionConfidence: 0.5`. Emits `FACE_ABSENT` after `3` consecutive zero-face samples and `MULTIPLE_FACES` after `2` consecutive multi-face samples. Does **not** verify student identity, gaze direction, or head pose reliably across extreme angles.
- **Phone Detector (`efficientdet_lite0.tflite`, COCO `categoryAllowlist: ['cell phone']`):** Establishes only visual object-class likelihood inside the camera field of view. Requires `3` consecutive detections with confidence `>= 0.55` before emitting `PHONE_DETECTED`; scores in `[0.35, 0.55)` trigger an explicit `inconclusive: true` diagnostic instead of `PHONE_DETECTED`. **No accuracy percentages are claimed** because real-world precision/recall has not been measured on university cohorts.
- **Environmental & Visual Failure Modes:**
  - **False Negatives:** Devices held outside webcam FOV (below desk, behind laptop screen, out of frame), low camera resolution (`<480p`), extreme motion blur, or severe backlighting/underexposure.
  - **False Positives:** Calculators, e-readers, glossy ID cards, thick eyeglass cases, wall posters containing faces, or mirrors reflecting a secondary face/screen.
- **Chrome Extension Boundaries:** Browser pages run sandboxed and cannot verify external OS processes, virtual machines, secondary profiles, or unrelated browser tabs. The [safeexam-companion](file:///f:/work/Projects/safe%20exam/extensions/safeexam-companion/README.md) Manifest V3 prototype reports only scoped active-window metadata as advisory telemetry; **Enterprise-Managed Chrome policies (Option B)** remain required for institutional lockdown on university lab fleets.

### Physical-Device Validation Checklist (Execute Only After Controlled Institutional Approval)

Do **not** unlock the production privacy gate for this checklist; run in an isolated lab UAT environment after DPO test sign-off:

1. **Lighting Envelope Test:** Test bright daylight, warm desk lamp, and dim evening lighting; verify false `CAMERA_BLACK_OR_LOW_LIGHT` / `CAMERA_FROZEN_FRAME` pauses do not occur during normal posture shifts.
2. **Occlusion & Disconnection Drill:** Cover webcam lens for >12 seconds (`4` sample cycles), unplug USB webcam, verify `PAUSED_TECHNICAL_INCIDENT`, confirm saved answers persist, uncover/replug, verify `Reconnect & Verify Camera` restores exact remaining exam time.
3. **Face-Presence Edge Cases:** Test glasses, head-down note/scratchpad reading, and room poster in background; tune debounce/guidance if spurious `FACE_ABSENT` or `MULTIPLE_FACES` alerts occur.
4. **Handheld Phone Field-of-View Check:** Hold dark/bright smartphones at natural desk distance inside webcam FOV for >9 seconds (`>= 3` samples) and test non-phone objects (calculator, notebook, water bottle) to measure real false-positive rates before any pilot reliance.
5. **Browser CSP & WASM Check:** Verify `vision_wasm_internal.wasm` instantiates under NGINX TLS reverse proxy in Chromium and Edge (addressing CSP `'wasm-unsafe-eval'` if blocked).

---

## 7. Deployment Readiness & Production Rehearsal Inspection

Inspected `safeexam-prod-validation` containers, `.env.production`, [docker-compose.prod.yml](file:///f:/work/Projects/safe%20exam/infrastructure/docker/docker-compose.prod.yml), [nginx.conf](file:///f:/work/Projects/safe%20exam/infrastructure/nginx/nginx.conf), and `docs/deployment/`:

- **Database Separation & Migrations:** Development (`safe_exam_postgres` on host `127.0.0.1:5432`) and isolated production rehearsal (`safe_exam_prod_postgres` inside isolated bridge network `safe_exam_internal`) are completely separate. Both hold exact `001`–`014` migration state, `25` tables, updated `idx_one_active_attempt_per_student`, and least-privilege `safe_exam_app` grants.
- **Production Environment Hygiene:** `.env.production` uses `NODE_ENV=production`, `LOG_LEVEL=info`, 32-char PostgreSQL/Redis passwords, and 256-bit (43-char base64url) cryptographic keys with zero default development secret strings. Local rehearsal uses `CORS_ORIGIN=https://localhost` and local self-signed certs, so it demonstrates container topology and runtime hardening only—**it is not equivalent to live Vistula University production infrastructure**.
- **HTTPS & Security Headers (Live Verified on `https://localhost/`):**
  - `strict-transport-security: max-age=31536000; includeSubDomains`
  - `x-content-type-options: nosniff`, `x-frame-options: DENY`, `referrer-policy: strict-origin-when-cross-origin`
  - `permissions-policy: geolocation=(), payment=(), usb=(), camera=(self), microphone=(self)`
  - `content-security-policy: default-src 'self'; script-src 'self'; ...`
- **Container Privileges & Health:** `safe_exam_prod_backend` runs non-root (`uid=1001(safeexam) gid=1001(safeexam)`) and reports `200 {"status":"ok","services":{"database":"connected"}}`. `safe_exam_prod_frontend` is internal-only (`8080`, unexposed externally) behind `safe_exam_prod_proxy`, though its `nginx:1.27-alpine` image executes its master process as `uid=0(root)` internally.
- **Runbooks Available:** Backup, restore, monitoring, environment configuration, and handover documentation reside under `docs/deployment/` (note: [DATABASE_BACKUP_AND_RECOVERY.md](file:///f:/work/Projects/safe%20exam/docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md) text still references `001`–`013` / `24 tables` prior to Migration `014`).

---

## 8. Regression Results (Executed After All Changes)

All workspace checks ran directly against the clean post-Phase-6.1 codebase:

| Check / Suite | Scope | Actual Result | Notes |
| :--- | :--- | :--- | :--- |
| `npm run format:check` | Monorepo (`*.{ts,tsx,js,json,md}`) | **Passed** (`0` issues) | Clean Prettier formatting verified |
| `npm run lint` | Backend + Frontend ESLint | **Passed** (`0` errors, `2` warnings) | Warnings: unused `authService` in `e2e-browser-proctoring-camera.test.ts` & unused `IncidentClassification` in `intelligent-proctoring-incidents.test.ts` |
| `npm run typecheck` | Shared, Backend, Frontend (`tsc --noEmit`) | **Passed** (`0` errors) | Full strict TypeScript check |
| `npm run build` | Shared, Backend, Frontend (`vite build`) | **Passed** | Async `vision_bundle` emitted cleanly (`154.12 kB`) |
| `@safe-exam/backend` (`vitest run`) | 27 test files (API, DB, MFA, RBAC, Media, Playwright E2E) | **368 / 368 passed** (`0` failed, `0` skipped) | Duration: `140.08s` |
| `@safe-exam/frontend` (`vitest run`) | 16 test files (UI components, hooks, camera diagnostics) | **117 / 117 passed** (`0` failed, `0` skipped) | Duration: `17.52s` |
| `npm audit` & `npm audit --omit=dev` | Production & total workspace trees | **0 vulnerabilities** | Verified on both commands |

---

## 9. Outstanding Blockers & Non-Blocking Findings

### Blockers Before University Production Cutover
1. **Institutional / Legal Blocker — DPO & Senate Ratification:** GDPR Article 6(1) legal basis, Article 35 DPIA, retention rules, and privacy disclosures are unratified; `privacy_gate_approved` must stay `false` until formally approved.
2. **Infrastructure Cutover Blocker — Real Domain, CA Certificates & Managed Secrets:** Replace `https://localhost`, self-signed TLS certificates, and local `.env.production` values with Vistula University domain DNS, trusted CA certificates, real `CORS_ORIGIN`/`TRUSTED_PROXY_IPS`, and scheduled off-host encrypted database backups (`001`–`014` schema).
3. **Proctoring Prerequisites (Only If Camera Analytics Are Ever Enabled):**
   - Persist DPO `policyState` in PostgreSQL if multi-instance backend scaling or restart persistence of DPO approval is required.
   - Verify/add CSP `'wasm-unsafe-eval'` in [nginx.conf](file:///f:/work/Projects/safe%20exam/infrastructure/nginx/nginx.conf) so Chromium permits `vision_wasm_internal.wasm` instantiation over HTTPS when enabled.
   - Complete the physical webcam & phone validation checklist in Section 6.

### Non-Blocking Operational Cleanup Items
- Sync [DATABASE_BACKUP_AND_RECOVERY.md](file:///f:/work/Projects/safe%20exam/docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md) verification counts (`014` migrations / `25` tables).
- Optionally move `safe_exam_prod_frontend` from `nginx:1.27-alpine` to rootless `nginxinc/nginx-unprivileged` and remove the two unused import warnings in backend test files.

---

## 10. Operational Checklist for Vistula University Acceptance Test (UAT)

1. Confirm staging deployment runs `.env` with `NODE_ENV=production`, CA TLS certificate, university `CORS_ORIGIN`, and `npm audit --omit=dev` = `0`.
2. Run `node apps/backend/dist/config/migrator.js` and verify `14` rows in `_migrations` (`001`–`014`) and `25` tables under `safe_exam_app` least-privilege separation.
3. Confirm `/api/v1/health` returns `200` (`database: "connected"`) and `GET /api/v1/recordings/policy-status` returns `DISABLED_PENDING_DPO_APPROVAL` (`privacy_gate_approved: false`).
4. Verify RBAC accounts: enroll Administrator/Instructor MFA, verify Student cannot access Instructor/Admin or media endpoints, and verify Instructor cannot stream or download recordings.
5. Run one full non-camera UAT exam cycle (Author -> Publish -> Student Attempt + Behavioral Telemetry -> Manual Grading -> Publish Results -> Instructor Investigation View + Audit Integrity Verify) with a test cohort.
6. Confirm automated daily encrypted `pg_dump` backup + disposable restore drill executes cleanly against a separate staging database before onboarding live courses.
