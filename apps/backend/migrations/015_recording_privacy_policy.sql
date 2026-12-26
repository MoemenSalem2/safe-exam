-- Migration 015: Durable Recording & Proctoring Privacy Policy Singleton
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: Release Governance Hardening
-- Table: recording_privacy_policies

CREATE TABLE IF NOT EXISTS recording_privacy_policies (
    id VARCHAR(32) PRIMARY KEY,
    privacy_gate_approved BOOLEAN NOT NULL DEFAULT FALSE,
    system_retention_days INTEGER NOT NULL DEFAULT 90,
    min_retention_days INTEGER NOT NULL DEFAULT 30,
    max_retention_days INTEGER NOT NULL DEFAULT 180,
    lawful_basis_reference VARCHAR(200),
    dpia_reference VARCHAR(200),
    audio_capture_permitted BOOLEAN NOT NULL DEFAULT TRUE,
    updated_by UUID REFERENCES users(id) ON DELETE SET NULL,
    updated_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_rec_policy_singleton CHECK (id = 'SYSTEM_DEFAULT'),
    CONSTRAINT chk_rec_policy_retention_bounds CHECK (
        min_retention_days >= 1
        AND min_retention_days <= system_retention_days
        AND system_retention_days <= max_retention_days
        AND max_retention_days <= 3650
    ),
    CONSTRAINT chk_rec_policy_approval_refs CHECK (
        NOT privacy_gate_approved OR (
            lawful_basis_reference IS NOT NULL
            AND length(trim(lawful_basis_reference)) >= 6
            AND dpia_reference IS NOT NULL
            AND length(trim(dpia_reference)) >= 6
        )
    )
);

-- Fail-closed initial seed row: ALWAYS starts disabled pending DPO/institutional approval
INSERT INTO recording_privacy_policies (
    id,
    privacy_gate_approved,
    system_retention_days,
    min_retention_days,
    max_retention_days,
    audio_capture_permitted
) VALUES (
    'SYSTEM_DEFAULT',
    FALSE,
    90,
    30,
    180,
    TRUE
)
ON CONFLICT (id) DO NOTHING;

-- Least-privilege runtime grants matching Migration 008/014 separation (never DELETE/TRUNCATE)
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_app') THEN
        GRANT SELECT, INSERT, UPDATE ON recording_privacy_policies TO safe_exam_app;
        REVOKE DELETE, TRUNCATE ON recording_privacy_policies FROM safe_exam_app, PUBLIC;
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'safe_exam_unprivileged') THEN
        REVOKE ALL ON recording_privacy_policies FROM safe_exam_unprivileged;
    END IF;
END
$$;
