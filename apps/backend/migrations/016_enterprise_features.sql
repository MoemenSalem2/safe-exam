-- Migration 016: Password Reset Tokens and OIDC SSO Identities
-- Tables: password_reset_tokens, sso_identities

CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash VARCHAR(64) NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    used_at TIMESTAMPTZ,
    requested_ip INET,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_password_reset_token_hash_hex CHECK (token_hash ~ '^[0-9a-f]{64}$'),
    CONSTRAINT chk_password_reset_expiry_after_create CHECK (expires_at > created_at)
);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_user_id
    ON password_reset_tokens (user_id);

CREATE INDEX IF NOT EXISTS idx_password_reset_tokens_active_expires
    ON password_reset_tokens (expires_at)
    WHERE used_at IS NULL;

CREATE TABLE IF NOT EXISTS sso_identities (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    provider VARCHAR(64) NOT NULL,
    subject VARCHAR(255) NOT NULL,
    email VARCHAR(255) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    last_login_at TIMESTAMPTZ,
    CONSTRAINT uq_sso_provider_subject UNIQUE (provider, subject)
);

CREATE INDEX IF NOT EXISTS idx_sso_identities_user_id
    ON sso_identities (user_id);

-- Least-privilege runtime and backup grants matching Migration 008/015 separation.
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_app') THEN
        GRANT SELECT, INSERT, UPDATE ON password_reset_tokens TO safe_exam_app;
        REVOKE DELETE, TRUNCATE ON password_reset_tokens FROM safe_exam_app, PUBLIC;
        GRANT SELECT, INSERT, UPDATE ON sso_identities TO safe_exam_app;
        REVOKE DELETE, TRUNCATE ON sso_identities FROM safe_exam_app, PUBLIC;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_backup') THEN
        GRANT SELECT ON password_reset_tokens, sso_identities TO safe_exam_backup;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_unprivileged') THEN
        REVOKE ALL ON password_reset_tokens, sso_identities FROM safe_exam_unprivileged;
    END IF;
END
$$;
