import { createHash, createHmac, randomUUID, timingSafeEqual } from 'crypto';
import { isIP } from 'node:net';
import fs from 'fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'fs';
import path from 'path';
import {
  API_CONSTANTS,
  ChunkUploadResult,
  CreateRecordingSessionInput,
  ExamAttemptStatus,
  ExamRecordingDetail,
  ExamRecordingSummary,
  GrantRecordingAccessInput,
  MediaValidationStatus,
  PlaybackSessionResponse,
  QuarantineRecordingInput,
  RECORDING_STUDENT_NOTICE_TEXT,
  RecordingAccessGrantRecord,
  RecordingChunkRecord,
  RecordingCleanupAuditRecord,
  RecordingPrivacyPolicyStatus,
  RecordingStatus,
  RevokeRecordingAccessInput,
  Role,
  StopRecordingResult,
  StopRecordingSessionInput,
  ToggleLegalHoldInput,
  UpdateRetentionPolicyInput,
  VideoPlaybackAuditRecord,
} from '@safe-exam/shared';
import { pool } from '../../config/database.js';
import { env } from '../../config/env.js';
import { AppError } from '../../middleware/errorHandler.js';

interface InternalPolicyState {
  privacy_gate_approved: boolean;
  system_retention_days: number;
  min_retention_days: number;
  max_retention_days: number;
  lawful_basis_reference: string | null;
  dpia_reference: string | null;
  audio_capture_permitted: boolean;
  updated_at: string | null;
}

const VAULT_ROOT = path.resolve(env.STORAGE_VAULT_PATH);

// Institutional reference format: >=6 chars containing both letters and digits (e.g. DPO-2026-ART6-1E, DPIA-2026-001)
const INSTITUTIONAL_REF_PATTERN = /^(?=.*[A-Za-z])(?=.*\d)[A-Za-z0-9][A-Za-z0-9._:/-]{5,199}$/;

const FAIL_CLOSED_DEFAULT_POLICY: InternalPolicyState = {
  privacy_gate_approved: false,
  system_retention_days: 90,
  min_retention_days: 30,
  max_retention_days: 180,
  lawful_basis_reference: null,
  dpia_reference: null,
  audio_capture_permitted: true,
  updated_at: null,
};

const MAX_INT4 = 2_147_483_647;

function sanitizeIp(ip?: string): string {
  if (!ip) return '127.0.0.1';
  const trimmed = ip.trim();
  if (trimmed === '::1' || trimmed === '::ffff:127.0.0.1') return '127.0.0.1';
  const normalized = trimmed.startsWith('::ffff:') ? trimmed.slice(7) : trimmed;
  return isIP(normalized) !== 0 ? normalized : '127.0.0.1';
}

export class MediaService {
  private isInstitutionalActivationConfigured(): boolean {
    return process.env.ALLOW_PRIVACY_GATE_ACTIVATION === 'true';
  }

  private buildPolicyResponse(state: InternalPolicyState): RecordingPrivacyPolicyStatus {
    const lawfulRef = state.lawful_basis_reference?.trim() || null;
    const dpiaRef = state.dpia_reference?.trim() || null;
    const hasLawfulBasis = Boolean(lawfulRef && INSTITUTIONAL_REF_PATTERN.test(lawfulRef));
    const hasDpia = Boolean(dpiaRef && INSTITUTIONAL_REF_PATTERN.test(dpiaRef));
    const deploymentAuthorized = this.isInstitutionalActivationConfigured();
    const isApproved =
      state.privacy_gate_approved && hasLawfulBasis && hasDpia && deploymentAuthorized;

    return {
      privacy_gate_approved: isApproved,
      local_testing_detection_enabled: process.env.ALLOW_LOCAL_TESTING_DETECTION === 'true',
      status_code: isApproved ? 'APPROVED_ACTIVE' : 'DISABLED_PENDING_DPO_APPROVAL',
      status_message: isApproved
        ? `Institutional DPO recording approval active (${lawfulRef}; DPIA ${dpiaRef}). Retention window: ${state.system_retention_days} days.`
        : 'Live webcam and microphone capture is disabled pending formal institutional Data Protection Officer (DPO) and Legal Department ratification of GDPR Article 6 lawful basis, Article 35 DPIA sign-off, and statutory retention schedules.',
      lawful_basis_reference: lawfulRef,
      dpia_reference: dpiaRef,
      audio_capture_permitted: state.audio_capture_permitted,
      system_retention_days: state.system_retention_days,
      min_retention_days: state.min_retention_days,
      max_retention_days: state.max_retention_days,
      required_dpo_decisions: [
        {
          id: 'DPO-1',
          title: 'GDPR Article 6(1) Lawful Basis Ratification',
          description:
            'Formal legal determination between Article 6(1)(e) public task (enacted in university Study Regulations) and Article 6(1)(a) consent with non-penalizing exam alternatives.',
          resolved: hasLawfulBasis,
        },
        {
          id: 'DPO-2',
          title: 'Ambient Audio Necessity & Proportionality Assessment',
          description:
            'Determination of whether microphone audio capture is proportionate for the examination tier.',
          resolved: isApproved,
        },
        {
          id: 'DPO-3',
          title: 'GDPR Article 35 DPIA Sign-Off',
          description:
            'Completed and signed Data Protection Impact Assessment for domestic audio/video capture.',
          resolved: hasDpia,
        },
        {
          id: 'DPO-4',
          title: 'Retention Window & Legal Hold Policy Ratification',
          description: `Approved active retention bounds (${state.min_retention_days} to ${state.max_retention_days} days; default ${state.system_retention_days} days) aligned with grade appeal statutes.`,
          resolved: isApproved,
        },
        {
          id: 'DPO-5',
          title: 'Third-Party Household Privacy Notice & Exemption Workflow',
          description:
            'Mandatory pre-examination student disclosure notice and non-medical recording_exempt accommodation workflow.',
          resolved: true,
        },
      ],
      student_notice_text: RECORDING_STUDENT_NOTICE_TEXT,
      updated_at: state.updated_at,
    };
  }

  public async getPolicyStatus(queryable?: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>;
  }): Promise<RecordingPrivacyPolicyStatus> {
    try {
      const db = queryable ?? pool;
      const res = await db.query(
        `
        SELECT
          privacy_gate_approved,
          system_retention_days,
          min_retention_days,
          max_retention_days,
          lawful_basis_reference,
          dpia_reference,
          audio_capture_permitted,
          updated_at
        FROM recording_privacy_policies
        WHERE id = 'SYSTEM_DEFAULT';
      `
      );

      if (res.rows.length === 0) {
        return this.buildPolicyResponse(FAIL_CLOSED_DEFAULT_POLICY);
      }

      const row = res.rows[0] as {
        privacy_gate_approved: boolean;
        system_retention_days: number;
        min_retention_days: number;
        max_retention_days: number;
        lawful_basis_reference: string | null;
        dpia_reference: string | null;
        audio_capture_permitted: boolean;
        updated_at: Date | string | null;
      };

      return this.buildPolicyResponse({
        privacy_gate_approved: Boolean(row.privacy_gate_approved),
        system_retention_days: Number(row.system_retention_days),
        min_retention_days: Number(row.min_retention_days),
        max_retention_days: Number(row.max_retention_days),
        lawful_basis_reference: row.lawful_basis_reference ?? null,
        dpia_reference: row.dpia_reference ?? null,
        audio_capture_permitted: Boolean(row.audio_capture_permitted),
        updated_at:
          row.updated_at instanceof Date
            ? row.updated_at.toISOString()
            : row.updated_at
              ? String(row.updated_at)
              : null,
      });
    } catch {
      // Fail-closed: any database read error or missing schema/row keeps privacy gate locked
      return this.buildPolicyResponse(FAIL_CLOSED_DEFAULT_POLICY);
    }
  }

  public async updateRetentionPolicy(
    actorId: string,
    roles: Role[],
    input: UpdateRetentionPolicyInput,
    ipAddress?: string
  ): Promise<RecordingPrivacyPolicyStatus> {
    if (!roles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only elevated administrators can modify institutional recording retention and privacy gate settings'
      );
    }

    if (
      input.min_retention_days > input.system_retention_days ||
      input.system_retention_days > input.max_retention_days
    ) {
      throw new AppError(
        422,
        'RETENTION_BOUNDS_VIOLATION',
        'Retention policy requires min_retention_days <= system_retention_days <= max_retention_days'
      );
    }

    const trimmedLawful = input.lawful_basis_reference?.trim() || null;
    const trimmedDpia = input.dpia_reference?.trim() || null;

    if (input.privacy_gate_approved) {
      if (!this.isInstitutionalActivationConfigured()) {
        throw new AppError(
          403,
          'INSTITUTIONAL_AUTHORIZATION_REQUIRED',
          'Live recording and proctoring activation is locked at the deployment boundary (ALLOW_PRIVACY_GATE_ACTIVATION=false) pending formal institutional DPO and Academic Senate sign-off.'
        );
      }

      if (
        !trimmedLawful ||
        !INSTITUTIONAL_REF_PATTERN.test(trimmedLawful) ||
        !trimmedDpia ||
        !INSTITUTIONAL_REF_PATTERN.test(trimmedDpia)
      ) {
        throw new AppError(
          422,
          'DPO_RATIFICATION_REQUIRED',
          'Enabling live recording capture requires formally formatted alphanumeric lawful_basis_reference and dpia_reference identifiers (e.g. DPO-2026-ART6-1E and DPIA-2026-001).'
        );
      }
    }

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query<{
        privacy_gate_approved: boolean;
        system_retention_days: number;
        min_retention_days: number;
        max_retention_days: number;
        lawful_basis_reference: string | null;
        dpia_reference: string | null;
        audio_capture_permitted: boolean;
        updated_at: Date | null;
      }>(
        `
        SELECT
          privacy_gate_approved,
          system_retention_days,
          min_retention_days,
          max_retention_days,
          lawful_basis_reference,
          dpia_reference,
          audio_capture_permitted,
          updated_at
        FROM recording_privacy_policies
        WHERE id = 'SYSTEM_DEFAULT'
        FOR UPDATE;
      `
      );

      if (lockRes.rows.length === 0) {
        await client.query(
          `
          INSERT INTO recording_privacy_policies (
            id, privacy_gate_approved, system_retention_days, min_retention_days, max_retention_days, audio_capture_permitted
          ) VALUES ('SYSTEM_DEFAULT', FALSE, 90, 30, 180, TRUE)
          ON CONFLICT (id) DO NOTHING;
        `
        );
      }

      const prevRow = lockRes.rows[0] ?? FAIL_CLOSED_DEFAULT_POLICY;
      const previousState: InternalPolicyState = {
        privacy_gate_approved: Boolean(prevRow.privacy_gate_approved),
        system_retention_days: Number(prevRow.system_retention_days),
        min_retention_days: Number(prevRow.min_retention_days),
        max_retention_days: Number(prevRow.max_retention_days),
        lawful_basis_reference: prevRow.lawful_basis_reference ?? null,
        dpia_reference: prevRow.dpia_reference ?? null,
        audio_capture_permitted: Boolean(prevRow.audio_capture_permitted),
        updated_at:
          prevRow.updated_at instanceof Date
            ? prevRow.updated_at.toISOString()
            : prevRow.updated_at
              ? String(prevRow.updated_at)
              : null,
      };

      const updateRes = await client.query<{
        privacy_gate_approved: boolean;
        system_retention_days: number;
        min_retention_days: number;
        max_retention_days: number;
        lawful_basis_reference: string | null;
        dpia_reference: string | null;
        audio_capture_permitted: boolean;
        updated_at: Date;
      }>(
        `
        UPDATE recording_privacy_policies
        SET privacy_gate_approved = $1,
            system_retention_days = $2,
            min_retention_days = $3,
            max_retention_days = $4,
            lawful_basis_reference = $5,
            dpia_reference = $6,
            audio_capture_permitted = $7,
            updated_by = $8,
            updated_at = NOW()
        WHERE id = 'SYSTEM_DEFAULT'
        RETURNING
          privacy_gate_approved,
          system_retention_days,
          min_retention_days,
          max_retention_days,
          lawful_basis_reference,
          dpia_reference,
          audio_capture_permitted,
          updated_at;
      `,
        [
          input.privacy_gate_approved,
          input.system_retention_days,
          input.min_retention_days,
          input.max_retention_days,
          trimmedLawful,
          trimmedDpia,
          input.audio_capture_permitted,
          actorId,
        ]
      );

      const newRow = updateRes.rows[0];
      const nextState: InternalPolicyState = {
        privacy_gate_approved: newRow.privacy_gate_approved,
        system_retention_days: newRow.system_retention_days,
        min_retention_days: newRow.min_retention_days,
        max_retention_days: newRow.max_retention_days,
        lawful_basis_reference: newRow.lawful_basis_reference,
        dpia_reference: newRow.dpia_reference,
        audio_capture_permitted: newRow.audio_capture_permitted,
        updated_at: newRow.updated_at.toISOString(),
      };

      const actorRes = await client.query<{ email: string }>(
        `SELECT email FROM users WHERE id = $1;`,
        [actorId]
      );

      await client.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'EXAM', 'SYSTEM_RECORDING_POLICY', 'UPDATE', $2::jsonb, $3::inet);
      `,
        [
          actorId,
          JSON.stringify({
            event: 'RECORDING_RETENTION_POLICY_UPDATED',
            actor_id: actorId,
            actor_email: actorRes.rows[0]?.email || null,
            deployment_gate_authorized: this.isInstitutionalActivationConfigured(),
            previous: previousState,
            current: nextState,
            reason: input.reason,
            recorded_at: newRow.updated_at.toISOString(),
          }),
          sanitizeIp(ipAddress),
        ]
      );

      const status = await this.getPolicyStatus(client);
      await client.query('COMMIT');
      return status;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  public async logPlaybackAudit(params: {
    recordingId: string;
    userId: string;
    action:
      | 'METADATA_VIEW'
      | 'STREAM_INITIALIZED'
      | 'STREAM_REVOKED'
      | 'DOWNLOAD_ATTEMPT'
      | 'DOWNLOAD_SUCCESS'
      | 'QUARANTINE_OVERRIDE'
      | 'RETENTION_CHANGE';
    result: 'SUCCESS' | 'DENIED' | 'ERROR';
    ipAddress?: string;
    userAgent?: string;
    sessionTokenId?: string | null;
    details?: Record<string, unknown>;
  }): Promise<void> {
    await pool.query(
      `
      INSERT INTO video_playback_audits (
        recording_id, user_id, action, result, ip_address, user_agent, session_token_id, details
      )
      VALUES ($1, $2, $3, $4, $5::inet, $6, $7, $8::jsonb);
    `,
      [
        params.recordingId,
        params.userId,
        params.action,
        params.result,
        sanitizeIp(params.ipAddress),
        params.userAgent || 'SafeExamClient/1.0',
        params.sessionTokenId || null,
        JSON.stringify(params.details || {}),
      ]
    );
  }

  private mapSummaryRow(row: {
    id: string;
    attempt_id: string;
    student_id: string;
    first_name: string;
    last_name: string;
    student_email: string;
    exam_id: string;
    exam_title: string;
    storage_backend: string;
    recording_status: RecordingStatus;
    validation_tier: MediaValidationStatus;
    is_playable: boolean;
    lease_expires_at: Date;
    total_chunks_expected: number | null;
    chunk_count: number;
    has_audio: boolean;
    has_video: boolean;
    mime_type: string;
    video_codec: string | null;
    audio_codec: string | null;
    duration_seconds: number | null;
    file_size_bytes: string | number | null;
    composite_sha256: string | null;
    retention_expiration: Date;
    legal_hold: boolean;
    created_at: Date;
    updated_at: Date;
  }): ExamRecordingSummary {
    return {
      id: row.id,
      attempt_id: row.attempt_id,
      student_id: row.student_id,
      student_name: `${row.first_name} ${row.last_name}`.trim(),
      student_email: row.student_email,
      exam_id: row.exam_id,
      exam_title: row.exam_title,
      storage_backend: row.storage_backend,
      recording_status: row.recording_status,
      validation_tier: row.validation_tier,
      is_playable: row.is_playable,
      lease_expires_at: row.lease_expires_at.toISOString(),
      total_chunks_expected: row.total_chunks_expected,
      chunk_count: row.chunk_count,
      has_audio: row.has_audio,
      has_video: row.has_video,
      mime_type: row.mime_type,
      video_codec: row.video_codec,
      audio_codec: row.audio_codec,
      duration_seconds: row.duration_seconds || 0,
      file_size_bytes: Number(row.file_size_bytes || 0),
      composite_sha256: row.composite_sha256,
      retention_expiration: row.retention_expiration.toISOString(),
      legal_hold: row.legal_hold,
      created_at: row.created_at.toISOString(),
      updated_at: row.updated_at.toISOString(),
    };
  }

  public async createRecordingSession(
    studentId: string,
    input: CreateRecordingSessionInput
  ): Promise<{ recording: ExamRecordingSummary; created: boolean }> {
    const policy = await this.getPolicyStatus();
    if (!policy.privacy_gate_approved) {
      throw new AppError(403, 'RECORDING_PRIVACY_GATE_LOCKED', policy.status_message, {
        status_code: policy.status_code,
        required_dpo_decisions: policy.required_dpo_decisions,
      });
    }

    if (!input.student_acknowledged_notice) {
      throw new AppError(
        400,
        'RECORDING_NOTICE_ACK_REQUIRED',
        'Explicit student acknowledgement of the recording notice is required before starting media capture'
      );
    }

    const attemptRes = await pool.query<{
      id: string;
      exam_id: string;
      student_id: string;
      status: ExamAttemptStatus;
      require_recording: boolean;
      recording_exempt: boolean;
    }>(
      `
      SELECT
        ea.id,
        ea.exam_id,
        ea.student_id,
        ea.status,
        e.require_recording,
        u.recording_exempt
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      JOIN users u ON u.id = ea.student_id
      WHERE ea.id = $1;
    `,
      [input.attempt_id]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const attempt = attemptRes.rows[0];
    if (attempt.student_id !== studentId) {
      throw new AppError(403, 'FORBIDDEN', 'Access denied to this examination attempt');
    }

    if (attempt.status !== ExamAttemptStatus.IN_PROGRESS) {
      throw new AppError(
        409,
        'ATTEMPT_CONCLUDED',
        `Cannot start recording for attempt with status ${attempt.status}`
      );
    }

    if (attempt.recording_exempt) {
      throw new AppError(
        409,
        'STUDENT_RECORDING_EXEMPT',
        'This student account has an approved recording exemption accommodation; media capture is bypassed'
      );
    }

    if (!attempt.require_recording) {
      throw new AppError(
        409,
        'EXAM_RECORDING_DISABLED',
        'Media recording is not enabled for this examination'
      );
    }

    const existingRes = await pool.query<{ id: string }>(
      `SELECT id FROM exam_recordings WHERE attempt_id = $1;`,
      [input.attempt_id]
    );

    if (existingRes.rows.length > 0) {
      await pool.query(
        `
        UPDATE exam_recordings
        SET lease_expires_at = NOW() + INTERVAL '10 minutes',
            updated_at = NOW()
        WHERE id = $1;
      `,
        [existingRes.rows[0].id]
      );
      const summary = await this.getRecordingSummaryById(existingRes.rows[0].id);
      return { recording: summary, created: false };
    }

    const recordingId = randomUUID();
    const relativeVaultPath = `recordings/${recordingId}`;
    const retentionDays = policy.system_retention_days;
    const effectiveHasAudio = policy.audio_capture_permitted ? input.has_audio : false;

    await pool.query(
      `
      INSERT INTO exam_recordings (
        id,
        attempt_id,
        student_id,
        exam_id,
        storage_backend,
        storage_path,
        recording_status,
        validation_tier,
        is_playable,
        lease_expires_at,
        has_audio,
        has_video,
        mime_type,
        video_codec,
        audio_codec,
        retention_expiration
      )
      VALUES (
        $1, $2, $3, $4, 'LOCAL_DISK', $5, 'INITIATED', 'PENDING_VALIDATION', FALSE,
        NOW() + INTERVAL '10 minutes', $6, $7, $8, $9, $10,
        NOW() + ($11::text || ' days')::interval
      );
    `,
      [
        recordingId,
        attempt.id,
        studentId,
        attempt.exam_id,
        relativeVaultPath,
        effectiveHasAudio,
        input.has_video,
        input.mime_type,
        input.video_codec,
        input.audio_codec,
        retentionDays,
      ]
    );

    const summary = await this.getRecordingSummaryById(recordingId);
    return { recording: summary, created: true };
  }

  private async getRecordingSummaryById(recordingId: string): Promise<ExamRecordingSummary> {
    const res = await pool.query<{
      id: string;
      attempt_id: string;
      student_id: string;
      first_name: string;
      last_name: string;
      student_email: string;
      exam_id: string;
      exam_title: string;
      storage_backend: string;
      recording_status: RecordingStatus;
      validation_tier: MediaValidationStatus;
      is_playable: boolean;
      lease_expires_at: Date;
      total_chunks_expected: number | null;
      chunk_count: number;
      has_audio: boolean;
      has_video: boolean;
      mime_type: string;
      video_codec: string | null;
      audio_codec: string | null;
      duration_seconds: number | null;
      file_size_bytes: string | number | null;
      composite_sha256: string | null;
      retention_expiration: Date;
      legal_hold: boolean;
      created_at: Date;
      updated_at: Date;
    }>(
      `
      SELECT
        er.*,
        u.first_name,
        u.last_name,
        u.email AS student_email,
        e.title AS exam_title
      FROM exam_recordings er
      JOIN users u ON u.id = er.student_id
      JOIN exams e ON e.id = er.exam_id
      WHERE er.id = $1;
    `,
      [recordingId]
    );

    if (res.rows.length === 0) {
      throw new AppError(404, 'RECORDING_NOT_FOUND', 'Examination recording not found');
    }

    return this.mapSummaryRow(res.rows[0]);
  }

  /**
   * Multi-phase recoverable chunk ingestion:
   * 1. Pre-transaction staging to unique .part file and authoritative server SHA-256 calculation.
   * 2. Per-chunk PostgreSQL transactional advisory lock.
   * 3. Duplicate / conflict / crash-recovery resolution and atomic rename to canonical .chk file.
   */
  public async uploadChunk(
    studentId: string,
    recordingId: string,
    chunkIndex: number,
    chunkBuffer: Buffer,
    clientDeclaredChecksum?: string
  ): Promise<ChunkUploadResult> {
    if (!Number.isInteger(chunkIndex) || chunkIndex < 0 || chunkIndex > MAX_INT4) {
      throw new AppError(
        400,
        'INVALID_CHUNK_INDEX',
        `chunk_index must be an integer between 0 and ${MAX_INT4}`
      );
    }

    if (!chunkBuffer || chunkBuffer.length === 0 || chunkBuffer.length > 10_485_760) {
      throw new AppError(
        400,
        'INVALID_CHUNK_SIZE',
        'Media chunk size must be between 1 byte and 10 MB (10485760 bytes)'
      );
    }

    let normalizedClientChecksum: string | null = null;
    if (clientDeclaredChecksum !== undefined && clientDeclaredChecksum.trim().length > 0) {
      const trimmed = clientDeclaredChecksum.trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(trimmed)) {
        throw new AppError(
          400,
          'INVALID_HEADER_SYNTAX',
          'X-Client-Checksum must be a valid 64-character hexadecimal SHA-256 digest'
        );
      }
      normalizedClientChecksum = trimmed;
    }

    const recRes = await pool.query<{
      id: string;
      student_id: string;
      recording_status: RecordingStatus;
    }>(`SELECT id, student_id, recording_status FROM exam_recordings WHERE id = $1;`, [
      recordingId,
    ]);

    if (recRes.rows.length === 0) {
      throw new AppError(404, 'RECORDING_NOT_FOUND', 'Recording session not found');
    }

    const rec = recRes.rows[0];
    if (rec.student_id !== studentId) {
      throw new AppError(403, 'FORBIDDEN', 'You do not own this recording session');
    }

    if (
      ![
        RecordingStatus.INITIATED,
        RecordingStatus.UPLOADING,
        RecordingStatus.FINALIZING_RETRY,
      ].includes(rec.recording_status)
    ) {
      throw new AppError(
        409,
        'RECORDING_SESSION_CLOSED',
        `Cannot upload chunks to a recording with status ${rec.recording_status}`
      );
    }

    // Phase 1: Stream to unique temporary staging file outside DB transactions & compute server SHA-256
    const uploadUuid = randomUUID();
    const recDir = path.join(VAULT_ROOT, recordingId);
    const stagingDir = path.join(recDir, 'staging');
    const chunksDir = path.join(recDir, 'chunks');

    await fs.mkdir(stagingDir, { recursive: true });
    await fs.mkdir(chunksDir, { recursive: true });

    const stagingFilePath = path.join(stagingDir, `chunk_${chunkIndex}_${uploadUuid}.part`);
    const canonicalFilePath = path.join(chunksDir, `chunk_${chunkIndex}.chk`);
    const relativeChunkPath = `recordings/${recordingId}/chunks/chunk_${chunkIndex}.chk`;

    const serverSha256 = createHash('sha256').update(chunkBuffer).digest('hex');
    const diagnosticMismatch = Boolean(
      normalizedClientChecksum && normalizedClientChecksum !== serverSha256
    );

    await fs.writeFile(stagingFilePath, chunkBuffer);

    // Phase 2: Acquire transactional advisory lock on (recording_id, chunk_index)
    const client = await pool.connect();
    let publishedToCanonical = false;

    try {
      await client.query('BEGIN');
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1::text), $2);`, [
        recordingId,
        chunkIndex,
      ]);

      const existingChunkRes = await client.query<{
        server_verified_checksum: string;
        chunk_size_bytes: number;
      }>(
        `
        SELECT server_verified_checksum, chunk_size_bytes
        FROM recording_chunks
        WHERE recording_id = $1 AND chunk_index = $2;
      `,
        [recordingId, chunkIndex]
      );

      if (existingChunkRes.rows.length > 0) {
        const existing = existingChunkRes.rows[0];
        await fs.unlink(stagingFilePath).catch(() => {});

        // Case A: Idempotent duplicate retry
        if (existing.server_verified_checksum === serverSha256) {
          await client.query('COMMIT');
          return {
            recording_id: recordingId,
            chunk_index: chunkIndex,
            chunk_size_bytes: existing.chunk_size_bytes,
            server_verified_checksum: serverSha256,
            status: 'DUPLICATE_IDEMPOTENT',
            diagnostic_checksum_mismatch: diagnosticMismatch,
          };
        }

        // Case B: Conflicting chunk payload for already committed index
        await client.query('COMMIT');
        throw new AppError(
          409,
          'MEDIA_CHUNK_CONFLICT',
          `Chunk index ${chunkIndex} is already committed with a different authoritative SHA-256 digest`
        );
      }

      // Case C: Move staged file into canonical chunk vault location
      await fs.rename(stagingFilePath, canonicalFilePath);
      publishedToCanonical = true;

      await client.query(
        `
        INSERT INTO recording_chunks (
          recording_id,
          chunk_index,
          storage_path,
          chunk_size_bytes,
          client_declared_checksum,
          server_verified_checksum,
          uploaded_at
        )
        VALUES ($1, $2, $3, $4, $5, $6, NOW());
      `,
        [
          recordingId,
          chunkIndex,
          relativeChunkPath,
          chunkBuffer.length,
          normalizedClientChecksum,
          serverSha256,
        ]
      );

      await client.query(
        `
        UPDATE exam_recordings
        SET recording_status = 'UPLOADING',
            chunk_count = (SELECT COUNT(*)::integer FROM recording_chunks WHERE recording_id = $1),
            file_size_bytes = (SELECT COALESCE(SUM(chunk_size_bytes), 0)::bigint FROM recording_chunks WHERE recording_id = $1),
            lease_expires_at = NOW() + INTERVAL '10 minutes',
            updated_at = NOW()
        WHERE id = $1;
      `,
        [recordingId]
      );

      await client.query('COMMIT');

      return {
        recording_id: recordingId,
        chunk_index: chunkIndex,
        chunk_size_bytes: chunkBuffer.length,
        server_verified_checksum: serverSha256,
        status: 'COMMITTED',
        diagnostic_checksum_mismatch: diagnosticMismatch,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      await fs.unlink(stagingFilePath).catch(() => {});
      if (publishedToCanonical && !(err instanceof AppError && err.statusCode === 409)) {
        await fs.unlink(canonicalFilePath).catch(() => {});
      }
      throw err;
    } finally {
      client.release();
    }
  }

  public async stopRecordingSession(
    studentId: string,
    recordingId: string,
    input: StopRecordingSessionInput
  ): Promise<StopRecordingResult> {
    const client = await pool.connect();
    const recDir = path.join(VAULT_ROOT, recordingId);
    const chunksDir = path.join(recDir, 'chunks');
    const assembledPath = path.join(recDir, 'assembled.webm');
    const tempAssembledPath = path.join(recDir, `assembled.${randomUUID()}.tmp`);
    let tempFileCreated = false;

    try {
      await client.query('BEGIN');

      const recRes = await client.query<{
        id: string;
        attempt_id: string;
        student_id: string;
        recording_status: RecordingStatus;
        validation_tier: MediaValidationStatus;
        is_playable: boolean;
        chunk_count: number;
        file_size_bytes: string;
        composite_sha256: string | null;
      }>(`SELECT * FROM exam_recordings WHERE id = $1 FOR UPDATE;`, [recordingId]);

      if (recRes.rows.length === 0) {
        throw new AppError(404, 'RECORDING_NOT_FOUND', 'Recording session not found');
      }

      const rec = recRes.rows[0];
      if (rec.student_id !== studentId) {
        throw new AppError(403, 'FORBIDDEN', 'You do not own this recording session');
      }

      if (rec.recording_status === RecordingStatus.COMPLETED) {
        await client.query('COMMIT');
        return {
          recording_id: rec.id,
          recording_status: rec.recording_status,
          validation_tier: rec.validation_tier,
          is_playable: rec.is_playable,
          chunks_received: rec.chunk_count,
          total_chunks_expected: input.total_chunks_expected,
          file_size_bytes: Number(rec.file_size_bytes || 0),
          composite_sha256: rec.composite_sha256,
        };
      }

      if (
        [RecordingStatus.DELETED, RecordingStatus.FAILED, RecordingStatus.ABANDONED].includes(
          rec.recording_status
        )
      ) {
        throw new AppError(
          409,
          'RECORDING_SESSION_CLOSED',
          `Cannot finalize a recording session with terminal status ${rec.recording_status}`
        );
      }

      const chunksRes = await client.query<{
        chunk_index: number;
        chunk_size_bytes: number;
        server_verified_checksum: string;
      }>(
        `
        SELECT chunk_index, chunk_size_bytes, server_verified_checksum
        FROM recording_chunks
        WHERE recording_id = $1
        ORDER BY chunk_index ASC;
      `,
        [recordingId]
      );

      const chunks = chunksRes.rows;
      let totalBytes = 0;
      let missingFileOnDisk = false;
      const compositeHasher = createHash('sha256');
      let finalStatus = RecordingStatus.COMPLETED;
      let finalTier = MediaValidationStatus.AVAILABLE;
      let isPlayable = false;
      let compositeSha256: string | null = null;

      if (chunks.length === 0) {
        finalStatus = RecordingStatus.ABANDONED;
        finalTier = MediaValidationStatus.UNAVAILABLE_CORRUPTED;
        isPlayable = false;
      } else {
        await fs.mkdir(recDir, { recursive: true });
        tempFileCreated = true;
        const outStream = createWriteStream(tempAssembledPath);

        try {
          for (const c of chunks) {
            const cPath = path.join(chunksDir, `chunk_${c.chunk_index}.chk`);
            const chunkHasher = createHash('sha256');

            try {
              const inStream = createReadStream(cPath);
              for await (const rawChunk of inStream) {
                const slice = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
                chunkHasher.update(slice);
                compositeHasher.update(slice);
                totalBytes += slice.length;
                if (!outStream.write(slice)) {
                  await new Promise<void>((resolve, reject) => {
                    const onDrain = () => {
                      cleanup();
                      resolve();
                    };
                    const onError = (err: Error) => {
                      cleanup();
                      reject(err);
                    };
                    const cleanup = () => {
                      outStream.off('drain', onDrain);
                      outStream.off('error', onError);
                    };
                    outStream.once('drain', onDrain);
                    outStream.once('error', onError);
                  });
                }
              }
              if (chunkHasher.digest('hex') !== c.server_verified_checksum) {
                missingFileOnDisk = true;
                break;
              }
            } catch {
              missingFileOnDisk = true;
              break;
            }
          }

          await new Promise<void>((resolve, reject) => {
            outStream.end((err?: Error | null) => (err ? reject(err) : resolve()));
          });
        } catch (streamErr) {
          outStream.destroy();
          throw streamErr;
        }

        const isContiguous =
          chunks.length === input.total_chunks_expected &&
          chunks.every((c, idx) => c.chunk_index === idx);

        if (missingFileOnDisk) {
          await fs.unlink(tempAssembledPath).catch(() => {});
          tempFileCreated = false;
          totalBytes = 0;
          finalStatus = RecordingStatus.FAILED;
          finalTier = MediaValidationStatus.QUARANTINED_TECHNICAL_VALIDATION;
          isPlayable = false;
        } else {
          await fs.rename(tempAssembledPath, assembledPath);
          tempFileCreated = false;
          compositeSha256 = compositeHasher.digest('hex');
          finalStatus = RecordingStatus.COMPLETED;
          finalTier = isContiguous
            ? MediaValidationStatus.AVAILABLE
            : MediaValidationStatus.AVAILABLE_WITH_WARNING;
          isPlayable = true;
        }
      }

      const durationSec = input.duration_seconds > 0 ? input.duration_seconds : chunks.length * 10;

      await client.query(
        `
        UPDATE exam_recordings
        SET recording_status = $1,
            validation_tier = $2,
            is_playable = $3,
            total_chunks_expected = $4,
            chunk_count = $5,
            duration_seconds = $6,
            file_size_bytes = $7,
            composite_sha256 = $8,
            updated_at = NOW()
        WHERE id = $9;
      `,
        [
          finalStatus,
          finalTier,
          isPlayable,
          input.total_chunks_expected,
          chunks.length,
          durationSec,
          totalBytes,
          compositeSha256,
          recordingId,
        ]
      );

      await client.query('COMMIT');

      return {
        recording_id: recordingId,
        recording_status: finalStatus,
        validation_tier: finalTier,
        is_playable: isPlayable,
        chunks_received: chunks.length,
        total_chunks_expected: input.total_chunks_expected,
        file_size_bytes: totalBytes,
        composite_sha256: compositeSha256,
      };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      if (tempFileCreated) {
        await fs.unlink(tempAssembledPath).catch(() => {});
      }
      throw err;
    } finally {
      client.release();
    }
  }

  private async verifyRecordingAccess(
    actorId: string,
    roles: Role[],
    recordingId: string,
    requiredCapability: 'VIEW_OR_STREAM' | 'DOWNLOAD'
  ): Promise<{
    recording: ExamRecordingSummary;
    instructorId: string;
  }> {
    const isAdminOrOfficer =
      roles.includes(Role.ADMINISTRATOR) || roles.includes(Role.INTEGRITY_OFFICER);

    // Deny students and instructors categorically before database lookup to prevent UUID enumeration.
    if (!isAdminOrOfficer) {
      throw new AppError(
        403,
        'RECORDING_ACCESS_PROHIBITED',
        'Students and instructors are strictly prohibited from watching, streaming, or downloading examination recordings'
      );
    }

    const res = await pool.query<{
      instructor_id: string;
    }>(
      `
      SELECT e.instructor_id
      FROM exam_recordings er
      JOIN exams e ON e.id = er.exam_id
      WHERE er.id = $1;
    `,
      [recordingId]
    );

    if (res.rows.length === 0) {
      throw new AppError(404, 'RECORDING_NOT_FOUND', 'Examination recording not found');
    }

    const instructorId = res.rows[0].instructor_id;
    const recording = await this.getRecordingSummaryById(recordingId);

    if (requiredCapability === 'DOWNLOAD') {
      // Download requires an explicit, active DOWNLOAD grant in recording_access_grants
      const grantRes = await pool.query<{ id: string }>(
        `
        SELECT id
        FROM recording_access_grants
        WHERE recording_id = $1
          AND user_id = $2
          AND permission = 'DOWNLOAD'
          AND is_revoked = FALSE
          AND expires_at > NOW();
      `,
        [recordingId, actorId]
      );

      if (grantRes.rows.length === 0) {
        throw new AppError(
          403,
          'DOWNLOAD_GRANT_REQUIRED',
          'Downloading raw media containers requires an explicit active DOWNLOAD access grant'
        );
      }

      return { recording, instructorId };
    }

    return { recording, instructorId };
  }

  public async listRecordings(
    actorId: string,
    roles: Role[]
  ): Promise<{ recordings: ExamRecordingSummary[]; policy_status: RecordingPrivacyPolicyStatus }> {
    const isAdminOrOfficer =
      roles.includes(Role.ADMINISTRATOR) || roles.includes(Role.INTEGRITY_OFFICER);
    const params: unknown[] = [];
    let whereSql = '';

    if (!isAdminOrOfficer) {
      params.push(actorId);
      whereSql = 'WHERE e.instructor_id = $1';
    }

    const res = await pool.query<{
      id: string;
      attempt_id: string;
      student_id: string;
      first_name: string;
      last_name: string;
      student_email: string;
      exam_id: string;
      exam_title: string;
      storage_backend: string;
      recording_status: RecordingStatus;
      validation_tier: MediaValidationStatus;
      is_playable: boolean;
      lease_expires_at: Date;
      total_chunks_expected: number | null;
      chunk_count: number;
      has_audio: boolean;
      has_video: boolean;
      mime_type: string;
      video_codec: string | null;
      audio_codec: string | null;
      duration_seconds: number | null;
      file_size_bytes: string | number | null;
      composite_sha256: string | null;
      retention_expiration: Date;
      legal_hold: boolean;
      created_at: Date;
      updated_at: Date;
    }>(
      `
      SELECT
        er.*,
        u.first_name,
        u.last_name,
        u.email AS student_email,
        e.title AS exam_title
      FROM exam_recordings er
      JOIN users u ON u.id = er.student_id
      JOIN exams e ON e.id = er.exam_id
      ${whereSql}
      ORDER BY er.created_at DESC
      LIMIT 100;
    `,
      params
    );

    return {
      recordings: res.rows.map(r => this.mapSummaryRow(r)),
      policy_status: await this.getPolicyStatus(),
    };
  }

  public async getRecordingByAttemptId(
    actorId: string,
    roles: Role[],
    attemptId: string,
    ipAddress?: string,
    userAgent?: string
  ): Promise<{
    recording: ExamRecordingDetail | null;
    policy_status: RecordingPrivacyPolicyStatus;
  }> {
    const attemptRes = await pool.query<{ id: string; instructor_id: string }>(
      `
      SELECT ea.id, e.instructor_id
      FROM exam_attempts ea
      JOIN exams e ON e.id = ea.exam_id
      WHERE ea.id = $1;
    `,
      [attemptId]
    );

    if (attemptRes.rows.length === 0) {
      throw new AppError(404, 'ATTEMPT_NOT_FOUND', 'Examination attempt not found');
    }

    const isAdminOrOfficer =
      roles.includes(Role.ADMINISTRATOR) || roles.includes(Role.INTEGRITY_OFFICER);
    if (!isAdminOrOfficer && attemptRes.rows[0].instructor_id !== actorId) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have permission to view recording data for this attempt'
      );
    }

    const recRes = await pool.query<{ id: string }>(
      `SELECT id FROM exam_recordings WHERE attempt_id = $1;`,
      [attemptId]
    );

    if (recRes.rows.length === 0) {
      return {
        recording: null,
        policy_status: await this.getPolicyStatus(),
      };
    }

    const detail = await this.getRecordingDetail(
      actorId,
      roles,
      recRes.rows[0].id,
      ipAddress,
      userAgent
    );

    return {
      recording: detail,
      policy_status: await this.getPolicyStatus(),
    };
  }

  public async getRecordingDetail(
    actorId: string,
    roles: Role[],
    recordingId: string,
    ipAddress?: string,
    userAgent?: string
  ): Promise<ExamRecordingDetail> {
    let summary: ExamRecordingSummary;
    try {
      const verified = await this.verifyRecordingAccess(
        actorId,
        roles,
        recordingId,
        'VIEW_OR_STREAM'
      );
      summary = verified.recording;
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 403) {
        await this.logPlaybackAudit({
          recordingId,
          userId: actorId,
          action: 'METADATA_VIEW',
          result: 'DENIED',
          ipAddress,
          userAgent,
          details: { reason: err.message },
        }).catch(auditErr => {
          // eslint-disable-next-line no-console
          console.error('Failed to persist denied metadata view audit:', auditErr);
        });
      }
      throw err;
    }

    await this.logPlaybackAudit({
      recordingId,
      userId: actorId,
      action: 'METADATA_VIEW',
      result: 'SUCCESS',
      ipAddress,
      userAgent,
    });

    const chunksRes = await pool.query<{
      id: string;
      recording_id: string;
      chunk_index: number;
      chunk_size_bytes: number;
      client_declared_checksum: string | null;
      server_verified_checksum: string;
      uploaded_at: Date;
    }>(
      `
      SELECT id, recording_id, chunk_index, chunk_size_bytes, client_declared_checksum, server_verified_checksum, uploaded_at
      FROM recording_chunks
      WHERE recording_id = $1
      ORDER BY chunk_index ASC;
    `,
      [recordingId]
    );

    const auditsRes = await pool.query<{
      id: string;
      recording_id: string;
      user_id: string;
      user_email: string | null;
      first_name: string | null;
      last_name: string | null;
      action: VideoPlaybackAuditRecord['action'];
      result: VideoPlaybackAuditRecord['result'];
      ip_address: string;
      user_agent: string;
      session_token_id: string | null;
      details: Record<string, unknown>;
      created_at: Date;
    }>(
      `
      SELECT
        vpa.id,
        vpa.recording_id,
        vpa.user_id,
        u.email AS user_email,
        u.first_name,
        u.last_name,
        vpa.action,
        vpa.result,
        vpa.ip_address::text AS ip_address,
        vpa.user_agent,
        vpa.session_token_id,
        vpa.details,
        vpa.created_at
      FROM video_playback_audits vpa
      LEFT JOIN users u ON u.id = vpa.user_id
      WHERE vpa.recording_id = $1
      ORDER BY vpa.created_at DESC
      LIMIT 50;
    `,
      [recordingId]
    );

    const cleanupRes = await pool.query<{
      id: string;
      recording_id: string | null;
      storage_path: string;
      chunk_index: number | null;
      reason: RecordingCleanupAuditRecord['reason'];
      reclaimed_bytes: string;
      deleted_at: Date;
    }>(
      `
      SELECT id, recording_id, storage_path, chunk_index, reason, reclaimed_bytes::text, deleted_at
      FROM recording_cleanup_audits
      WHERE recording_id = $1
      ORDER BY deleted_at DESC;
    `,
      [recordingId]
    );

    const grantsRes = await pool.query<{
      id: string;
      recording_id: string;
      user_id: string;
      user_email: string | null;
      first_name: string | null;
      last_name: string | null;
      permission: 'STREAM' | 'DOWNLOAD';
      granted_by: string;
      granted_at: Date;
      expires_at: Date;
      is_revoked: boolean;
      revoked_at: Date | null;
      revocation_reason: string | null;
    }>(
      `
      SELECT
        rag.*,
        u.email AS user_email,
        u.first_name,
        u.last_name
      FROM recording_access_grants rag
      LEFT JOIN users u ON u.id = rag.user_id
      WHERE rag.recording_id = $1
      ORDER BY rag.granted_at DESC;
    `,
      [recordingId]
    );

    const chunks: RecordingChunkRecord[] = chunksRes.rows.map(c => ({
      id: c.id,
      recording_id: c.recording_id,
      chunk_index: c.chunk_index,
      chunk_size_bytes: c.chunk_size_bytes,
      client_declared_checksum: c.client_declared_checksum,
      server_verified_checksum: c.server_verified_checksum,
      uploaded_at: c.uploaded_at.toISOString(),
    }));

    const playbackAudits: VideoPlaybackAuditRecord[] = auditsRes.rows.map(a => ({
      id: a.id,
      recording_id: a.recording_id,
      user_id: a.user_id,
      user_email: a.user_email,
      user_name:
        a.first_name || a.last_name ? `${a.first_name || ''} ${a.last_name || ''}`.trim() : null,
      action: a.action,
      result: a.result,
      ip_address: a.ip_address,
      user_agent: a.user_agent,
      session_token_id: a.session_token_id,
      details: a.details || {},
      created_at: a.created_at.toISOString(),
    }));

    const cleanupAudits: RecordingCleanupAuditRecord[] = cleanupRes.rows.map(c => ({
      id: c.id,
      recording_id: c.recording_id,
      storage_path: c.storage_path,
      chunk_index: c.chunk_index,
      reason: c.reason,
      reclaimed_bytes: Number(c.reclaimed_bytes || 0),
      deleted_at: c.deleted_at.toISOString(),
    }));

    const accessGrants: RecordingAccessGrantRecord[] = grantsRes.rows.map(g => ({
      id: g.id,
      recording_id: g.recording_id,
      user_id: g.user_id,
      user_email: g.user_email,
      user_name:
        g.first_name || g.last_name ? `${g.first_name || ''} ${g.last_name || ''}`.trim() : null,
      permission: g.permission,
      granted_by: g.granted_by,
      granted_at: g.granted_at.toISOString(),
      expires_at: g.expires_at.toISOString(),
      is_revoked: g.is_revoked,
      revoked_at: g.revoked_at ? g.revoked_at.toISOString() : null,
      revocation_reason: g.revocation_reason,
    }));

    return {
      ...summary,
      chunks,
      playback_audits: playbackAudits,
      cleanup_audits: cleanupAudits,
      access_grants: accessGrants,
      policy_status: await this.getPolicyStatus(),
    };
  }

  private signPlaybackToken(payload: {
    sid: string;
    rid: string;
    uid: string;
    exp: number;
  }): string {
    const data = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
    const sig = createHmac('sha256', env.MEDIA_PLAYBACK_SIGNING_SECRET)
      .update(data)
      .digest('base64url');
    return `${data}.${sig}`;
  }

  public verifyPlaybackToken(
    token: string,
    expectedRecordingId: string
  ): { sid: string; rid: string; uid: string; exp: number } {
    const parts = token.split('.');
    if (parts.length !== 2) {
      throw new AppError(403, 'INVALID_PLAYBACK_TOKEN', 'Malformed ephemeral playback token');
    }

    const [data, sig] = parts;
    const expectedSig = createHmac('sha256', env.MEDIA_PLAYBACK_SIGNING_SECRET)
      .update(data)
      .digest('base64url');

    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expectedSig);
    if (sigBuf.length !== expBuf.length || !timingSafeEqual(sigBuf, expBuf)) {
      throw new AppError(403, 'INVALID_PLAYBACK_TOKEN', 'Invalid playback token signature');
    }

    const parsed = JSON.parse(Buffer.from(data, 'base64url').toString('utf8')) as {
      sid: string;
      rid: string;
      uid: string;
      exp: number;
    };

    if (parsed.rid !== expectedRecordingId) {
      throw new AppError(
        403,
        'PLAYBACK_TOKEN_SCOPE_MISMATCH',
        'Playback token is not bound to this recording'
      );
    }

    if (Date.now() > parsed.exp) {
      throw new AppError(403, 'PLAYBACK_TOKEN_EXPIRED', 'Ephemeral playback token has expired');
    }

    return parsed;
  }

  public async createPlaybackSession(
    actorId: string,
    roles: Role[],
    recordingId: string,
    ipAddress?: string,
    userAgent?: string
  ): Promise<PlaybackSessionResponse> {
    let recording: ExamRecordingSummary;
    try {
      const verified = await this.verifyRecordingAccess(
        actorId,
        roles,
        recordingId,
        'VIEW_OR_STREAM'
      );
      recording = verified.recording;
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 403) {
        await this.logPlaybackAudit({
          recordingId,
          userId: actorId,
          action: 'STREAM_INITIALIZED',
          result: 'DENIED',
          ipAddress,
          userAgent,
          details: { reason: err.message },
        }).catch(auditErr => {
          // eslint-disable-next-line no-console
          console.error('Failed to persist denied stream initialization audit:', auditErr);
        });
      }
      throw err;
    }

    if (recording.recording_status === RecordingStatus.DELETED) {
      throw new AppError(
        410,
        'RECORDING_DELETED',
        'Recording media has been purged per retention policy'
      );
    }

    if (
      recording.validation_tier === MediaValidationStatus.QUARANTINED_TECHNICAL_VALIDATION ||
      !recording.is_playable
    ) {
      await this.logPlaybackAudit({
        recordingId,
        userId: actorId,
        action: 'STREAM_INITIALIZED',
        result: 'DENIED',
        ipAddress,
        userAgent,
        details: {
          reason: 'RECORDING_NOT_PLAYABLE_OR_QUARANTINED',
          validation_tier: recording.validation_tier,
        },
      });
      throw new AppError(
        409,
        'RECORDING_NOT_PLAYABLE',
        `Recording is not playable (status: ${recording.recording_status}, tier: ${recording.validation_tier})`
      );
    }

    const sessionTokenId = randomUUID();
    const ttlSeconds = API_CONSTANTS.EPHEMERAL_PLAYBACK_TOKEN_TTL_SECONDS;
    const token = this.signPlaybackToken({
      sid: sessionTokenId,
      rid: recordingId,
      uid: actorId,
      exp: Date.now() + ttlSeconds * 1000,
    });

    await this.logPlaybackAudit({
      recordingId,
      userId: actorId,
      action: 'STREAM_INITIALIZED',
      result: 'SUCCESS',
      ipAddress,
      userAgent,
      sessionTokenId,
    });

    return {
      recording_id: recordingId,
      playback_token: token,
      expires_in: ttlSeconds,
      stream_url: `/api/v1/recordings/${recordingId}/stream?token=${encodeURIComponent(token)}`,
      mime_type: recording.mime_type,
      duration_seconds: recording.duration_seconds,
      file_size_bytes: recording.file_size_bytes,
    };
  }

  public async resolveStreamFile(
    recordingId: string,
    playbackToken: string
  ): Promise<{
    filePath: string;
    fileSize: number;
    mimeType: string;
  }> {
    const claims = this.verifyPlaybackToken(playbackToken, recordingId);

    // Live fail-closed permission re-verification on every Range request
    const userRes = await pool.query<{ is_active: boolean; roles: Role[] }>(
      `
      SELECT
        u.is_active,
        COALESCE(ARRAY_REMOVE(ARRAY_AGG(r.name), NULL), ARRAY[]::varchar[]) AS roles
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id
      WHERE u.id = $1
      GROUP BY u.id;
    `,
      [claims.uid]
    );

    if (userRes.rows.length === 0 || !userRes.rows[0].is_active) {
      throw new AppError(403, 'FORBIDDEN', 'Playback user account is no longer active');
    }

    let recording: ExamRecordingSummary;
    try {
      const verified = await this.verifyRecordingAccess(
        claims.uid,
        userRes.rows[0].roles,
        recordingId,
        'VIEW_OR_STREAM'
      );
      recording = verified.recording;
    } catch (err) {
      if (err instanceof AppError && err.statusCode === 403) {
        await this.logPlaybackAudit({
          recordingId,
          userId: claims.uid,
          action: 'STREAM_REVOKED',
          result: 'DENIED',
          details: { reason: err.message },
        }).catch(auditErr => {
          // eslint-disable-next-line no-console
          console.error('Failed to persist denied stream revocation audit:', auditErr);
        });
      }
      throw err;
    }

    if (
      !recording.is_playable ||
      recording.recording_status === RecordingStatus.DELETED ||
      recording.validation_tier === MediaValidationStatus.QUARANTINED_TECHNICAL_VALIDATION
    ) {
      throw new AppError(403, 'STREAM_REVOKED', 'Recording playback is no longer permitted');
    }

    const assembledPath = path.join(VAULT_ROOT, recordingId, 'assembled.webm');
    if (!existsSync(assembledPath)) {
      throw new AppError(
        404,
        'MEDIA_FILE_NOT_FOUND',
        'Assembled media container not found on disk'
      );
    }

    const stat = await fs.stat(assembledPath);
    return {
      filePath: assembledPath,
      fileSize: stat.size,
      mimeType: recording.mime_type || 'video/webm',
    };
  }

  public async resolveAuthorizedDownload(
    actorId: string,
    roles: Role[],
    recordingId: string,
    ipAddress?: string,
    userAgent?: string
  ): Promise<{
    filePath: string;
    fileSize: number;
    mimeType: string;
    fileName: string;
  }> {
    let recording: ExamRecordingSummary;
    try {
      const verified = await this.verifyRecordingAccess(actorId, roles, recordingId, 'DOWNLOAD');
      recording = verified.recording;
    } catch (err) {
      await this.logPlaybackAudit({
        recordingId,
        userId: actorId,
        action: 'DOWNLOAD_ATTEMPT',
        result: 'DENIED',
        ipAddress,
        userAgent,
        details: { reason: err instanceof Error ? err.message : 'Download denied' },
      }).catch(auditErr => {
        // eslint-disable-next-line no-console
        console.error('Failed to persist denied download attempt audit:', auditErr);
      });
      throw err;
    }

    const assembledPath = path.join(VAULT_ROOT, recordingId, 'assembled.webm');
    if (!recording.is_playable || !existsSync(assembledPath)) {
      await this.logPlaybackAudit({
        recordingId,
        userId: actorId,
        action: 'DOWNLOAD_ATTEMPT',
        result: 'ERROR',
        ipAddress,
        userAgent,
        details: { reason: 'Media container unavailable' },
      });
      throw new AppError(404, 'MEDIA_FILE_NOT_FOUND', 'Assembled media file is unavailable');
    }

    const stat = await fs.stat(assembledPath);
    await this.logPlaybackAudit({
      recordingId,
      userId: actorId,
      action: 'DOWNLOAD_SUCCESS',
      result: 'SUCCESS',
      ipAddress,
      userAgent,
      details: { file_size_bytes: stat.size },
    });

    return {
      filePath: assembledPath,
      fileSize: stat.size,
      mimeType: recording.mime_type || 'video/webm',
      fileName: `recording_${recordingId}.webm`,
    };
  }

  public async toggleLegalHold(
    actorId: string,
    roles: Role[],
    recordingId: string,
    input: ToggleLegalHoldInput,
    ipAddress?: string,
    userAgent?: string
  ): Promise<ExamRecordingDetail> {
    if (!roles.includes(Role.ADMINISTRATOR) && !roles.includes(Role.INTEGRITY_OFFICER)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only administrators or integrity officers can modify recording legal holds'
      );
    }

    const current = await this.getRecordingSummaryById(recordingId);

    await pool.query(
      `
      UPDATE exam_recordings
      SET legal_hold = $1,
          updated_at = NOW()
      WHERE id = $2;
    `,
      [input.legal_hold, recordingId]
    );

    await this.logPlaybackAudit({
      recordingId,
      userId: actorId,
      action: 'RETENTION_CHANGE',
      result: 'SUCCESS',
      ipAddress,
      userAgent,
      details: {
        previous_legal_hold: current.legal_hold,
        new_legal_hold: input.legal_hold,
        reason: input.reason,
      },
    });

    await pool.query(
      `
      INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
      VALUES ($1, 'ATTEMPT', $2, 'UPDATE', $3::jsonb, $4::inet);
    `,
      [
        actorId,
        current.attempt_id,
        JSON.stringify({
          event: 'RECORDING_LEGAL_HOLD_UPDATED',
          recording_id: recordingId,
          previous_legal_hold: current.legal_hold,
          new_legal_hold: input.legal_hold,
          reason: input.reason,
        }),
        sanitizeIp(ipAddress),
      ]
    );

    return this.getRecordingDetail(actorId, roles, recordingId, ipAddress, userAgent);
  }

  public async quarantineRecording(
    actorId: string,
    roles: Role[],
    recordingId: string,
    input: QuarantineRecordingInput,
    ipAddress?: string,
    userAgent?: string
  ): Promise<ExamRecordingDetail> {
    if (!roles.includes(Role.ADMINISTRATOR) && !roles.includes(Role.INTEGRITY_OFFICER)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only administrators or integrity officers can quarantine a recording'
      );
    }

    const current = await this.getRecordingSummaryById(recordingId);

    await pool.query(
      `
      UPDATE exam_recordings
      SET validation_tier = 'QUARANTINED_TECHNICAL_VALIDATION',
          is_playable = FALSE,
          updated_at = NOW()
      WHERE id = $1;
    `,
      [recordingId]
    );

    await this.logPlaybackAudit({
      recordingId,
      userId: actorId,
      action: 'QUARANTINE_OVERRIDE',
      result: 'SUCCESS',
      ipAddress,
      userAgent,
      details: {
        previous_tier: current.validation_tier,
        new_tier: MediaValidationStatus.QUARANTINED_TECHNICAL_VALIDATION,
        reason: input.reason,
      },
    });

    await pool.query(
      `
      INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
      VALUES ($1, 'ATTEMPT', $2, 'UPDATE', $3::jsonb, $4::inet);
    `,
      [
        actorId,
        current.attempt_id,
        JSON.stringify({
          event: 'RECORDING_QUARANTINED',
          recording_id: recordingId,
          reason: input.reason,
        }),
        sanitizeIp(ipAddress),
      ]
    );

    return this.getRecordingDetail(actorId, roles, recordingId, ipAddress, userAgent);
  }

  public async grantRecordingAccess(
    actorId: string,
    roles: Role[],
    recordingId: string,
    input: GrantRecordingAccessInput,
    ipAddress?: string
  ): Promise<RecordingAccessGrantRecord> {
    if (!roles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only administrators can issue explicit recording access grants'
      );
    }

    const recording = await this.getRecordingSummaryById(recordingId);

    const userRes = await pool.query<{
      id: string;
      email: string;
      first_name: string;
      last_name: string;
      roles: Role[];
    }>(
      `
      SELECT
        u.id, u.email, u.first_name, u.last_name,
        COALESCE(ARRAY_REMOVE(ARRAY_AGG(r.name), NULL), ARRAY[]::varchar[]) AS roles
      FROM users u
      LEFT JOIN user_roles ur ON ur.user_id = u.id
      LEFT JOIN roles r ON r.id = ur.role_id
      WHERE u.id = $1
      GROUP BY u.id;
    `,
      [input.user_id]
    );
    if (userRes.rows.length === 0) {
      throw new AppError(404, 'USER_NOT_FOUND', 'Target user for access grant not found');
    }

    const targetRoles = userRes.rows[0].roles || [];
    if (
      !targetRoles.includes(Role.ADMINISTRATOR) &&
      !targetRoles.includes(Role.INTEGRITY_OFFICER)
    ) {
      throw new AppError(
        403,
        'RECORDING_GRANT_PROHIBITED',
        'Recording playback and download grants cannot be issued to students or instructors'
      );
    }

    const expiresAt = new Date(Date.now() + input.expires_in_minutes * 60 * 1000);

    const grantRes = await pool.query<{
      id: string;
      granted_at: Date;
    }>(
      `
      INSERT INTO recording_access_grants (
        recording_id, user_id, permission, granted_by, granted_at, expires_at, is_revoked, revoked_at, revoked_by, revocation_reason
      )
      VALUES ($1, $2, $3, $4, NOW(), $5, FALSE, NULL, NULL, NULL)
      ON CONFLICT (recording_id, user_id, permission) DO UPDATE SET
        granted_by = EXCLUDED.granted_by,
        granted_at = NOW(),
        expires_at = EXCLUDED.expires_at,
        is_revoked = FALSE,
        revoked_at = NULL,
        revoked_by = NULL,
        revocation_reason = NULL
      RETURNING id, granted_at;
    `,
      [recordingId, input.user_id, input.permission, actorId, expiresAt]
    );

    await pool.query(
      `
      INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
      VALUES ($1, 'ATTEMPT', $2, 'UPDATE', $3::jsonb, $4::inet);
    `,
      [
        actorId,
        recording.attempt_id,
        JSON.stringify({
          event: 'RECORDING_ACCESS_GRANTED',
          recording_id: recordingId,
          target_user_id: input.user_id,
          permission: input.permission,
          expires_at: expiresAt.toISOString(),
          reason: input.reason,
        }),
        sanitizeIp(ipAddress),
      ]
    );

    const u = userRes.rows[0];
    return {
      id: grantRes.rows[0].id,
      recording_id: recordingId,
      user_id: u.id,
      user_email: u.email,
      user_name: `${u.first_name} ${u.last_name}`.trim(),
      permission: input.permission,
      granted_by: actorId,
      granted_at: grantRes.rows[0].granted_at.toISOString(),
      expires_at: expiresAt.toISOString(),
      is_revoked: false,
      revoked_at: null,
      revocation_reason: null,
    };
  }

  public async revokeRecordingAccess(
    actorId: string,
    roles: Role[],
    recordingId: string,
    grantId: string,
    input: RevokeRecordingAccessInput,
    ipAddress?: string,
    userAgent?: string
  ): Promise<void> {
    if (!roles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only administrators can revoke recording access grants'
      );
    }

    const grantRes = await pool.query<{ id: string; user_id: string; permission: string }>(
      `
      UPDATE recording_access_grants
      SET is_revoked = TRUE,
          revoked_at = NOW(),
          revoked_by = $1,
          revocation_reason = $2
      WHERE id = $3 AND recording_id = $4
      RETURNING id, user_id, permission;
    `,
      [actorId, input.reason, grantId, recordingId]
    );

    if (grantRes.rows.length === 0) {
      throw new AppError(404, 'GRANT_NOT_FOUND', 'Recording access grant not found');
    }

    await pool.query(
      `
      INSERT INTO authorization_outbox (event_type, aggregate_id, payload, version)
      VALUES ('RECORDING_GRANT_REVOKED', $1, $2::jsonb, 1);
    `,
      [
        recordingId,
        JSON.stringify({
          grant_id: grantId,
          user_id: grantRes.rows[0].user_id,
          permission: grantRes.rows[0].permission,
          reason: input.reason,
        }),
      ]
    );

    await this.logPlaybackAudit({
      recordingId,
      userId: actorId,
      action: 'STREAM_REVOKED',
      result: 'SUCCESS',
      ipAddress,
      userAgent,
      details: {
        revoked_user_id: grantRes.rows[0].user_id,
        permission: grantRes.rows[0].permission,
        reason: input.reason,
      },
    });
  }

  /**
   * Executes the 3-tier retention deletion lifecycle:
   * 1. Unlinks physical media files (.chk and assembled.webm) from private vault.
   * 2. Transitions exam_recordings to recording_status = 'DELETED', is_playable = FALSE, preserving composite_sha256.
   * 3. Deletes rows in recording_chunks and appends an immutable entry to recording_cleanup_audits.
   */
  public async purgeRecordingByRetention(
    actorId: string,
    roles: Role[],
    recordingId: string,
    reason?: string,
    ipAddress?: string
  ): Promise<ExamRecordingDetail> {
    if (!roles.includes(Role.ADMINISTRATOR)) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only administrators can execute recording retention purges'
      );
    }

    let shouldRemoveFiles = false;
    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const lockRes = await client.query<{
        id: string;
        attempt_id: string;
        recording_status: RecordingStatus;
        legal_hold: boolean;
        file_size_bytes: string | number | null;
        composite_sha256: string | null;
      }>(
        `
        SELECT id, attempt_id, recording_status, legal_hold, file_size_bytes, composite_sha256
        FROM exam_recordings
        WHERE id = $1
        FOR UPDATE;
      `,
        [recordingId]
      );

      if (lockRes.rows.length === 0) {
        throw new AppError(404, 'RECORDING_NOT_FOUND', 'Examination recording not found');
      }

      const locked = lockRes.rows[0];
      if (locked.legal_hold) {
        throw new AppError(
          409,
          'LEGAL_HOLD_ACTIVE',
          'Cannot purge a recording while an active legal hold is in place'
        );
      }

      if (locked.recording_status === RecordingStatus.DELETED) {
        await client.query('COMMIT');
        return this.getRecordingDetail(actorId, roles, recordingId, ipAddress);
      }

      const reclaimedBytes = Number(locked.file_size_bytes || 0);

      await client.query(`DELETE FROM recording_chunks WHERE recording_id = $1;`, [recordingId]);

      await client.query(
        `
        UPDATE exam_recordings
        SET recording_status = 'DELETED',
            is_playable = FALSE,
            storage_path = 'PURGED_PER_RETENTION_POLICY',
            chunk_count = 0,
            file_size_bytes = 0,
            updated_at = NOW()
        WHERE id = $1;
      `,
        [recordingId]
      );

      await client.query(
        `
        INSERT INTO recording_cleanup_audits (
          recording_id, storage_path, chunk_index, reason, reclaimed_bytes, deleted_at
        )
        VALUES ($1, $2, NULL, 'RETENTION_SCHEDULED_PURGE', $3, NOW());
      `,
        [recordingId, `recordings/${recordingId}`, reclaimedBytes]
      );

      await client.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, diff_payload, ip_address)
        VALUES ($1, 'ATTEMPT', $2, 'DELETE', $3::jsonb, $4::inet);
      `,
        [
          actorId,
          locked.attempt_id,
          JSON.stringify({
            event: 'RECORDING_PURGED_PER_RETENTION',
            recording_id: recordingId,
            reclaimed_bytes: reclaimedBytes,
            preserved_composite_sha256: locked.composite_sha256,
            reason: reason || 'Scheduled retention expiration purge',
          }),
          sanitizeIp(ipAddress),
        ]
      );

      await client.query('COMMIT');
      shouldRemoveFiles = true;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }

    if (shouldRemoveFiles) {
      const recDir = path.join(VAULT_ROOT, recordingId);
      await fs.rm(recDir, { recursive: true, force: true }).catch(fsErr => {
        // eslint-disable-next-line no-console
        console.error(`Failed to remove purged recording directory ${recDir}:`, fsErr);
      });
    }

    return this.getRecordingDetail(actorId, roles, recordingId, ipAddress);
  }
}

export { createReadStream };
export const mediaService = new MediaService();
