# Phase 3.1.1 Implementation Report: Database Security, Concurrency & Migration Consistency Closeout

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.1.1 — Database Security, Concurrency & Migration Consistency Closeout  
**Date:** 2026-11-16  
**Status:** COMPLETE & VERIFIED (PASS)  
**Baseline Commits:** `phase-2-architecture-frozen` (`0258dd5`), `phase-3.0-foundation-complete` (`da30db2`)  
**Target Environment:** PostgreSQL 16.13 (Debian 16.13-1.pgdg13+1), Node.js v24.17.0, TypeScript 5.4.5, Vitest 1.6.1  

---

## 1. Executive Summary

Phase 3.1.1 has executed a comprehensive technical closeout of the Phase 3.1 database implementation, resolving all security, concurrency, and migration consistency concerns identified during audit:

1. **Audit-Table Security Hardening & Least-Privilege Model:**
   The fragile `DO INSTEAD NOTHING` rules and `pg_trigger_depth() = 0` condition have been completely removed. In their place, a formal least-privilege PostgreSQL access control model was established via forward-only migration `008_audit_security_and_role_privileges.sql`. The normal runtime application role (`safe_exam_app`) is granted strictly `SELECT` and `INSERT` on protected audit tables (`video_playback_audits`, `recording_cleanup_audits`, `audit_logs`), with `UPDATE`, `DELETE`, and `TRUNCATE` categorically revoked. Prohibited write operations now fail with explicit PostgreSQL permission denials (`42501`). Furthermore, defense-in-depth database engine triggers (`prevent_audit_log_tampering`) raise explicit exceptions (`22000`) if any privileged role attempts mutation.
2. **Referential Integrity Preservation on Audit Rows:**
   Foreign key relationships on `video_playback_audits` and `recording_cleanup_audits` were upgraded from `ON DELETE CASCADE` / `ON DELETE SET NULL` to `ON DELETE RESTRICT`. Historical audit evidence cannot be purged or mutated via parent row deletions; any attempt to delete a recording with associated playback or cleanup audits is blocked at the database engine level, requiring soft-deletion (`recording_status = 'DELETED'`).
3. **Genuine Concurrent-Transaction Protection:**
   The multi-attempt concurrency invariant enforced by partial unique index `idx_one_active_attempt_per_student` was subjected to true multi-connection concurrency testing. Two independent PostgreSQL connections initiated concurrent overlapping transactions attempting to insert `IN_PROGRESS` attempts for the same student and exam. PostgreSQL row-level index locking blocked the competing transaction; upon commit of the first, the competing transaction was unblocked and rejected with a unique constraint violation (`23505`), guaranteeing that at most one active attempt can ever exist.
4. **Migration & Live-Schema Parity:**
   Migration `007_grants_outbox_audits.sql` was restored to its pristine original state. All corrective changes were encapsulated in forward-only migration `008_audit_security_and_role_privileges.sql`. Parity testing against a clean disposable database (`safe_exam_disposable_test`) confirmed 100% schema parity across all 21 tables, 6 triggers, and 29 foreign keys.
5. **Exact Table Inventory Classification:**
   The table inventory has been reconciled to the strict classification: 19 domain tables from the approved ER diagram, 1 supporting transactional outbox table (`authorization_outbox`), 20 application data tables in total, and 1 migration tracking table (`_migrations`), totaling exactly 21 database tables.

All quality gates passed cleanly: formatting, linting (0 errors), TypeScript typechecking (0 errors), all 8 automated backend test suites (39/39 tests passed), clean build, zero pending migrations, and live backend HTTP 200 healthcheck.

---

## 2. Audit-Table Security Review

### 2.1 The Vulnerability of Silent Suppression (`DO INSTEAD NOTHING`)
The original Phase 3.1 implementation utilized PostgreSQL rules:
```sql
CREATE RULE no_update_video_audit AS ON UPDATE TO video_playback_audits DO INSTEAD NOTHING;
CREATE RULE no_delete_video_audit AS ON DELETE TO video_playback_audits DO INSTEAD NOTHING;
```
While this prevented row mutation at the storage engine level, it silently transformed `UPDATE` and `DELETE` queries into no-ops, reporting `rowCount = 0` to client callers. This design was insufficient because:
- Attackers or buggy application code were not alerted to an authorization failure.
- When an `ON DELETE CASCADE` or `ON DELETE SET NULL` referential action was triggered by parent table deletions, PostgreSQL internal trigger checks (`ri_PerformCheck`) detected the rewritten query tree and threw fatal internal errors (`XX000`).
- The subsequent temporary patch using `WHERE pg_trigger_depth() = 0` improperly coupled security defense to trigger call-stack depth rather than declarative database privileges.

### 2.2 Corrective Architecture: Principle of Least Privilege
Under migration `008_audit_security_and_role_privileges.sql`, the security boundary is moved to the PostgreSQL declarative privilege system:
1. **Migration Owner Role (`safe_exam_dev`):**
   - Owns all database schemas, tables, sequences, and triggers.
   - Executes DDL during deployment (`npm run migrate`).
   - Is not used by normal runtime application processes.
2. **Runtime Application Role (`safe_exam_app`):**
   - An unprivileged login role (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`).
   - Owns zero tables.
   - Granted full DML (`SELECT, INSERT, UPDATE, DELETE`) on the 17 operational business tables.
   - Granted read-only (`SELECT`) on static lookup table `roles`.
   - Granted **ONLY `SELECT` and `INSERT`** on protected audit tables (`video_playback_audits`, `recording_cleanup_audits`, `audit_logs`).
   - `UPDATE`, `DELETE`, and `TRUNCATE` are explicitly revoked.
3. **Database Engine Immutability Triggers (Defense-in-Depth):**
   If an administrator or elevated role with table-level permissions attempts an `UPDATE`, `DELETE`, or `TRUNCATE` query, statement- and row-level triggers execute `prevent_audit_log_tampering()` and raise an explicit PostgreSQL exception (`22000`), terminating the transaction.
4. **Referential Integrity Defense:**
   Audit foreign keys to parent entities (`exam_recordings`, `users`) enforce `ON DELETE RESTRICT`. Deleting a parent entity with historical audit logs is rejected with foreign key error `23503`, preventing both accidental cascading deletions and orphan updates.

---

## 3. Actual Database Privilege Matrix

The following matrix documents the exact permissions configured in PostgreSQL 16 for the runtime application role (`safe_exam_app`) versus the migration owner role (`safe_exam_dev`):

| Table Name | Category | `safe_exam_app` Permissions | `safe_exam_dev` (Owner) | Enforcement Mechanism |
| :--- | :--- | :--- | :--- | :--- |
| `roles` | Static Lookup | `SELECT` | `ALL` | PostgreSQL GRANT |
| `users` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `user_roles` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `refresh_tokens` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `exams` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `exam_assignments` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `questions` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `answer_options` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `exam_attempts` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `attempt_answers` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `attempt_events` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `risk_assessments` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `risk_assessment_factors` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `exam_recordings` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `recording_chunks` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `recording_access_grants` | Domain Table | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| `authorization_outbox` | Supporting Outbox | `SELECT, INSERT, UPDATE, DELETE` | `ALL` | PostgreSQL GRANT |
| **`video_playback_audits`** | **Protected Audit** | **`SELECT, INSERT` ONLY** | `ALL` (Trigger-Gated) | **GRANT + REVOKE + TRIGGER `trg_protect_video_playback_audits`** |
| **`recording_cleanup_audits`** | **Protected Audit** | **`SELECT, INSERT` ONLY** | `ALL` (Trigger-Gated) | **GRANT + REVOKE + TRIGGER `trg_protect_recording_cleanup_audits`** |
| **`audit_logs`** | **Protected Audit** | **`SELECT, INSERT` ONLY** | `ALL` (Trigger-Gated) | **GRANT + REVOKE + TRIGGER `trg_protect_audit_logs`** |
| `_migrations` | Framework Tracking | **`NONE` (Access Denied)** | `ALL` | Schema Isolation |

---

## 4. Audit Authorization Test Results

The automated test suite [apps/backend/tests/audit-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/audit-integrity.test.ts) was executed using direct PostgreSQL connections authenticated as `safe_exam_app` and `safe_exam_unprivileged`. All 8 security test cases passed:

| Test Case | Role Authenticated | Action Attempted | Expected Outcome | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **1. Audit Insertion** | `safe_exam_app` | `INSERT` into all 3 audit tables | Success (record created) | IDs returned, rows inserted | **PASS** |
| **2. Audit Reading** | `safe_exam_app` | `SELECT` from all 3 audit tables | Success (data visible) | Rows returned with intact fields | **PASS** |
| **3. Prohibited Update** | `safe_exam_app` | `UPDATE video_playback_audits` | Explicit denial (`42501`) | Error `42501` (permission denied) | **PASS** |
| **4. Prohibited Delete** | `safe_exam_app` | `DELETE FROM video_playback_audits` | Explicit denial (`42501`) | Error `42501` (permission denied) | **PASS** |
| **5. Prohibited Truncate** | `safe_exam_app` | `TRUNCATE video_playback_audits` | Explicit denial (`42501`) | Error `42501` (permission denied) | **PASS** |
| **6. Unintended Role Denial** | `safe_exam_unprivileged` | `SELECT` & `INSERT` on `audit_logs` | Explicit denial (`42501`) | Error `42501` (permission denied) | **PASS** |
| **7. Trigger Immutability** | `safe_exam_dev` (Owner) | Privileged `UPDATE` / `DELETE` | Explicit exception (`22000`) | Error `22000` (Immutability violation) | **PASS** |
| **8. Referential Integrity** | `safe_exam_dev` (Owner) | `DELETE FROM exam_recordings` | Blocked via `RESTRICT` (`23503`) | Error `23503` (foreign_key_violation) | **PASS** |

---

## 5. Concurrent Attempt Test Methodology & Results

### 5.1 Test Methodology
To verify that partial unique index `idx_one_active_attempt_per_student` provides true concurrency protection across overlapping database sessions, [apps/backend/tests/exam-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/exam-integrity.test.ts) implements two independent PostgreSQL connection clients (`clientA` and `clientB`):

```text
Connection A (Client A)                      Connection B (Client B)
-----------------------                      -----------------------
BEGIN;                                       BEGIN;
INSERT attempt #1 ('IN_PROGRESS')
  -> SUCCESS (uncommitted in tx A)
                                             INSERT attempt #2 ('IN_PROGRESS')
                                               -> BLOCKS waiting on uncommitted conflicting transaction (XID wait)!
[Sleep 80ms: Verify B is still blocked]
COMMIT;
                                               -> UNBLOCKS & THROWS 23505!
                                             ROLLBACK;
```

### 5.2 Empirical Concurrency Results
1. **Competing Active Attempt Serialization:**
   When Client B attempted to insert an `IN_PROGRESS` attempt for the same student and exam while Client A's transaction was uncommitted, Client B's query was genuinely suspended by PostgreSQL. The test confirmed Client B remained blocked after 80ms. The instant Client A issued `COMMIT`, Client B's query unblocked and failed with error `23505` (`duplicate key value violates unique constraint "idx_one_active_attempt_per_student"`). Exactly one active attempt was verified in the database.
2. **Rollback Fallback Verification:**
   In a secondary test scenario, Client A inserted an attempt and Client B was blocked. Client A then issued `ROLLBACK`. The moment Client A rolled back, Client B's query unblocked, succeeded, and committed cleanly, leaving exactly one active attempt.
3. **Disjoint Exam Concurrency:**
   Two concurrent active attempts for the same student across two *different* exams were initiated simultaneously; both succeeded without interference.
4. **Historical Retake & Partial Index Cleanup:**
   When an active attempt concluded (`status = 'SUBMITTED'`), the student was able to start attempt #2 immediately. The completed attempt was confirmed to no longer exist in the partial index condition (`WHERE status = 'IN_PROGRESS'`), while both attempts (1 and 2) remained fully intact in the database table for historical auditing.

---

## 6. Migration and Live Database Consistency

### 6.1 Audit and Restoration of Migration 007
Inspection of Git history revealed that migration `007_grants_outbox_audits.sql` was modified after being recorded in `_migrations`. In compliance with immutable migration rules:
- `apps/backend/migrations/007_grants_outbox_audits.sql` was restored to its original definition.
- All corrective actions (foreign key updates, rule removals, triggers, roles, and grants) were encapsulated in forward-only migration `008_audit_security_and_role_privileges.sql`.

### 6.2 Disposable Database Verification (`safe_exam_disposable_test`)
A destructive migration test script was executed against a fresh, disposable database:
1. Created disposable database `safe_exam_disposable_test`.
2. Applied migrations `001_migration_framework_init.sql` through `008_audit_security_and_role_privileges.sql` sequentially from scratch.
3. Verified all 8 migrations applied cleanly with exit code 0.
4. Executed catalog comparison queries against `safe_exam_db`:
   - **Tables:** Exactly 21 tables in both databases. Identical table set.
   - **Triggers:** Exactly 6 triggers in both databases. Identical definitions.
   - **Foreign Keys:** Exactly 29 foreign keys in both databases, including `ON DELETE RESTRICT` on audit tables. Identical definitions.
5. Successfully dropped `safe_exam_disposable_test` while leaving the development database `safe_exam_db` preserved intact.

---

## 7. Corrected Table Inventory

In accordance with Section 4 instructions, the exact table inventory classification is established as follows:

- **19 Domain Tables:** Relational entities derived directly from the approved Phase 2 Entity-Relationship diagram.
- **1 Supporting Transactional Outbox Table:** `authorization_outbox`, facilitating asynchronous Redis cache invalidation without entity coupling.
- **20 Application Data Tables:** The complete set of application tables (19 domain + 1 outbox).
- **1 Migration Framework Table:** `_migrations`, tracking applied DDL files and execution timestamps.
- **21 Total Database Tables:** Exactly 21 tables in schema `public`.

### Complete Inventory Breakdown:

| # | Table Name | Classification | Primary Key | Spec Reference |
| :--- | :--- | :--- | :--- | :--- |
| 1 | `roles` | Domain Entity (1/19) | `id INTEGER IDENTITY` | DB-01 §3.1 |
| 2 | `users` | Domain Entity (2/19) | `id UUID` | DB-01 §3.1 |
| 3 | `user_roles` | Domain Entity (3/19) | `(user_id, role_id)` | DB-01 §3.1 |
| 4 | `refresh_tokens` | Domain Entity (4/19) | `id UUID` | DB-01 §3.1 |
| 5 | `exams` | Domain Entity (5/19) | `id UUID` | DB-01 §3.2 |
| 6 | `exam_assignments` | Domain Entity (6/19) | `id UUID` | DB-01 §3.2 |
| 7 | `questions` | Domain Entity (7/19) | `id UUID` | DB-01 §3.2 |
| 8 | `answer_options` | Domain Entity (8/19) | `id UUID` | DB-01 §3.2 |
| 9 | `exam_attempts` | Domain Entity (9/19) | `id UUID` | DB-01 §3.3 |
| 10 | `attempt_answers` | Domain Entity (10/19) | `id UUID` | DB-01 §3.3 |
| 11 | `attempt_events` | Domain Entity (11/19) | `id UUID` | DB-01 §3.4 |
| 12 | `risk_assessments` | Domain Entity (12/19) | `id UUID` | DB-01 §3.4 |
| 13 | `risk_assessment_factors` | Domain Entity (13/19) | `id UUID` | DB-01 §3.4 |
| 14 | `exam_recordings` | Domain Entity (14/19) | `id UUID` | DB-01 §3.5 |
| 15 | `recording_chunks` | Domain Entity (15/19) | `id UUID` | DB-01 §3.5 |
| 16 | `recording_access_grants` | Domain Entity (16/19) | `id UUID` | DB-01 §3.6 |
| 17 | `video_playback_audits` | Domain Entity (17/19) | `id UUID` | DB-01 §3.6 |
| 18 | `recording_cleanup_audits` | Domain Entity (18/19) | `id UUID` | DB-01 §3.6 |
| 19 | `audit_logs` | Domain Entity (19/19) | `id UUID` | DB-01 §3.6 |
| 20 | `authorization_outbox` | Supporting Outbox (1/1) | `id UUID` | DB-01 §3.6 |
| 21 | `_migrations` | Migration Tracking (1/1) | `id SERIAL` | Phase 3.0 |

---

## 8. Full Regression Test Results

The complete verification suite was executed against the live development environment. All checks passed with code 0:

| Quality Gate | Command Executed | Exit Code | Result Summary |
| :--- | :--- | :--- | :--- |
| **Formatting** | `npm run format:check` | `0` | All files conform to Prettier code style |
| **Linting** | `npm run lint` | `0` | 0 ESLint errors or warnings across workspaces |
| **Typecheck** | `npm run typecheck` | `0` | 0 TypeScript errors across shared, backend, and frontend |
| **Test Suite** | `npm test` | `0` | 8 test files passed (39 / 39 tests passed) |
| **Project Build** | `npm run build` | `0` | All packages and applications built cleanly |
| **Migration Runner** | `npm run migrate` | `0` | All 8 migrations up to date (0 pending) |
| **Health API** | `GET /api/v1/health` | `0` (HTTP 200) | `{"status":"ok","services":{"database":"connected"}}` |

### Detailed Test Execution Log:
```text
 ✓ tests/database-schema.test.ts  (8 tests)
 ✓ tests/migration-runner.test.ts  (3 tests)
 ✓ tests/recording-integrity.test.ts  (5 tests)
 ✓ tests/exam-integrity.test.ts  (8 tests)
 ✓ tests/risk-integrity.test.ts  (3 tests)
 ✓ tests/audit-integrity.test.ts  (8 tests)
 ✓ tests/db-pool.test.ts  (1 test)
 ✓ tests/health.test.ts  (3 tests)

 Test Files  8 passed (8)
      Tests  39 passed (39)
```

---

## 9. Changed Files

The following files were created or modified during Phase 3.1.1:

| File Path | Nature of Change | Description |
| :--- | :--- | :--- |
| [apps/backend/migrations/007_grants_outbox_audits.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/007_grants_outbox_audits.sql) | Modified | Restored to pristine original state as initially applied. |
| [apps/backend/migrations/008_audit_security_and_role_privileges.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/008_audit_security_and_role_privileges.sql) | Created | Forward-only migration: audit FKs to RESTRICT, immutability triggers, `safe_exam_app` role, and least-privilege grants. |
| [apps/backend/tests/database-schema.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/database-schema.test.ts) | Modified | Updated assertions for 21-table inventory, role privileges, triggers, and FK delete rules. |
| [apps/backend/tests/audit-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/audit-integrity.test.ts) | Modified | Rewritten with real PostgreSQL connections for `safe_exam_app` and `safe_exam_unprivileged`. |
| [apps/backend/tests/exam-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/exam-integrity.test.ts) | Modified | Added genuine two-connection overlapping concurrency tests and rollback verification. |
| [apps/backend/tests/migration-runner.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/migration-runner.test.ts) | Modified | Updated assertion to verify all 8 migrations recorded. |
| [docs/phase-3/PHASE_3_1_DATABASE_IMPLEMENTATION_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-3/PHASE_3_1_DATABASE_IMPLEMENTATION_REPORT.md) | Modified | Corrected table inventory terminology (19 domain, 1 outbox, 20 application data, 1 framework, 21 total). |
| [docs/phase-3/PHASE_3_1_1_DATABASE_CLOSEOUT_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-3/PHASE_3_1_1_DATABASE_CLOSEOUT_REPORT.md) | Created | Comprehensive Phase 3.1.1 technical closeout deliverable report. |

---

## 10. Remaining Risks & Operational Safeguards

1. **Superuser / Host Access Boundary:**
   Database-level permissions and trigger exceptions protect against compromised application service credentials and SQL injection attacks. However, as noted in the architecture baseline, they **do not prevent tampering by a PostgreSQL superuser (`safe_exam_dev` / `postgres`) or an infrastructure administrator with direct filesystem block-device access**. Hardware-enforced immutability (such as S3 Object Lock in WORM Compliance mode or remote append-only syslog forwarding) remains a prospective future institutional control.
2. **Operational Database User Configuration in Phase 3.2:**
   When implementing application services in Phase 3.2, backend connection pooling should authenticate using the newly created `safe_exam_app` runtime role (`POSTGRES_USER=safe_exam_app`), reserving `safe_exam_dev` exclusively for DDL migration execution.
3. **Soft-Deletion Enforcement for Media Recordings:**
   Because foreign keys on `video_playback_audits` and `recording_cleanup_audits` enforce `ON DELETE RESTRICT`, any application attempt to issue an SQL `DELETE` against an `exam_recordings` row that has audit history will be rejected. Application services must strictly execute soft-deletion by transitioning `recording_status` to `'DELETED'`, matching the Phase 2 state machine.

---

## 11. Final Recommendation: PASS

Phase 3.1.1 has met all technical requirements, resolved all security and concurrency findings with empirical proof, verified migration idempotency and clean-database parity, and updated all reporting terminology.

**Final Recommendation:** **PASS**

The database schema and security baseline is verified, robust, and ready for baseline commit (`phase-3.1-database-complete`). We recommend proceeding to **Phase 3.2: Authentication & Authorization Engine**.
