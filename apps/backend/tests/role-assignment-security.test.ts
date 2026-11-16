import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';

describe('Role Assignment Privilege Restrictions & Account Deactivation Security', () => {
  let testUserId: string;
  let instructorRoleId: number;
  let adminRoleId: number;
  let studentRoleId: number;

  beforeAll(async () => {
    // 1. Fetch role IDs (roles.id is INTEGER)
    const rolesRes = await pool.query<{ id: number; name: string }>(
      "SELECT id, name FROM roles WHERE name IN ('STUDENT', 'INSTRUCTOR', 'ADMINISTRATOR');"
    );
    for (const r of rolesRes.rows) {
      if (r.name === 'STUDENT') studentRoleId = r.id;
      if (r.name === 'INSTRUCTOR') instructorRoleId = r.id;
      if (r.name === 'ADMINISTRATOR') adminRoleId = r.id;
    }

    // 2. Create test user via runtime pool (safe_exam_app has INSERT on users)
    const userRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_role_sec_user@example.com', 'argon2id_hash_placeholder', 'RoleSec', 'User')
      RETURNING id;
    `);
    testUserId = userRes.rows[0].id;
  });

  afterAll(async () => {
    // Cleanup using migrationPool (schema owner)
    if (testUserId) {
      await migrationPool.query('DELETE FROM user_roles WHERE user_id = $1', [testUserId]);
      await migrationPool.query('DELETE FROM users WHERE id = $1', [testUserId]);
    }
    await closeDatabasePool();
  });

  it('1. should explicitly reject direct INSERT on user_roles by safe_exam_app (42501)', async () => {
    let err: { code?: string; message?: string } | null = null;
    try {
      // Attempting to grant ADMINISTRATOR directly
      await pool.query('INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2)', [
        testUserId,
        adminRoleId,
      ]);
    } catch (e: unknown) {
      err = e as { code?: string; message?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('42501'); // insufficient_privilege
    expect(err?.message).toContain('permission denied for table user_roles');
  });

  it('2. should explicitly reject direct UPDATE on user_roles by safe_exam_app (42501)', async () => {
    let err: { code?: string } | null = null;
    try {
      await pool.query('UPDATE user_roles SET role_id = $1 WHERE user_id = $2', [
        adminRoleId,
        testUserId,
      ]);
    } catch (e: unknown) {
      err = e as { code?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('42501');
  });

  it('3. should explicitly reject direct DELETE on user_roles by safe_exam_app (42501)', async () => {
    let err: { code?: string } | null = null;
    try {
      await pool.query('DELETE FROM user_roles WHERE user_id = $1', [testUserId]);
    } catch (e: unknown) {
      err = e as { code?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('42501');
  });

  it('4. should successfully assign STUDENT role via controlled procedure assign_student_role', async () => {
    // safe_exam_app has EXECUTE grant on assign_student_role
    await pool.query('SELECT assign_student_role($1);', [testUserId]);

    // Verify role assignment in user_roles
    const checkRes = await pool.query<{ role_id: number }>(
      'SELECT role_id FROM user_roles WHERE user_id = $1;',
      [testUserId]
    );

    expect(checkRes.rows.length).toBe(1);
    expect(checkRes.rows[0].role_id).toBe(studentRoleId);

    // Verify idempotency (calling again must not fail or duplicate)
    await pool.query('SELECT assign_student_role($1);', [testUserId]);
    const idempotentRes = await pool.query<{ role_id: number }>(
      'SELECT role_id FROM user_roles WHERE user_id = $1;',
      [testUserId]
    );
    expect(idempotentRes.rows.length).toBe(1);
  });

  it('5. should explicitly deny safe_exam_app from calling assign_privileged_role (42501)', async () => {
    let err: { code?: string } | null = null;
    try {
      await pool.query('SELECT assign_privileged_role($1, $2);', [testUserId, 'ADMINISTRATOR']);
    } catch (e: unknown) {
      err = e as { code?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('42501'); // permission denied for function assign_privileged_role
  });

  it('6. should allow privileged role provisioning exclusively via migration/admin principal', async () => {
    // Calling assign_privileged_role via migrationPool (safe_exam_dev)
    await migrationPool.query('SELECT assign_privileged_role($1, $2);', [testUserId, 'INSTRUCTOR']);

    const checkRes = await pool.query<{ role_id: number }>(
      'SELECT role_id FROM user_roles WHERE user_id = $1 ORDER BY role_id;',
      [testUserId]
    );

    const assignedIds = checkRes.rows.map(r => r.role_id);
    expect(assignedIds).toContain(studentRoleId);
    expect(assignedIds).toContain(instructorRoleId);
    expect(assignedIds).not.toContain(adminRoleId);
  });

  it('7. should explicitly deny direct DELETE on users by safe_exam_app (42501)', async () => {
    let err: { code?: string } | null = null;
    try {
      await pool.query('DELETE FROM users WHERE id = $1;', [testUserId]);
    } catch (e: unknown) {
      err = e as { code?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('42501'); // permission denied for table users
  });

  it('8. should verify SECURITY DEFINER functions have fixed search_path = public, pg_temp', async () => {
    const res = await migrationPool.query<{ proname: string; proconfig: string[] | null }>(`
      SELECT proname, proconfig 
      FROM pg_proc 
      WHERE proname IN ('assign_student_role', 'assign_privileged_role')
      ORDER BY proname;
    `);

    expect(res.rows.length).toBe(2);
    for (const row of res.rows) {
      expect(row.proconfig).not.toBeNull();
      expect(row.proconfig).toContain('search_path=public, pg_temp');
    }
  });

  it('9. should verify SECURITY DEFINER functions are owned by safe_exam_dev', async () => {
    const res = await migrationPool.query<{ proname: string; owner_name: string }>(`
      SELECT p.proname, r.rolname AS owner_name
      FROM pg_proc p
      JOIN pg_roles r ON p.proowner = r.oid
      WHERE p.proname IN ('assign_student_role', 'assign_privileged_role')
      ORDER BY p.proname;
    `);

    expect(res.rows.length).toBe(2);
    for (const row of res.rows) {
      expect(row.owner_name).toBe('safe_exam_dev');
    }
  });

  it('10. should verify PUBLIC has zero execution grants on SECURITY DEFINER functions', async () => {
    const res = await migrationPool.query<{ routine_name: string; grantee: string }>(`
      SELECT routine_name, grantee
      FROM information_schema.routine_privileges
      WHERE routine_name IN ('assign_student_role', 'assign_privileged_role')
        AND grantee = 'PUBLIC';
    `);

    expect(res.rows.length).toBe(0);
  });

  it('11. should explicitly deny safe_exam_app from altering function ownership or definition (42501)', async () => {
    let err: { code?: string } | null = null;
    try {
      await pool.query('ALTER FUNCTION assign_student_role(UUID) OWNER TO safe_exam_app;');
    } catch (e: unknown) {
      err = e as { code?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('42501'); // must be owner of function
  });

  it('12. should reject invalid privileged role names in assign_privileged_role with SQLSTATE 22000', async () => {
    let err: { code?: string; message?: string } | null = null;
    try {
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        testUserId,
        'SUPER_ADMIN_INVALID',
      ]);
    } catch (e: unknown) {
      err = e as { code?: string; message?: string };
    }

    expect(err).not.toBeNull();
    expect(err?.code).toBe('22000');
    expect(err?.message).toContain('Invalid privileged role name');
  });

  it('13. should reject non-existent user IDs in role assignment functions with SQLSTATE 22000', async () => {
    const nonExistentUserId = '00000000-0000-0000-0000-000000000000';

    let errStudent: { code?: string; message?: string } | null = null;
    try {
      await pool.query('SELECT assign_student_role($1);', [nonExistentUserId]);
    } catch (e: unknown) {
      errStudent = e as { code?: string; message?: string };
    }
    expect(errStudent).not.toBeNull();
    expect(errStudent?.code).toBe('22000');
    expect(errStudent?.message).toContain('Target user');

    let errPriv: { code?: string; message?: string } | null = null;
    try {
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        nonExistentUserId,
        'INSTRUCTOR',
      ]);
    } catch (e: unknown) {
      errPriv = e as { code?: string; message?: string };
    }
    expect(errPriv).not.toBeNull();
    expect(errPriv?.code).toBe('22000');
    expect(errPriv?.message).toContain('Target user');
  });

  it('14. should enforce credential nullability constraints and disable-account authentication contract', async () => {
    // 1. Create a dummy user to test deactivation
    const dummyRes = await pool.query<{ id: string }>(`
      INSERT INTO users (email, password_hash, first_name, last_name)
      VALUES ('test_deactivate_me@example.com', 'valid_hash_before_deactivation', 'Active', 'Student')
      RETURNING id;
    `);
    const dummyId = dummyRes.rows[0].id;

    try {
      // 2. Active user with NULL password_hash MUST violate check constraint (23514)
      let chkErr: { code?: string } | null = null;
      try {
        await pool.query('UPDATE users SET password_hash = NULL WHERE id = $1;', [dummyId]);
      } catch (e: unknown) {
        chkErr = e as { code?: string };
      }
      expect(chkErr).not.toBeNull();
      expect(chkErr?.code).toBe('23514'); // check_violation

      // 3. Deactivating user (is_active = FALSE) allows setting password_hash to NULL
      await pool.query(
        `
        UPDATE users 
        SET is_active = FALSE,
            password_hash = NULL,
            first_name = 'Deleted',
            last_name = 'User',
            email = $2,
            updated_at = NOW()
        WHERE id = $1;
      `,
        [dummyId, `erased_${dummyId}@deleted.local`]
      );

      // Verify row state
      const userCheck = await pool.query<{
        is_active: boolean;
        password_hash: string | null;
        first_name: string;
      }>('SELECT is_active, password_hash, first_name FROM users WHERE id = $1;', [dummyId]);
      expect(userCheck.rows[0].is_active).toBe(false);
      expect(userCheck.rows[0].password_hash).toBeNull();
      expect(userCheck.rows[0].first_name).toBe('Deleted');

      // 4. Future authentication contract verification:
      // An authentication query verifying `is_active = TRUE AND password_hash IS NOT NULL`
      // MUST return zero rows for deactivated or erased accounts!
      const authRes = await pool.query(
        'SELECT id, password_hash FROM users WHERE email = $1 AND is_active = TRUE AND password_hash IS NOT NULL;',
        [`erased_${dummyId}@deleted.local`]
      );
      expect(authRes.rows.length).toBe(0);
    } finally {
      await migrationPool.query('DELETE FROM users WHERE id = $1;', [dummyId]);
    }
  });

  it('15. should explicitly deny safe_exam_app from creating objects or shadow functions in public schema (42501)', async () => {
    // 1. Verify schema privilege function in catalog
    const privRes = await pool.query<{ can_create: boolean; can_usage: boolean }>(`
      SELECT has_schema_privilege('safe_exam_app', 'public', 'CREATE') as can_create,
             has_schema_privilege('safe_exam_app', 'public', 'USAGE') as can_usage;
    `);
    expect(privRes.rows[0].can_create).toBe(false);
    expect(privRes.rows[0].can_usage).toBe(true);

    // 2. Direct attempt to CREATE TABLE in public must fail with 42501
    let tableErr: { code?: string; message?: string } | null = null;
    try {
      await pool.query('CREATE TABLE public.shadow_attack_table (id INT);');
    } catch (e: unknown) {
      tableErr = e as { code?: string; message?: string };
    }
    expect(tableErr).not.toBeNull();
    expect(tableErr?.code).toBe('42501'); // insufficient_privilege
    expect(tableErr?.message).toContain('permission denied for schema public');

    // 3. Direct attempt to CREATE FUNCTION in public must fail with 42501
    let funcErr: { code?: string; message?: string } | null = null;
    try {
      await pool.query(
        'CREATE FUNCTION public.shadow_attack_func() RETURNS VOID LANGUAGE sql AS $$ $$;'
      );
    } catch (e: unknown) {
      funcErr = e as { code?: string; message?: string };
    }
    expect(funcErr).not.toBeNull();
    expect(funcErr?.code).toBe('42501');
    expect(funcErr?.message).toContain('permission denied for schema public');
  });

  it('16. should verify safe_exam_app possesses NO superuser, createrole, createdb or role inheritance', async () => {
    const roleRes = await pool.query<{
      rolsuper: boolean;
      rolinherit: boolean;
      rolcreaterole: boolean;
      rolcreatedb: boolean;
    }>(`
      SELECT rolsuper, rolinherit, rolcreaterole, rolcreatedb
      FROM pg_roles
      WHERE rolname = 'safe_exam_app';
    `);

    expect(roleRes.rows.length).toBe(1);
    expect(roleRes.rows[0].rolsuper).toBe(false);
    expect(roleRes.rows[0].rolinherit).toBe(false);
    expect(roleRes.rows[0].rolcreaterole).toBe(false);
    expect(roleRes.rows[0].rolcreatedb).toBe(false);

    // Verify safe_exam_app is not a member of any other roles in pg_auth_members
    const memRes = await pool.query<{ role: string }>(`
      SELECT r.rolname as role
      FROM pg_auth_members am
      JOIN pg_roles r ON am.roleid = r.oid
      JOIN pg_roles m ON am.member = m.oid
      WHERE m.rolname = 'safe_exam_app';
    `);
    expect(memRes.rows.length).toBe(0);
  });
});
