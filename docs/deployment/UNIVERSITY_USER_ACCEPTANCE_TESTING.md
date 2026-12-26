# SafeExam — University User Acceptance Testing (UAT) Plan

This plan defines the browser-based acceptance scenarios for institutional stakeholders evaluating SafeExam before university rollout.

> **Important Note on Media Recording:** Physical webcam and microphone capture has **not** been enabled or tested against physical hardware because the Institutional DPO Privacy Gate is intentionally locked (`DISABLED_PENDING_DPO_APPROVAL`). UAT verifies that recording stays disabled and clearly explains why.

---

## 1. Student UAT Scenarios

| ID | Scenario | Steps | Expected Result |
| :--- | :--- | :--- | :--- |
| `UAT-STU-01` | Registration & Login | Register a new student at `/register`, then sign in at `/login`. | Student account created with `STUDENT` role only; authenticated session redirects to `/student/dashboard`. |
| `UAT-STU-02` | MFA Enrollment & Verification | Open `/mfa/enroll`, scan QR code with authenticator app, confirm TOTP, save recovery codes, log out and log back in. | Login prompts for `/mfa/verify` TOTP code; valid code grants access. |
| `UAT-STU-03` | Assigned Exams & Instructions | View assigned exam on `/student/dashboard`, click to open `/student/exams/:examId/instructions`. | Displays allocated duration, marks, rules, and **Media Recording & Privacy Notice** explaining recording is disabled pending DPO approval. |
| `UAT-STU-04` | Attempt, Autosave & Reload Recovery | Start attempt, answer Single Choice, Multiple Choice, True/False, and Written Response; wait for `✓ All Answers Saved`, reload browser (`F5`). | Countdown timer continues from server deadline; all saved answers persist after reload. |
| `UAT-STU-05` | Submission & Results | Click Submit and confirm; after instructor publishes grades, open `/student/results`. | Completion receipt shown; published breakdown displays score and feedback without exposing private grading rubrics. |

---

## 2. Instructor UAT Scenarios

| ID | Scenario | Steps | Expected Result |
| :--- | :--- | :--- | :--- |
| `UAT-INS-01` | Exam Authoring & Preview | Open `/instructor/exams/new`, create exam, add all 4 question types, open Preview. | All 4 questions render accurately with private rubric hidden from student view. |
| `UAT-INS-02` | Assignment & Publication | Assign test student at `/instructor/exams/:id/assignments`, publish at `/instructor/exams/:id`. | Student sees published exam; published exam structure locks against edits. |
| `UAT-INS-03` | Grading & Results Release | Open `/instructor/grading/attempts/:attemptId`, score written question, save, then publish results at `/instructor/grading/exams/:examId`. | Total score updates immediately; student receives published result. |
| `UAT-INS-04` | Integrity Review & Recording Status | Open `/instructor/exams/:id/integrity` -> `Investigate`. | Advisory disclaimer, Common Risk Index, telemetry timeline (`CLIPBOARD_COPY`, `HEARTBEAT`), and `DISABLED_PENDING_DPO_APPROVAL` media card render; audited review note saves without altering score. |

---

## 3. Administrator UAT Scenarios

| ID | Scenario | Steps | Expected Result |
| :--- | :--- | :--- | :--- |
| `UAT-ADM-01` | Admin Dashboard | Open `/admin/dashboard`. | Displays real PostgreSQL user, exam, attempt, and audit counts. |
| `UAT-ADM-02` | User Management & Lifecycle | Open `/admin/users`, search student, open detail, suspend account with reason, verify student API access fails (`401`), then reactivate. | Token invalidated immediately on suspension; both actions recorded in `audit_logs`. |
| `UAT-ADM-03` | Audit Explorer & Integrity Verification | Open `/admin/audit-logs`, filter events, inspect detail, click `Run Integrity Verification`. | Displays `VERIFIED INTACT`, 8/8 active triggers, `safe_exam_app` privilege checks, and SHA-256 chain digest without modifying records. |
| `UAT-ADM-04` | Recording Governance & Privacy Gate | Open `/admin/recordings`. | Displays `DISABLED_PENDING_DPO_APPROVAL` and the 5 mandatory DPO decisions; confirms no camera/mic permissions are requested during student attempts. |
