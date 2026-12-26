# Physical Device Camera & Phone Detection QA Checklist

> **Privacy Gate Invariant:** Keep `privacy_gate_approved=false` and `ALLOW_PRIVACY_GATE_ACTIVATION=false` in all environments until formal institutional Data Protection Officer (DPO) ratification, Article 35 DPIA sign-off, and written authorization are complete. Execute this checklist only on a dedicated isolated test tenant with consenting adult QA testers and synthetic exams.

## Test Matrix (Devices & Browsers)

- [ ] Windows 11 + Chrome (latest) — integrated laptop webcam
- [ ] Windows 11 + Edge (latest) — USB webcam
- [ ] macOS + Safari (latest) — FaceTime HD camera
- [ ] Android Chrome (latest) — front-facing camera
- [ ] iOS Safari (latest) — front-facing camera

## Pre-Flight & Privacy Gate Checks

- [ ] With `privacy_gate_approved=false`, confirm **zero** `getUserMedia` prompts and **zero** MediaPipe WASM/model downloads across landing, dashboard, instructions, and exam-taking screens.
- [ ] Verify the student recording disclosure notice renders clearly before any camera check runs.
- [ ] Verify an account marked `recording_exempt` bypasses camera prompts cleanly and can complete the exam.

## Hardware Failure & Recovery Scenarios (Isolated Authorized Test Only)

- [ ] **Permission denied (`NotAllowedError`):** displays actionable error, triggers technical pause (does NOT upload fake/synthetic chunks or show `RECORDING_ACTIVE`).
- [ ] **Camera unplugged mid-exam (`ended` track):** pauses attempt within expected debounce window; preserves unsaved answers and freezes countdown timer.
- [ ] **Camera obscured / physical shutter closed:** low luminance / low variance triggers `CAMERA_BLACK_OR_LOW_LIGHT` or `CAMERA_OBSCURED_OR_UNCERTAIN` with uncertainty note.
- [ ] **Frozen driver frame:** identical repeating frame triggers `CAMERA_FROZEN_FRAME` after consecutive-sample threshold.
- [ ] **Reconnect & resume:** re-enabling camera produces a valid attestation and resumes attempt with adjusted `expires_at` (no time lost during pause).
- [ ] **Chunk upload failure & submission:** brief network drop retries upload cleanly; persistent failure surfaces explicit warning rather than silent success.

## On-Device Presence & Secondary Device Checks (No Biometric ID / No Frame Upload)

- [ ] Confirm browser DevTools Network tab shows **zero** raw video frames sent during on-device presence/phone analysis.
- [ ] **Well-lit single face:** stable normal state across 5 minutes.
- [ ] **Face leaves FOV briefly (< threshold):** debounced, no false flag.
- [ ] **Face absent beyond threshold:** logs `FACE_ABSENT` with confidence and inconclusive metadata.
- [ ] **Multiple faces in FOV:** logs `MULTIPLE_FACES` marked `inconclusive: true` for human review.
- [ ] **Phone held inside FOV:** logs `PHONE_DETECTED` only after consecutive detections above confidence threshold; borderline scores remain inconclusive.
- [ ] **Low light / glasses / dark skin tones fairness check:** record false-positive rates across diverse lighting and tester conditions; escalate high false-positive rates before pilot approval.
