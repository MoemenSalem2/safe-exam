import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import argon2 from 'argon2';
import { createHash, createHmac, randomUUID } from 'crypto';
import { createApp } from '../src/app.js';
import { migrationPool } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { authService } from '../src/modules/auth/auth.service.js';
import { MediaService } from '../src/modules/media/media.service.js';
import { ExamAttemptStatus, MediaValidationStatus, RecordingStatus, Role } from '@safe-exam/shared';

describe('Phase 4 — Webcam & Microphone Recording Lifecycle & Privacy Gate Suite', () => {
  const app = createApp();
  const testPrefix = 'p4_media_rec_';
  const testPassword = 'Password123!@#MediaTest';

  let adminId: string;
  let adminToken: string;
  let instructorId: string;
  let instructorToken: string;
  let otherInstructorToken: string;
  let studentId: string;
  let studentToken: string;
  let examId: string;
  let attemptId: string;
  let recordingId: string;
  let grantId: string;

  const cleanupTestData = async () => {
    try {
      await migrationPool.query('ALTER TABLE recording_cleanup_audits DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM recording_cleanup_audits WHERE recording_id IN (
          SELECT r.id FROM exam_recordings r
          JOIN exam_attempts ea ON ea.id = r.attempt_id
          WHERE ea.student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query('ALTER TABLE recording_cleanup_audits ENABLE TRIGGER ALL;');

      await migrationPool.query('ALTER TABLE video_playback_audits DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM video_playback_audits WHERE recording_id IN (
          SELECT r.id FROM exam_recordings r
          JOIN exam_attempts ea ON ea.id = r.attempt_id
          WHERE ea.student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query('ALTER TABLE video_playback_audits ENABLE TRIGGER ALL;');

      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(
        `DELETE FROM audit_logs WHERE actor_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

      await migrationPool.query(
        `DELETE FROM recording_access_grants WHERE recording_id IN (
          SELECT r.id FROM exam_recordings r
          JOIN exam_attempts ea ON ea.id = r.attempt_id
          WHERE ea.student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM recording_chunks WHERE recording_id IN (
          SELECT r.id FROM exam_recordings r
          JOIN exam_attempts ea ON ea.id = r.attempt_id
          WHERE ea.student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_recordings WHERE attempt_id IN (
          SELECT id FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
        );`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_attempts WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exam_assignments WHERE student_id IN (SELECT id FROM users WHERE email LIKE $1)
           OR exam_id IN (SELECT id FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1));`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(
        `DELETE FROM exams WHERE instructor_id IN (SELECT id FROM users WHERE email LIKE $1);`,
        [`${testPrefix}%`]
      );
      await migrationPool.query(`DELETE FROM users WHERE email LIKE $1;`, [`${testPrefix}%`]);
    } catch {
      await migrationPool
        .query('ALTER TABLE recording_cleanup_audits ENABLE TRIGGER ALL;')
        .catch(() => {});
      await migrationPool
        .query('ALTER TABLE video_playback_audits ENABLE TRIGGER ALL;')
        .catch(() => {});
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;').catch(() => {});
    }
  };

  beforeAll(async () => {
    await cleanupTestData();
    const passwordHash = await argon2.hash(testPassword);

    const createTestUser = async (suffix: string, first: string, last: string, role: Role) => {
      const email = `${testPrefix}${suffix}@university.edu`;
      const res = await migrationPool.query<{ id: string }>(
        `INSERT INTO users (email, password_hash, first_name, last_name, is_active, mfa_enabled)
         VALUES ($1, $2, $3, $4, TRUE, FALSE)
         RETURNING id;`,
        [email, passwordHash, first, last]
      );
      const userId = res.rows[0].id;
      if (role === Role.STUDENT) {
        await migrationPool.query('SELECT assign_student_role($1);', [userId]);
      } else {
        await migrationPool.query('SELECT assign_privileged_role($1, $2);', [userId, role]);
      }
      const token = authService.generateAccessToken({
        id: userId,
        email,
        roles: [role],
        token_version: 1,
      });
      return { userId, token };
    };

    const adm = await createTestUser('admin', 'Alan', 'Admin', Role.ADMINISTRATOR);
    adminId = adm.userId;
    adminToken = adm.token;

    const inst = await createTestUser('inst', 'Irene', 'Instructor', Role.INSTRUCTOR);
    instructorId = inst.userId;
    instructorToken = inst.token;

    const otherInst = await createTestUser('other_inst', 'Oscar', 'Other', Role.INSTRUCTOR);
    otherInstructorToken = otherInst.token;

    const stud = await createTestUser('stud', 'Sam', 'Student', Role.STUDENT);
    studentId = stud.userId;
    studentToken = stud.token;

    const now = new Date();
    const startWindow = new Date(now.getTime() - 10 * 60 * 1000).toISOString();
    const endWindow = new Date(now.getTime() + 60 * 60 * 1000).toISOString();

    const examRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO exams (
        instructor_id, title, description, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published, require_recording, require_face_detection
      ) VALUES ($1, $2, $3, 45, 50, 2, $4, $5, TRUE, TRUE, FALSE)
      RETURNING id;`,
      [
        instructorId,
        `${testPrefix}Proctored Exam`,
        'Media recording test exam',
        startWindow,
        endWindow,
      ]
    );
    examId = examRes.rows[0].id;

    await migrationPool.query(
      `INSERT INTO exam_assignments (exam_id, student_id) VALUES ($1, $2);`,
      [examId, studentId]
    );

    const attemptRes = await migrationPool.query<{ id: string }>(
      `INSERT INTO exam_attempts (exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent)
       VALUES ($1, $2, 1, $3, NOW(), NOW() + INTERVAL '45 minutes', '127.0.0.1', 'vitest-supertest')
       RETURNING id;`,
      [examId, studentId, ExamAttemptStatus.IN_PROGRESS]
    );
    attemptId = attemptRes.rows[0].id;
  });

  afterAll(async () => {
    // Always restore default privacy gate lock and deployment flag after test run
    process.env.ALLOW_PRIVACY_GATE_ACTIVATION = 'false';
    await request(app)
      .put('/api/v1/admin/settings/retention')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        privacy_gate_approved: false,
        system_retention_days: 90,
        min_retention_days: 30,
        max_retention_days: 180,
        audio_capture_permitted: true,
        lawful_basis_reference: null,
        dpia_reference: null,
        reason: 'Restore default pending DPO approval state after test suite',
      })
      .catch(() => {});
    await cleanupTestData();
  });

  it('defaults to DISABLED_PENDING_DPO_APPROVAL and rejects live recording session creation with 403', async () => {
    const policyRes = await request(app)
      .get('/api/v1/recordings/policy-status')
      .set('Authorization', `Bearer ${studentToken}`);

    expect(policyRes.status).toBe(200);
    expect(policyRes.body.data.privacy_gate_approved).toBe(false);
    expect(policyRes.body.data.status_code).toBe('DISABLED_PENDING_DPO_APPROVAL');
    expect(policyRes.body.data.required_dpo_decisions.length).toBe(5);

    const blockedStart = await request(app)
      .post('/api/v1/recordings/sessions')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        attempt_id: attemptId,
        student_acknowledged_notice: true,
        has_video: true,
        has_audio: true,
        mime_type: 'video/webm',
      });

    expect(blockedStart.status).toBe(403);
    expect(blockedStart.body.error.code).toBe('RECORDING_PRIVACY_GATE_LOCKED');
  });

  it('enforces institutional deployment gate, reference format validation, DB persistence, audit trail, and fail-closed reads', async () => {
    // 1. Default deployment boundary blocks even an Administrator from enabling privacy gate
    delete process.env.ALLOW_PRIVACY_GATE_ACTIVATION;
    const lockedAdminAttempt = await request(app)
      .put('/api/v1/admin/settings/retention')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        privacy_gate_approved: true,
        system_retention_days: 30,
        min_retention_days: 14,
        max_retention_days: 90,
        lawful_basis_reference: 'DPO-2026-ART6-1E-RATIFIED',
        dpia_reference: 'DPIA-2026-SAFEEXAM-APPROVED',
        reason: 'Must fail when ALLOW_PRIVACY_GATE_ACTIVATION is unset/false',
      });
    expect(lockedAdminAttempt.status).toBe(403);
    expect(lockedAdminAttempt.body.error.code).toBe('INSTITUTIONAL_AUTHORIZATION_REQUIRED');

    // 2. Non-admin (Instructor & Student) cannot modify privacy gate even if deployment flag is set
    process.env.ALLOW_PRIVACY_GATE_ACTIVATION = 'true';
    const nonAdminRes = await request(app)
      .put('/api/v1/admin/settings/retention')
      .set('Authorization', `Bearer ${instructorToken}`)
      .send({
        privacy_gate_approved: true,
        system_retention_days: 30,
        min_retention_days: 14,
        max_retention_days: 90,
        lawful_basis_reference: 'DPO-2026-ART6-1E',
        dpia_reference: 'DPIA-2026-001',
        reason: 'Instructor should not be allowed to modify privacy gate',
      });
    expect(nonAdminRes.status).toBe(403);

    // 3. Missing or trivial arbitrary strings (e.g. 'abc', 'arbitrary') must be rejected cleanly
    const missingDpoRefsRes = await request(app)
      .put('/api/v1/admin/settings/retention')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        privacy_gate_approved: true,
        system_retention_days: 30,
        min_retention_days: 14,
        max_retention_days: 90,
        reason: 'Missing formal DPO references must be rejected',
      });
    expect(missingDpoRefsRes.status).toBe(422);

    const trivialRefsRes = await request(app)
      .put('/api/v1/admin/settings/retention')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        privacy_gate_approved: true,
        system_retention_days: 30,
        min_retention_days: 14,
        max_retention_days: 90,
        lawful_basis_reference: 'arbitrary',
        dpia_reference: 'placeholder',
        reason: 'Arbitrary non-alphanumeric strings without document numbers must fail',
      });
    expect(trivialRefsRes.status).toBe(422);
    expect(trivialRefsRes.body.error.code).toBe('DPO_RATIFICATION_REQUIRED');

    // 4. Retention bounds checked strictly
    const invalidBoundsRes = await request(app)
      .put('/api/v1/admin/settings/retention')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        privacy_gate_approved: true,
        system_retention_days: 120,
        min_retention_days: 14,
        max_retention_days: 90,
        lawful_basis_reference: 'DPO-2026-ART6-1E',
        dpia_reference: 'DPIA-2026-001',
        reason: 'System retention above max ceiling must fail',
      });
    expect(invalidBoundsRes.status).toBe(422);

    // 5. Authorized admin with formal references persists state across fresh MediaService instances + writes audit log
    const approveRes = await request(app)
      .put('/api/v1/admin/settings/retention')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        privacy_gate_approved: true,
        system_retention_days: 30,
        min_retention_days: 14,
        max_retention_days: 90,
        audio_capture_permitted: true,
        lawful_basis_reference: 'DPO-2026-ART6-1E-RATIFIED',
        dpia_reference: 'DPIA-2026-SAFEEXAM-01',
        reason: 'Controlled integration verification with institutional deployment authorization',
      });

    expect(approveRes.status).toBe(200);
    expect(approveRes.body.data.privacy_gate_approved).toBe(true);
    expect(approveRes.body.data.status_code).toBe('APPROVED_ACTIVE');

    // Fresh service instance simulates separate backend replica / restart reading durable DB state
    const freshReplicaService = new MediaService();
    const replicaStatus = await freshReplicaService.getPolicyStatus();
    expect(replicaStatus.privacy_gate_approved).toBe(true);
    expect(replicaStatus.lawful_basis_reference).toBe('DPO-2026-ART6-1E-RATIFIED');
    expect(replicaStatus.system_retention_days).toBe(30);

    // Fail-closed if ALLOW_PRIVACY_GATE_ACTIVATION turns false OR if DB query fails
    process.env.ALLOW_PRIVACY_GATE_ACTIVATION = 'false';
    const disabledByBoundary = await freshReplicaService.getPolicyStatus();
    expect(disabledByBoundary.privacy_gate_approved).toBe(false);
    expect(disabledByBoundary.status_code).toBe('DISABLED_PENDING_DPO_APPROVAL');

    process.env.ALLOW_PRIVACY_GATE_ACTIVATION = 'true';
    const failClosedOnDbErr = await freshReplicaService.getPolicyStatus({
      query: async () => {
        throw new Error('SIMULATED_DB_OUTAGE');
      },
    });
    expect(failClosedOnDbErr.privacy_gate_approved).toBe(false);
    expect(failClosedOnDbErr.status_code).toBe('DISABLED_PENDING_DPO_APPROVAL');

    // Verify immutable audit log entry captured actor, refs, previous, and new state
    const auditRes = await migrationPool.query<{
      actor_id: string;
      diff_payload: { event?: string; actor_email?: string; previous?: unknown; current?: unknown };
    }>(
      `SELECT actor_id, diff_payload FROM audit_logs
       WHERE target_type = 'EXAM' AND target_id = 'SYSTEM_RECORDING_POLICY'
         AND diff_payload->>'event' = 'RECORDING_RETENTION_POLICY_UPDATED'
       ORDER BY created_at DESC LIMIT 1;`
    );
    expect(auditRes.rows.length).toBe(1);
    expect(auditRes.rows[0].diff_payload.actor_email).toContain(testPrefix);
    expect(auditRes.rows[0].diff_payload.previous).toBeTruthy();
    expect(auditRes.rows[0].diff_payload.current).toBeTruthy();
  });

  it('requires explicit student acknowledgement and creates a recording session when approved', async () => {
    const noAckRes = await request(app)
      .post('/api/v1/recordings/sessions')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        attempt_id: attemptId,
        student_acknowledged_notice: false,
        has_video: true,
        has_audio: true,
      });

    expect(noAckRes.status).toBe(400);

    const createRes = await request(app)
      .post('/api/v1/recordings/sessions')
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        attempt_id: attemptId,
        student_acknowledged_notice: true,
        has_video: true,
        has_audio: true,
        mime_type: 'video/webm',
        video_codec: 'vp8',
        audio_codec: 'opus',
      });

    expect(createRes.status).toBe(201);
    recordingId = createRes.body.data.id;
    expect(createRes.body.data.recording_status).toBe(RecordingStatus.INITIATED);
  });

  it('supports out-of-order chunk upload, SHA-256 verification, idempotent retries, and 409 conflict protection', async () => {
    const chunk1 = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x02, 0x03]);
    const chunk0 = Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0xaa, 0xbb, 0xcc, 0xdd]);
    const hash1 = createHash('sha256').update(chunk1).digest('hex');
    const hash0 = createHash('sha256').update(chunk0).digest('hex');

    // Malformed header syntax check
    const badHeaderRes = await request(app)
      .put(`/api/v1/recordings/${recordingId}/chunks/0`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('X-Client-Checksum', 'not-a-valid-sha256')
      .send({ data_base64: chunk0.toString('base64') });
    expect(badHeaderRes.status).toBe(400);

    // Upload chunk 1 first (out-of-order resilience)
    const upload1Res = await request(app)
      .put(`/api/v1/recordings/${recordingId}/chunks/1`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('X-Client-Checksum', hash1)
      .send({ data_base64: chunk1.toString('base64') });
    expect(upload1Res.status).toBe(200);
    expect(upload1Res.body.data.status).toBe('COMMITTED');
    expect(upload1Res.body.data.server_verified_checksum).toBe(hash1);

    // Upload chunk 0 second
    const upload0Res = await request(app)
      .put(`/api/v1/recordings/${recordingId}/chunks/0`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('X-Client-Checksum', hash0)
      .send({ data_base64: chunk0.toString('base64') });
    expect(upload0Res.status).toBe(200);
    expect(upload0Res.body.data.status).toBe('COMMITTED');

    // Idempotent duplicate retry of chunk 0
    const dup0Res = await request(app)
      .put(`/api/v1/recordings/${recordingId}/chunks/0`)
      .set('Authorization', `Bearer ${studentToken}`)
      .set('X-Client-Checksum', hash0)
      .send({ data_base64: chunk0.toString('base64') });
    expect(dup0Res.status).toBe(200);
    expect(dup0Res.body.data.status).toBe('DUPLICATE_IDEMPOTENT');

    // Different payload for same chunk index must fail with 409 Conflict
    const conflictChunk = Buffer.from([0x99, 0x88, 0x77, 0x66]);
    const conflictRes = await request(app)
      .put(`/api/v1/recordings/${recordingId}/chunks/0`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({ data_base64: conflictChunk.toString('base64') });
    expect(conflictRes.status).toBe(409);
  });

  it('assembles chunks in exact order on stop and verifies composite SHA-256 checksum', async () => {
    const stopRes = await request(app)
      .post(`/api/v1/recordings/${recordingId}/stop`)
      .set('Authorization', `Bearer ${studentToken}`)
      .send({
        total_chunks_expected: 2,
        final_chunk_index: 1,
        duration_seconds: 10,
        capture_stop_reason: 'STUDENT_SUBMIT',
      });

    expect(stopRes.status).toBe(200);
    expect(stopRes.body.data.recording_status).toBe(RecordingStatus.COMPLETED);
    expect(stopRes.body.data.validation_tier).toBe(MediaValidationStatus.AVAILABLE);
    expect(stopRes.body.data.is_playable).toBe(true);
    expect(stopRes.body.data.file_size_bytes).toBe(15);
    expect(stopRes.body.data.composite_sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it('categorically denies playback, streaming, and download to students and instructors while preserving admin audit governance', async () => {
    // 1. Student metadata, playback-session, stream, and download MUST ALL be denied (403)
    const studList = await request(app)
      .get(`/api/v1/recordings/${recordingId}`)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studList.status).toBe(403);

    const studPlayback = await request(app)
      .post(`/api/v1/recordings/${recordingId}/playback-session`)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studPlayback.status).toBe(403);

    const studDownload = await request(app)
      .get(`/api/v1/recordings/${recordingId}/download`)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studDownload.status).toBe(403);

    // 2. Unassigned & owning instructors MUST BOTH be denied playback-session, streaming, and download (403)
    const otherInstPlayback = await request(app)
      .post(`/api/v1/recordings/${recordingId}/playback-session`)
      .set('Authorization', `Bearer ${otherInstructorToken}`);
    expect(otherInstPlayback.status).toBe(403);

    const instPlayback = await request(app)
      .post(`/api/v1/recordings/${recordingId}/playback-session`)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(instPlayback.status).toBe(403);

    const instDownload = await request(app)
      .get(`/api/v1/recordings/${recordingId}/download`)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(instDownload.status).toBe(403);

    // 3. Administrator retains audited governance streaming, while student/instructor tokens remain denied even on /stream
    const adminPlayback = await request(app)
      .post(`/api/v1/recordings/${recordingId}/playback-session`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(adminPlayback.status).toBe(201);
    const { stream_url } = adminPlayback.body.data;
    expect(stream_url).toContain(`/api/v1/recordings/${recordingId}/stream?token=`);

    const studStream = await request(app)
      .get(stream_url)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(studStream.status).toBe(403);

    const instStream = await request(app)
      .get(stream_url)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(instStream.status).toBe(403);

    // Crafted playback token bound to student or instructor identity MUST also be denied at stream lookup
    const signTokenFor = (uid: string) => {
      const data = Buffer.from(
        JSON.stringify({
          sid: randomUUID(),
          rid: recordingId,
          uid,
          exp: Date.now() + 60_000,
        }),
        'utf8'
      ).toString('base64url');
      const sig = createHmac('sha256', env.MEDIA_PLAYBACK_SIGNING_SECRET)
        .update(data)
        .digest('base64url');
      return `${data}.${sig}`;
    };

    const directInstStream = await request(app).get(
      `/api/v1/recordings/${recordingId}/stream?token=${encodeURIComponent(signTokenFor(instructorId))}`
    );
    expect(directInstStream.status).toBe(403);

    const directStudStream = await request(app).get(
      `/api/v1/recordings/${recordingId}/stream?token=${encodeURIComponent(signTokenFor(studentId))}`
    );
    expect(directStudStream.status).toBe(403);

    const streamRes = await request(app).get(stream_url).set('Range', 'bytes=0-7');
    expect(streamRes.status).toBe(206);
    expect(streamRes.headers['content-range']).toBe('bytes 0-7/15');

    // Granting DOWNLOAD or STREAM to an instructor or student MUST be denied (403)
    const deniedInstGrant = await request(app)
      .post(`/api/v1/admin/recordings/${recordingId}/grants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        user_id: instructorId,
        permission: 'DOWNLOAD',
        expires_in_minutes: 30,
        reason: 'Forbidden instructor download attempt',
      });
    expect(deniedInstGrant.status).toBe(403);

    const deniedStudGrant = await request(app)
      .post(`/api/v1/admin/recordings/${recordingId}/grants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        user_id: studentId,
        permission: 'STREAM',
        expires_in_minutes: 30,
        reason: 'Forbidden student stream attempt',
      });
    expect(deniedStudGrant.status).toBe(403);

    // Download blocked for admin too without explicit DOWNLOAD grant
    const deniedDownload = await request(app)
      .get(`/api/v1/recordings/${recordingId}/download`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(deniedDownload.status).toBe(403);

    // Admin issues explicit DOWNLOAD grant to Admin -> download succeeds and is audited
    const grantRes = await request(app)
      .post(`/api/v1/admin/recordings/${recordingId}/grants`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        user_id: adminId,
        permission: 'DOWNLOAD',
        expires_in_minutes: 30,
        reason: 'Approved compliance legal hold export request',
      });
    expect(grantRes.status).toBe(201);
    grantId = grantRes.body.data.id;

    const allowedDownload = await request(app)
      .get(`/api/v1/recordings/${recordingId}/download`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(allowedDownload.status).toBe(200);

    // Revoke grant
    const revokeRes = await request(app)
      .delete(`/api/v1/admin/recordings/${recordingId}/grants/${grantId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Compliance export complete' });
    expect(revokeRes.status).toBe(200);

    // Verify immutable playback audit trail recorded both denials and authorized admin actions
    const detailRes = await request(app)
      .get(`/api/v1/recordings/${recordingId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(detailRes.status).toBe(200);
    expect(detailRes.body.data.playback_audits.length).toBeGreaterThanOrEqual(6);
  });

  it('protects recordings under legal hold from deletion and executes 3-tier retention purge once released', async () => {
    const holdRes = await request(app)
      .post(`/api/v1/admin/recordings/${recordingId}/legal-hold`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ legal_hold: true, reason: 'Pending disciplinary hearing preservation' });
    expect(holdRes.status).toBe(200);
    expect(holdRes.body.data.legal_hold).toBe(true);

    const blockedPurge = await request(app)
      .post(`/api/v1/admin/recordings/${recordingId}/purge`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Attempt purge while legal hold active' });
    expect(blockedPurge.status).toBe(409);

    const releaseHold = await request(app)
      .post(`/api/v1/admin/recordings/${recordingId}/legal-hold`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ legal_hold: false, reason: 'Hearing concluded' });
    expect(releaseHold.status).toBe(200);
    expect(releaseHold.body.data.legal_hold).toBe(false);

    const purgeRes = await request(app)
      .post(`/api/v1/admin/recordings/${recordingId}/purge`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Retention period complete after legal hold release' });
    expect(purgeRes.status).toBe(200);

    const afterPurge = await request(app)
      .get(`/api/v1/recordings/${recordingId}`)
      .set('Authorization', `Bearer ${adminToken}`);
    expect(afterPurge.status).toBe(200);
    expect(afterPurge.body.data.recording_status).toBe(RecordingStatus.DELETED);
    expect(afterPurge.body.data.is_playable).toBe(false);
    expect(afterPurge.body.data.chunks.length).toBe(0);
    const cleanupCount = afterPurge.body.data.cleanup_audits.length;
    expect(cleanupCount).toBeGreaterThanOrEqual(1);

    // Safe idempotent retry on an already-purged recording
    const retryPurge = await request(app)
      .post(`/api/v1/admin/recordings/${recordingId}/purge`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ reason: 'Idempotent retry after purge' });
    expect(retryPurge.status).toBe(200);
    expect(retryPurge.body.data.recording_status).toBe(RecordingStatus.DELETED);
    expect(retryPurge.body.data.cleanup_audits.length).toBe(cleanupCount);
  });

  it('denies non-admin/non-officer playback and download with 403 even for non-existent recording UUIDs', async () => {
    const unknownId = '00000000-0000-4000-8000-000000000000';

    const instPlayback = await request(app)
      .post(`/api/v1/recordings/${unknownId}/playback-session`)
      .set('Authorization', `Bearer ${instructorToken}`);
    expect(instPlayback.status).toBe(403);
    expect(instPlayback.body.error.code).toBe('RECORDING_ACCESS_PROHIBITED');

    const stuDownload = await request(app)
      .get(`/api/v1/recordings/${unknownId}/download`)
      .set('Authorization', `Bearer ${studentToken}`);
    expect(stuDownload.status).toBe(403);
    expect(stuDownload.body.error.code).toBe('RECORDING_ACCESS_PROHIBITED');
  });
});
