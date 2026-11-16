# Phase 3.1.3 — Database Privilege & Erasure-Semantics Final Corrections Report

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.1.3 Database Privilege & Erasure-Semantics Final Corrections  
**Date:** November 16, 2026  
**Status:** **`PASS` — Database Security Baseline Fully Hardened, Verified & Audited**

---

## 1. Executive Summary

Phase 3.1.3 resolved five narrowly scoped database security, privilege boundary, and erasure-semantic issues identified in the final review of the Phase 3.1 baseline. All corrections were implemented via forward-only migration [009_role_assignment_and_account_security.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/009_role_assignment_and_account_security.sql) and validated with automated regression test suites.

### Core Resolutions & Findings:
1. **Runtime Privilege Boundary Hardened:** Direct `INSERT`, `UPDATE`, and `DELETE` on `user_roles` were revoked from `safe_exam_app`. Role assignment for student self-registration was encapsulated in a dedicated `SECURITY DEFINER` function (`assign_student_role`), physically preventing the runtime application identity from granting itself or arbitrary accounts `INSTRUCTOR` or `ADMINISTRATOR`.
2. **Privileged Role Provisioning Segregated:** A separate administrative function (`assign_privileged_role`) was created, restricted strictly to the schema owner / migration principal (`safe_exam_dev`), with execution categorically revoked from `safe_exam_app`.
3. **Independent Audit-Trigger Verification:** A dedicated temporary non-superuser role (`safe_exam_trigger_tester`) with explicit `UPDATE`, `DELETE`, and `TRUNCATE` grants was created. Tests proved that even when table grants permit writes, the database immutability triggers fire and abort transactions with SQLSTATE `22000` (`data_exception`). Meanwhile, `safe_exam_app` continues to receive SQLSTATE `42501` (`insufficient_privilege`).
4. **Account-Erasure Semantics & Credential Nullability Corrected:** Replaced the informal `password_hash = 'REDACTED'` concept with schema-level nullability (`ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL`) and a strict check constraint (`CHECK (is_active = FALSE OR password_hash IS NOT NULL)`). The technical architecture now strictly distinguishes account deactivation, session revocation, direct identifier removal, historical reference pseudonymization, and statutory archive retention.
5. **Accurate Concurrency Terminology:** Corrected previous report text to accurately describe PostgreSQL unique index conflict detection and transaction wait-queuing (`XactLockTableWait`) rather than mischaracterizing it as a row-level lock.
6. **Full Quality Gates Passed:** Format checking, linting (0 errors, 0 warnings), type checking, production build, idempotent migrations, live HTTP health checking, and **52 automated tests across 10 test suites** passed with exit code 0.

---

## 2. Complete Runtime Database Privilege Matrix

The following matrix documents the actual PostgreSQL 16 privileges for the runtime application role (`safe_exam_app`), extracted directly from `information_schema.role_table_grants` and `information_schema.role_routine_grants`:

```sql
SELECT table_name, privilege_type 
FROM information_schema.role_table_grants 
WHERE grantee = 'safe_exam_app' 
ORDER BY table_name, privilege_type;
```

### Table Privileges

| Table Name | Classification | `safe_exam_app` Grants | Revoked / Prohibited | Rationale |
| :--- | :--- | :--- | :--- | :--- |
| `roles` | Domain (Static RBAC) | `SELECT` | `INSERT, UPDATE, DELETE`, DDL | Read-only reference table. |
| `user_roles` | Domain (Role Junction) | **`SELECT` ONLY** | **`INSERT, UPDATE, DELETE`** | **Prevents runtime privilege escalation to `INSTRUCTOR` or `ADMINISTRATOR`.** |
| `users` | Domain (User Identity) | `SELECT, INSERT, UPDATE` | **`DELETE`** | Users can register, log in, and update profile/deactivate. Hard-deletes prohibited. |
| `refresh_tokens` | Domain (Auth Sessions) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Required for token family rotation, logout invalidation, and sweeper purges. |
| `exams` | Domain (Assessment Config) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Operational exam management. |
| `exam_assignments` | Domain (Eligibility) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Operational exam enrollment. |
| `questions` | Domain (Exam Content) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Operational question management. |
| `answer_options` | Domain (Exam Content) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Operational question option management. |
| `exam_attempts` | Domain (Execution) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Operational attempt lifecycle management. |
| `attempt_answers` | Domain (Execution) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Autosaved student responses. |
| `attempt_events` | Domain (Telemetry) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Client telemetry event streams. |
| `risk_assessments` | Domain (Risk Engine) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Risk scoring pipeline. |
| `risk_assessment_factors` | Domain (Risk Engine) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Risk scoring pipeline breakdown. |
| `exam_recordings` | Domain (Media Ingestion) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Media recording lifecycle. |
| `recording_chunks` | Domain (Media Ingestion) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Chunk staging and assembly. |
| `recording_access_grants` | Domain (Media Auth) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Temporary media capability grants. |
| `video_playback_audits` | **Protected Audit** | **`SELECT, INSERT` ONLY** | **`UPDATE, DELETE, TRUNCATE`** | Immutable append-only audit trail. |
| `recording_cleanup_audits` | **Protected Audit** | **`SELECT, INSERT` ONLY** | **`UPDATE, DELETE, TRUNCATE`** | Immutable append-only cleanup audit trail. |
| `audit_logs` | **Protected Audit** | **`SELECT, INSERT` ONLY** | **`UPDATE, DELETE, TRUNCATE`** | Immutable system-wide audit trail. |
| `authorization_outbox` | Supporting Outbox | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Redis cache invalidation queue. |
| `_migrations` | Framework Tracking | **`NONE` (Access Denied)** | `ALL` | Isolated from application runtime. |

### Routine Privileges (`information_schema.role_routine_grants`)

| Routine Name | Security Context | `safe_exam_app` Grant | `safe_exam_dev` Grant | Operational Purpose |
| :--- | :--- | :--- | :--- | :--- |
| `assign_student_role(UUID)` | `SECURITY DEFINER` | **`EXECUTE`** | `EXECUTE` | Assigns strictly the `STUDENT` role during public registration. |
| `assign_privileged_role(UUID, VARCHAR)` | `SECURITY DEFINER` | **`NONE` (Denied `42501`)** | `EXECUTE` | Dedicated administrative pathway for instructor/admin provisioning. |

---

## 3. Role-Assignment Restriction Design and Test Results

### 3.1 Vulnerability Analysis of Earlier State
In Phase 3.1.1, `safe_exam_app` possessed `INSERT, UPDATE, DELETE` privileges on `user_roles`. Under that grant, any application flaw (or SQL injection) could permit an attacker to execute:

```sql
INSERT INTO user_roles (user_id, role_id) 
VALUES ($attacker_id, (SELECT id FROM roles WHERE name = 'ADMINISTRATOR'));
```

### 3.2 Implemented Technical Boundary
1. **Revocation:** Direct DML modification on `user_roles` was revoked from `safe_exam_app`. `safe_exam_app` retains strictly `SELECT` to evaluate user permissions during session validation.
2. **Controlled Student Registration Procedure:** A narrow `SECURITY DEFINER` function was implemented:
   ```sql
   CREATE OR REPLACE FUNCTION assign_student_role(p_user_id UUID)
   RETURNS VOID AS $$
   DECLARE
       v_student_role_id INTEGER;
       v_user_exists BOOLEAN;
   BEGIN
       SELECT EXISTS(SELECT 1 FROM users WHERE id = p_user_id) INTO v_user_exists;
       IF NOT v_user_exists THEN
           RAISE EXCEPTION 'Target user % does not exist', p_user_id USING ERRCODE = '22000';
       END IF;

       SELECT id INTO v_student_role_id FROM roles WHERE name = 'STUDENT';
       IF v_student_role_id IS NULL THEN
           RAISE EXCEPTION 'STUDENT role definition missing' USING ERRCODE = '22000';
       END IF;

       INSERT INTO user_roles (user_id, role_id)
       VALUES (p_user_id, v_student_role_id)
       ON CONFLICT (user_id, role_id) DO NOTHING;
   END;
   $$ LANGUAGE plpgsql SECURITY DEFINER;
   ```
   This procedure takes only `p_user_id`. It has no parameter for role name or ID; it hardcodes the lookup for `'STUDENT'`. `safe_exam_app` is granted `EXECUTE` on this function.
3. **Privileged Provisioning Procedure:** A separate procedure `assign_privileged_role(p_user_id UUID, p_role_name VARCHAR)` is defined for administrative workflows. `safe_exam_app` is categorically denied execution (`REVOKE ALL FROM safe_exam_app`).

### 3.3 Test Verification Results ([role-assignment-security.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/role-assignment-security.test.ts))

| # | Test Assertion | Executing Principal | Expected Outcome | Actual Result | Status |
| :---: | :--- | :--- | :--- | :--- | :---: |
| 1 | Direct `INSERT` on `user_roles` | `safe_exam_app` | Rejected with `42501` | SQLSTATE `42501` (permission denied) | **PASS** |
| 2 | Direct `UPDATE` on `user_roles` | `safe_exam_app` | Rejected with `42501` | SQLSTATE `42501` (permission denied) | **PASS** |
| 3 | Direct `DELETE` on `user_roles` | `safe_exam_app` | Rejected with `42501` | SQLSTATE `42501` (permission denied) | **PASS** |
| 4 | Call `assign_student_role(userId)` | `safe_exam_app` | Success (STUDENT assigned) | `role_id = 1 (STUDENT)` created; idempotent | **PASS** |
| 5 | Call `assign_privileged_role(userId, 'ADMIN')` | `safe_exam_app` | Rejected with `42501` | SQLSTATE `42501` (permission denied) | **PASS** |
| 6 | Call `assign_privileged_role(userId, 'INSTRUCTOR')` | `safe_exam_dev` (Owner) | Success (INSTRUCTOR assigned) | `role_id = 2 (INSTRUCTOR)` created | **PASS** |
| 7 | Direct `DELETE` on `users` | `safe_exam_app` | Rejected with `42501` | SQLSTATE `42501` (permission denied) | **PASS** |

---

## 4. Independent Audit-Trigger Verification

### 4.1 Problem Identified in Review
In Phase 3.1.2, `safe_exam_app` mutation attempts failed with SQLSTATE `42501` at the table-grant level. While correct, this shadowed trigger execution, leaving unproven whether the immutability triggers would independently stop unauthorized writes if a table grant were ever accidentally granted.

### 4.2 Independent Verification Architecture
In [apps/backend/tests/audit-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/audit-integrity.test.ts) (Test Case 9), the test suite dynamically provisions a temporary non-superuser role:
- Role name: `safe_exam_trigger_tester` (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`).
- Table ownership: Tables are owned by `safe_exam_dev` (NOT the tester role).
- Explicit Grants: `GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON video_playback_audits, recording_cleanup_audits, audit_logs TO safe_exam_trigger_tester;`.

### 4.3 Empirical Results
With table-level grants explicitly permitting `UPDATE`, `DELETE`, and `TRUNCATE`:

| Operation | Table | Expected Mechanism | Actual Result | Verification |
| :--- | :--- | :--- | :--- | :---: |
| `UPDATE` | `video_playback_audits` | Row-level trigger `trg_protect_video_playback_audits` | Exception SQLSTATE `22000` | **PASS** |
| `DELETE` | `video_playback_audits` | Row-level trigger `trg_protect_video_playback_audits` | Exception SQLSTATE `22000` | **PASS** |
| `TRUNCATE` | `video_playback_audits` | Statement-level trigger `trg_protect_truncate_video_audits` | Exception SQLSTATE `22000` | **PASS** |
| `UPDATE` | `video_playback_audits` (via `safe_exam_app`) | Table-grant permission check | Permission Denied SQLSTATE `42501` | **PASS** |

After test execution, `safe_exam_trigger_tester` was revoked and dropped cleanly. This conclusively proves the two-tier defense model:
- **Tier 1 (Grants):** Normal runtime identity receives `42501` before table mutation begins.
- **Tier 2 (Triggers):** Even if table privileges exist, database engine triggers throw `22000` and abort the transaction.

---

## 5. Account-Erasure Schema Review and Limitations

### 5.1 Personal Data Fields in `users`
Direct inspection of `users` schema identifies the following personal, authentication, and security fields:
- `email`: Direct identifier (`VARCHAR(255) UNIQUE`).
- `password_hash`: Authentication credential (`VARCHAR(255)`).
- `first_name`, `last_name`: Direct personal identifiers (`VARCHAR(100)`).
- `mfa_secret`: Cryptographic secondary factor secret (`VARCHAR(128)`).
- `refresh_tokens` (child table): Active session credentials and device hashes.

### 5.2 Technical Correction: Replacing Literal `'REDACTED'`
Previously, informal architectural notes suggested setting `password_hash = 'REDACTED'` upon erasure. This was technically deficient:
- A literal string `'REDACTED'` is syntactically a non-null password hash that could theoretically collide with malformed verification routines.
- It conflated password invalidation with account deactivation.

### 5.3 Implemented Schema-Compatible Deactivation Strategy
Migration 009 applied two changes:
1. `ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;`
2. `ALTER TABLE users ADD CONSTRAINT chk_users_active_password CHECK (is_active = FALSE OR password_hash IS NOT NULL);`

This provides mathematical database enforcement:
- **Active Accounts (`is_active = TRUE`):** Must have a non-null `password_hash`. Any attempt to insert or update an active user with a null password hash immediately fails with SQLSTATE `23514` (`check_violation`).
- **Deactivated / Erased Accounts (`is_active = FALSE`):** Allowed to have `password_hash = NULL`, completely clearing credentials from disk.

### 5.4 Distinction of Lifecycle States

```mermaid
stateDiagram-v2
    [*] --> Active: Registration (STUDENT assigned, password_hash set)
    Active --> Deactivated: Account Deactivation (is_active = false, sessions revoked)
    Deactivated --> Pseudonymized: Erasure Request (names = 'Deleted User', email = pseudonym, password_hash = NULL)
    Pseudonymized --> ArchivedEvidence: Statutory Audit Hold (UUID, attempts, audit logs preserved)
    ArchivedEvidence --> Purged: Institutional DPO Ratification (Final retention expiration)
```

1. **Account Deactivation:** `is_active` set to `FALSE`. Prevents further login.
2. **Session Invalidation:** All rows for `user_id` deleted from `refresh_tokens`.
3. **Direct Identifier Removal:** `first_name` set to `'Deleted'`, `last_name` set to `'User'`, `email` set to `'erased_' || id || '@deleted.local'` (preserving `UNIQUE` constraint).
4. **Credential Nullification:** `password_hash` set to `NULL`, `mfa_secret` set to `NULL`, `mfa_enabled` set to `FALSE`.
5. **Pseudonymization of Historical References:** The internal surrogate primary key (`id UUID`) remains in `exam_attempts`, `exam_recordings`, and `audit_logs` to maintain historical accountability and institutional accreditation integrity.
6. **Statutory Retention Boundary:** Retaining the surrogate UUID and academic attempt records constitutes **pseudonymization**, NOT absolute irreversible anonymization. True permanent deletion or record destruction remains subject to formal university DPO assessment and applicable national examination archive regulations.

### 5.5 Future Authentication Query Contract (Phase 3.2)
In Phase 3.2, all authentication lookup queries must strictly enforce:
```sql
SELECT id, password_hash, is_active 
FROM users 
WHERE email = $1 
  AND is_active = TRUE 
  AND password_hash IS NOT NULL;
```
Verified via test case 8 in `role-assignment-security.test.ts`: querying a deactivated user (`is_active = FALSE, password_hash = NULL`) returns 0 rows.

---

## 6. Corrected Concurrency Terminology

### Clarification on Partial Unique Index Serialization
Previous report summaries described index concurrency conflicts using the phrase "row-lock level". This was technically inaccurate:
- In PostgreSQL, row-level locks (`tuple_lock` or row share/exclusive locks) are acquired explicitly via `SELECT ... FOR UPDATE / FOR SHARE` or during in-place tuple updates.
- During concurrent `INSERT` operations on a unique index, PostgreSQL does not take a tuple row lock on a non-existent row. Instead, the B-Tree index insertion routine (`nbtree`) discovers an existing index key pointing to an uncommitted transaction XID.
- The competing backend calls `XactLockTableWait(xwait)`, placing itself into a transaction-lock wait queue waiting for the conflicting transaction XID to conclude.
- If the first transaction commits, the second backend detects the committed conflict and raises SQLSTATE `23505` (`unique_violation`).
- If the first transaction aborts, the second backend unblocks, treats the key as available, inserts its entry, and proceeds to commit.

All Phase 3.1 reports ([PHASE_3_1_1_DATABASE_CLOSEOUT_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-3/PHASE_3_1_1_DATABASE_CLOSEOUT_REPORT.md) and [PHASE_3_1_2_FINAL_DATABASE_BASELINE_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-3/PHASE_3_1_2_FINAL_DATABASE_BASELINE_REPORT.md)) have been updated with this precise terminology.

---

## 7. Full Regression Results

All verification quality gates were executed against the updated database schema:

| Quality Gate | Command | Exit Code | Verified Outcome |
| :--- | :--- | :---: | :--- |
| **Code Formatting** | `npm run format:check` | **`0`** | 100% Prettier compliant across all workspaces. |
| **Code Linting** | `npm run lint` | **`0`** | 0 errors, 0 warnings across backend and frontend. |
| **Type Checking** | `npm run typecheck` | **`0`** | Clean TypeScript compilation across shared, backend, frontend. |
| **Automated Tests** | `npm test` | **`0`** | **52 passed (52 total)** across 10 test files. |
| **Production Build** | `npm run build` | **`0`** | Clean compilation of shared, backend, frontend. |
| **Migration Runner** | `npm run migrate` | **`0`** | All 9 migrations applied, 0 pending (idempotent). |
| **Live Health Check** | `GET /api/v1/health` | **`0`** | HTTP 200 OK (`role: safe_exam_app`, latency: 61ms). |

### Complete Test Suite Summary (52 Tests Passed)

```text
 ✓ tests/role-assignment-security.test.ts  (8 tests)  688ms
 ✓ tests/database-schema.test.ts          (11 tests) 621ms
 ✓ tests/recording-integrity.test.ts       (5 tests)  751ms
 ✓ tests/risk-integrity.test.ts            (3 tests)  773ms
 ✓ tests/exam-integrity.test.ts            (8 tests)  925ms
 ✓ tests/audit-integrity.test.ts           (9 tests)  1171ms
 ✓ tests/migration-runner.test.ts          (3 tests)  90ms
 ✓ tests/db-pool.test.ts                   (1 test)   61ms
 ✓ tests/disposable-reproducibility.test.ts(1 test)   2042ms
 ✓ tests/health.test.ts                    (3 tests)  88ms

 Test Files  10 passed (10)
      Tests  52 passed (52)
   Duration  3.80s
```

---

## 8. Modified Files and Migrations

| File | Change Type | Description |
| :--- | :---: | :--- |
| [apps/backend/migrations/009_role_assignment_and_account_security.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/009_role_assignment_and_account_security.sql) | **Created** | Forward-only migration: revokes DML on `user_roles`/`users` from `safe_exam_app`, adds `assign_student_role` and `assign_privileged_role`, drops NOT NULL on `password_hash`, adds `chk_users_active_password`. |
| [apps/backend/tests/role-assignment-security.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/role-assignment-security.test.ts) | **Created** | Comprehensive test suite (8 tests) verifying role assignment restrictions, student procedure, privileged procedure, and deactivation contract. |
| [apps/backend/tests/audit-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/audit-integrity.test.ts) | Modified | Added Test Case 9: Independent non-superuser trigger immutability verification with explicit table grants. |
| [apps/backend/tests/database-schema.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/database-schema.test.ts) | Modified | Added assertions for `user_roles` grants (`SELECT`), `users` grants (`INSERT, SELECT, UPDATE`), routine grants, and `password_hash` nullability constraints. |
| [apps/backend/tests/disposable-reproducibility.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/disposable-reproducibility.test.ts) | Modified | Updated to execute and verify all 9 migrations on blank disposable database. |
| [apps/backend/tests/migration-runner.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/migration-runner.test.ts) | Modified | Updated to expect 9 ordered migrations in `_migrations`. |
| [apps/backend/tests/exam-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/exam-integrity.test.ts) | Modified | Updated test data cleanup helper to use `migrationPool`. |
| [apps/backend/tests/recording-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/recording-integrity.test.ts) | Modified | Updated test data cleanup helper to use `migrationPool`. |
| [apps/backend/tests/risk-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/risk-integrity.test.ts) | Modified | Updated test data cleanup helper to use `migrationPool`. |
| [docs/phase-3/PHASE_3_1_1_DATABASE_CLOSEOUT_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-3/PHASE_3_1_1_DATABASE_CLOSEOUT_REPORT.md) | Modified | Corrected concurrency diagram terminology to transaction XID wait. |
| [docs/phase-3/PHASE_3_1_2_FINAL_DATABASE_BASELINE_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-3/PHASE_3_1_2_FINAL_DATABASE_BASELINE_REPORT.md) | Modified | Corrected index serialization mechanics description to transaction lock wait (`XactLockTableWait`). |

---

## 9. Remaining Institutional Decisions

1. **DPO & Legal Counsel Ratification:** Definitive recording retention schedules (e.g. 90-day purge default) and GDPR Article 17 erasure policies remain illustrative engineering defaults pending formal university Data Protection Officer (DPO) and institutional legal review.
2. **Superuser DBA Boundary:** In PostgreSQL, superusers inherently retain the administrative capability to disable triggers or alter schemas. Physical defense against malicious superuser action requires external WORM logging and immutable remote database replicas.
3. **Phase 3.2 Authorization Boundary:** In accordance with project boundaries, no authentication routes (`POST /api/v1/auth/login`, `POST /api/v1/auth/register`), password hashing (Argon2id), JWT services, or application RBAC middleware were implemented in this phase.

---

## 10. Final Recommendation: PASS or NOT READY

### Decision: **`PASS`**

**Justification:**
- Runtime role assignment capabilities are completely restricted: direct DML on `user_roles` is revoked from `safe_exam_app`, and student registration is constrained to `assign_student_role`.
- Audit immutability triggers were independently proven to abort unauthorized operations with SQLSTATE `22000` even when table grants explicitly permit them.
- Account erasure and deactivation semantics are technically sound with credential nullability and active-status check constraints.
- Concurrency terminology has been corrected to transaction lock wait (`XactLockTableWait`).
- Complete test suite (52 tests across 10 files) and all quality gates passed cleanly with code 0.

The Phase 3.1 database implementation and hardening is complete, fully verified, and ready for baseline commit upon user authorization.
