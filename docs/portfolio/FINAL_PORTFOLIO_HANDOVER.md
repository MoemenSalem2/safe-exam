# SafeExam — Final Portfolio Handover

This handover summarizes the finalized portfolio presentation assets, visual polish verification, limitations, and a concise checklist for presenting **SafeExam** to employers and reviewers.

---

## 1. Final Portfolio Asset Locations

| Deliverable | Location | Notes |
| :--- | :--- | :--- |
| **GitHub README** | [../../README.md](../../README.md) | Polished overview, architecture & lifecycle Mermaid diagrams, screenshot gallery, setup, commands, and testing summary |
| **Polished Demo Video (v2)** | [safeexam-portfolio-demo-v2.webm](safeexam-portfolio-demo-v2.webm) | `1280×720` VP9 WebM · `3m 45s` (`225.2s`) · `27.27 MB` · 10 scenes with opening/closing title cards, fade transitions, and bottom captions (silent) |
| **Previous Demo Video (v1)** | [safeexam-portfolio-demo.webm](safeexam-portfolio-demo.webm) | Original 8-step `2m 36s` WebM preserved for reference |
| **Portfolio Screenshots (12)** | [screenshots/](screenshots/) · [SCREENSHOT_INDEX.md](SCREENSHOT_INDEX.md) | Consistent `1440×900` full-page PNGs covering login, instructor/student/admin dashboards, editable draft editor & question authoring, student assignment, locked published bank, exam taking, grading, and published student results |
| **Engineering Case Study** | [PORTFOLIO_CASE_STUDY.md](PORTFOLIO_CASE_STUDY.md) | Motivation, architecture choices, real defects fixed, autosave/grading design, verified results vs. historical reports, and lessons learned |
| **Video Script & Transcoding Guide** | [DEMO_RECORDING_SCRIPT.md](DEMO_RECORDING_SCRIPT.md) | Timed 10-scene narration script + optional `ffmpeg` commands for H.264 MP4 and voice-over muxing |
| **Portfolio / LinkedIn / CV Copy** | [PROJECT_DESCRIPTION.md](PROJECT_DESCRIPTION.md) | One-liner, short portfolio summary, LinkedIn description, and 3 CV bullet points |
| **Local Demo Guide** | [../release/PORTFOLIO_DEMO_GUIDE.md](../release/PORTFOLIO_DEMO_GUIDE.md) | Reproducible local setup (`npm run seed:demo`) and 5-minute live walkthrough |
| **Verification Evidence** | [../release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md](../release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md) | Baseline, defect fixes, browser checks, disposable Restic `0.20.0` restore drill, and quality gates |

---

## 2. Visual Polish Applied (`2026-12-20`)

- **Fixed Table Status Pill Wrapping:** Added `.data-table .badge { white-space: nowrap; overflow-wrap: normal; }` in `apps/frontend/src/styles/main.css` so `DRAFT`, `PUBLISHED`, `UPDATE`, `CREATE`, and `PUBLISH` remain single-line (`height: 23px`, verified across `1920x1080`, `768x1024`, and `390x844` with `0` document horizontal overflow). Added a regression test in `apps/frontend/tests/ui.test.tsx`.
- **Unclipped Admin Dashboard Tables:** Updated `apps/frontend/src/pages/admin/AdminDashboardPage.tsx` overview cards to full-width single-column stacking so `Assigned / Attempts` and `Inspect` columns remain completely visible at desktop widths.
- **Draft Authoring Screenshots Added:** Captured `10-draft-exam-editor.png`, `11-draft-question-editor.png`, and `12-student-assignments.png` against an isolated synthetic draft exam so reviewers see real editable controls in addition to the locked published-exam views (`03`, `04`).

---

## 3. Known Presentation Limitations

- **Video Format & Audio:** `safeexam-portfolio-demo-v2.webm` is a silent captioned VP9 WebM because the locally installed Playwright `ffmpeg-1013` binary contains only the VP9 WebM encoder (no `libx264`/MP4 muxer or audio encoder). Note also that `27.27 MB` works cleanly for local playback or external video hosting, though GitHub's inline drag-and-drop issue/PR attachment limit is `10 MB`.
- **Optional Voice-Over / MP4:** Use the commands in [DEMO_RECORDING_SCRIPT.md](DEMO_RECORDING_SCRIPT.md) with a full `ffmpeg` installation if you want H.264 MP4 or narrated audio.
- **Camera / Institutional Boundaries:** Default runs keep `privacy_gate_approved = false` (`0` `getUserMedia` calls). Physical webcam hardware evaluation (`R09`), independent penetration testing, and optional public VPS hosting remain outside personal local scope.

---

## 4. Employer Presentation Checklist

- [ ] **Open README first** — Show the Architecture & Examination Lifecycle Mermaid diagrams and highlight the separation of `@safe-exam/shared`, `apps/backend`, and `apps/frontend`.
- [ ] **Walk through the 3–5 minute demo video** — Play [safeexam-portfolio-demo-v2.webm](safeexam-portfolio-demo-v2.webm) (or deliver it live using [../release/PORTFOLIO_DEMO_GUIDE.md](../release/PORTFOLIO_DEMO_GUIDE.md)) and optionally narrate with [DEMO_RECORDING_SCRIPT.md](DEMO_RECORDING_SCRIPT.md).
- [ ] **Highlight 3 concrete engineering decisions:**
  1. Server-authoritative deadlines (`expires_at`) and `AttemptAutoSubmitWorker` using PostgreSQL `FOR UPDATE SKIP LOCKED`.
  2. Optimistic answer revision control (`version`) and terminal `409` handling on concluded attempts (`useAttemptTelemetry.ts` / `ExamTakingPage.tsx`).
  3. Least-privilege PostgreSQL roles (`safe_exam_app`, `safe_exam_backup`), append-only audit/grade-history tables, and a disposable Restic `0.20.0` / `pg_restore 16.16` recovery drill.
- [ ] **Show draft vs. published locking** — Contrast [10-draft-exam-editor.png](screenshots/10-draft-exam-editor.png) / [11-draft-question-editor.png](screenshots/11-draft-question-editor.png) with [03-exam-editor.png](screenshots/03-exam-editor.png) / [04-question-editor.png](screenshots/04-question-editor.png).
- [ ] **State verification scope accurately** — Mention `489` passing automated tests (`370` backend + `119` frontend), `12/12` live browser checks, and `0` camera calls, while keeping functional testing clearly separate from independent security audits and physical hardware tests.
- [ ] **Copy-ready profiles** — Paste your preferred summary and bullets from [PROJECT_DESCRIPTION.md](PROJECT_DESCRIPTION.md) into GitHub bio, portfolio site, LinkedIn, or CV.
- [ ] **Final sanity check before publishing externally** — Confirm you intend to keep `.env` files excluded, never commit generated demo passwords, and consider transcoding `safeexam-portfolio-demo-v2.webm` to H.264 MP4 or uploading it to YouTube/Loom/Vimeo if embedding on a personal website.
