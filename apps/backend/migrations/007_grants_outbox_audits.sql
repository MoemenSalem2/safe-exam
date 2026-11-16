-- Migration 007: Access Grants, Transactional Outbox & Defensive Auditing
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.1 Database Schema Implementation & Integrity Validation
-- Tables: recording_access_grants, authorization_outbox, video_playback_audits, recording_cleanup_audits, audit_logs

-- 1. Explicit Revocable Media Access Grants
CREATE TABLE IF NOT EXISTS recording_access_grants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recording_id UUID NOT NULL REFERENCES exam_recordings(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    permission VARCHAR(32) NOT NULL,
    granted_by UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    granted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
    revoked_at TIMESTAMPTZ,
    revoked_by UUID REFERENCES users(id) ON DELETE SET NULL,
    revocation_reason TEXT,
    CONSTRAINT uq_recording_access_grants UNIQUE (recording_id, user_id, permission),
    CONSTRAINT chk_recording_access_grants_perm CHECK (permission IN ('STREAM', 'DOWNLOAD'))
);

CREATE INDEX IF NOT EXISTS idx_access_grants_lookup ON recording_access_grants(recording_id, user_id, permission) 
WHERE is_revoked = FALSE;
CREATE INDEX IF NOT EXISTS idx_access_grants_user ON recording_access_grants(user_id);

-- 2. Transactional Authorization Outbox (Redis synchronization guarantee)
CREATE TABLE IF NOT EXISTS authorization_outbox (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    event_type VARCHAR(64) NOT NULL,
    aggregate_id VARCHAR(128) NOT NULL,
    payload JSONB NOT NULL,
    version BIGINT NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    processed_at TIMESTAMPTZ,
    retry_count INTEGER NOT NULL DEFAULT 0,
    last_error TEXT
);

CREATE INDEX IF NOT EXISTS idx_auth_outbox_unprocessed ON authorization_outbox(created_at) 
WHERE processed_at IS NULL;

-- 3. Defensible Video Playback Audits (Append-only)
CREATE TABLE IF NOT EXISTS video_playback_audits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recording_id UUID NOT NULL REFERENCES exam_recordings(id) ON DELETE CASCADE,
    user_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    action VARCHAR(32) NOT NULL,
    result VARCHAR(16) NOT NULL,
    ip_address INET NOT NULL,
    user_agent TEXT NOT NULL,
    session_token_id UUID,
    details JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_video_playback_audits_action CHECK (
        action IN (
            'METADATA_VIEW', 'STREAM_INITIALIZED', 'STREAM_REVOKED',
            'DOWNLOAD_ATTEMPT', 'DOWNLOAD_SUCCESS', 'QUARANTINE_OVERRIDE',
            'RETENTION_CHANGE'
        )
    ),
    CONSTRAINT chk_video_playback_audits_result CHECK (result IN ('SUCCESS', 'DENIED', 'ERROR'))
);

-- Append-only database rules: updates and deletes are silently converted to no-ops
CREATE OR REPLACE RULE no_update_video_audit AS ON UPDATE TO video_playback_audits DO INSTEAD NOTHING;
CREATE OR REPLACE RULE no_delete_video_audit AS ON DELETE TO video_playback_audits DO INSTEAD NOTHING;

CREATE INDEX IF NOT EXISTS idx_video_playback_audits_recording ON video_playback_audits(recording_id);
CREATE INDEX IF NOT EXISTS idx_video_playback_audits_user ON video_playback_audits(user_id);

-- 4. Recording Storage Cleanup Audits (Append-only)
CREATE TABLE IF NOT EXISTS recording_cleanup_audits (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recording_id UUID REFERENCES exam_recordings(id) ON DELETE SET NULL,
    storage_path VARCHAR(512) NOT NULL,
    chunk_index INTEGER,
    reason VARCHAR(64) NOT NULL,
    reclaimed_bytes BIGINT NOT NULL DEFAULT 0,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_recording_cleanup_audits_reason CHECK (
        reason IN ('ORPHAN_STAGING_EXPIRED', 'ABANDONED_SESSION_PURGED', 'RETENTION_SCHEDULED_PURGE')
    )
);

-- Append-only database rules: updates and deletes are silently converted to no-ops
CREATE OR REPLACE RULE no_update_cleanup_audit AS ON UPDATE TO recording_cleanup_audits DO INSTEAD NOTHING;
CREATE OR REPLACE RULE no_delete_cleanup_audit AS ON DELETE TO recording_cleanup_audits DO INSTEAD NOTHING;

CREATE INDEX IF NOT EXISTS idx_cleanup_audits_recording ON recording_cleanup_audits(recording_id);

-- 5. System-wide Administrative Audit Trail (Append-only)
CREATE TABLE IF NOT EXISTS audit_logs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    actor_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    target_type VARCHAR(64) NOT NULL,
    target_id VARCHAR(128) NOT NULL,
    action VARCHAR(64) NOT NULL,
    diff_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
    ip_address INET NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_audit_logs_target_type CHECK (target_type IN ('EXAM', 'USER', 'QUESTION', 'ATTEMPT')),
    CONSTRAINT chk_audit_logs_action CHECK (action IN ('CREATE', 'UPDATE', 'DELETE', 'PUBLISH', 'OVERRIDE_GRADE'))
);

-- Append-only database rules: updates and deletes are silently converted to no-ops
CREATE OR REPLACE RULE no_update_audit_logs AS ON UPDATE TO audit_logs DO INSTEAD NOTHING;
CREATE OR REPLACE RULE no_delete_audit_logs AS ON DELETE TO audit_logs DO INSTEAD NOTHING;

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor ON audit_logs(actor_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_target ON audit_logs(target_type, target_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs(created_at);
