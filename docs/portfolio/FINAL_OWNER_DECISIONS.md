# Final Owner Decisions — SafeExam GitHub Portfolio Release

No legal names, contact details, license text, or remote repository settings have been invented or applied. Confirm each row below before running manual publication steps in [GITHUB_PUBLICATION_CHECKLIST.md](GITHUB_PUBLICATION_CHECKLIST.md).

| # | Decision Area | Proposed / Current State | Owner Action Required | Status |
| :- | :--- | :--- | :--- | :--- |
| 1 | **Repository Name** | `safeexam` *(fallback: `safeexam-platform`)* | Confirm final GitHub repo name | Pending approval |
| 2 | **Public or Private Visibility** | **Public** *(recommended after Steps 1–4 in [GITHUB_PUBLICATION_CHECKLIST.md](GITHUB_PUBLICATION_CHECKLIST.md) pass)* | Choose **Public** *(for employer/portfolio viewing)* or **Private** | Pending approval |
| 3 | **License Choice** | No `LICENSE` file exists yet | Choose **MIT** *(recommended)*, Apache-2.0, GPL-3.0, or All Rights Reserved; add root `LICENSE` | **Required before public reuse** |
| 4 | **Copyright Holder** | Placeholder only — not invented | Provide exact legal/display name and year (e.g., `Copyright (c) 2026 <Your Name>`) | **Required for `LICENSE`** |
| 5 | **Code of Conduct Contact** | `[OWNER DECISION REQUIRED]` in [../../CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md) | Provide email, GitHub handle, or security advisory link | **Required before public push** |
| 6 | **Release Version & Tag** | `v0.1.0-portfolio` *(aligned with `package.json` `0.1.0`)* | Confirm tag name and release draft in [GITHUB_RELEASE_DRAFT.md](GITHUB_RELEASE_DRAFT.md) | Pending approval |
| 7 | **Video Inclusion** | Primary: `safeexam-portfolio-demo-v2.webm` (`27.27 MB`, silent VP9 WebM, `3m 45s`); v1 backup: `safeexam-portfolio-demo.webm` (`21.09 MB`). No H.264/MP4 encoder installed locally. | **Recommended:** publish `v2` as a **GitHub Release asset** (or external host / LFS) and keep `v1` local-only. Optionally install full `ffmpeg` (`winget install Gyan.FFmpeg`) to produce MP4 / add narration. | Pending approval |
| 8 | **Historical Docs Inclusion** | Active docs + Phase 2–4/6/QA reports clean; `docs/uat/` and 4 `file:///` release reports flagged in [GITHUB_RELEASE_FILE_MANIFEST.md](GITHUB_RELEASE_FILE_MANIFEST.md) | Choose: **(A)** leaner repo omitting Section 4 (`docs/uat/`, `file:///` reports, `anti-slop/`), or **(B)** include all docs for complete history | Pending approval |

*(Note: copy-ready repository description, topics, and tagline live in [GITHUB_REPOSITORY_PRESENTATION.md](GITHUB_REPOSITORY_PRESENTATION.md).)*

## Extra Pre-Stage Checks (Not Invented / Not Deleted)

- Inspect untracked root file `testaccount.txt` (`171` bytes) privately — do **not** commit or publish it.
- Review zero-byte stray root file `=` — remove manually before staging if unintended.
- Decide whether to include optional directories `extensions/safeexam-companion/` and `scripts/{check-db,inspect-db}.ts`.
