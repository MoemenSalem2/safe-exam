# SafeExam Phase 6.1 — Proctoring Capability Completion & Privacy Verification Report

**Date:** 2026-11-30  
**Scope:** Backend no-video-access enforcement, completed local camera & MediaPipe phone/face detection, extension feasibility & prototype, technical pause/resume attestation hardening, dual-database Migration `014` validation, and full regression verification.

---

## 1. Backend Media-Access Restrictions (`No-Video-Access` Policy)

### Explicit Policy Adjustment & Rationale
Previous archival governance endpoints in `apps/backend/src/modules/media/` permitted owning instructors to mint playback tokens (`POST /api/v1/recordings/:id/playback-session`), stream media (`GET /api/v1/recordings/:id/stream`), and hold `DOWNLOAD` grants (`GET /api/v1/recordings/:id/download`). Under SafeExam's strict student/instructor no-video requirement:

- **Students (`STUDENT`)** and **Instructors (`INSTRUCTOR`)** are categorically prohibited at both routing/controller and service layers ([media.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.routes.ts), [media.controller.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.controller.ts), [media.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.service.ts)) from:
  1. Creating recording playback sessions (`POST /api/v1/recordings/:id/playback-session` -> `403 RECORDING_ACCESS_PROHIBITED`).
  2. Streaming examination video (`GET /api/v1/recordings/:id/stream` -> `403 RECORDING_ACCESS_PROHIBITED`, enforced on Bearer identity AND DB role lookup inside `resolveStreamFile` even for crafted ephemeral playback tokens).
  3. Downloading examination video (`GET /api/v1/recordings/:id/download` -> `403 RECORDING_ACCESS_PROHIBITED`).
  4. Receiving explicit `STREAM` or `DOWNLOAD` access grants (`POST /api/v1/admin/recordings/:id/grants` -> `403 RECORDING_GRANT_PROHIBITED` when target user lacks `ADMINISTRATOR` or `INTEGRITY_OFFICER`).
- **Administrator & Integrity Officer Governance Preserved:** `ADMINISTRATOR` and `INTEGRITY_OFFICER` retain compliance/legal-hold/audit permissions (`video_playback_audits`, quarantine, retention purge, and audited admin access). Every denied student or instructor attempt records an immutable `DENIED` row in `video_playback_audits`.
- **Exam-Taking Capture Disabled:** Active student attempts (`ExamTakingPage.tsx`) no longer invoke chunk upload (`POST /api/v1/recordings/sessions` / `PUT /chunks`).

### API Integration Verification ([media-recording-lifecycle.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/media-recording-lifecycle.test.ts))
Verified all six negative access checks (`403`) across `studentToken`, `instructorToken`, `otherInstructorToken`, and crafted playback tokens bound to student/instructor user IDs, plus admin grant denial (`403`) and preserved administrator audit logs.

---

## 2. On-Device Camera Technical Diagnostics

### What Executes Locally in Browser Memory
Implemented in [cameraDiagnostics.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/proctoring/cameraDiagnostics.ts) and [useCameraDiagnostics.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/proctoring/useCameraDiagnostics.ts):

| Condition | Detection Mechanism | Debounce / Threshold | Resulting State |
| :--- | :--- | :--- | :--- |
| Privacy gate locked / not required | `policy.privacy_gate_approved !== true` check before any `getUserMedia` call | Immediate fail-closed | `CAMERA_NOT_CONFIGURED` |
| Permission denied | `NotAllowedError` / `PermissionDeniedError` | Immediate | `CAMERA_PERMISSION_DENIED` |
| Device missing / unplugged | `NotFoundError` / `DevicesNotFoundError` / missing video track | Immediate | `CAMERA_DEVICE_NOT_FOUND` |
| Stream interrupted / missing track | Missing track snapshot / other `getUserMedia` exceptions | Immediate | `CAMERA_STREAM_INTERRUPTED` |
| Track ended | `MediaStreamTrack.readyState === 'ended'` | Immediate | `CAMERA_TRACK_ENDED` |
| Track muted / disabled | `track.muted \|\| !track.enabled` | `4` consecutive checks | `CAMERA_TRACK_MUTED` |
| Missing / stale dimensions | `width <= 0 \|\| height <= 0 \|\| elapsed > 6000ms` | `4` consecutive checks | `CAMERA_NO_FRAMES` |
| Black or severe low-light frames | In-RAM ITU-R BT.601 luminance mean `< 16` | `4` consecutive samples | `CAMERA_BLACK_OR_LOW_LIGHT` |
| Covered / obscured uniform lens | In-RAM pixel luminance variance `< 18` | `4` consecutive samples | `CAMERA_OBSCURED_OR_UNCERTAIN` |
| Frozen hardware/virtual camera | 32-point luminance signature mean delta `< 0.75` (`computeSignatureDelta`) | `4` consecutive samples | `CAMERA_FROZEN_FRAME` |
| Stream restored | Healthy track + live dimensions + luminance/contrast + non-frozen delta | Single healthy verified sample | `CAMERA_RECOVERED` |

- **Zero Frame Egress:** Pixels are sampled solely from a 96x72 RAM `<canvas>` buffer and discarded after computing scalar statistics; zero frames are written to disk, `localStorage`, `IndexedDB`, or HTTP uploads.
- **Non-Punitive Classification:** Dark, obscured, or frozen images generate technical failure states (`CONFIRMED_TECHNICAL_FAILURE`) with **0 behavioral penalty points**.

---

## 3. Face Presence & Real On-Device Phone/Object Detection

### Evaluated & Integrated Model ([presenceAnalyzer.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/proctoring/presenceAnalyzer.ts))
- **Package & Runtime:** `@mediapipe/tasks-vision` v`1.2.3` (**Apache-2.0 License**, zero transitive npm dependencies, `0` `npm audit` findings).
- **Local Static Assets:** WebAssembly binaries hosted on-origin under `apps/frontend/public/mediapipe/wasm/` alongside Apache-2.0 TFLite models:
  - Face Presence: `blaze_face_short_range.tflite` (~230 KB, BlazeFace short-range detector, zero facial identity embeddings).
  - Secondary Device (Phone): `efficientdet_lite0.tflite` (~7.25 MB, EfficientDet-Lite0 COCO object detector scoped via `categoryAllowlist: ['cell phone']`).
- **Privacy Gate Enforcement:** Dynamically imported ONLY inside an active session when `privacy_gate_approved === true` AND `require_face_detection === true`. Remains completely unloaded and unexecuted under default `DISABLED_PENDING_DPO_APPROVAL`.
- **Consecutive Streaks & Inconclusive Thresholds (`ConsecutivePresenceTracker`):**
  - `FACE_ABSENT`: requires `>= 3` consecutive zero-face detections; single-sample absence is debounced cleanly.
  - `PHONE_DETECTED`: requires `>= 3` consecutive frames with confidence `>= 0.55`. Emits timestamp (`detectedAtIso`), scalar confidence, and uncertainty note—creating an advisory instructor review factor, never automated disqualification.
  - `INCONCLUSIVE`: scores in `[0.35, 0.55)` emit an inconclusive indicator (`inconclusive: true`) and reset the phone streak without raising `PHONE_DETECTED`.
- **Hardware & Boundary Limitations:**
  - Cannot detect phones held outside the camera's optical field of view, behind laptop lids, or under poor backlighting.
  - Browser `WebAssembly` support is required (`MediaPipeOnDeviceDetector` degrades explicitly to `UNAVAILABLE_IN_BROWSER` cleanly without fabricated alerts).
  - Real Chrome headless synthetic-camera execution (`--use-fake-device-for-media-stream`) verified WASM + `.tflite` loading, zero video upload, and on-device `CAMERA_DIAGNOSTIC` persistence ([e2e-browser-proctoring-camera.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/e2e-browser-proctoring-camera.test.ts)). Live physical USB webcam detection of an actual handheld mobile phone could not be executed in headless automation without physical camera hardware.

---

## 4. Chrome Extension Detection Feasibility & Prototype

Ordinary browser pages execute in an origin-isolated sandbox and cannot reliably enumerate external OS applications or installed Chrome extensions without covert fingerprinting (explicitly excluded).

### Option A vs Option B Comparison

| Criterion | Option A: Opt-In Companion Extension | Option B: Institution-Managed Chrome (MDM / Enterprise Policies) |
| :--- | :--- | :--- |
| **Detectable Information** | Scoped window tab counts / SafeExam origin presence (`tabs`), or if DPIA-approved, extension ID list (`management`). | Centrally enforced policy posture (`ExtensionInstallAllowlist`, `ExtensionInstallBlocklist`, `URLBlocklist`, Managed Guest Session). |
| **Permissions Required** | Minimum `tabs` + SafeExam `host_permissions` (prototype avoids `management` personal inventory access). | Browser enterprise policies applied via OS MDM (Intune, JAMF, Google Workspace Admin). |
| **Privacy Implications** | High sensitivity if `management` is enabled on personal BYOD laptops; low when restricted to SafeExam-origin `tabs` ping. | High privacy fit on university-owned lab or managed Chromebook devices; does not touch personal home computers. |
| **Bypass Limitations** | Moderate/weak on BYOD: users can disable extensions, switch Chrome profiles, or use VMs/external devices. | Strong on managed campus hardware (blocks profiles, DevTools, unauthorized extensions, and unapproved URLs). |
| **Student Notice** | Requires explicit consent banner, Chrome store listing disclosure, and opt-in agreement. | Institutional acceptable-use and testing-center workstation notice. |
| **Institutional Overhead** | Medium: web store review cycles, version rollout support across BYOD OS updates. | Low per-exam friction where campus/MDM-managed lab fleet exists; inapplicable to unmanaged BYOD. |

- **Recommendation:** **Option B (Enterprise-Managed Chrome on Managed Lab/Test Devices)** is the recommended primary control for high-stakes exams. For remote BYOD exams, rely primarily on server-authoritative assessment design, non-intrusive behavioral telemetry, and human review rather than claiming tamper-proof BYOD lockdown.
- **Minimal Prototype:** Implemented under [extensions/safeexam-companion/](file:///f:/work/Projects/safe%20exam/extensions/safeexam-companion/README.md) (`manifest.json`, `background.js`, `popup.html`) using strictly minimal `tabs` + origin-scoped `host_permissions`, explicitly treating extension signals as advisory telemetry only.

---

## 5. Technical Examination Pause, Server Attestation & Recovery Verification

### `preflight_verified` Trust Hardening
Inspected `resumeAttemptFromTechnicalIncident` in [attempt.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/attempt/attempt.service.ts). Previously, passing `{ preflight_verified: true }` sufficed to resume. Now:
- Bare `{ preflight_verified: true }` is rejected with `400 DIAGNOSTIC_ATTESTATION_REQUIRED`.
- Resume requires corroborating structured frame/track diagnostics (`diagnostic_attestation`: live `frame_width > 0`, `frame_height > 0`, `luminance_mean >= 16`, `variance >= 18`, `track_ready_state === 'live'`, `!track_muted`, fresh `observed_at <= 120s`) OR a recently ingested `CAMERA_RECOVERED` event in `attempt_events` after `paused_at`.
- Audit logs record `verification_source: 'CLIENT_TELEMETRY_ATTESTATION' | 'RECENT_CAMERA_RECOVERED_TELEMETRY'` with `client_reported_only: true`, acknowledging that browser telemetry is client-originated rather than hardware-cryptographically signed.

### Full State Machine & Invariants Verified ([intelligent-proctoring-incidents.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/intelligent-proctoring-incidents.test.ts))
1. **Non-camera exam guard:** Rejects pause with `400 CAMERA_NOT_REQUIRED`; student saves answers and submits cleanly.
2. **Pause & answer preservation:** Saves answers -> transitions to `PAUSED_TECHNICAL_INCIDENT` -> freezes server remaining seconds (verified via heartbeat) -> restores remaining seconds + preserves answers on verified reconnect.
3. **Zero penalty + incident separation:** Technical camera failures score `0.00` risk points (`CAMERA_TECHNICAL_DIAGNOSTIC_OBSERVED`) and preserve historical events after reconnect.
4. **Instructor review & bounded extension:** Unauthorized instructor/student resolution returns `403`; owning instructor resolution writes immutable `TECHNICAL_INCIDENT_RESOLVED` rows in `audit_logs`.
5. **Bounded pause window enforcement:** Over-budget cumulative pause (`> 900s`) returns `409 TECHNICAL_PAUSE_LIMIT_EXCEEDED`, and expired `technical_recovery_deadline_at` attempts are finalized by `sweepExpiredAttempts()`.

---

## 6. Migration 014 Verification Across Both Databases

Both running PostgreSQL instances were inspected without resetting or wiping either volume:
- **Development DB (`safe_exam_postgres` / `safe_exam_db`):** `014_intelligent_proctoring_and_incidents.sql` applied cleanly once (`25` public tables, updated `idx_one_active_attempt_per_student`, `safe_exam_app` DML grants, zero `PUBLIC` / `safe_exam_unprivileged` access).
- **Isolated Production Rehearsal DB (`safe_exam_prod_postgres` inside `safeexam-prod-validation`):** Updated backend & frontend images cleanly via `docker compose up -d --build --no-deps`, executed `node apps/backend/dist/config/migrator.js` inside `safe_exam_prod_backend`, and confirmed Migration `014` applied cleanly once with identical schema, constraints, indexes, and grants. HTTPS health on `https://localhost/api/v1/health` verified (`200 OK`).

---

## 7. Implementation Status Summary (Real Execution vs Schemas vs Future Work)

- **Actually Implemented & Executed:**
  - Backend RBAC enforcement blocking Student/Instructor recording playback, streaming, downloading, and grant issuance.
  - Multi-sample debounced local camera diagnostics (permission denied, device not found, ended, muted, missing frames, frozen frames, low light/black frames, obscured lens, recovery).
  - Real `@mediapipe/tasks-vision` WASM + local TFLite models (`blaze_face_short_range.tflite`, `efficientdet_lite0.tflite`) wired cleanly behind the fail-closed privacy gate, plus fake-camera headless Chromium E2E test execution.
  - Technical failure pause/recovery backend + UI state machine, server attestation check, bounded timeout worker, watermark overlay, and instructor incident resolution audit trail.
  - Option A minimal Chrome companion extension prototype (`extensions/safeexam-companion/`).
- **Synthetic / Mock Boundary:**
  - Track `ended`/`muted`, zero dimensions, dark/flat/frozen frames, multi-sample phone detections, and unlocked Chrome streams used synthetic pixel buffers, `ConsecutivePresenceTracker` fixtures, and Chromium `--use-fake-device-for-media-stream`. Real physical webcam + handheld phone visual detection accuracy in varied lighting remains subject to controlled institutional hardware QA once the DPO gate is formally approved.
- **Unchanged Institutional Dependencies:**
  - `privacy_gate_approved` remains `false` (`DISABLED_PENDING_DPO_APPROVAL`) pending institutional DPIA/DPO sign-off, explicit student notice ratification, and academic governance sign-off.
