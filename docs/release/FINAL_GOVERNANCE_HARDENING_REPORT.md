# SafeExam — Final Governance Hardening & Release Closure Report

**Date:** 2026-11-30  
**Scope:** Narrowly scoped release-hardening closure following the `CONDITIONAL GO` verdict in [FINAL_RELEASE_READINESS_AUDIT.md](file:///f:/work/Projects/safe%20exam/docs/release/FINAL_RELEASE_READINESS_AUDIT.md), closing recording policy authorization, durable policy persistence, and operational runbook synchronization gaps without introducing new product features.

---

## 1. Executive Summary

All four governance hardening objectives are implemented and verified:

1. **Two-Layer Recording Policy Authorization:** Supplying arbitrary strings in `PUT /api/v1/recordings/policy` or `PUT /api/v1/admin/settings/retention` can no longer enable live proctoring/recording capture. Activation now requires both an explicit server/deployment environment flag (`ALLOW_PRIVACY_GATE_ACTIVATION=true`, defaulting strictly to `'false'`) and formally formatted institutional DPO/DPIA document identifiers alongside `Role.ADMINISTRATOR` RBAC and immutable audit logging.
2. **PostgreSQL Policy Persistence & Fail-Closed Reads:** Volatile in-memory `policyState` has been replaced by the durable singleton table `recording_privacy_policies` (`SYSTEM_DEFAULT`) introduced in [015_recording_privacy_policy.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/015_recording_privacy_policy.sql). All policy updates run inside serializable row-locked database transactions (`SELECT ... FOR UPDATE`), and all reads fail closed to `DISABLED_PENDING_DPO_APPROVAL` on missing rows, database errors, or `ALLOW_PRIVACY_GATE_ACTIVATION !== 'true'`.
3. **Runbook Synchronization:** [DATABASE_BACKUP_AND_RECOVERY.md](file:///f:/work/Projects/safe%20exam/docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md) now reflects Migrations `001`–`015`, `25` application tables (`26` total public tables including `_migrations`), least-privilege `safe_exam_app` / `safe_exam_dev` roles, and current `--env-file .env.production` Docker Compose commands.
4. **Full Verification & Locked Production Posture:** Full workspace checks passed (`0` lint errors/warnings, `0` typecheck errors, `368/368` backend tests across `27` suites, `117/117` frontend tests across `16` suites, `0` vulnerabilities in `npm audit` and `npm audit --omit=dev`). Both the local database and the isolated production rehearsal environment remain locked with `privacy_gate_approved = false`.

---

## 2. Recording Policy Authorization & Technical vs. Institutional Boundary

### Implemented Safeguards

Inspected and hardened [env.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/env.ts), [media.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.routes.ts), [security.routes.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/security/security.routes.ts), [media.controller.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.controller.ts), and [media.service.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/modules/media/media.service.ts):

- **Route & RBAC Gate:** Policy modification endpoints (`PUT /api/v1/recordings/policy` and `PUT /api/v1/admin/settings/retention`) require authenticated `Role.ADMINISTRATOR` credentials. Non-admin roles (`INSTRUCTOR`, `STUDENT`) are rejected with `403`.
- **Deployment Boundary Flag (`ALLOW_PRIVACY_GATE_ACTIVATION`):** Added `ALLOW_PRIVACY_GATE_ACTIVATION` in [env.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/env.ts) (`z.enum(['true', 'false']).default('false')`). Neither `.env` nor `.env.production` enables this flag. When `process.env.ALLOW_PRIVACY_GATE_ACTIVATION !== 'true'`, any `Role.ADMINISTRATOR` request attempting `privacy_gate_approved: true` is rejected with `403 INSTITUTIONAL_AUTHORIZATION_REQUIRED`, and `getPolicyStatus()` reports `DISABLED_PENDING_DPO_APPROVAL`.
- **Reference Format Validation (`INSTITUTIONAL_REF_PATTERN`):** Replaced the previous trivial non-empty string check with `/^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9][A-Za-z0-9._:/-]{5,199}$/` requiring at least 6 characters containing both letters and digits (e.g., `DPO-2026-ART6-1E`, `DPIA-2026-001`), matching `chk_rec_policy_approval_refs` in PostgreSQL. Arbitrary text strings without formal identifier structure (such as `'arbitrary'` or `'placeholder'`) fail with `422 DPO_RATIFICATION_REQUIRED`.
- **Retention Bounds Guard:** Enforces `1 <= min_retention_days <= system_retention_days <= max_retention_days <= 3650` both in `MediaService.updateRetentionPolicy` (`422 RETENTION_BOUNDS_VIOLATION`) and database check constraint `chk_rec_policy_retention_bounds`.
- **Immutable Audit Trail:** Every policy mutation records an append-only row in `audit_logs` (`target_type = 'EXAM'`, `target_id = 'SYSTEM_RECORDING_POLICY'`, `action = 'UPDATE'`) inside the same transaction, storing `event: 'RECORDING_RETENTION_POLICY_UPDATED'`, `actor_id`, `actor_email`, `deployment_gate_authorized`, `previous`, `current`, `reason`, and `recorded_at`.

### Honest Distinction: Technical Control vs. Institutional Legal Approval

These software safeguards prevent accidental or unilateral activation through the Admin UI or arbitrary API strings, and force explicit infrastructure configuration changes outside the application tier (`ALLOW_PRIVACY_GATE_ACTIVATION=true` plus documented reference identifiers). However, software code alone **cannot legally verify that a university Data Protection Officer (DPO) or Academic Senate actually signed a document**. Genuine institutional authorization still depends on documented human governance sign-off before operations staff enable `ALLOW_PRIVACY_GATE_ACTIVATION=true` and submit ratified DPO/DPIA references.

---

## 3. Durable PostgreSQL Policy Persistence & Fail-Closed Behavior

- **Schema & Seed ([015_recording_privacy_policy.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/015_recording_privacy_policy.sql)):**
  - Created singleton table `recording_privacy_policies` constrained by `chk_rec_policy_singleton (id = 'SYSTEM_DEFAULT')`, `chk_rec_policy_retention_bounds`, and `chk_rec_policy_approval_refs`.
  - Seeded `('SYSTEM_DEFAULT', FALSE, 90, 30, 180, TRUE)` idempotently (`ON CONFLICT (id) DO NOTHING`), ensuring live capture starts disabled on every fresh deployment.
  - Granted `SELECT, INSERT, UPDATE` to `safe_exam_app`, revoked `DELETE, TRUNCATE` from `safe_exam_app` and `PUBLIC`, and revoked all access from `safe_exam_unprivileged`.
- **Transactional Updates & Multi-Replica Consistency:**
  - `MediaService.updateRetentionPolicy` locks `'SYSTEM_DEFAULT'` via `SELECT ... FROM recording_privacy_policies WHERE id = 'SYSTEM_DEFAULT' FOR UPDATE`, updates the singleton row, logs the before/after state into `audit_logs`, and commits atomically (`ROLLBACK` on failure).
  - `MediaController.getPolicyStatus` and all internal policy checks (`createRecordingSession`, `listRecordings`, `getRecordingByAttemptId`, `getRecordingDetail`) now `await this.getPolicyStatus()` against PostgreSQL so separate replicas observe consistent state across restarts.
- **Verified Fail-Closed Semantics:**
  - Any missing `'SYSTEM_DEFAULT'` row or database query error in `getPolicyStatus()` is caught and returns `FAIL_CLOSED_DEFAULT_POLICY` (`privacy_gate_approved: false`, `status_code: 'DISABLED_PENDING_DPO_APPROVAL'`).
  - Even if `privacy_gate_approved = TRUE` exists in the database, `buildPolicyResponse()` returns `privacy_gate_approved: false` unless `ALLOW_PRIVACY_GATE_ACTIVATION === 'true'` **and** both `lawful_basis_reference` and `dpia_reference` match `INSTITUTIONAL_REF_PATTERN`.

---

## 4. Updated Operational Runbook & Schema Tests

- **[DATABASE_BACKUP_AND_RECOVERY.md](file:///f:/work/Projects/safe%20exam/docs/deployment/DATABASE_BACKUP_AND_RECOVERY.md):** Rewritten to match Migrations `001`–`015`, least-privilege `safe_exam_app` permissions across `25` application tables (`26` total public tables including `_migrations`), `recording_privacy_policies` verification queries, and `--env-file .env.production` Docker Compose backup/restore commands.
- **Schema & Reproducibility Suites Updated:** Updated table and migration expectations (`15` migrations `001`–`015`; `26` total public tables / `25` application tables) in [disposable-reproducibility.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/disposable-reproducibility.test.ts), [migration-runner.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/migration-runner.test.ts), and [database-schema.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/database-schema.test.ts).

---

## 5. Verification Results (Post-Hardening)

Executed full monorepo verification suite across all packages and workspaces:

| Check | Command | Observed Result |
| :--- | :--- | :--- |
| **Formatting** | `npm run format:check` | Passed (`All matched files use Prettier code style!`) |
| **Linting** | `npm run lint` | Passed (`@safe-exam/backend` and `@safe-exam/frontend` ESLint exited `0`) |
| **Typechecking** | `npm run typecheck` | Passed (`@safe-exam/shared`, `@safe-exam/backend`, `@safe-exam/frontend` `tsc --noEmit` exited `0`) |
| **Production Build** | `npm run build` | Passed (`@safe-exam/shared`, `@safe-exam/backend`, `@safe-exam/frontend` Vite build — 223 modules) |
| **Backend Tests** | `npm run test --workspace=@safe-exam/backend` | **27 test files passed (27), 368 tests passed (368)** in `158.14s` (includes [media-recording-lifecycle.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/media-recording-lifecycle.test.ts), [disposable-reproducibility.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/disposable-reproducibility.test.ts), [database-schema.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/database-schema.test.ts), [migration-runner.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/migration-runner.test.ts), and real Chromium camera/WASM E2E [e2e-browser-proctoring-camera.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/e2e-browser-proctoring-camera.test.ts)) |
| **Frontend Tests** | `npm run test --workspace=@safe-exam/frontend` | **16 test files passed (16), 117 tests passed (117)** in `17.26s` |
| **Combined Tests** | `npm test` | **43 test files passed (43), 485 tests passed (485)** (`0` failed, `0` skipped) |
| **Dependency Audit** | `npm audit` | `found 0 vulnerabilities` |
| **Prod Dependency Audit** | `npm audit --omit=dev` | `found 0 vulnerabilities` |

### Production Rehearsal State

- Isolated production validation container (`safeexam-prod-validation`) backend rebuilt cleanly with the hardened image and `015_recording_privacy_policy.sql` applied.
- Verified `total_public_tables = 26` and `SYSTEM_DEFAULT` policy row active with `privacy_gate_approved = f`.
- `https://localhost/api/v1/health` returned HTTP `200` (`status: "ok"`, `services.database: "connected"`).

---

## 6. Remaining Institutional Prerequisites

Governance hardening resolves the technical authorization and policy-persistence defects noted in the readiness audit. Before campus-wide rollout or enabling `privacy_gate_approved`, Vistula University must still complete the non-technical and infrastructure prerequisites already identified in [FINAL_RELEASE_READINESS_AUDIT.md](file:///f:/work/Projects/safe%20exam/docs/release/FINAL_RELEASE_READINESS_AUDIT.md):

1. Obtain formal DPO & Legal GDPR Article 6/35 sign-off and Academic Senate policy ratification prior to setting `ALLOW_PRIVACY_GATE_ACTIVATION=true` in production environments.
2. Execute university infrastructure cutover (trusted TLS certificate authority, external Redis/PostgreSQL HA backup monitoring, MFA-verified `Role.ADMINISTRATOR` account provisioning, and Enterprise-Managed Chrome policies if kiosk browser lockdown is required).
3. Complete supervised physical-hardware UAT camera/lighting drills in an isolated staging environment prior to activating camera proctoring for live exams.
