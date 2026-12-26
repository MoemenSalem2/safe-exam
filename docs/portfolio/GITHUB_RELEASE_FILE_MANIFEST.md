# GitHub Release File Manifest — SafeExam `v0.1.0-portfolio`

Classification of repository files and directories prior to manual GitHub publication. **No files have been deleted, moved, committed, or published.** Do **not** inspect or print private file contents in public logs or PRs.

---

## 1. Include in the Public Portfolio Repository

| Path | Purpose | Notes |
| :--- | :--- | :--- |
| `README.md` | Primary GitHub landing page | Mermaid diagrams, curated 8-image gallery, setup, commands, testing summary |
| `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md` | Community & release hygiene docs | Replace `[OWNER DECISION REQUIRED]` in `CODE_OF_CONDUCT.md` first |
| `DESIGN.md` | Visual system & design tokens | Frozen UI reference |
| `package.json`, `package-lock.json`, `tsconfig.base.json`, `.eslintrc.cjs`, `.prettierrc`, `.prettierignore`, `.gitignore` | Workspace & toolchain config | Reproducible install and quality gates |
| `.env.example`, `.env.production.example`, `.env.uat.staging.example`, `.env.offsite-backup.example` | Sanitized environment templates | Templates only — verified ignored-exception safe |
| `packages/shared/` *(excluding `node_modules/`, `dist/`, `*.tsbuildinfo`)* | Shared Zod schemas, enums, constants | Core workspace package |
| `apps/backend/{src,migrations,tests}/`, `apps/backend/package.json`, `apps/backend/tsconfig.json`, `apps/backend/vitest.config.ts` | Express API, migrations `001`–`015`, scripts (`seed-demo.ts`, `provision-admin.ts`), tests | Core backend |
| `apps/frontend/{src,public,tests}/`, `apps/frontend/index.html`, `apps/frontend/package.json`, `apps/frontend/tsconfig.json`, `apps/frontend/vite.config.ts` | React 18 SPA, CSS polish, frontend tests | Core frontend |
| `infrastructure/docker/`, `infrastructure/backup/`, `infrastructure/nginx/` | Compose files, Dockerfiles, Restic `0.20.0` + PostgreSQL `16.16` scripts & SQL grants | Keep any real `secrets/` excluded |
| `docs/README.md` | Master documentation index | Central navigation for reviewers |
| `docs/portfolio/*.md` | Case study, screenshot index, demo script, CV/LinkedIn copy, metadata, release draft, checklist, manifest, owner decisions | Core portfolio package |
| `docs/portfolio/screenshots/*.png` *(all 12 PNGs)* | Consistent `1440×900` synthetic screenshots | Verified zero credentials or PII |
| `docs/roadmap/` | Personal roadmap, inventory, work register (`R01`–`R09`), release definition | Active personal scope |
| `docs/release/PORTFOLIO_DEMO_GUIDE.md`, `docs/release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md` | Current local demo guide & `2026-12-20` verification evidence | Primary current evidence |
| `docs/deployment/{DATABASE_BACKUP_AND_RECOVERY,OFFSITE_BACKUP_AND_RESTORE,DISASTER_RECOVERY_RUNBOOK,BACKUP_SECURITY_AND_RETENTION,ENVIRONMENT_CONFIGURATION,OPERATIONS_AND_MONITORING,PRODUCTION_DEPLOYMENT_GUIDE}.md` | Operational & backup/recovery guides | Clean technical documentation |

---

## 2. Keep Locally Only (Do NOT Publish)

| Path | Current `.gitignore` Status | Reason |
| :--- | :--- | :--- |
| `.env`, `.env.production`, `.env.uat.staging` | Ignored (`.env`, `.env.*`) | Local runtime secrets & environment config |
| `node_modules/`, `apps/*/node_modules/`, `packages/*/node_modules/` | Ignored | Installed dependencies |
| `apps/backend/dist/`, `apps/frontend/dist/`, `packages/shared/dist/`, `*.tsbuildinfo` | Ignored | Compiled build outputs |
| `apps/backend/storage/` | Ignored (`storage/`) | Local media/vault runtime directory |
| `*.log`, `*.tmp`, `*.bak`, scratch outputs outside repo | Ignored | Temporary & runtime logs |
| **`testaccount.txt`** (`171` bytes) | **NOT ignored — WARNING** | Untracked root file; inspect privately and keep local (never stage or push) |
| **`=`** (`0` bytes) | **NOT ignored — WARNING** | Zero-byte stray root file; keep out of repository (delete manually when ready) |
| `docs/portfolio/safeexam-portfolio-demo.webm` (`21.09 MB`) | Force-included by `!docs/**` | Superseded v1 demo video backup — keep local to avoid duplicate `21 MB` binary bloat |

---

## 3. Historical Documentation Recommended to Include

Preserved to demonstrate iterative engineering rigor (clearly labeled as historical in [../README.md](../README.md)):

- `docs/phase-2/` — Architecture design, ADRs, sequence diagrams, threat model, REST specs
- `docs/phase-3/` — Phase 3.0–3.7.1 implementation reports
- `docs/phase-4/` — Complete product & release readiness report
- `docs/ui/` — Visual transformation & acceptance reports
- `docs/phase-6/` — Proctoring & technical incident reports (`privacy_gate_approved` remains locked)
- `docs/qa/` — Earlier personal QA plans, `487`-test results, and defect register
- Root Phase 1 specs (`docs/*.md`, excluding `docs/README.md`) — Original requirements, feasibility, and audit reports

---

## 4. Historical Documentation Recommended to Omit from Public Package

These remain untouched on disk, but omitting them from the public repo keeps the repository focused and avoids dead local links or institutional-context confusion:

- `docs/uat/` (`12` files) — Earlier university-context UAT planning and staging reports (optional institutional scope; no university UAT is required for the personal project)
- `docs/release/{FINAL_GOVERNANCE_HARDENING_REPORT,FINAL_PROJECT_COMPLETION_REPORT,FINAL_RELEASE_READINESS_AUDIT,PERSONAL_RELEASE_CANDIDATE_REPORT}.md` — Contain workstation-specific `file:///f:/work/Projects/safe%20exam/...` links that break on GitHub
- `docs/deployment/{UNIVERSITY_USER_ACCEPTANCE_TESTING,FINAL_LOCAL_PRODUCTION_DEPLOYMENT_REHEARSAL,FINAL_PRODUCTION_HANDOVER,FINAL_PRODUCTION_READINESS_AND_HANDOVER_REPORT,FINAL_FUNCTIONAL_AND_SECURITY_ACCEPTANCE,FINAL_DEPENDENCY_SECURITY_REMEDIATION,ADMINISTRATOR_HANDOVER,RELEASE_READINESS_CHECKLIST}.md` — Superseded or institutional handover docs
- `anti-slop/audit-001-2026-11-29.md` (`35,724` bytes) — Internal design audit scratch report

---

## 5. Owner Decision Required

| Item | Decision Needed | Recommendation |
| :--- | :--- | :--- |
| `LICENSE` *(does not exist yet)* | Select open-source or all-rights-reserved license & copyright holder | Add root `LICENSE` (**MIT** recommended for employer review) |
| `CODE_OF_CONDUCT.md` | Replace `[OWNER DECISION REQUIRED]` reporting contact | Add a dedicated email or GitHub contact/advisory link |
| `testaccount.txt` & `=` | Confirm exclusion / manual cleanup before staging | Keep excluded; add to `.gitignore` or remove locally |
| `docs/portfolio/safeexam-portfolio-demo-v2.webm` (`27.27 MB`) | Commit to Git vs. Git LFS vs. GitHub Release asset / external link | Upload as a **GitHub Release asset** (or transcode to MP4 when full `ffmpeg` is installed) and link from `README.md` to keep Git clones lightweight |
| `extensions/safeexam-companion/` | Include prototype (`manifest.json`, `background.js`, `popup.html`, `README.md`) or omit | Keep local unless you want to showcase the optional extension feasibility study |
| `scripts/check-db.ts`, `scripts/inspect-db.ts` | Include developer DB inspection utilities or keep local | Optional to include (small TS helper scripts; review for any local defaults first) |
| Section 4 historical/UAT docs | Include all history publicly or omit for a leaner repo | Omit `docs/uat/` and `file:///` release reports (keep Sections 1 & 3) |
