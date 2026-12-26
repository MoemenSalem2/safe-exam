# SafeExam — Secure Examination Management Platform

[![Scope](https://img.shields.io/badge/Scope-Personal%20Release%20%26%20Portfolio%20Demo-blue.svg)](docs/roadmap/SAFEEXAM_FINAL_RELEASE_DEFINITION.md)
[![Automated Tests](https://img.shields.io/badge/Tests-489%20Passed-success.svg)](docs/release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md)
[![Privacy Gate](<https://img.shields.io/badge/Camera%20Privacy%20Gate-Locked%20(Fail--Closed)-lightgrey.svg>)](docs/release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md)
[![License](https://img.shields.io/badge/License-Pending%20Owner%20Decision-lightgrey.svg)](docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md#3-licensing-decision-owner-approval-required)

A full-stack TypeScript examination management platform built for reliable timed assessments, server-authoritative state, role-scoped access control, and tamper-evident audit logging.

> **Start Here:** [Case Study](docs/portfolio/PORTFOLIO_CASE_STUDY.md) · [Demo Video (3m 45s WebM)](docs/portfolio/safeexam-portfolio-demo-v2.webm) · [All Screenshots (12)](docs/portfolio/SCREENSHOT_INDEX.md) · [Docs Index](docs/README.md) · [Local Demo Guide](docs/release/PORTFOLIO_DEMO_GUIDE.md) · [Contributing](CONTRIBUTING.md)

---

## Problem & Purpose

Browser-based exams frequently fail where reliability and fairness matter most: lost answers during short network drops, client-tamperable countdown timers, accidental publication of ungraded exams, and unclear privacy boundaries around monitoring features.

SafeExam models a defensible local-first examination platform built around:

- **Server-authoritative deadlines and attempt states** (`expires_at` enforced in PostgreSQL/Express)
- **Resilient autosave** with optimistic revision versioning (`version` checks on `attempt_answers`)
- **Clear separation of duties** across Student, Instructor, and Administrator workflows
- **Privacy-by-default governance**, keeping camera and recording features locked (`privacy_gate_approved = false`) so standard exams require zero media permissions

---

## Main Features

- **Authentication & RBAC:** Argon2id password hashing, JWT access tokens, HTTP-only hashed refresh tokens, TOTP MFA enrollment, and strict role-scoped routes.
- **Exam & Question Authoring:** Time-windowed scheduling, attempt caps, passing benchmarks, preview mode, post-publication structural locking, and four question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE` with rubric and max length).
- **Resilient Exam Delivery:** Instruction confirmation modal, server-authoritative timer, debounced autosave, refresh persistence, temporary offline/reconnect syncing, manual submission, and automated expiry sweeps via `FOR UPDATE SKIP LOCKED`.
- **Automatic & Manual Grading:** Instant objective grading, written-response draft/finalization workflows, publication gating (blocks publishing while manual grades remain pending), optional solution review, and immutable post-publication grade history.
- **Administration & Audit Oversight:** Account suspension/reactivation and role updates with confirmation modals, append-only PostgreSQL audit logs with chain/integrity checks, non-camera behavioral telemetry, and fail-closed recording policy status.

---

## Role Experiences

| Role              | Key Capabilities                                                                                                                                                                                                                                                                       |
| :---------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Student**       | Browse assigned exams and status filters, acknowledge instructions, complete timed exams across all four question types with autosave and refresh/disconnect recovery, submit manually or via deadline auto-submit, and inspect published scores, breakdowns, and instructor feedback. |
| **Instructor**    | Draft and edit exams, author all four question types with rubrics, enroll students, preview exams, publish via confirmation modal, review objective/manual scores in the gradebook, grade written responses, publish results, and issue audited post-publication corrections.          |
| **Administrator** | Monitor platform counts and recent immutable activity, manage user status and roles via confirmation modals, inspect and verify append-only audit logs, and confirm the fail-closed recording privacy policy.                                                                          |

---

## Technology Stack

| Layer                 | Technology                                      | Role                                                              |
| :-------------------- | :---------------------------------------------- | :---------------------------------------------------------------- |
| **Monorepo**          | Node.js `>=20`, npm `>=10` workspaces           | `packages/shared`, `apps/backend`, `apps/frontend`                |
| **Frontend**          | React 18, React Router 6, TypeScript, Vite      | Responsive SPA (desktop, tablet, mobile)                          |
| **Backend**           | Express, TypeScript, Zod, Helmet, CORS          | Modular monolith API + `AttemptAutoSubmitWorker`                  |
| **Database**          | PostgreSQL 16 (`pg`)                            | 15 SQL migrations (`001`–`015`), 26 tables, least-privilege roles |
| **Cache**             | Redis 7 (`ioredis`)                             | Rate limiting, ephemeral session/token coordination               |
| **Backup Tooling**    | Restic `0.20.0`, PostgreSQL `16.16` clients     | Streaming encrypted dumps & disposable restore drill              |
| **Quality & Testing** | Vitest, Supertest, Playwright, ESLint, Prettier | Unit, API integration, live Chromium E2E, formatting              |

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph Client["Browser Client"]
    SPA["React 18 + Vite SPA<br/>(Student / Instructor / Admin)"]
  end

  subgraph Shared["Workspace Contracts"]
    SH["@safe-exam/shared<br/>Zod Schemas · Enums · Constants"]
  end

  subgraph Backend["Node.js / Express Modular Monolith"]
    API["REST API (/api/v1)<br/>auth · exam · attempt · grading<br/>telemetry · risk · media · security"]
    WORKER["AttemptAutoSubmitWorker<br/>FOR UPDATE SKIP LOCKED<br/>per-attempt savepoints"]
  end

  subgraph Data["Local Docker Infrastructure (127.0.0.1 only)"]
    PG[("PostgreSQL 16<br/>15 Migrations · 26 Tables<br/>safe_exam_app / safe_exam_backup")]
    REDIS[("Redis 7<br/>Rate Limits & Ephemeral State")]
  end

  subgraph Recovery["Local Backup Tooling"]
    RESTIC["Restic 0.20.0 + pg_dump 16.16<br/>(Disposable Restore Verified)"]
  end

  SPA -->|"HTTPS / HTTP JSON + Cookie"| API
  SPA -.->|"imports types & schemas"| SH
  API -.->|"imports validation & enums"| SH
  API -->|"Least-privilege SQL"| PG
  API -->|"Token & rate-limit state"| REDIS
  WORKER -->|"Sweeps expired & paused attempts"| PG
  PG -.->|"Read-only pg_dump stream"| RESTIC
```

### Examination Lifecycle

```mermaid
flowchart LR
  D["Draft Exam<br/>(Settings + 4 Question Types)"] --> A["Assign Students<br/>& Publish (Locked)"]
  A --> S["Student Starts Attempt<br/>(Server computes expires_at)"]
  S --> P["Answer & Autosave<br/>(Optimistic version checks)"]
  P -->|"Manual Submit"| SUB["SUBMITTED"]
  P -->|"Deadline Elapsed<br/>(AutoSubmitWorker)"| AUTO["AUTO_SUBMITTED"]
  SUB --> OBJ["Objective Auto-Grading<br/>(SC / MC / TF)"]
  AUTO --> OBJ
  OBJ --> MAN["Manual Grading<br/>(Written Response + Rubric)"]
  MAN --> PUB["Publish Results<br/>(Gradebook Gate)"]
  PUB --> VIEW["Student Views Score,<br/>Breakdown & Feedback"]
  PUB -.->|"Audited change"| HIST["attempt_grade_history<br/>(Append-Only)"]
```

---

## Screenshots

Curated highlights captured at **1440×900** against a clean local stack seeded with synthetic `@demo.safeexam.local` accounts (`privacy_gate_approved = false`, `0` camera calls). View the full **12-screenshot collection**—including locked published-exam views (`03`, `04`), student dashboard (`05`), and student assignments (`12`)—in [docs/portfolio/SCREENSHOT_INDEX.md](docs/portfolio/SCREENSHOT_INDEX.md).

|                                           Login                                           |                                    Instructor Dashboard                                    |
| :---------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------: |
|                  ![Login page](docs/portfolio/screenshots/01-login.png)                   |      ![Instructor dashboard](docs/portfolio/screenshots/02-instructor-dashboard.png)       |
|                             **Editable Draft Exam Settings**                              |                              **Editable Draft Question Bank**                              |
|    ![Editable draft exam editor](docs/portfolio/screenshots/10-draft-exam-editor.png)     | ![Editable draft question editor](docs/portfolio/screenshots/11-draft-question-editor.png) |
|                                 **Exam Taking Interface**                                 |                              **Instructor Grading Interface**                              |
|      ![Examination taking interface](docs/portfolio/screenshots/06-exam-taking.png)       |         ![Grading interface](docs/portfolio/screenshots/07-grading-interface.png)          |
|                               **Published Student Results**                               |                                **Administrator Dashboard**                                 |
| ![Published student results](docs/portfolio/screenshots/08-published-student-results.png) |       ![Administrator dashboard](docs/portfolio/screenshots/09-admin-dashboard.png)        |

> **Video Walkthrough:** Watch the 10-scene demonstration ([docs/portfolio/safeexam-portfolio-demo-v2.webm](docs/portfolio/safeexam-portfolio-demo-v2.webm), `1280×720` VP9 WebM, `3m 45s`, `27.27 MB`, silent with title cards & captions) with the accompanying narration script in [docs/portfolio/DEMO_RECORDING_SCRIPT.md](docs/portfolio/DEMO_RECORDING_SCRIPT.md).

---

## Local Installation & Synthetic Demo Setup

Full step-by-step instructions and a 5-minute walkthrough are documented in [docs/release/PORTFOLIO_DEMO_GUIDE.md](docs/release/PORTFOLIO_DEMO_GUIDE.md).

### Prerequisites

- **Node.js** `>=20.0.0` and **npm** `>=10.0.0`
- **Docker** with Compose v2 (`docker compose version`)

### Quickstart

```powershell
# 1. Copy environment template (PowerShell; use `cp .env.example .env` on macOS/Linux)
Copy-Item .env.example .env

# 2. Install workspace dependencies and compile all packages
npm install
npm run build

# 3. Start isolated local PostgreSQL 16 and Redis 7 containers (127.0.0.1 loopback only)
npm run docker:up

# 4. Apply migrations 001–015
npm run migrate

# 5. Seed synthetic non-camera demo data (idempotent; prints an ephemeral password once)
npm run seed:demo -- --generate-password
```

> **Windows Port Note:** If Docker fails binding `127.0.0.1:5432` (`EACCES`) because Hyper-V/WinNAT dynamically reserves that port range, set `POSTGRES_PORT=15432` (and update `:5432` to `:15432` in `DATABASE_URL` and `MIGRATION_DATABASE_URL`) inside `.env` before running `npm run docker:up`.

Start the API and SPA in two terminals:

```bash
# Terminal 1 — Backend API (http://127.0.0.1:4000, health check: /api/v1/health)
npm run dev:backend

# Terminal 2 — Frontend SPA (http://127.0.0.1:5173)
npm run dev:frontend
```

### Synthetic Demo Accounts (`@demo.safeexam.local`)

All four accounts share the password generated by `npm run seed:demo -- --generate-password` (or your explicit `DEMO_PASSWORD`, minimum 12 characters):

- `admin@demo.safeexam.local` — Platform oversight, audit integrity verification, locked privacy policy
- `instructor@demo.safeexam.local` — Published 4-question demo exam (`30 pts`) & gradebook
- `student@demo.safeexam.local` — Ready to launch the live 45-minute demo exam
- `student-graded@demo.safeexam.local` — Pre-seeded completed attempt (`28.00 / 30.00`, `93.3%`, published)

---

## Available Commands

| Command                             | Description                                                                |
| :---------------------------------- | :------------------------------------------------------------------------- |
| `npm run build`                     | Build `@safe-exam/shared`, `@safe-exam/backend`, and `@safe-exam/frontend` |
| `npm run typecheck`                 | Run TypeScript `tsc --noEmit` across all workspaces                        |
| `npm run lint`                      | Run ESLint across backend and frontend workspaces                          |
| `npm run format:check`              | Check Prettier formatting compliance                                       |
| `npm run format`                    | Format repository files with Prettier                                      |
| `npm run test`                      | Run backend and frontend Vitest suites                                     |
| `npm run docker:up` / `docker:down` | Start or stop local PostgreSQL/Redis containers (preserves volumes)        |
| `npm run docker:logs`               | Stream local PostgreSQL and Redis container logs                           |
| `npm run migrate`                   | Run pending PostgreSQL migrations (`001`–`015`)                            |
| `npm run seed:demo`                 | Idempotently seed synthetic portfolio demonstration data                   |

---

## Functional Testing Summary (`2026-12-20`)

Full command outputs, defect fixes, and environment details are recorded in [docs/release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md](docs/release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md).

- **Static & Build Gates:** `format:check`, `lint`, `typecheck`, and `build` (`223` Vite modules) all exited `0`.
- **Automated Suites:** **489 tests passed** across **43 test files** (`@safe-exam/backend`: `27` files / `370` tests from `2026-12-20` baseline; `@safe-exam/frontend`: `16` files / `119` tests after adding the `.data-table .badge` single-line regression test; `0` failed, `0` skipped).
- **Live Browser Validation (Headless Chromium):** **12/12** end-to-end lifecycle checks passed (`0` page errors, `0` HTTP `>=500`, `0` `getUserMedia` calls), plus **9/9** keyboard/validation/error spot-checks and `0` horizontal overflows across `36` Desktop (`1920x1080`), Tablet (`768x1024`), and Mobile (`390x844`) route checks.
- **Disposable Startup & Recovery Drill:** Clean `postgres:16.16-alpine` + `redis:7-alpine` startup (`15` migrations, `26` tables, idempotent `seed:demo`) and encrypted Restic `0.20.0` + `pg_dump`/`pg_restore` `16.16` stream restore into a fresh disposable DB with least-privilege role verification (`safe_exam_app`, `safe_exam_backup`).

---

## Backup & Recovery Documentation

- [docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md](docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md) — Core PostgreSQL backup and recovery procedures
- [docs/deployment/OFFSITE_BACKUP_AND_RESTORE.md](docs/deployment/OFFSITE_BACKUP_AND_RESTORE.md) — Restic `0.20.0` + S3-compatible architecture (optional for local demos)
- [docs/deployment/DISASTER_RECOVERY_RUNBOOK.md](docs/deployment/DISASTER_RECOVERY_RUNBOOK.md) — Role recreation, grant re-application, and restore validation runbook
- [docs/deployment/BACKUP_SECURITY_AND_RETENTION.md](docs/deployment/BACKUP_SECURITY_AND_RETENTION.md) — Encryption, credential isolation, and retention notes

---

## Project Structure

```text
safe-exam/
├── apps/
│   ├── backend/         # Express modular monolith, migrations (001–015), workers, scripts, tests
│   └── frontend/        # React 18 SPA, layouts, student/instructor/admin pages, tests
├── packages/
│   └── shared/          # Shared Zod schemas, enums, API contracts, constants
├── infrastructure/
│   ├── docker/          # Local dev Compose, staging/rehearsal configs, Dockerfiles
│   └── backup/          # Restic 0.20.0 + pg_dump 16.16 runner & SQL grant scripts
├── docs/
│   ├── portfolio/       # Case study, screenshot index, demo script, copy, screenshots
│   ├── release/         # Portfolio demo guide & dated verification reports
│   ├── roadmap/         # Completion roadmap, inventory, work register, release definition
│   └── deployment/      # Backup, recovery, and operational runbooks
├── .env.example         # Root environment variable template
└── package.json         # npm workspaces root scripts
```

---

## Known Limitations

- **Default Non-Camera Scope:** Camera and microphone features remain locked behind `privacy_gate_approved = false` (`DISABLED_PENDING_DPO_APPROVAL`). Physical webcam and handheld-phone detection (`R09`) were not tested on real hardware and are excluded from the default demonstration.
- **Functional vs. Security Verification:** Passing functional and integration tests verifies application behavior and regressions; it does not substitute for an independent penetration test or formal institutional privacy/DPIA audit.
- **Local Single-Host Scope:** Public VPS hosting, domain/CA TLS certificates, external SMTP, and remote S3 storage are optional future decisions outside this personal local release.
- **Video Format & Narration:** `safeexam-portfolio-demo-v2.webm` is delivered as a silent captioned VP9 WebM (`27.27 MB`, `3m 45s`) because the locally available Playwright `ffmpeg-1013` binary lacks H.264/MP4 and audio encoders. Optional MP4 transcoding and voice-over commands are included in [docs/portfolio/DEMO_RECORDING_SCRIPT.md](docs/portfolio/DEMO_RECORDING_SCRIPT.md).

---

## Documentation & Portfolio Links

- [docs/README.md](docs/README.md) — Full documentation index (getting started, architecture, testing, deployment, recovery, and archived history)
- [docs/portfolio/FINAL_PORTFOLIO_HANDOVER.md](docs/portfolio/FINAL_PORTFOLIO_HANDOVER.md) — Asset summary and employer presentation checklist
- [docs/portfolio/safeexam-portfolio-demo-v2.webm](docs/portfolio/safeexam-portfolio-demo-v2.webm) — Polished 10-scene walkthrough video (`1280×720` VP9 WebM, `3m 45s`, `27.27 MB`, silent with title cards & captions)
- [docs/portfolio/PORTFOLIO_CASE_STUDY.md](docs/portfolio/PORTFOLIO_CASE_STUDY.md) — Architecture decisions, functional challenges, autosave/grading design, testing, and lessons learned
- [docs/portfolio/SCREENSHOT_INDEX.md](docs/portfolio/SCREENSHOT_INDEX.md) — Annotated index of all 12 portfolio screenshots (draft & published states)
- [docs/portfolio/DEMO_RECORDING_SCRIPT.md](docs/portfolio/DEMO_RECORDING_SCRIPT.md) — 10-scene narration script and optional MP4/voice-over transcoding commands
- [docs/portfolio/PROJECT_DESCRIPTION.md](docs/portfolio/PROJECT_DESCRIPTION.md) — One-liner, short summary, LinkedIn copy, and CV bullets
- [docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md](docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md) — Proposed GitHub repo metadata, topics, and licensing options
- [docs/portfolio/GITHUB_RELEASE_DRAFT.md](docs/portfolio/GITHUB_RELEASE_DRAFT.md) — Draft GitHub release notes (`v0.1.0-portfolio`)
- [docs/portfolio/GITHUB_RELEASE_FILE_MANIFEST.md](docs/portfolio/GITHUB_RELEASE_FILE_MANIFEST.md) — Public vs. local file classification manifest
- [docs/portfolio/FINAL_OWNER_DECISIONS.md](docs/portfolio/FINAL_OWNER_DECISIONS.md) — Pending owner decisions table (license, contact, video, history)
- [docs/portfolio/GITHUB_PUBLICATION_CHECKLIST.md](docs/portfolio/GITHUB_PUBLICATION_CHECKLIST.md) — Owner-controlled pre-publish checklist
- [docs/release/PORTFOLIO_DEMO_GUIDE.md](docs/release/PORTFOLIO_DEMO_GUIDE.md) — Step-by-step local startup and walkthrough guide
- [CONTRIBUTING.md](CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [CHANGELOG.md](CHANGELOG.md)

---

## License

License selection is pending owner decision. See [docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md](docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md#3-licensing-decision-owner-approval-required) for recommended options (`MIT` recommended for portfolio visibility).
