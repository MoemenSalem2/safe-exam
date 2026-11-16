# Privacy, Ethics, and Legal Assessment

## 1. Regulatory Context: European Union & Poland
This assessment evaluates the legal, ethical, and institutional data-protection requirements for deploying the **Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring** within higher education institutions in the Republic of Poland and the European Union:
- **Regulation (EU) 2016/679 (General Data Protection Regulation - GDPR)**
- **Polish Act on the Protection of Personal Data of 10 May 2018** (*Ustawa z dnia 10 maja 2018 r. o ochronie danych osobowych*, Dz.U. 2018 poz. 1000)
- **Polish Law on Higher Education and Science of 20 July 2018** (*Ustawa z dnia 20 lipca 2018 r. - Prawo o szkolnictwie wyższym i nauce*, Dz.U. 2018 poz. 1668, notably **Article 76a** regulating the remote verification of learning outcomes)
- **Guidelines of the Polish Personal Data Protection Office (UODO - *Urząd Ochrony Danych Osobowych*)** regarding remote examinations, audio/video monitoring, and student personal data processing.
- **European Data Protection Board (EDPB) Guidelines 3/2019** on the processing of personal data through video devices.
- **EDPB Guidelines 05/2020** on consent under Regulation 2016/679.
- **Article 29 Working Party / EDPB Guidelines on Data Protection Impact Assessments (WP 248 rev.01)**.

> [!IMPORTANT]
> **Legal Nature of this Document:** This document provides technical and data-protection-by-design recommendations from a software engineering perspective. It does **not** constitute formal legal counsel. Institutional deployment requires formal review, approval, and adoption by the university's Data Protection Officer (DPO / *Inspektor Ochrony Danych*), Legal Department, and Academic Senate.

---

## 2. Audio and Video Processing Architecture & Scope

Following institutional requirements, the platform captures, uploads, and securely stores **synchronized webcam video and microphone audio** during active examinations.

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                              PROCESSING TAXONOMY UNDER GDPR                            │
├─────────────────────────┬──────────────────────────────┬───────────────────────────────┤
│ 1. ORDINARY PERSONAL    │ 2. SYNCHRONIZED AUDIO &      │ 3. SPECIAL CATEGORY /         │
│    DATA PROCESSING      │    VIDEO RECORDINGS          │    BIOMETRIC IDENTIFICATION   │
├─────────────────────────┼──────────────────────────────┼───────────────────────────────┤
│ • Name, university      │ • Webcam video & microphone  │ • Biometric identification /  │
│   email, student ID     │   audio captured in browser  │   facial recognition:         │
│ • Selected exam answers │ • Sliced into 10s chunks     │   EXTRACTING UNIQUE TEMPLATES │
│ • Network IP, timestamps│ • Persisted in encrypted,    │   FOR 1:1 OR 1:N MATCHING.    │
│ • Telemetry metadata    │   private server storage     │   ➔ STRICTLY PROHIBITED       │
│   (blur durations)      │ • Solely for human review    │     AND NOT IMPLEMENTED.      │
│ ➔ Article 6 GDPR        │ ➔ Article 4(1) & 4(2) GDPR   │ ➔ Article 9 GDPR              │
└─────────────────────────┴──────────────────────────────┴───────────────────────────────┘
```

### 2.1 Audio/Video Processing Guardrails & Strict Prohibitions
To ensure strict necessity and proportionality, the platform operates under absolute functional boundaries:
1. **Audio Scope:** Captured **solely for human evidentiary playback** by assigned instructors and integrity administrators.
2. **Prohibited Audio Capabilities:**
   - No voice recognition or speaker identification.
   - No acoustic voice biometrics or voiceprint extraction.
   - No emotion or cognitive stress analysis from acoustic signals.
   - No automated speech-to-text transcription or NLP scraping.
   - No automated cheating deductions or penalties based on sound levels.
3. **Prohibited Video Capabilities:**
   - No facial recognition or biometric template matching.
   - No identity verification against official ID cards.
   - No gaze-tracking cheating accusations.
4. **Mandatory Human Governance:** The platform is architecturally forbidden from automatically declaring that a student cheated or imposing disciplinary consequences based on video or audio telemetry.

---

## 3. Lawful Basis for Processing (Article 6 GDPR) and the Power Imbalance

### 3.1 Electronic Examinations Authority vs. GDPR Lawful Basis
Article 76a of the Polish *Law on Higher Education and Science* empowers higher education institutions to conduct examinations using electronic communication tools and verify student identity and learning outcomes.
- **Strict Scope of Article 76a:** Article 76a establishes the institutional and statutory competence of a university to administer examinations remotely.
- **Critical Legal Distinction:** Legal authority to organize electronic examinations does **not** automatically grant a blanket lawful basis under GDPR for every form of behavioral telemetry or continuous audio/video recording.
- The university, as Data Controller, must independently identify, document, and defend a valid lawful basis under Article 6(1) for each distinct personal data processing purpose.

### 3.2 Evaluation of Candidate Lawful Bases under GDPR Article 6
1. **Public Interest / Exercise of Official Authority (Article 6(1)(e) GDPR):**
   - *Scope:* Processing necessary for the performance of a task carried out in the public interest or in the exercise of official authority vested in the controller.
   - *Decoupling from Engineering Assumptions:* The engineering team **cannot assume** that Article 6(1)(e) applies automatically. The university Data Protection Officer (DPO) and legal counsel must assess whether the university's statutory mission, national higher education enactments, and institutional regulations specifically authorize continuous audio/video surveillance as a proportionate means of knowledge verification.
   - *Institutional Prerequisite:* If deemed applicable by legal counsel, this basis requires formal incorporation of remote examination monitoring parameters into the university's internal **Study Regulations (*Regulamin studiów*)**, formally enacted by the university Academic Senate.
2. **Explicit Consent (Article 6(1)(a) GDPR):**
   - *Scope:* Freely given, specific, informed, and unambiguous indication of the data subject's wishes.
   - *Power Imbalance Assessment:* In higher education, the hierarchical relationship between the university and the student creates a recognized power imbalance (EDPB Guidelines 05/2020). If refusal leads to academic disadvantage (e.g. failing a required course, delaying graduation, or forfeiting an exam session), consent cannot be deemed "freely given".
   - *Evaluation of Alternatives:* Consent is legally defensible **only if** the institution provides an accessible, non-penalizing, and non-discriminatory alternative. **Crucially, an on-campus paper examination cannot be presumed to be an automatically sufficient legal alternative in every circumstance** (e.g. for accredited distance-learning degree programs, geographically remote students, or students with documented physical immobility).

> [!IMPORTANT]
> **Status:** The formal determination of the lawful basis for each processing purpose remains an **unresolved institutional governance decision pending formal DPO and legal counsel ratification**.

---

## 4. Mandatory Questions Requiring University DPO Resolution

Prior to live institutional deployment, the university Data Protection Officer and Legal Department must formally resolve:
1. **Determination of Lawful Basis per Purpose:** Formally approving the legal grounds (Article 6(1)(e) vs. Article 6(1)(a) with institutional alternatives) for:
   - Real-time client-side face presence detection.
   - Behavioral telemetry event logging (tab switching, blur intervals).
   - Continuous synchronized audio/video recording.
   - Long-term storage of media for academic integrity appeals.
2. **Proportionality and Necessity Assessment of Audio Capture:** Determining whether ambient domestic audio recording is strictly necessary for all examinations or disproportionately intrusive, and whether it must be restricted to specific high-stakes degree certifications.
3. **Execution and Formal Approval of DPIA:** Conducting and formally signing off on the Data Protection Impact Assessment (GDPR Article 35).
4. **Ratification of Retention Windows:** Legally approving the duration of active media retention (e.g. 30 days vs. 60 days vs. 90 days) and criteria for legal holds based on grade appeal deadlines.
5. **Third-Party Domestic Privacy Policy:** Providing official institutional guidance and legal disclaimers for examinees regarding household members who may be captured on audio/video in domestic spaces.

---

## 5. Automated Decision-Making and Human-in-the-Loop Safeguards (Article 22 GDPR)

GDPR Article 22(1) establishes that individuals have the right **not to be subject to a decision based solely on automated processing, including profiling, which produces legal effects concerning them or similarly significantly affects them**.

### 5.1 Platform Governance Guardrails:
1. **Advisory Decision Support Exclusively:** The Behavioral Risk Scoring Engine is architecturally restricted to providing decision-support indicators for human instructors.
2. **Strict Prohibition of Automated Sanctions:** The platform cannot automatically fail an examinee, deduct grade points, invalidate an attempt, or initiate disciplinary action based on video, audio, or risk scores.
3. **Mandatory Prominent Warning:** All views displaying risk metrics render the following statement:
   > *"The behavioral risk score indicates potentially anomalous telemetry patterns and DOES NOT prove cheating. It is an advisory index intended solely to guide human instructor review."*
4. **Right to Contest and Human Intervention (Article 22(3) & Recital 71):** Examinees have the right to request human review, present explanations for anomalies (e.g. ambient domestic noise, dual-monitor desktop setup), and contest instructor determinations.

---

## 6. Comprehensive Privacy Safeguards & Data Minimization

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                             DATA PROTECTION SAFEGUARDS                                 │
├─────────────────────┬────────────────────────────────┬─────────────────────────────────┤
│ PRINCIPLE           │ ENGINEERING IMPLEMENTATION     │ RESIDUAL RISK & CONTROLS        │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Data Minimization   │ • Video capped at 480p/720p    │ Raw files encrypted at rest     │
│ (Art. 5(1)(c))      │ • No raw video in DB           │ with AES-256 (SSE-S3).          │
│                     │ • Audio captured without NLP   │                                 │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Purpose Limitation  │ • Media restricted solely to   │ Database schemas prohibit       │
│ (Art. 5(1)(b))      │   exam integrity verification  │ cross-course media sharing.     │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Storage Limitation  │ • Proposed: Media purged after │ Pending university Senate /     │
│ (Art. 5(1)(e))      │   30–90 days (unless hold)     │ DPO policy formalization.       │
│                     │ • Checksums kept for audit     │                                 │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Integrity &         │ • TLS 1.3 in transit           │ Private storage bucket; zero    │
│ Confidentiality     │ • AES-256 storage at rest      │ public read access.             │
│ (Art. 5(1)(f))      │ • RBAC + Resource Ownership    │                                 │
├─────────────────────┼────────────────────────────────┼─────────────────────────────────┤
│ Transparency        │ • Pre-exam GDPR notice (Art 13)│ Explicit acknowledgment check   │
│ (Art. 12 & 13)      │ • Persistent ● REC + MIC badge │ required before attempt launch. │
└─────────────────────┴────────────────────────────────┴─────────────────────────────────┘
```

### 6.1 Recording Exemptions and Accessibility Accommodations
- **Hardware/Environmental Inability:** If an examinee lacks a functioning webcam or microphone, or has severe domestic privacy constraints, the system provides an alternative workflow:
  - If approved by the institution, the student is scheduled for an **on-campus computer laboratory examination**.
  - Alternatively, the exam is configured with `recording_exempt: true`.
- **Special Educational Needs and Disability Protection:**
  - Students with physical, neurological, or psychological conditions (e.g. ADHD, motor tics, anxiety) are protected.
  - **Zero Medical Data Storage:** The platform **strictly prohibits storing medical diagnoses, disability certificates, or health explanations** in the database.
  - Accommodations are represented purely by an administrative functional flag: `recording_exempt: true` authorized by the university disability office.
