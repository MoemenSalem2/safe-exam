# SafeExam — Institutional Release Readiness Checklist

| # | Gate / Requirement | Owner | Status | Verification Evidence |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Code formatting, ESLint, TypeScript, and Vite/TSC builds pass | Engineering | **Verified** | `npm run format:check`, `lint`, `typecheck`, `build` exit `0` |
| 2 | Full automated backend, database, security & E2E test suites pass | Engineering | **Verified** | `25/25` files, `364/364` tests passing |
| 3 | Full automated frontend Vitest suite passes | Engineering | **Verified** | `15/15` files, `108/108` tests passing |
| 4 | Production multi-stage Docker images build cleanly | Engineering | **Verified** | `docker compose -f infrastructure/docker/docker-compose.prod.yml build` |
| 5 | Production `.env.production` created with unique 256-bit keys & DB/Redis passwords | Infra Ops | **Pending Host Deploy** | `.env.production.example` template provided; must be populated on target host |
| 6 | Institutional TLS certificate (`fullchain.pem`, `privkey.pem`) installed | Infra Ops | **Pending Host Deploy** | `infrastructure/nginx/nginx.conf` configured for TLS 1.2/1.3 |
| 7 | Migrations `001`–`013` applied and first Administrator provisioned + MFA enrolled | Infra Ops / Admin | **Pending Host Deploy** | `migrator.js` & `provision-admin.js` documented |
| 8 | Encrypted daily PostgreSQL backup & monthly disposable restore drill scheduled | Infra Ops | **Pending Host Deploy** | Runbook in `DATABASE_BACKUP_AND_RECOVERY.md` |
| 9 | University UAT executed by Student, Instructor, and Admin representatives | University QA | **Pending UAT** | Test plan in `UNIVERSITY_USER_ACCEPTANCE_TESTING.md` |
| 10 | Recording Privacy Gate (`DISABLED_PENDING_DPO_APPROVAL`) remains locked unless DPO & Senate ratify all 5 decisions | DPO / Legal / Senate | **Locked Safe by Default** | `privacy_gate_approved: false` enforced by backend & UI |
