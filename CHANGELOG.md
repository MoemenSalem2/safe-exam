# Changelog

This changelog tracks notable repository state strictly from verified project records. No formal tagged releases have been published yet; the workspace `package.json` version is `0.1.0`.

## [Unreleased] — Portfolio Release Preparation (`package.json` `0.1.0`)

### Added

- **Core Examination Platform:** Full-stack TypeScript monorepo (`packages/shared`, `apps/backend`, `apps/frontend`) with Student, Instructor, and Administrator workflows across PostgreSQL 16 and Redis 7.
- **Database Schema & Roles:** 15 sequential SQL migrations (`001`–`015`), 26 public tables (`25` domain + `_migrations`), least-privilege runtime (`safe_exam_app`) and backup (`safe_exam_backup`) roles, and append-only audit/grade-history triggers.
- **Authentication & RBAC:** Argon2id password hashing, JWT access tokens, HTTP-only hashed refresh tokens, TOTP MFA enrollment, and role-scoped authorization guards.
- **Authoring, Delivery & Grading:** Four question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE` with private rubrics), student assignment, post-publication structural locking, server-authoritative `expires_at` deadlines, optimistic answer revision control (`version`), `AttemptAutoSubmitWorker` (`FOR UPDATE SKIP LOCKED`), automatic objective scoring, manual written-response drafting/finalization, gated result publication, and immutable post-publication grade history.
- **Privacy-by-Default Controls:** Fail-closed recording/camera privacy gate (`privacy_gate_approved = false`, `DISABLED_PENDING_DPO_APPROVAL`), keeping default runs free of webcam or microphone requests.
- **Local Demo & Backup Tooling:** Idempotent synthetic portfolio seeder (`npm run seed:demo`) and Restic `0.20.0` + PostgreSQL `16.16` backup/restore scripts verified on a disposable database.
- **Portfolio & GitHub Package:** Polished `README.md` with Mermaid diagrams, 12 `1440×900` screenshots (draft & published states), 10-scene captioned walkthrough video (`docs/portfolio/safeexam-portfolio-demo-v2.webm`), case study, demo script, CV/LinkedIn copy, documentation index (`docs/README.md`), `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, GitHub metadata guide, release draft, and publication checklist.

### Fixed

- **Windows Port Parameterization:** Updated `infrastructure/docker/docker-compose.yml`, `audit-integrity.test.ts`, and `disposable-reproducibility.test.ts` to respect `POSTGRES_PORT` and `REDIS_PORT` instead of hardcoding `:5432` / `:6379`.
- **Concluded Attempt Expiry Polling:** Stopped telemetry heartbeat/event timers and redirected open `ExamTakingPage` tabs cleanly to `/completion` upon terminal HTTP `403`/`404`/`409` responses after deadline auto-submission (with regression coverage in `studentExam.test.tsx`).
- **Dashboard Table Status Pill Wrapping:** Added `.data-table .badge { white-space: nowrap; overflow-wrap: normal; }` in `apps/frontend/src/styles/main.css` (with regression test in `ui.test.tsx`) and stacked `AdminDashboardPage` overview table cards full-width to prevent column clipping.

### Verification Snapshot (`2026-12-20`)

- `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run build` (`223` Vite modules): passed.
- Automated Vitest suites: **489 tests passed** (`370` backend across `27` files, `119` frontend across `16` files; `0` failed, `0` skipped).
- Live headless Chrome checks (`https://localhost:8443`): `12/12` lifecycle checks passed, `9/9` keyboard/validation/error spot-checks passed, `0` horizontal overflows across desktop/tablet/mobile viewports, and `0` `getUserMedia` calls.
- Disposable startup & recovery drill: migrations `001`–`015`, idempotent `seed:demo`, encrypted Restic `0.20.0` / `pg_restore 16.16` stream restore verified.
