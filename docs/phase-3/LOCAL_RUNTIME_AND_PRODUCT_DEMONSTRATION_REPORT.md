# Local Runtime Verification & First Product Demonstration Report

**Project:** SafeExam — Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Date:** November 29, 2026  
**Repository Root:** `F:\work\Projects\safe exam`  
**Git Baseline Commit:** `a98daea25f2386210927da665dc9fd8b2c4bacc3` (`phase-3.1-database-complete`)  
**Working Tree Protection:** All existing modified and untracked files preserved (`git reset`, `clean`, `stash`, `revert`, commits, tags, and schema resets were not performed).

---

## 1. Root Cause Analysis of Prior Startup & Connection Issues

Inspection of the project configuration, active host processes, Docker infrastructure, and live browser network traffic identified the causes of the earlier `ERR_CONNECTION_REFUSED` and backend unavailability symptoms:

1. **No Persistent Dev Servers Running Between Sessions:**
   - The integration and Playwright E2E test suites (`e2e-browser-student-workflow.test.ts`, `e2e-browser-grading-workflow.test.ts`) spawn temporary Express (`4000`) and Vite (`5173`) instances during test execution and close them in `afterAll`. Once those tests finish, ports `4000` and `5173` return `ERR_CONNECTION_REFUSED` until `npm run dev:backend` and `npm run dev:frontend` are started in persistent terminal sessions.
   - Similarly, stopping Docker Desktop / containers between runs stops PostgreSQL (`5432`) and Redis (`6379`).
2. **Loopback Origin Mismatch (`http://localhost:5173` vs `http://127.0.0.1:5173`):**
   - `apps/frontend/vite.config.ts` sets `server.host = '127.0.0.1'` and `server.port = 5173`, so Vite prints `http://127.0.0.1:5173/` when launched.
   - However, `apps/frontend/.env` configures `VITE_API_BASE_URL=http://localhost:4000/api/v1`, while `.env` and `apps/backend/.env` configure `CORS_ORIGIN=http://localhost:5173` (narrower than the Zod fallback `http://localhost:5173,http://127.0.0.1:5173` in `apps/backend/src/config/env.ts`).
   - Opening **`http://localhost:5173/`** works cleanly across all endpoints, whereas opening `http://127.0.0.1:5173/` triggers `403 CORS_FORBIDDEN` preflight rejections on `http://localhost:4000`.

No application code modifications were required because `http://localhost:5173/` and `http://localhost:4000/api/v1` started and operated cleanly without defects.

---

## 2. Infrastructure, Backend, and Frontend Status

### Docker Compose (`infrastructure/docker/docker-compose.yml`)

- **`safe_exam_postgres` (`postgres:16-alpine`):** Running and `healthy`, mapped on `127.0.0.1:5432->5432/tcp`.
- **`safe_exam_redis` (`redis:7-alpine`):** Running and `healthy`, mapped on `127.0.0.1:6379->6379/tcp`.
- Container logs reviewed:
  - `safe_exam_redis` reports normal RDB persistence and `Ready to accept connections tcp`; `redis-cli ping` returned `PONG`.
  - `safe_exam_postgres` logs showed only expected negative-constraint test statements from the earlier vitest run (`chk_recording_chunks_index`, `chk_exam_recordings_status`, `chk_exam_recordings_tier`); `pg_isready -U safe_exam_dev -d safe_exam_db` accepts connections cleanly.

### Backend (`apps/backend`)

- **Configured Script & Entry:** `npm run dev:backend` -> `tsx watch src/server.ts` (`PORT=4000` in `.env` and `apps/backend/.env`).
- **Active Process:** Already running cleanly (PID `27236`, parent `tsx watch` PID `12228`) listening on port `4000`. No duplicate server was started.
- **Health Endpoint Verified (`GET http://localhost:4000/api/v1/health` → `200 OK`):**
  - `status`: `"ok"`
  - `version`: `"0.1.0"`
  - `services.database`: `"connected"`

### Frontend (`apps/frontend`)

- **Configured Script & Entry:** `npm run dev:frontend` -> `vite` (`port: 5173`, `host: 127.0.0.1` in `apps/frontend/vite.config.ts`).
- **Active Process:** Already running cleanly (PID `26504`, `node` Vite dev server) on port `5173`. No duplicate server was started.
- **Frontend URLs Tested:**
  - `http://localhost:5173/` → **200 OK** (renders UI + communicates with backend API cleanly).
  - `http://127.0.0.1:5173/` → loads Vite SPA assets (`200`), **but** backend calls to `http://localhost:4000` are rejected by CORS (`403`) because backend `CORS_ORIGIN` allows `http://localhost:5173`. Use **`http://localhost:5173/`** in your browser.

---

## 3. Screen & User Journey Verification Summary

### Verified Live in Browser During This Runtime Check (`http://localhost:5173/`)

| Screen / Operation | URL | Result & Observed Behavior |
| --- | --- | --- |
| Landing Page | `http://localhost:5173/` | **Verified Live:** Renders `SafeExam - Secure Smart Examination Platform`, overview cards, header navigation (`Overview`, `System Status`, `Sign In`, `Register`), and footer cleanly. Initial unauthenticated `POST /api/v1/auth/refresh` returns expected `401 INVALID_REFRESH_TOKEN`. |
| System Health | `http://localhost:5173/health` | **Verified Live:** Calls `GET http://localhost:4000/api/v1/health` (`200 OK`) and displays `OVERALL STATUS: OK`, `PostgreSQL 16 (Runtime Pool): CONNECTED`. |
| Student Registration | `http://localhost:5173/register` | **Verified Live:** Submitted form (`POST /api/v1/auth/register` → `201 Created`, role `STUDENT`). Rendered `Account Created` confirmation page. |
| Sign-In & Session Restore | `http://localhost:5173/login` → `/app` | **Verified Live:** Signed in via `POST /api/v1/auth/login` (`200 OK`), loaded `/app` workspace (`STUDENT` badge, least-privilege session cards), and confirmed cookie refresh (`POST /auth/refresh` `200`, `GET /auth/me` `200`) across full reload. |
| MFA Configuration | `http://localhost:5173/mfa/enroll` | **Verified Live:** Calls `GET /api/v1/auth/mfa/status` (`200 OK`) and displays TOTP authenticator enrollment step-up password confirmation UI. |
| Student Dashboard | `http://localhost:5173/student/dashboard` | **Verified Live:** Calls `GET /api/v1/student/exams` (`200`/`304`) and renders exam status filter tabs (`All`, `Available`, `In Progress`, `Upcoming`, `Completed`), search input, and empty catalog state. |
| Student Results | `http://localhost:5173/student/results` | **Verified Live:** Calls `GET /api/v1/student/results` (`200`/`304`) and renders `Published Examination Results` with empty notice when no published exam attempts exist. |
| RBAC Route Guard | `http://localhost:5173/instructor/dashboard` | **Verified Live:** Student navigation to instructor route cleanly redirects to `/unauthorized` (`403 FORBIDDEN — Access Restricted`). |
| Sign-Out | `Sign Out` button | **Verified Live:** Calls `POST /api/v1/auth/logout` (`204 No Content`) and redirects to `/login`. |

*(Browser console note: DevTools logged expected `401` on initial pre-login `/auth/refresh` probe, React Router v7 future-flag warnings, and a browser-extension error originating from `chrome-extension://eppiocemhmnlbhjplcgkofciiegomcon/...`, none from SafeExam code.)*

### Not Executed Live in Manual Browser Demo (Verified Previously via Automated Tests)

The database contained `0` pre-seeded users at the start of verification, and no privileged instructor/admin backdoor accounts were injected during this manual demo:

- **MFA Challenge Verification (`/mfa/verify`):** UI renders cleanly; live TOTP challenge flow was not triggered on the non-MFA-enrolled demo account during this session. Previously verified end-to-end by `apps/backend/tests/mfa.test.ts` (81 tests) and `apps/frontend/tests/mfaVerify.test.tsx` (7 tests).
- **Instructor Dashboard & Exam Management (`/instructor/dashboard`, `/instructor/exams*`):** Live instructor session was not run during this demo because no seeded instructor account existed. Verified previously in automated Playwright & Vitest suites (`e2e-browser-student-workflow.test.ts`, `e2e-browser-grading-workflow.test.ts`, `instructor-exam-management.test.ts`, `instructorExam.test.tsx`).
- **Exam-Taking Workspace (`/student/exams/:examId/attempt/:attemptId`) & Grading/Result Detail (`/instructor/grading*`, `/student/results/:attemptId`):** Live exam attempt and manual grading were not run in this manual demo because no instructor-published exam was assigned in DB. Verified previously via `e2e-browser-student-workflow.test.ts`, `e2e-browser-grading-workflow.test.ts`, `student-exam-attempt.test.ts`, `grading-and-results.test.ts`, `studentExam.test.tsx`, and `gradingResults.test.tsx`.

---

## 4. Development Account Provisioning Guide

The database ships with zero hardcoded backdoor users (`users` table starts empty).

1. **Create a Student Account (Self-Service UI):**
   - Open `http://localhost:5173/register` and complete the registration form (password policy: min. 12 characters with uppercase, lowercase, digit, and symbol).
   - Sign in at `http://localhost:5173/login`.
   - *(Note: during this verification session, temporary student account `runtime.verifier@university.edu` with password `DemoPassword123!` was registered through `/register`.)*
2. **Create or Promote an Instructor / Administrator Account (Authoritative DB Role Procedure):**
   - Self-registration intentionally assigns `STUDENT` only (`safe_exam_app` is denied `assign_privileged_role`).
   - First register a user via `/register` (for example `instructor@university.edu`), then promote that user via the migration owner (`safe_exam_dev`) using PostgreSQL:
     ```bash
     docker exec -it safe_exam_postgres psql -U safe_exam_dev -d safe_exam_db -c "SELECT id, email FROM users;"
     docker exec -it safe_exam_postgres psql -U safe_exam_dev -d safe_exam_db -c "SELECT assign_privileged_role('<USER_UUID>'::uuid, 'INSTRUCTOR');"
     ```
   - Use `'ADMINISTRATOR'` in place of `'INSTRUCTOR'` for an admin account, then sign out and sign back in at `http://localhost:5173/login` so your access token includes the newly assigned role.

---

## 5. Files Modified

- **Created:** `docs/phase-3/LOCAL_RUNTIME_AND_PRODUCT_DEMONSTRATION_REPORT.md` (this runtime verification report).
- **Code/Migration Files Modified:** None (`0` source files or migrations altered).

---

## 6. Exact Launch Commands for Next Time

Run these commands from `F:\work\Projects\safe exam`:

```powershell
# 1. Start PostgreSQL 16 and Redis 7 containers (wait until healthy)
npm run docker:up

# 2. (Only if fresh DB or new migrations exist) Apply database migrations
npm run migrate

# 3. Terminal 1 — Start the Node.js/Express backend (listens on http://localhost:4000)
npm run dev:backend

# 4. Terminal 2 — Start the Vite React frontend
npm run dev:frontend
```

Open **`http://localhost:5173/`** in your browser (use `localhost`, not `127.0.0.1`, to match backend `CORS_ORIGIN`).
