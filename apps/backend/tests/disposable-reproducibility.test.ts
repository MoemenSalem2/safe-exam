import { describe, it, expect } from 'vitest';
import pg from 'pg';
import { runMigrations } from '../src/config/migrator.js';
import { env } from '../src/config/env.js';

const { Pool } = pg;

describe('Disposable Database Migration Reproducibility & Idempotency', () => {
  const dbName = 'safe_exam_disposable_test_312';
  const adminUrl = `postgresql://${encodeURIComponent(env.MIGRATION_POSTGRES_USER)}:${encodeURIComponent(env.MIGRATION_POSTGRES_PASSWORD)}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/postgres`;
  const disposableDbUrl = `postgresql://${encodeURIComponent(env.MIGRATION_POSTGRES_USER)}:${encodeURIComponent(env.MIGRATION_POSTGRES_PASSWORD)}@${env.POSTGRES_HOST}:${env.POSTGRES_PORT}/${dbName}`;

  it('should provision a fresh disposable database, execute migrations 001-015, verify schema parity, and verify idempotency', async () => {
    // 1. Create fresh clean database
    const adminPool = new Pool({ connectionString: adminUrl });
    await adminPool.query(`DROP DATABASE IF EXISTS ${dbName};`);
    await adminPool.query(`CREATE DATABASE ${dbName};`);
    await adminPool.end();

    const dispPool = new Pool({ connectionString: disposableDbUrl });

    try {
      const firstRun = await runMigrations(dispPool);
      expect(firstRun.appliedCount).toBe(19);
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
        '011_multi_factor_authentication.sql',
        '012_attempt_answers_revision_control.sql',
        '013_grading_and_results.sql',
        '014_intelligent_proctoring_and_incidents.sql',
        '015_recording_privacy_policy.sql',
        '016_enterprise_features.sql',
        '017_testing_proctoring_and_screenshare.sql',
        '018_proctor_lock_and_cancellation.sql',
        '019_looking_away_and_screen_block.sql',
      ]);

      const tablesRes = await dispPool.query<{ tablename: string }>(`
        SELECT tablename 
        FROM pg_tables 
        WHERE schemaname = 'public' 
        ORDER BY tablename;
      `);
      const tableNames = tablesRes.rows.map(r => r.tablename);
      expect(tableNames.length).toBe(28);

      // Verify canonical table names
      expect(tableNames).toContain('authorization_outbox');
      expect(tableNames).toContain('_migrations');

      // Verify 24 domain tables (23 + recording_privacy_policies)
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
        'attempt_grade_history',
        'attempt_events',
        'risk_assessments',
        'risk_assessment_factors',
        'technical_incidents',
        'recording_privacy_policies',
        'exam_recordings',
        'recording_chunks',
        'recording_access_grants',
        'video_playback_audits',
        'recording_cleanup_audits',
        'audit_logs',
        'mfa_login_challenges',
        'mfa_recovery_codes',
        'password_reset_tokens',
        'sso_identities',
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
      expect(idxRes.rows[0].indexdef).toContain('IN_PROGRESS');
      expect(idxRes.rows[0].indexdef).toContain('PAUSED_TECHNICAL_INCIDENT');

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

      // 8. Verify Migration 011 MFA additions to users table
      const usersColRes = await dispPool.query<{ column_name: string; data_type: string }>(`
        SELECT column_name, data_type
        FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'users'
          AND column_name IN ('mfa_pending_secret', 'mfa_pending_expires_at', 'last_totp_step', 'mfa_secret')
        ORDER BY column_name;
      `);
      const userColMap = new Map(usersColRes.rows.map(r => [r.column_name, r.data_type]));
      expect(userColMap.get('mfa_pending_secret')).toBe('character varying');
      expect(userColMap.get('mfa_pending_expires_at')).toBe('timestamp with time zone');
      expect(userColMap.get('last_totp_step')).toBe('bigint');
      expect(userColMap.get('mfa_secret')).toBe('character varying');

      const userConRes = await dispPool.query<{ conname: string }>(`
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.users'::regclass
          AND conname IN (
            'chk_users_mfa_consistency',
            'chk_users_inactive_mfa_prohibited',
            'chk_users_mfa_pending_consistency',
            'chk_users_last_totp_step_non_negative'
          );
      `);
      const userConstraints = userConRes.rows.map(r => r.conname);
      expect(userConstraints).toContain('chk_users_mfa_consistency');
      expect(userConstraints).toContain('chk_users_inactive_mfa_prohibited');
      expect(userConstraints).toContain('chk_users_mfa_pending_consistency');
      expect(userConstraints).toContain('chk_users_last_totp_step_non_negative');

      // 9. Verify mfa_login_challenges and mfa_recovery_codes constraints & indexes
      const mfaFkRes = await dispPool.query<{ table_name: string; delete_rule: string }>(`
        SELECT tc.table_name, rc.delete_rule
        FROM information_schema.table_constraints AS tc
        JOIN information_schema.referential_constraints AS rc ON tc.constraint_name = rc.constraint_name
        WHERE tc.table_schema = 'public'
          AND tc.table_name IN ('mfa_login_challenges', 'mfa_recovery_codes');
      `);
      expect(mfaFkRes.rows.length).toBe(2);
      for (const fk of mfaFkRes.rows) {
        expect(fk.delete_rule).toBe('CASCADE');
      }

      const mfaIndexesRes = await dispPool.query<{ tablename: string; indexname: string }>(`
        SELECT tablename, indexname
        FROM pg_indexes
        WHERE schemaname = 'public'
          AND tablename IN ('mfa_login_challenges', 'mfa_recovery_codes')
        ORDER BY tablename, indexname;
      `);
      const mfaIdxSet = new Set(mfaIndexesRes.rows.map(r => `${r.tablename}.${r.indexname}`));
      expect(mfaIdxSet.has('mfa_login_challenges.idx_mfa_login_challenges_user')).toBe(true);
      expect(mfaIdxSet.has('mfa_login_challenges.idx_mfa_login_challenges_user_created')).toBe(
        true
      );
      expect(mfaIdxSet.has('mfa_login_challenges.idx_mfa_login_challenges_expiry')).toBe(true);
      expect(mfaIdxSet.has('mfa_recovery_codes.idx_mfa_recovery_user_unused')).toBe(true);

      // 10. Verify runtime privileges on fresh database: safe_exam_app has DML, no TRUNCATE, PUBLIC has zero
      const grantsRes = await dispPool.query<{
        table_name: string;
        grantee: string;
        privilege_type: string;
      }>(`
        SELECT table_name, grantee, privilege_type
        FROM information_schema.role_table_grants
        WHERE table_schema = 'public'
          AND table_name IN ('mfa_login_challenges', 'mfa_recovery_codes')
          AND grantee IN ('safe_exam_app', 'PUBLIC')
        ORDER BY table_name, grantee, privilege_type;
      `);
      const appGrants = grantsRes.rows
        .filter(r => r.grantee === 'safe_exam_app')
        .map(r => `${r.table_name}.${r.privilege_type}`);
      expect(appGrants).toContain('mfa_login_challenges.SELECT');
      expect(appGrants).toContain('mfa_login_challenges.INSERT');
      expect(appGrants).toContain('mfa_login_challenges.UPDATE');
      expect(appGrants).toContain('mfa_login_challenges.DELETE');
      expect(appGrants).not.toContain('mfa_login_challenges.TRUNCATE');

      expect(appGrants).toContain('mfa_recovery_codes.SELECT');
      expect(appGrants).toContain('mfa_recovery_codes.INSERT');
      expect(appGrants).toContain('mfa_recovery_codes.UPDATE');
      expect(appGrants).toContain('mfa_recovery_codes.DELETE');
      expect(appGrants).not.toContain('mfa_recovery_codes.TRUNCATE');

      const publicGrants = grantsRes.rows.filter(r => r.grantee === 'PUBLIC');
      expect(publicGrants.length).toBe(0);

      // 11. Test Idempotency: Second migration run must report 0 pending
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
  }, 30000);
});
