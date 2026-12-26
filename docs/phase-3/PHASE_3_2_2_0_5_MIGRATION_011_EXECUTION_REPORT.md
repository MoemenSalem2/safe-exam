# Phase 3.2.2.0.5 — Migration 011 Execution & Database Verification Report

**Project Title:** SafeExam — Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.2.2.0.5 — Migration 011 Creation, Execution & Database Verification  
**Role:** Senior PostgreSQL Database Engineer & Application Security Engineer  
**Date:** 2026-11-17  
**Execution Status:** COMPLETE & FULLY VERIFIED  
**Database Readiness Verdict:** **PRODUCTION-READY FOR MFA APPLICATION IMPLEMENTATION (PHASE 3.2.2.1)**

---

## 1. Migration 011 SQL Summary

Migration 011 establishes the forward-only, fail-fast database foundation for Multi-Factor Authentication (MFA) within the SafeExam platform. The DDL script is located at:
`[011_multi_factor_authentication.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/011_multi_factor_authentication.sql)`

The migration applies strict relational invariants, cryptographic constraints, and least-privilege security boundaries across three main areas:

### 1.1 `public.users` Table Hardening
- **`mfa_pending_secret VARCHAR(128) NULL`**: Stores the AES-256-GCM encrypted TOTP secret during the 10-minute setup and verification window.
- **`mfa_pending_expires_at TIMESTAMPTZ NULL`**: Enforces strict time-to-live for unconfirmed TOTP setup attempts.
- **`last_totp_step BIGINT NULL`**: Enforces time-step monotonicity ($S > \text{last\_totp\_step}$) to eliminate replay attacks across drift windows.
- **`mfa_secret VARCHAR(128) NULL`**: Retained from Migration 002 for confirmed, active TOTP secrets.
- **`chk_users_mfa_consistency`**:
  ```sql
  CHECK ((mfa_enabled = FALSE AND mfa_secret IS NULL) OR 
         (mfa_enabled = TRUE AND mfa_secret IS NOT NULL))
  ```
- **`chk_users_inactive_mfa_prohibited`**:
  ```sql
  CHECK (is_active = TRUE OR 
         (mfa_enabled = FALSE AND mfa_pending_secret IS NULL AND mfa_pending_expires_at IS NULL))
  ```
- **`chk_users_mfa_pending_consistency`**:
  ```sql
  CHECK ((mfa_pending_secret IS NULL AND mfa_pending_expires_at IS NULL) OR 
         (mfa_pending_secret IS NOT NULL AND mfa_pending_expires_at IS NOT NULL))
  ```
- **`chk_users_last_totp_step_non_negative`**:
  ```sql
  CHECK (last_totp_step IS NULL OR last_totp_step >= 0)
  ```

### 1.2 `public.mfa_login_challenges` Table Creation
- **`id UUID PRIMARY KEY DEFAULT gen_random_uuid()`**: Unique challenge identifier.
- **`user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`**: Bound to parent account.
- **`token_version_at_issue BIGINT NOT NULL`**: Enforces immediate challenge invalidation upon credential changes or global sign-out.
- **`challenge_hash VARCHAR(128) NOT NULL UNIQUE`**: SHA-256 hash of the challenge token, preventing token exposure in database logs or snapshots.
- **`ip_address INET NOT NULL`**: Origin IP address recorded for audit logging and IP-binding verification.
- **`user_agent VARCHAR(500) NULL`**: Truncated client user agent header.
- **`attempts SMALLINT NOT NULL DEFAULT 0`**: Non-rollback failed-attempt counter.
- **`max_attempts SMALLINT NOT NULL DEFAULT 5`**: Hard cap on failed attempts before lockout.
- **`is_consumed BOOLEAN NOT NULL DEFAULT FALSE`**: Single-use lifecycle indicator.
- **`consumed_at TIMESTAMPTZ NULL`**: Timestamp of challenge consumption.
- **`expires_at TIMESTAMPTZ NOT NULL`**: Strict 5-minute absolute expiration.
- **`created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`**: Audit creation timestamp.
- **Check Constraints**:
  - `chk_mfa_challenge_attempts`: `CHECK (attempts >= 0 AND attempts <= max_attempts)`
  - `chk_mfa_challenge_max_attempts`: `CHECK (max_attempts > 0 AND max_attempts <= 10)`
  - `chk_mfa_challenge_consumed`: `CHECK ((is_consumed = FALSE AND consumed_at IS NULL) OR (is_consumed = TRUE AND consumed_at IS NOT NULL))`
  - `chk_mfa_challenge_exhausted`: `CHECK (attempts < max_attempts OR is_consumed = TRUE)`
  - `chk_mfa_challenge_lifetime`: `CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '5 minutes')`
- **Performance Indexes**:
  - `idx_mfa_login_challenges_user` on `(user_id)`
  - `idx_mfa_login_challenges_user_created` on `(user_id, created_at)`
  - `idx_mfa_login_challenges_expiry` partial btree on `(expires_at) WHERE is_consumed = FALSE`

### 1.3 `public.mfa_recovery_codes` Table Creation
- **`id UUID PRIMARY KEY DEFAULT gen_random_uuid()`**: Unique row identifier.
- **`user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE`**: Bound to account.
- **`batch_id UUID NOT NULL`**: Identifies code generation batch for all-or-nothing invalidation upon regeneration.
- **`code_selector VARCHAR(4) NOT NULL`**: 4-character Crockford Base32 public selector (20 bits entropy) for single-record index lookups.
- **`code_hash VARCHAR(255) NOT NULL`**: Argon2id hash of the 12-character secret suffix (60 bits secret entropy).
- **`is_used BOOLEAN NOT NULL DEFAULT FALSE`**: Single-use flag.
- **`used_at TIMESTAMPTZ NULL`**: Timestamp of single-use consumption.
- **`created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`**: Generation timestamp.
- **Check & Unique Constraints**:
  - `uq_mfa_recovery_user_selector`: `UNIQUE (user_id, code_selector)`
  - `chk_mfa_recovery_code_selector`: `CHECK (code_selector ~ '^[0-9A-HJKMNP-TV-Z]{4}$')` (strictly enforces 32 Crockford Base32 symbols, excluding `I`, `L`, `O`, `U`).
  - `chk_mfa_recovery_codes_used`: `CHECK ((is_used = FALSE AND used_at IS NULL) OR (is_used = TRUE AND used_at IS NOT NULL))`
- **Performance Index**:
  - `idx_mfa_recovery_user_unused` partial btree on `(user_id) WHERE is_used = FALSE`

### 1.4 Least-Privilege Grants & Hardening
- **DML Granted to `safe_exam_app`**: `SELECT, INSERT, UPDATE, DELETE` on `mfa_login_challenges` and `mfa_recovery_codes`.
- **Destructive DDL/TRUNCATE Revoked**: Explicitly revoked `TRUNCATE` on both tables from `safe_exam_app` and `PUBLIC`.
- **PUBLIC Permissions Revoked**: `REVOKE ALL ON public.mfa_login_challenges FROM PUBLIC;` and `REVOKE ALL ON public.mfa_recovery_codes FROM PUBLIC;`.

---

## 2. Files Created and Changed

| File Path | Status | Purpose |
| :--- | :--- | :--- |
| `[011_multi_factor_authentication.sql](file:///f:/work/Projects/safe%20exam/apps/backend/migrations/011_multi_factor_authentication.sql)` | Created | Approved forward-only fail-fast Migration 011 DDL |
| `[mfa-database-security.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/mfa-database-security.test.ts)` | Created | Dedicated 33-test integration suite covering all MFA check constraints, unique constraints, foreign keys, cascades, and role privileges |
| `[PHASE_3_2_2_0_5_MIGRATION_011_EXECUTION_REPORT.md](file:///f:/work/Projects/safe%20exam/docs/phase-3/PHASE_3_2_2_0_5_MIGRATION_011_EXECUTION_REPORT.md)` | Created | Definitive 18-section execution and verification report |
| `[PHASE_3_2_2_0_MFA_ARCHITECTURE_AND_SCHEMA_ASSESSMENT.md](file:///f:/work/Projects/safe%20exam/docs/phase-3/PHASE_3_2_2_0_MFA_ARCHITECTURE_AND_SCHEMA_ASSESSMENT.md)` | Modified | Reconciled `chk_mfa_challenge_exhausted`, `chk_users_last_totp_step_non_negative`, `idx_mfa_login_challenges_user_created`, and realistic Argon2id adversary descriptions |
| `[disposable-reproducibility.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/disposable-reproducibility.test.ts)` | Modified | Updated migration assertions (11 migrations), table counts (23 tables), and added fresh-database Migration 011 object/grant verifications |
| `[database-schema.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/database-schema.test.ts)` | Modified | Reconciled table count (23 tables: 21 domain, 1 outbox, 1 migration), verified 4 new indexes and MFA check constraints |
| `[migration-runner.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/migration-runner.test.ts)` | Modified | Updated expected migration catalog count to 11 ordered files |
| `[auth.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/auth.test.ts)` | Modified | Reconciled MFA test seed record with non-null `mfa_secret` to conform to `chk_users_mfa_consistency` |
| `[.env](file:///f:/work/Projects/safe%20exam/.env)` | Modified | Reconciled `DATABASE_URL` runtime connection string to point to `safe_exam_app` role per `.env.example` |

---

## 3. Pre-Migration Database State

Prior to executing Migration 011, the development database (`safe_exam_db`) was audited to verify baseline integrity:

- **Target Database:** `safe_exam_db` on `127.0.0.1:5432`
- **Applied Migrations:** Exactly 10 migrations recorded in `_migrations` (`001_migration_framework_init.sql` through `010_security_definer_and_account_lifecycle_hardening.sql`).
- **Pending Migrations:** Exactly 0 migrations pending prior to creating Migration 011.
- **Physical Table Count:** Exactly 21 tables in the `public` schema (19 domain tables, 1 `authorization_outbox` table, 1 `_migrations` table).
- **Existing User Records:** 0 user rows in `public.users` (clean development state, guaranteeing zero constraint violations or row lock contention during schema modification).
- **Existing MFA Objects:** None. Columns `mfa_pending_secret`, `mfa_pending_expires_at`, `last_totp_step` did not exist on `users`. Tables `mfa_login_challenges` and `mfa_recovery_codes` did not exist.

---

## 4. Backup Evidence

In compliance with strict database administration practices, a full physical and logical SQL backup of `safe_exam_db` was captured prior to executing Migration 011.

- **Backup Artifact Path:** `C:\Users\Moemen\.gemini\antigravity\brain\5e0aa7bd-9aa5-4142-8257-2feedf476eef\scratch\backups\safe_exam_db_pre_011_backup.sql`
- **Timestamp:** 2026-11-17T16:20:00Z
- **File Size:** `60,025 bytes`
- **Backup Verification:** Confirmed complete table definitions, procedural functions (`assign_student_role`, `assign_privileged_role`), triggers, and privileges for all Phase 3.1 objects without truncation or error.

---

## 5. Existing Development Database Migration Result

Migration 011 was executed against `safe_exam_db` using the official migration runner:
```bash
npm run migrate --workspace=@safe-exam/backend
```

### Execution Console Output:
```text
Acquiring migration lock...
Lock acquired.
Running migrations from: F:\work\Projects\safe exam\apps\backend\migrations
Found 11 migration file(s).
Applying migration: 011_multi_factor_authentication.sql...
Successfully applied: 011_multi_factor_authentication.sql
Applied 1 migration(s) successfully.
Migration lock released.
```

### Verification Against `_migrations` Catalog Table:
```sql
SELECT id, name, applied_at FROM _migrations ORDER BY id ASC;
```

```json
[
  { "id": 1, "name": "001_migration_framework_init.sql", "applied_at": "2026-11-16T00:46:31.067Z" },
  { "id": 2, "name": "002_identity_and_rbac.sql", "applied_at": "2026-11-16T01:04:12.099Z" },
  { "id": 3, "name": "003_exam_management.sql", "applied_at": "2026-11-16T01:04:12.323Z" },
  { "id": 4, "name": "004_exam_attempts_and_answers.sql", "applied_at": "2026-11-16T01:04:12.558Z" },
  { "id": 5, "name": "005_telemetry_and_risk.sql", "applied_at": "2026-11-16T01:04:12.726Z" },
  { "id": 6, "name": "006_media_recordings.sql", "applied_at": "2026-11-16T01:04:12.918Z" },
  { "id": 7, "name": "007_grants_outbox_audits.sql", "applied_at": "2026-11-16T01:04:13.098Z" },
  { "id": 8, "name": "008_audit_security_and_role_privileges.sql", "applied_at": "2026-11-16T04:23:55.389Z" },
  { "id": 9, "name": "009_role_assignment_and_account_security.sql", "applied_at": "2026-11-16T05:31:57.142Z" },
  { "id": 10, "name": "010_security_definer_and_account_lifecycle_hardening.sql", "applied_at": "2026-11-16T05:51:32.184Z" },
  { "id": 11, "name": "011_multi_factor_authentication.sql", "applied_at": "2026-11-17T14:33:19.591Z" }
]
```

---

## 6. Fresh Database Migration Result

The migration lifecycle was verified on a clean, dynamically created disposable PostgreSQL database (`safe_exam_disposable_test_312`) via:
`[disposable-reproducibility.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/disposable-reproducibility.test.ts)`

### Verification Sequence:
1. `DROP DATABASE IF EXISTS safe_exam_disposable_test_312;`
2. `CREATE DATABASE safe_exam_disposable_test_312;`
3. Executed `runMigrations(dispPool)`: All 11 migrations applied sequentially (`appliedCount: 11`).
4. Verified exactly 23 tables created in `pg_tables`.
5. Verified all 6 audit immutability triggers active.
6. Verified `assign_student_role` and `assign_privileged_role` ownership (`safe_exam_dev`) and explicit `search_path=public, pg_temp`.
7. Verified Migration 011 columns, constraints, foreign keys, and indexes on the fresh database.
8. Verified runtime privileges for `safe_exam_app` (DML granted, `TRUNCATE` denied, `PUBLIC` denied).
9. Idempotency test: Re-ran `runMigrations(dispPool)` -> `appliedCount: 0`, `appliedFiles: []`.
10. Teardown: Successfully dropped `safe_exam_disposable_test_312`.

---

## 7. Schema Parity Comparison

A structural comparison between the updated development database (`safe_exam_db`) and the fresh disposable database confirmed **100% schema parity**:

| Metric | Baseline Development DB (`safe_exam_db`) | Fresh Disposable DB (`safe_exam_disposable_test_312`) | Parity Status |
| :--- | :--- | :--- | :--- |
| **Applied Migrations** | 11 | 11 | IDENTICAL |
| **Total Physical Tables** | 23 | 23 | IDENTICAL |
| **Domain Tables** | 21 | 21 | IDENTICAL |
| **Outbox Tables** | 1 (`authorization_outbox`) | 1 (`authorization_outbox`) | IDENTICAL |
| **Migration Tracking** | 1 (`_migrations`) | 1 (`_migrations`) | IDENTICAL |
| **`users` Table Columns** | 15 columns | 15 columns | IDENTICAL |
| **`mfa_login_challenges` Columns** | 12 columns | 12 columns | IDENTICAL |
| **`mfa_recovery_codes` Columns** | 8 columns | 8 columns | IDENTICAL |
| **Immutability Triggers** | 6 triggers | 6 triggers | IDENTICAL |
| **Foreign Key Cascade on MFA Tables** | `CASCADE` on delete of `user_id` | `CASCADE` on delete of `user_id` | IDENTICAL |
| **MFA Table Performance Indexes** | 4 indexes | 4 indexes | IDENTICAL |
| **Least-Privilege Grants** | DML only to `safe_exam_app` | DML only to `safe_exam_app` | IDENTICAL |

---

## 8. Constraint Verification

Every check constraint and unique constraint introduced in Migration 011 was verified against live PostgreSQL error states in `[mfa-database-security.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/mfa-database-security.test.ts)`:

### 8.1 `public.users` Constraints
| Constraint Name | Target Condition | Test Input / Boundary Condition | Observed SQLSTATE | Result |
| :--- | :--- | :--- | :--- | :--- |
| `chk_users_mfa_consistency` | `mfa_enabled = (mfa_secret IS NOT NULL)` | `mfa_enabled = TRUE, mfa_secret = NULL` | `23514` (check_violation) | PASS |
| `chk_users_mfa_consistency` | `mfa_enabled = (mfa_secret IS NOT NULL)` | `mfa_enabled = FALSE, mfa_secret = 'value'` | `23514` (check_violation) | PASS |
| `chk_users_inactive_mfa_prohibited` | Inactive accounts cannot retain MFA | `is_active = FALSE, mfa_enabled = TRUE` | `23514` (check_violation) | PASS |
| `chk_users_inactive_mfa_prohibited` | Inactive accounts cannot retain pending MFA | `is_active = FALSE, mfa_pending_secret = 'val'` | `23514` (check_violation) | PASS |
| `chk_users_mfa_pending_consistency` | Pending secret and expiry must co-exist | `mfa_pending_secret = 'val', expires = NULL` | `23514` (check_violation) | PASS |
| `chk_users_mfa_pending_consistency` | Pending secret and expiry must co-exist | `mfa_pending_secret = NULL, expires = NOW()` | `23514` (check_violation) | PASS |
| `chk_users_last_totp_step_non_negative` | TOTP step monotonicity baseline | `last_totp_step = -1` | `23514` (check_violation) | PASS |
| `chk_users_last_totp_step_non_negative` | Valid step values permitted | `last_totp_step = 0`, `58291048`, `NULL` | None (Success) | PASS |

### 8.2 `public.mfa_login_challenges` Constraints
| Constraint Name | Target Condition | Test Input / Boundary Condition | Observed SQLSTATE | Result |
| :--- | :--- | :--- | :--- | :--- |
| `chk_mfa_challenge_lifetime` | Lifetime $\le$ 5 minutes | `expires_at = created_at + 5m 1s` | `23514` (check_violation) | PASS |
| `chk_mfa_challenge_lifetime` | Expiry must be in future | `expires_at = created_at - 1s` | `23514` (check_violation) | PASS |
| `chk_mfa_challenge_attempts` | Attempts cannot exceed max | `attempts = 6, max_attempts = 5` | `23514` (check_violation) | PASS |
| `chk_mfa_challenge_attempts` | Non-negative attempts | `attempts = -1` | `23514` (check_violation) | PASS |
| `chk_mfa_challenge_max_attempts` | Upper limit on max attempts | `max_attempts = 11` | `23514` (check_violation) | PASS |
| `chk_mfa_challenge_max_attempts` | Lower limit on max attempts | `max_attempts = 0` | `23514` (check_violation) | PASS |
| `chk_mfa_challenge_exhausted` | Exhausted challenge must be consumed | `attempts = 5, max = 5, is_consumed = FALSE` | `23514` (check_violation) | PASS |
| `chk_mfa_challenge_exhausted` | Consumed exhausted challenge | `attempts = 5, max = 5, is_consumed = TRUE` | None (Success) | PASS |
| `chk_mfa_challenge_consumed` | Consumed requires timestamp | `is_consumed = TRUE, consumed_at = NULL` | `23514` (check_violation) | PASS |
| `chk_mfa_challenge_consumed` | Unconsumed requires null timestamp | `is_consumed = FALSE, consumed_at = NOW()` | `23514` (check_violation) | PASS |
| `uq_mfa_login_challenges_challenge_hash` | Unique challenge hash | Inserting duplicate SHA-256 hash | `23505` (unique_violation) | PASS |

### 8.3 `public.mfa_recovery_codes` Constraints
| Constraint Name | Target Condition | Test Input / Boundary Condition | Observed SQLSTATE | Result |
| :--- | :--- | :--- | :--- | :--- |
| `chk_mfa_recovery_code_selector` | Canonical Crockford Base32 alphabet | Selectors containing `0123`, `GHJK`, `WXYZ` | None (Success) | PASS |
| `chk_mfa_recovery_code_selector` | Excluded character `I` rejected | Selector: `'A1I2'` | `23514` (check_violation) | PASS |
| `chk_mfa_recovery_code_selector` | Excluded character `L` rejected | Selector: `'B3L4'` | `23514` (check_violation) | PASS |
| `chk_mfa_recovery_code_selector` | Excluded character `O` rejected | Selector: `'C5O6'` | `23514` (check_violation) | PASS |
| `chk_mfa_recovery_code_selector` | Excluded character `U` rejected | Selector: `'D7U8'` | `23514` (check_violation) | PASS |
| `chk_mfa_recovery_code_selector` | Lowercase letters rejected | Selector: `'abcd'` | `23514` (check_violation) | PASS |
| `chk_mfa_recovery_code_selector` | Non-alphanumerics rejected | Selectors: `'AB-C'`, `'AB 1'`, `'AB$C'` | `23514` (check_violation) | PASS |
| `chk_mfa_recovery_code_selector` | Length $< 4$ rejected | Selectors: `'A'`, `'AB'`, `'ABC'`, `''` | `23514` (check_violation) | PASS |
| `VARCHAR(4)` size boundary | Length $> 4$ rejected | Selector: `'ABCDE'` | `22001` (truncation) | PASS |
| `uq_mfa_recovery_user_selector` | Unique selector per user | Duplicate `(user_id, 'DP11')` | `23505` (unique_violation) | PASS |
| `chk_mfa_recovery_codes_used` | Used state requires timestamp | `is_used = TRUE, used_at = NULL` | `23514` (check_violation) | PASS |
| `chk_mfa_recovery_codes_used` | Unused state requires null timestamp | `is_used = FALSE, used_at = NOW()` | `23514` (check_violation) | PASS |

---

## 9. Index Verification

All performance and integrity indexes defined in Migration 011 were verified in the `pg_indexes` catalog:

```sql
SELECT tablename, indexname, indexdef 
FROM pg_indexes 
WHERE schemaname = 'public' 
  AND tablename IN ('mfa_login_challenges', 'mfa_recovery_codes')
ORDER BY tablename, indexname;
```

```json
[
  {
    "tablename": "mfa_login_challenges",
    "indexname": "idx_mfa_login_challenges_expiry",
    "indexdef": "CREATE INDEX idx_mfa_login_challenges_expiry ON public.mfa_login_challenges USING btree (expires_at) WHERE (is_consumed = false)"
  },
  {
    "tablename": "mfa_login_challenges",
    "indexname": "idx_mfa_login_challenges_user",
    "indexdef": "CREATE INDEX idx_mfa_login_challenges_user ON public.mfa_login_challenges USING btree (user_id)"
  },
  {
    "tablename": "mfa_login_challenges",
    "indexname": "idx_mfa_login_challenges_user_created",
    "indexdef": "CREATE INDEX idx_mfa_login_challenges_user_created ON public.mfa_login_challenges USING btree (user_id, created_at)"
  },
  {
    "tablename": "mfa_login_challenges",
    "indexname": "mfa_login_challenges_challenge_hash_key",
    "indexdef": "CREATE UNIQUE INDEX mfa_login_challenges_challenge_hash_key ON public.mfa_login_challenges USING btree (challenge_hash)"
  },
  {
    "tablename": "mfa_login_challenges",
    "indexname": "mfa_login_challenges_pkey",
    "indexdef": "CREATE UNIQUE INDEX mfa_login_challenges_pkey ON public.mfa_login_challenges USING btree (id)"
  },
  {
    "tablename": "mfa_recovery_codes",
    "indexname": "idx_mfa_recovery_user_unused",
    "indexdef": "CREATE INDEX idx_mfa_recovery_user_unused ON public.mfa_recovery_codes USING btree (user_id) WHERE (is_used = false)"
  },
  {
    "tablename": "mfa_recovery_codes",
    "indexname": "mfa_recovery_codes_pkey",
    "indexdef": "CREATE UNIQUE INDEX mfa_recovery_codes_pkey ON public.mfa_recovery_codes USING btree (id)"
  },
  {
    "tablename": "mfa_recovery_codes",
    "indexname": "uq_mfa_recovery_user_selector",
    "indexdef": "CREATE UNIQUE INDEX uq_mfa_recovery_user_selector ON public.mfa_recovery_codes USING btree (user_id, code_selector)"
  }
]
```

---

## 10. Privilege Verification

The runtime role `safe_exam_app` and the pseudo-role `PUBLIC` were verified against `information_schema.role_table_grants` and execution checks:

### 10.1 Granted Privileges (`safe_exam_app`)
- `mfa_login_challenges`: `SELECT, INSERT, UPDATE, DELETE`
- `mfa_recovery_codes`: `SELECT, INSERT, UPDATE, DELETE`

### 10.2 Denied Privileges (`safe_exam_app`)
- **`TRUNCATE`**: Blocked on both tables. Executing `TRUNCATE TABLE mfa_login_challenges;` raises SQLSTATE `42501` (`insufficient_privilege`).
- **DDL (`ALTER TABLE`, `DROP TABLE`)**: Blocked. Attempting to add a column raises SQLSTATE `42501` (`must be owner of table`).
- **Migration Tracking (`_migrations`)**: Blocked. Executing `SELECT * FROM _migrations;` raises SQLSTATE `42501`.

### 10.3 `PUBLIC` Role Privileges
- Zero privileges granted (`REVOKE ALL` confirmed; 0 records in `information_schema.role_table_grants` for grantee `PUBLIC`).

---

## 11. Idempotency Result

Idempotency was verified across two dimensions:

1. **Development Database (`safe_exam_db`):**
   ```bash
   npm run migrate --workspace=@safe-exam/backend
   ```
   Output: `All migrations are up to date. (0 migrations pending)`

2. **Automated Test Suite (`migration-runner.test.ts`):**
   - Runner checks advisory lock `hashtext('safe_exam_migrations')`.
   - Confirms `appliedCount === 0`.
   - Confirms `appliedFiles` is an empty array `[]`.

---

## 12. Test Results

The full backend integration test suite was executed against PostgreSQL. All **12 test suites and 158 tests** passed with zero failures:

```text
Test Files  12 passed (12)
     Tests  158 passed (158)
  Duration  6.22s
```

### Breakdown by Test Suite:
1. `[mfa-database-security.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/mfa-database-security.test.ts)`: **33 passed** (MFA check constraints, lifetime, attempts, exhausted state, Crockford regex, selector uniqueness, cascade deletions, runtime privileges).
2. `[auth.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/auth.test.ts)`: **62 passed** (Login, registration, refresh token rotation, logout, CSRF origin verification, rate limiting, token family revocation, password complexity).
3. `[role-assignment-security.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/role-assignment-security.test.ts)`: **16 passed** (Security definer procedures, role privilege barriers, account deactivation).
4. `[database-schema.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/database-schema.test.ts)`: **12 passed** (23 physical tables, 21 domain tables, 22 application data tables, 4 MFA indexes, audit triggers).
5. `[audit-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/audit-integrity.test.ts)`: **10 passed** (Append-only audit logs, trigger immutability, ON DELETE RESTRICT).
6. `[exam-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/exam-integrity.test.ts)`: **9 passed** (Active attempt partial unique index, question bank relations).
7. `[recording-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/recording-integrity.test.ts)`: **5 passed** (Video playback audits, chunk ingestion, retention leases).
8. `[risk-integrity.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/risk-integrity.test.ts)`: **3 passed** (Telemetry risk assessments, factor weights, score bounds).
9. `[health.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/health.test.ts)`: **3 passed** (Liveness, readiness, 404 handler, secret leak prevention).
10. `[migration-runner.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/migration-runner.test.ts)`: **3 passed** (Advisory lock acquisition/release, 11 recorded migrations, idempotency).
11. `[disposable-reproducibility.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/disposable-reproducibility.test.ts)`: **1 passed** (End-to-end clean database provisioning, migrations 001–011, schema parity, grant checks).
12. `[db-pool.test.ts](file:///f:/work/Projects/safe%20exam/apps/backend/tests/db-pool.test.ts)`: **1 passed** (PostgreSQL pool lifecycle and connection verification).

---

## 13. Quality Gate Results

All repository quality gates pass cleanly across the monorepo:

| Quality Gate | Command | Status | Output Summary |
| :--- | :--- | :--- | :--- |
| **Unit & Integration Tests** | `npm test` | **PASS** | 12 test files, 158 tests passed |
| **Static Code Analysis (Linter)** | `npm run lint` | **PASS** | ESLint clean across `@safe-exam/shared`, `@safe-exam/backend`, `@safe-exam/frontend` |
| **Type Safety Verification** | `npm run typecheck` | **PASS** | TypeScript compiler (`tsc --noEmit`) clean across all workspaces |
| **Code Formatting Check** | `npm run format:check` | **PASS** | Prettier code style verified across all files |
| **Production Build** | `npm run build` | **PASS** | Shared library, backend compilation (`tsc -b`), and frontend bundle (`vite build`, 215 kB JS) succeeded |

---

## 14. Runtime Health Check

The backend health probe was verified against the live PostgreSQL database:

- **Endpoint:** `GET /api/v1/health`
- **HTTP Status:** `200 OK`
- **Payload Response:**
  ```json
  {
    "status": "ok",
    "timestamp": "2026-11-17T15:51:55.000Z",
    "uptime": 0.52,
    "version": "0.1.0",
    "services": {
      "database": "connected"
    }
  }
  ```
- **Information Leakage Check:** Body was verified to contain zero sensitive strings (`password`, `secret`, `safe_exam_dev_secret`, or filesystem drive paths).

---

## 15. Database Connection Principals

SafeExam strictly segregates database operational principals to enforce defense-in-depth:

```
┌───────────────────────────────────────────────┐
│              safe_exam_dev                    │
│   (Schema Owner & Migration Execution Role)   │
│   - Owns all tables, procedures & schemas     │
│   - Used exclusively by migrator.ts           │
│   - Can execute DDL (CREATE, ALTER, DROP)     │
└───────────────────────┬───────────────────────┘
                        │
                        ▼ (Grants least-privilege DML)
┌───────────────────────────────────────────────┐
│              safe_exam_app                    │
│      (Application Runtime Service Role)       │
│   - Used by Express backend runtime pool      │
│   - Strictly restricted to DML (SELECT, etc.) │
│   - TRUNCATE explicitly REVOKED               │
│   - DDL explicitly DENIED                     │
│   - _migrations table completely INACCESSIBLE │
└───────────────────────────────────────────────┘
```

1. **Migration Execution Principal (`safe_exam_dev`)**:
   - Connection: `postgresql://safe_exam_dev:safe_exam_dev_secret_change_me@127.0.0.1:5432/safe_exam_db`
   - Role privileges: Table and routine owner. Used exclusively by `migrator.ts` and test teardown procedures.
2. **Application Runtime Principal (`safe_exam_app`)**:
   - Connection: `postgresql://safe_exam_app:safe_exam_app_runtime_secret@127.0.0.1:5432/safe_exam_db`
   - Role privileges: Least-privileged role (`rolsuper = false`, `rolcreaterole = false`, `rolcreatedb = false`, `rolinherit = false`). Restricted to table-level DML on application tables only.

---

## 16. Remaining Limitations & Phase 3.2.2.1 Scope Boundary

Migration 011 establishes the **database foundation only**. The following application functionality has deliberately NOT been implemented in this phase, in strict adherence to scope boundaries:

- **No Application MFA Services:** No TOTP key generation, QR code generation, or secret derivation implemented in TypeScript.
- **No MFA Verification Endpoints:** `POST /api/v1/auth/mfa/setup`, `POST /api/v1/auth/mfa/confirm`, `POST /api/v1/auth/mfa/challenge`, and `POST /api/v1/auth/mfa/recovery` remain unmounted.
- **No Secret Encryption Service:** AES-256-GCM envelope encryption for `mfa_pending_secret` and `mfa_secret` is deferred to Phase 3.2.2.1.
- **No Redis Rate-Limiter Engine:** The fail-closed Redis MFA challenge rate limiter is not yet connected.
- **No Recovery Code Generator:** The Crockford Base32 generator and Argon2id hash verifier are not yet implemented in backend application services.
- **No Frontend MFA UI:** Challenge screens, QR code displays, and recovery code download dialogs remain unimplement in this phase.

All of the above items are scheduled for implementation in **Phase 3.2.2.1** following explicit review and approval of this database verification report.

---

## 17. Git Status

The repository working tree has been audited to confirm no unauthorized commits or tags have been introduced:

### Committed Git HEAD:
- **Commit:** `a98daea25f2386210927da665dc9fd8b2c4bacc3` (`feat(db): complete phase 3.1 database baseline`)
- **Tag:** `phase-3.1-database-complete` points to `a98daea`

### Current Git Status (`git status`):
```text
On branch main
Changes not staged for commit:
  (use "git add <file>..." to update what will be committed)
  (use "git restore <file>..." to discard changes in working directory)
	modified:   .env.example
	modified:   apps/backend/.env.example
	modified:   apps/backend/package.json
	modified:   apps/backend/src/app.ts
	modified:   apps/backend/src/config/env.ts
	modified:   apps/backend/src/modules/auth/auth.routes.ts
	modified:   apps/backend/tests/database-schema.test.ts
	modified:   apps/backend/tests/disposable-reproducibility.test.ts
	modified:   apps/backend/tests/health.test.ts
	modified:   apps/backend/tests/migration-runner.test.ts
	modified:   package-lock.json
	modified:   packages/shared/src/constants/index.ts
	modified:   packages/shared/src/index.ts

Untracked files:
  (use "git add <file>..." to include in what will be committed)
	apps/backend/migrations/011_multi_factor_authentication.sql
	apps/backend/src/config/jwtKeyValidator.ts
	apps/backend/src/middleware/auth.middleware.ts
	apps/backend/src/middleware/csrf.middleware.ts
	apps/backend/src/modules/auth/auth.controller.ts
	apps/backend/src/modules/auth/auth.service.ts
	apps/backend/tests/auth.test.ts
	apps/backend/tests/mfa-database-security.test.ts
	docs/phase-3/PHASE_3_2_1_AUTHENTICATION_CORE_REPORT.md
	docs/phase-3/PHASE_3_2_2_0_5_MIGRATION_011_EXECUTION_REPORT.md
	docs/phase-3/PHASE_3_2_2_0_MFA_ARCHITECTURE_AND_SCHEMA_ASSESSMENT.md
	packages/shared/src/schemas/auth.schema.ts

no changes added to commit (use "git add" and/or "git commit -a")
```

---

## 18. Confirmation Migrations 001–010 are Unchanged

To guarantee canonical database migration immutability, `git diff` was executed comparing the working tree migration directory against `HEAD` (`a98daea`):

```bash
git diff HEAD -- apps/backend/migrations
```

**Output:**
*(Empty - zero lines modified)*

Every migration file from `001_migration_framework_init.sql` through `010_security_definer_and_account_lifecycle_hardening.sql` is bit-for-bit identical to the committed baseline.

---

## 19. Final Acceptance Verification & Operational Evidence (Phase 3.2.2.0.6)

Phase 3.2.2.0.6 conducts the final operational verification of Migration 011 prior to authorizing application-layer implementation.

### 19.1 Pre-Migration Backup Verification
The pre-migration database archive captured prior to executing Migration 011 was inspected and verified:

- **Exact Archive Path:** `C:\Users\Moemen\.gemini\antigravity\brain\5e0aa7bd-9aa5-4142-8257-2feedf476eef\scratch\backups\safe_exam_db_pre_011_backup.sql`
- **File Existence:** Confirmed on disk.
- **Exact File Size:** `60,025 bytes`
- **SHA-256 Checksum:** `45FC05483AFEFB0C3AF3CC2592399887CB9FC4BB388ABB23970AFD881437DB01`
- **Backup Format:** Plain-text PostgreSQL database dump (`-- PostgreSQL database dump`, format text, UTF-8 encoding).
- **Archive Inspection (`pg_restore --list`):**
  When evaluated against `pg_restore --list`, the command explicitly returns:
  ```text
  pg_restore: error: input file appears to be a text format dump. Please use psql.
  ```
  This independently confirms that the backup was generated as a standard plain SQL script dump (`pg_dump`) rather than a custom archive (`-Fc`).
- **Confirmation of Pre-Migration-011 State:**
  - `_migrations` copy data contains exactly 10 migration records (IDs 1 through 10, terminating with `010_security_definer_and_account_lifecycle_hardening.sql`).
  - Search for `011_multi_factor_authentication` returns **0 matches**.
  - Search for `mfa_login_challenges`, `mfa_recovery_codes`, and `mfa_pending` returns **0 matches**.
  - Confirmed: The backup strictly reflects the pre-Migration-011 database state.
- **Archive Integrity:** The backup was not overwritten, modified, or deleted, and the development database was not restored.

### 19.2 Column-Type Reconciliation: `attempts` and `max_attempts`
An audit was performed across all artifacts and databases to investigate the data types for `mfa_login_challenges.attempts` and `mfa_login_challenges.max_attempts`:

1. **Migration Source DDL (`011_multi_factor_authentication.sql`):**
   ```sql
   attempts SMALLINT NOT NULL DEFAULT 0,
   max_attempts SMALLINT NOT NULL DEFAULT 5,
   ```
2. **Architecture Assessment Specification (`PHASE_3_2_2_0_MFA_ARCHITECTURE_AND_SCHEMA_ASSESSMENT.md`):**
   Lines 485–486 specify `SMALLINT` identically.
3. **Live Development Database Catalog (`safe_exam_db`):**
   ```sql
   SELECT column_name, data_type, udt_name 
   FROM information_schema.columns 
   WHERE table_schema = 'public' 
     AND table_name = 'mfa_login_challenges' 
     AND column_name IN ('attempts', 'max_attempts');
   ```
   **Catalog Result:**
   - `attempts`: `data_type = 'smallint'`, `udt_name = 'int2'`
   - `max_attempts`: `data_type = 'smallint'`, `udt_name = 'int2'`
4. **Fresh Disposable Database (`test_check_types_322`):**
   Identically provisioned with `smallint` (`int2`) for both columns.
5. **Reconciliation Verdict:**
   There is **no column-type drift**. Both the migration script, architecture specification, live development database, and disposable test databases have consistently used `SMALLINT` (`int2`). The reference to `INT` in Section 1.2 of the initial Phase 3.2.2.0.5 report was a minor typographical error in the markdown prose summary, which has now been corrected. All check constraints (`chk_mfa_challenge_attempts`, `chk_mfa_challenge_max_attempts`, `chk_mfa_challenge_exhausted`) operate correctly on `SMALLINT` and enforce the intended bounds.

### 19.3 Live Process-Level Backend Health Verification
To establish operational health beyond integration test mocks, the compiled backend was launched as an independent Node.js process:

- **Command:** `node apps/backend/dist/server.js`
- **Startup Output:**
  ```text
  Database connectivity established (role: safe_exam_app, latency: 34ms).
  =======================================================
  SafeExam Modular Monolith Backend listening on port 4000
  Environment: development
  Health Check: http://localhost:4000/api/v1/health
  =======================================================
  ```
- **Process Verification:**
  - Connected database principal confirmed as restricted runtime role: `safe_exam_app`.
  - HTTP `GET http://127.0.0.1:4000/api/v1/health` returned **`HTTP 200 OK`**.
  - Response payload:
    ```json
    {
      "status": "ok",
      "timestamp": "2026-11-17T18:22:32.863Z",
      "uptime": 2,
      "version": "0.1.0",
      "services": {
        "database": "connected"
      }
    }
    ```
  - Secret leakage inspection: Confirmed zero exposure of credentials, database passwords, or filesystem paths.
- **Process Teardown & Port Release:**
  - Clean `SIGINT` signal delivered.
  - Process exited cleanly.
  - Confirmed port `4000` released and immediately available.

### 19.4 Final Test Suite Execution
- **Command:** `npm test`
- **Result:**
  - Test Suites: **12 passed (12)**
  - Tests: **158 passed (158)**
  - Failures: **0**
  - Exit Code: **0**
- **Quality Gates:**
  - `npm run format:check`: PASS (Clean)
  - `npm run lint`: PASS (0 errors, 0 warnings)
  - `npm run typecheck`: PASS (0 compiler errors across shared, backend, frontend)
  - `npm run build`: PASS (Shared, backend, and frontend bundles generated cleanly)

---

## 20. Completion Condition Sign-Off

Phase 3.2.2.0.6 is complete. All verification evidence—including pre-migration backup SHA-256 confirmation, live catalog column-type reconciliation, disposable database parity, full 158-test execution, and independent process-level health check—has been established.

Execution is stopped in strict adherence to scope boundaries. Awaiting your review and explicit authorization to proceed to Phase 3.2.2.1.
