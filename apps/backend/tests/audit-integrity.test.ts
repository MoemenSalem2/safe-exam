import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import pg from 'pg';
import { migrationPool, closeDatabasePool } from '../src/config/database.js';
import { env } from '../src/config/env.js';

const { Pool } = pg;

describe('Audit-Table Security, Least-Privilege Role Model & Immutability', () => {
  // 1. Connection pool using the actual unprivileged runtime application role
  const appPool = new Pool({
    connectionString: `postgresql://${encodeURIComponent(env.POSTGRES_USER)}:${encodeURIComponent(env.POSTGRES_PASSWORD)}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${env.POSTGRES_DB}`,
    max: 5,
  });

  // 2. Connection pool using an unintended unprivileged role with no audit grants
  const unprivilegedPool = new Pool({
    connectionString: `postgresql://safe_exam_unprivileged:safe_exam_unprivileged_secret@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${env.POSTGRES_DB}`,
    max: 2,
  });

  let userId: string;
  let examId: string;
  let attemptId: string;
  let recordingId: string;
  let videoAuditId: string;
  let cleanupAuditId: string;
  let auditLogId: string;

  beforeAll(async () => {
    // Setup test records using appPool (normal application runtime role)
    const userRes = await appPool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('audit_sec_test_actor@example.com', 'argon2id_placeholder', 'Sec', 'Tester')
      RETURNING id;
    `);
    userId = userRes.rows[0].id;

    const examRes = await appPool.query<{ id: string }>(
      `
      INSERT INTO exams (
        instructor_id, title, duration_minutes, passing_score, max_attempts,
        start_window, end_window, is_published
      ) VALUES (
        $1, 'Audit Security Exam', 60, 50.00, 1,
        NOW() - INTERVAL '1 hour', NOW() + INTERVAL '24 hours', TRUE
      ) RETURNING id;
    `,
      [userId]
    );
    examId = examRes.rows[0].id;

    const attRes = await appPool.query<{ id: string }>(
      `
      INSERT INTO exam_attempts (
        exam_id, student_id, attempt_number, status, started_at, expires_at, ip_address, user_agent
      ) VALUES (
        $1, $2, 1, 'IN_PROGRESS', NOW(), NOW() + INTERVAL '60 minutes', '127.0.0.1', 'Mozilla/5.0'
      ) RETURNING id;
    `,
      [examId, userId]
    );
    attemptId = attRes.rows[0].id;

    const recRes = await appPool.query<{ id: string }>(
      `
      INSERT INTO exam_recordings (
        attempt_id, student_id, exam_id, storage_backend, storage_path,
        recording_status, validation_tier, retention_expiration
      ) VALUES (
        $1, $2, $3, 'LOCAL_DISK', 'vault/recordings/audit_sec.webm',
        'INITIATED', 'PENDING_VALIDATION', NOW() + INTERVAL '90 days'
      ) RETURNING id;
    `,
      [attemptId, userId, examId]
    );
    recordingId = recRes.rows[0].id;
  });

  afterAll(async () => {
    try {
      await appPool.end();
      await unprivilegedPool.end();

      // Clean up test data using migration owner connection (migrationPool)
      // Note: Delete child audit records with explicit owner permissions to leave clean DB
      await migrationPool.query('ALTER TABLE video_playback_audits DISABLE TRIGGER ALL');
      await migrationPool.query('ALTER TABLE recording_cleanup_audits DISABLE TRIGGER ALL');
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL');

      await migrationPool.query('DELETE FROM video_playback_audits WHERE user_id = $1', [userId]);
      await migrationPool.query('DELETE FROM recording_cleanup_audits WHERE recording_id = $1', [
        recordingId,
      ]);
      await migrationPool.query('DELETE FROM audit_logs WHERE actor_id = $1', [userId]);

      await migrationPool.query('ALTER TABLE video_playback_audits ENABLE TRIGGER ALL');
      await migrationPool.query('ALTER TABLE recording_cleanup_audits ENABLE TRIGGER ALL');
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL');

      await migrationPool.query('DELETE FROM exam_recordings WHERE id = $1', [recordingId]);
      await migrationPool.query('DELETE FROM exam_attempts WHERE id = $1', [attemptId]);
      await migrationPool.query('DELETE FROM exams WHERE id = $1', [examId]);
      await migrationPool.query('DELETE FROM users WHERE id = $1', [userId]);
    } finally {
      await closeDatabasePool();
    }
  });

  it('1. should allow safe_exam_app to INSERT audit records across all audit tables', async () => {
    // 1. video_playback_audits
    const vRes = await appPool.query<{ id: string }>(
      `
      INSERT INTO video_playback_audits (
        recording_id, user_id, action, result, ip_address, user_agent
      ) VALUES (
        $1, $2, 'METADATA_VIEW', 'SUCCESS', '127.0.0.1', 'AuditTest/1.0'
      ) RETURNING id;
    `,
      [recordingId, userId]
    );
    videoAuditId = vRes.rows[0].id;
    expect(videoAuditId).toBeDefined();

    // 2. recording_cleanup_audits
    const cRes = await appPool.query<{ id: string }>(
      `
      INSERT INTO recording_cleanup_audits (
        recording_id, storage_path, chunk_index, reason, reclaimed_bytes
      ) VALUES (
        $1, 'vault/staging/orphan.part', 0, 'ORPHAN_STAGING_EXPIRED', 1048576
      ) RETURNING id;
    `,
      [recordingId]
    );
    cleanupAuditId = cRes.rows[0].id;
    expect(cleanupAuditId).toBeDefined();

    // 3. audit_logs
    const aRes = await appPool.query<{ id: string }>(
      `
      INSERT INTO audit_logs (
        actor_id, target_type, target_id, action, diff_payload, ip_address
      ) VALUES (
        $1, 'EXAM', $2, 'PUBLISH', '{"published": true}'::jsonb, '127.0.0.1'
      ) RETURNING id;
    `,
      [userId, examId]
    );
    auditLogId = aRes.rows[0].id;
    expect(auditLogId).toBeDefined();
  });

  it('2. should allow safe_exam_app to SELECT from protected audit tables', async () => {
    const vSelect = await appPool.query(
      'SELECT action, result FROM video_playback_audits WHERE id = $1',
      [videoAuditId]
    );
    expect(vSelect.rows.length).toBe(1);
    expect(vSelect.rows[0].action).toBe('METADATA_VIEW');

    const cSelect = await appPool.query(
      'SELECT reason, reclaimed_bytes FROM recording_cleanup_audits WHERE id = $1',
      [cleanupAuditId]
    );
    expect(cSelect.rows.length).toBe(1);
    expect(cSelect.rows[0].reason).toBe('ORPHAN_STAGING_EXPIRED');

    const aSelect = await appPool.query(
      'SELECT action, target_type FROM audit_logs WHERE id = $1',
      [auditLogId]
    );
    expect(aSelect.rows.length).toBe(1);
    expect(aSelect.rows[0].action).toBe('PUBLISH');
  });

  it('3. should explicitly deny safe_exam_app from executing UPDATE on protected audit tables (42501)', async () => {
    let err: { code?: string } | null = null;
    try {
      await appPool.query('UPDATE video_playback_audits SET action = $1 WHERE id = $2', [
        'STREAM_REVOKED',
        videoAuditId,
      ]);
    } catch (e: unknown) {
      err = e as { code?: string };
    }

    expect(err).not.toBeNull();
    // PostgreSQL error 42501: insufficient_privilege
    expect(err?.code).toBe('42501');

    let err2: { code?: string } | null = null;
    try {
      await appPool.query('UPDATE audit_logs SET action = $1 WHERE id = $2', [
        'DELETE',
        auditLogId,
      ]);
    } catch (e: unknown) {
      err2 = e as { code?: string };
    }
    expect(err2?.code).toBe('42501');
  });

  it('4. should explicitly deny safe_exam_app from executing DELETE on protected audit tables (42501)', async () => {
    let err: { code?: string } | null = null;
    try {
      await appPool.query('DELETE FROM video_playback_audits WHERE id = $1', [videoAuditId]);
    } catch (e: unknown) {
      err = e as { code?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('42501');

    let err2: { code?: string } | null = null;
    try {
      await appPool.query('DELETE FROM audit_logs WHERE id = $1', [auditLogId]);
    } catch (e: unknown) {
      err2 = e as { code?: string };
    }
    expect(err2?.code).toBe('42501');
  });

  it('5. should explicitly deny safe_exam_app from executing TRUNCATE on protected audit tables (42501)', async () => {
    let err: { code?: string } | null = null;
    try {
      await appPool.query('TRUNCATE video_playback_audits');
    } catch (e: unknown) {
      err = e as { code?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('42501');
  });

  it('6. should deny unintended unprivileged role from accessing protected audit tables (42501)', async () => {
    let selectErr: { code?: string } | null = null;
    try {
      await unprivilegedPool.query('SELECT * FROM audit_logs');
    } catch (e: unknown) {
      selectErr = e as { code?: string };
    }
    expect(selectErr?.code).toBe('42501');

    let insertErr: { code?: string } | null = null;
    try {
      await unprivilegedPool.query(
        `
        INSERT INTO audit_logs (actor_id, target_type, target_id, action, ip_address)
        VALUES ($1, 'EXAM', $2, 'CREATE', '127.0.0.1')
      `,
        [userId, examId]
      );
    } catch (e: unknown) {
      insertErr = e as { code?: string };
    }
    expect(insertErr?.code).toBe('42501');
  });

  it('7. should trigger explicit immutability exceptions (22000) when privileged writes are attempted', async () => {
    // When executing with table owner permissions (migrationPool), the trigger raises an explicit exception
    let updateErr: { code?: string; message?: string } | null = null;
    try {
      await migrationPool.query('UPDATE video_playback_audits SET action = $1 WHERE id = $2', [
        'STREAM_REVOKED',
        videoAuditId,
      ]);
    } catch (e: unknown) {
      updateErr = e as { code?: string; message?: string };
    }
    expect(updateErr).not.toBeNull();
    expect(updateErr?.code).toBe('22000');
    expect(updateErr?.message).toContain('Audit trail immutability violation');

    let deleteErr: { code?: string; message?: string } | null = null;
    try {
      await migrationPool.query('DELETE FROM video_playback_audits WHERE id = $1', [videoAuditId]);
    } catch (e: unknown) {
      deleteErr = e as { code?: string; message?: string };
    }
    expect(deleteErr).not.toBeNull();
    expect(deleteErr?.code).toBe('22000');
    expect(deleteErr?.message).toContain('Audit trail immutability violation');
  });

  it('8. should enforce ON DELETE RESTRICT preventing deletion of parent exam_recordings with audit history', async () => {
    // Because video_playback_audits references recordingId with ON DELETE RESTRICT,
    // deleting the parent recording MUST fail with foreign key violation 23503, preserving audit evidence!
    let fkErr: { code?: string } | null = null;
    try {
      await migrationPool.query('DELETE FROM exam_recordings WHERE id = $1', [recordingId]);
    } catch (e: unknown) {
      fkErr = e as { code?: string };
    }

    expect(fkErr).not.toBeNull();
    // PostgreSQL error 23503: foreign_key_violation
    expect(fkErr?.code).toBe('23503');
  });

  it('9. should independently verify immutability triggers block UPDATE, DELETE, and TRUNCATE for a non-superuser role with explicit table grants (22000)', async () => {
    // 1. Provision a temporary non-superuser role with explicit DML table grants
    const testRole = 'safe_exam_trigger_tester';
    const testPass = 'temp_trigger_tester_secret';
    const testConnStr = `postgresql://${testRole}:${testPass}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${env.POSTGRES_DB}`;

    await migrationPool.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${testRole}') THEN
          CREATE ROLE ${testRole} WITH LOGIN PASSWORD '${testPass}' NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT;
        END IF;
      END $$;
      GRANT USAGE ON SCHEMA public TO ${testRole};
      GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE ON video_playback_audits, recording_cleanup_audits, audit_logs TO ${testRole};
    `);

    const testerPool = new Pool({ connectionString: testConnStr, max: 2 });

    try {
      // 2. Confirm role attributes: NOT superuser, does NOT own the tables
      const roleCheck = await testerPool.query<{ rolsuper: boolean }>(
        `SELECT rolsuper FROM pg_roles WHERE rolname = $1;`,
        [testRole]
      );
      expect(roleCheck.rows[0].rolsuper).toBe(false);

      const ownerCheck = await testerPool.query<{ tableowner: string }>(
        `SELECT tableowner FROM pg_tables WHERE tablename = 'video_playback_audits';`
      );
      expect(ownerCheck.rows[0].tableowner).toBe('safe_exam_dev');
      expect(ownerCheck.rows[0].tableowner).not.toBe(testRole);

      // 3. Confirm explicit grants exist in catalog (proving it bypasses Tier 1 grant checks)
      const grantsCheck = await testerPool.query<{ privilege_type: string }>(
        `SELECT privilege_type FROM information_schema.role_table_grants WHERE grantee = $1 AND table_name = 'video_playback_audits';`,
        [testRole]
      );
      const grantedTypes = grantsCheck.rows.map(r => r.privilege_type);
      expect(grantedTypes).toContain('UPDATE');
      expect(grantedTypes).toContain('DELETE');
      expect(grantedTypes).toContain('TRUNCATE');

      // 4. Test UPDATE: Grant allows it, BUT trigger fires and throws 22000!
      let updateErr: { code?: string; message?: string } | null = null;
      try {
        await testerPool.query('UPDATE video_playback_audits SET action = $1 WHERE id = $2;', [
          'TAMPER_ATTEMPT',
          videoAuditId,
        ]);
      } catch (e: unknown) {
        updateErr = e as { code?: string; message?: string };
      }
      expect(updateErr).not.toBeNull();
      expect(updateErr?.code).toBe('22000');
      expect(updateErr?.message).toContain('Audit trail immutability violation: UPDATE');

      // 5. Test DELETE: Grant allows it, BUT trigger fires and throws 22000!
      let deleteErr: { code?: string; message?: string } | null = null;
      try {
        await testerPool.query('DELETE FROM video_playback_audits WHERE id = $1;', [videoAuditId]);
      } catch (e: unknown) {
        deleteErr = e as { code?: string; message?: string };
      }
      expect(deleteErr).not.toBeNull();
      expect(deleteErr?.code).toBe('22000');
      expect(deleteErr?.message).toContain('Audit trail immutability violation: DELETE');

      // 6. Test TRUNCATE: Grant allows it, BUT statement-level trigger fires and throws 22000!
      let truncErr: { code?: string; message?: string } | null = null;
      try {
        await testerPool.query('TRUNCATE video_playback_audits;');
      } catch (e: unknown) {
        truncErr = e as { code?: string; message?: string };
      }
      expect(truncErr).not.toBeNull();
      expect(truncErr?.code).toBe('22000');
      expect(truncErr?.message).toContain('Audit trail immutability violation: TRUNCATE');

      // 7. Verify normal runtime role (safe_exam_app) continues to be rejected at Tier 1 (42501)
      let appUpdateErr: { code?: string } | null = null;
      try {
        await appPool.query('UPDATE video_playback_audits SET action = $1 WHERE id = $2;', [
          'UNAUTHORIZED_APP_WRITE',
          videoAuditId,
        ]);
      } catch (e: unknown) {
        appUpdateErr = e as { code?: string };
      }
      expect(appUpdateErr?.code).toBe('42501'); // insufficient_privilege
    } finally {
      // 8. Safely teardown temporary test role
      await testerPool.end();
      await migrationPool.query(`
        REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${testRole};
        REVOKE ALL ON SCHEMA public FROM ${testRole};
        DROP ROLE IF EXISTS ${testRole};
      `);
    }
  });

  it('10. should verify all 6 immutability triggers and underlying function prevent_audit_log_tampering in catalog raise SQLSTATE 22000', async () => {
    // 1. Verify trigger function prosrc specifies SQLSTATE 22000
    const funcRes = await migrationPool.query<{ proname: string; prosrc: string }>(`
      SELECT proname, prosrc 
      FROM pg_proc 
      WHERE proname = 'prevent_audit_log_tampering';
    `);
    expect(funcRes.rows.length).toBe(1);
    expect(funcRes.rows[0].prosrc).toContain("ERRCODE = '22000'");

    // 2. Verify all 6 triggers are bound to this function in catalog
    const trigRes = await migrationPool.query<{ relname: string; tgname: string }>(`
      SELECT c.relname, t.tgname 
      FROM pg_trigger t
      JOIN pg_class c ON t.tgrelid = c.oid
      JOIN pg_namespace n ON c.relnamespace = n.oid
      JOIN pg_proc p ON t.tgfoid = p.oid
      WHERE n.nspname = 'public' 
        AND p.proname = 'prevent_audit_log_tampering'
        AND NOT t.tgisinternal
      ORDER BY c.relname, t.tgname;
    `);

    expect(trigRes.rows.length).toBe(8);
    const triggerNames = trigRes.rows.map(r => `${r.relname}.${r.tgname}`);
    expect(triggerNames).toContain('audit_logs.trg_protect_audit_logs');
    expect(triggerNames).toContain('audit_logs.trg_protect_truncate_audit_logs');
    expect(triggerNames).toContain('attempt_grade_history.trg_protect_attempt_grade_history');
    expect(triggerNames).toContain(
      'attempt_grade_history.trg_protect_truncate_attempt_grade_history'
    );
    expect(triggerNames).toContain('recording_cleanup_audits.trg_protect_recording_cleanup_audits');
    expect(triggerNames).toContain('recording_cleanup_audits.trg_protect_truncate_cleanup_audits');
    expect(triggerNames).toContain('video_playback_audits.trg_protect_truncate_video_audits');
    expect(triggerNames).toContain('video_playback_audits.trg_protect_video_playback_audits');
  });
});
