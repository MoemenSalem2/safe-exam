# Behavioral Monitoring & Risk Scoring Engine Specification

**Document Version:** 2.0.0  
**Phase:** 2 — System Architecture & Detailed Design  
**Status:** Approved Architectural Specification Baseline  
**Classification:** Technical Architecture & Heuristic Engineering  

---

## 1. Executive Summary & Core Principles

The Behavioral Monitoring and Risk Scoring Engine is a specialized subsystem of the **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring**. Its purpose is to ingest client-side interaction telemetry and ephemeral computer-vision presence signals during an examination attempt, evaluate these signals against a deterministic, normalized mathematical model, and compute an **explainable 0–100 Behavioral Risk Score ($R$)** alongside discrete factor attributions.

### Core Architectural Principles:
1. **Advisory Heuristic Model (Zero Automated Punishment):** Telemetry anomalies and elevated risk scores **never** constitute proof of academic dishonesty. They represent statistical anomalies intended exclusively to guide post-exam human instructor review. The platform strictly enforces **zero automated grade cancellation, exam termination, or disciplinary action**.
2. **Explicit Capability Boundaries (Prohibited vs. Permitted):**
   - **PROHIBITED:** Facial recognition, identity matching, biometric template extraction, voice recognition, speaker identification, voice biometrics, emotion recognition, speech transcription (STT), natural language processing (NLP).
   - **PERMITTED UNDER APPROVED POLICY:** Face-presence detection, multiple-face detection, synchronized webcam video recording, synchronized microphone audio recording, and human review of authorized recordings.
3. **Face-Presence Detection vs. Biometric Identification:**
   - *Face-Presence Detection:* Answers "Is a human face visible in the camera frame?" based on lightweight bounding-box heuristics in browser RAM.
   - *Biometric Identification:* Answers "Whose face is this?" by extracting high-dimensional biometric facial embedding vectors. The platform strictly prohibits extracting or storing biometric templates.
4. **Data Protection & Untrusted Client Telemetry:**
   - Ephemeral client-side inference does **NOT** make stored recordings privacy-free or eliminate GDPR personal-data obligations. Stored webcam and audio files constitute sensitive personal surveillance data under GDPR Art. 6 / Art. 9 accommodated, requiring strict vault isolation, 30–90 day retention purges, and no download rights by default.
   - Browser telemetry is untrusted and client-reported; the backend cannot independently verify honest browser execution. Missing face events or camera dropouts are **NOT** proof of misconduct. Camera exemptions and technical failures must **NOT** automatically increase the risk score.
5. **Strict Bounded Normalization:** The risk formula utilizes rigorous mathematical category caps summing to exactly 100 ($C_{\text{TAB}}=35, C_{\text{CLIP}}=20, C_{\text{FACE}}=30, C_{\text{TIME}}=15$). Scores cannot exceed 100.00 under any sequence of events.
6. **Interval Union Merging ($\bigcup I$):** Temporal anomalies (window blurs, tab visibility changes, facial absences) are evaluated using mathematical interval unions to eliminate artificial double-counting of simultaneous signals.
7. **Non-Additive Cross-Category Coupling:** Correlated cheating behaviors (e.g., copying a question stem followed immediately by leaving the exam window) elevate severity multipliers ($1.5\times$) strictly *within* respective category bounds, rather than injecting unconstrained global bonus points.
8. **Deterministic Explainability:** Every point added to the composite score is explicitly recorded in `risk_assessment_factors` with factor keys, timestamps, and descriptive metrics, allowing instructors to inspect the exact causal trail.

---

## 2. Telemetry Event Collection Pipeline

```
+-----------------------------------------------------------------------------------+
| STUDENT CLIENT BROWSER                                                            |
|                                                                                   |
|  [DOM Event Bus]                                  [MediaPipe BlazeFace (WASM)]    |
|   - copy / paste / cut (zero payload)              - 0.5–1.0 Hz in volatile RAM   |
|   - visibilitychange / blur / focus                - Bounding box count only      |
|   - question navigation / dwell timing             - Zero biometric templates     |
|          |                                                    |                   |
|          +-------------------------+--------------------------+                   |
|                                    |                                              |
|                                    v                                              |
|                     [Client Telemetry Collector]                                  |
|                      - Assigns monotonic seq_num                                  |
|                      - Generates client_event_id (UUIDv4)                         |
|                      - Filters micro-blurs (<1000ms flag)                         |
|                      - Buffers into IndexedDB                                     |
|                                    |                                              |
|                                    v (Flush every 10s / 5 events / retry backoff) |
+------------------------------------+----------------------------------------------+
                                     | POST /api/v1/attempts/:id/events (HTTPS)
                                     v
+-----------------------------------------------------------------------------------+
| BACKEND MODULAR MONOLITH (Telemetry & Risk Module)                                 |
|                                                                                   |
|  1. Ingestion Guard: Verify attempt is IN_PROGRESS & owned by authenticated user  |
|  2. Idempotent Deduplication: INSERT ... ON CONFLICT (attempt_id, client_event_id)|
|  3. Heartbeat Watchdog: Check 15s client pulses; flag TELEMETRY_STREAM_GAP (>45s) |
|  4. Database Persistence: Append-only write to attempt_events                     |
+-----------------------------------------------------------------------------------+
```

### 2.1 Event Taxonomy & Ingestion Schema

The telemetry stream is ingested via `POST /api/v1/attempts/:id/events`. Every event conforms to the strict database contract of `attempt_events`:

| Event Type | Trigger Source | Payload Schema (`metadata`) | Privacy Guarantee |
| :--- | :--- | :--- | :--- |
| `WINDOW_BLUR` | `window.onblur` | `{"micro_blur": boolean}` | No target application or process inspection. |
| `WINDOW_FOCUS` | `window.onfocus` | `{"blur_duration_ms": number}` | Merged with prior blur on client/backend. |
| `TAB_HIDDEN` | `document.visibilitychange` | `{"visibilityState": "hidden"}` | No tab URL, title, or destination inspection. |
| `TAB_VISIBLE` | `document.visibilitychange` | `{"hidden_duration_ms": number}` | Tracks interval student was away from DOM tab. |
| `CLIPBOARD_COPY` | DOM `copy` event | `{"target_element": "stem\|input"}` | **Zero text content**. Only captures that copy occurred. |
| `CLIPBOARD_PASTE`| DOM `paste` event | `{"target_element": "input"}` | **Zero text content**. Only captures that paste occurred. |
| `CLIPBOARD_CUT` | DOM `cut` event | `{"target_element": "input"}` | **Zero text content**. Only captures that cut occurred. |
| `KEYBOARD_SHORTCUT` | DOM `keydown` | `{"shortcut": "Ctrl+C\|Ctrl+V\|Alt+Tab"}` | Flags recognized system navigation keystrokes. |
| `FACE_ABSENT` | BlazeFace inference | `{"consecutive_seconds": number}` | Fired when 0 faces detected for $\ge 3$ consecutive seconds. |
| `MULTIPLE_FACES` | BlazeFace inference | `{"face_count": number}` | Fired when $\ge 2$ faces detected for $\ge 2$ consecutive frames. |
| `HEARTBEAT` | Client periodic timer | `{"client_wall_clock": ISO8601}` | Dispatched every 15s to prove telemetry connectivity. |
| `TELEMETRY_STREAM_GAP`| Server Watchdog | `{"gap_duration_seconds": number}` | Server-synthesized when answers arrive without telemetry (>45s). |

### 2.2 Micro-Blur Duration Filtering

Operating systems and browsers frequently emit transient blur events when system notifications, volume sliders, or accessibility utilities briefly steal focus without student malice.
- **Micro-Blur Threshold:** Any `WINDOW_BLUR` resolved by a `WINDOW_FOCUS` within **$< 1000\text{ ms}$** is classified as a micro-blur.
- **Severity Multiplier:** Micro-blurs receive a reduced severity multiplier of **$0.2\times$** (compared to $1.0\times$ for standard blurs $\ge 1000\text{ ms}$).
- **Rate-Limiting Buffer:** High frequencies of micro-blurs within a rolling 60-second window ($> 5$ micro-blurs) aggregate into a discrete `MICRO_BLUR_BURST` factor.

### 2.3 On-Device MediaPipe BlazeFace Presence Detection

Face presence monitoring uses Google MediaPipe BlazeFace compiled to WebAssembly (WASM).
1. **Sampling Frequency:** Throttled to **0.5 Hz – 1.0 Hz** (1 sample every 1000–2000 ms) via `requestAnimationFrame` and a wall-clock accumulator. This prevents CPU thermal throttling on student hardware while preserving high behavioral fidelity.
2. **Volatile Memory Execution:** Video frames from `navigator.mediaDevices.getUserMedia` are passed to the BlazeFace detector entirely in client RAM. No canvas snapshots, raw images, or tensor embeddings are written to persistent storage or transmitted over the telemetry REST API.
3. **Zero Biometric Identification:** BlazeFace outputs only candidate bounding boxes and detection confidence scores. The model does **not** extract facial embeddings, landmarks for identification, or demographic classifiers.
4. **Discrete State Transitions:**
   - **Absence Debouncing:** If 0 faces are detected, a local timer begins. A `FACE_ABSENT` event is emitted **only** after 3 continuous seconds of absence ($T_{\text{absent}} \ge 3.0\text{ s}$).
   - **Multi-Face Debouncing:** If $\ge 2$ faces with confidence $\ge 0.75$ appear across 2 consecutive evaluations, a `MULTIPLE_FACES` event is dispatched.
5. **Untrusted Client Boundary & Non-Punitive Classification:** The browser telemetry bus is client-side code and fundamentally untrusted. The backend cannot mathematically prove that the browser executed the detector honestly, nor can it detect if an inanimate physical obstacle covered the webcam lens. Consequently, `FACE_ABSENT` events or temporary camera dropouts are statistical indicators, **NOT conclusive proof of academic misconduct**.
6. **Zero Impact for Technical Failures and Accommodations:** When a student is approved for a camera exemption (`is_recording_exempt = true`), or if the webcam stream drops due to driver/OS hardware failure, the system does **not** assign penalty points. Instead, the scoring model applies normalized scaling ($R_{\text{accommodated}}$) across the active, validated categories.

### 2.4 Question Timing & Dwell Telemetry

The client tracks the duration spent on each question (`dwell_time_ms`) and logs transitions:
- **Rapid Answer Anomaly:** Triggered when a question containing $\ge 50$ words in its stem and options is submitted in **$< 3.0\text{ seconds}$** from initial display.
- **Mastery Differentiation:** High overall exam completion speed (e.g., student completes a 60-minute exam in 20 minutes) is **not** penalized if question dwells are proportionate and answer submissions do not exhibit rapid guessing anomalies. Legitimate mastery produces $S_{\text{TIME}} = 0$.

### 2.5 Resilient Client Buffering & Deduplication

1. **Local IndexedDB Buffer:** Events are queued in a dedicated IndexedDB object store (`telemetry_queue`). If network connectivity drops, events accumulate safely on the client.
2. **Batch Flushing:** The queue flushes every 10 seconds or when the batch reaches 5 events, whichever occurs first.
3. **Monotonic Sequences & Idempotency:** Each event carries a client-generated UUIDv4 (`client_event_id`) and a strictly increasing 64-bit integer (`seq_num`).
4. **Backend Ingestion Guard:**
   ```sql
   INSERT INTO attempt_events (
       attempt_id, client_event_id, seq_num, event_type,
       question_id, client_timestamp, duration_ms, metadata
   ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
   ON CONFLICT (attempt_id, client_event_id) DO NOTHING;
   ```
5. **Pre-Submission Flush:** The exam submission workflow forces a blocking flush of all remaining events in the IndexedDB buffer before transmitting the final exam completion request.

### 2.6 Telemetry Stream Gap Detection (Watchdog)

To prevent students from disabling JavaScript telemetry while continuing to submit answers:
- The client emits a `HEARTBEAT` event every 15 seconds.
- If the server receives answer submissions via `PUT /api/v1/attempts/:id/answers/:questionId` but has received no telemetry events or heartbeats for **$> 45\text{ seconds}$**, the server automatically synthesizes an internal `TELEMETRY_STREAM_GAP` event for the attempt, flagging potential telemetry tampering.
- **Scoring Engine Treatment:** A `TELEMETRY_STREAM_GAP` event is logged strictly as an audit warning for human instructor review. In accordance with the non-punitive governance policy, **the stream gap event adds 0 points to the mathematical risk formula ($S_k$)**, ensuring that network drops or client connection hiccups do not automatically inflate a student's risk score.

---

## 3. Formal Mathematical Risk Scoring Model

The risk engine computes a composite score $R \in [0.00, 100.00]$ evaluated across four distinct behavioral categories upon attempt finalization.

### 3.1 Strict Category Caps

$$\sum_{k} C_k = C_{\text{TAB}} + C_{\text{CLIP}} + C_{\text{FACE}} + C_{\text{TIME}} = 35.00 + 20.00 + 30.00 + 15.00 = \mathbf{100.00}$$

Every category score $S_k$ is strictly bounded by its respective cap: $0.00 \le S_k \le C_k$.

```
+------------------------------------------------------------------------------------+
| COMPOSITE RISK INDEX: R in [0, 100]                                                |
|                                                                                    |
|  +--------------------+  +--------------------+  +--------------------+  +-------+ |
|  | Tab & Window Focus |  | Clipboard Activity |  | Face Presence      |  | Timing| |
|  | S_TAB (Cap: 35)    |  | S_CLIP (Cap: 20)   |  | S_FACE (Cap: 30)   |  | S_TIME| |
|  |                    |  |                    |  |                    |  | (Cap: | |
|  | - Event counts     |  | - Copy/Cut: 1.0    |  | - Absences (>=3s)  |  |   15) | |
|  | - Union away time  |  | - Paste: 1.5       |  | - Multi-face (>1)  |  |       | |
|  | - Micro-blur (0.2) |  | - Max bounded      |  | - Union away time  |  |       | |
|  +--------------------+  +--------------------+  +--------------------+  +-------+ |
+------------------------------------------------------------------------------------+
```

---

### 3.2 Category Mathematical Formulations

#### 1. Tab & Window Focus Score ($S_{\text{TAB}}$) — Cap: 35.00

$$S_{\text{TAB}} = \min\left(35.00, \; \sum_{e \in E_{\text{TAB}}} \left[\text{Severity}(e) \times 2.5\right] + 20.00 \times \min\left(1.0, \; \frac{T_{\text{away}}}{0.10 \times T_{\text{exam\_sec}}}\right)\right)$$

Where:
- $T_{\text{exam\_sec}}$ is the total exam duration in seconds ($T_{\text{exam\_sec}} = \text{duration\_minutes} \times 60$).
- $T_{\text{away}}$ is the total non-overlapping duration the student was outside the active exam window, calculated via **Interval Union Merging**:
  $$T_{\text{away}} = \left| \bigcup_{i} [t_{\text{start}, i}, \; t_{\text{end}, i}] \right|$$
  This merges overlapping `WINDOW_BLUR` and `TAB_HIDDEN` intervals so that a student whose tab is hidden while the window is blurred is credited with exactly one interval of away time.
- $\text{Severity}(e)$ weighting:
  - Standard `WINDOW_BLUR` / `TAB_HIDDEN` ($\ge 1000\text{ ms}$): $\text{Severity} = 1.0$.
  - Micro-blur ($< 1000\text{ ms}$): $\text{Severity} = 0.2$.

---

#### 2. Clipboard Activity Score ($S_{\text{CLIP}}$) — Cap: 20.00

$$S_{\text{CLIP}} = \min\left(20.00, \; \sum_{e \in E_{\text{CLIP}}} \left[\text{Severity}(e) \times 3.00\right]\right)$$

Where:
- $\text{Severity}(\text{CLIPBOARD\_COPY}) = 1.0$ (3.0 points).
- $\text{Severity}(\text{CLIPBOARD\_CUT}) = 1.0$ (3.0 points).
- $\text{Severity}(\text{CLIPBOARD\_PASTE}) = 1.5$ (4.5 points).

---

#### 3. Face Presence Score ($S_{\text{FACE}}$) — Cap: 30.00

$$S_{\text{FACE}} = \min\left(30.00, \; \sum_{e \in E_{\text{FACE}}} \left[\text{Severity}(e) \times 3.00\right] + 15.00 \times \min\left(1.0, \; \frac{T_{\text{absent}}}{0.10 \times T_{\text{exam\_sec}}}\right)\right)$$

Where:
- $T_{\text{absent}} = \left| \bigcup_{j} [t_{\text{absent\_start}, j}, \; t_{\text{absent\_end}, j}] \right|$ represents the interval-union merged duration of all validated face absences ($\ge 3\text{ seconds}$).
- $\text{Severity}(\text{FACE\_ABSENT}) = 1.0$ (3.0 points per discrete absence event).
- $\text{Severity}(\text{MULTIPLE\_FACES}) = 2.0$ (6.0 points per discrete multi-face detection).

---

#### 4. Timing Analysis Score ($S_{\text{TIME}}$) — Cap: 15.00

$$S_{\text{TIME}} = \min\left(15.00, \; N_{\text{rapid\_anomalies}} \times 2.00 + N_{\text{excessive\_switches}} \times 1.50\right)$$

Where:
- $N_{\text{rapid\_anomalies}}$ is the count of answers submitted with $< 3.0\text{ seconds}$ dwell on questions with $\ge 50$ words.
- $N_{\text{excessive\_switches}}$ is the count of question navigation jumps exceeding $3\times$ the exam question count within a 5-minute window.
- Overall fast exam completion by itself adds **0 points**.

---

### 3.3 Non-Additive Cross-Category Coupling

A classic cheating signature involves copying a question stem, immediately switching to another window or search engine, and pasting an answer upon return. Adding unconstrained arbitrary bonus points across categories violates mathematical bounds.

**Coupling Rule:**
If a `CLIPBOARD_COPY` event is followed by a `WINDOW_BLUR` or `TAB_HIDDEN` event within **$\le 10.0\text{ seconds}$**, both events are marked as *correlated*.
- The severity multiplier for that specific copy event is elevated to **$1.5\times$** (i.e., $1.0 \times 1.5 = 1.5 \implies 4.5\text{ points}$ in $S_{\text{CLIP}}$).
- The severity multiplier for that specific blur event is elevated to **$1.5\times$** (i.e., $1.0 \times 1.5 = 1.5 \implies 3.75\text{ points}$ in $S_{\text{TAB}}$).
- **Invariance:** Both category totals remain strictly capped at $C_{\text{CLIP}} \le 20.00$ and $C_{\text{TAB}} \le 35.00$.

---

### 3.4 Common Behavioral Risk Index ($R_{\text{common}}$) & Strict Risk Bands

To ensure absolute fairness, transparency, and statistical comparability across all students, the platform implements **one common behavioral risk index** calculated from non-camera telemetry:

$$R_{\text{common}} = S_{\text{TAB}} + S_{\text{CLIP}} + S_{\text{TIME}} \in [0.00, 70.00]$$

#### 3.4.1 Fairness Principles & Universal Parity
1. **Identical Methodology for All Attempts:** Every student attempt—regardless of whether webcam monitoring is enabled, exempt, or dropped—is evaluated using the **exact same non-camera scoring formulas and thresholds**.
2. **Zero Artificial Risk Inflation:** A student's camera exemption **never multiplies their non-camera score or artificially inflates their risk tier**. The rejected naive proportional formula ($\times \frac{100}{70}$) is permanently discarded.
3. **Identical Data Yields Identical Scores:** An identical pattern of tab switching, clipboard events, and navigation timings produces the **exact same numerical score and qualitative risk band** for every examinee.

#### 3.4.2 Mathematically Consistent Risk Boundaries
The continuous score $R_{\text{common}} \in [0.00, 70.00]$ maps into three qualitative review bands based on strict mathematical capacity thresholds ($30\%$ and $70\%$ of 70 points):

| Risk Band | Score Range | Capacity Percentage | Operational Meaning & Workflow Recommendation |
| :--- | :---: | :---: | :--- |
| **LOW** | $0.00 \le R_{\text{common}} < 21.00$ | $0.0\% \le \text{pts} < 30.0\%$ | **Normal Baseline Noise:** Typical human behavior, accidental micro-blurs, or rapid mastery. No manual instructor audit recommended. |
| **MEDIUM** | $21.00 \le R_{\text{common}} < 49.00$ | $30.0\% \le \text{pts} < 70.0\%$ | **Notable Behavioral Anomalies:** Multiple window switches, isolated copy-blur sequences, or rapid dwell times. Standard post-exam review recommended. |
| **HIGH** | $49.00 \le R_{\text{common}} \le 70.00$ | $70.0\% \le \text{pts} \le 100.0\%$ | **Extensive Anomalies:** Sustained off-screen duration, extensive copy-blur sequences, excessive rapid navigation. Prioritized manual audit advised. |

#### 3.4.3 Rigorous Boundary Behavior (Zero Subjective Exceptions)
- **Boundary $R_{\text{common}} = 21.00$:** Because the LOW interval $[0.00, 21.00)$ is right-open, a score of exactly $21.00$ enters the **MEDIUM** band $[21.00, 49.00)$.
- **Boundary $R_{\text{common}} = 49.00$:** Because the MEDIUM interval $[21.00, 49.00)$ is right-open, a score of exactly $49.00$ enters the **HIGH** band $[49.00, 70.00]$.
- **Elimination of Subjective "LOW (BASELINE)" Overrides:** Prior drafting permitted scores of $21.56$ to be categorized as "LOW (BASELINE)" under subjective baseline exemptions. This contradictory exception is **permanently eliminated**. A score of $21.56$ falls strictly within $[21.00, 49.00)$ and is classified as **MEDIUM** for all students, ensuring algorithmic determinism.

---

### 3.5 Separated Camera Observation Metric & Monitoring Coverage

Camera observations are represented **strictly separately** from the common behavioral index. Camera data never contaminates or scales the non-camera score.

#### 3.5.1 Monitoring Coverage Classification
Every assessment record in `risk_assessments` explicitly tracks camera telemetry coverage:

| Coverage State | Condition & Institutional Context | Camera Status | Stored Camera Score ($S_{\text{FACE}}$) |
| :--- | :--- | :---: | :---: |
| **`AVAILABLE`** | Camera required and operational; active WASM telemetry stream. | `MONITORED` | $0.00 \le S_{\text{FACE}} \le 30.00$ |
| **`EXEMPT`** | Authorized administrative accommodation (`is_recording_exempt = TRUE`). | `NOT_MONITORED` | `NULL` |
| **`UNAVAILABLE`** | Camera required by policy, but client stream was dropped, blocked, or failed. | `NOT_MONITORED` | `NULL` |

#### 3.5.2 Strict `NOT_MONITORED` Semantics
- When camera monitoring is `EXEMPT` or `UNAVAILABLE`, `camera_status` is set to `'NOT_MONITORED'` and `camera_score` is set to `NULL`.
- **Critical Audit Rule:** A missing or exempt camera feed is **NEVER recorded as a score of 0.00** and is **NEVER interpreted as proof of normal behavior or as a clean camera observation**.
- When coverage is `UNAVAILABLE`, the system logs a `CAMERA_TELEMETRY_UNAVAILABLE` audit event. In accordance with non-punitive principles, the technical drop contributes **0 points** to $R_{\text{common}}$, but the coverage indicator visibly alerts the instructor that visual evidence is missing.

#### 3.5.3 Camera Observation Risk Bands (When `MONITORED`)
When camera monitoring is active ($S_{\text{FACE}} \in [0.00, 30.00]$), camera observations map into calibrated categories ($30\%$ and $70\%$ of 30 points):
- **LOW:** $0.00 \le S_{\text{FACE}} < 9.00$ ($< 30\%$ of camera capacity; brief accidental glance away).
- **MEDIUM:** $9.00 \le S_{\text{FACE}} < 21.00$ ($30\%$ to $70\%$ of camera capacity; multiple absences $\ge 3\text{s}$).
- **HIGH:** $21.00 \le S_{\text{FACE}} \le 30.00$ ($\ge 70\%$ of camera capacity; sustained absence or multiple faces detected).

---

### 3.6 Multi-Dimensional Instructor Presentation

In instructor investigation views and exported audit summaries, the review interface renders distinct metrics:
1. **Primary Universal Baseline:** `Common Behavioral Score: R_common / 70.00 (LOW | MEDIUM | HIGH)`.
2. **Telemetry Completeness Status Badge:**
   - If `COMPLETE`: Displayed normally (e.g., `LOW`, `MEDIUM`, `HIGH`).
   - If `PARTIAL`: Visibly qualified as `LOW (PARTIAL TELEMETRY)` or `MEDIUM (PARTIAL TELEMETRY)`. The UI displays an amber warning icon indicating that unobserved intervals exist in the timeline and that the score represents observed events only.
   - If `UNAVAILABLE`: Visibly flagged as `UNAVAILABLE (INSUFFICIENT TELEMETRY)`.
3. **Camera Monitoring Telemetry (Independent Dimension):**
   - If `AVAILABLE`: `Camera Observation: S_FACE / 30.00 (LOW | MEDIUM | HIGH)`.
   - If `EXEMPT`: `Camera Coverage: EXEMPT (NOT_MONITORED - Authorized Accommodation)`.
   - If `UNAVAILABLE`: `Camera Coverage: UNAVAILABLE (NOT_MONITORED - Technical Feed Dropout)`.
4. **Optional Combined Reference (Standard Fully Monitored Attempts Only):**
   When camera monitoring is `AVAILABLE` and monitored:
   $$R_{\text{reference}} = R_{\text{common}} + S_{\text{FACE}} \in [0.00, 100.00]$$
   This composite is strictly an informational sum of two independently verified metrics and is never computed for exempt or dropped sessions.
5. **Mandatory Ethical Notice:** The permanent UI disclaimer is rendered adjacent to all metrics, confirming that scores are advisory heuristics, that missing telemetry is never proof of misconduct, and that zero automated disciplinary action exists.

---

### 3.7 Telemetry Completeness and Monitoring Integrity Model

The risk engine explicitly distinguishes between five operational monitoring conditions to avoid conflating missing telemetry with clean behavior:

1. **Observed Event with Zero Risk Contribution:** An innocuous action occurred (e.g., question navigation within normal dwell bounds, or an accidental micro-blur $< 1000\text{ ms}$ with $0.2\times$ weight) that was successfully ingested and scored with negligible point contribution.
2. **No Suspicious Event Observed During Valid Monitoring:** Telemetry streams flowed uninterrupted throughout the attempt (verified via regular heartbeats), but zero anomalous events occurred. This represents a legitimate clean baseline ($R_{\text{common}} = 0.00$, `telemetry_completeness = 'COMPLETE'`).
3. **Telemetry Not Received (Unmonitored Channel):** A monitored channel was completely blocked or suppressed from the beginning of the attempt (e.g., student browser extension blocked clipboard events or websocket transport). The engine flags the missing channel.
4. **Telemetry Interrupted or Incomplete:** Telemetry was initially received, but connection drops or client freezes created unmonitored intervals ($> 45\text{s}$ heartbeat silence during answer submissions), triggering `TELEMETRY_STREAM_GAP`.
5. **Telemetry Intentionally Unavailable Under Approved Accommodation:** A monitoring channel (such as webcam capture) was disabled by policy under an authorized administrative accommodation (`camera_coverage = 'EXEMPT'`).

#### Core Invariants of the Completeness Model:
- **Missing Telemetry is Never Proof of Normal Behavior:** If telemetry was dropped or blocked, the platform **never** asserts that the student was well-behaved during the blackout. Instead, the result is visibly qualified as `PARTIAL` or `UNAVAILABLE`.
- **Zero Artificial Inflation:** The platform **never adds penalty points** to the risk score because telemetry was interrupted or unavailable. A technical failure or accommodation must not escalate a student's risk score.
- **Zero Automated Presumption of Misconduct:** A partial telemetry stream must never automatically trigger academic sanctions or automated exam failure. It alerts the human instructor to review the attempt timeline and examine the recorded video (if available) before forming a conclusion.
- **Completeness Field Definition:**
  Every record in `risk_assessments` stores:
  `telemetry_completeness`: Enum (`'COMPLETE'`, `'PARTIAL'`, `'UNAVAILABLE'`).
  - `COMPLETE`: All monitored browser telemetry channels were active without stream gaps $> 45\text{s}$.
  - `PARTIAL`: One or more browser channels experienced an interruption, stream gap, or missing telemetry segment, but at least one channel remained active.
  - `UNAVAILABLE`: Primary behavioral telemetry was completely absent or suppressed throughout the attempt.

---

## 4. Database Schema & Explainability Architecture

Upon attempt finalization (`SUBMITTED` or `AUTO_SUBMITTED`), the risk engine executes within a database transaction, writing the assessment to `risk_assessments` and inserting granular factor records into `risk_assessment_factors`.

### 4.1 Factor Attribution Schema

Each factor line in `risk_assessment_factors` explains a specific contribution:

```json
{
  "category": "TAB_WINDOW",
  "factor_key": "CUMULATIVE_TIME_AWAY",
  "severity_multiplier": 1.00,
  "points_added": 14.50,
  "details": {
    "total_away_seconds": 261,
    "threshold_10_percent_seconds": 360,
    "interval_count": 4,
    "union_merged": true
  }
}
```

```json
{
  "category": "CLIPBOARD",
  "factor_key": "COPY_BLUR_CORRELATION",
  "severity_multiplier": 1.50,
  "points_added": 4.50,
  "details": {
    "copy_event_id": "4c3b2a10-8f9e-4d2a-b6d1-c2e3f4a5b6c7",
    "associated_blur_event_id": "7d6c5b4a-3e2f-1a0b-9c8d-e7f6a5b4c3d2",
    "delta_seconds": 1.84
  }
}
```

---

## 5. Risk Formula Verification & Numerical Worked Examples

### 5.1 Mathematical Invariants & Verification Rules
The Behavioral Risk Scoring Engine enforces the frozen Phase 1 mathematical policy without exception:
1. **Strict Category Caps:**
   $$C_{\text{TAB}} = 35.00, \quad C_{\text{CLIP}} = 20.00, \quad C_{\text{TIME}} = 15.00, \quad C_{\text{FACE}} = 30.00$$
   $$\sum_{\text{common}} C_k = 35.00 + 20.00 + 15.00 = \mathbf{70.00}, \quad C_{\text{total}} = 70.00 + 30.00 = \mathbf{100.00}$$
2. **Interval Union Merging:** Overlapping away/blur intervals are merged via $T_{\text{away}} = \left|\bigcup I_{\text{away}}\right|$, eliminating artificial double-counting.
3. **Bounded Correlation Multiplier:** Correlated sequences (copy followed by blur within $\le 10\text{ seconds}$) elevate severity by **$1.5\times$**, strictly contained within category caps $C_{\text{CLIP}}$ and $C_{\text{TAB}}$.
4. **Idempotent Ingestion:** Duplicate event submissions (`ON CONFLICT (attempt_id, client_event_id) DO NOTHING`) produce zero duplicate rows; score delta is exactly $0.00$.
5. **Technical Gaps vs. Fraud:** Missing telemetry (`TELEMETRY_STREAM_GAP`) flags an audit note for human review, sets `telemetry_completeness = 'PARTIAL'`, but adds **0 points** to the risk formula ($S_k$). Technical dropouts do not artificially inflate risk scores.
6. **Mastery Neutrality:** Rapid overall exam completion with normal question dwell times adds **0 points** ($S_{\text{TIME}} = 0$). High knowledge mastery is never penalized.
7. **Universal Common Index ($R_{\text{common}}$):** All examinees are scored on the identical non-camera scale ($R_{\text{common}} \in [0.00, 70.00]$) across identical thresholds ($[0, 21)$ LOW, $[21, 49)$ MEDIUM, $[49, 70]$ HIGH). Camera monitoring is decoupled into an independent observational dimension ($S_{\text{FACE}} \in [0, 30]$).

All calculations below assume a standard **60-minute examination ($T_{\text{exam}} = 3600\text{ seconds}$)**, where the 10% exam duration threshold is:
$$0.10 \times 3600 = 360\text{ seconds}$$

---

### Worked Example 1: Complete Telemetry and Zero Events
- **Context:** Student completes the exam with complete, uninterrupted telemetry streams across all channels. No window blurs, no clipboard operations, no rapid timing anomalies, and continuous camera presence.
- **Telemetry State:** `telemetry_completeness = 'COMPLETE'`, `camera_coverage = 'AVAILABLE'`, `camera_status = 'MONITORED'`.
- **Calculations:**
  $$S_{\text{TAB}} = \mathbf{0.00}, \quad S_{\text{CLIP}} = \mathbf{0.00}, \quad S_{\text{TIME}} = \mathbf{0.00} \implies R_{\text{common}} = \mathbf{0.00 \text{ / } 70.00} \implies \mathbf{LOW}$$
  $$S_{\text{FACE}} = \mathbf{0.00 \text{ / } 30.00} \implies \mathbf{LOW}$$
- **UI & Review Outcome:**
  - Common Behavioral Score: `0.00 / 70.00`
  - Status Badge: `LOW (COMPLETE)`
  - Camera Observation: `0.00 / 30.00 (LOW)`
  - Optional Combined Reference: $R_{\text{reference}} = 0.00 / 100.00$.
- **Interpretation:** Legitimate clean attempt; verified complete telemetry confirming absence of anomalous activity.

---

### Worked Example 2: Complete Telemetry and Non-Zero Events
- **Context:** Standard student with complete telemetry exhibiting normal baseline activity: 4 window blurs ($T_{\text{away}} = 100\text{s}$) and 2 clipboard copies.
- **Telemetry State:** `telemetry_completeness = 'COMPLETE'`, `camera_coverage = 'AVAILABLE'`, `camera_status = 'MONITORED'`.
- **Calculations:**
  $$S_{\text{TAB}} = \min\left(35.00, \; [4 \times (1.0 \times 2.5)] + 20.00 \times \frac{100}{360}\right) = 10.00 + 5.56 = \mathbf{15.56}$$
  $$S_{\text{CLIP}} = \min(20.00, \; 2 \times [1.0 \times 3.0]) = \mathbf{6.00}$$
  $$S_{\text{TIME}} = \mathbf{0.00}$$
  $$R_{\text{common}} = 15.56 + 6.00 + 0.00 = \mathbf{21.56 \text{ / } 70.00} \implies \mathbf{MEDIUM}$$
  $$S_{\text{FACE}} = \mathbf{0.00 \text{ / } 30.00} \implies \mathbf{LOW}$$
- **UI & Review Outcome:**
  - Common Behavioral Score: `21.56 / 70.00`
  - Status Badge: `MEDIUM (COMPLETE)`
  - Camera Observation: `0.00 / 30.00 (LOW)`
  - Optional Combined Reference: $R_{\text{reference}} = 21.56 + 0.00 = 21.56 / 100.00$.

---

### Worked Example 3: Missing Clipboard Telemetry (Channel Blocked)
- **Context:** Student's browser extension or local policy blocks the clipboard event listener. Tab and timing streams arrive with continuous heartbeats, but clipboard telemetry is absent throughout the attempt.
- **Telemetry State:** `telemetry_completeness = 'PARTIAL'`, `camera_coverage = 'AVAILABLE'`, `camera_status = 'MONITORED'`.
- **Observed Events:** 2 micro-blurs ($S_{\text{TAB}} = 5.00$), 0 clipboard events reported ($S_{\text{CLIP}} = 0.00$), 0 timing anomalies ($S_{\text{TIME}} = 0.00$).
- **Calculations:**
  $$R_{\text{common}} = 5.00 + 0.00 + 0.00 = \mathbf{5.00 \text{ / } 70.00} \implies \mathbf{LOW}$$
  $$S_{\text{FACE}} = \mathbf{0.00 \text{ / } 30.00} \implies \mathbf{LOW}$$
- **Completeness & Audit Policy:**
  - The missing clipboard channel adds **0 points** to the score (no artificial inflation).
  - However, because a channel was unmonitored, the attempt is **NOT classified as a verified clean session**.
  - `risk_assessments.telemetry_completeness` is recorded as `'PARTIAL'`.
  - System logs audit warning: `TELEMETRY_CHANNEL_MISSING: {channel: 'CLIPBOARD'}`.
- **UI & Review Outcome:**
  - Common Behavioral Score: `5.00 / 70.00`
  - Status Badge: `LOW (PARTIAL TELEMETRY)` *(amber indicator)*
  - UI Notice: *"Clipboard channel unmonitored. Score reflects observed tab and timing activity only."*

---

### Worked Example 4: Interrupted Tab-Focus Telemetry (Stream Gap Mid-Exam)
- **Context:** Student writes the first 20 minutes with normal telemetry ($S_{\text{TAB}} = 3.50$). At minute 20, client script freezes or network drops heartbeats for 40 minutes while answers continue saving.
- **Telemetry State:** `telemetry_completeness = 'PARTIAL'`, `camera_coverage = 'AVAILABLE'`, `camera_status = 'MONITORED'`.
- **Observed Events:** Watchdog synthesizes `TELEMETRY_STREAM_GAP` (duration 2400s).
- **Calculations:**
  - `TELEMETRY_STREAM_GAP` adds **0.00 points** to $S_{\text{TAB}}$.
  $$R_{\text{common}} = 3.50 + 0.00 + 0.00 = \mathbf{3.50 \text{ / } 70.00} \implies \mathbf{LOW}$$
  $$S_{\text{FACE}} = \mathbf{0.00 \text{ / } 30.00} \implies \mathbf{LOW}$$
- **UI & Review Outcome:**
  - Common Behavioral Score: `3.50 / 70.00`
  - Status Badge: `LOW (PARTIAL TELEMETRY)` *(amber warning)*
  - UI Timeline: Displays highlighted gap between min 20 and 60, prompting instructor to check video playback.
  - Ethical Guarantee: Gap is never converted into automated risk points or disciplinary action.

---

### Worked Example 5: Camera-Exempt Attempt (Approved Accommodation)
- **Context:** Student with approved disability accommodation (`camera_coverage = 'EXEMPT'`). Exhibits identical non-camera activity as Example 2: 4 blurs ($T_{\text{away}} = 100\text{s}$) and 2 copies.
- **Telemetry State:** `telemetry_completeness = 'COMPLETE'`, `camera_coverage = 'EXEMPT'`, `camera_status = 'NOT_MONITORED'`.
- **Calculations:**
  $$S_{\text{TAB}} = \mathbf{15.56}, \quad S_{\text{CLIP}} = \mathbf{6.00}, \quad S_{\text{TIME}} = \mathbf{0.00} \implies R_{\text{common}} = \mathbf{21.56 \text{ / } 70.00} \implies \mathbf{MEDIUM}$$
  $$S_{\text{FACE}} = \text{NULL}$$
- **Parity & Review Outcome:**
  - Common Behavioral Score: `21.56 / 70.00`
  - Status Badge: `MEDIUM (COMPLETE)`
  - Camera Observation: `NOT_MONITORED (EXEMPT)`
  - Optional Combined Reference: `NULL`
  - Mandatory Notice: *"Camera proctoring was NOT MONITORED under an approved administrative accommodation. Non-monitoring carries zero penalty under university accessibility policy."*
  - Parity Proof: Identical common score ($21.56$) and identical risk band (**MEDIUM**) as unaccommodated student in Example 2.

---

### Worked Example 6: Camera Technically Unavailable (Technical Dropout)
- **Context:** Exam requires camera monitoring. Camera works for 5 minutes ($S_{\text{FACE}} = 0.00$), then crashes due to an OS hardware disconnect. Desktop telemetry continues normally ($S_{\text{TAB}} = 1.06, S_{\text{CLIP}} = 0.00, S_{\text{TIME}} = 0.00$).
- **Telemetry State:** `telemetry_completeness = 'COMPLETE'` (browser channels intact), `camera_coverage = 'UNAVAILABLE'`, `camera_status = 'NOT_MONITORED'`.
- **Calculations:**
  $$R_{\text{common}} = 1.06 + 0.00 + 0.00 = \mathbf{1.06 \text{ / } 70.00} \implies \mathbf{LOW}$$
  $$S_{\text{FACE}} = \text{NULL}$$
- **UI & Review Outcome:**
  - Common Behavioral Score: `1.06 / 70.00`
  - Status Badge: `LOW (COMPLETE)`
  - Camera Observation: `NOT_MONITORED (TECHNICAL_DROPOUT)` *(blue info badge)*
  - Audit Event: `CAMERA_TELEMETRY_UNAVAILABLE` logged with crash timestamp. Zero penalty points added.

---

### Supplementary Case 7: Strict Boundary Classifications
- **Case 7A (LOW/MEDIUM Boundary):** $S_{\text{TAB}} = 15.00, S_{\text{CLIP}} = 6.00, S_{\text{TIME}} = 0.00 \implies R_{\text{common}} = 21.00$.
  - Threshold rule: $[0.00, 21.00)$ is LOW; $[21.00, 49.00)$ is MEDIUM.
  - Classification: **MEDIUM** ($21.00$ is inclusive in MEDIUM).
- **Case 7B (MEDIUM/HIGH Boundary):** $S_{\text{TAB}} = 30.00, S_{\text{CLIP}} = 15.00, S_{\text{TIME}} = 4.00 \implies R_{\text{common}} = 49.00$.
  - Threshold rule: $[21.00, 49.00)$ is MEDIUM; $[49.00, 70.00]$ is HIGH.
  - Classification: **HIGH** ($49.00$ is inclusive in HIGH).

---

### Supplementary Case 8: Camera Anomaly with Low Common Score
- **Context:** Student remains on tab ($S_{\text{TAB}} = 0.50, S_{\text{CLIP}} = 0.00, S_{\text{TIME}} = 0.00 \implies R_{\text{common}} = 0.50$ [**LOW**]), but webcam detects persistent second person and absence ($T_{\text{multi}} = 1800\text{s}$, $N = 8 \implies S_{\text{FACE}} = 22.00$ [**HIGH**]).
- **UI Display:**
  - Common Behavioral Score: `0.50 / 70.00 (LOW)`
  - Camera Observation: `22.00 / 30.00 (HIGH - MULTIPLE_FACES)`
- **Value:** Separated reporting prevents false desktop inflation while alerting instructor to visual evidence.

---

### Supplementary Case 9: Severe Multi-Channel Collusion
- **Context:** $S_{\text{TAB}} = 35.00$ (capped), $S_{\text{CLIP}} = 18.00$, $S_{\text{TIME}} = 8.00 \implies R_{\text{common}} = 61.00$ (**HIGH**); $S_{\text{FACE}} = 26.33$ (**HIGH**).
- **UI Display:** Both channels flagged as **HIGH**, triggering prioritized instructor video investigation.

---

### 5.2 Summary Parity & Verification Table

| Test Case | Scenario Description | $S_{\text{TAB}}$ | $S_{\text{CLIP}}$ | $S_{\text{TIME}}$ | $R_{\text{common}}$ (0–70) | Common Band | Telemetry Completeness | Camera Coverage | Camera Status | $S_{\text{FACE}}$ (0–30) | UI Presentation Badge |
| :---: | :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |
| **1** | Complete Telemetry & Zero Events | 0.00 | 0.00 | 0.00 | **0.00** | **LOW** | `COMPLETE` | `AVAILABLE` | `MONITORED` | 0.00 | `LOW (COMPLETE)` |
| **2** | Complete Telemetry & Non-Zero Events | 15.56 | 6.00 | 0.00 | **21.56** | **MEDIUM** | `COMPLETE` | `AVAILABLE` | `MONITORED` | 0.00 | `MEDIUM (COMPLETE)` |
| **3** | Missing Clipboard Telemetry | 5.00 | 0.00 | 0.00 | **5.00** | **LOW** | `PARTIAL` | `AVAILABLE` | `MONITORED` | 0.00 | `LOW (PARTIAL TELEMETRY)` |
| **4** | Interrupted Tab Telemetry (Stream Gap)| 3.50 | 0.00 | 0.00 | **3.50** | **LOW** | `PARTIAL` | `AVAILABLE` | `MONITORED` | 0.00 | `LOW (PARTIAL TELEMETRY)` |
| **5** | Camera-Exempt (Approved Accommodation)| 15.56 | 6.00 | 0.00 | **21.56** | **MEDIUM** | `COMPLETE` | `EXEMPT` | `NOT_MONITORED`| — | `MEDIUM (EXEMPT NOTICE)` |
| **6** | Camera Technically Unavailable | 1.06 | 0.00 | 0.00 | **1.06** | **LOW** | `COMPLETE` | `UNAVAILABLE`| `NOT_MONITORED`| — | `LOW (CAMERA DROPOUT)` |
| **7A**| Exact LOW/MEDIUM Boundary | 15.00 | 6.00 | 0.00 | **21.00** | **MEDIUM** | `COMPLETE` | `AVAILABLE` | `MONITORED` | 0.00 | `MEDIUM (COMPLETE)` |
| **7B**| Exact MEDIUM/HIGH Boundary | 30.00 | 15.00 | 4.00 | **49.00** | **HIGH** | `COMPLETE` | `AVAILABLE` | `MONITORED` | 0.00 | `HIGH (COMPLETE)` |
| **8** | Camera Anomaly Only (Multi-Person) | 0.50 | 0.00 | 0.00 | **0.50** | **LOW** | `COMPLETE` | `AVAILABLE` | `MONITORED` | 22.00 | `LOW [Cam: HIGH]` |
| **9** | Severe Multi-Channel Collusion | 35.00 | 18.00 | 8.00 | **61.00** | **HIGH** | `COMPLETE` | `AVAILABLE` | `MONITORED` | 26.33 | `HIGH [Cam: HIGH]` |

---

## 6. Human-in-the-Loop Governance & Ethical Principles

### 6.1 Mandatory System Disclaimer
To comply with academic fairness and data protection governance, the following disclaimer is **permanently rendered** in the user interface adjacent to every risk score display, instructor review panel, and exported PDF report:

> **Mandatory Academic Notice:**  
> *"The behavioral risk score indicates potentially anomalous telemetry patterns and DOES NOT prove cheating. It is an advisory index intended solely to guide human instructor review. The institution strictly prohibits automated punitive actions, grade reductions, or academic sanctions based solely on this score."*

### 6.2 Zero Automated Disciplinary Action
The platform architecture provides **no programmatic pathway** for an algorithm to alter student grades, disqualify attempts, or apply disciplinary flags. All scoring outputs are read-only advisory inputs for the assigned instructor, who retains sole adjudicative authority.

---

## 7. Architectural Verification & Traceability

| Requirement ID | Specification Section | Implementation Mechanism | Verification Test |
| :--- | :--- | :--- | :--- |
| **FR-MON-001** | §2.1 | DOM listener without clipboard payload access | Test clipboard copy; assert `metadata` contains target element only, zero text. |
| **FR-MON-002** | §2.2 | Blur listener with $< 1000\text{ ms}$ micro-blur filter | Trigger 500 ms blur; assert severity multiplier is $0.2\times$. |
| **FR-MON-003** | §2.3 | MediaPipe BlazeFace (0.5–1.0 Hz in WASM) | Verify execution in volatile RAM; assert zero image transmission. |
| **FR-MON-004** | §2.5 | Batched REST API with `ON CONFLICT DO NOTHING` | Simulate network drop; flush duplicate batch; verify idempotency. |
| **FR-MON-005** | §2.6 | 15s heartbeats & 45s watchdog rule | Submit answer with disabled telemetry; assert `TELEMETRY_STREAM_GAP` logged. |
| **FR-RISK-001** | §3.1–§3.5 | Mathematical formula with caps summing to 100 | Execute Scenarios 1–8; assert exact numerical parity and bound $R \le 100$. |
| **FR-RISK-002** | §6.1 | Permanent UI governance disclaimer | Inspect review UI components; assert banner is present and unremovable. |
