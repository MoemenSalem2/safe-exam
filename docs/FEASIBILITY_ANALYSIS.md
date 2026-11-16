# Technical Feasibility Analysis

This document provides a rigorous engineering evaluation of all system components in the **Secure Smart Examination Platform**, detailing hardware dependencies, browser API boundaries, failure modes, and privacy trade-offs.

---

## 1. Feasibility Classification Matrix

| Component | Feasibility Classification | Key Architectural Limitations & Mitigations |
| :--- | :--- | :--- |
| **1. Examination Management** | Fully Feasible | Standard PostgreSQL CRUD; state transitions enforced via server-authoritative validation. |
| **2. Authentication & Authorization** | Fully Feasible | JWT + Argon2id/bcrypt; refresh token rotation with reuse detection; strict resource ownership guards. |
| **3. Clipboard Monitoring** | Feasible with Limitations | DOM event listeners only; cannot monitor OS-level clipboard or external native applications; payload text unread. |
| **4. Tab and Window Monitoring** | Feasible with Limitations | Multi-monitor setups allow viewing another screen without un-focusing; micro-blurs (< 1s) filtered via threshold. |
| **5. Camera & Computer Vision** | Technically Challenging | Browser hardware variations, lighting/occlusion false positives, client CPU load, WebGL/Wasm dependencies; requires 0.5–1 Hz throttling. |
| **6. Timing Analysis** | Fully Feasible | High reliability client event timing; requires statistical context to prevent misinterpreting thoughtful pauses. |
| **7. Behavioral Risk Scoring** | Fully Feasible | Deterministic heuristic engine; requires category caps summing to 100, interval union merging, and non-additive correlation logic. |
| **8. Instructor Dashboard** | Fully Feasible | React UI displaying tables, charts, and synchronized chronological timelines. |
| **9. Examination Reporting** | Fully Feasible | Relational queries aggregating attempt logs and risk breakdowns into formatted views or exports. |

---

## 2. In-Depth Component Evaluations

### 2.1 Examination Management & Authoritative State Engine
- **Feasibility:** **Fully Feasible**
- **Analysis:** PostgreSQL relational integrity cleanly links exams, questions, options, and student attempts. The backend acts as the authoritative state machine, enforcing that duration is measured by `server_current_time - attempt_started_at`.
- **Complexity:** Low to Moderate.

### 2.2 Authentication, Authorization & Identity Provisioning
- **Feasibility:** **Fully Feasible**
- **Analysis:** Employs industry-standard JWTs for stateless authorization and database-backed rotating refresh tokens in `httpOnly` secure cookies.
- **Critical Guardrail:** Self-registration is strictly hardcoded to the `STUDENT` role. Privileged instructor accounts cannot be self-provisioned.
- **Complexity:** Moderate.

### 2.3 Clipboard Monitoring
- **Feasibility:** **Feasible with Limitations**
- **Analysis:**
  - *Browser Capabilities:* Standard DOM event listeners (`copy`, `cut`, `paste`, `keydown`) intercept Ctrl/Cmd + C/V/X within the examination DOM.
  - *Inherent Limitations:*
    1. Browsers cannot monitor clipboard operations in external native applications (e.g. copying from a PDF viewer or text editor).
    2. Reading the actual clipboard contents (`navigator.clipboard.readText()`) requires explicit permissions, generates intrusive browser prompts, and constitutes a severe privacy violation.
  - *Engineering Mitigation:* Telemetry records the *event occurrence* and the active question ID without reading or persisting clipboard text.
- **Complexity:** Low.

### 2.4 Tab and Window Monitoring
- **Feasibility:** **Feasible with Limitations**
- **Analysis:**
  - *Browser Capabilities:* The Page Visibility API (`visibilitychange`, `document.hidden`) and `window.onblur`/`focus` reliably report when the student switches tabs or minimizes the window.
  - *Inherent Limitations:*
    1. **Multi-Monitor Bypass:** A student with two physical monitors can view reference material on Screen 2 while keeping the exam window focused on Screen 1.
    2. **False Positives (Micro-Blurs):** System notifications, antivirus alerts, or inadvertent mouse slips across window borders trigger `blur` events without illicit intent.
  - *Engineering Mitigation:* Ignore blurs under 1000 ms; correlate blur with `document.hidden`; apply 5-second event cooldowns; compute mathematical interval unions ($\bigcup I$) to prevent double-counting.
- **Complexity:** Moderate.

### 2.5 Camera and Computer Vision (MediaPipe Face Detection)
- **Feasibility:** **Technically Challenging**
- **Analysis:**
  - *Browser Capabilities:* MediaPipe Face Detection (BlazeFace model) compiled to WebAssembly with WebGL acceleration runs in modern browsers via `navigator.mediaDevices.getUserMedia`.
  - *Inherent Limitations & Challenges:*
    1. **Hardware Variability & CPU Overhead:** Running neural networks at 30 FPS can saturate budget dual-core laptops, causing UI stutter.
    2. **Environmental False Positives:** Poor lighting, backlighting, head resting on hands, looking down at scratch paper, or religious head coverings can falsely trigger "Face Absent".
    3. **Background People:** Family members or roommates briefly passing by trigger "Multiple Faces".
    4. **Zero Identity Verification:** The model detects generic face presence; it cannot verify who is sitting before the screen.
    5. **Browser Permission Denial & Hardware Failure:** Webcams may be absent, broken, or blocked by browser permissions.
  - *Engineering Mitigations:*
    - Throttle sampling to 0.5–1 Hz (1 frame every 1–2 seconds) based on Phase 6 lab benchmarks.
    - Require 3 consecutive absent samples (approx. 4–6 seconds) before logging a `FACE_ABSENT` event.
    - Provide a pre-exam camera alignment check where students verify lighting and framing.
    - Graceful degradation: If camera access is denied or disabled by an instructor accommodation, the platform logs the mode and dynamically scales remaining telemetry categories.
    - Process frames 100% on-device in volatile RAM; never transmit or store video frames.
- **Complexity:** High.

### 2.6 Timing Analysis
- **Feasibility:** **Fully Feasible**
- **Analysis:**
  - *Browser Capabilities:* High-resolution timestamps accurately record question dwell time, time to first selection, and answer changes.
  - *Limitations:* Fast answers may indicate mastery, not cheating. Slow answers may reflect deep reflection, not external searching.
  - *Engineering Mitigation:* Treat timing anomalies as contextual corroboration rather than primary risk triggers. Reading speed heuristic (200–250 WPM) used as baseline.
- **Complexity:** Low to Moderate.

### 2.7 Behavioral Risk Scoring Engine
- **Feasibility:** **Fully Feasible**
- **Analysis:**
  - *Implementation:* Pure mathematical service calculating normalized scores with category caps summing to 100, interval union merging, and non-additive correlation coupling.
  - *Advantages:* 100% deterministic, fully explainable, highly performant, testable via automated unit tests without database or frontend dependencies.
- **Complexity:** Moderate.

### 2.8 Instructor Dashboard & Audit Reporting
- **Feasibility:** **Fully Feasible**
- **Analysis:** Standard React component tree rendering submission tables, interactive event timelines, and risk breakdowns.
- **Complexity:** Moderate.

---

## 3. Evaluated & Rejected Approaches (Not Recommended)

1. **Continuous Cloud Video/Audio Streaming:**
   - *Reason:* Massive bandwidth and server storage costs, catastrophic privacy liability under GDPR, single point of failure. **Rejected.**
2. **Gaze and Eye-Tracking Cheating Heuristics:**
   - *Reason:* Webcams lack the resolution and calibration needed for accurate gaze tracking. Results are notoriously unreliable and discriminate against students with astigmatism, ADHD, or natural cognitive head movements. **Rejected.**
3. **Automated Cheating Accusations or Auto-Expulsion:**
   - *Reason:* Legally prohibited under GDPR Article 22 (automated individual decision-making). Ethically flawed due to inevitable browser false positives. **Strictly Rejected.**
