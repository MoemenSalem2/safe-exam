# Recording Privacy, Audio/Video Governance, and Retention Policy

## 1. Regulatory Context & Processing Scope
This document specifies the privacy-by-design architecture, ethical guardrails, and retention policies for synchronized **webcam video and microphone audio recordings** captured during examinations on the **Secure Smart Examination Platform**.

Under Regulation (EU) 2016/679 (GDPR) and the Polish Act on the Protection of Personal Data of 10 May 2018, capturing and persisting audio and video from a student's private domestic living space constitutes a significant interference with privacy rights, requiring rigorous necessity, proportionality, and security safeguards.

---

## 2. Distinction Between Remote Examination Authority and GDPR Lawful Basis

### 2.1 The Scope of Article 76a of the Polish Law on Higher Education and Science
Article 76a of the Polish *Law on Higher Education and Science* empowers higher education institutions to conduct examinations using electronic communication tools and verify student identity and learning outcomes.
- **Strict Scope of Article 76a:** Article 76a establishes the institutional and statutory competence of a university to administer examinations remotely.
- **Legal Qualification:** Article 76a **does NOT automatically establish the GDPR lawful basis** for capturing, transmitting, storing, reviewing, or retaining webcam video or ambient domestic audio recordings.
- The university, acting as Data Controller, must independently identify, assess, document, and defend a valid lawful basis under GDPR Article 6(1) for each distinct personal data processing purpose associated with the examination platform.

### 2.2 Evaluation of Candidate Lawful Bases under GDPR Article 6
1. **Public Interest / Exercise of Official Authority (Article 6(1)(e) GDPR):**
   - *Scope:* Processing necessary for the performance of a task carried out in the public interest or in the exercise of official authority vested in the controller.
   - *Institutional Prerequisite:* The engineering team **cannot assume** that Article 6(1)(e) applies automatically. The university Data Protection Officer (DPO) and legal counsel must assess whether the university's statutory mission, national higher education enactments, and institutional regulations specifically authorize continuous audio/video surveillance as a proportionate means of knowledge verification.
   - *Regulatory Adoption:* If deemed applicable by legal counsel, this basis requires formal incorporation of remote examination monitoring parameters into the university's internal **Study Regulations (*Regulamin studiów*)**, formally enacted by the university Academic Senate.
2. **Explicit Consent (Article 6(1)(a) GDPR):**
   - *Scope:* Freely given, specific, informed, and unambiguous indication of the data subject's wishes.
   - *Power Imbalance Assessment:* In higher education, the hierarchical relationship between the university and the student creates a recognized power imbalance (EDPB Guidelines 05/2020). If a student cannot refuse consent without suffering academic detriment (e.g. failing a required course, delaying graduation, or forfeiting an exam session), consent cannot be deemed "freely given".
   - *Non-Monitored Alternatives:* Consent is not categorically impossible, but it is legally defensible **only if** the institution provides an accessible, non-penalizing, and non-discriminatory alternative. **Crucially, an on-campus paper examination cannot be presumed to be an automatically sufficient legal alternative in every circumstance** (e.g. for distance-learning degree programs, geographically remote students, or students with physical immobility).

> [!IMPORTANT]
> **Status:** The formal determination of the lawful basis for each processing purpose remains an **unresolved institutional governance decision pending formal DPO and legal counsel ratification**.

---

## 3. Mandatory Questions Requiring University DPO Resolution

Prior to live institutional deployment, the university Data Protection Officer and Legal Department must formally resolve:
1. **Determination of Lawful Basis per Purpose:** Formally approving the legal grounds (Article 6(1)(e) vs. Article 6(1)(a) with institutional alternatives) for:
   - Real-time client-side face presence detection.
   - Behavioral telemetry event logging (tab switching, blur intervals).
   - Continuous synchronized audio/video recording.
   - Long-term storage of media for academic integrity appeals.
2. **Proportionality and Necessity Assessment of Audio Capture:** Determining whether ambient domestic audio recording is strictly necessary for all examinations or disproportionately intrusive, and whether it must be restricted to specific high-stakes degree certifications.
3. **Execution and Approval of DPIA:** Conducting and formally signing off on the Data Protection Impact Assessment (GDPR Article 35).
4. **Ratification of Retention Windows:** Legally approving the duration of active media retention (e.g. 30 days vs. 60 days vs. 90 days) and criteria for legal holds.
5. **Third-Party Domestic Privacy Policy:** Providing official institutional guidance and disclaimers for examinees regarding household members who may be captured on audio/video.

---

## 4. Audio/Video Processing Principles & Strict Prohibitions

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        AUDIO & VIDEO GOVERNANCE PRINCIPLES                             │
├─────────────────────┬────────────────────────────────┬─────────────────────────────────┤
│ PRINCIPLE           │ MANDATORY PLATFORM RULE        │ PROHIBITED CAPABILITIES        │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Audio Scope**     │ • Retained SOLELY for human    │ • Voice recognition             │
│                     │   evidentiary review           │ • Speaker identification        │
│                     │ • Synchronized with video      │ • Acoustic voice biometrics     │
│                     │ • Audio stream encrypted at rest│ • Emotion recognition from voice│
│                     │                                │ • Automated speech-to-text / AI │
│                     │                                │   content analysis / NLP        │
│                     │                                │ • Automated cheating conclusion │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Video Scope**     │ • Retained SOLELY for human    │ • Facial recognition            │
│                     │   evidentiary review           │ • Biometric identity matching   │
│                     │ • Encrypted at rest & transit  │ • Gaze-based cheating deduction │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ **Transparency**    │ • Explicit pre-exam notice     │ • Silent or unannounced mic     │
│                     │ • Persistent visible recording │   or camera activation          │
│                     │   indicators (● REC + MIC icon)│                                 │
└─────────────────────┴────────────────────────────────┴─────────────────────────────────┘
```

---

## 5. Granular Access Control and Permission Separation

Access to examination audio/video recordings is governed by the principle of least privilege. Access is **denied by default**.

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                        RECORDING PERMISSION TAXONOMY                                   │
├───────────────────────────────┬────────────────────────────────────────────────────────┤
│ PERMISSION                    │ OPERATIONAL SCOPE & BOUNDARIES                         │
├───────────────────────────────┼────────────────────────────────────────────────────────┤
│ `recordings:metadata:view`    │ View recording status, duration, file size, timestamps.│
├───────────────────────────────┼────────────────────────────────────────────────────────┤
│ `recordings:stream`           │ Stream synchronized video/audio via HTTP Range proxy.  │
│                               │ Does NOT grant file download permission!               │
├───────────────────────────────┼────────────────────────────────────────────────────────┤
│ `recordings:download`         │ Export raw media container (.webm/.mp4) to local disk. │
│                               │ Separately restricted; requires explicit authorization.│
├───────────────────────────────┼────────────────────────────────────────────────────────┤
│ `recordings:delete`           │ Permanently purge recording files prior to expiration. │
├───────────────────────────────┼────────────────────────────────────────────────────────┤
│ `recordings:retention:modify` │ Place legal hold or modify retention schedule.         │
├───────────────────────────────┼────────────────────────────────────────────────────────┤
│ `recordings:access:manage`    │ Grant temporary investigation access to third reviewer.│
└───────────────────────────────┴────────────────────────────────────────────────────────┘
```

- **Examinee (Student):** Denied all access. Students cannot view, stream, or download recordings.
- **Assigned Course Instructor:** Granted `recordings:metadata:view` and `recordings:stream` **strictly for examinations assigned to them** (`WHERE exam.instructor_id = req.user.id`). Instructors do **not** receive download or deletion permissions by default.
- **Academic Integrity Officer / Dean:** Granted `recordings:metadata:view`, `recordings:stream`, and conditional `recordings:download` for formal disciplinary hearings.
- **System Administrator:** Granted operational maintenance access. Direct streaming or downloading requires formal audit logging.

---

## 6. Retention, Deletion, and Backup Architecture

### 6.1 Configurable Retention Framework (Subject to Institutional Approval)
Retention periods are **configurable policy parameters**, not legally mandated constants:
- **Configurable Media Window:** Proposed default: **30 to 90 days** post-exam finalization, subject to the institution's official grade challenge window.
- **Criteria for Institutional Determination:**
  1. Grade appeal deadlines established in the university's Study Regulations.
  2. Disciplinary committee hearing schedules.
  3. Data minimization requirements under GDPR Article 5(1)(c).
- **Legal Hold Override:** Setting `legal_hold = true` pauses automated purge routines indefinitely for sessions under formal academic or legal dispute.

### 6.2 Multi-Tier Deletion and Backup Scrubbing
When a recording reaches its approved retention expiration:
1. **Primary Media Purge:** The assembled video/audio container is permanently deleted from private storage.
2. **Chunk & Cache Purge:** Temporary chunks in scratch storage and intermediate transcode caches are purged.
3. **Backup Lifecycle Reality:**
   - Backups captured during active retention contain media archives that cannot be surgically excised from immutable snapshot tapes/volumes.
   - **Policy:** Backups follow an automated backup rotation schedule (e.g. 30-day snapshot expiration). Data expires naturally upon backup cycle completion.
4. **Retention of Checksums and Metadata:**
   - After media files are deleted, the metadata row in `exam_recordings` is preserved with `recording_status: 'DELETED'` and `storage_path: NULL`.
   - The server integrity checksum is retained to serve as non-biometric, tamper-evident proof that the examination was authentically completed and recorded.
   - All deletion actions are logged in `video_playback_audits` without retaining the deleted media itself.

---

## 7. Camera and Microphone Exemptions & Accommodation Workflows

In compliance with Polish accessibility mandates and higher education equity standards:
1. **Accessibility Accommodations:** Students with certified sensory, physical, or psychological conditions may be granted an exemption from camera and/or microphone recording.
2. **Zero Medical Data Storage:** The platform **strictly prohibits recording medical diagnoses, disability certificates, or health details** in application databases. Accommodations are managed via an administrative functional flag: `recording_exempt: true`.
3. **Alternative Examination Mechanism:** For examinees lacking functioning hardware or refusing in-home recording, the university must provide accessible, non-penalizing alternatives evaluated and approved by institutional governance.
4. **Recording Failure != Academic Misconduct:** Hardware or network failures during audio/video upload are treated as technical incidents and **must never trigger an automatic accusation of cheating**.
