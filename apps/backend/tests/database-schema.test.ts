import { describe, it, expect, afterAll } from 'vitest';
import { pool, closeDatabasePool } from '../src/config/database.js';

describe('Database Schema, Relations & Catalog Integrity', () => {
  afterAll(async () => {
    await closeDatabasePool();
  });

  // Approved classification:
  // - 24 domain tables (including mfa tables, attempt_grade_history, technical_incidents, recording_privacy_policies)
  // - 1 supporting transactional outbox table
  // - 1 migration framework tracking table
  // Total: 26 tables in public schema
  const EXPECTED_DOMAIN_TABLES = [
    // 3.1 Identity, Authentication & RBAC (6)
    'users',
    'roles',
    'user_roles',
    'refresh_tokens',
    'mfa_login_challenges',
    'mfa_recovery_codes',
    'password_reset_tokens',
    'sso_identities',
    // 3.2 Examination Configuration & Question Management (4)
    'exams',
    'exam_assignments',
    'questions',
    'answer_options',
    // 3.3 Examination Execution, State Machine & Grading (3)
    'exam_attempts',
    'attempt_answers',
    'attempt_grade_history',
    // 3.4 Behavioral Telemetry, Risk Scoring & Technical Incidents (4)
    'attempt_events',
    'risk_assessments',
    'risk_assessment_factors',
    'technical_incidents',
    // 3.5 Media Recording, Privacy Policy, Chunk Ingestion & Storage (3)
    'recording_privacy_policies',
    'exam_recordings',
    'recording_chunks',
    // 3.6 Access Grants & Defensive Auditing (4)
    'recording_access_grants',
    'video_playback_audits',
    'recording_cleanup_audits',
    'audit_logs',
  ];

  const EXPECTED_OUTBOX_TABLE = 'authorization_outbox';
  const EXPECTED_FRAMEWORK_TABLE = '_migrations';

  it('should confirm backend runtime pool connects as restricted safe_exam_app role', async () => {
    const res = await pool.query<{ current_user: string; session_user: string }>(
      'SELECT current_user, session_user;'
    );
    expect(res.rows[0].current_user).toBe('safe_exam_app');
    expect(res.rows[0].session_user).toBe('safe_exam_app');
  });

  it('should have exactly 28 tables: 26 domain tables, 1 supporting outbox table, and 1 migration table', async () => {
    // Physical table catalog verification via pg_tables
    const res = await pool.query<{ table_name: string }>(`
      SELECT tablename AS table_name 
      FROM pg_tables 
      WHERE schemaname = 'public'
      ORDER BY table_name;
    `);

    const tableNames = res.rows.map(r => r.table_name);

    expect(EXPECTED_DOMAIN_TABLES.length).toBe(26);
    for (const expectedTable of EXPECTED_DOMAIN_TABLES) {
      expect(tableNames).toContain(expectedTable);
    }

    expect(tableNames).toContain(EXPECTED_OUTBOX_TABLE);

    const applicationDataTables = [...EXPECTED_DOMAIN_TABLES, EXPECTED_OUTBOX_TABLE];
    expect(applicationDataTables.length).toBe(27);

    expect(tableNames).toContain(EXPECTED_FRAMEWORK_TABLE);

    expect(tableNames.length).toBe(28);

    const infoRes = await pool.query<{ table_name: string }>(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = 'public' 
        AND table_type = 'BASE TABLE'
      ORDER BY table_name;
    `);
    const appTableNames = infoRes.rows.map(r => r.table_name);
    expect(appTableNames.length).toBe(27);
    expect(appTableNames).not.toContain(EXPECTED_FRAMEWORK_TABLE);
  });

  it('should have pgcrypto extension enabled', async () => {
    const res = await pool.query<{ extname: string }>(`
      SELECT extname FROM pg_extension WHERE extname = 'pgcrypto';
    `);

    expect(res.rows.length).toBe(1);
    expect(res.rows[0].extname).toBe('pgcrypto');
  });

  it('should have seeded foundational platform roles', async () => {
    const res = await pool.query<{ name: string; description: string }>(`
      SELECT name, description FROM roles ORDER BY id ASC;
    `);

    const roleNames = res.rows.map(r => r.name);
    expect(roleNames).toContain('STUDENT');
    expect(roleNames).toContain('INSTRUCTOR');
    expect(roleNames).toContain('ADMINISTRATOR');
    expect(roleNames).toContain('INTEGRITY_OFFICER');
  });

  it('should have the critical partial unique index on exam_attempts', async () => {
    const res = await pool.query<{ indexname: string; indexdef: string }>(`
      SELECT indexname, indexdef 
      FROM pg_indexes 
      WHERE tablename = 'exam_attempts' 
        AND indexname = 'idx_one_active_attempt_per_student';
    `);

    expect(res.rows.length).toBe(1);
    const indexDef = res.rows[0].indexdef;
    expect(indexDef).toContain('UNIQUE');
    expect(indexDef).toContain('(exam_id, student_id)');
    expect(indexDef).toContain('status');
    expect(indexDef).toContain("'IN_PROGRESS'");
  });

  it('should have required specialized indexes defined across domain tables', async () => {
    const res = await pool.query<{ tablename: string; indexname: string }>(`
      SELECT tablename, indexname 
      FROM pg_indexes 
      WHERE schemaname = 'public'
      ORDER BY tablename, indexname;
    `);

    const indexMap = new Set(res.rows.map(r => `${r.tablename}.${r.indexname}`));

    const expectedIndexes = [
      'users.idx_users_email',
      'users.idx_users_active',
      'refresh_tokens.idx_refresh_tokens_family',
      'refresh_tokens.idx_refresh_tokens_lookup',
      'exams.idx_exams_instructor',
      'exams.idx_exams_window',
      'exam_assignments.idx_exam_assignments_student',
      'attempt_answers.idx_attempt_answers_lookup',
      'attempt_events.idx_attempt_events_timeline',
      'attempt_events.idx_attempt_events_type',
      'exam_recordings.idx_exam_recordings_status',
      'exam_recordings.idx_exam_recordings_lease',
      'exam_recordings.idx_exam_recordings_retention',
      'recording_chunks.idx_recording_chunks_lookup',
      'recording_access_grants.idx_access_grants_lookup',
      'authorization_outbox.idx_auth_outbox_unprocessed',
      'mfa_login_challenges.idx_mfa_login_challenges_user',
      'mfa_login_challenges.idx_mfa_login_challenges_user_created',
      'mfa_login_challenges.idx_mfa_login_challenges_expiry',
      'mfa_recovery_codes.idx_mfa_recovery_user_unused',
    ];

    for (const expectedIndex of expectedIndexes) {
      expect(indexMap.has(expectedIndex)).toBe(true);
    }
  });

  it('should verify least-privilege runtime role safe_exam_app exists and is unprivileged', async () => {
    const res = await pool.query<{
      rolname: string;
      rolsuper: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
      rolinherit: boolean;
      rolcanlogin: boolean;
    }>(`
      SELECT rolname, rolsuper, rolcreaterole, rolcreatedb, rolinherit, rolcanlogin 
      FROM pg_roles 
      WHERE rolname = 'safe_exam_app';
    `);

    expect(res.rows.length).toBe(1);
    const role = res.rows[0];
    expect(role.rolcanlogin).toBe(true);
    expect(role.rolsuper).toBe(false); // MUST NOT be superuser
    expect(role.rolcreaterole).toBe(false); // MUST NOT create roles
    expect(role.rolcreatedb).toBe(false); // MUST NOT create databases
    expect(role.rolinherit).toBe(false); // MUST NOT inherit superuser privileges
  });

  it('should verify explicit immutability triggers on protected audit tables', async () => {
    const res = await pool.query<{ relname: string; tgname: string }>(`
      SELECT c.relname, t.tgname 
      FROM pg_trigger t
      JOIN pg_class c ON t.tgrelid = c.oid
      JOIN pg_namespace n ON c.relnamespace = n.oid
      WHERE n.nspname = 'public' AND NOT t.tgisinternal
      ORDER BY c.relname, t.tgname;
    `);

    const triggerMap = new Set(res.rows.map(r => `${r.relname}.${r.tgname}`));

    const expectedTriggers = [
      'video_playback_audits.trg_protect_video_playback_audits',
      'video_playback_audits.trg_protect_truncate_video_audits',
      'recording_cleanup_audits.trg_protect_recording_cleanup_audits',
      'recording_cleanup_audits.trg_protect_truncate_cleanup_audits',
      'audit_logs.trg_protect_audit_logs',
      'audit_logs.trg_protect_truncate_audit_logs',
    ];

    for (const trig of expectedTriggers) {
      expect(triggerMap.has(trig)).toBe(true);
    }
  });

  it('should enforce ON DELETE RESTRICT on audit foreign keys to preserve historical evidence', async () => {
    const res = await pool.query<{
      table_name: string;
      column_name: string;
      foreign_table_name: string;
      delete_rule: string;
    }>(`
      SELECT
        tc.table_name,
        kcu.column_name,
        ccu.table_name AS foreign_table_name,
        rc.delete_rule
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.key_column_usage AS kcu
        ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
      JOIN information_schema.referential_constraints AS rc
        ON tc.constraint_name = rc.constraint_name
      JOIN information_schema.constraint_column_usage AS ccu
        ON ccu.constraint_name = tc.constraint_name AND ccu.table_schema = tc.table_schema
      WHERE tc.constraint_type = 'FOREIGN KEY' 
        AND tc.table_schema = 'public'
        AND tc.table_name IN ('video_playback_audits', 'recording_cleanup_audits', 'audit_logs')
      ORDER BY tc.table_name, kcu.column_name;
    `);

    for (const fk of res.rows) {
      // Every FK on an audit table must be RESTRICT or NO ACTION to preserve historical evidence
      expect(['RESTRICT', 'NO ACTION']).toContain(fk.delete_rule);
    }
  });

  it('should verify role-assignment privilege boundary and controlled routines', async () => {
    // 1. user_roles: safe_exam_app must have strictly SELECT
    const userRolesGrants = await pool.query<{ privilege_type: string }>(`
      SELECT privilege_type 
      FROM information_schema.role_table_grants 
      WHERE grantee = 'safe_exam_app' AND table_name = 'user_roles';
    `);
    const urPrivs = userRolesGrants.rows.map(r => r.privilege_type);
    expect(urPrivs).toEqual(['SELECT']);

    // 2. users: safe_exam_app must have SELECT, INSERT, UPDATE only (no DELETE)
    const usersGrants = await pool.query<{ privilege_type: string }>(`
      SELECT privilege_type 
      FROM information_schema.role_table_grants 
      WHERE grantee = 'safe_exam_app' AND table_name = 'users'
      ORDER BY privilege_type;
    `);
    const uPrivs = usersGrants.rows.map(r => r.privilege_type);
    expect(uPrivs).toEqual(['INSERT', 'SELECT', 'UPDATE']);

    // 3. Routine grants: safe_exam_app has EXECUTE on assign_student_role, none on assign_privileged_role
    const routineGrants = await pool.query<{ routine_name: string }>(`
      SELECT routine_name 
      FROM information_schema.role_routine_grants 
      WHERE grantee = 'safe_exam_app';
    `);
    const routines = routineGrants.rows.map(r => r.routine_name);
    expect(routines).toContain('assign_student_role');
    expect(routines).not.toContain('assign_privileged_role');
  });

  it('should verify account deactivation schema: password_hash nullability and active-check constraint', async () => {
    // 1. password_hash must be nullable (allows credential clearing on deactivation)
    const colRes = await pool.query<{ is_nullable: string }>(`
      SELECT is_nullable 
      FROM information_schema.columns 
      WHERE table_schema = 'public' 
        AND table_name = 'users' 
        AND column_name = 'password_hash';
    `);
    expect(colRes.rows[0].is_nullable).toBe('YES');

    // 2. chk_users_active_password constraint must exist
    const conRes = await pool.query<{ constraint_name: string }>(`
      SELECT constraint_name 
      FROM information_schema.table_constraints 
      WHERE table_schema = 'public' 
        AND table_name = 'users' 
        AND constraint_name = 'chk_users_active_password';
    `);
    expect(conRes.rows.length).toBe(1);
  });

  it('should verify MFA schema additions and check constraints on users and MFA domain tables', async () => {
    // 1. Verify users table MFA constraints
    const userConRes = await pool.query<{ conname: string }>(`
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.users'::regclass
        AND conname IN (
          'chk_users_mfa_consistency',
          'chk_users_inactive_mfa_prohibited',
          'chk_users_mfa_pending_consistency',
          'chk_users_last_totp_step_non_negative'
        )
      ORDER BY conname;
    `);
    const userConstraints = userConRes.rows.map(r => r.conname);
    expect(userConstraints).toEqual([
      'chk_users_inactive_mfa_prohibited',
      'chk_users_last_totp_step_non_negative',
      'chk_users_mfa_consistency',
      'chk_users_mfa_pending_consistency',
    ]);

    // 2. Verify mfa_login_challenges check constraints
    const challengeConRes = await pool.query<{ conname: string }>(`
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.mfa_login_challenges'::regclass
        AND conname IN (
          'chk_mfa_challenge_attempts',
          'chk_mfa_challenge_max_attempts',
          'chk_mfa_challenge_consumed',
          'chk_mfa_challenge_exhausted',
          'chk_mfa_challenge_lifetime'
        )
      ORDER BY conname;
    `);
    const challengeConstraints = challengeConRes.rows.map(r => r.conname);
    expect(challengeConstraints).toEqual([
      'chk_mfa_challenge_attempts',
      'chk_mfa_challenge_consumed',
      'chk_mfa_challenge_exhausted',
      'chk_mfa_challenge_lifetime',
      'chk_mfa_challenge_max_attempts',
    ]);

    // 3. Verify mfa_recovery_codes constraints
    const recoveryConRes = await pool.query<{ conname: string }>(`
      SELECT conname
      FROM pg_constraint
      WHERE conrelid = 'public.mfa_recovery_codes'::regclass
        AND conname IN (
          'chk_mfa_recovery_code_selector',
          'chk_mfa_recovery_codes_used',
          'uq_mfa_recovery_user_selector'
        )
      ORDER BY conname;
    `);
    const recoveryConstraints = recoveryConRes.rows.map(r => r.conname);
    expect(recoveryConstraints).toContain('chk_mfa_recovery_code_selector');
    expect(recoveryConstraints).toContain('chk_mfa_recovery_codes_used');
    expect(recoveryConstraints).toContain('uq_mfa_recovery_user_selector');

    // 4. Verify ON DELETE CASCADE foreign keys from MFA tables to users
    const fkRes = await pool.query<{ table_name: string; delete_rule: string }>(`
      SELECT tc.table_name, rc.delete_rule
      FROM information_schema.table_constraints AS tc
      JOIN information_schema.referential_constraints AS rc ON tc.constraint_name = rc.constraint_name
      WHERE tc.table_schema = 'public'
        AND tc.table_name IN ('mfa_login_challenges', 'mfa_recovery_codes');
    `);
    expect(fkRes.rows.length).toBe(2);
    for (const fk of fkRes.rows) {
      expect(fk.delete_rule).toBe('CASCADE');
    }
  });
});
