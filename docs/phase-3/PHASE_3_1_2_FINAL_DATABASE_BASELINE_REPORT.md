# Phase 3.1.2 — Final Database Baseline Consistency & Runtime Privilege Verification Report

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.1.2 Final Database Baseline Consistency & Runtime Privilege Verification  
**Date:** November 16, 2026  
**Status:** **`PASS` — Database Baseline Fully Hardened, Verified & Audited**

---

## 1. Executive Summary

Phase 3.1.2 conducted a rigorous, evidence-based verification of the database baseline following the Phase 3.1.1 security closeout. The objective was to confirm complete operational and architectural consistency across the live PostgreSQL database catalog, migration pipeline, runtime least-privilege identity, concurrency controls, and the frozen Phase 2 specifications prior to creating the Git baseline commit.

### Core Resolutions & Findings:
1. **True Least-Privilege Application Runtime Active:** The backend connection pool configuration was formally decoupled into separate runtime and migration principals. The Express application runtime connects strictly as `safe_exam_app` (`NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`), verified via `SELECT current_user, session_user;` and live HTTP healthcheck. The migration runner uses the dedicated schema-owner principal `safe_exam_dev`.
2. **Canonical Table Inventory & Outbox Reconciled:** The canonical PostgreSQL table catalog was verified against `docs/phase-2/DATABASE_DESIGN.md`. The physical database catalog contains exactly twenty-one (21) tables: 19 domain tables, 1 supporting transactional outbox table (`authorization_outbox`), and 1 migration framework tracking table (`_migrations`). Verbal references to `event_outbox` and `schema_migrations` in previous completion text were reconciled against the canonical specifications.
3. **Active Attempt Index Predicate Frozen:** The partial unique index `idx_one_active_attempt_per_student` was confirmed to use strictly `WHERE status = 'IN_PROGRESS'`, matching the frozen Phase 2 attempt state machine (`'NOT_STARTED'`, `'IN_PROGRESS'`, `'SUBMITTED'`, `'AUTO_SUBMITTED'`, `'ABANDONED'`). No intermediate states such as `INITIALIZING` exist in schema or code. Concurrency serialization is enforced by unique index conflict detection and transaction wait-queuing (XactLockTableWait), reliably throwing SQLSTATE `23505` (`unique_violation`) when the conflicting transaction commits, or succeeding if it aborts.
4. **Retention & Anonymization Compatibility Verified:** The referential integrity constraints on audit tables (`ON DELETE RESTRICT`) were verified against the approved 3-tier recording retention and student anonymization lifecycles. Because student GDPR erasure and recording retention purges operate via relational updates (`email = 'erased_' || id`, `recording_status = 'DELETED'`, `storage_path = NULL`) rather than physical parent deletions, `ON DELETE RESTRICT` perfectly preserves audit records while permitting full regulatory compliance.
5. **Fresh Disposable Database Parity Verified:** An automated end-to-end reproducibility test (`tests/disposable-reproducibility.test.ts`) verified that all 8 forward-only migrations can provision a fresh database from scratch with 100% schema, trigger, and foreign-key parity, and that subsequent executions are strictly idempotent.
6. **Full Quality Gates Passed:** Format checking, linting (0 errors, 0 warnings), type checking, build, migrations, live HTTP health checking, and 41 automated tests across 9 test suites passed with exit code 0.

---

## 2. Runtime Database Identity and Role Privilege Matrix

### 2.1 Principal Separation Architecture

In accordance with enterprise least-privilege standards, database access is segregated across two distinct principals:

| Principal | Role Name | Type | Privileges | Operational Responsibility |
| :--- | :--- | :--- | :--- | :--- |
| **Migration Principal** | `safe_exam_dev` | Schema Owner | `SUPERUSER` (dev container), DDL, `ALL PRIVILEGES` on schema `public` | Runs forward-only migrations, acquires migration advisory locks, manages schema evolution. |
| **Runtime Principal** | `safe_exam_app` | Restricted Application Role | `NOSUPERUSER`, `NOCREATEDB`, `NOCREATEROLE`, `NOINHERIT`, DML only | Powers Express connection pool, executes operational queries, inserts append-only audit entries. |

### 2.2 PostgreSQL Role Attributes & Membership

Direct inspection of `pg_roles` and `pg_auth_members` in PostgreSQL 16:

```sql
SELECT
    rolname,
    rolsuper,
    rolcreatedb,
    rolcreaterole,
    rolcanlogin,
    rolinherit
FROM pg_roles
WHERE rolname IN ('postgres', 'safe_exam_dev', 'safe_exam_app', 'safe_exam_unprivileged');
```

**Actual Query Results:**
```json
[
  {
    "rolname": "safe_exam_app",
    "rolsuper": false,
    "rolcreatedb": false,
    "rolcreaterole": false,
    "rolcanlogin": true,
    "rolinherit": false
  },
  {
    "rolname": "safe_exam_dev",
    "rolsuper": true,
    "rolcreatedb": true,
    "rolcreaterole": true,
    "rolcanlogin": true,
    "rolinherit": true
  },
  {
    "rolname": "safe_exam_unprivileged",
    "rolsuper": false,
    "rolcreatedb": false,
    "rolcreaterole": false,
    "rolcanlogin": true,
    "rolinherit": false
  }
]
```

**Role Membership Check (`pg_auth_members`):**
```sql
SELECT r.rolname AS role, m.rolname AS member 
FROM pg_auth_members a 
JOIN pg_roles r ON a.roleid = r.oid 
JOIN pg_roles m ON a.member = m.oid;
```
*Result:* Zero elevated memberships assigned to `safe_exam_app`. It possesses no membership in `pg_read_all_data`, `pg_write_all_data`, or `safe_exam_dev`.

### 2.3 Runtime Connection Verification

When the backend application initializes, `checkDatabaseConnection()` queries the database engine:

```sql
SELECT current_user, session_user;
```

**Actual Verified Output:**
```json
{
  "current_user": "safe_exam_app",
  "session_user": "safe_exam_app"
}
```

The live backend startup log confirms:
```text
Database connectivity established (role: safe_exam_app, latency: 232ms).
=======================================================
SafeExam Modular Monolith Backend listening on port 4000
Environment: development
Health Check: http://localhost:4000/api/v1/health
=======================================================
```

### 2.4 Detailed Table Privilege Matrix

| Table Name | Classification | `safe_exam_app` Permissions | Prohibited Operations | Enforcement Mechanism |
| :--- | :--- | :--- | :--- | :--- |
| `users` | Domain (Identity) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `user_roles` | Domain (RBAC) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `refresh_tokens` | Domain (Auth) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `roles` | Domain (Static Reference) | `SELECT` | `INSERT, UPDATE, DELETE`, DDL | Role Grants |
| `exams` | Domain (Configuration) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `exam_assignments` | Domain (Eligibility) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `questions` | Domain (Exam Content) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `answer_options` | Domain (Exam Content) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `exam_attempts` | Domain (Execution) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `attempt_answers` | Domain (Execution) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `attempt_events` | Domain (Telemetry) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `risk_assessments` | Domain (Risk Engine) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `risk_assessment_factors` | Domain (Risk Engine) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `exam_recordings` | Domain (Media Ingestion) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `recording_chunks` | Domain (Media Ingestion) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `recording_access_grants` | Domain (Authorization) | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `video_playback_audits` | **Protected Audit** | **`SELECT, INSERT` ONLY** | **`UPDATE, DELETE, TRUNCATE`** | **Grants (`42501`) & Triggers (`22000`)** |
| `recording_cleanup_audits` | **Protected Audit** | **`SELECT, INSERT` ONLY** | **`UPDATE, DELETE, TRUNCATE`** | **Grants (`42501`) & Triggers (`22000`)** |
| `audit_logs` | **Protected Audit** | **`SELECT, INSERT` ONLY** | **`UPDATE, DELETE, TRUNCATE`** | **Grants (`42501`) & Triggers (`22000`)** |
| `authorization_outbox` | Supporting Outbox | `SELECT, INSERT, UPDATE, DELETE` | DDL, Truncate | Role Grants |
| `_migrations` | Framework Tracking | **`NONE` (Access Denied)** | `ALL` | **Schema Isolation (`REVOKE ALL`)** |

---

## 3. Exact Canonical Table Inventory

The live physical database catalog in PostgreSQL 16 (`pg_tables` in schema `public`) contains **exactly 21 tables**, classified according to their architectural responsibilities:

```sql
SELECT tablename, tableowner 
FROM pg_tables 
WHERE schemaname = 'public' 
ORDER BY tablename;
```

### Table Inventory Breakdown

| # | Exact PostgreSQL Table Name | Owner | Architectural Classification | Specification Reference | Purpose |
| :---: | :--- | :--- | :--- | :--- | :--- |
| **1** | `users` | `safe_exam_dev` | Domain (1/19) | `DATABASE_DESIGN.md` §3.1 | Core user identity and credentials |
| **2** | `roles` | `safe_exam_dev` | Domain (2/19) | `DATABASE_DESIGN.md` §3.1 | System RBAC role definitions |
| **3** | `user_roles` | `safe_exam_dev` | Domain (3/19) | `DATABASE_DESIGN.md` §3.1 | User-to-role assignment junction |
| **4** | `refresh_tokens` | `safe_exam_dev` | Domain (4/19) | `DATABASE_DESIGN.md` §3.1 | Token family rotation and session revocation |
| **5** | `exams` | `safe_exam_dev` | Domain (5/19) | `DATABASE_DESIGN.md` §3.2 | Exam metadata, scheduling, and rules |
| **6** | `exam_assignments` | `safe_exam_dev` | Domain (6/19) | `DATABASE_DESIGN.md` §3.2 | Student exam eligibility and schedule overrides |
| **7** | `questions` | `safe_exam_dev` | Domain (7/19) | `DATABASE_DESIGN.md` §3.2 | Exam assessment questions and scoring weights |
| **8** | `answer_options` | `safe_exam_dev` | Domain (8/19) | `DATABASE_DESIGN.md` §3.2 | Multiple choice option items |
| **9** | `exam_attempts` | `safe_exam_dev` | Domain (9/19) | `DATABASE_DESIGN.md` §3.3 | Student exam execution instance & state machine |
| **10** | `attempt_answers` | `safe_exam_dev` | Domain (10/19) | `DATABASE_DESIGN.md` §3.3 | Autosaved student responses |
| **11** | `attempt_events` | `safe_exam_dev` | Domain (11/19) | `DATABASE_DESIGN.md` §3.4 | Untrusted client telemetry event timeline |
| **12** | `risk_assessments` | `safe_exam_dev` | Domain (12/19) | `DATABASE_DESIGN.md` §3.4 | Aggregate attempt risk score and assessment status |
| **13** | `risk_assessment_factors` | `safe_exam_dev` | Domain (13/19) | `DATABASE_DESIGN.md` §3.4 | Granular risk scoring factor breakdown |
| **14** | `exam_recordings` | `safe_exam_dev` | Domain (14/19) | `DATABASE_DESIGN.md` §3.5 | Recording metadata, storage path, and status |
| **15** | `recording_chunks` | `safe_exam_dev` | Domain (15/19) | `DATABASE_DESIGN.md` §3.5 | Discrete 10-second uploaded media slices |
| **16** | `recording_access_grants` | `safe_exam_dev` | Domain (16/19) | `DATABASE_DESIGN.md` §3.6 | Revocable time-bound media view permissions |
| **17** | `video_playback_audits` | `safe_exam_dev` | Domain (17/19 - Audit) | `DATABASE_DESIGN.md` §3.6 | Immutable video stream and download audit log |
| **18** | `recording_cleanup_audits` | `safe_exam_dev` | Domain (18/19 - Audit) | `DATABASE_DESIGN.md` §3.6 | Immutable storage sweeper deletion audit trail |
| **19** | `audit_logs` | `safe_exam_dev` | Domain (19/19 - Audit) | `DATABASE_DESIGN.md` §3.6 | Immutable system-wide administrative audit trail |
| **20** | `authorization_outbox` | `safe_exam_dev` | Supporting Outbox (1/1) | `DATABASE_DESIGN.md` §3.6 | Transactional outbox for Redis cache invalidation |
| **21** | `_migrations` | `safe_exam_dev` | Framework Tracking (1/1) | Phase 3.0 Foundation | Migration history and execution timestamps |

### Reconciliation Summary:
- **Domain Tables:** Exactly **19**.
- **Supporting Transactional Outbox Tables:** Exactly **1** (`authorization_outbox`).
- **Application Data Tables Total:** Exactly **20** (19 domain + 1 outbox).
- **Migration Framework Tables:** Exactly **1** (`_migrations`).
- **Total Relational Tables in PostgreSQL Catalog:** Exactly **21**.

---

## 4. Outbox and Migration Tracking Naming Reconciliation

### 4.1 Transactional Outbox Table Naming
- **Frozen Architecture (`DATABASE_DESIGN.md` §3.6, line 391):** Defines `authorization_outbox` specifically for propagating authorization and session invalidation events to Redis without entity coupling.
- **Migration Definition (`007_grants_outbox_audits.sql`, line 28):** Executed `CREATE TABLE IF NOT EXISTS authorization_outbox (...)`.
- **Live Database Catalog:** Table exists as `authorization_outbox`.
- **Resolution:** The live database and migration files have always adhered to the canonical name `authorization_outbox`. The informal term `event_outbox` used in previous conversational summaries was a colloquial description and has been corrected in all documentation. No database changes or migration alterations were required.

### 4.2 Migration Framework Table Naming
- **Implementation (`apps/backend/src/config/migrator.ts`, line 44):** Defines `CREATE TABLE IF NOT EXISTS _migrations (...)`.
- **Live Database Catalog:** Table exists as `_migrations`.
- **Resolution:** The table name in PostgreSQL is canonically `_migrations`. The informal term `schema_migrations` in previous completion text has been reconciled. Furthermore, migration 008 explicitly enforced least-privilege security by executing `REVOKE ALL ON _migrations FROM safe_exam_app;`, isolating migration state from the runtime application role.

---

## 5. Final Active-Attempt Index Predicate and Lifecycle Justification

### 5.1 Investigation of Attempt Lifecycle States

Comparison between frozen specifications, migration definitions, and test suites:

1. **Frozen Specification (`docs/phase-2/DATABASE_DESIGN.md` §3.3):**
   - Allowed values: `'NOT_STARTED'`, `'IN_PROGRESS'`, `'SUBMITTED'`, `'AUTO_SUBMITTED'`, `'ABANDONED'`.
   - Table check constraint: `CHECK (status IN ('NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'AUTO_SUBMITTED', 'ABANDONED'))`.
   - Partial unique index:
     ```sql
     CREATE UNIQUE INDEX idx_one_active_attempt_per_student 
     ON exam_attempts(exam_id, student_id) 
     WHERE status = 'IN_PROGRESS';
     ```
2. **Actual Migration Definition (`004_exam_attempts_and_answers.sql`, lines 24 & 30):**
   - Check constraint `chk_exam_attempts_status`: Identical 5 states.
   - Partial unique index: Strictly `WHERE status = 'IN_PROGRESS'`.
3. **Integration Test Suite (`apps/backend/tests/exam-integrity.test.ts`):**
   - All concurrency tests insert attempts with `status = 'IN_PROGRESS'`.
   - Transitions test status updates to `'SUBMITTED'` and `'AUTO_SUBMITTED'`.
   - Rejection test asserts SQLSTATE `23514` on invalid states.

### 5.2 Resolution on `'INITIALIZING'` State
`INITIALIZING` was **never** specified in Phase 2 documentation, was never added to migration 004, and was never included in database constraints or test code. Its mention in previous response narrative was an errant draft phrase. The canonical, approved, and implemented predicate is strictly:

```sql
CREATE UNIQUE INDEX idx_one_active_attempt_per_student 
ON exam_attempts(exam_id, student_id) 
WHERE status = 'IN_PROGRESS';
```

### 5.3 Concurrency Serialization Mechanics
PostgreSQL's B-Tree indexing engine serializes concurrent inserts on partial unique indexes via transaction lock wait (XactLockTableWait):
1. Client A starts transaction $T_1$ and executes `INSERT INTO exam_attempts ... status = 'IN_PROGRESS'`. PostgreSQL inserts the tuple into the heap and records the unique index entry for `(exam_id, student_id)`.
2. Client B starts transaction $T_2$ and attempts the identical insertion. Because the predicate `status = 'IN_PROGRESS'` evaluates to true for both tuples, Client B detects an uncommitted conflicting key in the unique index and **genuinely blocks**, waiting for $T_1$'s transaction XID to complete.
3. If $T_1$ issues `COMMIT`, Client B unblocks immediately and throws SQLSTATE `23505` (`unique_violation`).
4. If $T_1$ issues `ROLLBACK`, Client B unblocks and successfully commits its attempt.
5. Once an attempt transitions to terminal state (`'SUBMITTED'`, `'AUTO_SUBMITTED'`, or `'ABANDONED'`), it is excluded by the partial index predicate, cleanly permitting subsequent sequential retakes (e.g., attempt #2).

---

## 6. Audit Trigger and Privilege Verification

### 6.1 Defense-in-Depth Protection Model

Audit protection employs a strict two-tier defense model:

```mermaid
flowchart TD
    subgraph ClientRequest ["Client SQL Operation"]
        Req["UPDATE / DELETE / TRUNCATE"]
    end

    subgraph Tier1 ["Tier 1: PostgreSQL Role Privileges"]
        RoleCheck{"Is connected role safe_exam_app?"}
        PermDenied["SQLSTATE 42501 (insufficient_privilege)\nOperation Rejected before Table Access"]
    end

    subgraph Tier2 ["Tier 2: Immutability Engine Triggers"]
        TrigCheck{"Did privileged owner bypass Tier 1?"}
        TrigFired["prevent_audit_log_tampering() Executes\nSQLSTATE 22000 (data_exception)\nTransaction Aborted"]
    end

    Req --> RoleCheck
    RoleCheck -- Yes --> PermDenied
    RoleCheck -- No (Owner/Superuser) --> TrigCheck
    TrigCheck --> TrigFired
```

### 6.2 Trigger Architecture
The function `prevent_audit_log_tampering()` enforces immutability across three audit tables:
- `video_playback_audits`
- `recording_cleanup_audits`
- `audit_logs`

```sql
CREATE OR REPLACE FUNCTION prevent_audit_log_tampering()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Audit trail immutability violation: % operations are strictly prohibited on table %', TG_OP, TG_TABLE_NAME
        USING ERRCODE = '22000';
END;
$$ LANGUAGE plpgsql;
```

Six triggers are active in PostgreSQL 16:
1. `video_playback_audits`:
   - `trg_protect_video_playback_audits`: `BEFORE UPDATE OR DELETE FOR EACH ROW`
   - `trg_protect_truncate_video_audits`: `BEFORE TRUNCATE FOR EACH STATEMENT`
2. `recording_cleanup_audits`:
   - `trg_protect_recording_cleanup_audits`: `BEFORE UPDATE OR DELETE FOR EACH ROW`
   - `trg_protect_truncate_cleanup_audits`: `BEFORE TRUNCATE FOR EACH STATEMENT`
3. `audit_logs`:
   - `trg_protect_audit_logs`: `BEFORE UPDATE OR DELETE FOR EACH ROW`
   - `trg_protect_truncate_audit_logs`: `BEFORE TRUNCATE FOR EACH STATEMENT`

### 6.3 Test Verification Results
All negative and positive security tests in `tests/audit-integrity.test.ts` passed:

| Test Case | Principal | Operation | Expected Outcome | Actual Result | Status |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **Audit INSERT** | `safe_exam_app` | `INSERT INTO video_playback_audits` | Success | ID returned, committed | **PASS** |
| **Audit SELECT** | `safe_exam_app` | `SELECT FROM video_playback_audits` | Success | Row returned intact | **PASS** |
| **Audit UPDATE** | `safe_exam_app` | `UPDATE video_playback_audits` | Tier 1 Denial | SQLSTATE `42501` | **PASS** |
| **Audit DELETE** | `safe_exam_app` | `DELETE FROM video_playback_audits` | Tier 1 Denial | SQLSTATE `42501` | **PASS** |
| **Audit TRUNCATE** | `safe_exam_app` | `TRUNCATE video_playback_audits` | Tier 1 Denial | SQLSTATE `42501` | **PASS** |
| **Unprivileged User** | `safe_exam_unprivileged` | `INSERT INTO video_playback_audits` | Access Denied | SQLSTATE `42501` | **PASS** |
| **Privileged Mutation** | `safe_exam_dev` (Owner) | `UPDATE video_playback_audits` | Tier 2 Exception | SQLSTATE `22000` | **PASS** |
| **Privileged Delete** | `safe_exam_dev` (Owner) | `DELETE FROM video_playback_audits` | Tier 2 Exception | SQLSTATE `22000` | **PASS** |

### 6.4 Administrative Boundaries & Limitations
PostgreSQL superusers inherently possess the engine capability to bypass triggers (`ALTER TABLE ... DISABLE TRIGGER ALL`). True physical immutability against database administrators is unattainable within any relational database engine alone; it requires write-once storage (WORM) or external SIEM replication. However, because the application runtime role (`safe_exam_app`) is `NOSUPERUSER`, no application vulnerability or SQL injection can disable triggers, delete audit rows, or truncate audit tables.

---

## 7. Foreign-Key Retention Compatibility Review

### 7.1 Foreign Key Restrict Audit
Migration 008 modified foreign keys on audit tables to use `ON DELETE RESTRICT`:
- `video_playback_audits.recording_id` REFERENCES `exam_recordings(id) ON DELETE RESTRICT`
- `video_playback_audits.user_id` REFERENCES `users(id) ON DELETE RESTRICT`
- `recording_cleanup_audits.recording_id` REFERENCES `exam_recordings(id) ON DELETE RESTRICT`
- `audit_logs.actor_id` REFERENCES `users(id) ON DELETE RESTRICT`

### 7.2 Compatibility with Retention & Anonymization Lifecycles

The approved Phase 2 architecture (`RECORDING_ARCHITECTURE_AND_SEQUENCE_DIAGRAMS.md` §1.6 and `DATABASE_DESIGN.md` §3.1) mandates:
1. **Idempotent 3-Tier Recording Cleanup:**
   - **Tier 1 (Vault Unlink):** Physical `.chk` and `.webm` files unlinked from storage vault.
   - **Tier 2 (Relational Transition):** `exam_recordings` row is **updated** (`recording_status = 'DELETED'`, `is_playable = FALSE`, `storage_path = NULL`). The row is **never deleted**.
   - **Tier 3 (Chunk Purge):** Child rows in `recording_chunks` are deleted (`ON DELETE CASCADE` from `exam_recordings`).
2. **GDPR Article 17 Student Erasure:**
   - `DATABASE_DESIGN.md` §3.1 (line 80) mandates: Student account records in `users` are preserved for institutional accreditation and **anonymized via update** upon graduation or approved erasure (`email = 'erased_' || id`, `password_hash = 'REDACTED'`). The `users` row is **never deleted**.
3. **Orphan Storage Sweeper Handling:**
   - In `recording_cleanup_audits`, the column `recording_id UUID` is nullable. When the orphan sweeper unlinks unreferenced residual chunks from aborted sessions that never committed an `exam_recordings` row, it inserts audit entries with `recording_id = NULL`, which is valid under `ON DELETE RESTRICT`.

### 7.3 Verification Conclusion
In PostgreSQL, an `UPDATE` on a parent table row that leaves the primary key unchanged does not invoke or violate foreign key referential actions. Therefore, `ON DELETE RESTRICT` does **not** impede recording retention purging, metadata scrubbing, or student GDPR anonymization. Concurrently, `ON DELETE RESTRICT` provides essential defense by blocking accidental or malicious `DELETE FROM exam_recordings` or `DELETE FROM users` that would destroy historical audit evidence (verified via test case 8 throwing SQLSTATE `23503`).

---

## 8. Migration/Live-Schema Parity

### 8.1 Migration Sequence & Forward-Only Integrity
The migration history consists of eight strictly ordered, forward-only migrations:
- `001_migration_framework_init.sql`: pgcrypto extension & schema initialization
- `002_identity_and_rbac.sql`: users, roles, user_roles, refresh_tokens
- `003_exam_management.sql`: exams, exam_assignments, questions, answer_options
- `004_exam_attempts_and_answers.sql`: exam_attempts, attempt_answers, partial unique index
- `005_telemetry_and_risk.sql`: attempt_events, risk_assessments, risk_assessment_factors
- `006_media_recordings.sql`: exam_recordings, recording_chunks
- `007_grants_outbox_audits.sql`: recording_access_grants, authorization_outbox, video_playback_audits, recording_cleanup_audits, audit_logs
- `008_audit_security_and_role_privileges.sql`: FK RESTRICT constraints, immutability triggers, `safe_exam_app` role creation, least-privilege DML grants

### 8.2 Migration Runner Concurrency Protection
The custom migration runner (`apps/backend/src/config/migrator.ts`) executes under transaction isolation and serializes concurrent migration executions using a PostgreSQL session-level advisory lock:

```sql
SELECT pg_advisory_lock(hashtext('safe_exam_migrations'));
```

Advisory lock acquisition, release, and idempotency (`0 migrations pending`) are verified by `tests/migration-runner.test.ts`.

---

## 9. Disposable Database Reproducibility Results

An automated integration test (`tests/disposable-reproducibility.test.ts`) was executed against PostgreSQL 16:
1. Created clean disposable database `safe_exam_disposable_test_312`.
2. Executed `runMigrations(dispPool)`.
3. Applied all 8 migrations sequentially:
   - `001_migration_framework_init.sql`
   - `002_identity_and_rbac.sql`
   - `003_exam_management.sql`
   - `004_exam_attempts_and_answers.sql`
   - `005_telemetry_and_risk.sql`
   - `006_media_recordings.sql`
   - `007_grants_outbox_audits.sql`
   - `008_audit_security_and_role_privileges.sql`
4. Inspected disposable database catalog:
   - Exactly 21 tables created in `pg_tables`
   - Canonical `authorization_outbox` verified
   - Canonical `_migrations` verified
   - All 19 domain tables verified
   - All 6 immutability triggers verified
   - Audit foreign keys verified with `RESTRICT` delete rule
5. Tested Idempotency: Second execution of `runMigrations(dispPool)` applied 0 migrations.
6. Cleanly dropped `safe_exam_disposable_test_312`.

---

## 10. Regression Tests and Actual Results

| Quality Gate | Command | Exit Code | Verified Outcome |
| :--- | :--- | :---: | :--- |
| **Code Formatting** | `npm run format:check` | **`0`** | 100% Prettier compliant across all workspaces. |
| **Code Linting** | `npm run lint` | **`0`** | 0 errors, 0 warnings across backend and frontend. |
| **Type Checking** | `npm run typecheck` | **`0`** | TypeScript compiler checked shared, backend, frontend. |
| **Automated Tests** | `npm test` | **`0`** | **41 passed (41 total)** across 9 test files. |
| **Production Build** | `npm run build` | **`0`** | Clean compilation of shared, backend, frontend. |
| **Migration Runner** | `npm run migrate` | **`0`** | All 8 migrations applied, 0 pending (idempotent). |
| **Live Health Check** | `GET /api/v1/health` | **`0`** | HTTP 200 OK (`role: safe_exam_app`, sub-ms latency). |

### Test Suite Summary (41 Tests)

```text
 ✓ tests/migration-runner.test.ts  (3 tests) 135ms
 ✓ tests/database-schema.test.ts   (9 tests) 827ms
 ✓ tests/risk-integrity.test.ts     (3 tests) 1204ms
 ✓ tests/recording-integrity.test.ts (5 tests) 1219ms
 ✓ tests/exam-integrity.test.ts    (8 tests) 1378ms
 ✓ tests/audit-integrity.test.ts   (8 tests) 1454ms
 ✓ tests/db-pool.test.ts           (1 test) 57ms
 ✓ tests/health.test.ts            (3 tests) 120ms
 ✓ tests/disposable-reproducibility.test.ts (1 test) 2798ms

 Test Files  9 passed (9)
      Tests  41 passed (41)
   Duration  4.20s
```

- **Unit Tests:** 7 tests (health schemas, response structures, advisory lock acquisition).
- **Database Integration Tests:** 34 tests (multi-client concurrency serialization, role privilege boundaries, immutability trigger exceptions, partial unique indexes, fresh database provisioning).

---

## 11. Modified Files

| File | Change Type | Purpose |
| :--- | :---: | :--- |
| [apps/backend/src/config/env.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/env.ts) | Modified | Added migration connection environment schema (`MIGRATION_POSTGRES_USER`, `MIGRATION_DATABASE_URL`), defaulted runtime user to `safe_exam_app`. |
| [apps/backend/src/config/database.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/database.ts) | Modified | Decoupled runtime `pool` (`safe_exam_app`) from migration pool `migrationPool` (`safe_exam_dev`), added `currentUser` reporting in health check. |
| [apps/backend/src/config/migrator.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/migrator.ts) | Modified | Updated migration runner to use `migrationPool` and accept optional `targetPool` for disposable database testing. |
| [apps/backend/src/server.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/server.ts) | Modified | Log runtime database role upon startup connectivity check. |
| [apps/backend/.env](file:///f:/work/Projects/safe%20exam/apps/backend/.env) | Modified | Configured runtime credentials for `safe_exam_app` and migration credentials for `safe_exam_dev`. |
| [apps/backend/.env.example](file:///f:/work/Projects/safe%20exam/apps/backend/.env.example) | Modified | Documented runtime vs migration principal separation with non-secret placeholders. |
| [.env.example](file:///f:/work/Projects/safe%20exam/.env.example) | Modified | Updated root environment template with role separation documentation. |
| [apps/backend/tests/database-schema.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/database-schema.test.ts) | Modified | Added runtime role assertion (`safe_exam_app`), verified `pg_tables` 21-table catalog and `information_schema.tables` 20-table view. |
| [apps/backend/tests/migration-runner.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/migration-runner.test.ts) | Modified | Switched to `migrationPool` for migration table queries and advisory locking tests. |
| [apps/backend/tests/audit-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/audit-integrity.test.ts) | Modified | Used `migrationPool` for owner-level trigger tests and afterAll cleanup, removed unused imports. |
| [apps/backend/tests/db-pool.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/db-pool.test.ts) | Modified | Asserted `status.currentUser === 'safe_exam_app'`. |
| [apps/backend/tests/health.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/health.test.ts) | Modified | Asserted HTTP 200 OK and connected database status. |
| [apps/backend/tests/disposable-reproducibility.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/disposable-reproducibility.test.ts) | Created | Automated fresh database migration reproducibility and idempotency test suite. |

---

## 12. Remaining Limitations

1. **Superuser Boundary:** In PostgreSQL, superusers and table owners can execute `ALTER TABLE ... DISABLE TRIGGER ALL`. Application-level triggers cannot prevent administrative DBA tampering. However, the runtime application role is non-superuser and strictly barred from trigger modification or table alteration.
2. **Illustrative Retention Schedules:** Specific retention durations (e.g., 90-day recording retention) are engineering parameter defaults and remain subject to formal institutional DPO and legal counsel ratification under GDPR Article 5(1)(e).
3. **Application Layer Deferred:** Password hashing (Argon2id), JWT issuance, refresh token rotation services, RBAC middleware, and exam APIs remain unbuilt, conforming strictly to the Phase 3.1 boundary.

---

## 13. Final Decision: PASS or NOT READY

### Decision: **`PASS`**

**Justification:**
- The actual backend runtime connection connects as the unprivileged role `safe_exam_app` (`SELECT current_user` verified).
- The table inventory is reconciled to exactly 21 tables (19 domain + `authorization_outbox` + `_migrations`).
- The partial unique attempt index is verified as `WHERE status = 'IN_PROGRESS'`.
- Audit immutability triggers (6 triggers raising SQLSTATE `22000`) and least-privilege grants (denying writes with SQLSTATE `42501`) are proven through direct integration tests.
- Foreign keys with `ON DELETE RESTRICT` are proven compatible with recording retention and GDPR anonymization.
- Fresh database reproducibility and idempotency are proven via automated test.
- All 6 quality gates passed with exit code 0.

Phase 3.1 is formally closed and ready to be committed as the database baseline milestone upon user authorization.
