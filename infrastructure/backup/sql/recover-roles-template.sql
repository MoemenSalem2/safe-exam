-- SafeExam Disaster Recovery Cluster Role Bootstrap Template
-- PostgreSQL logical dumps (pg_dump -Fc --no-owner --no-acl) do NOT contain cluster-wide roles.
-- Execute this script as bootstrap DBA/postgres BEFORE or IMMEDIATELY AFTER pg_restore on a clean PostgreSQL server,
-- then apply real per-environment passwords via psql -v / ALTER ROLE (never commit real passwords).

\set ON_ERROR_STOP on

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_dev') THEN
        CREATE ROLE safe_exam_dev WITH LOGIN CREATEDB;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_app') THEN
        CREATE ROLE safe_exam_app WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_unprivileged') THEN
        CREATE ROLE safe_exam_unprivileged WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS NOINHERIT;
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_backup') THEN
        CREATE ROLE safe_exam_backup WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS NOINHERIT;
    END IF;
END
$$;
