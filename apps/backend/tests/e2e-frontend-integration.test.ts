import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { closeRedis } from '../src/config/redis.js';
import { computeTotpAtStep } from '../src/config/mfaCrypto.js';
import { Role, AUTH_COOKIE_CONSTANTS } from '@safe-exam/shared';

describe('Phase 3.3.2 — Real Backend Integration & E2E Lifecycle Suite', { timeout: 30000 }, () => {
  const app = createApp();
  const testEmailPrefix = `fe_e2e_${Date.now()}_`;
  const studentEmail = `${testEmailPrefix}student@safeexam.edu`;
  const studentPassword = 'SecureStudentPassword2026!@#';
  const testOrigin = 'http://localhost:5173';

  let studentId: string;
  let accessToken: string;
  let refreshCookie: string;
  let base32Secret: string;
  let issuedRecoveryCodes: string[] = [];
  let mfaChallengeToken: string;

  const cleanupTestData = async () => {
    try {
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query(`
        DELETE FROM audit_logs 
        WHERE actor_id IN (SELECT id FROM users WHERE email LIKE '${testEmailPrefix}%');
      `);
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');

      await migrationPool.query(`
        DELETE FROM mfa_login_challenges 
        WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testEmailPrefix}%');
      `);
      await migrationPool.query(`
        DELETE FROM mfa_recovery_codes 
        WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testEmailPrefix}%');
      `);
      await migrationPool.query(`
        DELETE FROM refresh_tokens 
        WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testEmailPrefix}%');
      `);
      await migrationPool.query(`
        DELETE FROM user_roles 
        WHERE user_id IN (SELECT id FROM users WHERE email LIKE '${testEmailPrefix}%');
      `);
      await migrationPool.query(`
        DELETE FROM users 
        WHERE email LIKE '${testEmailPrefix}%';
      `);
    } catch (err) {
      console.error('Error cleaning up test data:', err);
    }
  };

  beforeAll(async () => {
    await cleanupTestData();
  });

  afterAll(async () => {
    await cleanupTestData();
    await closeRedis();
    await closeDatabasePool();
  });

  // 1. Register a new test student
  it('1. Register a new test student via POST /api/v1/auth/register', async () => {
    const res = await request(app).post('/api/v1/auth/register').set('Origin', testOrigin).send({
      first_name: 'E2E',
      last_name: 'Student',
      email: studentEmail,
      password: studentPassword,
    });

    expect(res.status).toBe(201);
    expect(res.body).toHaveProperty('user_id');
    expect(res.body.email).toBe(studentEmail);
    expect(res.body.role).toBe(Role.STUDENT);

    studentId = res.body.user_id;

    // Verify student exists in DB and has STUDENT role
    const userRow = await pool.query('SELECT id, is_active, mfa_enabled FROM users WHERE id = $1', [
      studentId,
    ]);
    expect(userRow.rows[0].is_active).toBe(true);
    expect(userRow.rows[0].mfa_enabled).toBe(false);
  });

  // 2. Log in with the new student credentials
  it('2. Log in with the new student credentials via POST /api/v1/auth/login', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('Origin', testOrigin).send({
      email: studentEmail,
      password: studentPassword,
    });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('access_token');
    expect(res.body.token_type).toBe('Bearer');
    expect(res.body.user.email).toBe(studentEmail);
    expect(res.body.user.roles).toContain(Role.STUDENT);

    accessToken = res.body.access_token;

    // Extract HttpOnly refresh cookie
    const cookies = res.headers['set-cookie'] as unknown as string[];
    expect(cookies).toBeDefined();
    const foundCookie = cookies.find((c: string) =>
      c.startsWith(AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME)
    );
    expect(foundCookie).toBeDefined();
    refreshCookie = (foundCookie as string).split(';')[0];
  });

  // 3. Verify the returned authentication state
  it('3. Verify returned access token format and in-memory payload invariants', () => {
    expect(accessToken).toBeDefined();
    expect(typeof accessToken).toBe('string');
    const parts = accessToken.split('.');
    expect(parts.length).toBe(3); // Standard JWT format
  });

  // 4. Confirm the authenticated user endpoint returns the correct user
  it('4. Confirm GET /api/v1/auth/me returns the correct authenticated user profile', async () => {
    const res = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', `Bearer ${accessToken}`);

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('user');
    expect(res.body.user.id).toBe(studentId);
    expect(res.body.user.email).toBe(studentEmail);
    expect(res.body.user.first_name).toBe('E2E');
    expect(res.body.user.last_name).toBe('Student');
    expect(res.body.user.roles).toContain(Role.STUDENT);
    expect(res.body.user.is_active).toBe(true);
    expect(res.body.user).not.toHaveProperty('password_hash');
    expect(res.body.user).not.toHaveProperty('mfa_secret');
  });

  // 5. Enroll MFA
  it('5. Enroll MFA via POST /api/v1/auth/mfa/enroll with step-up password verification', async () => {
    const res = await request(app)
      .post('/api/v1/auth/mfa/enroll')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Origin', testOrigin)
      .send({
        password: studentPassword,
      });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('provisioning_uri');
    expect(res.body).toHaveProperty('qr_data_url');
    expect(res.body).toHaveProperty('expires_at');
    expect(res.body.provisioning_uri).toContain('otpauth://totp/SafeExam');

    // Extract Base32 secret from returned provisioning_uri
    const url = new URL(res.body.provisioning_uri);
    const extracted = url.searchParams.get('secret');
    expect(extracted).toBeTruthy();
    base32Secret = extracted!;
  });

  // 6. Confirm a valid TOTP code
  it('6. Confirm valid TOTP code via POST /api/v1/auth/mfa/confirm', async () => {
    const currentStep = Math.floor(Date.now() / 1000 / 30);
    const validTotp = computeTotpAtStep(base32Secret, currentStep);

    const res = await request(app)
      .post('/api/v1/auth/mfa/confirm')
      .set('Authorization', `Bearer ${accessToken}`)
      .set('Origin', testOrigin)
      .send({
        totp_code: validTotp,
      });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('recovery_codes');
    expect(Array.isArray(res.body.recovery_codes)).toBe(true);
    expect(res.body.recovery_codes.length).toBe(8);

    issuedRecoveryCodes = res.body.recovery_codes;

    // Verify MFA is now active on the user row in the database
    const userCheck = await pool.query('SELECT mfa_enabled FROM users WHERE id = $1', [studentId]);
    expect(userCheck.rows[0].mfa_enabled).toBe(true);
  });

  // 7. Confirm eight recovery codes are returned and formatted
  it('7. Confirm eight 16-character Crockford Base32 recovery codes were returned', () => {
    expect(issuedRecoveryCodes.length).toBe(8);
    for (const code of issuedRecoveryCodes) {
      expect(typeof code).toBe('string');
      // Format: 16 characters or 4x4 with hyphens (e.g. XXXX-XXXX-XXXX-XXXX)
      const sanitized = code.replace(/-/g, '');
      expect(sanitized.length).toBe(16);
      // Valid Crockford Base32 characters: 0-9, A-H, J-K, M-N, P-T, V-Z (no I, L, O, U)
      expect(/^[0-9A-HJKMNP-TV-Z]{16}$/.test(sanitized)).toBe(true);
    }
  });

  // 8. Log out
  it('8. Log out via POST /api/v1/auth/logout and clear session', async () => {
    const res = await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', testOrigin)
      .set('Cookie', [refreshCookie]);

    expect(res.status).toBe(204);
  });

  // 9. Log in again and verify that MFA is required
  it('9. Log in again with credentials and verify MFA challenge is required (Outcome B)', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('Origin', testOrigin).send({
      email: studentEmail,
      password: studentPassword,
    });

    expect(res.status).toBe(200);
    expect(res.body.mfa_required).toBe(true);
    expect(res.body).toHaveProperty('challenge_token');
    expect(res.body).toHaveProperty('expires_at');
    expect(res.body).not.toHaveProperty('access_token'); // No access token issued before MFA

    mfaChallengeToken = res.body.challenge_token;
  });

  // 10. Complete login with TOTP
  it('10. Complete login with TOTP code via POST /api/v1/auth/mfa/verify', async () => {
    const currentStep = Math.floor(Date.now() / 1000 / 30);
    // Use step+1 to avoid step reuse rejection from step 6
    const validTotp = computeTotpAtStep(base32Secret, currentStep + 1);

    const res = await request(app).post('/api/v1/auth/mfa/verify').set('Origin', testOrigin).send({
      challenge_token: mfaChallengeToken,
      totp_code: validTotp,
    });

    expect(res.status).toBe(200);
    expect(res.body).toHaveProperty('access_token');
    expect(res.body.token_type).toBe('Bearer');
    expect(res.body.user.email).toBe(studentEmail);

    accessToken = res.body.access_token;
    const cookies = res.headers['set-cookie'] as unknown as string[];
    const foundCookie = cookies.find((c: string) =>
      c.startsWith(AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME)
    );
    expect(foundCookie).toBeDefined();
    refreshCookie = (foundCookie as string).split(';')[0];
  });

  // 11. Log out and repeat using a recovery code
  it('11. Log out and complete login challenge using a recovery code via POST /api/v1/auth/mfa/recover', async () => {
    // Log out first
    await request(app)
      .post('/api/v1/auth/logout')
      .set('Origin', testOrigin)
      .set('Cookie', [refreshCookie]);

    // Request new login challenge
    const loginRes = await request(app).post('/api/v1/auth/login').set('Origin', testOrigin).send({
      email: studentEmail,
      password: studentPassword,
    });

    expect(loginRes.status).toBe(200);
    expect(loginRes.body.mfa_required).toBe(true);
    const recoveryChallengeToken = loginRes.body.challenge_token;

    // Use the first issued recovery code
    const recoveryCodeToUse = issuedRecoveryCodes[0];
    const recoverRes = await request(app)
      .post('/api/v1/auth/mfa/recover')
      .set('Origin', testOrigin)
      .send({
        challenge_token: recoveryChallengeToken,
        recovery_code: recoveryCodeToUse,
      });

    expect(recoverRes.status).toBe(200);
    expect(recoverRes.body).toHaveProperty('access_token');
    expect(recoverRes.body.user.email).toBe(studentEmail);

    const cookies = recoverRes.headers['set-cookie'] as unknown as string[];
    const foundCookie = cookies.find((c: string) =>
      c.startsWith(AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME)
    );
    refreshCookie = (foundCookie as string).split(';')[0];
  });

  // 12. Verify that a used recovery code cannot be reused
  it('12. Verify that a used recovery code cannot be reused on a subsequent challenge', async () => {
    // Request a fresh challenge
    const loginRes = await request(app).post('/api/v1/auth/login').set('Origin', testOrigin).send({
      email: studentEmail,
      password: studentPassword,
    });

    expect(loginRes.status).toBe(200);
    const freshChallengeToken = loginRes.body.challenge_token;

    // Attempt to reuse the first recovery code (which was consumed in test 11)
    const reusedCode = issuedRecoveryCodes[0];
    const reuseRes = await request(app)
      .post('/api/v1/auth/mfa/recover')
      .set('Origin', testOrigin)
      .send({
        challenge_token: freshChallengeToken,
        recovery_code: reusedCode,
      });

    expect(reuseRes.status).toBe(401);
    expect(reuseRes.body.error.code).toBe('INVALID_RECOVERY_CODE');
  });

  // 13. Verify that protected routes reject unauthenticated users
  it('13. Verify that protected routes reject requests without a valid Bearer token', async () => {
    // Request without token
    const noTokenRes = await request(app).get('/api/v1/auth/me');
    expect(noTokenRes.status).toBe(401);

    // Request with malformed/invalid token
    const invalidTokenRes = await request(app)
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer invalid.bogus.token');
    expect(invalidTokenRes.status).toBe(401);

    // Request to protected MFA status without token
    const mfaStatusNoToken = await request(app).get('/api/v1/auth/mfa/status');
    expect(mfaStatusNoToken.status).toBe(401);
  });
});
