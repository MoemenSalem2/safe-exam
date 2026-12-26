# SafeExam Portfolio Demonstration Guide

This guide describes how to start **SafeExam** locally from a clean environment, seed synthetic demonstration data (`@demo.safeexam.local`), and walk through the core application workflows without enabling camera/microphone proctoring or using real student data.

---

## 1. Local Environment Setup

### Prerequisites
- Node.js `>= 20.0.0`, npm `>= 10.0.0`
- Docker Engine with Compose v2 (`docker compose version`)

### Configure and Boot Infrastructure

```powershell
Copy-Item .env.example .env
npm install
npm run build
```

> **Windows Port Note:** If Docker reports `bind: An attempt was made to access a socket in a way forbidden by its access permissions` on `127.0.0.1:5432` (common when Windows Hyper-V/WinNAT dynamically reserves ports around `5334–5733`), update `.env` to use an unreserved loopback port (for example `POSTGRES_PORT=15432`, updating `:5432` to `:15432` in `DATABASE_URL` and `MIGRATION_DATABASE_URL`). `infrastructure/docker/docker-compose.yml` respects `POSTGRES_PORT` and `REDIS_PORT` while staying bound exclusively to `127.0.0.1`.

Start local containers and initialize the database:

```bash
npm run docker:up
npm run migrate
```

Verify that migrations `001`–`015` succeeded and seed the idempotent synthetic demo dataset:

```bash
npm run seed:demo -- --generate-password
```

Wait for the CLI summary and copy the single-run ephemeral password printed to stdout (or pass your own `DEMO_PASSWORD` of at least 12 characters). All four synthetic accounts share that local demonstration password:

| Role          | Synthetic Email                       | Initial Demo Purpose                                              |
| :------------ | :------------------------------------ | :---------------------------------------------------------------- |
| Administrator | `admin@demo.safeexam.local`           | User/role management, audit log integrity, privacy policy locked check |
| Instructor    | `instructor@demo.safeexam.local`      | Authoring, question creation, assignment, publication, gradebook  |
| Student (Live)| `student@demo.safeexam.local`         | Ready to launch the live 45-minute demo examination               |
| Student (Graded)| `student-graded@demo.safeexam.local`| Pre-seeded completed attempt (`28/30`, `93.3%`, published) for immediate result viewing |

> Re-running `npm run seed:demo` is idempotent: it refreshes demo account passwords, keeps exam windows active for `+30 days`, and avoids duplicating the demo exam or graded sample.

---

## 2. Running the Application Locally

Start backend and frontend in separate terminals:

```bash
# Terminal 1 — Backend API (http://127.0.0.1:4000)
npm run dev:backend

# Terminal 2 — Frontend SPA (http://127.0.0.1:5173)
npm run dev:frontend
```

Open `http://127.0.0.1:5173`.

---

## 3. Recommended Portfolio Walkthrough (5 Minutes)

1. **Privacy Gate Verification (Administrator):**
   - Sign in as `admin@demo.safeexam.local`.
   - Open **Admin Dashboard -> Recordings & Privacy** (`/admin/recordings`) to confirm the proctoring/recording gate remains locked (`DISABLED_PENDING_DPO_APPROVAL`).
   - Open **Admin -> Audit Logs** and trigger **Verify Audit Integrity** to inspect tamper-evident chain validation.
   - Open **Admin -> Users** (`/admin/users`) to inspect role assignment and account lifecycle confirmation controls.

2. **Instructor Authoring & Gradebook Overview:**
   - Sign out and sign in as `instructor@demo.safeexam.local`.
   - Inspect `"SafeExam Portfolio Walkthrough: Systems & Security Fundamentals"`: note camera/recording requirements are **off**, all **4 question types** (`SINGLE_CHOICE`, `MULTIPLE_CHOICE`, `TRUE_FALSE`, `WRITTEN_RESPONSE`) total `30` points, and both demo students are assigned.
   - Open the exam's **Gradebook** to view the pre-graded `28/30 (93.3%)` submission from `student-graded@demo.safeexam.local`.

3. **Live Student Examination Execution & Recovery:**
   - Sign out and sign in as `student@demo.safeexam.local`.
   - Launch the exam from **Student Dashboard -> Instructions -> Start Exam**.
   - Answer questions across all four types; observe server-authoritative countdown timer and autosave indicators (zero browser camera/microphone prompts occur).
   - Refresh the browser mid-attempt (`F5`) to demonstrate answer persistence from PostgreSQL.
   - Toggle browser DevTools **Offline** briefly while editing, reconnect, and observe dirty answers syncing cleanly before final submission.

4. **Manual Written Grading & Published Student Results:**
   - Sign back in as `instructor@demo.safeexam.local`, open the newly submitted attempt, grade the `WRITTEN_RESPONSE` question with feedback, and publish results.
   - Optionally sign in as `student-graded@demo.safeexam.local` (or `student@demo.safeexam.local`) -> **My Results** to inspect total score, percentage breakdown, objective vs. manual scores, and rubric/grader feedback.

---

## 4. Known Boundaries & Non-Goals

- **No Automatic Camera/Microphone Requests:** Default local runs keep `ALLOW_PRIVACY_GATE_ACTIVATION=false` and `privacy_gate_approved=false`. Local webcam/MediaPipe verification (`R09`) is intentionally excluded from the default demonstration.
- **Functional vs. Security Verification:** Passing functional workflows demonstrates UI/API behavior and server-side state management; it does not substitute for an independent penetration test or formal institutional privacy audit.
- **Single-Host Local Scope:** No public domain, cloud VPS, external SMTP server, or remote S3 bucket is required to run or evaluate this demonstration.
