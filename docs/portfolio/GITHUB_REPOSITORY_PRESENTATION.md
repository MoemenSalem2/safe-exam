# GitHub Repository Presentation Guide

Copy-ready metadata values for configuring the GitHub repository once the owner chooses to publish. **No remote repository settings have been changed.**

---

## 1. Proposed GitHub Repository Metadata

| Field | Copy-Ready Value |
| :--- | :--- |
| **Repository Name** | `safeexam` *(or `safeexam-platform` if `safeexam` is taken)* |
| **Short Description** *(GitHub About box — 148 chars)* | `Full-stack TypeScript examination platform with server-authoritative timers, resilient autosave, RBAC, grading workflows, and append-only audit logs.` |
| **Short Portfolio Tagline** | `Server-authoritative online examination platform built with React, Express, PostgreSQL 16, and Redis 7.` |
| **Suggested Homepage Link** | Leave blank until hosted, or point to your personal portfolio case study URL (for example `https://<your-portfolio-domain>/projects/safeexam`). Do **not** set `http://localhost:5173`. |
| **Visibility Recommendation** | **Public** once you complete [GITHUB_PUBLICATION_CHECKLIST.md](GITHUB_PUBLICATION_CHECKLIST.md) (especially secret/root-file checks and license choice). |

### Suggested GitHub Topics

Paste into **About -> Topics** on GitHub:

```text
typescript react vite express postgresql redis docker full-stack examination-platform assessment-system rbac mfa audit-logging vitest playwright monorepo
```

---

## 2. Social Preview / Open Graph Image Tip

GitHub allows uploading a `1280×640` social preview image under **Settings -> General -> Social preview**. You can create one from [screenshots/06-exam-taking.png](screenshots/06-exam-taking.png) or the opening title frame of [safeexam-portfolio-demo-v2.webm](safeexam-portfolio-demo-v2.webm) for strong visual impact when sharing the repository link on LinkedIn or CVs.

---

## 3. Licensing Decision (Owner Approval Required)

The repository currently has **no `LICENSE` file**. No license has been added and no copyright holder string has been invented.

| Option | Summary | Fit for SafeExam |
| :--- | :--- | :--- |
| **MIT License** *(Recommended)* | Permissive: anyone may use, modify, and distribute with attribution and no warranty. | Best default for an employer-facing personal portfolio project—widely understood, frictionless for reviewers evaluating code, and requires only adding your name/year. |
| **Apache License 2.0** | Permissive with explicit patent grant and NOTICE requirements. | Strong alternative if you anticipate commercial reuse or contributions needing explicit patent language. |
| **GPL-3.0-or-later** | Copyleft: derivative works must remain open source under GPL-3.0. | Choose if you specifically want to prevent proprietary forks. |
| **All Rights Reserved (No OSS License)** | Keep public for viewing only, without granting reuse or modification rights. | Appropriate if you want recruiters to read the code while reserving all reuse rights (note: state that clearly in a short `LICENSE` notice rather than leaving it ambiguous). |

### Action Needed From Owner
1. Choose one option above (MIT recommended for portfolio visibility).
2. Confirm the exact copyright holder name and year (e.g., `Copyright (c) 2026 <Your Full Name>`).
3. Add `LICENSE` at the repository root and update the `License` badge in [../../README.md](../../README.md).
