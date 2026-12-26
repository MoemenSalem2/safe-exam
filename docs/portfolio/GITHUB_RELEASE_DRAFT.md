# GitHub Release Draft — SafeExam `v0.1.0-portfolio`

> **Draft only.** No Git tag or GitHub Release has been created or published.  
> **Suggested Tag:** `v0.1.0-portfolio` *(aligned with workspace `package.json` `"version": "0.1.0"`)*  
> **Suggested Release Title:** `SafeExam v0.1.0-portfolio — Personal Portfolio Release`

---

## Release Summary

**SafeExam** is a full-stack TypeScript examination management platform built around server-authoritative timing, resilient autosave, role-based access control, transparent grading workflows, and privacy-by-default governance.

This milestone packages the completed core application alongside reproducible local setup, an idempotent synthetic demonstration dataset (`npm run seed:demo`), verified functional evidence, `12` portfolio screenshots, and a `3m 45s` captioned walkthrough video.

---

## Main Features

- **Role-Based Access Control & Authentication:** Student, Instructor, and Administrator roles backed by Argon2id password hashing, JWT access tokens, HTTP-only hashed refresh tokens, and TOTP MFA enrollment.
- **Exam & Question Authoring:** Time-windowed scheduling, attempt caps, passing benchmarks, preview mode, post-publication structural locking, and four question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE` with instructions, max length, and private rubrics).
- **Resilient Student Exam Delivery:** Server-computed `expires_at` deadlines, debounced autosave with optimistic revision checking, browser refresh persistence, offline disconnect/reconnect recovery, manual submission, and automated expiry sweeps.
- **Automatic & Manual Grading:** Instant objective scoring, written-response draft/finalization, gradebook publication gating (blocks publishing while manual grading remains pending), optional solution review, and immutable post-publication grade history.
- **Administration & Governance:** User status/role confirmation modals, append-only PostgreSQL audit logs with integrity checks, non-camera behavioral telemetry, and a locked recording privacy gate (`privacy_gate_approved = false`).

---

## Engineering Highlights

- **Shared-Contract Monorepo:** `@safe-exam/shared` Zod schemas, enums, and constants shared across React 18 (`apps/frontend`) and Express (`apps/backend`).
- **Concurrency-Safe Worker:** `AttemptAutoSubmitWorker` processes expired attempts using PostgreSQL `FOR UPDATE SKIP LOCKED` and per-attempt savepoints, paired with terminal HTTP `403`/`404`/`409` cleanup on open student tabs.
- **Least-Privilege PostgreSQL Design:** `15` SQL migrations (`001`–`015`), `26` public tables (`25` domain + `_migrations`), separated `safe_exam_app` / `safe_exam_backup` / `safe_exam_dev` roles, and append-only audit/grade-history triggers.
- **Verification Snapshot (`2026-12-20`):**
  - `npm run format:check`, `npm run lint`, `npm run typecheck`, `npm run build` (`223` Vite modules): passed.
  - **489 automated Vitest tests passed** (`370` backend across `27` files, `119` frontend across `16` files; `0` failed, `0` skipped).
  - Live headless Chrome: `12/12` lifecycle checks, `9/9` keyboard/validation/error spot-checks, `0` horizontal overflows across `1920x1080`, `768x1024`, and `390x844`, and `0` `getUserMedia` calls.
  - Disposable startup & recovery drill: encrypted Restic `0.20.0` + `pg_dump`/`pg_restore 16.16` stream restore verified with role grant re-application.

---

## Demonstration Assets

- **Polished Walkthrough Video (Primary):** [safeexam-portfolio-demo-v2.webm](safeexam-portfolio-demo-v2.webm) (`1280×720` VP9 WebM, `3m 45s` / `225.2s`, `27.27 MB`, silent with title cards & captions; narration script in [DEMO_RECORDING_SCRIPT.md](DEMO_RECORDING_SCRIPT.md)). *Recommended: attach as a GitHub Release asset or host externally to keep clones lightweight.*
- **Screenshots (`12`):** `docs/portfolio/screenshots/` (annotated index in [SCREENSHOT_INDEX.md](SCREENSHOT_INDEX.md)).
- **Case Study, Manifest & Docs Index:** [PORTFOLIO_CASE_STUDY.md](PORTFOLIO_CASE_STUDY.md), [GITHUB_RELEASE_FILE_MANIFEST.md](GITHUB_RELEASE_FILE_MANIFEST.md), and [../README.md](../README.md).
- **Owner Decisions Pending Approval:** [FINAL_OWNER_DECISIONS.md](FINAL_OWNER_DECISIONS.md).

---

## Local Installation Overview

```powershell
Copy-Item .env.example .env
# Windows Hyper-V note: if port 5432 fails with EACCES, set POSTGRES_PORT=15432
# and update :5432 -> :15432 in DATABASE_URL and MIGRATION_DATABASE_URL inside .env.
npm install
npm run build
npm run docker:up
npm run migrate
npm run seed:demo -- --generate-password
```

Run `npm run dev:backend` and `npm run dev:frontend` in separate terminals, then open `http://127.0.0.1:5173`. Full guide: `docs/release/PORTFOLIO_DEMO_GUIDE.md`.

---

## Known Limitations

- **Silent VP9 WebM Video:** `safeexam-portfolio-demo-v2.webm` has no audio track because the local Playwright `ffmpeg-1013` binary lacks H.264/MP4 and audio encoders. Optional full-`ffmpeg` MP4 and voice-over commands are included in `docs/portfolio/DEMO_RECORDING_SCRIPT.md`.
- **Verification Scope:** Functional tests and browser runs verify application behavior and regressions; they do not substitute for an independent penetration test or formal institutional privacy/DPIA audit.
- **No Remote Services Required:** All local runs operate on loopback (`127.0.0.1`) with synthetic `@demo.safeexam.local` data and zero camera/microphone access.

---

## Deferred Optional Features

- Physical webcam and handheld-phone detection evaluation (`R09`) — privacy gate remains locked (`privacy_gate_approved = false`).
- Optional public VPS hosting, custom domain/CA TLS, external SMTP, and remote S3 off-site backup credentials.
- Institutional UAT, governance sign-off, and procurement (outside personal project scope).
