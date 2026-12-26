# SafeExam — Demonstration Video Script (3–5 Minutes)

Voice-over narration and timing script accompanying the polished 10-scene demonstration video using synthetic `@demo.safeexam.local` accounts with recording and camera capture disabled (`privacy_gate_approved = false`).

> **Final Recorded Asset:** [safeexam-portfolio-demo-v2.webm](safeexam-portfolio-demo-v2.webm) (`1280×720` VP9 WebM, **`3m 45s` / `225.2s`**, **`27.27 MB`**, silent with fade transitions, title/closing cards, and bottom caption bars, `0` `getUserMedia` calls).  
> **Previous Backup Asset:** [safeexam-portfolio-demo.webm](safeexam-portfolio-demo.webm) (original 8-step `2m 36s` WebM kept intact for reference).  
> **Audio / Format Limitation:** Playwright's local stripped `ffmpeg` build (`ffmpeg-1013`) only includes the `libvpx_vp9` WebM encoder (no `libx264`/MP4 muxer or audio encoder). Therefore `safeexam-portfolio-demo-v2.webm` is delivered as a silent captioned VP9 WebM, and this script supports optional voice-over narration.

---

## Optional Local MP4 Transcode (When Full `ffmpeg` Is Installed)

If you install a full `ffmpeg` build later (e.g., `winget install Gyan.FFmpeg`), transcode to broadly compatible H.264 MP4 with:

```powershell
ffmpeg -i docs/portfolio/safeexam-portfolio-demo-v2.webm `
  -c:v libx264 -preset medium -crf 24 -pix_fmt yuv420p -movflags +faststart `
  docs/portfolio/safeexam-portfolio-demo.mp4
```

To mux a recorded voice-over track (`narration.wav` or `.m4a`):

```powershell
ffmpeg -i docs/portfolio/safeexam-portfolio-demo-v2.webm -i narration.m4a `
  -c:v libx264 -crf 24 -pix_fmt yuv420p -c:a aac -b:a 128k -shortest -movflags +faststart `
  docs/portfolio/safeexam-portfolio-demo-narrated.mp4
```

---

## 10-Scene Narration Script (`3m 45s` Total)

### Scene 1 — Opening Title (`0:00 – 0:08`)
- **Visual:** Branded SafeExam title card displaying stack pills (`React 18 + Vite`, `Express + Zod`, `PostgreSQL 16`, `Redis 7`, `Docker`, `Playwright`) and synthetic non-camera note.
- **Voice-Over:** *"Welcome to SafeExam—a full-stack TypeScript examination management platform engineered for server-authoritative timing, resilient autosave, grading transparency, and privacy-by-default governance."*

### Scene 2 — Instructor Dashboard (`0:08 – 0:22`)
- **Visual:** `/instructor/dashboard` showing `DRAFT` and `PUBLISHED` single-line status pills and exam metrics.
- **Voice-Over:** *"From the Instructor Dashboard, authors track drafts, published assessments, and closed exams. Status indicators stay aligned on a single line across desktop, tablet, and mobile layouts."*

### Scene 3 — Draft Exam Creation & Editing (`0:22 – 0:46`)
- **Visual:** `/instructor/exams/:draftId/edit` scrolling smoothly across title, instructions, duration (`60 min`), passing score (`60%`), attempt limit (`2`), scheduling window, and disabled privacy-gated camera checkboxes.
- **Voice-Over:** *"Before publication, every exam setting remains editable—including timing windows, attempt caps, passing benchmarks, and opt-in monitoring toggles that stay unchecked and locked behind the database privacy gate."*

### Scene 4 — Question Configuration & Student Assignment (`0:46 – 1:20`)
- **Visual:** Editable draft question bank (`/instructor/exams/:draftId/questions`), student enrollment (`/instructor/exams/:draftId/assignments`), then locked published exam questions (`/instructor/exams/:pubId/questions`).
- **Voice-Over:** *"Instructors author four question types—single choice, multiple choice, true/false, and written response with instructions, length limits, and private rubrics—and enroll eligible students. Once published, questions lock server-side so content cannot shift mid-exam."*

### Scene 5 — Student Examination Experience (`1:20 – 1:48`)
- **Visual:** Student Dashboard -> Instructions confirming camera processing is disabled -> Start modal -> active timed exam workspace with watermark and `All Answers Saved`.
- **Voice-Over:** *"Switching to the Student Portal, learners review assigned exams, acknowledge the instructions, and launch a timed session. Deadlines are calculated on the server—and zero camera or microphone permission prompts occur."*

### Scene 6 — Autosave & Submission (`1:48 – 2:26`)
- **Visual:** Completing Q1 (`SINGLE_CHOICE`), Q2 (`MULTIPLE_CHOICE`), Q3 (`TRUE_FALSE`), and Q4 (`WRITTEN_RESPONSE`), confirming saved status, submitting via dialog, and landing on the submission receipt.
- **Voice-Over:** *"Answers across all four types persist incrementally to PostgreSQL with optimistic revision versioning, protecting against stale retries after brief disconnects. Submitting triggers instant objective grading and queues written responses for instructor review."*

### Scene 7 — Written-Response Grading & Publication (`2:26 – 3:02`)
- **Visual:** Gradebook -> opening new submission -> scoring Q4 (`9 / 10`) with feedback -> `Save Draft` -> `Finalize Grade` -> `Publish Results` modal (`Confirm & Publish Results`).
- **Voice-Over:** *"Instructors review written answers next to the private rubric, save drafts, and finalize scores. The gradebook blocks publication until every submission is fully graded, then releases official scores and feedback atomically."*

### Scene 8 — Published Student Results (`3:02 – 3:20`)
- **Visual:** Student `My Results` -> `29.00 / 30.00 (96.7%)` result detail scrolled smoothly through question keys, written response, and instructor feedback.
- **Voice-Over:** *"Students view their published final score, percentage, objective versus manual breakdown, question review, and written feedback from the instructor."*

### Scene 9 — Administrator Dashboard & Privacy Governance (`3:20 – 3:37`)
- **Visual:** Full-width stacked `/admin/dashboard` overview tables (`DRAFT`, `PUBLISHED`, `UPDATE`, `CREATE`, `PUBLISH` badges) followed by `/admin/recordings` locked gate (`DISABLED_PENDING_DPO_APPROVAL`).
- **Voice-Over:** *"The Administrator Console consolidates platform role counts, append-only PostgreSQL audit logs, and recording governance—showing zero stored recordings and a fail-closed privacy gate."*

### Scene 10 — Closing Highlights (`3:37 – 3:45`)
- **Visual:** Branded closing card summarizing `488` core automated tests (note: `489` after the final CSS badge regression test), `15` migrations / `26` tables, `FOR UPDATE SKIP LOCKED` worker, and disposable Restic `0.20.0` restore drill.
- **Voice-Over:** *"Thank you for watching. See the repository README, case study, and screenshot index to run SafeExam locally in minutes using synthetic demo data."*
