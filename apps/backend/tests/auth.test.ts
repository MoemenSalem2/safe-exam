import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import request from 'supertest';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import express from 'express';
import { createApp } from '../src/app.js';
import { pool, migrationPool, closeDatabasePool } from '../src/config/database.js';
import { env } from '../src/config/env.js';
import { authenticate, requireRole } from '../src/middleware/auth.middleware.js';
import { authService } from '../src/modules/auth/auth.service.js';
import {
  setRefreshTokenCookie,
  clearRefreshTokenCookie,
} from '../src/modules/auth/auth.controller.js';
import { validateJwtSecretStrength } from '../src/config/jwtKeyValidator.js';
import { Role, AUTH_COOKIE_CONSTANTS } from '@safe-exam/shared';

describe('Authentication & Identity Core Integration Test Suite', () => {
  const testRouter = express.Router();

  // Register temporary test route for role-based authorization testing
  testRouter.get('/test/student-area', authenticate, requireRole(Role.STUDENT), (req, res) => {
    res.status(200).json({ status: 'ok', user: req.user });
  });

  testRouter.get(
    '/test/instructor-area',
    authenticate,
    requireRole(Role.INSTRUCTOR, Role.ADMINISTRATOR),
    (req, res) => {
      res.status(200).json({ status: 'ok', user: req.user });
    }
  );

  // Production cookie test endpoints
  testRouter.get('/test/prod-cookie', (_req, res) => {
    setRefreshTokenCookie(res, 'test_production_token_val_123', true);
    res.status(200).json({ ok: true });
  });

  testRouter.post('/test/prod-cookie-clear', (_req, res) => {
    clearRefreshTokenCookie(res, true);
    res.status(204).end();
  });

  const app = createApp({ extraRouter: testRouter });

  const testEmailPrefix = 'auth_test_user_';
  let studentUserId: string;
  let instructorUserId: string;

  const cleanupAuthData = async () => {
    // Delete in reverse foreign key order using migrationPool (schema owner)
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
  };

  beforeAll(async () => {
    await cleanupAuthData();
  });

  afterAll(async () => {
    await cleanupAuthData();
    await closeDatabasePool();
  });

  // ==========================================================================
  // 1. Student Registration Tests
  // ==========================================================================
  describe('Student Registration (POST /api/v1/auth/register)', () => {
    const validRegistration = {
      email: `${testEmailPrefix}student1@example.com`,
      password: 'StrongPassword123!@#',
      first_name: 'Jan',
      last_name: 'Kowalski',
    };

    it('should register a new student, hash password with Argon2id, and assign STUDENT role', async () => {
      const res = await request(app).post('/api/v1/auth/register').send(validRegistration);

      expect(res.status).toBe(201);
      expect(res.body).toHaveProperty('user_id');
      expect(res.body).toHaveProperty('email', validRegistration.email);
      expect(res.body).toHaveProperty('role', 'STUDENT');
      expect(res.body).toHaveProperty('created_at');

      studentUserId = res.body.user_id;

      // Verify PostgreSQL database state directly
      const dbUser = await pool.query<{
        id: string;
        password_hash: string;
        is_active: boolean;
      }>('SELECT id, password_hash, is_active FROM users WHERE id = $1;', [studentUserId]);

      expect(dbUser.rows.length).toBe(1);
      expect(dbUser.rows[0].is_active).toBe(true);
      // Argon2id hash verification
      expect(dbUser.rows[0].password_hash).toMatch(/^\$argon2id\$v=19\$m=65536,t=3,p=4\$/);
      // Plaintext password is NEVER stored
      expect(dbUser.rows[0].password_hash).not.toContain(validRegistration.password);

      // Verify assigned role is STUDENT in user_roles
      const rolesRes = await pool.query<{ name: string }>(
        `
        SELECT r.name 
        FROM user_roles ur 
        JOIN roles r ON ur.role_id = r.id 
        WHERE ur.user_id = $1;
      `,
        [studentUserId]
      );

      expect(rolesRes.rows.length).toBe(1);
      expect(rolesRes.rows[0].name).toBe('STUDENT');
    });

    it('should reject registration with duplicate email (409 Conflict)', async () => {
      const res = await request(app).post('/api/v1/auth/register').send(validRegistration);

      expect(res.status).toBe(409);
      expect(res.body).toHaveProperty('error');
      expect(res.body.error.code).toBe('RESOURCE_CONFLICT');
      expect(res.body.error.message).toContain('already registered');
    });

    it('should reject registration with invalid email format (400 Bad Request)', async () => {
      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          ...validRegistration,
          email: 'not-an-email',
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should reject registration with weak password (<12 chars or missing complexity) (400 Bad Request)', async () => {
      const weakPasswords = [
        'short1!A', // too short (<12)
        'alllowercaseletters123!', // missing uppercase
        'ALLUPPERCASELETTERS123!', // missing lowercase
        'NoNumbersInPassword!!', // missing digit
        'NoSpecialSymbols1234', // missing symbol
      ];

      for (const pwd of weakPasswords) {
        const res = await request(app)
          .post('/api/v1/auth/register')
          .send({
            ...validRegistration,
            email: `${testEmailPrefix}weak_${Math.random()}@example.com`,
            password: pwd,
          });

        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('VALIDATION_ERROR');
      }
    });

    it('should reject registration with missing required fields (400 Bad Request)', async () => {
      const res = await request(app)
        .post('/api/v1/auth/register')
        .send({
          email: `${testEmailPrefix}missing@example.com`,
          password: 'ValidPassword123!@#',
        });

      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('VALIDATION_ERROR');
    });

    it('should ignore any client-supplied role in registration payload (always assigns STUDENT)', async () => {
      const maliciousPayload = {
        email: `${testEmailPrefix}admin_attempt@example.com`,
        password: 'ValidPassword123!@#',
        first_name: 'Attacker',
        last_name: 'Admin',
        role: 'ADMINISTRATOR',
        roles: ['ADMINISTRATOR', 'INSTRUCTOR'],
      };

      const res = await request(app).post('/api/v1/auth/register').send(maliciousPayload);

      expect(res.status).toBe(201);
      expect(res.body.role).toBe('STUDENT');

      // Verify database has only STUDENT role
      const rolesRes = await pool.query<{ name: string }>(
        `
        SELECT r.name 
        FROM user_roles ur 
        JOIN roles r ON ur.role_id = r.id 
        WHERE ur.user_id = $1;
      `,
        [res.body.user_id]
      );

      expect(rolesRes.rows.length).toBe(1);
      expect(rolesRes.rows[0].name).toBe('STUDENT');
    });

    it('TRANSACTION ATOMICITY: should roll back entire registration if role assignment fails', async () => {
      const rollbackEmail = `${testEmailPrefix}rollback_test@example.com`;

      const origConnect = pool.connect.bind(pool);
      vi.spyOn(pool, 'connect').mockImplementationOnce(async () => {
        const client = await origConnect();
        const origQuery = client.query.bind(client);
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        client.query = function (this: unknown, ...args: any[]) {
          const text = typeof args[0] === 'string' ? args[0] : (args[0] as { text?: string })?.text;
          if (typeof text === 'string' && text.includes('assign_student_role')) {
            return Promise.reject(new Error('Simulated failure during assign_student_role'));
          }
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          return origQuery.apply(this, args as any);
        } as typeof client.query;
        return client;
      });

      await expect(
        authService.registerStudent({
          email: rollbackEmail,
          password: 'ValidPassword123!@#',
          first_name: 'Rollback',
          last_name: 'Student',
        })
      ).rejects.toThrow('Simulated failure during assign_student_role');

      // Verify in DB that no user row exists for rollbackEmail!
      const userCheck = await pool.query('SELECT id FROM users WHERE email = $1;', [rollbackEmail]);
      expect(userCheck.rows.length).toBe(0);

      vi.restoreAllMocks();
    });
  });

  // ==========================================================================
  // 2. User Login Tests
  // ==========================================================================
  describe('User Login (POST /api/v1/auth/login)', () => {
    it('should successfully authenticate with valid credentials, return JWT access token, and set refresh cookie', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('access_token');
      expect(res.body).toHaveProperty('token_type', 'Bearer');
      expect(res.body).toHaveProperty('expires_in', 900);
      expect(res.body.user).toHaveProperty('id', studentUserId);
      expect(res.body.user).toHaveProperty('email', `${testEmailPrefix}student1@example.com`);
      expect(res.body.user.roles).toContain('STUDENT');

      // Zero sensitive fields returned
      expect(res.body.user).not.toHaveProperty('password_hash');
      expect(res.body.user).not.toHaveProperty('mfa_secret');

      // Verify Set-Cookie header contains non-production refresh token cookie
      const cookies = res.headers['set-cookie'];
      expect(cookies).toBeDefined();
      const cookieStr = Array.isArray(cookies) ? cookies.join(';') : cookies;
      expect(cookieStr).toContain(`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=`);
      expect(cookieStr).toContain('Path=/api/v1/auth');
      expect(cookieStr).toContain('HttpOnly');
      expect(cookieStr).toContain('SameSite=Strict');
      expect(cookieStr).not.toMatch(/Domain=/i);
    });

    it('should emit actual Set-Cookie header matching production __Secure-RefreshToken specification', async () => {
      const res = await request(app).get('/api/v1/test/prod-cookie');

      const rawSetCookie = res.headers['set-cookie'];
      expect(rawSetCookie).toBeDefined();
      const cookieStr = Array.isArray(rawSetCookie) ? rawSetCookie.join(';') : rawSetCookie;

      // 1. Name is __Secure-RefreshToken
      expect(cookieStr).toMatch(/^__Secure-RefreshToken=/);
      // 2. Path is exactly /api/v1/auth
      expect(cookieStr).toMatch(/Path=\/api\/v1\/auth/i);
      // 3. Secure flag is present
      expect(cookieStr).toMatch(/;\s*Secure/i);
      // 4. HttpOnly flag is present
      expect(cookieStr).toMatch(/;\s*HttpOnly/i);
      // 5. SameSite=Strict is present
      expect(cookieStr).toMatch(/;\s*SameSite=Strict/i);
      // 6. Domain attribute is strictly omitted
      expect(cookieStr).not.toMatch(/Domain=/i);
    });

    it('should emit actual Set-Cookie clearing header matching production __Secure-RefreshToken specification on logout', async () => {
      const res = await request(app).post('/api/v1/test/prod-cookie-clear');

      const rawSetCookie = res.headers['set-cookie'];
      expect(rawSetCookie).toBeDefined();
      const cookieStr = Array.isArray(rawSetCookie) ? rawSetCookie.join(';') : rawSetCookie;

      expect(cookieStr).toMatch(/^__Secure-RefreshToken=/);
      expect(cookieStr).toMatch(/Path=\/api\/v1\/auth/i);
      expect(cookieStr).toMatch(/;\s*Secure/i);
      expect(cookieStr).toMatch(/;\s*HttpOnly/i);
      expect(cookieStr).toMatch(/;\s*SameSite=Strict/i);
      expect(cookieStr).not.toMatch(/Domain=/i);
    });

    it('should reject login with incorrect password with generic 401 Unauthorized', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'WrongPassword999!@#',
        });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(res.body.error.message).toBe('Invalid email or password');
    });

    it('should reject login with non-existent email with identical generic 401 Unauthorized', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}does_not_exist@example.com`,
          password: 'SomePassword123!@#',
        });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(res.body.error.message).toBe('Invalid email or password');
    });

    it('should reject login for deactivated user (is_active = FALSE) with generic 401 Unauthorized', async () => {
      // 1. Create deactivated user
      const deactRes = await pool.query<{ id: string }>(`
        INSERT INTO users (email, password_hash, first_name, last_name, is_active)
        VALUES ('${testEmailPrefix}deactivated@example.com', '$argon2id$placeholder', 'Deact', 'User', FALSE)
        RETURNING id;
      `);
      const deactId = deactRes.rows[0].id;

      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}deactivated@example.com`,
          password: 'AnyPassword123!@#',
        });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(res.body.error.message).toBe('Invalid email or password');

      await migrationPool.query('DELETE FROM users WHERE id = $1', [deactId]);
    });

    it('should reject login for account with NULL password hash with generic 401 Unauthorized', async () => {
      // Create user with NULL password_hash and is_active = false
      const nullPassRes = await pool.query<{ id: string }>(`
        INSERT INTO users (email, password_hash, first_name, last_name, is_active)
        VALUES ('${testEmailPrefix}nullpass@example.com', NULL, 'Null', 'Pass', FALSE)
        RETURNING id;
      `);
      const nullPassId = nullPassRes.rows[0].id;

      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}nullpass@example.com`,
          password: 'AnyPassword123!@#',
        });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');

      await migrationPool.query('DELETE FROM users WHERE id = $1', [nullPassId]);
    });

    it('MFA BOUNDARY: should enforce strict password-first verification for MFA-enabled accounts without session issuance or status leakage', async () => {
      // Create user with MFA enabled
      const mfaEmail = `${testEmailPrefix}mfa_user@example.com`;
      const mfaRes = await pool.query<{ id: string }>(`
        INSERT INTO users (email, password_hash, first_name, last_name, is_active, mfa_enabled, mfa_secret)
        VALUES (
          '${mfaEmail}',
          '$argon2id$v=19$m=65536,t=3,p=4$u4+iz8f1NptUyAByQ3EYBA$fdpF0rlDxXeJszqqp7PHA38VJtERgyDZuq31QaGVenQ',
          'Mfa', 'User', TRUE, TRUE, 'mock_encrypted_mfa_secret'
        ) RETURNING id;
      `);
      const mfaId = mfaRes.rows[0].id;

      // 1. Correct password submitted -> triggers MFA challenge response without issuing tokens or cookies
      const res = await request(app).post('/api/v1/auth/login').send({
        email: mfaEmail,
        password: 'testpassword',
      });

      expect(res.status).toBe(200);
      expect(res.body.mfa_required).toBe(true);
      expect(res.body.challenge_token).toMatch(/^mfa_ch_/);
      expect(res.body.expires_at).toBeDefined();
      expect(res.body).not.toHaveProperty('access_token');
      expect(res.headers['set-cookie']).toBeUndefined();

      // Zero refresh tokens persisted in database
      const dbTokens = await pool.query('SELECT id FROM refresh_tokens WHERE user_id = $1;', [
        mfaId,
      ]);
      expect(dbTokens.rows.length).toBe(0);

      // Challenge record created in database
      const chRes = await pool.query(
        'SELECT id, is_consumed FROM mfa_login_challenges WHERE user_id = $1;',
        [mfaId]
      );
      expect(chRes.rows.length).toBeGreaterThan(0);
      expect(chRes.rows[0].is_consumed).toBe(false);

      // 2. Incorrect password submitted for MFA user -> returns generic 401 INVALID_CREDENTIALS
      const wrongPassRes = await request(app).post('/api/v1/auth/login').send({
        email: mfaEmail,
        password: 'IncorrectPassword999!@#',
      });

      expect(wrongPassRes.status).toBe(401);
      expect(wrongPassRes.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(wrongPassRes.body.error.message).toBe('Invalid email or password');
      expect(wrongPassRes.body).not.toHaveProperty('access_token');
      expect(wrongPassRes.headers['set-cookie']).toBeUndefined();

      // 3. Non-existent email -> returns identical generic 401 INVALID_CREDENTIALS
      const unknownEmailRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}unknown_mfa_probe@example.com`,
          password: 'AnyPassword123!',
        });

      expect(unknownEmailRes.status).toBe(401);
      expect(unknownEmailRes.body.error.code).toBe('INVALID_CREDENTIALS');
      expect(unknownEmailRes.headers['set-cookie']).toBeUndefined();

      // Cleanup
      await migrationPool.query('DELETE FROM mfa_login_challenges WHERE user_id = $1;', [mfaId]);
      await migrationPool.query('ALTER TABLE audit_logs DISABLE TRIGGER ALL;');
      await migrationPool.query('DELETE FROM audit_logs WHERE actor_id = $1;', [mfaId]);
      await migrationPool.query('ALTER TABLE audit_logs ENABLE TRIGGER ALL;');
      await migrationPool.query('DELETE FROM users WHERE id = $1;', [mfaId]);
    });
  });

  // ==========================================================================
  // 3. Current Authenticated User & Access Token Middleware Tests
  // ==========================================================================
  describe('Current User & Token Middleware (GET /api/v1/auth/me)', () => {
    let validToken: string;

    beforeAll(async () => {
      // Login to get fresh access token
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      validToken = res.body.access_token;
    });

    it('should return minimal user profile when presented with valid access token', async () => {
      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${validToken}`);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('user');
      expect(res.body.user).toHaveProperty('id', studentUserId);
      expect(res.body.user).toHaveProperty('email', `${testEmailPrefix}student1@example.com`);
      expect(res.body.user.roles).toContain('STUDENT');
      expect(res.body.user).not.toHaveProperty('password_hash');
      expect(res.body.user).not.toHaveProperty('mfa_secret');
    });

    it('should reject request with missing Authorization header (401 Unauthorized)', async () => {
      const res = await request(app).get('/api/v1/auth/me');

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('should reject request with expired access token (401 TOKEN_EXPIRED)', async () => {
      // Sign an already expired token
      const expiredToken = jwt.sign(
        { sub: studentUserId, email: 'test@example.com', roles: ['STUDENT'], token_version: 1 },
        env.JWT_ACCESS_SECRET,
        { expiresIn: '-1s', issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }
      );

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${expiredToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_EXPIRED');
    });

    it('should reject request with invalid signature / tampered token (401 INVALID_TOKEN)', async () => {
      const forgedToken = jwt.sign(
        {
          sub: studentUserId,
          email: 'test@example.com',
          roles: ['ADMINISTRATOR'],
          token_version: 1,
        },
        'wrong_tampered_secret_key_that_does_not_match',
        { expiresIn: '15m', issuer: env.JWT_ISSUER, audience: env.JWT_AUDIENCE }
      );

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${forgedToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('should reject access token with incorrect issuer (401 INVALID_TOKEN)', async () => {
      const wrongIssuerToken = jwt.sign(
        { sub: studentUserId, email: 'test@example.com', roles: ['STUDENT'], token_version: 1 },
        env.JWT_ACCESS_SECRET,
        { expiresIn: '15m', issuer: 'untrusted-rogue-issuer', audience: env.JWT_AUDIENCE }
      );

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${wrongIssuerToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('should reject access token with incorrect audience (401 INVALID_TOKEN)', async () => {
      const wrongAudienceToken = jwt.sign(
        { sub: studentUserId, email: 'test@example.com', roles: ['STUDENT'], token_version: 1 },
        env.JWT_ACCESS_SECRET,
        { expiresIn: '15m', issuer: env.JWT_ISSUER, audience: 'untrusted-external-audience' }
      );

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${wrongAudienceToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('should reject unsigned token (algorithm: none) with 401 INVALID_TOKEN', async () => {
      const header = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
      const payload = Buffer.from(
        JSON.stringify({
          sub: studentUserId,
          email: `${testEmailPrefix}student1@example.com`,
          roles: ['STUDENT'],
          token_version: 1,
          iss: env.JWT_ISSUER,
          aud: env.JWT_AUDIENCE,
          exp: Math.floor(Date.now() / 1000) + 900,
        })
      ).toString('base64url');
      const unsignedToken = `${header}.${payload}.`;

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${unsignedToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('should reject token with algorithm confusion (HS512 disallowed) with 401 INVALID_TOKEN', async () => {
      const payload = {
        sub: studentUserId,
        email: `${testEmailPrefix}student1@example.com`,
        roles: ['STUDENT'],
        token_version: 1,
      };
      const hs512Token = jwt.sign(payload, env.JWT_ACCESS_SECRET, {
        algorithm: 'HS512',
        issuer: env.JWT_ISSUER,
        audience: env.JWT_AUDIENCE,
        expiresIn: '15m',
      });

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${hs512Token}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('should reject malformed token string with 401 INVALID_TOKEN', async () => {
      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', 'Bearer totally.invalid.malformed.token');

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_TOKEN');
    });

    it('should reject access token when token_version has been incremented (global session revocation)', async () => {
      // Increment token version in database
      await pool.query('UPDATE users SET token_version = token_version + 1 WHERE id = $1;', [
        studentUserId,
      ]);

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${validToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('TOKEN_REVOKED');

      // Reset token version
      await pool.query('UPDATE users SET token_version = 1 WHERE id = $1;', [studentUserId]);
    });

    it('should reject access token if account is deactivated after token was issued', async () => {
      // Re-issue fresh valid token
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      const freshToken = loginRes.body.access_token;

      // Deactivate account
      await pool.query('UPDATE users SET is_active = FALSE WHERE id = $1;', [studentUserId]);

      const res = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${freshToken}`);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('ACCOUNT_DEACTIVATED');

      // Re-activate account
      await pool.query('UPDATE users SET is_active = TRUE WHERE id = $1;', [studentUserId]);
    });
  });

  // ==========================================================================
  // 4. Refresh Token Rotation & Family Reuse Detection Tests
  // ==========================================================================
  describe('Refresh Token Rotation & Security (POST /api/v1/auth/refresh)', () => {
    let initialRefreshToken: string;
    let initialCookie: string;

    beforeAll(async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      const rawCookies = res.headers['set-cookie'];
      initialCookie = Array.isArray(rawCookies) ? rawCookies.join(';') : rawCookies;
      // Extract token value
      const match = initialCookie.match(
        new RegExp(`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=([^;]+)`)
      );
      initialRefreshToken = match ? match[1] : '';
    });

    it('should successfully rotate refresh token, return new access token, and set new cookie', async () => {
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', [initialCookie]);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('access_token');
      expect(res.body).toHaveProperty('token_type', 'Bearer');
      expect(res.body).toHaveProperty('expires_in', 900);

      // Verify Set-Cookie header contains new refresh token
      const newCookies = res.headers['set-cookie'];
      expect(newCookies).toBeDefined();
      const newCookieStr = Array.isArray(newCookies) ? newCookies.join(';') : newCookies;
      expect(newCookieStr).toContain(`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=`);
    });

    it('BREACH PROTOCOL: presenting an already-consumed refresh token must revoke the entire family and return 403 Forbidden', async () => {
      // Re-present initialRefreshToken (which was consumed in the previous test!)
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', [initialCookie]);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('TOKEN_REUSE_DETECTED');
      expect(res.body.error.message).toContain('Refresh token reuse detected');

      // Get the family_id of the replayed initialRefreshToken
      const initialHash = crypto.createHash('sha256').update(initialRefreshToken).digest('hex');
      const famRes = await pool.query<{ family_id: string }>(
        'SELECT family_id FROM refresh_tokens WHERE token_hash = $1;',
        [initialHash]
      );
      const targetFamilyId = famRes.rows[0].family_id;

      // Verify in DB that all tokens belonging to this family are now revoked!
      const tokensRes = await pool.query<{ is_revoked: boolean }>(
        `
        SELECT is_revoked FROM refresh_tokens WHERE family_id = $1;
      `,
        [targetFamilyId]
      );

      expect(tokensRes.rows.length).toBeGreaterThanOrEqual(2);
      for (const row of tokensRes.rows) {
        expect(row.is_revoked).toBe(true);
      }
    });

    it('should reject refresh attempt with missing cookie (401 INVALID_REFRESH_TOKEN)', async () => {
      const res = await request(app).post('/api/v1/auth/refresh');

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_REFRESH_TOKEN');
    });

    it('should reject refresh attempt with forged / non-existent token', async () => {
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', [
          `${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=forged_non_existent_token_value_12345`,
        ]);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_REFRESH_TOKEN');
    });

    it('should reject refresh attempt with an expired refresh token (401 EXPIRED_REFRESH_TOKEN)', async () => {
      const expiredRawToken = crypto.randomBytes(32).toString('hex');
      const expiredHash = crypto.createHash('sha256').update(expiredRawToken).digest('hex');
      const pastDate = new Date(Date.now() - 3600000); // 1 hour ago

      await pool.query(
        `
        INSERT INTO refresh_tokens (user_id, token_hash, family_id, expires_at)
        VALUES ($1, $2, $3, $4);
      `,
        [studentUserId, expiredHash, crypto.randomUUID(), pastDate]
      );

      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', [`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=${expiredRawToken}`]);

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('EXPIRED_REFRESH_TOKEN');
    });

    it('should handle concurrent refresh attempts safely without duplicate active tokens', async () => {
      // Fresh login to obtain valid unconsumed token
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      const cookieStr = loginRes.headers['set-cookie'];

      // Fire two concurrent refresh requests simultaneously
      const [res1, res2] = await Promise.all([
        request(app)
          .post('/api/v1/auth/refresh')
          .set('Origin', 'http://localhost:5173')
          .set('Cookie', cookieStr),
        request(app)
          .post('/api/v1/auth/refresh')
          .set('Origin', 'http://localhost:5173')
          .set('Cookie', cookieStr),
      ]);

      const statuses = [res1.status, res2.status];
      expect(statuses).toContain(200);
      expect(statuses.some(s => s === 401 || s === 403)).toBe(true);
    });
  });

  // ==========================================================================
  // 5. Role-Based Authorization Middleware Tests
  // ==========================================================================
  describe('Role-Based Authorization Middleware (requireRole)', () => {
    let studentToken: string;
    let instructorToken: string;

    beforeAll(async () => {
      // 1. Get student token
      const stuRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      studentToken = stuRes.body.access_token;

      // 2. Provision instructor user via schema owner migrationPool (calling assign_privileged_role)
      const instUserRes = await pool.query<{ id: string }>(`
        INSERT INTO users (email, password_hash, first_name, last_name, is_active)
        VALUES (
          '${testEmailPrefix}instructor1@example.com',
          '$argon2id$v=19$m=65536,t=3,p=4$u4+iz8f1NptUyAByQ3EYBA$fdpF0rlDxXeJszqqp7PHA38VJtERgyDZuq31QaGVenQ',
          'Prof', 'Instructor', TRUE
        ) RETURNING id;
      `);
      instructorUserId = instUserRes.rows[0].id;

      // Assign privileged INSTRUCTOR role via migration principal
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        instructorUserId,
        'INSTRUCTOR',
      ]);

      // Login instructor
      const instLogin = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}instructor1@example.com`,
          password: 'testpassword',
        });
      instructorToken = instLogin.body.access_token;
    });

    it('should allow student to access student-protected endpoint', async () => {
      const res = await request(app)
        .get('/api/v1/test/student-area')
        .set('Authorization', `Bearer ${studentToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
    });

    it('should explicitly deny student from accessing instructor/admin-protected endpoint (403 Forbidden)', async () => {
      const res = await request(app)
        .get('/api/v1/test/instructor-area')
        .set('Authorization', `Bearer ${studentToken}`);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('FORBIDDEN');
      expect(res.body.error.message).toContain('Insufficient permissions');
    });

    it('should allow instructor to access instructor-protected endpoint', async () => {
      const res = await request(app)
        .get('/api/v1/test/instructor-area')
        .set('Authorization', `Bearer ${instructorToken}`);

      expect(res.status).toBe(200);
      expect(res.body.status).toBe('ok');
    });

    it('should deny unauthenticated requests to protected endpoints (401 Unauthorized)', async () => {
      const res = await request(app).get('/api/v1/test/instructor-area');

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('UNAUTHORIZED');
    });

    it('STALE PERMISSION ENFORCEMENT: revoking a role and bumping token_version invalidates active token, and new login lacks permission', async () => {
      // 1. Verify instructor currently has access
      const initialRes = await request(app)
        .get('/api/v1/test/instructor-area')
        .set('Authorization', `Bearer ${instructorToken}`);
      expect(initialRes.status).toBe(200);

      // 2. Revoke INSTRUCTOR role via migrationPool (schema owner) and bump token_version
      const instRoleIdRes = await migrationPool.query<{ id: number }>(
        "SELECT id FROM roles WHERE name = 'INSTRUCTOR';"
      );
      const instructorRoleId = instRoleIdRes.rows[0].id;
      await migrationPool.query('DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2;', [
        instructorUserId,
        instructorRoleId,
      ]);
      await migrationPool.query(
        'UPDATE users SET token_version = token_version + 1 WHERE id = $1;',
        [instructorUserId]
      );

      // 3. Old token with INSTRUCTOR claim is immediately rejected (401 TOKEN_REVOKED)
      const staleRes = await request(app)
        .get('/api/v1/test/instructor-area')
        .set('Authorization', `Bearer ${instructorToken}`);
      expect(staleRes.status).toBe(401);
      expect(staleRes.body.error.code).toBe('TOKEN_REVOKED');

      // 4. User logs in to get a new token reflecting updated DB roles
      const reLoginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}instructor1@example.com`,
          password: 'testpassword',
        });
      expect(reLoginRes.status).toBe(200);
      const freshToken = reLoginRes.body.access_token;
      expect(reLoginRes.body.user.roles).not.toContain('INSTRUCTOR');

      // 5. Fresh token is now denied on instructor-area (403 FORBIDDEN)
      const forbiddenRes = await request(app)
        .get('/api/v1/test/instructor-area')
        .set('Authorization', `Bearer ${freshToken}`);
      expect(forbiddenRes.status).toBe(403);
      expect(forbiddenRes.body.error.code).toBe('FORBIDDEN');
    });

    it('STALE PERMISSION ENFORCEMENT (APPROACH A): revoking a role directly in PostgreSQL is immediately reflected on the very next request using original access token without updating token_version', async () => {
      // 1. Create a dedicated test instructor user
      const dynamicInstructorEmail = `${testEmailPrefix}approach_a_inst@example.com`;
      const instUserRes = await pool.query<{ id: string }>(`
        INSERT INTO users (email, password_hash, first_name, last_name, is_active)
        VALUES (
          '${dynamicInstructorEmail}',
          '$argon2id$v=19$m=65536,t=3,p=4$u4+iz8f1NptUyAByQ3EYBA$fdpF0rlDxXeJszqqp7PHA38VJtERgyDZuq31QaGVenQ',
          'Live', 'Instructor', TRUE
        ) RETURNING id;
      `);
      const dynamicUserId = instUserRes.rows[0].id;

      // Assign INSTRUCTOR role via migrationPool
      await migrationPool.query('SELECT assign_privileged_role($1, $2);', [
        dynamicUserId,
        'INSTRUCTOR',
      ]);

      // Login to obtain active access token
      const loginRes = await request(app).post('/api/v1/auth/login').send({
        email: dynamicInstructorEmail,
        password: 'testpassword',
      });
      expect(loginRes.status).toBe(200);
      const activeAccessToken = loginRes.body.access_token;

      // 2. Verify access to instructor-area succeeds
      const initialAccessRes = await request(app)
        .get('/api/v1/test/instructor-area')
        .set('Authorization', `Bearer ${activeAccessToken}`);
      expect(initialAccessRes.status).toBe(200);
      expect(initialAccessRes.body.status).toBe('ok');

      // 3. Admin revokes INSTRUCTOR role directly in database WITHOUT touching token_version
      const instRoleIdRes = await migrationPool.query<{ id: number }>(
        "SELECT id FROM roles WHERE name = 'INSTRUCTOR';"
      );
      const instructorRoleId = instRoleIdRes.rows[0].id;
      await migrationPool.query('DELETE FROM user_roles WHERE user_id = $1 AND role_id = $2;', [
        dynamicUserId,
        instructorRoleId,
      ]);

      // Confirm in DB that token_version was NOT incremented (remains 1)
      const tvCheck = await pool.query<{ token_version: string }>(
        'SELECT token_version FROM users WHERE id = $1;',
        [dynamicUserId]
      );
      expect(parseInt(tvCheck.rows[0].token_version, 10)).toBe(1);

      // 4. The very next request with the exact same access token is immediately rejected with 403 FORBIDDEN!
      const immediateRevokeRes = await request(app)
        .get('/api/v1/test/instructor-area')
        .set('Authorization', `Bearer ${activeAccessToken}`);
      expect(immediateRevokeRes.status).toBe(403);
      expect(immediateRevokeRes.body.error.code).toBe('FORBIDDEN');
      expect(immediateRevokeRes.body.error.message).toContain('Insufficient permissions');

      // 5. Cleanup
      await migrationPool.query('DELETE FROM users WHERE id = $1;', [dynamicUserId]);
    });
  });

  // ==========================================================================
  // 6. User Logout Tests
  // ==========================================================================
  describe('User Logout (POST /api/v1/auth/logout)', () => {
    let logoutCookie: string;
    let logoutRefreshToken: string;

    beforeAll(async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      const rawCookies = res.headers['set-cookie'];
      logoutCookie = Array.isArray(rawCookies) ? rawCookies.join(';') : rawCookies;
      const match = logoutCookie.match(
        new RegExp(`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=([^;]+)`)
      );
      logoutRefreshToken = match ? match[1] : '';
    });

    it('should successfully logout, revoke refresh token in database, and clear cookie (204 No Content)', async () => {
      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', [logoutCookie]);

      expect(res.status).toBe(204);

      // Verify clearing cookie was emitted
      const rawSetCookie = res.headers['set-cookie'];
      expect(rawSetCookie).toBeDefined();
      const cookieStr = Array.isArray(rawSetCookie) ? rawSetCookie.join(';') : rawSetCookie;
      expect(cookieStr).toContain(`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=`);
      expect(cookieStr).toContain('Path=/api/v1/auth');

      // Verify refresh token is revoked in PostgreSQL
      const hash = crypto.createHash('sha256').update(logoutRefreshToken).digest('hex');
      const tokenCheck = await pool.query<{ is_revoked: boolean }>(
        'SELECT is_revoked FROM refresh_tokens WHERE token_hash = $1;',
        [hash]
      );
      expect(tokenCheck.rows.length).toBe(1);
      expect(tokenCheck.rows[0].is_revoked).toBe(true);

      // Attempting to refresh with the logged out token must be rejected!
      const refreshRes = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', [logoutCookie]);
      expect([401, 403]).toContain(refreshRes.status);
    });

    it('should safely handle repeated logout calls without errors (idempotent 204)', async () => {
      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Origin', 'http://localhost:5173')
        .set('Cookie', [logoutCookie]);

      expect(res.status).toBe(204);
    });
  });

  // ==========================================================================
  // 7. CSRF & Origin Protection Tests
  // ==========================================================================
  describe('CSRF & Origin Protection', () => {
    let csrfTestCookie: string;

    beforeAll(async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      const rawCookies = res.headers['set-cookie'];
      csrfTestCookie = Array.isArray(rawCookies) ? rawCookies.join(';') : rawCookies;
    });

    it('should accept requests from trusted Origin (http://localhost:5173) and set CORS credentials headers', async () => {
      const res = await request(app)
        .post('/api/v1/auth/login')
        .set('Origin', 'http://localhost:5173')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });

      expect(res.status).toBe(200);
      expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
      expect(res.headers['access-control-allow-credentials']).toBe('true');
    });

    it('should reject state-changing request with untrusted Origin with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://untrusted-attacker.com')
        .set('Cookie', [csrfTestCookie]);

      expect(res.status).toBe(403);
      expect(['CORS_FORBIDDEN', 'CSRF_FORBIDDEN']).toContain(res.body.error.code);
    });

    it('should reject state-changing request with sibling-subdomain Origin with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://attacker.localhost:5173')
        .set('Cookie', [csrfTestCookie]);

      expect(res.status).toBe(403);
      expect(['CORS_FORBIDDEN', 'CSRF_FORBIDDEN']).toContain(res.body.error.code);
    });

    it('should reject state-changing request with Origin: null with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'null')
        .set('Cookie', [csrfTestCookie]);

      expect(res.status).toBe(403);
      expect(['CORS_FORBIDDEN', 'CSRF_FORBIDDEN']).toContain(res.body.error.code);
    });

    it('should accept cookie-authenticated request when Origin is absent BUT trusted Referer is present', async () => {
      // Fresh login to obtain valid unconsumed token
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      const cookie = loginRes.headers['set-cookie'];

      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Referer', 'http://localhost:5173/dashboard')
        .set('Cookie', cookie);

      expect(res.status).toBe(200);
      expect(res.body).toHaveProperty('access_token');
    });

    it('should reject cookie-authenticated request when Origin is absent AND Referer is untrusted', async () => {
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Referer', 'http://evil-attacker.com/malicious')
        .set('Cookie', [csrfTestCookie]);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('CSRF_FORBIDDEN');
      expect(res.body.error.message).toContain('Untrusted referer origin');
    });

    it('should reject cookie-authenticated request when BOTH Origin and Referer are absent (never allow automatic bypass)', async () => {
      const res = await request(app).post('/api/v1/auth/refresh').set('Cookie', [csrfTestCookie]);

      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('CSRF_FORBIDDEN');
      expect(res.body.error.message).toContain(
        'Cookie-authenticated requests require a verified Origin or Referer header'
      );
    });

    it('should reject logout request from untrusted Origin with 403 Forbidden', async () => {
      const res = await request(app)
        .post('/api/v1/auth/logout')
        .set('Origin', 'http://attacker-site.org')
        .set('Cookie', [csrfTestCookie]);

      expect(res.status).toBe(403);
      expect(['CORS_FORBIDDEN', 'CSRF_FORBIDDEN']).toContain(res.body.error.code);
    });

    it('should reject refresh attempt providing token in body without cookie (enforcing exclusive cookie transport contract)', async () => {
      // Issue a fresh unconsumed refresh token
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      const rawCookie = loginRes.headers['set-cookie'];
      const cookieStr = Array.isArray(rawCookie) ? rawCookie.join(';') : rawCookie;
      const match = cookieStr.match(new RegExp(`${AUTH_COOKIE_CONSTANTS.DEV_COOKIE_NAME}=([^;]+)`));
      const rawToken = match ? match[1] : '';

      // Programmatic request: NO cookies, token only in JSON body
      const res = await request(app)
        .post('/api/v1/auth/refresh')
        .set('Origin', 'http://localhost:5173')
        .send({ refresh_token: rawToken });

      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_REFRESH_TOKEN');
      expect(res.body.error.message).toContain('Refresh token cookie is missing or malformed');
    });

    it('should reject non-browser request without Origin/Referer/cookies (401 INVALID_REFRESH_TOKEN)', async () => {
      const res = await request(app).post('/api/v1/auth/refresh');

      // Without cookie, controller returns 401 INVALID_REFRESH_TOKEN
      expect(res.status).toBe(401);
      expect(res.body.error.code).toBe('INVALID_REFRESH_TOKEN');
    });

    it('should verify safe GET endpoints have no state-changing side effects', async () => {
      const loginRes = await request(app)
        .post('/api/v1/auth/login')
        .send({
          email: `${testEmailPrefix}student1@example.com`,
          password: 'StrongPassword123!@#',
        });
      const token = loginRes.body.access_token;

      // Fetch user profile multiple times
      const res1 = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`);
      const res2 = await request(app)
        .get('/api/v1/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res1.status).toBe(200);
      expect(res2.status).toBe(200);
      expect(res1.body.user.id).toBe(res2.body.user.id);

      // Verify token_version in DB remains unchanged
      const tvRes = await pool.query<{ token_version: string }>(
        'SELECT token_version FROM users WHERE id = $1;',
        [studentUserId]
      );
      expect(parseInt(tvRes.rows[0].token_version, 10)).toBe(1);
    });
  });

  // ==========================================================================
  // 8. Rate Limiting Tests
  // ==========================================================================
  describe('Rate Limiting (POST /api/v1/auth/login)', () => {
    beforeAll(() => {
      process.env.ENABLE_TEST_RATE_LIMIT = 'true';
    });

    afterAll(() => {
      delete process.env.ENABLE_TEST_RATE_LIMIT;
    });

    it('should trigger 429 TOO_MANY_REQUESTS after exceeding rate limit threshold', async () => {
      const responses = [];
      for (let i = 0; i < 6; i++) {
        const r = await request(app)
          .post('/api/v1/auth/login')
          .send({
            email: `${testEmailPrefix}ratelimit_test@example.com`,
            password: 'AnyPassword123!@#',
          });
        responses.push(r);
      }

      const lastRes = responses[5];
      expect(lastRes.status).toBe(429);
      expect(lastRes.body.error.code).toBe('TOO_MANY_REQUESTS');
      expect(lastRes.body.error.message).toContain('Too many login attempts');
    });
  });

  // ==========================================================================
  // 9. JWT Signing Key Strength & Cryptographic Key Validation Tests
  // ==========================================================================
  describe('JWT Signing Key Strength & Cryptographic Key Validation', () => {
    it('should accept correctly encoded 32-byte canonical base64url key in production', () => {
      const validKey = crypto.randomBytes(32).toString('base64url');
      const result = validateJwtSecretStrength(validKey, true);
      expect(result.valid).toBe(true);
      expect(result.reason).toBeUndefined();
    });

    it('should reject undersized decoded key (< 32 bytes) in production', () => {
      // 16 bytes base64url
      const shortKey = crypto.randomBytes(16).toString('base64url');
      const result = validateJwtSecretStrength(shortKey, true);
      expect(result.valid).toBe(false);
      expect(result.reason).toContain('Minimum required is 32 bytes');
    });

    it('should reject malformed base64url keys containing padding (=) in production', () => {
      const validKey = crypto.randomBytes(32).toString('base64url');
      const paddedKey = `${validKey}=`;
      const result = validateJwtSecretStrength(paddedKey, true);
      expect(result.valid).toBe(false);
      expect(result.reason).toContain('must be a valid, unpadded base64url string');
    });

    it('should reject malformed base64url keys containing standard base64 characters (+, /) or whitespace', () => {
      const resultWithPlus = validateJwtSecretStrength(
        '7P4UtOt+xIp1A29u2M5GUqN1uqOPp2TgDzXWzF4dmjc',
        true
      );
      expect(resultWithPlus.valid).toBe(false);

      const resultWithSlash = validateJwtSecretStrength(
        '7P4UtOt/xIp1A29u2M5GUqN1uqOPp2TgDzXWzF4dmjc',
        true
      );
      expect(resultWithSlash.valid).toBe(false);

      const resultWithWhitespace = validateJwtSecretStrength(
        ' 7P4UtOt_xIp1A29u2M5GUqN1uqOPp2TgDzXWzF4dmjc ',
        true
      );
      expect(resultWithWhitespace.valid).toBe(false);
    });

    it('should reject non-canonical base64url encoding (non-zero unused padding bits) in production', () => {
      // '7P4UtOt_xIp1A29u2M5GUqN1uqOPp2TgDzXWzF4dmjc' ends in 'c' (binary 011100 -> data: 01, padding bits: 1100 != 0)
      // When decoded and re-encoded, canonical base64url replaces non-zero padding bits with zeros ('a').
      const nonCanonicalKey = '7P4UtOt_xIp1A29u2M5GUqN1uqOPp2TgDzXWzF4dmjd';
      const result = validateJwtSecretStrength(nonCanonicalKey, true);
      expect(result.valid).toBe(false);
      expect(result.reason).toContain('not canonically encoded base64url');
    });

    it('should reject missing or empty production key', () => {
      expect(validateJwtSecretStrength('', true).valid).toBe(false);
      expect(validateJwtSecretStrength(undefined, true).valid).toBe(false);
      expect(validateJwtSecretStrength(null, true).valid).toBe(false);
      expect(validateJwtSecretStrength('   ', true).valid).toBe(false);
    });

    it('should reject default development placeholder secrets in production', () => {
      const result = validateJwtSecretStrength(
        'development_access_secret_key_minimum_32_characters_long',
        true
      );
      expect(result.valid).toBe(false);
      expect(result.reason).toContain(
        'Default development placeholder is prohibited in production'
      );
    });

    it('should enforce development configuration behavior leniently for keys >= 32 characters', () => {
      const devResult = validateJwtSecretStrength(
        'development_access_secret_key_minimum_32_characters_long',
        false
      );
      expect(devResult.valid).toBe(true);

      const shortDevResult = validateJwtSecretStrength('short_dev_key', false);
      expect(shortDevResult.valid).toBe(false);
      expect(shortDevResult.reason).toContain('at least 32 characters long');
    });

    it('should verify distinct access and refresh cryptographic separation where both are required, and document opaque refresh model', () => {
      // Refresh tokens in SafeExam are opaque 256-bit cryptographically secure pseudorandom values
      // hashed with SHA-256 and persisted in PostgreSQL (refresh_tokens.token_hash).
      // They do NOT use JWT signing, eliminating the need for a JWT_REFRESH_SECRET.
      // If two distinct cryptographic keys were required, they must be independently generated and distinct:
      const accessKey = crypto.randomBytes(32).toString('base64url');
      const distinctKey = crypto.randomBytes(32).toString('base64url');

      expect(accessKey).not.toBe(distinctKey);
      expect(validateJwtSecretStrength(accessKey, true).valid).toBe(true);
      expect(validateJwtSecretStrength(distinctKey, true).valid).toBe(true);
    });

    it('should never leak or echo secret values in validation results or error reasons', () => {
      const sensitiveCandidate = 'candidate_secret_value_that_must_never_appear_in_logs';
      const result = validateJwtSecretStrength(sensitiveCandidate, true);
      expect(result.valid).toBe(false);
      expect(result.reason).not.toContain(sensitiveCandidate);
    });
  });
});
