# SafeExam — Personal Completion & Verification Report (2026-12-20)

**Scope:** Personal engineering project & local portfolio release readiness verification (per `docs/roadmap/SAFEEXAM_MASTER_COMPLETION_ROADMAP.md` and `docs/roadmap/SAFEEXAM_FINAL_RELEASE_DEFINITION.md`).  
**Baseline Git Revision:** `a98daea` (local uncommitted working-tree changes preserved throughout; zero commits/resets/tags created).  
**Privacy Gate State:** `privacy_gate_approved = false` (`DISABLED_PENDING_DPO_APPROVAL`), `0` browser `getUserMedia` calls across all tested views.

---

## 1. Environment & Preservation Summary

Three isolated local Compose environments ran in parallel during verification without modifying or resetting pre-existing databases or volumes:

- `safe-exam-infra` (local development: `safe_exam_postgres` on `127.0.0.1:15432` preserving `2` users / `4` exams / `2` attempts, plus `safe_exam_redis`)
- `safe-exam-uat-staging` (isolated local browser verification target on `https://localhost:8443` with 9 synthetic accounts and `privacy_gate_approved = f`)
- `safeexam-prod-validation` (`safe_exam_prod_postgres` preserved untouched at `54` users / `16` exams / `9` attempts)

Clean startup and backup-restore rehearsals executed against dedicated ephemeral containers (`safeexam_rehearsal_pg`, `safeexam_rehearsal_redis`) and disposable database `safe_exam_recovery_rehearsal_2026`, torn down cleanly after verification.

---

## 2. Demonstrated Functional Defects Found & Fixed

### Defect #1 — Hardcoded Port `5432` Failures on Windows Hosts & Reproducible Dev Startup
- **Affected Files:**
  - `infrastructure/docker/docker-compose.yml`
  - `apps/backend/tests/audit-integrity.test.ts`
  - `apps/backend/tests/disposable-reproducibility.test.ts`
- **Symptom:** Docker Compose failed binding `127.0.0.1:5432` (`EACCES`) on Windows hosts where WinNAT/Hyper-V reserves dynamic ranges covering `5334–5733`. Additionally, the two backend integration tests hardcoded `:5432` instead of honoring `env.POSTGRES_PORT`.
- **Fix:** Parameterized `infrastructure/docker/docker-compose.yml` with `"127.0.0.1:${POSTGRES_PORT:-5432}:5432"` and `"127.0.0.1:${REDIS_PORT:-6379}:6379"`, and updated both backend test suites to construct fallback URLs from `env.POSTGRES_PORT`.
- **Verification:** `safe_exam_postgres` restarted cleanly on `127.0.0.1:15432` preserving volume data; full backend suite including `disposable-reproducibility.test.ts` and `audit-integrity.test.ts` passed.

### Defect #2 — Stale Heartbeat/Autosave `409` Polling After Deadline Auto-Submit (`ExamTakingPage`)
- **Affected Files:**
  - `apps/frontend/src/features/telemetry/useAttemptTelemetry.ts`
  - `apps/frontend/src/pages/student/ExamTakingPage.tsx`
  - `apps/frontend/tests/studentExam.test.tsx` (regression test added)
- **Root Cause:** When the backend deadline worker (`AttemptAutoSubmitWorker`) transitioned an expired `IN_PROGRESS` attempt to `AUTO_SUBMITTED`, `useAttemptTelemetry` swallowed HTTP `409` errors on `/attempts/:id/heartbeat` and `/attempts/:id/events`, leaving heartbeat timers polling every 15s and failing to redirect the open student exam tab to the completion view.
- **Fix:** Added `onAttemptUnavailable` callback in `useAttemptTelemetry` to stop telemetry/heartbeat timers and cancel pending flushes on `[403, 404, 409]`; wired `ExamTakingPage` `handleAttemptUnavailable` (shared by telemetry and non-version `409` autosave responses) to sync attempt state via `api.getAttempt(attemptId)` and redirect concluded attempts to `/completion`.
- **Verification:** Added regression unit test (`should transition open ExamTakingPage to completion when heartbeat reports 409 concluded attempt`), verified frontend test pass (`12/12` in `studentExam.test.tsx`), rebuilt UAT frontend container, and confirmed clean single-`409` transition in live Chrome deadline expiry (`STU-02`).

---

## 3. Live Browser Workflow & Usability Verification (`https://localhost:8443`)

Verified via headless Chrome (`playwright-core`) against the real built frontend and backend on `https://localhost:8443`:

| Check ID | Scope | Verified Result |
| :--- | :--- | :--- |
| `BASE-01` / `BASE-02` | Synthetic staging accounts & privacy lock | `9` synthetic accounts verified; `privacy_gate_approved = f` |
| `ADM-01` / `ADM-02` | Admin UI | User detail suspend/reactivate & role grant/restore modals, audit integrity check, and disabled recording policy page passed |
| `INST-01` – `INST-04` | Instructor UI | Created/edited exam (`ExamEditorPage`), authored all 4 question types totaling `30` pts (`QuestionEditorPage`), enrolled students (`StudentAssignmentPage`), published via modal (`ExamDetailsPage`) |
| `STU-01` | Student UI & resilience | Completed all 4 question types, rapid autosaves, mid-attempt browser refresh persistence, temporary offline/reconnect save recovery, manual submit (`4` answers saved, `0` `getUserMedia` calls) |
| `STU-02` | Deadline auto-submission | Expired attempt transitioned by worker to `AUTO_SUBMITTED` with objective auto-grade `5.00/30` and clean frontend transition |
| `GRD-01` | Grading & results | Instructor graded written response (`8/10` -> total `28/30`), published via modal, Student inspected official `28/30 (93.3%)` result & feedback |
| `UX-01` + Keyboard/Error Spotchecks | Responsiveness & accessibility | `0` horizontal overflow across `36` Desktop (`1920x1080`), Tablet (`768x1024`), and Mobile (`390x844`) route checks; mobile drawer Escape focus restoration passed; `Tab`/`Shift+Tab`/Enter login submission passed; form validation alerts, `/unauthorized`, and `404` routes passed (`9/9`, `0` page errors, `0` HTTP `>=500`) |

---

## 4. Clean Startup & Disposable Recovery Rehearsal (`R05`, `R06`, `R08`)

Executed in a fresh ephemeral Docker environment (`postgres:16.16-alpine` + `redis:7-alpine`):

1. **Clean Schema Migration:** Applied migrations `001`–`015` cleanly -> `26` public tables (`25` domain + `_migrations`), `privacy_gate_approved = f`.
2. **Idempotent Demo Seeder (`apps/backend/src/scripts/seed-demo.ts`):** Verified `npm run seed:demo -- --generate-password` and idempotent `DEMO_PASSWORD` re-run creating `4` synthetic `@demo.safeexam.local` accounts (`1` Administrator, `1` Instructor, `2` Students), `1` non-camera published 4-question exam, and `1` pre-graded `28/30 (93.33%)` attempt (`4` users, `1` exam after re-seed).
3. **Fresh Backend Startup:** Booted compiled `apps/backend/dist/server.js`, verified `/api/v1/health` (`status: "ok"`), student assigned exam list (`1` item), graded student result score (`28`), and `/api/v1/recordings/policy-status` (`privacyGateApproved: false`).
4. **Encrypted Backup & Disposable Database Recovery (`R05`):**
   - Tool versions verified in `safeexam-backup-runner:restic-0.20.0-pg16.16`: `restic 0.20.0`, `pg_dump (PostgreSQL) 16.16`, `pg_restore (PostgreSQL) 16.16`.
   - Provisioned least-privilege `safe_exam_backup` role (`infrastructure/backup/sql/provision-backup-role.sql`), streamed `pg_dump -Fc --no-owner --no-acl` into an encrypted Restic repository (snapshot `c2438fa3...`), verified `restic check --read-data`.
   - Restored via `restic dump | pg_restore --no-owner --no-acl --exit-on-error` into fresh disposable DB `safe_exam_recovery_rehearsal_2026`, re-applied `restore-role-grants.sql`, and confirmed `15` migrations, `26` tables, `4` users, `1` exam, `4` questions, `1` published graded attempt (`28.00`), `privacy_gate_approved = f`, plus negative privilege checks (`safe_exam_app` SELECTs `exams` and is denied `_migrations` SELECT and `audit_logs` DELETE; `safe_exam_backup` is denied `users` DELETE).

---

## 5. Final Quality Gates (Post-Edit Verification — `2026-12-20`)

All workspace static gates and test suites executed and passed after the final code/script edits (`0` failures, `0` skipped):

| Check | Scope / Conditions | Result |
| :--- | :--- | :--- |
| `npm run format:check` | Prettier formatting across all `.ts`, `.tsx`, `.js`, `.json`, `.md` files | **PASSED** (`exit 0`) |
| `npm run lint` | ESLint across `@safe-exam/backend` and `@safe-exam/frontend` | **PASSED** (`exit 0`) |
| `npm run typecheck` | TypeScript `tsc --noEmit` across `@safe-exam/shared`, `@safe-exam/backend`, `@safe-exam/frontend` | **PASSED** (`exit 0`) |
| `npm run build` | Workspace `tsc -b` + Vite production bundle (`223` modules transformed) | **PASSED** (`exit 0`) |
| `npm test --workspace=@safe-exam/backend` | Executed with `POSTGRES_PORT=15432` DB URLs pointing at `safe_exam_postgres` | **PASSED** (`27` files, `370` tests passed, `155.70s`) |
| `npm test --workspace=@safe-exam/frontend` | Vitest + Testing Library suite including new `ExamTakingPage` `409` regression test | **PASSED** (`16` files, `118` tests passed, `19.74s`) |
| **Combined Automated Total** | Full `@safe-exam/backend` + `@safe-exam/frontend` post-edit run | **43 files, 488 tests passed** |

---

## 6. Unverified Capabilities & Boundaries

- **Security & Privacy Assessment:** Functional testing does not constitute an independent security penetration test or formal institutional privacy/DPIA audit.
- **Physical Camera & Detection Hardware (`R09`):** Live webcam / handheld-phone MediaPipe evaluation remains outside default workflows; default demonstrations keep `privacy_gate_approved = false`.
- **External Cloud / University Infrastructure:** Remote S3 object storage, public DNS/TLS certificates, and institutional UAT/Academic Senate approvals are outside personal local release scope.
