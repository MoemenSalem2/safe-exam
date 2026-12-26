# SafeExam master completion roadmap

## Executive summary and objectives

SafeExam is a personal web application for authoring, delivering, grading and publishing examinations. The repository contains substantial implementations of the core workflow. Finish by collecting current evidence, correcting demonstrated functional defects and packaging a repeatable local demonstration. University participation and public hosting are outside the completion boundary.

This plan is a functional source review. No current test suite, browser run, restore or security assessment was performed. It does not certify security or privacy enforcement. See the [inventory](SAFEEXAM_CURRENT_IMPLEMENTATION_INVENTORY.md), [work register](SAFEEXAM_REMAINING_WORK_REGISTER.md) and [release definition](SAFEEXAM_FINAL_RELEASE_DEFINITION.md).

## Architecture and stack

The root `package.json` defines npm workspaces for `apps/*` and `packages/*`. The frontend uses React 18, TypeScript, Vite and React Router. The backend uses Node.js, Express, TypeScript and Zod. Shared schemas live in `packages/shared/src/schemas`. The backend declares PostgreSQL access through `pg`; SQL migration files run from `apps/backend/migrations`, with `src/config/migrator.ts` named by the migration script. Redis is declared through ioredis. Compose and NGINX files live under `infrastructure`.

## Application and examination lifecycle

Instructors use the exam editor, question editor and assignment pages. Exam operations include publication and closure. Students have listing, instructions, attempt, completion and results pages. The attempt module exposes start, retrieval, answer saves and submission. The grading module includes objective grading, manual drafts, finalization and publication. Administrative pages cover dashboards and users. These are source observations pending current execution.

## Integrity, privacy and authentication scope

The repository includes authentication, MFA, telemetry, risk, media and proctoring modules. Technical incident operations appear in the attempt service. The project context specifies a disabled recording gate for personal demonstrations and no automatic camera or microphone requests. Authentication, security controls and privacy enforcement were not independently assessed in this review. Their correctness cannot be inferred from module presence.

## Database and operations

Migration files 001 through 015 are present. Their presence does not establish the applied state of any database. Development, production-like and UAT Compose definitions are available under `infrastructure/docker`. Backup tooling is under `infrastructure/backup`; recovery documentation is under `docs/deployment`. Preserve existing databases, volumes and the working tree. A fresh disposable recovery rehearsal remains necessary for a current functional recovery claim.

## Milestones and current state

Historical reports describe core application work, telemetry, administration, visual refinement, technical incidents, privacy governance and local staging. The personal QA report records 487 automated tests and 42 live checks plus 56 viewport-route checks. The supplied context cites 485 tests. These are different historical baselines. The repository has extensive existing uncommitted changes, which this plan assumes belong to the developer. No changes to application code are proposed without a reproduced defect.

## Prioritized completion phases

### 1. Establish the functional baseline — mandatory, medium

Objective and scope — establish which current builds and workflows are reproducible before changing code. Start with root and workspace scripts, existing QA reports and the working-tree status. Dependencies are the installed Node/npm toolchain and a preserved workspace.

Tasks — record the current revision and uncommitted state, run applicable functional quality checks, capture results and investigate failures individually. Inspect test setup before execution to avoid modifying existing data. Automated evidence should include typecheck, build, formatting, lint and applicable functional tests. Manual verification consists of reviewing the recorded results and environment assumptions.

Deliverables and completion — a dated baseline with commands, counts and unresolved failures. Do not treat historical counts as current results.

### 2. Validate the examination lifecycle — mandatory, high

Objective and scope — establish that authoring, delivery, grading and publication agree across the actual browser and database. Work in `apps/backend/src/modules/{exam,attempt,grading}`, corresponding frontend pages and shared schemas. Depends on phase 1 and an isolated local environment with synthetic accounts.

Tasks — create a fixture containing all four question types, assign and publish it, complete it as a student, grade written answers and publish results. Compare expected scores and displayed results. Exercise refresh, temporary disconnection, repeated saves, deadline and submission boundaries. Add focused regression tests for reproduced defects. Manually record browser observations and failed requests without collecting personal data.

Deliverables and completion — scenario results, fixture expectations, defect retests and no open blocking functional failures.

### 3. Check usability and local recovery — mandatory, medium

Objective and scope — confirm that the frozen interface remains usable and local operations are repeatable. Affected areas include frontend pages and styles, Compose definitions, backup tooling and deployment documentation. Depends on a working baseline and isolated resources.

Tasks — manually traverse representative role workflows at desktop, tablet and mobile widths using keyboard navigation. Fix only demonstrated usability defects and add focused UI tests where appropriate. Rehearse local startup and a restore into a fresh disposable database, comparing schema and synthetic fixture data. Preserve existing volumes and environments.

Deliverables and completion — viewport and accessibility observations, startup and restore records, and passing targeted regression checks for any fixes.

### 4. Assemble the personal release — mandatory, low

Objective and scope — make the result demonstrable and maintainable. Update README, personal QA and deployment instructions using evidence from phases 1–3. Prepare synthetic demonstration data and a short instructor-to-student walkthrough.

Tasks — reconcile historical claims, document limitations and keep institutional requirements clearly optional. Recheck documented commands in the isolated setup. Review release criteria and record unresolved items.

Deliverables and completion — a coherent local release guide, dated evidence and demonstration script. Security and privacy enforcement remain unverified by this review, so no clearance claim follows from completing these functional phases.

## Dependencies and risks

Functional validation depends on a working local toolchain and isolated resources. Existing uncommitted changes make destructive cleanup inappropriate. Historical browser checks may cover only some workflows. Physical camera behavior is unverified and is outside the default demonstration. Database recovery evidence must distinguish a local rehearsal from a remote backup service.

## Release criteria

Use the [final release definition](SAFEEXAM_FINAL_RELEASE_DEFINITION.md). Require a current functional baseline, complete synthetic examination lifecycle, reliable answer recovery and submission, usable representative layouts, a disposable restore and reproducible local instructions. Track unverified areas explicitly.

## Optional future work

Personal VPS hosting, a domain, trusted TLS, remote storage, external monitoring, additional browsers and physical camera evaluation can be considered separately. No university approval or infrastructure is required for the personal local release.
