# SafeExam Documentation Index

Central navigation guide for reviewers, contributors, and maintainers. Current personal-release documents appear first; historical phase and institutional planning artifacts are preserved separately for engineering traceability.

---

## 1. Getting Started

| Document | Purpose |
| :--- | :--- |
| [../README.md](../README.md) | Project overview, Mermaid diagrams, curated screenshots, quickstart, and command reference |
| [../.env.example](../.env.example) | Local environment variable template (PostgreSQL, Redis, JWT, MFA keys) |
| [../infrastructure/docker/README.md](../infrastructure/docker/README.md) | Local Docker Compose PostgreSQL/Redis loopback setup and Windows port notes |
| [../CONTRIBUTING.md](../CONTRIBUTING.md) | Lightweight contribution workflow, quality checks, and formatting standards |
| [../CODE_OF_CONDUCT.md](../CODE_OF_CONDUCT.md) | Community participation guidelines (reporting contact pending owner selection) |
| [../CHANGELOG.md](../CHANGELOG.md) | Grounded summary of current `[Unreleased]` state matching `package.json` `0.1.0` |

---

## 2. Architecture & Design

| Document | Purpose |
| :--- | :--- |
| [portfolio/PORTFOLIO_CASE_STUDY.md](portfolio/PORTFOLIO_CASE_STUDY.md) | Concise engineering case study: architecture choices, challenges fixed, autosave/grading design, and lessons learned |
| [../DESIGN.md](../DESIGN.md) | Visual design tokens and frozen UI identity guidelines |
| [phase-2/SYSTEM_ARCHITECTURE.md](phase-2/SYSTEM_ARCHITECTURE.md) | Modular monolith design and component boundaries *(historical Phase 2 baseline)* |
| [phase-2/DATABASE_DESIGN.md](phase-2/DATABASE_DESIGN.md) | Core PostgreSQL entity model *(predates migrations `011`–`015`)* |
| [phase-2/REST_API_SPECIFICATION.md](phase-2/REST_API_SPECIFICATION.md) | Early REST contract specification *(historical Phase 2 baseline)* |
| [phase-2/AUTHENTICATION_AND_AUTHORIZATION.md](phase-2/AUTHENTICATION_AND_AUTHORIZATION.md) | Auth, session, and RBAC design notes |
| [phase-2/EXAM_LIFECYCLE_AND_SEQUENCE_DIAGRAMS.md](phase-2/EXAM_LIFECYCLE_AND_SEQUENCE_DIAGRAMS.md) | Detailed exam lifecycle sequence flows |

---

## 3. Demo Walkthrough & Portfolio Package

| Document / Asset | Purpose |
| :--- | :--- |
| [release/PORTFOLIO_DEMO_GUIDE.md](release/PORTFOLIO_DEMO_GUIDE.md) | Step-by-step local startup (`npm run seed:demo`) and 5-minute walkthrough script |
| [portfolio/FINAL_PORTFOLIO_HANDOVER.md](portfolio/FINAL_PORTFOLIO_HANDOVER.md) | Asset inventory, visual polish summary, and employer presentation checklist |
| [portfolio/SCREENSHOT_INDEX.md](portfolio/SCREENSHOT_INDEX.md) | Complete annotated index of all **12 screenshots** (`1440×900`, draft & published states) |
| [portfolio/safeexam-portfolio-demo-v2.webm](portfolio/safeexam-portfolio-demo-v2.webm) | Polished 10-scene demonstration video (`1280×720` VP9 WebM, `3m 45s`, `27.27 MB`, silent with captions) |
| [portfolio/DEMO_RECORDING_SCRIPT.md](portfolio/DEMO_RECORDING_SCRIPT.md) | 10-scene narration script and optional full-`ffmpeg` MP4 / voice-over muxing commands |
| [portfolio/PROJECT_DESCRIPTION.md](portfolio/PROJECT_DESCRIPTION.md) | Copy-ready one-liner, portfolio blurb, LinkedIn description, and CV bullet points |
| [portfolio/GITHUB_REPOSITORY_PRESENTATION.md](portfolio/GITHUB_REPOSITORY_PRESENTATION.md) | Proposed GitHub repo name, description, topics, homepage, tagline, and license options |
| [portfolio/GITHUB_RELEASE_DRAFT.md](portfolio/GITHUB_RELEASE_DRAFT.md) | Draft GitHub release description (`v0.1.0-portfolio`, not published or tagged) |
| [portfolio/GITHUB_RELEASE_FILE_MANIFEST.md](portfolio/GITHUB_RELEASE_FILE_MANIFEST.md) | Public vs. local file classification manifest (incl. `testaccount.txt`, `=`, videos, historical docs) |
| [portfolio/FINAL_OWNER_DECISIONS.md](portfolio/FINAL_OWNER_DECISIONS.md) | Short owner decision table (repo name, license, contact, video, history) |
| [portfolio/GITHUB_PUBLICATION_CHECKLIST.md](portfolio/GITHUB_PUBLICATION_CHECKLIST.md) | Owner-controlled 8-step publication walkthrough |

---

## 4. Testing & Verification Evidence

| Document | Scope |
| :--- | :--- |
| [release/FINAL_PROJECT_CLOSURE_REPORT.md](release/FINAL_PROJECT_CLOSURE_REPORT.md) | **Final closure report (`2026-12-20`):** fresh `12/12` acceptance, `489` tests, work register classification, and `FUNCTIONALLY COMPLETE` verdict |
| [release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md](release/PERSONAL_COMPLETION_VERIFICATION_2026_12_20.md) | **Baseline verification (`2026-12-20`):** static gates, defect fixes, browser E2E, and disposable recovery drill (`488` core tests prior to the `.data-table .badge` regression test; `489` total after polish) |
| [roadmap/SAFEEXAM_REMAINING_WORK_REGISTER.md](roadmap/SAFEEXAM_REMAINING_WORK_REGISTER.md) | Work register `R01`–`R09` (`R01`–`R08` completed, `R09` optional hardware deferred) |
| [roadmap/SAFEEXAM_FINAL_RELEASE_DEFINITION.md](roadmap/SAFEEXAM_FINAL_RELEASE_DEFINITION.md) | Personal local release scope vs. optional external/institutional hosting |
| [roadmap/SAFEEXAM_MASTER_COMPLETION_ROADMAP.md](roadmap/SAFEEXAM_MASTER_COMPLETION_ROADMAP.md) | Personal completion roadmap used for final verification |
| [roadmap/SAFEEXAM_CURRENT_IMPLEMENTATION_INVENTORY.md](roadmap/SAFEEXAM_CURRENT_IMPLEMENTATION_INVENTORY.md) | Pre-verification source inventory *(kept for traceability)* |
| [qa/PERSONAL_END_TO_END_TEST_RESULTS.md](qa/PERSONAL_END_TO_END_TEST_RESULTS.md) | Earlier personal QA run (`487` tests — *historical baseline*) |
| [qa/PERSONAL_DEFECT_AND_RETEST_REGISTER.md](qa/PERSONAL_DEFECT_AND_RETEST_REGISTER.md) | Earlier defect tracking register (*historical*) |

---

## 5. Deployment & Recovery Documentation

| Document | Purpose |
| :--- | :--- |
| [deployment/ENVIRONMENT_CONFIGURATION.md](deployment/ENVIRONMENT_CONFIGURATION.md) | Environment variable guidance across local, staging, and production templates |
| [deployment/DATABASE_BACKUP_AND_RECOVERY.md](deployment/DATABASE_BACKUP_AND_RECOVERY.md) | PostgreSQL backup/restore procedures matching migrations `001`–`015` |
| [deployment/OFFSITE_BACKUP_AND_RESTORE.md](deployment/OFFSITE_BACKUP_AND_RESTORE.md) | Optional Restic `0.20.0` + S3-compatible off-site backup architecture |
| [deployment/DISASTER_RECOVERY_RUNBOOK.md](deployment/DISASTER_RECOVERY_RUNBOOK.md) | Role recreation, grant re-application, and disposable restore verification steps |
| [deployment/BACKUP_SECURITY_AND_RETENTION.md](deployment/BACKUP_SECURITY_AND_RETENTION.md) | Encryption, secret isolation, and retention notes |
| [deployment/PRODUCTION_DEPLOYMENT_GUIDE.md](deployment/PRODUCTION_DEPLOYMENT_GUIDE.md) | Optional containerized production deployment reference |
| [deployment/OPERATIONS_AND_MONITORING.md](deployment/OPERATIONS_AND_MONITORING.md) | Health endpoints, logging, and operational notes |

---

## 6. Project History & Archived Artifacts

These directories capture SafeExam's iterative engineering history and earlier academic/institutional planning phases. They are **preserved intact for traceability** rather than rewritten, and are **outside the current personal local release scope**:

- **Root Phase 1 specs (`docs/*.md`):** Early requirements, feasibility analysis, threat/privacy designs, and Phase 1.5–1.9.4 audit reports.
- **`docs/phase-2/`:** Architecture validation, ADRs, traceability matrix, and Phase 2 sign-off reports.
- **`docs/phase-3/`:** Implementation reports covering scaffolding, DB baseline, auth/MFA, frontend foundation, authoring, student workflow, grading, and monitoring (`PHASE_3_0`–`PHASE_3_7_1`).
- **`docs/phase-4/`:** Complete product and release readiness report.
- **`docs/ui/`:** Visual transformation and acceptance reports.
- **`docs/phase-6/`:** Intelligent proctoring and technical incident reports (`privacy_gate_approved` remains locked by default).
- **`docs/uat/`:** Earlier university-context UAT planning, test cases, and staging rehearsal reports *(optional institutional scope; no university UAT has been executed or required for the personal release)*.
- **`docs/release/` (historical reports):** `FINAL_RELEASE_READINESS_AUDIT.md`, `FINAL_GOVERNANCE_HARDENING_REPORT.md`, `FINAL_PROJECT_COMPLETION_REPORT.md`, and `PERSONAL_RELEASE_CANDIDATE_REPORT.md`.

---

## 7. Documentation Audit Notes (`2026-12-20`)

1. **Test Count Reconciliation:** Earlier documents reference `485` tests (context baseline), `487` tests (`docs/qa/PERSONAL_END_TO_END_TEST_RESULTS.md`), and `488` tests (initial `2026-12-20` run). The current post-polish total is **489 tests** (`370` backend + `119` frontend across `43` files, adding the `.data-table .badge` regression test).
2. **Local `file:///` Links in Historical Reports:** Four archived release reports (`FINAL_GOVERNANCE_HARDENING_REPORT.md`, `FINAL_PROJECT_COMPLETION_REPORT.md`, `FINAL_RELEASE_READINESS_AUDIT.md`, and `PERSONAL_RELEASE_CANDIDATE_REPORT.md`) contain local `file:///f:/work/Projects/safe%20exam/...` links that only resolve on the original workstation. They were left intact to preserve historical reports unchanged; all active top-level and `docs/portfolio/` links use portable relative paths.
3. **Setup Command Consistency:** Updated `infrastructure/docker/README.md` to document `${POSTGRES_PORT:-5432}` and `${REDIS_PORT:-6379}` parameterization for Windows Hyper-V/WinNAT port conflicts, matching `README.md` and `PORTFOLIO_DEMO_GUIDE.md`.
4. **Video Archives:** `docs/portfolio/safeexam-portfolio-demo-v2.webm` is the primary walkthrough video; `docs/portfolio/safeexam-portfolio-demo.webm` is retained temporarily as the earlier v1 capture.
5. **Licensing Pending:** No `LICENSE` file exists yet. Options and a recommendation are documented in [portfolio/GITHUB_REPOSITORY_PRESENTATION.md](portfolio/GITHUB_REPOSITORY_PRESENTATION.md).
