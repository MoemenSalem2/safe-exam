# SafeExam implementation inventory

## Evidence and limits

This is a source inventory of the ordinary examination workflow. Source presence establishes implementation evidence, not successful execution. No current automated suite or browser campaign was run for this inventory. Security assessment and security verification are outside this review. Their status remains unverified.

| Subsystem | Status | Evidence |
| --- | --- | --- |
| Workspace | Implemented, not fully verified | Root `package.json` defines `apps/*` and `packages/*`; backend and frontend have separate build and test scripts. |
| Exam authoring | Implemented, not fully verified | `apps/backend/src/modules/exam/exam.service.ts`, `exam.routes.ts`, and `apps/frontend/src/pages/instructor/ExamEditorPage.tsx` provide exam operations and editing. |
| Question types | Implemented, not fully verified | `packages/shared/src/schemas/exam.schema.ts` validates single choice, multiple choice, true/false and written response inputs. `QuestionEditorPage.tsx` is the editor entry point. |
| Assignment and publication | Implemented, not fully verified | `exam.service.ts` includes assignment, removal, publish and close operations. `StudentAssignmentPage.tsx` provides the instructor page. |
| Student delivery | Implemented, not fully verified | `apps/backend/src/modules/attempt/attempt.service.ts` includes listing, start, retrieval, submission and receipt operations. Student pages include instructions, taking and completion. |
| Autosave and recovery | Implemented, not fully verified | `attempt.routes.ts` exposes answer saves and retrieval. `012_attempt_answers_revision_control.sql` exists. Browser interruption behavior requires current evidence. |
| Grading and results | Implemented, not fully verified | `apps/backend/src/modules/grading/grading.service.ts` includes objective grading, manual drafts, finalization and publication. Instructor gradebook and student results pages exist. |
| Administration | Implemented, not fully verified | `apps/frontend/src/pages/admin/` includes dashboard and user pages. No current interactive acceptance was performed. |
| Technical incidents | Implemented, not fully verified | `attempt.service.ts` exposes technical pause and resume operations; `014_intelligent_proctoring_and_incidents.sql` exists. Current end-to-end behavior is unverified. |
| Camera diagnostics | Implemented, not fully verified | `apps/frontend/src/features/proctoring/` contains diagnostic and presence-analysis code. Physical hardware behavior is unverified. |
| Recording | Deferred by design for personal demonstrations | Existing media modules and migration 015 are present. Keep the documented disabled policy; this review did not verify enforcement. |
| Local deployment | Implemented, not fully verified | Compose files exist under `infrastructure/docker/`. Current startup and repeatability were not tested. |
| Backup and recovery | Reported, not independently verified | `infrastructure/backup/` and `docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md` exist. A current disposable restore remains unverified. |
| Public hosting | Not applicable to personal local completion | Public infrastructure is optional. |

## Historical evidence

`docs/qa/PERSONAL_END_TO_END_TEST_RESULTS.md` reports 487 automated tests, 42 live checks and 56 viewport-route checks. These are historical claims. The supplied project context reports 485 tests. Neither count is a current execution result. Preserve the existing working tree and record a fresh baseline before making release claims.

No subsystem is classified as currently verified solely from a historical report. Security controls, integrity enforcement and privacy enforcement have not been independently assessed here.
