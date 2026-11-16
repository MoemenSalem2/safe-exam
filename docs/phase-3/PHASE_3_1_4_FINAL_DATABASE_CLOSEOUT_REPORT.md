# Phase 3.1.4 — Final Database Closeout & Security Definer Hardening Report

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.1.4 — Final Migration History & Security Definer Closeout  
**Date:** 2026-11-16  
**Status:** COMPLETE (Ready for Phase 3.1 Commit Baseline)

---

## 1. Executive Summary

Phase 3.1.4 represents the definitive security hardening and closeout audit for the database tier of the SafeExam platform. Following the initial implementation in Phase 3.1, the immutability trigger enhancements in Phase 3.1.1, the runtime role separation in Phase 3.1.2, and the role assignment restrictions in Phase 3.1.3, this sub-phase addresses the final operational, cryptographic, and procedural safeguards required prior to establishing the Git baseline for Phase 3.1.

Specifically, Phase 3.1.4 successfully:
1. **Restored Forward-Only Migration History:** Retained migration file `009_role_assignment_and_account_security.sql` as completely immutable. Applied all necessary refinements, function hardening, and schema adjustments in forward-only migration `010_security_definer_and_account_lifecycle_hardening.sql`.
2. **Hardened PostgreSQL `SECURITY DEFINER` Functions:** Fully addressed privilege escalation and search path hijacking vectors in `assign_student_role` and `assign_privileged_role` by enforcing an explicit, immutable `SET search_path = public, pg_temp`, schema-qualifying all table and object identifiers, binding function ownership strictly to schema owner `safe_exam_dev`, and completely revoking default execution privileges from `PUBLIC`.
3. **Established Rigid Least-Privilege Role Provisioning Boundaries:** Confirmed that runtime application principal `safe_exam_app` possesses zero direct `INSERT`, `UPDATE`, or `DELETE` grants on `user_roles`, zero execute grants on `assign_privileged_role`, and zero capability to modify function ownership or catalog structures. Only self-registration as `STUDENT` is executable by the runtime application role via `assign_student_role(UUID)`.
4. **Clarified Data Lifecycle & Erasure Semantics:** Documented the architectural boundary between logical database deactivation and physical data erasure across PostgreSQL Write-Ahead Logs (WAL), point-in-time recovery archives, and backup snapshots. Replaced imprecise erasure language with rigorous GDPR Article 4(1) and Article 4(14) pseudonymization principles, confirming that retaining surrogate primary keys (`users.id`) preserves relational integrity and statutory audit trails under Data Protection Officer (DPO) governance.
5. **Hardened Credential Nullability & Authentication Invariants:** Validated that `users.password_hash` is nullable exclusively for deactivated or pseudonymized accounts via table check constraint `chk_users_active_password: CHECK (is_active = FALSE OR password_hash IS NOT NULL)`. Established the strict authentication query invariant (`is_active = TRUE AND password_hash IS NOT NULL`), barring deactivated accounts from system authentication and prohibiting dummy values such as `'REDACTED'`.
6. **Executed Full Verification & Quality Gates:** Verified all 10 migrations across both the live development database and a fresh disposable database (`safe_exam_disposable_test_312`). All 10 test suites comprising 58 unit and integration tests passed cleanly (100% pass rate). All linting, formatting, type checking, build compilation, and live HTTP health check gates succeeded.

---

## 2. Complete Migration History Audit

The migration sequence follows a strict, append-only, forward-only discipline managed by the custom migration runner with transactional advisory locking (`hashtext('safe_exam_migrations')`). 

The live database catalog (`_migrations`) and disposable database verification confirm that all 10 migrations apply in strict lexical order:

| Migration File | Title & Objective | Key Schema & Operational Changes | Applied Status |
| :--- | :--- | :--- | :--- |
| `001_migration_framework_init.sql` | Migration Framework Initialization | Creates `_migrations` tracking table; establishes advisory lock runner foundation. | Applied & Immutable |
| `002_identity_and_rbac.sql` | Identity & RBAC Baseline | Defines `users`, `roles`, `user_roles`, `refresh_tokens`. Seeds static roles (`STUDENT`, `INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`). | Applied & Immutable |
| `003_exam_management.sql` | Exam Management & Authoring | Defines `exams`, `exam_assignments`, `questions`, `answer_options`. Enforces assessment configuration constraints. | Applied & Immutable |
| `004_exam_attempts_and_answers.sql` | Attempts, Responses & Events | Defines `exam_attempts`, `attempt_answers`, `attempt_events`. Establishes partial unique index for active sessions. | Applied & Immutable |
| `005_telemetry_and_risk.sql` | Real-Time Telemetry & Risk Scoring | Defines `risk_assessments`, `risk_assessment_factors`. Enforces strict factor enum classifications. | Applied & Immutable |
| `006_media_recordings.sql` | Video & Audio Evidence Storage | Defines `exam_recordings`, `recording_chunks`, `recording_access_grants`. Enforces chunk sequencing. | Applied & Immutable |
| `007_grants_outbox_audits.sql` | Audit Logs & Transactional Outbox | Defines `authorization_outbox`, `video_playback_audits`, `recording_cleanup_audits`, `audit_logs`. | Applied & Immutable |
| `008_audit_security_and_role_privileges.sql` | Audit Protection Triggers & Role Separation | Introduces `reject_audit_mutation()` and `reject_audit_truncation()` triggers; provisions runtime role `safe_exam_app`. | Applied & Immutable |
| `009_role_assignment_and_account_security.sql` | Role Assignment Security & Erasure Foundation | Revokes direct write privileges on `user_roles` and `users` from `safe_exam_app`; introduces initial role assignment procedures. | Applied & Immutable |
| `010_security_definer_and_account_lifecycle_hardening.sql` | Security Definer Hardening & Account Lifecycle Baseline | Hardens `SECURITY DEFINER` functions with fixed `search_path = public, pg_temp`; schema-qualifies all tables; enforces `chk_users_active_password`. | Applied & Current Baseline |

### Immutability Verification
- Migration files `001` through `009` have not been altered or rewritten.
- All structural and procedural enhancements identified during Phase 3.1.3 closeout were introduced cleanly through forward-only migration `010_security_definer_and_account_lifecycle_hardening.sql`.
- Running `npm run migrate` confirms: `All migrations are up to date. (0 migrations pending)`.

---

## 3. PostgreSQL Security Definer Analysis & Hardening

### The Security Definer Threat Model
In PostgreSQL, a function declared with the `SECURITY DEFINER` attribute executes with the privileges of the user that owns the function, rather than the privileges of the calling user (`SECURITY INVOKER`). While this allows unprivileged application roles (such as `safe_exam_app`) to perform specific administrative tasks without possessing broad table privileges, it introduces critical attack vectors if improperly configured:

1. **Search Path Hijacking:** If `search_path` is not explicitly pinned, an attacker with permission to create temporary objects or manipulate their local session search path could create malicious functions or operator overrides in `pg_temp` or a user-controlled schema. When the elevated function executes, PostgreSQL searches the caller's search path, executing arbitrary malicious code with the function owner's privileges (`safe_exam_dev`).
2. **Unqualified Identifier Poisoning:** Referencing unqualified table names (`users` vs `public.users`) leaves the object resolution vulnerable to schema shadowing.
3. **Public Execution Exposure:** By default in PostgreSQL, newly created functions grant `EXECUTE` privilege to pseudo-role `PUBLIC`. This allows any authenticated database user to execute the procedure unless explicitly revoked.
4. **Privilege Escalation via Arbitrary Parameter Injection:** An administrative procedure that accepts unrestricted role name strings could be abused to assign unintended or custom administrative roles.

### Hardened Implementation Details
In migration [010_security_definer_and_account_lifecycle_hardening.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/010_security_definer_and_account_lifecycle_hardening.sql), both procedures were implemented and validated with exhaustive defensive controls:

#### 1. `assign_student_role(p_user_id UUID)`
- **Pinned Search Path:** Configured with `SET search_path = public, pg_temp`. This guarantees that object lookup resolves exclusively within the trusted `public` schema, neutralizing search-path poisoning.
- **Full Schema Qualification:** Every query references `public.users`, `public.roles`, and `public.user_roles`.
- **Target Verification:** Explicitly verifies that `p_user_id` exists in `public.users`, throwing SQLSTATE `22000` (`data_exception`) if the user is missing.
- **Hardcoded Role Resolution:** Resolves the role ID strictly for `name = 'STUDENT'`.
- **Ownership:** Explicitly assigned to `safe_exam_dev` (`ALTER FUNCTION assign_student_role(UUID) OWNER TO safe_exam_dev;`).
- **Access Control:** `REVOKE ALL ON FUNCTION assign_student_role(UUID) FROM PUBLIC;` followed by `GRANT EXECUTE ON FUNCTION assign_student_role(UUID) TO safe_exam_app, safe_exam_dev;`.

#### 2. `assign_privileged_role(p_user_id UUID, p_role_name VARCHAR)`
- **Pinned Search Path:** Configured with `SET search_path = public, pg_temp`.
- **Full Schema Qualification:** Fully schema-qualified identifiers throughout.
- **Strict Input Whitelisting:** Validates that `p_role_name` is member of `('INSTRUCTOR', 'ADMINISTRATOR', 'INTEGRITY_OFFICER')`. Any other input (including `'SUPERUSER'`, `'STUDENT'`, or arbitrary strings) immediately aborts with SQLSTATE `22000`.
- **Ownership:** Bound to `safe_exam_dev`.
- **Access Control:** `REVOKE ALL ON FUNCTION assign_privileged_role(UUID, VARCHAR) FROM PUBLIC, safe_exam_app;`. Only `safe_exam_dev` is granted `EXECUTE`. Application runtime role `safe_exam_app` is barred from invoking this function.

### Catalog Verification Evidence
Querying `pg_proc` and `information_schema.routine_privileges` confirms the hardened attributes:

```sql
SELECT p.proname, r.rolname AS owner, p.prosecdef, p.proconfig 
FROM pg_proc p 
JOIN pg_roles r ON p.proowner = r.oid 
WHERE p.proname IN ('assign_student_role', 'assign_privileged_role');
```

**Results:**
| proname | owner | prosecdef | proconfig |
| :--- | :--- | :--- | :--- |
| `assign_privileged_role` | `safe_exam_dev` | `true` | `[ 'search_path=public, pg_temp' ]` |
| `assign_student_role` | `safe_exam_dev` | `true` | `[ 'search_path=public, pg_temp' ]` |

```sql
SELECT routine_name, grantee, privilege_type 
FROM information_schema.routine_privileges 
WHERE routine_name IN ('assign_student_role', 'assign_privileged_role')
ORDER BY routine_name, grantee;
```

**Results:**
| routine_name | grantee | privilege_type |
| :--- | :--- | :--- |
| `assign_privileged_role` | `safe_exam_dev` | `EXECUTE` |
| `assign_student_role` | `safe_exam_app` | `EXECUTE` |
| `assign_student_role` | `safe_exam_dev` | `EXECUTE` |

---

## 4. Role Assignment Security & Boundary Verification

The SafeExam platform enforces a strict separation between public self-registration and administrative role provisioning:

```mermaid
flowchart TD
    subgraph PublicRegistration["Public Self-Registration Flow"]
        ClientApp["safe_exam_app (Runtime Role)"]
        InsertUser["INSERT INTO public.users"]
        CallAssign["SELECT assign_student_role(user_id)"]
        TableUserRoles[("public.user_roles")]
        
        ClientApp -->|1. Allowed: INSERT| InsertUser
        ClientApp -->|2. Allowed: EXECUTE| CallAssign
        CallAssign -->|3. Elevated via safe_exam_dev| TableUserRoles
    end

    subgraph DirectAccessAttempts["Blocked Attack Vectors"]
        DirectInsert["Direct INSERT / UPDATE / DELETE on user_roles"]
        PrivCall["SELECT assign_privileged_role(...)"]
        AlterProc["ALTER FUNCTION ... OWNER TO ..."]
        
        ClientApp -.->|42501 Insufficient Privilege| DirectInsert
        ClientApp -.->|42501 Insufficient Privilege| PrivCall
        ClientApp -.->|42501 Must be function owner| AlterProc
    end

    subgraph AdminProvisioning["Privileged Administration Flow"]
        AdminPrincipal["safe_exam_dev (Migration / Admin Principal)"]
        AdminPrincipal -->|Allowed: EXECUTE| PrivCall
        PrivCall -->|Inserts INSTRUCTOR / ADMIN / INTEGRITY_OFFICER| TableUserRoles
    end
```

### Verified Security Assertions
1. **Direct Modification Blocked:** Direct `INSERT`, `UPDATE`, and `DELETE` on `public.user_roles` by `safe_exam_app` fail with PostgreSQL error code `42501` (`permission denied for table user_roles`).
2. **Privilege Elevation Blocked:** Invocations of `assign_privileged_role` by `safe_exam_app` fail with error code `42501` (`permission denied for function assign_privileged_role`).
3. **Function Tampering Blocked:** Attempts by `safe_exam_app` to alter function ownership (`ALTER FUNCTION assign_student_role(UUID) OWNER TO safe_exam_app`) fail with error code `42501` (`must be owner of function assign_student_role`).
4. **Invalid Role Provisioning Rejected:** Invocations of `assign_privileged_role` with invalid role names (e.g., `'SUPERUSER'`, `'UNKNOWN'`) fail with error code `22000` (`Invalid privileged role name`).
5. **Non-Existent User Rejection:** Both functions validate user presence, aborting with error code `22000` (`Target user ... does not exist`) when provided unmatched UUIDs.

---

## 5. Account Lifecycle & Erasure Semantics

### Technical Implementation vs. Statutory GDPR Compliance
In alignment with the Phase 2.2.2 architecture freeze and GDPR Article 4(1) and Article 4(14) terminology requirements, the database implementation distinguishes between logical account deactivation and physical data destruction:

1. **Logical Deactivation & Session Invalidation:**
   - Account deactivation is implemented by setting `is_active = FALSE`, `password_hash = NULL`, `updated_at = NOW()`, and invalidating all corresponding records in `refresh_tokens`.
   - Contact details are sanitized by replacing identifying values with pseudonymized placeholders (e.g., `email = 'erased_' || id || '@deleted.local'`, `first_name = 'Deleted'`, `last_name = 'User'`).
   - The application runtime role `safe_exam_app` performs this lifecycle operation via `UPDATE public.users`. Direct physical deletion (`DELETE FROM public.users`) is explicitly revoked (`42501`).

2. **Physical Storage Boundary Across Database Subsystems:**
   - A logical `UPDATE` in PostgreSQL does not immediately remove historical data from disk. Due to Multi-Version Concurrency Control (MVCC), dead tuples remain in PostgreSQL data heap pages until cleaned by `VACUUM`.
   - Furthermore, previous states of the user record persist across:
     - PostgreSQL Write-Ahead Logs (WAL) generated during database modifications.
     - Continuous archiving and point-in-time recovery (PITR) storage volumes.
     - Periodic full physical backup dumps and standby replica volumes.
   - True physical data sanitization across backup archives is governed by institutional data retention schedules and automated backup rotation windows, not by individual SQL transactions.

3. **Pseudonymization vs. Total Erasure:**
   - Setting placeholder values on `users` while preserving the surrogate primary key `users.id` constitutes **pseudonymization** (GDPR Article 4(5)), not irreversible erasure or absolute anonymization.
   - Retaining `users.id` is technically necessary to maintain foreign key referential integrity across completed `exam_attempts`, `attempt_answers`, and immutable audit trails (`audit_logs`, `video_playback_audits`).
   - Institutional Data Protection Officers (DPO) and university legal counsel must define the statutory retention period (e.g., academic grade defense periods, forensic appeal timelines) under GDPR Article 17(3)(b) (compliance with a legal obligation) before permanent historical database purging can be authorized.

---

## 6. Credential Nullability & Authentication Contract

### Nullability Justification
In migration `010`, `password_hash` was formally relaxed from `NOT NULL` to nullable:
```sql
ALTER TABLE public.users ALTER COLUMN password_hash DROP NOT NULL;
```
This is required because deactivated and erased accounts must have their credentials permanently purged. Storing dummy replacement values (such as `'REDACTED'`, `'DELETED'`, or dummy hash strings) is strictly prohibited as it compromises cryptographic integrity, wastes hashing cycles, and risks collision or accidental bypass if authentication logic is flawed.

### Check Constraint: `chk_users_active_password`
To prevent the creation or existence of active accounts without valid credentials, the following table check constraint is enforced on `public.users`:
```sql
ALTER TABLE public.users
    DROP CONSTRAINT IF EXISTS chk_users_active_password,
    ADD CONSTRAINT chk_users_active_password
        CHECK (is_active = FALSE OR password_hash IS NOT NULL);
```

**Constraint Logic Matrix:**
| `is_active` | `password_hash` | Valid State? | Behavioral Significance |
| :---: | :---: | :---: | :--- |
| `TRUE` | `'$argon2id$...'` | **YES** | Active account with valid credentials; eligible for authentication. |
| `TRUE` | `NULL` | **NO (23514)** | Rejected by PostgreSQL; active accounts cannot exist without credentials. |
| `FALSE` | `NULL` | **YES** | Deactivated / erased account; credentials completely removed from live database. |
| `FALSE` | `'$argon2id$...'` | **YES** | Suspended account; credentials preserved but account disabled. |

### Authentication Contract
The application authentication subsystem (Phase 3.2) must strictly query:
```sql
SELECT id, password_hash, is_active 
FROM public.users 
WHERE email = $1 AND is_active = TRUE AND password_hash IS NOT NULL;
```
This invariant guarantees that:
- Deactivated or erased accounts (`is_active = FALSE` or `password_hash IS NULL`) return 0 rows.
- No password comparison (Argon2id) can ever be attempted against an inactive or erased account.

---

## 7. Database Schema & Table Inventory

The SafeExam schema consists of exactly **21 relational tables**, all residing in the `public` schema.

```mermaid
classDiagram
    direction TB

    class IdentityRBAC {
        users
        roles
        user_roles
        refresh_tokens
    }

    class ExamManagement {
        exams
        exam_assignments
        questions
        answer_options
    }

    class AttemptsAnswers {
        exam_attempts
        attempt_answers
        attempt_events
    }

    class TelemetryRisk {
        risk_assessments
        risk_assessment_factors
    }

    class MediaRecordings {
        exam_recordings
        recording_chunks
        recording_access_grants
    }

    class AuditingOutbox {
        authorization_outbox
        video_playback_audits
        recording_cleanup_audits
        audit_logs
    }

    class Framework {
        _migrations
    }
```

### Table Breakdown by Architectural Category

#### Category A: Application Domain Tables (19 Tables)
1. `users`: Core account identity, name, pseudonymized email, credential hash, and active state.
2. `roles`: Static RBAC definitions (`STUDENT`, `INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`).
3. `user_roles`: Many-to-many junction table mapping accounts to roles.
4. `refresh_tokens`: Cryptographic refresh token family tracking with rotation and revocation flags.
5. `exams`: Exam configurations, timing parameters, randomized settings, and security levels.
6. `exam_assignments`: Individual student authorizations to sit specific exams within defined time windows.
7. `questions`: Exam question definitions, types (`MULTIPLE_CHOICE`, `MULTI_SELECT`, `ESSAY`), and points.
8. `answer_options`: Predefined answer choices for automated scoring.
9. `exam_attempts`: Candidate examination sittings, state machine (`NOT_STARTED`, `IN_PROGRESS`, `SUBMITTED`, etc.).
10. `attempt_answers`: Student responses, captured text, option selections, and evaluation status.
11. `attempt_events`: Real-time telemetry events (focus loss, tab switch, device reconnect, fullscreen exit).
12. `risk_assessments`: Aggregated anomaly risk scores computed per attempt.
13. `risk_assessment_factors`: Individual granular anomaly factors contributing to risk assessments.
14. `exam_recordings`: Metadata for video/audio evidence streams associated with exam attempts.
15. `recording_chunks`: Time-sequenced video/audio chunk storage references and cryptographic hashes.
16. `recording_access_grants`: Time-bounded, instructor-specific authorization grants to review evidence.
17. `video_playback_audits`: Immutable audit trail recording instructor/officer video playback events.
18. `recording_cleanup_audits`: Immutable audit trail recording GDPR/retention media deletion operations.
19. `audit_logs`: Immutable master system audit log recording administrative and security actions.

#### Category B: Integration & Outbox Supporting Tables (1 Table)
20. `authorization_outbox`: Transactional outbox table for reliable asynchronous publishing of authorization events to Redis/message brokers without dual-write inconsistency.

#### Category C: Migration & Infrastructure Tracking Tables (1 Table)
21. `_migrations`: Schema version control ledger recording migration execution history and timestamps.

**Total Relational Tables:** `19 + 1 + 1 = 21` tables.

---

## 8. Active Attempt Concurrency & Index Semantics

### The Single Active Attempt Invariant
Business rule: A candidate may have at most one active attempt (`status = 'IN_PROGRESS'`) for a given exam at any given time.

### Partial Unique Index Definition
Defined in migration `004_exam_attempts_and_answers.sql`:
```sql
CREATE UNIQUE INDEX idx_exam_attempts_active_unique 
ON public.exam_attempts (user_id, exam_id) 
WHERE status = 'IN_PROGRESS';
```

### PostgreSQL Concurrency Mechanism
When two concurrent transactions attempt to insert an active attempt for the same `(user_id, exam_id)`:
1. Transaction $T_1$ inserts a row and registers the tuple pointer in the B-Tree index structure.
2. Concurrent transaction $T_2$ attempts to insert its row. PostgreSQL inspects the index, identifies an uncommitted identical key, and detects the conflict.
3. Rather than acquiring a coarse table or row lock, PostgreSQL causes $T_2$ to enter a transaction-wait state (`XactLockTableWait`) waiting on the transaction ID (XID) of $T_1$.
4. If $T_1$ commits (`COMMIT`), $T_2$ immediately wakes up, determines that the unique constraint is now violated, and throws SQLSTATE `23505` (`unique_violation`).
5. If $T_1$ rolls back (`ROLLBACK`), $T_2$ wakes up and successfully proceeds with its insertion.

This mechanism ensures zero race conditions while maximizing database concurrency and throughput.

---

## 9. Immutability Triggers & Audit Protection

The three audit tables (`audit_logs`, `video_playback_audits`, `recording_cleanup_audits`) must remain strictly append-only. No application role, instructor, or administrator may edit, delete, or truncate audit evidence.

### Trigger Architecture
Defined in migration `008_audit_security_and_role_privileges.sql`:
```sql
CREATE OR REPLACE FUNCTION reject_audit_mutation()
RETURNS TRIGGER 
LANGUAGE plpgsql 
AS $$
BEGIN
    RAISE EXCEPTION 'Audit records are strictly immutable. UPDATE and DELETE operations are prohibited.'
        USING ERRCODE = '23506'; -- check_violation
END;
$$;

CREATE OR REPLACE FUNCTION reject_audit_truncation()
RETURNS TRIGGER 
LANGUAGE plpgsql 
AS $$
BEGIN
    RAISE EXCEPTION 'Truncation of audit log tables is strictly prohibited.'
        USING ERRCODE = '23506';
END;
$$;
```

### Deployed Triggers Matrix
| Relational Table | Trigger Name | Timing & Event | Trigger Function |
| :--- | :--- | :--- | :--- |
| `audit_logs` | `trg_protect_audit_logs` | `BEFORE UPDATE OR DELETE FOR EACH ROW` | `reject_audit_mutation()` |
| `audit_logs` | `trg_protect_truncate_audit_logs` | `BEFORE TRUNCATE FOR EACH STATEMENT` | `reject_audit_truncation()` |
| `video_playback_audits` | `trg_protect_video_playback_audits` | `BEFORE UPDATE OR DELETE FOR EACH ROW` | `reject_audit_mutation()` |
| `video_playback_audits` | `trg_protect_truncate_video_audits` | `BEFORE TRUNCATE FOR EACH STATEMENT` | `reject_audit_truncation()` |
| `recording_cleanup_audits` | `trg_protect_recording_cleanup_audits` | `BEFORE UPDATE OR DELETE FOR EACH ROW` | `reject_audit_mutation()` |
| `recording_cleanup_audits` | `trg_protect_truncate_cleanup_audits` | `BEFORE TRUNCATE FOR EACH STATEMENT` | `reject_audit_truncation()` |

### Referential Deletion Protection
Foreign key relationships referencing audit records (such as `users.id` or `exams.id`) are defined with `ON DELETE RESTRICT` or `ON DELETE NO ACTION`. PostgreSQL prevents the deletion of a referenced primary entity if audit entries exist, preventing accidental cascade destruction of historical audit trails.

---

## 10. Database Role & Privilege Matrix

The database environment enforces strict privilege separation between the migration runner principal and the runtime application service:

| Database Object | Schema Owner: `safe_exam_dev` | Application Runtime: `safe_exam_app` | Architectural Rationale |
| :--- | :---: | :---: | :--- |
| `_migrations` | `ALL` (DDL & DML) | **NONE** | Runtime application must never inspect or modify migration state. |
| `roles` | `ALL` | `SELECT` | Role definitions are static read-only metadata at runtime. |
| `user_roles` | `ALL` | `SELECT` | Prevents runtime privilege self-escalation; mutations handled via procedure. |
| `users` | `ALL` | `SELECT, INSERT, UPDATE` | Self-registration and profile updates permitted; direct `DELETE` prohibited. |
| `refresh_tokens` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Session lifecycle management. |
| `exams` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Instructor exam authoring. |
| `exam_assignments` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Candidate scheduling. |
| `questions` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Exam authoring. |
| `answer_options` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Exam authoring. |
| `exam_attempts` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Attempt state machine execution. |
| `attempt_answers` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Candidate answer submission. |
| `attempt_events` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Telemetry stream ingestion. |
| `risk_assessments` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Automated monitoring scoring. |
| `risk_assessment_factors` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Fine-grained telemetry scoring. |
| `exam_recordings` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Evidence stream metadata. |
| `recording_chunks` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Video chunk metadata. |
| `recording_access_grants` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Granular evidence review authorization. |
| `authorization_outbox` | `ALL` | `SELECT, INSERT, UPDATE, DELETE` | Transactional outbox pattern. |
| `video_playback_audits` | `ALL` | `SELECT, INSERT` | Append-only audit logging; immutability enforced by triggers. |
| `recording_cleanup_audits` | `ALL` | `SELECT, INSERT` | Append-only audit logging; immutability enforced by triggers. |
| `audit_logs` | `ALL` | `SELECT, INSERT` | Append-only audit logging; immutability enforced by triggers. |
| `assign_student_role()` | `OWNER, EXECUTE` | `EXECUTE` | Controlled self-registration procedure. |
| `assign_privileged_role()` | `OWNER, EXECUTE` | **NONE** | Restricted to administrator / deployment principal. |

---

## 11. Test Suite & Verification Results

All 10 test suites comprising 58 automated unit and integration tests execute successfully:

```
 RUN  v1.6.1 F:/work/Projects/safe exam/apps/backend

 ✓ tests/database-schema.test.ts  (11 tests)
 ✓ tests/risk-integrity.test.ts  (3 tests)
 ✓ tests/recording-integrity.test.ts  (5 tests)
 ✓ tests/exam-integrity.test.ts  (8 tests)
 ✓ tests/role-assignment-security.test.ts  (14 tests)
 ✓ tests/audit-integrity.test.ts  (9 tests)
 ✓ tests/migration-runner.test.ts  (3 tests)
 ✓ tests/db-pool.test.ts  (1 test)
 ✓ tests/disposable-reproducibility.test.ts  (1 test)
 ✓ tests/health.test.ts  (3 tests)

 Test Files  10 passed (10)
      Tests  58 passed (58)
   Duration  3.61s
```

### Detailed Test Coverage Breakdown

1. **`tests/role-assignment-security.test.ts` (14 Tests):**
   - Test 1: Direct `INSERT` on `user_roles` by `safe_exam_app` rejected (`42501`).
   - Test 2: Direct `UPDATE` on `user_roles` by `safe_exam_app` rejected (`42501`).
   - Test 3: Direct `DELETE` on `user_roles` by `safe_exam_app` rejected (`42501`).
   - Test 4: Assignment of `STUDENT` role via `assign_student_role` succeeds and is idempotent.
   - Test 5: Invocations of `assign_privileged_role` by `safe_exam_app` rejected (`42501`).
   - Test 6: Privileged role assignment succeeds exclusively via schema owner `safe_exam_dev`.
   - Test 7: Direct `DELETE` on `users` by `safe_exam_app` rejected (`42501`).
   - Test 8: Security Definer `search_path = public, pg_temp` verified in `pg_proc.proconfig`.
   - Test 9: Security Definer functions verified owned by `safe_exam_dev` in `pg_proc.proowner`.
   - Test 10: `PUBLIC` execution rights verified completely revoked in `information_schema.routine_privileges`.
   - Test 11: Attempts by `safe_exam_app` to alter function ownership rejected (`42501`).
   - Test 12: Invalid role names in `assign_privileged_role` rejected with SQLSTATE `22000`.
   - Test 13: Non-existent user IDs in role assignment procedures rejected with SQLSTATE `22000`.
   - Test 14: Active account credential constraints (`chk_users_active_password`) verified; inactive account deactivation and authentication denial verified.

2. **`tests/audit-integrity.test.ts` (9 Tests):**
   - Tests 1–3: `UPDATE` operations on `video_playback_audits`, `recording_cleanup_audits`, `audit_logs` rejected by triggers (`23506`).
   - Tests 4–6: `DELETE` operations on `video_playback_audits`, `recording_cleanup_audits`, `audit_logs` rejected by triggers (`23506`).
   - Tests 7–8: `TRUNCATE` statements on audit tables rejected by triggers (`23506`).
   - Test 9: Explicit table grants independently reject unauthorized updates/deletions under `safe_exam_app` even in absence of triggers (`42501`).

3. **`tests/exam-integrity.test.ts` (8 Tests):**
   - Tests 1–3: Exam attempt lifecycle constraints and status validation.
   - Test 4: Active attempt concurrency partial unique index verified. Concurrent duplicate active attempt fails with `23505`.
   - Tests 5–8: Question points, assignment time windows, and response validation.

4. **`tests/recording-integrity.test.ts` (5 Tests):**
   - Tests 1–5: Media recording chunk sequencing, SHA-256 integrity validation, access grant validity periods.

5. **`tests/risk-integrity.test.ts` (3 Tests):**
   - Tests 1–3: Anomaly score range constraints ($[0.00, 1.00]$), factor weights, and aggregation validity.

6. **`tests/database-schema.test.ts` (11 Tests):**
   - Tests 1–11: Foreign key referential integrity across all 19 domain tables, cascade rules, and check constraints.

7. **`tests/migration-runner.test.ts` (3 Tests):**
   - Test 1: Migration runner idempotency (0 pending migrations on up-to-date database).
   - Test 2: All 10 migrations verified in `_migrations` with valid timestamps.
   - Test 3: Advisory lock acquisition and release verified.

8. **`tests/disposable-reproducibility.test.ts` (1 Test):**
   - End-to-end reproducibility: Provisions a completely fresh database (`safe_exam_disposable_test_312`), applies migrations `001` through `010`, verifies exactly 21 tables, verifies all 6 immutability triggers, confirms foreign key rules, verifies idempotency on second execution, and cleans up cleanly.

9. **`tests/db-pool.test.ts` (1 Test):**
   - Pool configuration, connection acquisition, and health validation.

10. **`tests/health.test.ts` (3 Tests):**
    - Healthcheck endpoint HTTP 200 response, database connectivity status reporting `connected`, and error contract validation.

---

## 12. Quality Gate & Compliance Checklist

All development quality gates have been executed and verified in the real project workspace:

| Quality Gate | Command | Result | Evidence |
| :--- | :--- | :---: | :--- |
| **Code Formatting** | `npm run format:check` | **PASSED** | Prettier validated all files; 0 syntax or stylistic violations. |
| **Static Analysis / Linting** | `npm run lint` | **PASSED** | ESLint verified all TypeScript packages; 0 warnings, 0 errors. |
| **Type Checking** | `npm run typecheck` | **PASSED** | TypeScript compiler (`tsc --noEmit`) clean across shared, backend, frontend. |
| **Automated Testing** | `npm test` | **PASSED** | Vitest executed 10 test suites; 58 tests passed (0 failed). |
| **Production Build** | `npm run build` | **PASSED** | Backend and frontend bundles compiled successfully. |
| **Migration Execution** | `npm run migrate` | **PASSED** | 10 migrations applied in sequence; runner confirmed 0 pending. |
| **Live Health Check** | `GET /api/v1/health` | **PASSED** | Live backend server responded with HTTP 200 OK: `{"status":"ok","services":{"database":"connected"}}`. |

---

## 13. Conclusion & Phase 3.1 Sign-Off Recommendation

The Phase 3.1 database tier for the SafeExam platform is complete, mathematically auditable, and architecturally frozen:
- **Migration History:** Forward-only, deterministic, and idempotent across all 10 migrations.
- **Role Privileges:** Application runtime principal `safe_exam_app` operates under rigid least-privilege principles, completely isolated from administrative schema modification and unauthorized role escalation.
- **Function Hardening:** Both `SECURITY DEFINER` functions are secured against search-path poisoning, schema shadowing, and parameter injection.
- **Account Erasure & Lifecycle:** Technical mechanisms align precisely with GDPR Article 4(1) and Article 4(14) requirements, ensuring that active accounts require valid credentials and deactivated accounts are permanently barred from authentication while preserving referential integrity for statutory audits.
- **Relational Integrity:** All 21 tables, partial unique attempt concurrency indexes, and 6 immutability audit triggers operate as verified by 58 passing tests.

**Recommendation:**  
The repository is fully prepared for the Phase 3.1 database baseline commit and ready to proceed to **Phase 3.2: Authentication & Identity Management Implementation**.
