import { describe, it, expect, afterAll } from 'vitest';
import { runMigrations } from '../src/config/migrator.js';
import { migrationPool, closeDatabasePool } from '../src/config/database.js';

describe('Custom Migration Runner & Advisory Locking Verification', () => {
  afterAll(async () => {
    await closeDatabasePool();
  });

  it('should report zero pending migrations when executed on an up-to-date database (idempotency)', async () => {
    const result = await runMigrations();

    expect(result.appliedCount).toBe(0);
    expect(result.appliedFiles).toEqual([]);
    expect(result.totalFiles).toBeGreaterThanOrEqual(8);
  });

  it('should verify all 15 ordered migrations are recorded in _migrations table', async () => {
    const res = await migrationPool.query<{ id: number; name: string; applied_at: Date }>(`
      SELECT id, name, applied_at FROM _migrations ORDER BY id ASC;
    `);

    const expectedMigrations = [
      '001_migration_framework_init.sql',
      '002_identity_and_rbac.sql',
      '003_exam_management.sql',
      '004_exam_attempts_and_answers.sql',
      '005_telemetry_and_risk.sql',
      '006_media_recordings.sql',
      '007_grants_outbox_audits.sql',
      '008_audit_security_and_role_privileges.sql',
      '009_role_assignment_and_account_security.sql',
      '010_security_definer_and_account_lifecycle_hardening.sql',
      '011_multi_factor_authentication.sql',
      '012_attempt_answers_revision_control.sql',
      '013_grading_and_results.sql',
      '014_intelligent_proctoring_and_incidents.sql',
      '015_recording_privacy_policy.sql',
    ];

    const recordedNames = res.rows.map(r => r.name);
    for (const exp of expectedMigrations) {
      expect(recordedNames).toContain(exp);
    }

    for (const row of res.rows) {
      expect(row.applied_at).toBeInstanceOf(Date);
    }
  });

  it('should properly acquire and release migration advisory locks', async () => {
    const client = await migrationPool.connect();
    try {
      const lockRes = await client.query<{ acquired: boolean }>(`
        SELECT pg_try_advisory_lock(hashtext('safe_exam_migrations')) AS acquired;
      `);
      expect(lockRes.rows[0].acquired).toBe(true);

      const unlockRes = await client.query<{ released: boolean }>(`
        SELECT pg_advisory_unlock(hashtext('safe_exam_migrations')) AS released;
      `);
      expect(unlockRes.rows[0].released).toBe(true);
    } finally {
      client.release();
    }
  });
});
