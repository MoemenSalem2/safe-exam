-- Migration 011: Multi-Factor Authentication Core, Challenge & Recovery Storage
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.2.2 MFA Implementation Baseline
-- Owner: safe_exam_dev

-- ============================================================================
-- 1. Extend Users Table with Pending MFA State & Replay Counter
-- ============================================================================

ALTER TABLE public.users
    ADD COLUMN mfa_pending_secret VARCHAR(128),
    ADD COLUMN mfa_pending_expires_at TIMESTAMPTZ,
    ADD COLUMN last_totp_step BIGINT;

-- Invariant 1: mfa_enabled is TRUE if and only if mfa_secret is NOT NULL.
ALTER TABLE public.users
    ADD CONSTRAINT chk_users_mfa_consistency
        CHECK (mfa_enabled = (mfa_secret IS NOT NULL));

-- Invariant 2: Inactive accounts cannot retain active MFA credentials or pending state.
ALTER TABLE public.users
    ADD CONSTRAINT chk_users_inactive_mfa_prohibited
        CHECK (is_active OR (mfa_enabled = FALSE AND mfa_pending_secret IS NULL AND mfa_pending_expires_at IS NULL));

-- Invariant 3: Pending secret and pending expiry must either both be present or both NULL.
ALTER TABLE public.users
    ADD CONSTRAINT chk_users_mfa_pending_consistency
        CHECK (
            (mfa_pending_secret IS NULL AND mfa_pending_expires_at IS NULL) OR
            (mfa_pending_secret IS NOT NULL AND mfa_pending_expires_at IS NOT NULL)
        );

-- Invariant 4: last_totp_step cannot contain a negative counter value.
ALTER TABLE public.users
    ADD CONSTRAINT chk_users_last_totp_step_non_negative
        CHECK (last_totp_step IS NULL OR last_totp_step >= 0);

-- ============================================================================
-- 2. Create PostgreSQL-Backed Login Challenges Table
-- ============================================================================

CREATE TABLE public.mfa_login_challenges (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    token_version_at_issue BIGINT NOT NULL,
    challenge_hash VARCHAR(128) NOT NULL UNIQUE,
    ip_address INET NOT NULL,
    user_agent VARCHAR(500) NULL,
    attempts SMALLINT NOT NULL DEFAULT 0,
    max_attempts SMALLINT NOT NULL DEFAULT 5,
    is_consumed BOOLEAN NOT NULL DEFAULT FALSE,
    consumed_at TIMESTAMPTZ,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_mfa_challenge_attempts 
        CHECK (attempts >= 0 AND attempts <= max_attempts),
    CONSTRAINT chk_mfa_challenge_max_attempts
        CHECK (max_attempts BETWEEN 1 AND 10),
    CONSTRAINT chk_mfa_challenge_consumed 
        CHECK ((is_consumed = FALSE AND consumed_at IS NULL) OR 
               (is_consumed = TRUE AND consumed_at IS NOT NULL)),
    CONSTRAINT chk_mfa_challenge_exhausted
        CHECK (attempts < max_attempts OR is_consumed = TRUE),
    CONSTRAINT chk_mfa_challenge_lifetime
        CHECK (expires_at > created_at AND expires_at <= created_at + INTERVAL '5 minutes')
);

CREATE INDEX idx_mfa_login_challenges_user 
    ON public.mfa_login_challenges (user_id);

CREATE INDEX idx_mfa_login_challenges_user_created 
    ON public.mfa_login_challenges (user_id, created_at);

CREATE INDEX idx_mfa_login_challenges_expiry 
    ON public.mfa_login_challenges (expires_at) 
    WHERE is_consumed = FALSE;

-- ============================================================================
-- 3. Create Selector-Based Single-Use MFA Recovery Codes Table
-- ============================================================================

CREATE TABLE public.mfa_recovery_codes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
    batch_id UUID NOT NULL,
    code_selector VARCHAR(4) NOT NULL,
    code_hash VARCHAR(255) NOT NULL,
    is_used BOOLEAN NOT NULL DEFAULT FALSE,
    used_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_mfa_recovery_user_selector 
        UNIQUE (user_id, code_selector),
    CONSTRAINT chk_mfa_recovery_code_selector 
        CHECK (code_selector ~ '^[0-9A-HJKMNP-TV-Z]{4}$'),
    CONSTRAINT chk_mfa_recovery_codes_used 
        CHECK ((is_used = FALSE AND used_at IS NULL) OR 
               (is_used = TRUE AND used_at IS NOT NULL))
);

CREATE INDEX idx_mfa_recovery_user_unused 
    ON public.mfa_recovery_codes (user_id) 
    WHERE is_used = FALSE;

-- ============================================================================
-- 4. Configure Least-Privilege Runtime Grants (safe_exam_app)
-- ============================================================================

-- Grant operational DML privileges on new MFA tables to safe_exam_app
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mfa_login_challenges TO safe_exam_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.mfa_recovery_codes TO safe_exam_app;

-- Explicitly revoke destructive DDL/TRUNCATE permissions
REVOKE TRUNCATE ON public.mfa_login_challenges FROM safe_exam_app, PUBLIC;
REVOKE TRUNCATE ON public.mfa_recovery_codes FROM safe_exam_app, PUBLIC;

-- Revoke all default PUBLIC permissions
REVOKE ALL ON public.mfa_login_challenges FROM PUBLIC;
REVOKE ALL ON public.mfa_recovery_codes FROM PUBLIC;
