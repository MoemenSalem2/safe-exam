# SafeExam — Secure Examination Management Platform

[![CI](https://github.com/MoemenSalem2/safe-exam/actions/workflows/ci.yml/badge.svg)](https://github.com/MoemenSalem2/safe-exam/actions/workflows/ci.yml)
[![Migrations](https://img.shields.io/badge/Database-19%20Migrations%20%7C%2028%20Tables-blue.svg)](#architecture-overview)
[![Privacy Gate](<https://img.shields.io/badge/Recording-Disabled%20(Zero%20Video%20Upload)-success.svg>)](#how-safeexam-works)
[![Docker Quickstart](https://img.shields.io/badge/Docker-One--Command%20Install-2496ED.svg)](#quick-install--run-with-docker-one-command)
[![License](https://img.shields.io/badge/License-Pending%20Owner%20Decision-lightgrey.svg)](docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md#3-licensing-decision-owner-approval-required)

A full-stack TypeScript examination management platform built for reliable timed assessments, server-authoritative state, strict role-based access control, tamper-evident audit logging, and **zero-recording, on-device proctoring**.

> **Quick Links:** [Docker One-Command Install](#quick-install--run-with-docker-one-command) · [How It Works](#how-safeexam-works) · [Case Study](docs/portfolio/PORTFOLIO_CASE_STUDY.md) · [Demo Video (3m 45s WebM)](docs/portfolio/safeexam-portfolio-demo-v2.webm) · [All Screenshots (12)](docs/portfolio/SCREENSHOT_INDEX.md) · [Docs Index](docs/README.md)

---

## Quick Install & Run With Docker (One Command)

Everything needed to run SafeExam locally—**PostgreSQL 16.16**, **Redis 7**, **automatic database migrations (`001`–`019`)**, **Express API + WebSocket server**, **React SPA with local MediaPipe WASM/TFLite models**, and **NGINX reverse proxy**—is wired into the root [docker-compose.yml](docker-compose.yml). It starts and works immediately after cloning.

### Prerequisites

- **Docker Desktop** or **Docker Engine** with Compose v2 (`docker compose version`)
- **Git**

### 1. Clone and Start

```bash
git clone https://github.com/MoemenSalem2/safe-exam.git
cd safe-exam
docker compose up -d --build
```

Docker automatically:

1. Starts isolated `postgres:16.16-alpine` and `redis:7-alpine` containers on an internal network (not exposed publicly).
2. Runs the one-shot `migrate` container to apply all **19 SQL migrations** (`001`–`019`) and configure the least-privilege `safe_exam_app` runtime role.
3. Starts the non-root `backend` (`uid=1001`) and `frontend` (`uid=101`) services and waits for health checks.
4. Launches the NGINX `proxy` on **`http://localhost:8080`** (loopback only, `127.0.0.1:8080`).

### 2. Optional: Seed Synthetic Demo Accounts

To load ready-to-use Student, Instructor, and Administrator accounts plus a sample 4-question exam and graded submission:

```bash
docker compose exec -w /app/apps/backend backend node dist/scripts/seed-demo.js --generate-password
```

The script prints an ephemeral password **once** for the four `@demo.safeexam.local` accounts (see [Synthetic Demo Accounts](#synthetic-demo-accounts)).

### 3. Open & Verify

Open **`http://localhost:8080`** in Chrome or Edge. Optional CLI checks:

```bash
curl http://127.0.0.1:8080/api/v1/health
# -> {"status":"ok",...,"services":{"database":"connected","redis":"connected"}}

curl -o /dev/null -s -w "%{http_code}\n" http://127.0.0.1:8080/api/v1/metrics
# -> 404  (Prometheus metrics blocked on the public proxy)

curl -sI http://127.0.0.1:8080/mediapipe/wasm/vision_wasm_internal.wasm
# -> HTTP/1.1 200 OK  |  Content-Type: application/wasm
```

> **Ports & Shutdown:** If port `8080` is occupied, start with `APP_HTTP_PORT=8090 docker compose up -d --build` (macOS/Linux) or `$env:APP_HTTP_PORT=8090; docker compose up -d --build` (PowerShell). Stop containers with `docker compose down` — your database volume (`safeexam_app_pg_data`) is preserved automatically.

> **Camera Note on Localhost:** Chrome treats `http://localhost:8080` as a secure context, so webcam-based local detection works over loopback HTTP. For remote hosts or LAN testing, use HTTPS via [infrastructure/docker/docker-compose.prod.yml](infrastructure/docker/docker-compose.prod.yml) or [infrastructure/deployment/Caddyfile.example](infrastructure/deployment/Caddyfile.example).

---

## How SafeExam Works

SafeExam combines a resilient examination workflow with privacy-first integrity controls. **No video or audio is ever recorded, uploaded, streamed, or stored.**

### 1. Exam Authoring, Delivery & Grading Flow

1. **Instructors** create draft exams, configure duration, attempt caps, pass threshold, and optional proctoring lock rules, then add any mix of four question types (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE` with rubric and word limit).
2. **Publishing & Enrollment:** Once published, exam structure locks to protect fairness. Students are enrolled individually or via dry-run/atomic **CSV/JSON bulk import**.
3. **Resilient Student Attempts:** Starting an attempt creates a server-authoritative `expires_at` deadline in PostgreSQL. Answers autosave with optimistic revision checking (`version` column on `attempt_answers`), surviving page refreshes and brief network drops.
4. **Automatic Submission & Grading:** The background `AttemptAutoSubmitWorker` sweeps expired attempts with `FOR UPDATE SKIP LOCKED` and per-attempt savepoints. Objective questions auto-grade instantly; written responses remain pending until finalized by the instructor.
5. **Publication & Corrections:** Results cannot be published while manual grades are pending. Published scores appear in the student dashboard with breakdowns and feedback, and any post-publication change appends an immutable record to `attempt_grade_history`.

### 2. Local Proctoring & Anti-Cheat Flow (Zero Recording)

In the Docker quickstart (`ALLOW_LOCAL_TESTING_DETECTION=true`, `ALLOW_PRIVACY_GATE_ACTIVATION=false`), local browser-only detection is available for testing while video recording stays **strictly locked off** (`privacy_gate_approved = false`):

- **Strict Readiness Gate:** When camera monitoring is required, the student cannot enter the exam until the camera is active, **exactly one face** is visible, and fullscreen is enabled.
- **100% On-Device MediaPipe Analysis:** Bundled `BlazeFace` and `EfficientDet-Lite0` TFLite/WASM models run purely inside browser RAM (`/mediapipe/`) to emit structured telemetry events only (no frames leave the device):
  - Face absence / **multiple faces** (IoU-deduplicated + confidence threshold `0.72` + consecutive-frame streak filter)
  - Coarse **head-pose looking-away** (`LEFT` / `RIGHT` / `UP` / `DOWN`, sustained streak required)
  - Visible **mobile phone** detection (consecutive detections + confidence metadata)
  - Camera failures (permission denied, ended/muted tracks, frozen or black frames) separated from suspicious behavior
- **Fullscreen, Keyboard & Focus Controls:** Enforces fullscreen mode with Chromium `navigator.keyboard.lock(['Escape'])` (where supported), displays a blocking **red warning modal** when exiting fullscreen, switching tabs, or leaving the page (`20s` warning threshold), and blocks in-tab `getDisplayMedia()` screen sharing with a logged `SCREEN_SHARE_BLOCKED` event.
- **Right-Click, Copy & Shortcut Guards:** Replaces the exam context menu with a single **`Refresh Page`** option, applies `user-select: none` on question stems (leaving answer inputs editable), hides content under `@media print`, and blocks `copy`/`cut`/`paste`, drag, `Ctrl/Cmd+C/X/V/P/S/U`, `Ctrl+Shift+I/J/C`, `F12`, and `PrintScreen` with a red warning modal and immediate telemetry flush.
- **Supervisor Unlock Code & Live Review:** Instructors can enable lock-on-violation with an **Argon2id-hashed, write-only** Supervisor Unlock Code (`5/min` rate limit). Critical incidents pause the attempt in `LOCKED_PROCTOR_REVIEW`; the instructor can unlock remotely or cancel with a required reason (`CANCELLED_BY_PROCTOR`) over live WebSocket (`/api/v1/ws/proctoring`).
- **Non-Video Activity Reports:** Instructors review a structured **Attempt Activity Report** (timestamps, counts for tab switches, fullscreen exits, looking-away, phone detections, blocked screen share, copy attempts, and risk context) exportable as JSON or formula-injection-safe CSV.

### 3. Honest Browser Limitations

Because SafeExam runs in a standard web browser (not a kernel/OS kiosk driver), it **cannot**:

- Block OS-level shortcuts such as `Alt+Tab`, `Win/Cmd+Tab`, or holding `Escape` to force-exit fullscreen.
- Detect or close external desktop screen-sharing/capture apps (e.g., Discord, AnyDesk, OBS, Zoom).
- Read URLs or contents of other browser tabs or detect phones outside the webcam field of view.
- Perform eye-gaze tracking — `BlazeFace` keypoints provide coarse head-pose orientation only.

---

## Role Experiences

| Role              | Key Capabilities                                                                                                                                                                                                                          |
| :---------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Student**       | View assigned exams, complete readiness checks, take timed exams across all four question types with autosave and refresh recovery, submit manually or via deadline sweep, and inspect published scores, breakdowns, and feedback.        |
| **Instructor**    | Author and edit draft exams, manage four question types with rubrics, enroll students (individually or bulk CSV/JSON), configure Supervisor Unlock Codes, monitor live events via WebSocket, grade written responses, export CSV reports. |
| **Administrator** | Monitor platform counts and recent immutable activity, manage user status/roles via confirmation modals, inspect and verify append-only audit logs, configure optional OIDC SSO, and verify the locked recording privacy policy.          |

---

## Technology Stack

| Layer                 | Technology                                          | Role                                                                |
| :-------------------- | :-------------------------------------------------- | :------------------------------------------------------------------ |
| **Monorepo**          | Node.js `>=20`, npm `>=10` workspaces               | `packages/shared`, `apps/backend`, `apps/frontend`                  |
| **Frontend**          | React 18, React Router 7, TypeScript, Vite 8        | Responsive SPA + local `@mediapipe/tasks-vision` WASM/TFLite models |
| **Backend**           | Express, TypeScript, Zod, Helmet, `ws`, `jose`      | Modular monolith REST API, WS proctoring hub, `AutoSubmitWorker`    |
| **Database**          | PostgreSQL 16 (`pg`)                                | 19 SQL migrations (`001`–`019`), 28 tables, least-privilege roles   |
| **Cache & Limits**    | Redis 7 (`ioredis`, `rate-limit-redis`)             | Distributed rate limiting, ephemeral session/token coordination     |
| **Auth & Security**   | Argon2id, JWT, HTTP-only cookies, TOTP MFA, OIDC    | Password hashing, optional RFC 6238 MFA, forgot/reset, optional SSO |
| **Ops & Monitoring**  | Docker Compose, NGINX, `prom-client`, Restic `0.20` | One-command quickstart, Prometheus metrics, encrypted DB backups    |
| **Quality & Testing** | Vitest, Supertest, Playwright, ESLint, Prettier     | 55 test files (`32` backend + `23` frontend), live Chromium E2E     |

---

## Architecture Overview

```mermaid
flowchart LR
  subgraph Client["Browser Client"]
    SPA["React 18 + Vite SPA<br/>(Student / Instructor / Admin)"]
    MP["Local MediaPipe WASM/TFLite<br/>(In-RAM only · No Upload)"]
  end

  subgraph Shared["Workspace Contracts"]
    SH["@safe-exam/shared<br/>Zod Schemas · Enums · Constants"]
  end

  subgraph Proxy["NGINX Reverse Proxy"]
    NGX["nginx:1.27-alpine<br/>CSP · Permissions-Policy · WS Upgrade<br/>(/api/v1/metrics -> 404)"]
  end

  subgraph Backend["Node.js / Express Modular Monolith"]
    API["REST API (/api/v1) + WS (/api/v1/ws/proctoring)<br/>auth · exam · attempt · grading · bulk-import<br/>telemetry · risk · media · security · sso"]
    WORKER["AttemptAutoSubmitWorker<br/>FOR UPDATE SKIP LOCKED<br/>per-attempt savepoints"]
  end

  subgraph Data["Internal Docker Network"]
    PG[("PostgreSQL 16.16<br/>19 Migrations · 28 Tables<br/>safe_exam_app / safe_exam_backup")]
    REDIS[("Redis 7<br/>Rate Limits & Ephemeral State")]
  end

  subgraph Recovery["Backup Tooling"]
    RESTIC["Restic 0.20.0 + pg_dump 16.16<br/>(Disposable Restore Verified)"]
  end

  SPA --- MP
  SPA -->|"HTTP/HTTPS + WS"| NGX
  NGX --> API
  SPA -.->|"imports types & schemas"| SH
  API -.->|"imports validation & enums"| SH
  API -->|"Least-privilege SQL"| PG
  API -->|"Rate-limit & token state"| REDIS
  WORKER -->|"Sweeps expired & locked attempts"| PG
  PG -.->|"Read-only pg_dump stream"| RESTIC
```

### Examination Lifecycle

```mermaid
flowchart LR
  D["Draft Exam<br/>(Settings + 4 Question Types<br/>+ Optional Unlock Code)"] --> A["Assign Students<br/>(Manual or Bulk CSV/JSON)<br/>& Publish (Locked)"]
  A --> G["Readiness Gate<br/>(Fullscreen + Single Face<br/>when required)"]
  G --> S["Student Starts Attempt<br/>(Server computes expires_at)"]
  S --> P["Answer & Autosave<br/>(Optimistic version checks<br/>+ Local Telemetry)"]
  P -->|"Critical Violation"| LOCK["LOCKED_PROCTOR_REVIEW<br/>(Unlock Code / Remote WS<br/>or Cancel + Reason)"]
  LOCK -->|"Unlocked"| P
  LOCK -->|"Cancelled"| CANC["CANCELLED_BY_PROCTOR"]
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

Curated highlights captured at **1440×900** against a clean local stack seeded with synthetic `@demo.safeexam.local` accounts. View the full **12-screenshot collection**—including locked published-exam views (`03`, `04`), student dashboard (`05`), and student assignments (`12`)—in [docs/portfolio/SCREENSHOT_INDEX.md](docs/portfolio/SCREENSHOT_INDEX.md).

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

## Alternative Install Options

### Manual Local Development (Hot Reload)

Use this mode when editing backend or frontend code directly.

```powershell
# 1. Copy environment template (PowerShell; use `cp .env.example .env` on macOS/Linux)
Copy-Item .env.example .env

# 2. Install workspace dependencies and compile all packages
npm install
npm run build

# 3. Start local PostgreSQL 16 and Redis 7 containers (127.0.0.1 loopback only)
npm run docker:up

# 4. Apply migrations 001–019
npm run migrate

# 5. Seed synthetic demo data (idempotent; prints an ephemeral password once)
npm run seed:demo -- --generate-password
```

> **Windows Port Note:** If Docker fails binding `127.0.0.1:5432` (`EACCES`) because Hyper-V/WinNAT reserves that range, set `POSTGRES_PORT=15432` (and update `:5432` to `:15432` in `DATABASE_URL` and `MIGRATION_DATABASE_URL`) inside `.env` before running `npm run docker:up`.

Start the API and SPA in two terminals:

```bash
npm run dev:backend   # http://127.0.0.1:4000 (health: /api/v1/health)
npm run dev:frontend  # http://127.0.0.1:5173
```

### Production-Style Docker Deployment (HTTPS + Hardened Secrets)

For internet-facing or server deployments, do **not** use the loopback-only root `docker-compose.yml`. Use [infrastructure/docker/docker-compose.prod.yml](infrastructure/docker/docker-compose.prod.yml) with `.env.production.example`:

- Generates and enforces canonical 32-byte base64url secrets (`JWT_ACCESS_SECRET`, `MEDIA_PLAYBACK_SIGNING_SECRET`, `MFA_ENCRYPTION_KEY_PRIMARY`) and rejects default DB passwords in `NODE_ENV=production`.
- Supports TLS reverse proxying (see [infrastructure/deployment/Caddyfile.example](infrastructure/deployment/Caddyfile.example)), Prometheus/Alertmanager scraping ([infrastructure/monitoring/](infrastructure/monitoring/)), optional SMTP email reset (`SMTP_HOST`), and optional OIDC SSO (`OIDC_ENABLED`).

---

## Synthetic Demo Accounts (`@demo.safeexam.local`)

All four accounts share the ephemeral password printed once by `seed-demo` (or your explicit `DEMO_PASSWORD`, minimum 12 characters):

- `admin@demo.safeexam.local` — Platform oversight, audit integrity verification, locked privacy policy
- `instructor@demo.safeexam.local` — Published 4-question demo exam (`30 pts`) & gradebook
- `student@demo.safeexam.local` — Ready to launch the live 45-minute demo exam
- `student-graded@demo.safeexam.local` — Pre-seeded completed attempt (`28.00 / 30.00`, `93.3%`, published)

---

## Available Commands

| Command                             | Description                                                                |
| :---------------------------------- | :------------------------------------------------------------------------- |
| `docker compose up -d --build`      | One-command local full-stack Docker startup (`http://localhost:8080`)      |
| `docker compose down`               | Stop quickstart containers while preserving PostgreSQL & Redis volumes     |
| `npm run build`                     | Build `@safe-exam/shared`, `@safe-exam/backend`, and `@safe-exam/frontend` |
| `npm run typecheck`                 | Run TypeScript `tsc --noEmit` across all workspaces (run after `build`)    |
| `npm run lint`                      | Run ESLint across backend and frontend workspaces                          |
| `npm run format:check` / `format`   | Check or fix Prettier formatting across the repository                     |
| `npm run test`                      | Run backend (`32` files) and frontend (`23` files) Vitest suites           |
| `npm run docker:up` / `docker:down` | Start or stop dev-mode PostgreSQL/Redis containers (preserves volumes)     |
| `npm run migrate`                   | Run pending PostgreSQL migrations (`001`–`019`)                            |
| `npm run seed:demo`                 | Idempotently seed synthetic demo accounts and sample exam                  |

---

## Testing & Verification Summary

- **Docker Quickstart (verified live):** Clean `docker compose up -d --build` booted `postgres:16.16-alpine`, `redis:7-alpine`, one-shot `migrate` (`19` migrations, `28` tables, `SYSTEM_DEFAULT` `privacy_gate_approved = f`), non-root `backend` (`uid=1001`), non-root `frontend` (`uid=101`), and `proxy` on `http://127.0.0.1:8080`. Verified `/api/v1/health` (`200`, DB + Redis connected), `/api/v1/metrics` (`404`), `/mediapipe/wasm/vision_wasm_internal.wasm` (`200`, `application/wasm`), `POST /api/v1/recordings/sessions` (`401`), `seed-demo.js` execution, and browser sign-in to the Instructor workspace with zero console errors.
- **Automated Suites (current repo):** `55` test files (`32` backend + `23` frontend). Prior full suite passed **540/540** (`389` backend + `151` frontend), followed by targeted additions in `faceDedupAndGate.test.ts` and `copyAndContextMenu.test.tsx` (`23/23` frontend files passed).
- **CI Pipeline:** [.github/workflows/ci.yml](.github/workflows/ci.yml) runs `format:check`, `lint`, `build`, `typecheck`, `npm audit --omit=dev --audit-level=high`, `migrate`, Playwright Chromium install, and backend/frontend test suites on every push and PR to `main`.
- **Historical Functional Baseline (`2026-12-20`):** Recorded in [docs/release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md](docs/release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md) (`489` tests, `12/12` E2E lifecycle checks, `36` responsive checks, disposable Restic `0.20.0` restore drill).

---

## Backup & Recovery Documentation

- [docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md](docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md) — Core PostgreSQL backup and recovery procedures
- [docs/deployment/OFFSITE_BACKUP_AND_RESTORE.md](docs/deployment/OFFSITE_BACKUP_AND_RESTORE.md) — Restic `0.20.0` + S3-compatible architecture
- [docs/deployment/DISASTER_RECOVERY_RUNBOOK.md](docs/deployment/DISASTER_RECOVERY_RUNBOOK.md) — Role recreation, grant re-application, and restore validation runbook
- [docs/deployment/BACKUP_SECURITY_AND_RETENTION.md](docs/deployment/BACKUP_SECURITY_AND_RETENTION.md) — Encryption, credential isolation, and retention notes

---

## Project Structure

```text
safe-exam/
├── docker-compose.yml              # One-command local full-stack Docker quickstart (:8080)
├── apps/
│   ├── backend/                    # Express API, WS hub, migrations (001–019), workers, tests
│   └── frontend/                   # React 18 SPA, local MediaPipe WASM/TFLite, pages, tests
├── packages/
│   └── shared/                     # Shared Zod schemas, enums, API contracts, constants
├── extensions/
│   └── safeexam-companion/         # Optional prototype companion extension evaluation
├── infrastructure/
│   ├── docker/                     # Dev, UAT, and production Compose files & Dockerfiles
│   ├── nginx/                      # Quickstart, UAT, prod, and SPA NGINX configs
│   ├── deployment/                 # Caddyfile example
│   ├── monitoring/                 # Prometheus & Alertmanager config examples
│   └── backup/                     # Restic 0.20.0 + pg_dump 16.16 runner & SQL grant scripts
├── docs/
│   ├── portfolio/                  # Case study, screenshot index, demo script, copy, screenshots
│   ├── release/                    # Portfolio demo guide & dated verification reports
│   ├── roadmap/                    # Completion roadmap, inventory, work register, release definition
│   └── deployment/                 # Backup, recovery, and operational runbooks
├── .env.example                    # Root environment variable template
└── package.json                    # npm workspaces root scripts
```

---

## Known Limitations

- **Zero Video Recording:** Recording playback, streaming, and downloads remain locked behind `privacy_gate_approved = false` (`DISABLED_PENDING_DPO_APPROVAL`). Only structured non-video telemetry events are recorded when `ALLOW_LOCAL_TESTING_DETECTION=true`.
- **Browser Proctoring Boundaries:** Web apps cannot block OS-level app switching (`Alt+Tab`), prevent forced fullscreen exit via holding `Escape`, detect OS-level screen sharing apps, or perform true eye-gaze tracking.
- **Functional vs. Independent Security Review:** Automated and manual tests do not replace an external penetration test or formal institutional DPIA/legal review.
- **Video Format & Narration:** `safeexam-portfolio-demo-v2.webm` is a silent captioned VP9 WebM (`27.27 MB`, `3m 45s`). Optional MP4 transcoding and voice-over instructions live in [docs/portfolio/DEMO_RECORDING_SCRIPT.md](docs/portfolio/DEMO_RECORDING_SCRIPT.md).

---

## Documentation & Portfolio Links

- [docs/README.md](docs/README.md) — Full documentation index
- [docs/portfolio/FINAL_PORTFOLIO_HANDOVER.md](docs/portfolio/FINAL_PORTFOLIO_HANDOVER.md) — Asset summary and employer presentation checklist
- [docs/portfolio/PORTFOLIO_CASE_STUDY.md](docs/portfolio/PORTFOLIO_CASE_STUDY.md) — Engineering motivation, architecture, and lessons learned
- [docs/portfolio/SCREENSHOT_INDEX.md](docs/portfolio/SCREENSHOT_INDEX.md) — Annotated index of all 12 screenshots
- [docs/portfolio/DEMO_RECORDING_SCRIPT.md](docs/portfolio/DEMO_RECORDING_SCRIPT.md) — 10-scene narration script
- [docs/portfolio/PROJECT_DESCRIPTION.md](docs/portfolio/PROJECT_DESCRIPTION.md) — Short summary, LinkedIn copy, and CV bullets
- [docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md](docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md) — Metadata, topics, and licensing options
- [docs/portfolio/GITHUB_RELEASE_DRAFT.md](docs/portfolio/GITHUB_RELEASE_DRAFT.md) — Draft GitHub release notes (`v0.1.0-portfolio`)
- [docs/release/PORTFOLIO_DEMO_GUIDE.md](docs/release/PORTFOLIO_DEMO_GUIDE.md) — Step-by-step local startup and walkthrough guide
- [CONTRIBUTING.md](CONTRIBUTING.md) · [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) · [CHANGELOG.md](CHANGELOG.md)

---

## License

License selection is pending owner decision. See [docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md](docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md#3-licensing-decision-owner-approval-required) for recommended options (`MIT` recommended for portfolio visibility).
