# Contributing to SafeExam

SafeExam is a personal full-stack engineering portfolio project. Issues, bug reports, and focused pull requests are welcome, though maintenance and review remain owner-controlled.

## Reporting Bugs or Suggesting Improvements

- Open an issue describing the expected behavior, actual behavior, reproduction steps, and environment (OS, Node.js version, Docker Compose version).
- Never include real student data, `.env` values, passwords, API tokens, or private keys in issues or pull requests.

## Local Development Workflow

1. Follow the setup instructions in [README.md](README.md#local-installation--synthetic-demo-setup):
   ```bash
   npm install
   npm run build
   npm run docker:up
   npm run migrate
   npm run seed:demo -- --generate-password
   ```
   On Windows hosts where port `5432` conflicts with Hyper-V/WinNAT reservations, set `POSTGRES_PORT=15432` and update `DATABASE_URL` and `MIGRATION_DATABASE_URL` inside `.env`.
2. Keep changes focused and preserve existing module boundaries (`packages/shared`, `apps/backend/src/modules/*`, `apps/frontend/src/*`).
3. Keep default camera and recording proctoring disabled (`privacy_gate_approved = false`) unless working explicitly on an authorized diagnostic branch.

## Required Checks Before Opening a Pull Request

Run from the repository root:

```bash
npm run format:check
npm run lint
npm run typecheck
npm run build
npm test
```

Ensure new or changed behavior includes focused Vitest coverage (`@safe-exam/backend` or `@safe-exam/frontend`).

## Licensing Note (Owner Decision Pending)

A repository license has not yet been selected. Until the owner adds a `LICENSE` file, standard copyright applies by default to code in this repository. See [docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md](docs/portfolio/GITHUB_REPOSITORY_PRESENTATION.md) for license options under consideration.
