-- SafeExam Dedicated Least-Privilege PostgreSQL Backup Role Provisioning
-- Run as the PostgreSQL schema owner / bootstrap DBA role (e.g. safe_exam_dev or postgres)
-- against the target SafeExam database after migrations 001-015 are applied.
--
-- Required psql variables (pass via -v db_name=... -v backup_password=...):
--   psql -U safe_exam_dev -d safe_exam_db -v db_name=safe_exam_db -v backup_password='...' -f provision-backup-role.sql

\set ON_ERROR_STOP on

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_backup') THEN
        CREATE ROLE safe_exam_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
    ELSE
        ALTER ROLE safe_exam_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
    END IF;
END
$$;

ALTER ROLE safe_exam_backup WITH PASSWORD :'backup_password';

GRANT CONNECT ON DATABASE :"db_name" TO safe_exam_backup;
REVOKE CREATE ON SCHEMA public FROM safe_exam_backup;
GRANT USAGE ON SCHEMA public TO safe_exam_backup;

-- Minimum read-only privileges needed by pg_dump (-Fc) across all 25 app tables + _migrations + sequences
GRANT SELECT ON ALL TABLES IN SCHEMA public TO safe_exam_backup;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO safe_exam_backup;

-- Automatically grant read-only access on any future migrated tables/sequences
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO safe_exam_backup;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO safe_exam_backup;

-- Explicit negative defense-in-depth revocations
REVOKE INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER ON ALL TABLES IN SCHEMA public FROM safe_exam_backup;
REVOKE ALL ON FUNCTION assign_student_role(UUID) FROM PUBLIC, safe_exam_backup;
REVOKE ALL ON FUNCTION assign_privileged_role(UUID, VARCHAR) FROM PUBLIC, safe_exam_backup;
