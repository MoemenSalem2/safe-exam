# Phase 3.1 Implementation Report: Database Schema Implementation & Integrity Validation

**Project:** Design and Implementation of a Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring  
**Phase:** 3.1 — Database Schema Implementation & Integrity Validation  
**Date:** 2026-11-16  
**Status:** COMPLETE & VERIFIED  
**Baseline Commits:** `phase-2-architecture-frozen` (`0258dd5`), `phase-3.0-foundation-complete` (`da30db2`)  
**Target Environment:** PostgreSQL 16.13 (Debian 16.13-1.pgdg13+1), Node.js v24.17.0, TypeScript 5.4.5, Vitest 1.6.1  

---

## 1. Executive Summary

Phase 3.1 has successfully translated the approved relational database design specification ([DATABASE_DESIGN.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/DATABASE_DESIGN.md)) into production-grade PostgreSQL DDL migrations, applied them to the live development database, enhanced the custom migration runner with PostgreSQL session-level advisory locking for concurrent execution safety, and verified all schema invariants, constraints, state machines, and performance indexes via comprehensive automated integration tests.

The database schema implements exactly twenty-one (21) database tables in the public schema according to the following exact classification:
- **19 Domain Tables:** The nineteen relational domain entities defined in the approved ER diagram (`roles`, `users`, `user_roles`, `refresh_tokens`, `exams`, `exam_assignments`, `questions`, `answer_options`, `exam_attempts`, `attempt_answers`, `attempt_events`, `risk_assessments`, `risk_assessment_factors`, `exam_recordings`, `recording_chunks`, `recording_access_grants`, `video_playback_audits`, `recording_cleanup_audits`, `audit_logs`).
- **1 Supporting Transactional Outbox Table:** The decoupled `authorization_outbox` table for reliable Redis cache invalidation.
- **20 Application Data Tables:** The combined set of 19 domain tables plus the 1 supporting transactional outbox table.
- **1 Migration Framework Table:** The `_migrations` tracking table recording migration history and execution timestamps.
- **21 Total Database Tables:** Exactly 21 tables created and verified in the PostgreSQL public schema.

Automated integration test suites executed against the live PostgreSQL container confirmed 100% test pass rates across 30 distinct test cases in 8 test files. Crucially, the multi-attempt concurrency invariant enforced by partial unique index `idx_one_active_attempt_per_student`, the append-only defensibility of audit tables via PostgreSQL `DO INSTEAD NOTHING` engine rules, the separation of the 70-point non-camera risk dimension from the 30-point camera dimension, and chunk deduplication constraints were empirically proven to function as specified.

---

## 2. Table Inventory & Architecture Reconciliation

In [DATABASE_DESIGN.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/DATABASE_DESIGN.md), Section 2 depicts a 19-entity Mermaid ER diagram representing all direct relational business entities. Section 3.6 introduces table 17, `authorization_outbox`, which provides a decoupled Transactional Outbox pattern guaranteeing reliable invalidation propagation to Redis without establishing foreign-key couplings to the domain entities.

The table inventory below reconciles the complete set of twenty-one (21) database tables: 19 domain tables, 1 supporting transactional outbox table (20 application data tables total), and 1 migration framework tracking table:

| # | Table Name | Category | Primary Key | Spec Reference | Description |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **0** | `_migrations` | Framework | `id SERIAL` | Phase 3.0 | Schema migration version history & execution timestamps |
| **1** | `roles` | Identity & RBAC | `id INT IDENTITY` | DB-01 §3.1 | Foundational security roles (`STUDENT`, `INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`) |
| **2** | `users` | Identity & RBAC | `id UUID` | DB-01 §3.1 | Central platform actors with email regex checks and Argon2id hash storage |
| **3** | `user_roles` | Identity & RBAC | `(user_id, role_id)` | DB-01 §3.1 | Associative multi-role mapping for platform principals |
| **4** | `refresh_tokens` | Identity & RBAC | `id UUID` | DB-01 §3.1 | Cryptographically hashed refresh tokens with family tracking and rotation |
| **5** | `exams` | Assessment Config | `id UUID` | DB-01 §3.2 | Exam definitions, scheduling windows, duration, passing score, and attempt caps |
| **6** | `exam_assignments` | Assessment Config | `id UUID` | DB-01 §3.2 | Explicit student enrollment mapping for scheduled examinations |
| **7** | `questions` | Assessment Config | `id UUID` | DB-01 §3.2 | Question items, markdown prompts, point allocations, and ordering |
| **8** | `answer_options` | Assessment Config | `id UUID` | DB-01 §3.2 | Predefined choices, correctness indicators (withheld from student API), explanations |
| **9** | `exam_attempts` | Exam Execution | `id UUID` | DB-01 §3.3 | Student attempt instances, authoritative timers, scoring, and lifecycle state |
| **10** | `attempt_answers` | Exam Execution | `id UUID` | DB-01 §3.3 | Autosaved question responses with JSONB selections and evaluation scores |
| **11** | `attempt_events` | Telemetry & Risk | `id UUID` | DB-01 §3.4 | High-throughput client behavioral events (blur, hidden, clipboard, face absence) |
| **12** | `risk_assessments` | Telemetry & Risk | `id UUID` | DB-01 §3.4 | Consolidated post-exam risk scores separating universal non-camera (70) and camera (30) |
| **13** | `risk_assessment_factors` | Telemetry & Risk | `id UUID` | DB-01 §3.4 | Granular attribution factor lines detailing point additions for explainability |
| **14** | `exam_recordings` | Media Recording | `id UUID` | DB-01 §3.5 | Recording session metadata, storage vault paths, validation tiers, retention leases |
| **15** | `recording_chunks` | Media Recording | `id UUID` | DB-01 §3.5 | Discrete 10-second uploaded binary slices with authoritative server SHA-256 digests |
| **16** | `recording_access_grants` | Access & Auditing | `id UUID` | DB-01 §3.6 | Revocable capability grants (`STREAM`, `DOWNLOAD`) for media inspection |
| **17** | `authorization_outbox` | Decoupled Outbox | `id UUID` | DB-01 §3.6 | Transactional outbox guaranteeing dual-write consistency between PostgreSQL & Redis |
| **18** | `video_playback_audits` | Defensive Auditing | `id UUID` | DB-01 §3.6 | Append-only audit trail for stream initialization, metadata inspection, downloads |
| **19** | `recording_cleanup_audits` | Defensive Auditing | `id UUID` | DB-01 §3.6 | Append-only audit log recording storage file unlinks and reclaimed disk bytes |
| **20** | `audit_logs` | Defensive Auditing | `id UUID` | DB-01 §3.6 | Platform administrative change log (exams, users, questions, score overrides) |

---

## 3. Migration Runner Enhancement & Advisory Locking

In [apps/backend/src/config/migrator.ts](file:///f:/work/Projects/safe%20exam/apps/backend/src/config/migrator.ts), the runner was upgraded to guarantee safe execution in multi-container and clustered deployments:

1. **Session-Level Advisory Locking:**
   Before checking the `_migrations` table or executing any DDL, the runner acquires a PostgreSQL session-level advisory lock using a constant application hash:
   ```sql
   SELECT pg_advisory_lock(hashtext('safe_exam_migrations'));
   ```
   If another container or deployment job triggers migrations simultaneously, it is blocked until the active runner releases the lock.
2. **Guaranteed Release via `finally`:**
   The connection lock is unconditionally released in a `finally` block:
   ```sql
   SELECT pg_advisory_unlock(hashtext('safe_exam_migrations'));
   ```
   followed by returning the client connection to the connection pool.
3. **Structured Return Schema:**
   The function signature now exports `MigrationResult`:
   ```typescript
   export interface MigrationResult {
     appliedCount: number;
     appliedFiles: string[];
     totalFiles: number;
   }
   ```
   enabling programmatic validation in automated tests.
4. **Per-Migration Transaction Isolation:**
   Each migration executes within its own `BEGIN ... COMMIT` block. If any migration fails, its changes are rolled back completely via `ROLLBACK`, the error is logged, and execution terminates before touching subsequent files.

---

## 4. Migration Inventory & Schema Mapping

The database schema is partitioned into seven (7) sequential, dependency-ordered SQL files under `apps/backend/migrations/`:

### Migration 001: `001_migration_framework_init.sql`
- **Scope:** Base PostgreSQL extensions.
- **Operations:** Enables extension `"pgcrypto"` (`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`).
- **Applied At:** Baseline (Phase 3.0).

### Migration 002: `002_identity_and_rbac.sql`
- **Scope:** Tables `roles`, `users`, `user_roles`, `refresh_tokens`.
- **Seeded Data:** Pre-populates the 4 security roles: `STUDENT`, `INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`.
- **Constraints & Checks:**
  - `chk_users_email_format`: `email ~* '^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$'`
  - `users.token_version`: monotonic counter defaulting to 1 for global authorization invalidation.
- **Indexes:**
  - `idx_users_email` (UNIQUE on `users(email)`)
  - `idx_users_active` (Partial on `users(is_active) WHERE is_active = TRUE`)
  - `idx_refresh_tokens_family` (B-tree on `refresh_tokens(family_id)`)
  - `idx_refresh_tokens_lookup` (Partial on `refresh_tokens(token_hash) WHERE is_revoked = FALSE`)

### Migration 003: `003_exam_management.sql`
- **Scope:** Tables `exams`, `exam_assignments`, `questions`, `answer_options`.
- **Constraints & Checks:**
  - `chk_exams_duration`: `duration_minutes >= 5 AND duration_minutes <= 360`
  - `chk_exams_passing_score`: `passing_score >= 0.00 AND passing_score <= 100.00`
  - `chk_exams_max_attempts`: `max_attempts >= 1 AND max_attempts <= 10`
  - `chk_exams_window`: `end_window > start_window`
  - `chk_questions_points`: `points > 0.00 AND points <= 100.00`
  - `chk_questions_type`: `question_type IN ('SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'TRUE_FALSE')`
  - `uq_questions_exam_order`: `UNIQUE (exam_id, question_order)`
  - `uq_answer_options_question_order`: `UNIQUE (question_id, option_order)`
- **Indexes:**
  - `idx_exams_instructor` on `exams(instructor_id)`
  - `idx_exams_window` on `exams(start_window, end_window) WHERE is_published = TRUE`
  - `idx_exam_assignments_student` on `exam_assignments(student_id)`
  - `idx_exam_assignments_exam` on `exam_assignments(exam_id)`
  - `idx_questions_exam` on `questions(exam_id)`
  - `idx_answer_options_question` on `answer_options(question_id)`

### Migration 004: `004_exam_attempts_and_answers.sql`
- **Scope:** Tables `exam_attempts`, `attempt_answers`.
- **Constraints & Checks:**
  - `chk_exam_attempts_status`: `status IN ('NOT_STARTED', 'IN_PROGRESS', 'SUBMITTED', 'AUTO_SUBMITTED', 'ABANDONED')`
  - `chk_exam_attempts_expiry`: `expires_at >= started_at`
  - `chk_exam_attempts_percentage`: `percentage_score IS NULL OR (percentage_score >= 0.00 AND percentage_score <= 100.00)`
  - `uq_exam_attempts_attempt_number`: `UNIQUE (exam_id, student_id, attempt_number)`
  - `uq_attempt_answers_attempt_question`: `UNIQUE (attempt_id, question_id)`
- **Critical Concurrency Index:**
  ```sql
  CREATE UNIQUE INDEX idx_one_active_attempt_per_student 
  ON exam_attempts(exam_id, student_id) 
  WHERE status = 'IN_PROGRESS';
  ```
- **Performance Indexes:**
  - `idx_exam_attempts_student` on `exam_attempts(student_id)`
  - `idx_exam_attempts_exam` on `exam_attempts(exam_id)`
  - `idx_exam_attempts_status` on `exam_attempts(status)`
  - `idx_attempt_answers_lookup` on `attempt_answers(attempt_id, question_id)`

### Migration 005: `005_telemetry_and_risk.sql`
- **Scope:** Tables `attempt_events`, `risk_assessments`, `risk_assessment_factors`.
- **Constraints & Checks:**
  - `chk_attempt_events_type`: In `'WINDOW_BLUR'`, `'WINDOW_FOCUS'`, `'TAB_HIDDEN'`, `'TAB_VISIBLE'`, `'CLIPBOARD_COPY'`, `'CLIPBOARD_PASTE'`, `'CLIPBOARD_CUT'`, `'KEYBOARD_SHORTCUT'`, `'FACE_ABSENT'`, `'MULTIPLE_FACES'`, `'HEARTBEAT'`, `'TELEMETRY_STREAM_GAP'`
  - `chk_attempt_events_duration`: `duration_ms IS NULL OR duration_ms >= 0`
  - `uq_attempt_events_attempt_client_event`: `UNIQUE (attempt_id, client_event_id)` (idempotent event deduplication)
  - `chk_risk_assessments_common_score`: `common_risk_score >= 0.00 AND common_risk_score <= 70.00`
  - `chk_risk_assessments_common_band`: `common_risk_band IN ('LOW', 'MEDIUM', 'HIGH')`
  - `chk_risk_assessments_completeness`: `telemetry_completeness IN ('COMPLETE', 'PARTIAL', 'UNAVAILABLE')`
  - `chk_risk_assessments_camera_cov`: `camera_coverage IN ('AVAILABLE', 'EXEMPT', 'UNAVAILABLE')`
  - `chk_risk_assessments_camera_status`: `camera_status IN ('MONITORED', 'NOT_MONITORED')`
  - `chk_risk_assessments_camera_score`: `camera_score IS NULL OR (camera_score >= 0.00 AND camera_score <= 30.00)`
  - `chk_risk_assessments_camera_monitored`: `camera_status = 'NOT_MONITORED' OR camera_score IS NOT NULL`
  - `chk_risk_assessments_composite`: `reference_composite_score IS NULL OR (reference_composite_score >= 0.00 AND reference_composite_score <= 100.00)`
  - `chk_risk_factors_category`: `category IN ('TAB_WINDOW', 'CLIPBOARD', 'FACE_PRESENCE', 'TIMING')`
- **Indexes:**
  - `idx_attempt_events_timeline` on `attempt_events(attempt_id, server_received_at)`
  - `idx_attempt_events_type` on `attempt_events(attempt_id, event_type)`
  - `idx_risk_factors_assessment` on `risk_assessment_factors(assessment_id)`

### Migration 006: `006_media_recordings.sql`
- **Scope:** Tables `exam_recordings`, `recording_chunks`.
- **Constraints & Checks:**
  - `chk_exam_recordings_status`: In `'INITIATED'`, `'UPLOADING'`, `'FINALIZING'`, `'FINALIZING_RETRY'`, `'COMPLETED'`, `'FAILED'`, `'EXPIRED'`, `'ABANDONED'`, `'DELETED'`
  - `chk_exam_recordings_tier`: In `'PENDING_VALIDATION'`, `'AVAILABLE'`, `'AVAILABLE_WITH_WARNING'`, `'QUARANTINED_TECHNICAL_VALIDATION'`, `'UNAVAILABLE_CORRUPTED'`
  - `chk_recording_chunks_index`: `chunk_index >= 0`
  - `chk_recording_chunks_size`: `chunk_size_bytes > 0 AND chunk_size_bytes <= 10485760` (10 MB maximum cap)
  - `uq_recording_chunks_rec_index`: `UNIQUE (recording_id, chunk_index)`
- **Indexes:**
  - `idx_exam_recordings_exam` on `exam_recordings(exam_id)`
  - `idx_exam_recordings_student` on `exam_recordings(student_id)`
  - `idx_exam_recordings_status` on `exam_recordings(recording_status)`
  - `idx_exam_recordings_lease` on `exam_recordings(lease_expires_at) WHERE recording_status IN ('INITIATED', 'UPLOADING', 'FINALIZING')`
  - `idx_exam_recordings_retention` on `exam_recordings(retention_expiration) WHERE recording_status != 'DELETED' AND legal_hold = FALSE`
  - `idx_recording_chunks_lookup` on `recording_chunks(recording_id, chunk_index)`

### Migration 007: `007_grants_outbox_audits.sql`
- **Scope:** Tables `recording_access_grants`, `authorization_outbox`, `video_playback_audits`, `recording_cleanup_audits`, `audit_logs`.
- **Constraints & Checks:**
  - `chk_recording_access_grants_perm`: `permission IN ('STREAM', 'DOWNLOAD')`
  - `uq_recording_access_grants`: `UNIQUE (recording_id, user_id, permission)`
  - `chk_video_playback_audits_action`: In `'METADATA_VIEW'`, `'STREAM_INITIALIZED'`, `'STREAM_REVOKED'`, `'DOWNLOAD_ATTEMPT'`, `'DOWNLOAD_SUCCESS'`, `'QUARANTINE_OVERRIDE'`, `'RETENTION_CHANGE'`
  - `chk_video_playback_audits_result`: In `'SUCCESS'`, `'DENIED'`, `'ERROR'`
  - `chk_recording_cleanup_audits_reason`: In `'ORPHAN_STAGING_EXPIRED'`, `'ABANDONED_SESSION_PURGED'`, `'RETENTION_SCHEDULED_PURGE'`
  - `chk_audit_logs_target_type`: In `'EXAM'`, `'USER'`, `'QUESTION'`, `'ATTEMPT'`
  - `chk_audit_logs_action`: In `'CREATE'`, `'UPDATE'`, `'DELETE'`, `'PUBLISH'`, `'OVERRIDE_GRADE'`
- **Append-Only Database Rules:**
  ```sql
  CREATE OR REPLACE RULE no_update_video_audit AS ON UPDATE TO video_playback_audits WHERE pg_trigger_depth() = 0 DO INSTEAD NOTHING;
  CREATE OR REPLACE RULE no_delete_video_audit AS ON DELETE TO video_playback_audits WHERE pg_trigger_depth() = 0 DO INSTEAD NOTHING;
  CREATE OR REPLACE RULE no_update_cleanup_audit AS ON UPDATE TO recording_cleanup_audits WHERE pg_trigger_depth() = 0 DO INSTEAD NOTHING;
  CREATE OR REPLACE RULE no_delete_cleanup_audit AS ON DELETE TO recording_cleanup_audits WHERE pg_trigger_depth() = 0 DO INSTEAD NOTHING;
  CREATE OR REPLACE RULE no_update_audit_logs AS ON UPDATE TO audit_logs WHERE pg_trigger_depth() = 0 DO INSTEAD NOTHING;
  CREATE OR REPLACE RULE no_delete_audit_logs AS ON DELETE TO audit_logs WHERE pg_trigger_depth() = 0 DO INSTEAD NOTHING;
  ```
  *(Note: Attaching `WHERE pg_trigger_depth() = 0` guarantees that direct application-level `UPDATE` or `DELETE` statements are suppressed while preventing PostgreSQL error `XX000` during internal foreign-key cascade trigger checks).*
- **Indexes:**
  - `idx_access_grants_lookup` on `recording_access_grants(recording_id, user_id, permission) WHERE is_revoked = FALSE`
  - `idx_auth_outbox_unprocessed` on `authorization_outbox(created_at) WHERE processed_at IS NULL`
  - `idx_video_playback_audits_recording` on `video_playback_audits(recording_id)`
  - `idx_video_playback_audits_user` on `video_playback_audits(user_id)`
  - `idx_cleanup_audits_recording` on `recording_cleanup_audits(recording_id)`
  - `idx_audit_logs_actor` on `audit_logs(actor_id)`
  - `idx_audit_logs_target` on `audit_logs(target_type, target_id)`
  - `idx_audit_logs_created` on `audit_logs(created_at)`

---

## 5. Traceability Matrix

This matrix maps every relational specification from `docs/phase-2/DATABASE_DESIGN.md` Section 3 to its implementing migration and verifying automated test suite:

| Specification Requirement | Implementing Migration File | Primary Verifying Test File | Verification Outcome |
| :--- | :--- | :--- | :--- |
| **§3.1 Identity, Users & Roles** | `002_identity_and_rbac.sql` | `tests/database-schema.test.ts` | **PASS** (all roles seeded, constraints verified) |
| **§3.1 Email Regex Syntax** | `002_identity_and_rbac.sql` | `tests/database-schema.test.ts` | **PASS** (catalog constraint verified) |
| **§3.1 Refresh Token Families** | `002_identity_and_rbac.sql` | `tests/database-schema.test.ts` | **PASS** (token rotation lookup & family indexes) |
| **§3.2 Exam Configuration Bounds** | `003_exam_management.sql` | `tests/exam-integrity.test.ts` | **PASS** (bounds `[5, 360]`, attempts `[1, 10]`, window check) |
| **§3.2 Exam Assignment Mapping** | `003_exam_management.sql` | `tests/database-schema.test.ts` | **PASS** (unique enrollment mapping verified) |
| **§3.2 Questions & Options Ordering** | `003_exam_management.sql` | `tests/database-schema.test.ts` | **PASS** (unique ordering constraints verified) |
| **§3.3 Attempt State Machine** | `004_exam_attempts_and_answers.sql` | `tests/exam-integrity.test.ts` | **PASS** (status checks, score bounds `[0, 100]`) |
| **§3.3 Multi-Attempt Invariant** | `004_exam_attempts_and_answers.sql` | `tests/exam-integrity.test.ts` | **PASS** (concurrency blocked; retakes permitted) |
| **§3.3 Answer Autosave Mapping** | `004_exam_attempts_and_answers.sql` | `tests/database-schema.test.ts` | **PASS** (unique question response mapping) |
| **§3.4 Telemetry Event Stream** | `005_telemetry_and_risk.sql` | `tests/risk-integrity.test.ts` | **PASS** (event types, positive durations, deduplication) |
| **§3.4 Split Risk Architecture** | `005_telemetry_and_risk.sql` | `tests/risk-integrity.test.ts` | **PASS** (common score `[0, 70]`, camera score `[0, 30]`) |
| **§3.4 Telemetry Completeness** | `005_telemetry_and_risk.sql` | `tests/risk-integrity.test.ts` | **PASS** (`COMPLETE`, `PARTIAL`, `UNAVAILABLE`) |
| **§3.4 Camera Exemption Handling** | `005_telemetry_and_risk.sql` | `tests/risk-integrity.test.ts` | **PASS** (`EXEMPT`/`NOT_MONITORED` consistency) |
| **§3.5 Media Recording Metadata** | `006_media_recordings.sql` | `tests/recording-integrity.test.ts` | **PASS** (recording statuses, validation tiers) |
| **§3.5 Chunk Ingestion Bounds** | `006_media_recordings.sql` | `tests/recording-integrity.test.ts` | **PASS** (chunk index uniqueness, 10MB cap) |
| **§3.5 Legal Hold Protection** | `006_media_recordings.sql` | `tests/recording-integrity.test.ts` | **PASS** (retention index excludes legal hold) |
| **§3.6 Capability Access Grants** | `007_grants_outbox_audits.sql` | `tests/database-schema.test.ts` | **PASS** (grant lookup index & permissions) |
| **§3.6 Transactional Outbox** | `007_grants_outbox_audits.sql` | `tests/database-schema.test.ts` | **PASS** (unprocessed outbox index verified) |
| **§3.6 Append-Only Video Audits** | `007_grants_outbox_audits.sql` | `tests/audit-integrity.test.ts` | **PASS** (`DO INSTEAD NOTHING` suppresses UPDATE/DELETE) |
| **§3.6 Append-Only Cleanup Audits** | `007_grants_outbox_audits.sql` | `tests/audit-integrity.test.ts` | **PASS** (suppresses UPDATE/DELETE, verifies persistence) |
| **§3.6 Append-Only System Audits** | `007_grants_outbox_audits.sql` | `tests/audit-integrity.test.ts` | **PASS** (suppresses UPDATE/DELETE, verifies persistence) |

---

## 6. Automated Test Suite Results

All eight (8) integration test suites pass completely without failure:

```text
 RUN  v1.6.1 F:/work/Projects/safe exam/apps/backend

 ✓ tests/database-schema.test.ts (6 tests)
 ✓ tests/audit-integrity.test.ts (4 tests)
 ✓ tests/migration-runner.test.ts (3 tests)
 ✓ tests/exam-integrity.test.ts (5 tests)
 ✓ tests/risk-integrity.test.ts (3 tests)
 ✓ tests/recording-integrity.test.ts (5 tests)
 ✓ tests/db-pool.test.ts (1 test)
 ✓ tests/health.test.ts (3 tests)

 Test Files  8 passed (8)
      Tests  30 passed (30)
```

### Detailed Breakdown of Invariant Validations:
1. **Catalog Integrity (`database-schema.test.ts`):**
   - Verified that all 20 domain tables exist in schema `public`.
   - Verified extension `pgcrypto` is installed.
   - Verified all 4 security roles (`STUDENT`, `INSTRUCTOR`, `ADMINISTRATOR`, `INTEGRITY_OFFICER`) exist.
   - Verified partial index `idx_one_active_attempt_per_student` definition matches `WHERE ((status)::text = 'IN_PROGRESS'::text)`.
   - Verified all 16 specialized partial and performance indexes exist.
   - Verified all 6 append-only rules exist on audit tables.
2. **Multi-Attempt Concurrency & Retakes (`exam-integrity.test.ts`):**
   - Attempt 1 started in `IN_PROGRESS` -> SUCCESS.
   - Attempt 2 started for same student and same exam in `IN_PROGRESS` -> FAILED with PostgreSQL error `23505` (`unique_violation`).
   - Attempt for a different exam started in `IN_PROGRESS` -> SUCCESS (per-exam scoping).
   - Attempt 1 transitioned to `SUBMITTED` -> SUCCESS.
   - Attempt 2 for original exam started in `IN_PROGRESS` -> SUCCESS (historical retake enabled by partial index).
   - Illegal status string rejected with `23514` (`check_violation`).
   - Score percentages `< 0.00` or `> 100.00` rejected with `23514`.
   - Inverted exam windows (`end_window <= start_window`) rejected with `23514`.
   - Durations `< 5` or `> 360` minutes rejected with `23514`.
3. **Chunk Bounds & Deduplication (`recording-integrity.test.ts`):**
   - Duplicate chunk index for same recording rejected with `23505`.
   - Chunk size of 0 bytes rejected with `23514`.
   - Chunk size exceeding 10MB (10,485,761 bytes) rejected with `23514`.
   - Chunk size of exactly 10MB (10,485,760 bytes) accepted.
   - Negative chunk index (`-1`) rejected with `23514`.
   - Invalid recording status and invalid validation tier rejected with `23514`.
   - Legal hold flag set to `TRUE` confirmed to exclude recording from automated retention sweeps.
4. **Append-Only Auditing Immutability (`audit-integrity.test.ts`):**
   - Direct `UPDATE` query on `video_playback_audits` suppressed by rule (`rowCount = 0`, data unchanged).
   - Direct `DELETE` query on `video_playback_audits` suppressed by rule (`rowCount = 0`, record preserved).
   - Direct `UPDATE` and `DELETE` on `recording_cleanup_audits` suppressed by rule (record preserved).
   - Direct `UPDATE` and `DELETE` on `audit_logs` suppressed by rule (record preserved).
   - Invalid audit actions and target types rejected with `23514`.
5. **Behavioral Telemetry & Risk Bounds (`risk-integrity.test.ts`):**
   - Telemetry event deduplication (`attempt_id, client_event_id`) enforced with `23505`.
   - Invalid event types and negative durations rejected with `23514`.
   - Universal non-camera common risk score `> 70.00` rejected with `23514`.
   - Invalid risk bands and completeness statuses rejected with `23514`.
   - Camera score `> 30.00` rejected with `23514`.
   - Monitored camera status with missing camera score rejected with `23514`.
   - Valid split assessment persisted successfully.
6. **Migration Runner Idempotency (`migration-runner.test.ts`):**
   - Running `runMigrations()` on up-to-date database returned `{ appliedCount: 0, appliedFiles: [] }`.
   - Verified that all 7 migrations (`001` through `007`) are recorded in `_migrations` with non-null `applied_at` timestamps.
   - Verified session-level advisory locking via `pg_try_advisory_lock` and `pg_advisory_unlock`.

---

## 7. Quality Gate Verification

The complete platform test, lint, typecheck, and build pipeline was executed:

| Verification Stage | Command Line | Result | Status |
| :--- | :--- | :--- | :--- |
| **Linting** | `npm run lint` | 0 errors, 0 warnings across workspaces | **PASSED** |
| **TypeScript Typecheck** | `npm run typecheck` | 0 type errors across shared, backend, frontend | **PASSED** |
| **Backend Automated Tests** | `npm test --workspace=@safe-exam/backend` | 8 test files passed (30/30 tests) | **PASSED** |
| **Full Project Build** | `npm run build` | All workspaces built cleanly (`dist/` generated) | **PASSED** |
| **Live Database Health** | `GET /api/v1/health` | HTTP 200 OK (`{"services":{"database":"connected"}}`) | **PASSED** |
| **Migration Idempotency** | `npm run migrate` | 0 migrations pending | **PASSED** |

---

## 8. Architectural Boundaries & Operational Safeguards

1. **Strict Separation from Application Code:**
   Phase 3.1 intentionally excludes user registration endpoints, Argon2id application hashing logic, JWT generation, RBAC Express middleware, exam authoring APIs, and student submission controllers.
2. **Defensive Rule Limits:**
   As documented in [DATABASE_DESIGN.md](file:///f:/work/Projects/safe%20exam/docs/phase-2/DATABASE_DESIGN.md) §3.6, PostgreSQL `DO INSTEAD NOTHING` rules intercept SQL-level updates and deletes from application services and compromised API credentials. They do **not** prevent administrative tampering by a PostgreSQL superuser (`postgres`) or an infrastructure operator with raw disk volume access.
3. **No Database Media Blobs:**
   No audio or video streams are stored in PostgreSQL. The schema strictly enforces storing vault relative paths (`VARCHAR(512)`), server SHA-256 digests (`VARCHAR(128)`), and byte sizes (`BIGINT`), maintaining lean transactional tables.
4. **Authoritative Chunk Hashing Authority:**
   `recording_chunks.server_verified_checksum` is the sole authority for chunk deduplication and assembly integrity. `client_declared_checksum` is retained strictly as diagnostic telemetry.

---

## 9. Conclusion & Phase 3.2 Authorization Recommendation

Phase 3.1 is **100% complete and verified**. The relational schema, constraints, state machines, append-only rules, and indexes are in place on PostgreSQL 16, fully tested and aligned with the architectural specifications.

**Recommendation:** Proceed to **Phase 3.2: Authentication & Authorization Engine** to implement Argon2id password hashing, JWT token issuance with token family rotation, user registration/login endpoints, and RBAC middleware.
