-- SafeExam Disaster Recovery Post-Restore Runtime & Backup Permission Re-Application
-- Execute as safe_exam_dev (schema owner) against the restored database AFTER pg_restore --no-owner --no-acl,
-- matching Migrations 008-015 least-privilege grants verbatim.

\set ON_ERROR_STOP on

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO safe_exam_app;
GRANT USAGE ON SCHEMA public TO safe_exam_unprivileged;
GRANT USAGE ON SCHEMA public TO safe_exam_backup;

-- Core operational domain + outbox tables for safe_exam_app
GRANT SELECT, INSERT, UPDATE, DELETE ON
    exams, exam_assignments, questions, answer_options,
    exam_attempts, attempt_answers,
    attempt_events, risk_assessments, risk_assessment_factors,
    technical_incidents,
    exam_recordings, recording_chunks,
    recording_access_grants, authorization_outbox,
    mfa_login_challenges, mfa_recovery_codes,
    refresh_tokens
TO safe_exam_app;

-- users: SELECT, INSERT, UPDATE only (no DELETE)
REVOKE DELETE ON public.users FROM safe_exam_app;
GRANT SELECT, INSERT, UPDATE ON public.users TO safe_exam_app;

-- user_roles: SELECT only for runtime (mutations via SECURITY DEFINER functions)
REVOKE INSERT, UPDATE, DELETE ON public.user_roles FROM safe_exam_app;
GRANT SELECT ON public.user_roles TO safe_exam_app;

-- Static roles table: read-only
GRANT SELECT ON roles TO safe_exam_app;

-- Singleton privacy policy: SELECT, INSERT, UPDATE only (never DELETE/TRUNCATE)
GRANT SELECT, INSERT, UPDATE ON recording_privacy_policies TO safe_exam_app;
REVOKE DELETE, TRUNCATE ON recording_privacy_policies FROM safe_exam_app, PUBLIC;

-- Append-only protected audit tables: SELECT and INSERT only for safe_exam_app
GRANT SELECT, INSERT ON video_playback_audits TO safe_exam_app;
GRANT SELECT, INSERT ON recording_cleanup_audits TO safe_exam_app;
GRANT SELECT, INSERT ON audit_logs TO safe_exam_app;
GRANT SELECT, INSERT ON public.attempt_grade_history TO safe_exam_app;

REVOKE UPDATE, DELETE, TRUNCATE ON video_playback_audits FROM safe_exam_app, PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON recording_cleanup_audits FROM safe_exam_app, PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_logs FROM safe_exam_app, PUBLIC;
REVOKE UPDATE, DELETE, TRUNCATE ON public.attempt_grade_history FROM safe_exam_app, PUBLIC;
REVOKE TRUNCATE ON public.mfa_login_challenges FROM safe_exam_app, PUBLIC;
REVOKE TRUNCATE ON public.mfa_recovery_codes FROM safe_exam_app, PUBLIC;

-- Sequences usage
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO safe_exam_app;

-- SECURITY DEFINER role functions
GRANT EXECUTE ON FUNCTION assign_student_role(UUID) TO safe_exam_app, safe_exam_dev;
REVOKE ALL ON FUNCTION assign_privileged_role(UUID, VARCHAR) FROM PUBLIC, safe_exam_app, safe_exam_backup;
REVOKE ALL ON FUNCTION assign_student_role(UUID) FROM safe_exam_backup;

-- Strict _migrations exclusion for runtime & unprivileged roles
REVOKE ALL ON _migrations FROM safe_exam_unprivileged, safe_exam_app;
REVOKE ALL ON technical_incidents FROM safe_exam_unprivileged;
REVOKE ALL ON recording_privacy_policies FROM safe_exam_unprivileged;

-- Dedicated read-only backup role privileges
GRANT SELECT ON ALL TABLES IN SCHEMA public TO safe_exam_backup;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO safe_exam_backup;
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM safe_exam_backup;
