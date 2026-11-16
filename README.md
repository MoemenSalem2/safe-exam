# Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring

[![Phase](https://img.shields.io/badge/Phase-3.0%20Foundation%20%26%20Scaffolding-blue.svg)](docs/phase-3/PHASE_3_0_IMPLEMENTATION_REPORT.md)
[![Architecture Status](<https://img.shields.io/badge/Architecture-Frozen%20(Phase%202.2.2)-success.svg>)](docs/phase-2/PHASE_2_2_2_FINAL_SIGNOFF_REPORT.md)
[![License](https://img.shields.io/badge/License-Academic%20Project-lightgrey.svg)](README.md)

---

## 1. Project Purpose & Scope

The **Secure Smart Examination Platform** is an academic software engineering and application security graduation project. It provides a browser-based, timed examination environment featuring:

- **Untrusted Client Boundary:** Student browsers are treated as untrusted environments. Exam state, answer timers, and telemetry validation are strictly server-authoritative.
- **Client-Side Behavioral Telemetry:** Non-invasive monitoring of tab switches, window blur events, clipboard manipulations (copy/paste), and question timing dwell metrics.
- **Privacy-Preserving Camera Monitoring:** Ephemeral in-memory face presence detection using WebAssembly (MediaPipe BlazeFace). Strictly decoupled from biometric identification: no facial templates, emotion recognition, or identity extraction are stored.
- **Synchronized Video/Audio Ingestion:** 10-second chunked upload pipeline with recoverable multi-stage durability, server-authoritative SHA-256 validation, and authenticated backend-proxied playback (zero direct public S3/cloud storage access).
- **Mathematical Behavioral Risk Scoring:** Objective multi-factor scoring combining non-camera telemetry ($R_{\text{common}} \in [0.00, 70.00]$) and camera observation ($S_{\text{FACE}} \in [0, 30]$), with explicit support for camera-exempt accessibility accommodations without score penalty.
- **Defensible Modular Monolith:** A clean Node.js/Express monolith with strict internal module boundaries, ACID relational persistence in PostgreSQL 16+, and ephemeral caching in Redis 7+.

---

## 2. Technology Stack

| Layer                    | Technology        | Version             | Purpose                                                 |
| :----------------------- | :---------------- | :------------------ | :------------------------------------------------------ |
| **Runtime**              | Node.js           | `>=20.0.0` (LTS)    | Server execution environment                            |
| **Package Manager**      | npm workspaces    | `>=10.0.0`          | Monorepo dependency management                          |
| **Language**             | TypeScript        | `^5.4.5`            | Type safety across client, server, and shared libraries |
| **Backend Framework**    | Express.js        | `^4.19.2`           | Modular monolith HTTP API server                        |
| **Security Middleware**  | Helmet, CORS      | `^7.1.0`, `^2.8.5`  | Security headers and cross-origin controls              |
| **Validation**           | Zod               | `^3.23.8`           | Schema validation for environment and API payloads      |
| **Primary Database**     | PostgreSQL        | `16+` (Docker)      | Relational persistence, row-level & advisory locks      |
| **Cache & Invalidation** | Redis             | `7+` (Docker)       | Ephemeral playback sessions and invalidation cache      |
| **Database Driver**      | `pg` / `pg-pool`  | `^8.11.5`           | Native PostgreSQL connection pooling                    |
| **Frontend Framework**   | React             | `^18.3.1`           | Client Single-Page Application (SPA)                    |
| **Routing**              | React Router      | `^6.23.1`           | Client-side routing and view orchestration              |
| **Frontend Bundler**     | Vite              | `^5.2.11`           | High-speed frontend development server and bundler      |
| **Testing**              | Vitest, Supertest | `^1.6.0`, `^7.0.0`  | Unit, integration, and HTTP endpoint smoke testing      |
| **Code Quality**         | ESLint, Prettier  | `^8.57.0`, `^3.2.5` | Static analysis and uniform code formatting             |

---

## 3. Monorepo Repository Structure

```text
safe-exam/
├── apps/
│   ├── backend/                     # Express.js Modular Monolith
│   │   ├── migrations/              # PostgreSQL schema migrations
│   │   ├── src/
│   │   │   ├── config/              # Environment (Zod), Database Pool, Migrator
│   │   │   ├── middleware/          # Centralized error handler, request logger
│   │   │   ├── modules/             # Modular Monolith Domain Modules
│   │   │   │   ├── auth/            # Auth, Argon2id, Refresh tokens (Phase 3.1)
│   │   │   │   ├── exam/            # Exams, questions, attempts (Phase 3.2 / 4)
│   │   │   │   ├── telemetry/       # Event ingestion & deduplication (Phase 5)
│   │   │   │   ├── risk/            # Risk scoring engine [0-70] + [0-30] (Phase 7)
│   │   │   │   ├── media/           # 7-step chunk ingestion & proxy (Phase 6.5)
│   │   │   │   └── security/        # Append-only audit logging & DPO policies
│   │   │   ├── routes/              # Base routes (/api/v1/health)
│   │   │   ├── app.ts               # Express configuration & security middleware
│   │   │   └── server.ts            # Entry point & graceful shutdown
│   │   └── tests/                   # Backend smoke tests
│   │
│   └── frontend/                    # React SPA Frontend (Vite)
│       ├── src/
│       │   ├── components/          # ErrorBoundary, Header, Footer
│       │   ├── layouts/             # RootLayout
│       │   ├── pages/               # HomePage, HealthPage, NotFoundPage
│       │   ├── routes/              # React Router definitions
│       │   ├── services/            # API client service
│       │   ├── styles/              # Global styling variables & layout
│       │   ├── App.tsx              # App component wrapped in ErrorBoundary
│       │   └── main.tsx             # Vite DOM entry point
│       └── vite.config.ts           # Vite server & proxy configuration
│
├── packages/
│   └── shared/                      # Shared Types, Constants & Schemas
│       └── src/
│           ├── constants/           # Scoring caps, thresholds, timeouts
│           ├── schemas/             # Shared Zod validation schemas
│           ├── types/               # Domain enums, API response contracts
│           └── index.ts             # Re-exports
│
├── infrastructure/
│   └── docker/
│       ├── docker-compose.yml       # Local PostgreSQL 16 & Redis 7 services
│       └── README.md                # Infrastructure operational instructions
│
├── docs/                            # Architectural Blueprints & Governance
│   ├── phase-1/                     # Requirements, Feasibility & Audits
│   ├── phase-2/                     # Architecture, Database Design & API Specs
│   └── phase-3/                     # Implementation Reports & Phase Audits
│
├── .env.example                     # Root environment variable template
├── .gitignore                       # Repository-wide ignore rules
├── package.json                     # Monorepo workspaces definition
├── tsconfig.base.json               # Root shared TypeScript configuration
└── README.md                        # Developer onboarding & documentation
```

---

## 4. Prerequisites

Ensure the following tools are installed on your workstation:

- **Node.js:** `v20.0.0` or higher (`v24.x LTS` recommended). Check with `node -v`.
- **npm:** `v10.0.0` or higher (`v11.x` supported). Check with `npm -v`.
- **Docker & Docker Compose:** Required to run local PostgreSQL 16 and Redis 7 containers. Check with `docker --version` and `docker compose version`.
- **Git:** Check with `git --version`.

---

## 5. Quickstart & Local Setup Guide

### 5.1 Clone & Environment Setup

```bash
# 1. Copy environment template to .env
cp .env.example .env

# In Windows PowerShell:
Copy-Item .env.example .env
```

Review `.env` to verify development parameters. Default development credentials match the Docker Compose configuration out of the box.

### 5.2 Install Dependencies

From the repository root:

```bash
npm install
```

This installs all dependencies across all workspaces (`packages/shared`, `apps/backend`, `apps/frontend`) and links internal workspace packages.

### 5.3 Start PostgreSQL and Redis Infrastructure

```bash
# Start containers in background
npm run docker:up

# Verify containers are running and healthy
docker compose -f infrastructure/docker/docker-compose.yml ps
```

### 5.4 Run Baseline Migrations

```bash
npm run migrate
```

This verifies PostgreSQL connectivity and initializes the migration tracking infrastructure.

### 5.5 Start Development Services

You can run backend and frontend concurrently in separate terminal sessions:

**Terminal 1 (Backend API):**

```bash
npm run dev:backend
# Server starts at http://localhost:4000
# Health check available at: http://localhost:4000/api/v1/health
```

**Terminal 2 (Frontend Client):**

```bash
npm run dev:frontend
# Client starts at http://127.0.0.1:5173
```

Navigate to `http://127.0.0.1:5173` in your browser. Click **"Check System Health & Connectivity"** to verify full end-to-end communication between the React SPA, Express backend, and PostgreSQL database.

---

## 6. Development & Quality Assurance Commands

| Command                | Action                                                                          |
| :--------------------- | :------------------------------------------------------------------------------ |
| `npm run build`        | Compiles TypeScript and builds all workspaces (`shared`, `backend`, `frontend`) |
| `npm run typecheck`    | Runs TypeScript compiler checks without emitting files (`tsc --noEmit`)         |
| `npm run lint`         | Runs ESLint static analysis across all workspaces                               |
| `npm run format`       | Automatically formats codebase using Prettier                                   |
| `npm run format:check` | Verifies code conforms to Prettier formatting standards                         |
| `npm run test`         | Executes smoke tests and unit test suites                                       |
| `npm run docker:up`    | Boots local PostgreSQL and Redis containers                                     |
| `npm run docker:down`  | Stops local containers while preserving data volumes                            |
| `npm run docker:logs`  | Streams live logs from PostgreSQL and Redis containers                          |
| `npm run migrate`      | Executes pending database migrations                                            |

---

## 7. Security & Architectural Boundaries

In compliance with the project's security architecture:

1. **No Hardcoded Credentials:** All credentials, database connection strings, and secret keys are loaded exclusively through environment variables validated at startup with Zod.
2. **Loopback Exposure Only:** Local development PostgreSQL (`5432`) and Redis (`6379`) ports are bound strictly to `127.0.0.1` in `docker-compose.yml` to prevent network exposure.
3. **No Database Media Blobs:** Surveillance recordings are stored in private file vault directories; database tables store only server-validated SHA-256 hashes and storage paths.
4. **Scaffolding Boundaries:** Phase 3.0 establishes the foundation only. Application business logic (student test-taking, question authoring, face presence detection, chunk uploads, risk calculation) is strictly deferred to its respective authorized subphases.

---

## 8. Troubleshooting

### Problem: `Database connection warning: ... Ensure Docker PostgreSQL is running`

- **Cause:** PostgreSQL container has not been started, or Docker is not running.
- **Solution:** Verify Docker daemon is running, execute `npm run docker:up`, and wait 5 seconds for PostgreSQL healthcheck to become healthy. Check logs with `npm run docker:logs`.

### Problem: Port Conflict on `5432` or `4000`

- **Cause:** A native PostgreSQL instance or previous Node process is already occupying the port.
- **Solution:** Stop the local PostgreSQL service or change `POSTGRES_PORT` / `PORT` in `.env` and `infrastructure/docker/docker-compose.yml`.

### Problem: `Cannot find module '@safe-exam/shared'`

- **Cause:** Workspace packages need compilation.
- **Solution:** Run `npm run build:shared` from the workspace root.

---

## 9. Next Steps

Refer to [PHASE_3_0_IMPLEMENTATION_REPORT.md](docs/phase-3/PHASE_3_0_IMPLEMENTATION_REPORT.md) for the complete audit of files created, installed dependency versions, test verification results, and recommendations for Phase 3.1 (Authentication, Identity & RBAC Implementation).
