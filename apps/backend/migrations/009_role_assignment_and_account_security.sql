-- Migration 009: Role Assignment Privilege Restriction & Account Security
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.1.3 Database Privilege & Erasure-Semantics Final Corrections
-- Purpose:
--   1. Revoke direct modification privileges on user_roles and users from safe_exam_app.
--   2. Implement a narrowly scoped SECURITY DEFINER function for assigning the STUDENT role.
--   3. Implement a privileged role assignment function restricted to schema owner safe_exam_dev.
--   4. Allow password_hash nullability for deactivated/erased accounts with active-status check constraint.

-- ============================================================================
-- 1. Restrict Direct Privilege Grants on user_roles and users
-- ============================================================================

-- Revoke direct DML modifications on user_roles from the runtime application role.
-- Runtime role can ONLY read user_roles to evaluate user permissions during session validation.
REVOKE INSERT, UPDATE, DELETE ON user_roles FROM safe_exam_app;
GRANT SELECT ON user_roles TO safe_exam_app;

-- Revoke direct hard DELETE on users from the runtime application role.
-- Runtime operations must deactivate or anonymize accounts via UPDATE, not hard-delete.
REVOKE DELETE ON users FROM safe_exam_app;
GRANT SELECT, INSERT, UPDATE ON users TO safe_exam_app;

-- ============================================================================
-- 2. Controlled Role Assignment Functions
-- ============================================================================

-- Function: assign_student_role
-- Purpose: Narrowly scoped procedure for student self-registration.
-- Grants ONLY the STUDENT role to the specified user.
CREATE OR REPLACE FUNCTION assign_student_role(p_user_id UUID)
RETURNS VOID AS $$
DECLARE
    v_student_role_id INTEGER;
    v_user_exists BOOLEAN;
BEGIN
    -- Verify target user exists
    SELECT EXISTS(SELECT 1 FROM users WHERE id = p_user_id) INTO v_user_exists;
    IF NOT v_user_exists THEN
        RAISE EXCEPTION 'Target user % does not exist', p_user_id USING ERRCODE = '22000';
    END IF;

    -- Lookup the immutable STUDENT role ID (roles.id is INTEGER)
    SELECT id INTO v_student_role_id FROM roles WHERE name = 'STUDENT';
    IF v_student_role_id IS NULL THEN
        RAISE EXCEPTION 'STUDENT role definition missing' USING ERRCODE = '22000';
    END IF;

    -- Insert student role assignment (idempotent)
    INSERT INTO user_roles (user_id, role_id)
    VALUES (p_user_id, v_student_role_id)
    ON CONFLICT (user_id, role_id) DO NOTHING;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- Only safe_exam_app and safe_exam_dev may execute assign_student_role
REVOKE ALL ON FUNCTION assign_student_role(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION assign_student_role(UUID) TO safe_exam_app, safe_exam_dev;

-- Function: assign_privileged_role
-- Purpose: Privileged role provisioning (INSTRUCTOR, ADMINISTRATOR, INTEGRITY_OFFICER).
-- Restricted strictly to schema owner / migration principal (safe_exam_dev).
CREATE OR REPLACE FUNCTION assign_privileged_role(p_user_id UUID, p_role_name VARCHAR)
RETURNS VOID AS $$
DECLARE
    v_role_id INTEGER;
    v_user_exists BOOLEAN;
BEGIN
    -- Verify target user exists
    SELECT EXISTS(SELECT 1 FROM users WHERE id = p_user_id) INTO v_user_exists;
    IF NOT v_user_exists THEN
        RAISE EXCEPTION 'Target user % does not exist', p_user_id USING ERRCODE = '22000';
    END IF;

    -- Lookup target role
    SELECT id INTO v_role_id FROM roles WHERE name = p_role_name;
    IF v_role_id IS NULL THEN
        RAISE EXCEPTION 'Role % does not exist', p_role_name USING ERRCODE = '22000';
    END IF;

    -- Insert role assignment (idempotent)
    INSERT INTO user_roles (user_id, role_id)
    VALUES (p_user_id, v_role_id)
    ON CONFLICT (user_id, role_id) DO NOTHING;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER;

-- safe_exam_app is CATEGORICALLY DENIED execution of assign_privileged_role
REVOKE ALL ON FUNCTION assign_privileged_role(UUID, VARCHAR) FROM PUBLIC, safe_exam_app;
GRANT EXECUTE ON FUNCTION assign_privileged_role(UUID, VARCHAR) TO safe_exam_dev;

-- ============================================================================
-- 3. Account Deactivation & Credential Nullability
-- ============================================================================

-- Drop NOT NULL constraint on password_hash to allow credential erasure for deactivated accounts
ALTER TABLE users ALTER COLUMN password_hash DROP NOT NULL;

-- Enforce: Active accounts must have a valid password_hash; inactive accounts may have NULL.
ALTER TABLE users
    DROP CONSTRAINT IF EXISTS chk_users_active_password,
    ADD CONSTRAINT chk_users_active_password
        CHECK (is_active = FALSE OR password_hash IS NOT NULL);
