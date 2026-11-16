-- Migration 006: Media Recording, Chunk Ingestion & Private Storage Subsystem
-- Project: Secure Smart Examination Platform with Anti-Cheat Behavioral Monitoring
-- Phase: 3.1 Database Schema Implementation & Integrity Validation
-- Tables: exam_recordings, recording_chunks

-- 1. Examination Media Recording Metadata
CREATE TABLE IF NOT EXISTS exam_recordings (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    attempt_id UUID NOT NULL UNIQUE REFERENCES exam_attempts(id) ON DELETE RESTRICT,
    student_id UUID NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
    exam_id UUID NOT NULL REFERENCES exams(id) ON DELETE RESTRICT,
    storage_backend VARCHAR(32) NOT NULL DEFAULT 'LOCAL_DISK',
    storage_path VARCHAR(512) NOT NULL,
    recording_status VARCHAR(32) NOT NULL DEFAULT 'INITIATED',
    validation_tier VARCHAR(32) NOT NULL DEFAULT 'PENDING_VALIDATION',
    is_playable BOOLEAN NOT NULL DEFAULT FALSE,
    lease_expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '10 minutes'),
    total_chunks_expected INTEGER,
    chunk_count INTEGER NOT NULL DEFAULT 0,
    has_audio BOOLEAN NOT NULL DEFAULT TRUE,
    has_video BOOLEAN NOT NULL DEFAULT TRUE,
    mime_type VARCHAR(64) NOT NULL DEFAULT 'video/webm',
    video_codec VARCHAR(32) DEFAULT 'vp8',
    audio_codec VARCHAR(32) DEFAULT 'opus',
    duration_seconds INTEGER DEFAULT 0,
    file_size_bytes BIGINT DEFAULT 0,
    composite_sha256 VARCHAR(128),
    av_start_offset_ms INTEGER,
    av_duration_diff_ms INTEGER,
    av_drift_slope NUMERIC(6,4),
    retention_expiration TIMESTAMPTZ NOT NULL,
    legal_hold BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_exam_recordings_status CHECK (
        recording_status IN (
            'INITIATED', 'UPLOADING', 'FINALIZING', 'FINALIZING_RETRY',
            'COMPLETED', 'FAILED', 'EXPIRED', 'ABANDONED', 'DELETED'
        )
    ),
    CONSTRAINT chk_exam_recordings_tier CHECK (
        validation_tier IN (
            'PENDING_VALIDATION', 'AVAILABLE', 'AVAILABLE_WITH_WARNING',
            'QUARANTINED_TECHNICAL_VALIDATION', 'UNAVAILABLE_CORRUPTED'
        )
    )
);

CREATE INDEX IF NOT EXISTS idx_exam_recordings_exam ON exam_recordings(exam_id);
CREATE INDEX IF NOT EXISTS idx_exam_recordings_student ON exam_recordings(student_id);
CREATE INDEX IF NOT EXISTS idx_exam_recordings_status ON exam_recordings(recording_status);
CREATE INDEX IF NOT EXISTS idx_exam_recordings_lease ON exam_recordings(lease_expires_at) 
WHERE recording_status IN ('INITIATED', 'UPLOADING', 'FINALIZING');
CREATE INDEX IF NOT EXISTS idx_exam_recordings_retention ON exam_recordings(retention_expiration) 
WHERE recording_status != 'DELETED' AND legal_hold = FALSE;

-- 2. Discrete Uploaded Media Slices
CREATE TABLE IF NOT EXISTS recording_chunks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    recording_id UUID NOT NULL REFERENCES exam_recordings(id) ON DELETE CASCADE,
    chunk_index INTEGER NOT NULL,
    storage_path VARCHAR(512) NOT NULL,
    chunk_size_bytes INTEGER NOT NULL,
    client_declared_checksum VARCHAR(128),
    server_verified_checksum VARCHAR(128) NOT NULL,
    uploaded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT uq_recording_chunks_rec_index UNIQUE (recording_id, chunk_index),
    CONSTRAINT chk_recording_chunks_index CHECK (chunk_index >= 0),
    CONSTRAINT chk_recording_chunks_size CHECK (chunk_size_bytes > 0 AND chunk_size_bytes <= 10485760)
);

CREATE INDEX IF NOT EXISTS idx_recording_chunks_lookup ON recording_chunks(recording_id, chunk_index);
