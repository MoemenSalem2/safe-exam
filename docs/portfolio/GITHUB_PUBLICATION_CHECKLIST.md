# GitHub Publication Checklist (Owner-Controlled Walkthrough)

Step-by-step manual workflow for publishing **SafeExam `v0.1.0-portfolio`**. **No commits, tags, remote changes, pushes, or releases have been executed automatically.**

---

## Step 1 — Review the Final File Manifest

- [ ] Open [GITHUB_RELEASE_FILE_MANIFEST.md](GITHUB_RELEASE_FILE_MANIFEST.md) and confirm what goes into the public repository vs. stays local.
- [ ] Inspect untracked root file `testaccount.txt` (`171` bytes) privately — do **not** stage or push it (remove or add to `.gitignore`).
- [ ] Remove zero-byte stray root file `=` locally if unintended.
- [ ] Confirm `.env`, `.env.production`, `.env.uat.staging`, `dist/`, `node_modules/`, and `apps/backend/storage/` remain ignored (`git status --short`).
- [ ] Decide whether to keep `safeexam-portfolio-demo-v2.webm` (`27.27 MB`) in Git, move it to a GitHub Release asset / Git LFS, or transcode to MP4 when full `ffmpeg` is available; keep earlier `safeexam-portfolio-demo.webm` (`21.09 MB`) local-only.
- [ ] Decide whether to include optional `extensions/safeexam-companion/`, `scripts/`, `docs/uat/`, and `anti-slop/`.

## Step 2 — Approve the License & Contact Details

- [ ] Record your selections in [FINAL_OWNER_DECISIONS.md](FINAL_OWNER_DECISIONS.md).
- [ ] Create root `LICENSE` with your chosen license (**MIT** recommended for employer review) and exact copyright name/year.
- [ ] Update the `License` badge in [../../README.md](../../README.md) from `Pending Owner Decision` to your selected license.
- [ ] Replace `[OWNER DECISION REQUIRED]` in [../../CODE_OF_CONDUCT.md](../../CODE_OF_CONDUCT.md) with your chosen reporting contact.

## Step 3 — Approve Repository Metadata

- [ ] Review repository name, short description (`148` chars), topics, tagline, and optional homepage link in [GITHUB_REPOSITORY_PRESENTATION.md](GITHUB_REPOSITORY_PRESENTATION.md).
- [ ] Optionally prepare a `1280×640` **Social preview** image from `docs/portfolio/screenshots/06-exam-taking.png` or the video title card.

## Step 4 — Review the README & Portfolio Assets

- [ ] Preview [../../README.md](../../README.md) and confirm the opening section communicates purpose, key engineering highlights, stack, demo link, and quickstart cleanly.
- [ ] Spot-check the 8 curated README screenshots (and all 12 in [SCREENSHOT_INDEX.md](SCREENSHOT_INDEX.md)) for zero passwords, tokens, or personal data.
- [ ] Spot-check playback of [safeexam-portfolio-demo-v2.webm](safeexam-portfolio-demo-v2.webm) (`3m 45s`, `1280×720` VP9 WebM).
- [ ] Review [GITHUB_RELEASE_DRAFT.md](GITHUB_RELEASE_DRAFT.md) (`v0.1.0-portfolio`) and approve the wording.

## Step 5 — Create the GitHub Repository Manually

- [ ] Create a new empty repository on GitHub (e.g., `safeexam`) **without** initializing a second README, `.gitignore`, or license on GitHub.
- [ ] Paste the approved **Description**, **Topics**, and optional **Homepage** into GitHub **About**.
- [ ] Confirm visibility (**Public** only after Steps 1–4 pass).

## Step 6 — Publish the Approved Files

```powershell
# 1. Inspect current working tree before staging anything
git status

# 2. Stage only approved files (avoid blind `git add -A` until testaccount.txt and = are handled)
# git add README.md LICENSE CONTRIBUTING.md CODE_OF_CONDUCT.md CHANGELOG.md DESIGN.md
# git add package.json package-lock.json tsconfig.base.json .eslintrc.cjs .prettierrc .prettierignore .gitignore
# git add .env.example .env.production.example .env.uat.staging.example .env.offsite-backup.example
# git add packages/ apps/ infrastructure/ docs/README.md docs/portfolio/*.md docs/portfolio/screenshots/ ...

# 3. Commit approved snapshot
# git commit -m "Prepare SafeExam v0.1.0-portfolio release"

# 4. Configure remote & push
# git remote add origin https://github.com/<your-username>/safeexam.git
# git push -u origin main
```

## Step 7 — Review the Resulting GitHub Page

- [ ] Open the repository in an incognito/logged-out browser tab.
- [ ] Verify badges, both Mermaid diagrams (Architecture + Examination Lifecycle), all 8 embedded screenshots, and links to `docs/README.md`, `SCREENSHOT_INDEX.md`, `PORTFOLIO_CASE_STUDY.md`, `PORTFOLIO_DEMO_GUIDE.md`, and `CONTRIBUTING.md`.
- [ ] Confirm zero secrets, stray root files, or broken relative paths appear on GitHub.
- [ ] Share the repository URL alongside your chosen copy from [PROJECT_DESCRIPTION.md](PROJECT_DESCRIPTION.md).

## Step 8 — Create the Release After Approval

```powershell
# Create and push the annotated tag only after reviewing the pushed repo
# git tag -a v0.1.0-portfolio -m "SafeExam v0.1.0-portfolio — Personal Portfolio Release"
# git push origin v0.1.0-portfolio
```

- [ ] In GitHub -> **Releases -> Draft a new release**, select tag `v0.1.0-portfolio`.
- [ ] Title: `SafeExam v0.1.0-portfolio — Personal Portfolio Release`.
- [ ] Paste approved notes from [GITHUB_RELEASE_DRAFT.md](GITHUB_RELEASE_DRAFT.md).
- [ ] Attach `safeexam-portfolio-demo-v2.webm` (or a transcoded `.mp4`) as a release asset if you chose not to commit video binaries directly to Git.
- [ ] Click **Publish release** only when satisfied.
