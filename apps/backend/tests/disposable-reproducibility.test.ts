import { describe, it, expect } from 'vitest';
import pg from 'pg';
import { runMigrations } from '../src/config/migrator.js';

const { Pool } = pg;

describe('Disposable Database Migration Reproducibility & Idempotency', () => {
  const dbName = 'safe_exam_disposable_test_312';
  const adminUrl =
    'postgresql://safe_exam_dev:safe_exam_dev_secret_change_me@127.0.0.1:5432/postgres';
  const disposableDbUrl = `postgresql://safe_exam_dev:safe_exam_dev_secret_change_me@127.0.0.1:5432/${dbName}`;

  it('should provision a fresh disposable database, execute migrations 001-008, verify schema parity, and verify idempotency', async () => {
    // 1. Create fresh clean database
    const adminPool = new Pool({ connectionString: adminUrl });
    await adminPool.query(`DROP DATABASE IF EXISTS ${dbName};`);
    await adminPool.query(`CREATE DATABASE ${dbName};`);
    await adminPool.end();

    const dispPool = new Pool({ connectionString: disposableDbUrl });

    try {
      // 2. Execute migrations 001-010 on fresh database
      const firstRun = await runMigrations(dispPool);
      expect(firstRun.appliedCount).toBe(10);
      expect(firstRun.appliedFiles).toEqual([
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
      ]);

      // 3. Verify exactly 21 tables created in pg_tables
      const tablesRes = await dispPool.query<{ tablename: string }>(`
        SELECT tablename 
        FROM pg_tables 
        WHERE schemaname = 'public' 
        ORDER BY tablename;
      `);
      const tableNames = tablesRes.rows.map(r => r.tablename);
      expect(tableNames.length).toBe(21);

      // Verify canonical table names
      expect(tableNames).toContain('authorization_outbox');
      expect(tableNames).toContain('_migrations');

      // Verify 19 domain tables
      const expectedDomainTables = [
        'users',
        'roles',
        'user_roles',
        'refresh_tokens',
        'exams',
        'exam_assignments',
        'questions',
        'answer_options',
        'exam_attempts',
        'attempt_answers',
        'attempt_events',
        'risk_assessments',
        'risk_assessment_factors',
        'exam_recordings',
        'recording_chunks',
        'recording_access_grants',
        'video_playback_audits',
        'recording_cleanup_audits',
        'audit_logs',
      ];
      for (const t of expectedDomainTables) {
        expect(tableNames).toContain(t);
      }

      // 4. Verify all 6 immutability triggers
      const trigRes = await dispPool.query<{ relname: string; tgname: string }>(`
        SELECT c.relname, t.tgname 
        FROM pg_trigger t
        JOIN pg_class c ON t.tgrelid = c.oid
        JOIN pg_namespace n ON c.relnamespace = n.oid
        WHERE n.nspname = 'public' AND NOT t.tgisinternal
        ORDER BY c.relname, t.tgname;
      `);
      const triggerMap = new Set(trigRes.rows.map(r => `${r.relname}.${r.tgname}`));
      expect(triggerMap.has('video_playback_audits.trg_protect_video_playback_audits')).toBe(true);
      expect(triggerMap.has('video_playback_audits.trg_protect_truncate_video_audits')).toBe(true);
      expect(triggerMap.has('recording_cleanup_audits.trg_protect_recording_cleanup_audits')).toBe(
        true
      );
      expect(triggerMap.has('recording_cleanup_audits.trg_protect_truncate_cleanup_audits')).toBe(
        true
      );
      expect(triggerMap.has('audit_logs.trg_protect_audit_logs')).toBe(true);
      expect(triggerMap.has('audit_logs.trg_protect_truncate_audit_logs')).toBe(true);

      // 5. Verify audit foreign keys have ON DELETE RESTRICT
      const fkRes = await dispPool.query<{ table_name: string; delete_rule: string }>(`
        SELECT tc.table_name, rc.delete_rule
        FROM information_schema.table_constraints AS tc
        JOIN information_schema.referential_constraints AS rc ON tc.constraint_name = rc.constraint_name
        WHERE tc.table_schema = 'public' 
          AND tc.table_name IN ('video_playback_audits', 'recording_cleanup_audits', 'audit_logs');
      `);
      for (const fk of fkRes.rows) {
        expect(['RESTRICT', 'NO ACTION']).toContain(fk.delete_rule);
      }

      // 6. Verify active-attempt partial unique index strictly matches frozen design
      const idxRes = await dispPool.query<{ indexname: string; indexdef: string }>(`
        SELECT indexname, indexdef 
        FROM pg_indexes 
        WHERE tablename = 'exam_attempts' AND indexname = 'idx_one_active_attempt_per_student';
      `);
      expect(idxRes.rows.length).toBe(1);
      expect(idxRes.rows[0].indexdef).toContain('exam_id, student_id');
      expect(idxRes.rows[0].indexdef).toContain("((status)::text = 'IN_PROGRESS'::text)");

      // 7. Verify SECURITY DEFINER functions have search_path and ownership
      const funcRes = await dispPool.query<{
        proname: string;
        owner: string;
        proconfig: string[];
      }>(`
        SELECT p.proname, r.rolname as owner, p.proconfig
        FROM pg_proc p
        JOIN pg_roles r ON p.proowner = r.oid
        WHERE p.proname IN ('assign_student_role', 'assign_privileged_role')
        ORDER BY p.proname;
      `);
      expect(funcRes.rows.length).toBe(2);
      for (const fn of funcRes.rows) {
        expect(fn.owner).toBe('safe_exam_dev');
        expect(fn.proconfig).toContain('search_path=public, pg_temp');
      }

      // 8. Test Idempotency: Second migration run must report 0 pending
      const secondRun = await runMigrations(dispPool);
      expect(secondRun.appliedCount).toBe(0);
      expect(secondRun.appliedFiles).toEqual([]);
    } finally {
      await dispPool.end();

      // Clean up disposable database
      const cleanupPool = new Pool({ connectionString: adminUrl });
      await cleanupPool.query(`DROP DATABASE IF EXISTS ${dbName};`);
      await cleanupPool.end();
    }
  });
});
