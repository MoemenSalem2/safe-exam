# MVP Scope & Feature Phasing

## 1. Phasing Strategy
To guarantee that the graduation project reaches a complete, fully tested, and demonstrable state within academic constraints, features are strictly segmented into three tiers:
1. **MVP (Minimum Viable Product):** The core baseline necessary for an end-to-end, functional academic examination demonstration.
2. **Advanced Features:** High-value enhancements implemented in later phases if time permits.
3. **Future Improvements:** Long-term architectural extensions excluded from the graduation project lifecycle.

---

## 2. Feature Classification Matrix

| Domain | Minimum Viable Product (MVP) | Advanced Features | Future Improvements (Out of Scope) |
| :--- | :--- | :--- | :--- |
| **Authentication & RBAC** | - Email/password registration (strictly defaults to `STUDENT`)<br>- Argon2id / bcrypt password hashing<br>- JWT access (15m) + httpOnly refresh tokens<br>- Refresh token rotation with reuse detection<br>- Student & Instructor role guards | - Email verification workflow<br>- Password reset with expiring tokens<br>- Institutional SSO / OAuth2 integration | - Multi-Factor Authentication (TOTP / WebAuthn)<br>- Enterprise LDAP / Active Directory sync |
| **Exam Management** | - Create, edit (draft), publish, close exams<br>- Duration in minutes configuration<br>- Passing percentage configuration<br>- Configurable attempt limits (`max_attempts`)<br>- Structural freezing once attempts exist<br>- Single & Multiple Choice questions<br>- Point assignments per question | - Scheduled exam release windows (start/end)<br>- Bulk question import via JSON/CSV<br>- Question pools & randomized ordering per student | - Complex question types (free text, file upload, code runner)<br>- LaTeX equation editor integration |
| **Exam Execution** | - Single active attempt enforcement (`WHERE status = 'IN_PROGRESS'`)<br>- Multi-attempt sequencing (`attempt_number`)<br>- Authoritative server countdown timer<br>- Question navigation panel<br>- Answer autosaving on option click<br>- Manual submission confirmation<br>- Auto-submission upon timeout | - Fullscreen API locking with warning modal<br>- Network disconnect retry buffer in LocalStorage / IndexedDB<br>- Visual review grid (flagging questions for review) | - Offline progressive web app (PWA) sync<br>- Native lockdown browser wrapper (Electron) |
| **Automated Grading** | - Instant server-side objective grading<br>- Calculation of percentage and pass/fail<br>- Student results overview (score & status) | - Configurable deferred result release<br>- Question-by-question review with answer keys<br>- Instructor grade override capability with audit log | - Subjective/essay AI-assisted grading<br>- Psychometric item analysis (Cronbach's alpha) |
| **A/V Recording & Storage** | **Synchronized Audio & Video Recording:**<br>- Browser MediaRecorder capture (video + mic audio)<br>- 10-second chunked upload via REST with 7-step durable acceptance transaction (SHA-256 checks, idempotent 200 vs 409 Conflict)<br>- Private storage repository (`LOCAL_DISK` driver outside web root)<br>- Sequential stream assembly & container normalization (`ffmpeg -c copy`)<br>- Sandboxed `ffprobe` container inspection (unprivileged user, tmpfs, `--net=none`, RAM/CPU caps)<br>- Server-side finalization gate before `AVAILABLE` (with `FINALIZING_RETRY` & configurable grace period)<br>- Backend-proxied HTTP Range streaming with real-time token revocation for assigned instructors<br>- Strictly separated download permission (`recordings:download`)<br>- Recording exemption workflow (`recording_exempt: true`) | - MinIO / S3-compatible cloud object storage driver<br>- Multi-party signed deletion workflows<br>- Advanced transcode format conversions | - Automated speech transcription / NLP<br>- Voice recognition or speaker identification<br>- Emotion analysis from voice<br>- Real-time WebSocket live proctoring |
| **Behavioral Monitoring** | **Component 1:** Tab & Window monitoring (Visibility API, blur/focus, duration away, interval union)<br>**Component 2:** Clipboard monitoring (copy, paste, cut shortcuts)<br>**Component 3:** Timing telemetry (per-question dwell time, answer selection timestamps)<br>**Component 4:** Camera presence detection (MediaPipe Face Detection at 0.5–1 Hz: absent face, multiple faces)<br>- Idempotent batch telemetry ingestion (`client_event_id`) | - Heartbeat and telemetry gap detection (`TELEMETRY_STREAM_GAP`)<br>- Statistical cohort dwell time outlier detection (Z-scores across all examinees) | - Biometric facial recognition/identity verification<br>- Gaze/eye tracking claims<br>- Secondary mobile camera pairing |
| **Risk Scoring Engine** | - Pure modular scoring function<br>- Transparent mathematical formula (0–100)<br>- Category score caps summing to 100 ($C_{\text{TAB}}=35, C_{\text{CLIP}}=20, C_{\text{FACE}}=30, C_{\text{TIME}}=15$)<br>- Cooldown deduplication (3–5s)<br>- Non-additive cross-category correlation coupling<br>- Provisional bands (LOW: 0–29, MED: 30–69, HIGH: 70–100)<br>- Explainable JSON factor breakdown<br>- Required advisory disclaimer | - Dynamic exam duration normalization curve<br>- Customizable instructor risk sensitivity presets (Lenient, Normal, Strict) | - Machine learning anomaly detection models<br>- Automated disciplinary sanctions |
| **Reporting & Audit** | - Instructor attempt table with risk badges and recording status<br>- Detail modal with synchronized A/V player and event timeline<br>- Factor contribution breakdown chart<br>- Append-only database audit log (streaming and download actions) | - Exportable PDF/CSV behavioral audit report<br>- Question-level aggregate difficulty analytics | - Real-time live proctoring dashboard with WebSockets<br>- Centralized SIEM audit forwarding |

---

## 3. Recommended Implementation Sequence

```
[Phase 4: Core Exam & Autosave] ──► [Phase 5: Telemetry Pipeline] ──► [Phase 6: MediaPipe Face Detection] ──► [Phase 6.5: A/V Recording & Chunked Upload]
```

### Justification:
Developing core examination execution and telemetry ingestion first ensures that the foundation is stable before layering in continuous media streaming, chunk reconciliation, and private storage drivers.
