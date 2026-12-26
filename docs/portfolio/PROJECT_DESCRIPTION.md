# SafeExam — Portfolio Copy & Career Descriptions

Copy tailored for GitHub, portfolio sites, LinkedIn, and CVs. All figures reflect directly verified repository state and `2026-12-20` test/rehearsal evidence.

---

## One-Line Project Description

Full-stack TypeScript examination management platform featuring server-authoritative timing, resilient autosave, automated and manual grading, role-based access control, and tamper-evident audit logging.

---

## Short Portfolio Description

SafeExam is a browser-based examination platform engineered with React 18, Node.js/Express, TypeScript, PostgreSQL 16, and Redis 7 in an npm workspaces monorepo. It supports end-to-end workflows for students, instructors, and administrators: authoring exams with four question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE`), assigning students, delivering timed attempts with optimistic-concurrency autosave and offline recovery, combining automatic objective scoring with manual written-response grading, and publishing results behind role-scoped access controls. Camera and recording features are gated behind a fail-closed database policy (`privacy_gate_approved = false`) so default local runs require zero media permissions.

---

## LinkedIn Project Description

SafeExam — Full-Stack Examination Management Platform (Personal Engineering Project)

Built a modular monolith examination platform in TypeScript using React 18, Vite, Express, Zod, PostgreSQL 16, and Redis 7 to model real-world assessment reliability and governance boundaries.

Key engineering highlights:
- Designed a shared-schema npm workspaces architecture (`packages/shared`, `apps/backend`, `apps/frontend`) with 15 SQL migrations, 26 PostgreSQL tables, and separated least-privilege runtime (`safe_exam_app`) and backup (`safe_exam_backup`) database roles.
- Implemented a server-authoritative attempt engine with `FOR UPDATE SKIP LOCKED` background auto-submission sweeps, optimistic answer revision checks, mid-attempt refresh persistence, and reconnect recovery after brief disconnects.
- Built full grading and administration workflows supporting automatic objective scoring, manual written-response rubrics and drafts, gated result publication, post-publication grade history, TOTP MFA enrollment, and append-only audit logs with integrity verification.
- Validated with 489 automated Vitest tests (370 backend, 119 frontend), live headless Chromium end-to-end lifecycle and responsive checks (Desktop, Tablet, Mobile), and a disposable encrypted backup/restore rehearsal using Restic 0.20.0 and PostgreSQL 16.16.
- Enforced privacy-by-default constraints by locking camera and recording capture behind a fail-closed policy flag so standard exams run with zero microphone or webcam requests.

---

## CV Bullet Points

- Built **SafeExam**, a full-stack TypeScript monorepo (React, Express, PostgreSQL 16, Redis 7, Zod) covering authoring, timed delivery, automatic/manual grading, and result publication across 15 migrations, 26 tables, and 3 RBAC roles.
- Engineered a server-authoritative exam attempt pipeline using `FOR UPDATE SKIP LOCKED` deadline auto-submission workers, optimistic answer revision versioning, offline-reconnect autosave recovery, and fail-closed `409` concluded-attempt handling.
- Verified platform reliability and recoverability with 489 automated Vitest tests (370 backend, 119 frontend), headless Chrome end-to-end checks across desktop/tablet/mobile viewports, and an encrypted Restic 0.20.0 / PostgreSQL 16.16 disposable database restore drill.
