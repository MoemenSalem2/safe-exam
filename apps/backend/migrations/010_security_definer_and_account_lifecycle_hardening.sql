-- Migration 010: Security Definer Hardening & Account Lifecycle Baseline
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.1.4 Final Migration History & Security Definer Closeout
-- Purpose:
--   1. Harden SECURITY DEFINER functions with explicit, fixed search_path to prevent hijacking.
--   2. Fully schema-qualify all table, function, and catalog references.
--   3. Explicitly enforce function ownership by schema owner safe_exam_dev.
--   4. Revoke default execution grants from PUBLIC and configure strict least-privilege execution.
--   5. Enforce strict parameter validation on privileged role provisioning.
--   6. Re-assert account credential nullability and active-status integrity constraints.

-- ============================================================================
-- 1. Hardened Controlled Student Role Assignment Function
-- ============================================================================

CREATE OR REPLACE FUNCTION assign_student_role(p_user_id UUID)
RETURNS VOID 
LANGUAGE plpgsql 
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_student_role_id INTEGER;
    v_user_exists BOOLEAN;
BEGIN
    -- Verify target user exists in public.users
    SELECT EXISTS(SELECT 1 FROM public.users WHERE id = p_user_id) INTO v_user_exists;
    IF NOT v_user_exists THEN
        RAISE EXCEPTION 'Target user % does not exist', p_user_id USING ERRCODE = '22000';
    END IF;

    -- Lookup the immutable STUDENT role ID (roles.id is INTEGER)
    SELECT id INTO v_student_role_id FROM public.roles WHERE name = 'STUDENT';
    IF v_student_role_id IS NULL THEN
        RAISE EXCEPTION 'STUDENT role definition missing' USING ERRCODE = '22000';
    END IF;

    -- Insert student role assignment (idempotent)
    INSERT INTO public.user_roles (user_id, role_id)
    VALUES (p_user_id, v_student_role_id)
    ON CONFLICT (user_id, role_id) DO NOTHING;
END;
$$;

-- Ensure ownership belongs strictly to schema owner safe_exam_dev
ALTER FUNCTION assign_student_role(UUID) OWNER TO safe_exam_dev;

-- Revoke all default execution permissions from PUBLIC
REVOKE ALL ON FUNCTION assign_student_role(UUID) FROM PUBLIC;

-- Grant execution to safe_exam_app (runtime self-registration) and safe_exam_dev
GRANT EXECUTE ON FUNCTION assign_student_role(UUID) TO safe_exam_app, safe_exam_dev;

-- ============================================================================
-- 2. Hardened Privileged Role Assignment Function
-- ============================================================================

CREATE OR REPLACE FUNCTION assign_privileged_role(p_user_id UUID, p_role_name VARCHAR)
RETURNS VOID 
LANGUAGE plpgsql 
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_role_id INTEGER;
    v_user_exists BOOLEAN;
BEGIN
    -- Strict validation of allowed privileged roles (prevent dynamic or unexpected role names)
    IF p_role_name NOT IN ('INSTRUCTOR', 'ADMINISTRATOR', 'INTEGRITY_OFFICER') THEN
        RAISE EXCEPTION 'Invalid privileged role name: %. Must be INSTRUCTOR, ADMINISTRATOR, or INTEGRITY_OFFICER', p_role_name 
            USING ERRCODE = '22000';
    END IF;

    -- Verify target user exists in public.users
    SELECT EXISTS(SELECT 1 FROM public.users WHERE id = p_user_id) INTO v_user_exists;
    IF NOT v_user_exists THEN
        RAISE EXCEPTION 'Target user % does not exist', p_user_id USING ERRCODE = '22000';
    END IF;

    -- Lookup target role
    SELECT id INTO v_role_id FROM public.roles WHERE name = p_role_name;
    IF v_role_id IS NULL THEN
        RAISE EXCEPTION 'Role % does not exist in roles table', p_role_name USING ERRCODE = '22000';
    END IF;

    -- Insert role assignment (idempotent)
    INSERT INTO public.user_roles (user_id, role_id)
    VALUES (p_user_id, v_role_id)
    ON CONFLICT (user_id, role_id) DO NOTHING;
END;
$$;

-- Ensure ownership belongs strictly to schema owner safe_exam_dev
ALTER FUNCTION assign_privileged_role(UUID, VARCHAR) OWNER TO safe_exam_dev;

-- Revoke all default execution permissions from PUBLIC and safe_exam_app
REVOKE ALL ON FUNCTION assign_privileged_role(UUID, VARCHAR) FROM PUBLIC, safe_exam_app;

-- Grant execution exclusively to schema owner safe_exam_dev
GRANT EXECUTE ON FUNCTION assign_privileged_role(UUID, VARCHAR) TO safe_exam_dev;

-- ============================================================================
-- 3. Account Credential Nullability & Active-Account Constraint Verification
-- ============================================================================

-- Ensure password_hash allows NULL for deactivated / erased accounts
ALTER TABLE public.users ALTER COLUMN password_hash DROP NOT NULL;

-- Enforce: Active accounts must have a valid password_hash; inactive accounts may have NULL.
ALTER TABLE public.users
    DROP CONSTRAINT IF EXISTS chk_users_active_password,
    ADD CONSTRAINT chk_users_active_password
        CHECK (is_active = FALSE OR password_hash IS NOT NULL);

-- ============================================================================
-- 4. Re-Assert Runtime Privilege Grants
-- ============================================================================

-- Re-assert safe_exam_app permissions on user_roles and users
REVOKE INSERT, UPDATE, DELETE ON public.user_roles FROM safe_exam_app;
GRANT SELECT ON public.user_roles TO safe_exam_app;

REVOKE DELETE ON public.users FROM safe_exam_app;
GRANT SELECT, INSERT, UPDATE ON public.users TO safe_exam_app;
