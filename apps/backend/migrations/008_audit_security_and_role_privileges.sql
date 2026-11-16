-- Migration 008: Audit Log Security Hardening, Referential Integrity & Role Privileges
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.1.1 Database Security, Concurrency & Migration Consistency Closeout
-- Purpose:
--   1. Enforce strict referential integrity on audit logs (ON DELETE RESTRICT instead of CASCADE/SET NULL)
--      to preserve historical audit evidence unconditionally.
--   2. Replace silent DO INSTEAD NOTHING rules with explicit exception-raising immutability triggers.
--   3. Establish a least-privilege PostgreSQL role model separating migration owner from runtime application role.
--   4. Restrict runtime application role privileges on audit tables to SELECT and INSERT only.

-- ============================================================================
-- 1. Referential Integrity Hardening on Audit Tables
-- ============================================================================

-- video_playback_audits: Deleting an exam_recordings row must NOT cascade-delete audit evidence.
-- Changing FK from ON DELETE CASCADE to ON DELETE RESTRICT guarantees that any attempt to delete
-- a recording with audit history is blocked, requiring soft-deletion (recording_status = 'DELETED').
ALTER TABLE video_playback_audits
    DROP CONSTRAINT IF EXISTS video_playback_audits_recording_id_fkey,
    ADD CONSTRAINT video_playback_audits_recording_id_fkey
        FOREIGN KEY (recording_id) REFERENCES exam_recordings(id) ON DELETE RESTRICT;

-- recording_cleanup_audits: Deleting an exam_recordings row must NOT mutate historical audit records to NULL.
-- Changing FK from ON DELETE SET NULL to ON DELETE RESTRICT preserves historical recording references.
ALTER TABLE recording_cleanup_audits
    DROP CONSTRAINT IF EXISTS recording_cleanup_audits_recording_id_fkey,
    ADD CONSTRAINT recording_cleanup_audits_recording_id_fkey
        FOREIGN KEY (recording_id) REFERENCES exam_recordings(id) ON DELETE RESTRICT;

-- ============================================================================
-- 2. Replace Silent Rules with Explicit Immutability Triggers
-- ============================================================================

-- Drop silent DO INSTEAD NOTHING rules
DROP RULE IF EXISTS no_update_video_audit ON video_playback_audits;
DROP RULE IF EXISTS no_delete_video_audit ON video_playback_audits;
DROP RULE IF EXISTS no_update_cleanup_audit ON recording_cleanup_audits;
DROP RULE IF EXISTS no_delete_cleanup_audit ON recording_cleanup_audits;
DROP RULE IF EXISTS no_update_audit_logs ON audit_logs;
DROP RULE IF EXISTS no_delete_audit_logs ON audit_logs;

-- Reusable trigger function raising explicit exception on unauthorized mutation
CREATE OR REPLACE FUNCTION prevent_audit_log_tampering()
RETURNS TRIGGER AS $$
BEGIN
    RAISE EXCEPTION 'Audit trail immutability violation: % operations are strictly prohibited on table %', TG_OP, TG_TABLE_NAME
        USING ERRCODE = '22000';
END;
$$ LANGUAGE plpgsql;

-- Row-level triggers on UPDATE and DELETE
CREATE OR REPLACE TRIGGER trg_protect_video_playback_audits
    BEFORE UPDATE OR DELETE ON video_playback_audits
    FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_tampering();

CREATE OR REPLACE TRIGGER trg_protect_recording_cleanup_audits
    BEFORE UPDATE OR DELETE ON recording_cleanup_audits
    FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_tampering();

CREATE OR REPLACE TRIGGER trg_protect_audit_logs
    BEFORE UPDATE OR DELETE ON audit_logs
    FOR EACH ROW EXECUTE FUNCTION prevent_audit_log_tampering();

-- Statement-level triggers on TRUNCATE
CREATE OR REPLACE TRIGGER trg_protect_truncate_video_audits
    BEFORE TRUNCATE ON video_playback_audits
    FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_log_tampering();

CREATE OR REPLACE TRIGGER trg_protect_truncate_cleanup_audits
    BEFORE TRUNCATE ON recording_cleanup_audits
    FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_log_tampering();

CREATE OR REPLACE TRIGGER trg_protect_truncate_audit_logs
    BEFORE TRUNCATE ON audit_logs
    FOR EACH STATEMENT EXECUTE FUNCTION prevent_audit_log_tampering();

-- ============================================================================
-- 3. Least-Privilege Role Model & Access Grants
-- ============================================================================

-- Create normal runtime application role (unprivileged login role)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_app') THEN
        CREATE ROLE safe_exam_app WITH LOGIN PASSWORD 'safe_exam_app_runtime_secret' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
END
$$;

-- Create an unprivileged role for negative security & access denial testing
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_unprivileged') THEN
        CREATE ROLE safe_exam_unprivileged WITH LOGIN PASSWORD 'safe_exam_unprivileged_secret' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
    END IF;
END
$$;

-- Revoke default schema creation from public
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO safe_exam_app;
GRANT USAGE ON SCHEMA public TO safe_exam_unprivileged;

-- Normal domain and application data tables: full DML for application operations
GRANT SELECT, INSERT, UPDATE, DELETE ON 
    users, user_roles, refresh_tokens,
    exams, exam_assignments, questions, answer_options,
    exam_attempts, attempt_answers,
    attempt_events, risk_assessments, risk_assessment_factors,
    exam_recordings, recording_chunks,
    recording_access_grants, authorization_outbox
TO safe_exam_app;

-- Static roles table: read-only
GRANT SELECT ON roles TO safe_exam_app;

-- Sequences usage
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO safe_exam_app;

-- PROTECTED AUDIT TABLES: safe_exam_app has ONLY SELECT and INSERT privileges.
-- UPDATE, DELETE, and TRUNCATE are explicitly REVOKED.
GRANT SELECT, INSERT ON video_playback_audits TO safe_exam_app;
GRANT SELECT, INSERT ON recording_cleanup_audits TO safe_exam_app;
GRANT SELECT, INSERT ON audit_logs TO safe_exam_app;

REVOKE UPDATE, DELETE, TRUNCATE ON video_playback_audits FROM safe_exam_app, PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON recording_cleanup_audits FROM safe_exam_app, PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM safe_exam_app, PUBLIC;

-- Unprivileged role: deny all access to audit tables and migrations
REVOKE ALL ON video_playback_audits FROM safe_exam_unprivileged;
REVOKE ALL ON recording_cleanup_audits FROM safe_exam_unprivileged;
REVOKE ALL ON audit_logs FROM safe_exam_unprivileged;
REVOKE ALL ON _migrations FROM safe_exam_unprivileged, safe_exam_app;
