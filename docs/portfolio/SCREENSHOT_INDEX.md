# SafeExam Portfolio Screenshot Index

All screenshots were captured at a consistent **1440×900** desktop viewport (`fullPage: true`) using headless Chrome (`playwright-core`) against an isolated local Docker stack seeded strictly with synthetic `@demo.safeexam.local` data (`npm run seed:demo`).

- **Privacy state:** `privacy_gate_approved = false` (`DISABLED_PENDING_DPO_APPROVAL`), `0` browser `getUserMedia` calls.
- **Data hygiene:** Zero real student information, passwords, API tokens, or session secrets appear in any image.

## Primary Portfolio Screenshots (12 Assets)

| # | File | Route | Role | What It Shows |
| :- | :--- | :--- | :--- | :--- |
| 1 | [01-login.png](screenshots/01-login.png) | `/login` | Public | Clean sign-in screen with empty email/password fields and accessible password visibility toggle. |
| 2 | [02-instructor-dashboard.png](screenshots/02-instructor-dashboard.png) | `/instructor/dashboard` | Instructor | **Updated:** Summary metrics (`2` total, `1` draft, `1` published, `0` closed) and recent exams with single-line `DRAFT` and `PUBLISHED` status pills. |
| 3 | [10-draft-exam-editor.png](screenshots/10-draft-exam-editor.png) | `/instructor/exams/:id/edit` | Instructor | **Editable draft exam** controls (`Draft Architecture & Concurrency Assessment`, `60 min`, `60%` passing, `2` attempts, unchecked camera/recording toggles, active `Save Changes` button). |
| 4 | [11-draft-question-editor.png](screenshots/11-draft-question-editor.png) | `/instructor/exams/:id/questions` | Instructor | **Editable draft question bank** showing `Total Questions: 1`, `5.0 pts`, staged `WRITTEN_RESPONSE` form with instructions/length/private rubric, `Save Question`, and saved `SINGLE_CHOICE` item with `Edit`/`Delete`/`Up`/`Down` controls. |
| 5 | [12-student-assignments.png](screenshots/12-student-assignments.png) | `/instructor/exams/:id/assignments` | Instructor | Student enrollment & assignment screen showing `Sam Demo-Student` enrolled and `Taylor Demo-Graded` selectable via search/batch enroll controls. |
| 6 | [03-exam-editor.png](screenshots/03-exam-editor.png) | `/instructor/exams/:id/edit` | Instructor | Published exam read-only settings view demonstrating SafeExam's server-enforced **Examination Locked** guard after publication. |
| 7 | [04-question-editor.png](screenshots/04-question-editor.png) | `/instructor/exams/:id/questions` | Instructor | Published exam containing all four question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE`) totaling `30.0 pts` in locked read-only mode. |
| 8 | [05-student-dashboard.png](screenshots/05-student-dashboard.png) | `/student/dashboard` | Student | Student examination portal with status filters (`All`, `Available`, `In Progress`, `Upcoming`, `Completed`), search input, and live assigned exam card. |
| 9 | [06-exam-taking.png](screenshots/06-exam-taking.png) | `/student/exams/:examId/attempt/:attemptId` | Student | Active timed workspace showing Question 1 selected, `All Answers Saved`, `Time Remaining: 44:56`, question palette (`1 / 4 answered`), behavioral telemetry indicator, `On-Device Proctoring: Disabled (Pending DPO Approval)`, and subtle session watermark. |
| 10 | [07-grading-interface.png](screenshots/07-grading-interface.png) | `/instructor/grading/attempts/:attemptId` | Instructor | Completed attempt review (`28.00 / 30.00`, `93.3%`, `PASS`; `20.00 pts` auto-graded, `8.00 pts` manual-graded), written response with private rubric, audited correction actions, and immutable **Grade Audit History** panel. |
| 11 | [08-published-student-results.png](screenshots/08-published-student-results.png) | `/student/results/:attemptId` | Student | Published student result summary (`28.00 / 30.00`, `93.3%`, `PASSED`), objective vs. manual split, solution review breakdown, and instructor feedback. |
| 12 | [09-admin-dashboard.png](screenshots/09-admin-dashboard.png) | `/admin/dashboard` | Administrator | **Updated:** Full-width stacked oversight tables with single-line `DRAFT`, `PUBLISHED`, `UPDATE`, `CREATE`, and `PUBLISH` badges, visible `Assigned / Attempts` and `Inspect` columns, role posture metrics, and zero media recordings. |

## Visual Polish Updates (`2026-12-20`)

- Fixed mid-word badge wrapping in data tables via a targeted rule in `apps/frontend/src/styles/main.css` (`.data-table .badge { white-space: nowrap; overflow-wrap: normal; }`) and verified `height: 23px`, `whiteSpace: "nowrap"` across `1920x1080`, `768x1024`, and `390x844` viewports.
- Stacked the two overview table cards full-width in `apps/frontend/src/pages/admin/AdminDashboardPage.tsx` so `Assigned / Attempts` and `Inspect` columns display without clipping at `1440×900`.
- Added editable draft screenshots (`10`, `11`, `12`) while keeping the locked published-exam views (`03`, `04`) to illustrate both authoring states.
