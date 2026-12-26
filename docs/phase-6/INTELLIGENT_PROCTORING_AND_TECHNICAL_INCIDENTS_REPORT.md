# SafeExam Phase 6 — Intelligent Proctoring & Technical Incident Management Report

## 1. Executive Summary

SafeExam's behavioral telemetry, risk scoring, examination lifecycle, and instructor investigation pipeline have been extended into a privacy-preserving intelligent proctoring and technical incident management architecture under Migration `014_intelligent_proctoring_and_incidents.sql`.

Key architectural guarantees preserved and enforced:

- **Zero Raw Video or Audio Access:** Neither students nor instructors can access recorded examination video. All video diagnostics run strictly on-device in browser memory (`<canvas>` / `MediaStreamTrack`), and raw frames/audio are never uploaded or persisted. Only structured telemetry events, camera diagnostic states, timestamps, and probabilistic confidence/uncertainty metrics are transmitted.
- **Fail-Closed Institutional Privacy Gate (`DISABLED_PENDING_DPO_APPROVAL`):** By default (`privacy_gate_approved = false`), client hooks (`useCameraDiagnostics`) never call `navigator.mediaDevices.getUserMedia`, never run local face/device detection, and clearly display institutional gate status to both students and instructors.
- **Non-Punitive Separation of Technical Failures vs Behavioral Signals:** Confirmed technical camera interruptions (`CAMERA_TECHNICAL_FAILURE`) assign **0 penalty points** in the deterministic risk engine (`RiskService`), while browser focus/visibility/fullscreen interruptions remain explainably attributed without automated disciplinary adjudication.
- **Bounded Technical Pause & Answer Preservation:** Sustained camera failures on camera-required exams save pending responses, pause the server-authoritative timer (`PAUSED_TECHNICAL_INCIDENT`) within a strict cumulative cap (`MAX_TECHNICAL_PAUSE_SECONDS = 900` seconds), allow reconnection + preflight verification, and sweep expired recovery deadlines via `AttemptAutoSubmitWorker`.

---

## 2. Implemented Changes Across Stack

### 2.1 Database Migration & Shared Contracts

- **[`014_intelligent_proctoring_and_incidents.sql`](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/014_intelligent_proctoring_and_incidents.sql):**
  - Added optional `exams.require_fullscreen BOOLEAN NOT NULL DEFAULT FALSE`.
  - Extended `exam_attempts` with `PAUSED_TECHNICAL_INCIDENT` status, `paused_at`, `remaining_seconds_at_pause`, `total_paused_seconds`, `pause_reason`, `technical_recovery_deadline_at`, and `alternative_assessment_arranged`.
  - Updated partial unique index `idx_one_active_attempt_per_student` to cover `WHERE status IN ('IN_PROGRESS', 'PAUSED_TECHNICAL_INCIDENT')`.
  - Expanded `attempt_events` allowlist with `FULLSCREEN_EXIT`, `FULLSCREEN_ENTER`, `PHONE_DETECTED`, `CAMERA_DIAGNOSTIC`, `TECHNICAL_INCIDENT`, `PAUSE_ATTEMPT`, and `RESUME_ATTEMPT`.
  - Created `technical_incidents` table with least-privilege `safe_exam_app` DML grants and `safe_exam_unprivileged` revocation.
- **`@safe-exam/shared` ([enums.ts](file:///f:/work/Projects/safe%20exam/packages/shared/src/types/enums.ts), [telemetry.schema.ts](file:///f:/work/Projects/safe%20exam/packages/shared/src/schemas/telemetry.schema.ts), [attempt.schema.ts](file:///f:/work/Projects/safe%20exam/packages/shared/src/schemas/attempt.schema.ts), [exam.schema.ts](file:///f:/work/Projects/safe%20exam/packages/shared/src/schemas/exam.schema.ts), [constants/index.ts](file:///f:/work/Projects/safe%20exam/packages/shared/src/constants/index.ts)):**
  - Strict Zod `.strict()` telemetry metadata allowlist (`event_source`, `visibility_state`, `fullscreen_active`, `camera_state`, `confidence`, `uncertainty_reason`, `sample_count`, `luminance_mean`, `variance`, `incident_id`, `severity`, `classification`, `reconnection_attempt`, `away_streak_count`).
  - Zod validation schemas for `/pause-technical`, `/resume-technical`, and `/technical-incidents/:incidentId/resolve` (`extend_minutes` bounded `1..30`).

### 2.2 Browser Telemetry & Anti-Bypass Event Hardening

- **[useAttemptTelemetry.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/telemetry/useAttemptTelemetry.ts):**
  - Captures `WINDOW_BLUR`, `WINDOW_FOCUS`, `TAB_HIDDEN`, `TAB_VISIBLE`, zero-payload `CLIPBOARD_*`, `KEYBOARD_SHORTCUT`, and opt-in `FULLSCREEN_EXIT` / `FULLSCREEN_ENTER` (`fullscreenchange`).
  - Tags each event with structured `event_source`, `visibility_state`, `away_streak_count`, and interruption classification hints (`PROLONGED_INTERRUPTION >= 15s`, `REPEATED_INTERRUPTION >= 3`).
  - Browser sandbox boundary preserved: never inspects other open browser tabs, external applications, or OS process lists.

### 2.3 On-Device Camera Technical Diagnostics & Privacy-Gated Inference

- **[cameraDiagnostics.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/proctoring/cameraDiagnostics.ts):**
  - Implements deterministic state transitions across all 10 `CameraDiagnosticState` values:
    - `CAMERA_NOT_CONFIGURED`
    - `CAMERA_PERMISSION_DENIED`
    - `CAMERA_DEVICE_NOT_FOUND`
    - `CAMERA_TRACK_ENDED`
    - `CAMERA_TRACK_MUTED`
    - `CAMERA_STREAM_INTERRUPTED`
    - `CAMERA_NO_FRAMES`
    - `CAMERA_BLACK_OR_LOW_LIGHT`
    - `CAMERA_OBSCURED_OR_UNCERTAIN`
    - `CAMERA_RECOVERED`
  - **In-RAM Frame Analysis (`analyzeFrameBuffer`):** Computes ITU-R BT.601 luminance mean and luminance variance across strided pixels without serializing or uploading any pixel buffers.
  - **Multi-Sample Debounce (`CameraDiagnosticsMonitor`):** Requires `CAMERA_CONSECUTIVE_SAMPLE_THRESHOLD = 4` consecutive dark (`luminanceMean < 16`) or flat/obscured (`variance < 18`) samples before emitting a sustained technical failure or pause trigger. A single dark or dropped frame never triggers a pause.
- **[presenceAnalyzer.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/proctoring/presenceAnalyzer.ts) & [useCameraDiagnostics.ts](file:///f:/work/Projects/safe%20exam/apps/frontend/src/features/proctoring/useCameraDiagnostics.ts):**
  - Modular `OnDevicePresenceDetector` interface supporting Chromium `FaceDetector` or injectable client-side detectors, explicitly reporting `uncertaintyReason` and `confidence`.
  - **Limitation Disclosure (Probabilistic Secondary-Device & Face Detection):** On-device object detection (e.g., mobile phones, reflections, hands, calculators, poor lighting, camera occlusion) is inherently probabilistic and cannot be treated as deterministic proof of misconduct. All flagged events include confidence metrics and require human instructor corroboration. No facial identity recognition, emotion classification, or voice transcription is permitted or implemented.

### 2.4 Camera Pause, Bounded Recovery & Server-Authoritative Timer

- **[attempt.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/attempt/attempt.service.ts) & [attempt.worker.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/attempt/attempt.worker.ts):**
  - `POST /api/v1/attempts/:id/pause-technical`: Rejects pause requests (`400 CAMERA_NOT_REQUIRED`) on exams that do not require camera monitoring so camera issues never block non-camera exams. On camera-required exams, snapshots remaining seconds (`remaining_seconds_at_pause`), enforces cumulative pause cap (`MAX_TECHNICAL_PAUSE_SECONDS = 900`), records an immutable `technical_incidents` entry and audit trail, and sets `technical_recovery_deadline_at`.
  - `POST /api/v1/attempts/:id/resume-technical`: Requires `preflight_verified = true`, verifies recovery deadline, restores server-authoritative `expires_at = NOW() + remaining_seconds_at_pause`, accumulates `total_paused_seconds`, and marks the incident `RECOVERED` while keeping every saved answer intact.
  - `AttemptAutoSubmitWorker`: Sweeps paused attempts whose `technical_recovery_deadline_at` has expired so paused attempts cannot remain open indefinitely.

### 2.5 Student UI, Watermark & Instructor Technical Incident Dashboard

- **[AttemptWatermarkOverlay.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/src/components/exam/AttemptWatermarkOverlay.tsx), [ExamTakingPage.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/src/pages/student/ExamTakingPage.tsx), [ExamInstructionsPage.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/src/pages/student/ExamInstructionsPage.tsx):**
  - Added non-intrusive repeating student/attempt/timestamp watermark overlay (`pointer-events: none`, opacity `0.065`) as a visual deterrent.
  - Updated instructions and exam session status pills to reflect on-device-only mode, manual preflight check when DPO-approved & required, opt-in fullscreen prompt, and technical-failure recovery modal with **"Reconnect & Verify Camera"**.
  - Removed live video chunk upload (`useAttemptRecorder`) from active exam taking; no raw video or audio is transmitted.
- **[AttemptInvestigationPage.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/src/pages/instructor/AttemptInvestigationPage.tsx) & [risk.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/risk/risk.service.ts):**
  - Removed video playback controls (`Open Audited Video Playback` and `<video>`) so instructors have zero access to recorded video.
  - Displays structured on-device diagnostic telemetry, confidence/uncertainty annotations, incident classification (`CONFIRMED_TECHNICAL_FAILURE`, `BEHAVIORAL_ANOMALY`, `INCONCLUSIVE`), and audited instructor resolution actions (`RESUME_ATTEMPT`, `EXTEND_BOUNDED_TIME` 1-30 min, `ARRANGE_ALTERNATIVE`, `MARK_INCONCLUSIVE`).

---

## 3. Browser Lockdown & Extension Architecture Feasibility

Standard web pages execute inside an origin-isolated browser sandbox and cannot inspect external OS processes, sibling browser tabs, or user-installed extensions reliably. Attempting to probe undocumented Chrome globals or extension URLs for installed-extension enumeration is unreliable and out of bounds. Two architectural paths exist for institutions requiring stronger browser boundary enforcement beyond standard Web APIs:

| Dimension | Option A: University-Signed Chrome/Edge Companion Extension | Option B: Enterprise Managed Browser Policies (IT / MDM) |
| :--- | :--- | :--- |
| **Mechanism** | Dedicated institution-distributed Manifest V3 extension using scoped Chrome APIs (`tabs`, `windows`, `management` with explicit user/IT install). | Managed browser policies via Chrome Enterprise Core, Intune, or JAMF (`ExtensionInstallAllowlist`, `ExtensionInstallBlocklist`, `URLBlocklist`, Managed Guest Session / Kiosk Mode). |
| **Deployment** | Requires explicit Chrome Web Store / private institutional store installation and consent notice by student. | Deployed and enforced centrally on university-owned lab workstations or managed student Chromebooks/laptops; cannot control BYOD personal devices without MDM enrollment. |
| **Bypass Resistance** | Medium on unmanaged BYOD hardware (students can disable extension in secondary browser profiles or run inside a VM unless paired with server checks). | High on managed university hardware (blocks DevTools, unauthorized extensions, private profiles, and disallowed URLs at browser policy layer). |
| **Privacy & Compliance** | Scoped strictly to exam-window tab/extension allowlist verification during active exam sessions under GDPR Art. 6/DPIA notice; zero browsing history exfiltration. | High institutional governance fit for proctored computer labs; zero invasive personal-device agent installation required for students using shared campus machines. |
| **Recommendation** | Useful opt-in companion aid for BYOD cohorts after DPO review, never relying on stealth fingerprinting. | Preferred primary control for high-stakes on-campus or institutional Chromebook testing centers. |

---

## 4. Verification & Test Evidence

### Automated Suites Executed After All Implementation Edits

- **Migrations & Reproducibility (`migration-runner.test.ts`, `disposable-reproducibility.test.ts`):** Verified migrations `001` through `014` apply cleanly on a fresh PostgreSQL database (`25` tables, least-privilege role grants, `0` pending on idempotent re-run).
- **Phase 6 Frontend Tests ([cameraDiagnostics.test.tsx](file:///f:/work/Projects/safe%20exam/apps/frontend/tests/cameraDiagnostics.test.tsx)):** Verified synthetic RGBA dark/covered-lens luminance/variance analysis, multi-sample debounce (single dark frame does not trigger pause), synthetic `ended`/`muted`/zero-dimension/`NotAllowedError`/`NotFoundError` states, fail-closed `DISABLED_PENDING_DPO_APPROVAL` privacy gate preventing `getUserMedia`, `fullscreenchange`/blur/focus metadata, watermark overlay rendering, and instructor technical-incident UI resolution with zero video playback.
- **Phase 6 Backend Tests ([intelligent-proctoring-incidents.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/intelligent-proctoring-incidents.test.ts)):** Verified camera-not-required exams reject technical camera pause and finish unimpeded, autosaved answer preservation across pause/resume with restored remaining time, `0` behavioral penalty points for `CAMERA_TECHNICAL_DIAGNOSTIC_OBSERVED`, bounded recovery deadline sweep via `AttemptAutoSubmitWorker`, cumulative pause budget enforcement, RBAC denial (`403`) for unauthorized instructors and students, and immutable `audit_logs` records for instructor resolution actions.

### Unverified Real-Hardware Boundary

- Live physical USB/integrated webcam hardware capture and browser `FaceDetector` runtime behavior remain unexecuted in this automated verification environment because Institutional DPO approval defaults to fail-closed (`privacy_gate_approved = false`) and headless test runners lack physical camera feeds. Camera state transitions and pixel luminance/variance paths were exercised deterministically using synthetic `MediaStreamTrack` snapshots and RGBA pixel buffers.
